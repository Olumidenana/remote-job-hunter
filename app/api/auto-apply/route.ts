import { NextRequest, NextResponse } from 'next/server';
import { fetchRemoteJobs } from '@/lib/job-engine';
import { generateApplicationPackage } from '@/lib/pitch-generator';
import { sendApplicationOnBehalf, sendFormReminderDigest, FormReminderItem } from '@/lib/outbound-mailer';
import { checkSuppression } from '@/lib/suppression-list';
import {
  recordApplicationAsync,
  isAlreadyApplied,
  getApplicationHistory,
  syncPersistentHistory,
  normalizeCompany,
  extractDomain,
  canonicalizeJobUrl,
  appendEngineLog,
  getEngineLogs,
  getStorageHealth,
} from '@/lib/tracker';
import { DEFAULT_CANDIDATE } from '@/lib/profile';
import { ApplicationRecord, RemoteJob } from '@/types/job';
import { getQuotaStatus } from '@/lib/quota-tracker';

export const dynamic = 'force-dynamic';

// NEVER trigger outbound emails on GET requests (prevents uptime monitors, crawlers, or accidental URL opens from spamming companies)
export async function GET() {
  return NextResponse.json(
    {
      success: false,
      error: 'GET /api/auto-apply is disabled for anti-spam safety. Use explicit POST from the dashboard.',
    },
    { status: 405 }
  );
}

export async function POST(req: NextRequest) {
  return handleAutoApply(req);
}

function selectDiverseUniqueCompanies(
  jobs: RemoteJob[],
  limit: number,
  extraHistory?: ApplicationRecord[]
): RemoteJob[] {
  const seenCompanies = new Set<string>();
  const seenDomains = new Set<string>();
  const selected: RemoteJob[] = [];

  const sorted = [...jobs].sort((a, b) => b.matchScore - a.matchScore);

  for (const job of sorted) {
    if (checkSuppression({ company: job.company, recipientEmail: job.instructions?.recipientEmail, jobUrl: job.applyUrl || job.url }).suppressed) {
      continue;
    }

    const cNorm = normalizeCompany(job.company);
    const domain = extractDomain(job.instructions?.recipientEmail) || extractDomain(job.url);

    if (cNorm && seenCompanies.has(cNorm)) continue;
    if (domain && seenDomains.has(domain)) continue;
    if (isAlreadyApplied(job.id, job.company, job.title, job.instructions?.recipientEmail, job.applyUrl || job.url, extraHistory)) {
      continue;
    }

    if (cNorm) seenCompanies.add(cNorm);
    if (domain) seenDomains.add(domain);
    selected.push(job);

    if (selected.length >= limit) break;
  }

  return selected;
}

async function handleAutoApply(req: NextRequest) {
  try {
    let body: Record<string, unknown> = {};
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }

    const isTest = req.nextUrl.searchParams.get('test') === 'true' || body?.test === true;
    const testRecipient =
      req.nextUrl.searchParams.get('recipient') ||
      (typeof body?.recipient === 'string' ? body.recipient : DEFAULT_CANDIDATE.email);
    const maxApplications = parseInt(
      req.nextUrl.searchParams.get('limit') || String(body?.limit ?? '10'),
      10
    );
    const maxFormReminders = parseInt(
      req.nextUrl.searchParams.get('formLimit') || String(body?.formLimit ?? '8'),
      10
    );

    // 1. Sync persistent history BEFORE scanning or dispatching
    const clientHistory: ApplicationRecord[] = Array.isArray(body?.clientHistory)
      ? (body.clientHistory as ApplicationRecord[])
      : [];
    const mergedHistory = await syncPersistentHistory(clientHistory, true);
    const storageHealth = getStorageHealth();

    // 2. Fetch live remote jobs
    const scan = await fetchRemoteJobs();

    // 3. Separate jobs strictly into directEmailJobs vs formOnlyJobs (filtering out DNC & duplicates)
    const directEmailJobs: RemoteJob[] = [];
    const formOnlyJobs: RemoteJob[] = [];
    let skippedDuplicates = 0;
    let skippedSuppressed = 0;

    for (const job of scan.matchedJobs) {
      if (job.safety && job.safety.riskLevel === 'SUSPICIOUS_SCAM') {
        continue;
      }

      const sup = checkSuppression({
        company: job.company,
        recipientEmail: job.instructions?.recipientEmail,
        jobUrl: job.applyUrl || job.url,
      });
      if (sup.suppressed) {
        skippedSuppressed++;
        continue;
      }

      if (isAlreadyApplied(job.id, job.company, job.title, job.instructions?.recipientEmail, job.applyUrl || job.url, mergedHistory)) {
        skippedDuplicates++;
        continue;
      }

      if (job.matchScore >= 75) {
        if (job.instructions?.applicationRoute === 'DIRECT_EMAIL' && job.instructions?.hasDirectEmail && job.instructions?.recipientEmail) {
          directEmailJobs.push(job);
        } else {
          formOnlyJobs.push(job);
        }
      }
    }

    if (skippedSuppressed > 0) {
      await appendEngineLog({
        level: 'WARN',
        category: 'DEDUP',
        message: `Blocked ${skippedSuppressed} permanently suppressed Do-Not-Contact target(s) (including Osean Labs K.K.).`,
      });
    }

    if (skippedDuplicates > 0) {
      await appendEngineLog({
        level: 'INFO',
        category: 'DEDUP',
        message: `Blocked ${skippedDuplicates} duplicate job(s) already sent or reminded.`,
      });
    }

    // TEST MODE: Send 1 verified test email strictly to candidate's own inbox
    if (isTest) {
      const topJob = directEmailJobs[0] || formOnlyJobs[0] || scan.matchedJobs[0];
      if (!topJob) {
        return NextResponse.json(
          { success: false, error: 'No matching jobs available to test with' },
          { status: 404 }
        );
      }

      const pkg = generateApplicationPackage(topJob);
      const dispatch = await sendApplicationOnBehalf(topJob, pkg, testRecipient);

      const record: ApplicationRecord = {
        id: dispatch.lockRecordId || `test-app-${Date.now()}`,
        type: 'JOB_APP',
        messageId: dispatch.messageId,
        jobId: topJob.id,
        company: topJob.company,
        jobTitle: topJob.title,
        recipientEmail: testRecipient,
        companyEmailPicked: topJob.instructions?.recipientEmail || '',
        actualDeliveredTo: dispatch.actualDeliveredTo,
        deliveryMode: dispatch.deliveryMode,
        mailtoUrl: dispatch.mailtoUrl,
        applyUrl: topJob.applyUrl,
        canonicalJobUrl: canonicalizeJobUrl(topJob.applyUrl || topJob.url),
        subject: `[TEST RUN] ${dispatch.subject}`,
        status: dispatch.success ? 'SENT' : 'FAILED',
        sentAt: new Date().toISOString(),
        cvAttached: dispatch.cvAttached,
        mxVerified: dispatch.mxVerified,
        errorMessage: dispatch.error,
        complianceNotes: dispatch.instructionsApplied,
      };

      if (!dispatch.supabaseLocked) {
        await recordApplicationAsync(record);
      }
      await appendEngineLog({
        level: dispatch.success ? 'SUCCESS' : 'ERROR',
        category: 'DISPATCH',
        company: topJob.company,
        jobTitle: topJob.title,
        target: testRecipient,
        message: dispatch.success
          ? `Test email delivered to ${testRecipient}`
          : `Test email failed: ${dispatch.error || 'Unknown error'}`,
        detail: dispatch.note,
      });

      return NextResponse.json({
        success: dispatch.success,
        mode: 'TEST_DISPATCH',
        recipient: testRecipient,
        jobTitle: topJob.title,
        company: topJob.company,
        cvAttached: dispatch.cvAttached,
        dispatchResult: dispatch,
        record,
        applications: getApplicationHistory(),
        logs: getEngineLogs(),
        storageHealth,
        error: dispatch.error,
        message: dispatch.success
          ? `Test application dispatched to ${testRecipient} with ${dispatch.cvAttached} attached.`
          : `Test dispatch failed: ${dispatch.error}`,
      }, { status: dispatch.success ? 200 : 502 });
    }

    // 4. Runner 1: Verified Direct-Email Job Applications (MX + Gmail Sent IMAP + Supabase Fail-Closed)
    const quota = getQuotaStatus();
    const dispatchedRecords: ApplicationRecord[] = [];
    const failedRecords: ApplicationRecord[] = [];
    const dispatchNotes: string[] = [];

    if (!quota.isHardCapped && quota.remainingJobApps > 0 && directEmailJobs.length > 0) {
      const safeJobLimit = Math.min(maxApplications, quota.remainingJobApps);
      const targetsToApply = selectDiverseUniqueCompanies(directEmailJobs, safeJobLimit, mergedHistory);

      for (const job of targetsToApply) {
        const pkg = generateApplicationPackage(job);
        const dispatch = await sendApplicationOnBehalf(job, pkg, undefined, 'JOB_APP');

        if (dispatch.mode === 'DUPLICATE_BLOCKED' || dispatch.mode === 'SUPPRESSED') {
          skippedDuplicates++;
          dispatchNotes.push(`[DUPLICATE/DNC BLOCKED] ${job.company} -> ${dispatch.error || dispatch.mode}`);
          await appendEngineLog({
            level: 'WARN',
            category: 'DEDUP',
            company: job.company,
            jobTitle: job.title,
            target: dispatch.recipient,
            message: dispatch.error || 'Duplicate/Suppressed target blocked before sending',
          });
          continue;
        }

        const record: ApplicationRecord = {
          id: dispatch.lockRecordId || `auto-app-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          type: 'JOB_APP',
          messageId: dispatch.messageId,
          jobId: job.id,
          company: job.company,
          jobTitle: job.title,
          recipientEmail: dispatch.targetCompanyEmail || dispatch.recipient,
          companyEmailPicked: dispatch.targetCompanyEmail || dispatch.recipient,
          actualDeliveredTo: dispatch.actualDeliveredTo,
          deliveryMode: dispatch.deliveryMode,
          mailtoUrl: dispatch.mailtoUrl,
          applyUrl: job.applyUrl,
          canonicalJobUrl: canonicalizeJobUrl(job.applyUrl || job.url),
          subject: dispatch.subject,
          status: dispatch.success ? 'SENT' : 'FAILED',
          sentAt: new Date().toISOString(),
          cvAttached: dispatch.cvAttached,
          mxVerified: dispatch.mxVerified,
          errorMessage: dispatch.error,
          complianceNotes: dispatch.instructionsApplied,
        };

        if (!dispatch.supabaseLocked) {
          await recordApplicationAsync(record);
        }

        if (dispatch.success) {
          dispatchedRecords.push(record);
          dispatchNotes.push(`[VERIFIED SENT] ${job.company} (${job.title}) -> ${dispatch.recipient}`);
          await appendEngineLog({
            level: 'SUCCESS',
            category: 'DISPATCH',
            company: job.company,
            jobTitle: job.title,
            target: dispatch.recipient,
            message: `Email verified (MX + Sent-Mail Guard ok) and sent to ${dispatch.recipient}`,
            detail: dispatch.note,
          });
        } else {
          failedRecords.push(record);
          dispatchNotes.push(`[BLOCKED / FAILED] ${job.company} -> ${dispatch.error || 'Delivery failed'}`);
          await appendEngineLog({
            level: 'ERROR',
            category: dispatch.deliveryMode === 'BLOCKED_NO_PERSISTENT_DEDUP' ? 'STORAGE' : dispatch.mxVerified ? 'DISPATCH' : 'MX_VERIFY',
            company: job.company,
            jobTitle: job.title,
            target: dispatch.recipient || job.applyUrl,
            message:
              dispatch.deliveryMode === 'BLOCKED_NO_PERSISTENT_DEDUP'
                ? 'FAIL-CLOSED: Blocked external send (no verified persistent dedup)'
                : dispatch.mxVerified
                ? 'Email delivery failed'
                : 'Blocked invalid/unroutable email before sending',
            detail: dispatch.error || dispatch.note,
          });
        }
      }
    } else if (directEmailJobs.length === 0) {
      dispatchNotes.push('[DIRECT EMAILS] 0 unapplied listings had an explicit recruiter email.');
    } else {
      dispatchNotes.push(`[QUOTA SHIELD] Daily job quota reached (${quota.jobAppCount}/${quota.jobAppBudget}).`);
    }

    // 5. Runner 2: Smart Form Reminders (for ATS/Web-Form jobs with NO direct email)
    const formReminderRecords: ApplicationRecord[] = [];
    const formTargets = selectDiverseUniqueCompanies(
      formOnlyJobs,
      maxFormReminders,
      [...mergedHistory, ...dispatchedRecords]
    );

    const reminderItems: FormReminderItem[] = [];
    for (const job of formTargets) {
      const pkg = generateApplicationPackage(job);
      reminderItems.push({ job, pkg });

      const reminderRecord: ApplicationRecord = {
        id: `form-rem-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        type: 'FORM_REMINDER',
        jobId: job.id,
        company: job.company,
        jobTitle: job.title,
        recipientEmail: '',
        companyEmailPicked: '',
        actualDeliveredTo: DEFAULT_CANDIDATE.email,
        deliveryMode: 'FORM_REMINDER_EMAIL',
        applyUrl: job.applyUrl || job.url,
        canonicalJobUrl: canonicalizeJobUrl(job.applyUrl || job.url),
        subject: `Form Apply Reminder: ${job.title} at ${job.company}`,
        status: 'FORM_REMINDER',
        sentAt: new Date().toISOString(),
        cvAttached: pkg.recommendedCVFile,
        mxVerified: false,
        hookPitch: pkg.hookPitch,
        prewrittenAnswers: pkg.instructions.requiredAnswers,
        complianceNotes: pkg.instructions.detectedInstructions,
      };

      const saved = await recordApplicationAsync(reminderRecord);
      if (!saved.duplicateBlocked) {
        formReminderRecords.push(reminderRecord);
        dispatchNotes.push(`[FORM REMINDER] ${job.company} (${job.title}) -> ${job.applyUrl}`);
        await appendEngineLog({
          level: 'INFO',
          category: 'FORM_REMINDER',
          company: job.company,
          jobTitle: job.title,
          target: job.applyUrl,
          message: `No direct email listed — logged Form Reminder with tailored pitch & CV (${pkg.recommendedCVFile})`,
        });
      }
    }

    let formReminderEmailResult = null;
    if (reminderItems.length > 0) {
      formReminderEmailResult = await sendFormReminderDigest(reminderItems, DEFAULT_CANDIDATE.email);
      dispatchNotes.push(`[REMINDER DIGEST] ${formReminderEmailResult.note}`);
      await appendEngineLog({
        level: formReminderEmailResult.success ? 'SUCCESS' : 'WARN',
        category: 'FORM_REMINDER',
        target: DEFAULT_CANDIDATE.email,
        message: formReminderEmailResult.note,
        detail: formReminderEmailResult.error,
      });
    }

    const allRecords = getApplicationHistory();
    const logs = getEngineLogs();

    return NextResponse.json({
      success: true,
      mode: 'FAIL_CLOSED_VERIFIED_CYCLE',
      scannedTotal: scan.totalScanned,
      eligibleDirectEmail: directEmailJobs.length,
      eligibleFormOnly: formOnlyJobs.length,
      skippedDuplicates,
      skippedSuppressed,
      jobAppsDispatched: dispatchedRecords.length,
      failedCount: failedRecords.length,
      formRemindersCreated: formReminderRecords.length,
      outreachesDispatched: 0,
      totalDispatchedThisSweep: dispatchedRecords.length,
      dispatchedJobs: dispatchedRecords,
      failedJobs: failedRecords,
      formReminders: formReminderRecords,
      formReminderEmail: formReminderEmailResult,
      applications: allRecords,
      logs,
      storageHealth,
      outboxCount: allRecords.length,
      notes: dispatchNotes,
      message: `Sweep complete: ${dispatchedRecords.length} verified email(s) sent, ${formReminderRecords.length} Form Reminder(s) prepared, ${failedRecords.length} blocked/failed, ${skippedDuplicates} duplicate(s) skipped, ${skippedSuppressed} DNC suppressed.`,
    });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : 'Autonomous apply cycle failed';
    await appendEngineLog({
      level: 'ERROR',
      category: 'DISPATCH',
      message: 'Sweep crashed unexpectedly',
      detail: errorMsg,
    });
    return NextResponse.json({ success: false, error: errorMsg, logs: getEngineLogs() }, { status: 500 });
  }
}
