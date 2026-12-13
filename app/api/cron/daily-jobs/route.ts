import { NextRequest, NextResponse } from 'next/server';
import { fetchRemoteJobs } from '@/lib/job-engine';
import { sendDailyDigest } from '@/lib/mailer';
import { DEFAULT_CANDIDATE } from '@/lib/profile';
import { generateApplicationPackage } from '@/lib/pitch-generator';
import { sendApplicationOnBehalf, sendFormReminderDigest, FormReminderItem } from '@/lib/outbound-mailer';
import {
  recordApplicationAsync,
  isAlreadyApplied,
  syncPersistentHistory,
  normalizeCompany,
  extractDomain,
  canonicalizeJobUrl,
  appendEngineLog,
  getStorageHealth,
} from '@/lib/tracker';
import { RemoteJob, ApplicationRecord } from '@/types/job';
import { getQuotaStatus, canDispatch } from '@/lib/quota-tracker';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  return handleJobAlert(req);
}

export async function POST(req: NextRequest) {
  return handleJobAlert(req);
}

function selectDiverseUniqueCompanies(jobs: RemoteJob[], limit: number): RemoteJob[] {
  const seenCompanies = new Set<string>();
  const seenDomains = new Set<string>();
  const selected: RemoteJob[] = [];

  const sorted = [...jobs].sort((a, b) => b.matchScore - a.matchScore);

  for (const job of sorted) {
    const cNorm = normalizeCompany(job.company);
    const domain = extractDomain(job.instructions?.recipientEmail) || extractDomain(job.url);

    if (cNorm && seenCompanies.has(cNorm)) continue;
    if (domain && seenDomains.has(domain)) continue;
    if (isAlreadyApplied(job.id, job.company, job.title, job.instructions?.recipientEmail, job.applyUrl || job.url)) continue;

    if (cNorm) seenCompanies.add(cNorm);
    if (domain) seenDomains.add(domain);
    selected.push(job);

    if (selected.length >= limit) break;
  }

  return selected;
}

async function handleJobAlert(req: NextRequest) {
  const cronStartTime = Date.now();
  const MAX_EXECUTION_MS = 25000;

  try {
    // 0. Sync persistent database history before touching any job
    await syncPersistentHistory(undefined, true);
    const storageHealth = getStorageHealth();

    const scanResult = await fetchRemoteJobs();
    const recipient = req.nextUrl.searchParams.get('email') || DEFAULT_CANDIDATE.email;
    const isDigestOnly =
      req.nextUrl.searchParams.get('digestOnly') === '1' ||
      req.nextUrl.searchParams.get('digestOnly') === 'true';

    const defaultBatchLimit = process.env.CRON_AUTO_APPLY_LIMIT || '3';
    const batchLimit = isDigestOnly
      ? 0
      : parseInt(req.nextUrl.searchParams.get('limit') || defaultBatchLimit, 10);

    // 1. Send Daily Digest to Olumide first
    const dispatchResult = await sendDailyDigest(
      scanResult.matchedJobs,
      scanResult.stats,
      recipient
    );

    const autoDispatched: string[] = [];
    const failedDispatches: string[] = [];
    const formRemindersLogged: string[] = [];

    if (!isDigestOnly && batchLimit > 0) {
      const quota = getQuotaStatus();

      // 2. ONLY auto-email jobs with an EXPLICIT direct email (never guessed!)
      const directEmailJobs = scanResult.matchedJobs.filter(
        (j) =>
          j.instructions?.applicationRoute === 'DIRECT_EMAIL' &&
          j.instructions?.hasDirectEmail &&
          Boolean(j.instructions?.recipientEmail) &&
          j.matchScore >= 75 &&
          j.safety?.riskLevel === 'VERIFIED_SAFE' &&
          !isAlreadyApplied(j.id, j.company, j.title, j.instructions?.recipientEmail, j.applyUrl || j.url)
      );

      const safeBatchLimit = Math.min(batchLimit, quota.remainingJobApps);
      const autoApplyTargets = selectDiverseUniqueCompanies(directEmailJobs, safeBatchLimit);

      for (const job of autoApplyTargets) {
        if (Date.now() - cronStartTime > MAX_EXECUTION_MS) break;
        if (!canDispatch('JOB_APP').allowed) break;

        const pkg = generateApplicationPackage(job);
        const res = await sendApplicationOnBehalf(job, pkg, undefined, 'JOB_APP');

        const record: ApplicationRecord = {
          id: `cron-app-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          type: 'JOB_APP',
          messageId: res.messageId,
          jobId: job.id,
          company: job.company,
          jobTitle: job.title,
          recipientEmail: res.targetCompanyEmail || res.recipient,
          companyEmailPicked: res.targetCompanyEmail || res.recipient,
          actualDeliveredTo: res.actualDeliveredTo,
          deliveryMode: res.deliveryMode,
          mailtoUrl: res.mailtoUrl,
          applyUrl: job.applyUrl,
          canonicalJobUrl: canonicalizeJobUrl(job.applyUrl || job.url),
          subject: res.subject,
          status: res.success ? 'SENT' : 'FAILED',
          sentAt: new Date().toISOString(),
          cvAttached: res.cvAttached,
          mxVerified: res.mxVerified,
          errorMessage: res.error,
          complianceNotes: res.instructionsApplied,
        };

        await recordApplicationAsync(record);

        if (res.success) {
          autoDispatched.push(`${job.company} (${job.title}) -> ${res.recipient}`);
          await appendEngineLog({
            level: 'SUCCESS',
            category: 'DISPATCH',
            company: job.company,
            jobTitle: job.title,
            target: res.recipient,
            message: `[CRON] Verified email sent to ${res.recipient}`,
          });
        } else {
          failedDispatches.push(`${job.company}: ${res.error || 'Failed'}`);
          await appendEngineLog({
            level: 'ERROR',
            category: res.mxVerified ? 'DISPATCH' : 'MX_VERIFY',
            company: job.company,
            jobTitle: job.title,
            target: res.recipient,
            message: `[CRON] Delivery failed or blocked`,
            detail: res.error || res.note,
          });
        }
      }

      // 3. Collect high-match FORM_ONLY jobs and send Olumide a Form Reminder digest!
      if (Date.now() - cronStartTime < MAX_EXECUTION_MS) {
        const formOnlyJobs = scanResult.matchedJobs.filter(
          (j) =>
            j.instructions?.applicationRoute === 'FORM_ONLY' &&
            j.matchScore >= 80 &&
            j.safety?.riskLevel === 'VERIFIED_SAFE' &&
            !isAlreadyApplied(j.id, j.company, j.title, undefined, j.applyUrl || j.url)
        );

        const formTargets = selectDiverseUniqueCompanies(formOnlyJobs, 5);
        const reminderItems: FormReminderItem[] = [];

        for (const job of formTargets) {
          const pkg = generateApplicationPackage(job);
          reminderItems.push({ job, pkg });

          const remRecord: ApplicationRecord = {
            id: `cron-form-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            type: 'FORM_REMINDER',
            jobId: job.id,
            company: job.company,
            jobTitle: job.title,
            recipientEmail: '',
            actualDeliveredTo: recipient,
            deliveryMode: 'FORM_REMINDER_EMAIL',
            applyUrl: job.applyUrl || job.url,
            canonicalJobUrl: canonicalizeJobUrl(job.applyUrl || job.url),
            subject: `Form Apply Reminder: ${job.title} at ${job.company}`,
            status: 'FORM_REMINDER',
            sentAt: new Date().toISOString(),
            cvAttached: pkg.recommendedCVFile,
            hookPitch: pkg.hookPitch,
            prewrittenAnswers: pkg.instructions.requiredAnswers,
            complianceNotes: pkg.instructions.detectedInstructions,
          };

          const saved = await recordApplicationAsync(remRecord);
          if (!saved.duplicateBlocked) {
            formRemindersLogged.push(`${job.company} (${job.title})`);
          }
        }

        if (reminderItems.length > 0) {
          const remDispatch = await sendFormReminderDigest(reminderItems, recipient);
          await appendEngineLog({
            level: remDispatch.success ? 'SUCCESS' : 'WARN',
            category: 'FORM_REMINDER',
            target: recipient,
            message: `[CRON] ${remDispatch.note}`,
            detail: remDispatch.error,
          });
        }
      }
    }

    const isFullRequested = req.nextUrl.searchParams.get('full') === '1';

    if (isFullRequested) {
      return NextResponse.json({
        success: true,
        timestamp: new Date().toISOString(),
        recipient,
        storageHealth,
        scannedCount: scanResult.totalScanned,
        highMatchCount: scanResult.stats.highMatchCount,
        autoAppliedJobs: autoDispatched,
        failedDispatches,
        formReminders: formRemindersLogged,
        digestDispatch: {
          success: dispatchResult.success,
          provider: dispatchResult.provider,
          recipient: dispatchResult.recipient,
          jobCount: dispatchResult.jobCount,
          note: dispatchResult.note,
        },
      });
    }

    return NextResponse.json({
      status: 'ok',
      storage: storageHealth.backend,
      scanned: scanResult.totalScanned,
      applied: autoDispatched.length,
      failed: failedDispatches.length,
      formReminders: formRemindersLogged.length,
      digest: dispatchResult.provider || 'SENT',
      durationMs: Date.now() - cronStartTime,
    });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : 'Cron job execution failed';
    console.error('Cron job error:', errorMsg);
    await appendEngineLog({
      level: 'ERROR',
      category: 'DISPATCH',
      message: 'Daily cron failed',
      detail: errorMsg,
    });
    return NextResponse.json(
      { success: false, error: errorMsg, status: 'error' },
      { status: 500 }
    );
  }
}
