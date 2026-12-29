import { NextRequest, NextResponse } from 'next/server';
import { fetchRemoteJobs } from '@/lib/job-engine';
import { DEFAULT_CANDIDATE } from '@/lib/profile';
import { generateApplicationPackage } from '@/lib/pitch-generator';
import {
  sendApplicationOnBehalf,
  sendFormReminderDigest,
  sendPlainPersonalOutreach,
  FormReminderItem,
} from '@/lib/outbound-mailer';
import {
  DISCOVERY_PRESETS,
  auditBusinessWebsite,
  discoverBusinessesFromOSM,
} from '@/lib/website-auditor';
import {
  d1CountSentToday,
  d1HasLeadDomain,
  d1UpdateWorkflowLeadStatus,
  d1UpsertWorkflowLead,
} from '@/lib/d1-client';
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
import { getEnvVar } from '@/lib/cf-env';
import { checkSuppression } from '@/lib/suppression-list';
import { syncApplicationToGoogleSheet } from '@/lib/google-sheets-sync';
import { RemoteJob, ApplicationRecord } from '@/types/job';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  return handleScheduledSweep(req);
}

export async function POST(req: NextRequest) {
  return handleScheduledSweep(req);
}

function selectDiverseUniqueCompanies(jobs: RemoteJob[], limit: number): RemoteJob[] {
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
    if (isAlreadyApplied(job.id, job.company, job.title, job.instructions?.recipientEmail, job.applyUrl || job.url)) {
      continue;
    }
    if (cNorm) seenCompanies.add(cNorm);
    if (domain) seenDomains.add(domain);
    selected.push(job);
    if (selected.length >= limit) break;
  }

  return selected;
}

/**
 * Scheduled Sweep (Vercel Cron / Cloudflare Cron / Manual Trigger):
 *
 * PRIORITY 1 — Verified Remote Engineering Job Applications + Form Reminders:
 *   Runs FIRST so slow third-party scrapers never cause a serverless timeout before jobs dispatch.
 *   Every external email MUST pass ALL 5 unbypassable Fail-Closed Anti-Spam Gates inside
 *   `sendApplicationOnBehalf()` (Permanent DNC suppression for Osean Labs K.K., explicit email only,
 *   live DNS MX verification, Live Gmail `[Gmail]/Sent Mail` IMAP check / D1 atomic lock, and fail-closed).
 *
 * PRIORITY 2 — Workflow-Gap SMB Business Scout (optional / remaining time budget):
 *   Queues audited SMB drafts in D1; only auto-sends if AUTOPILOT_MODE=AUTO.
 */
async function handleScheduledSweep(req: NextRequest) {
  const startMs = Date.now();
  const autopilotMode = (getEnvVar('AUTOPILOT_MODE') || 'ASSISTED').toUpperCase();
  const isPaused = autopilotMode === 'PAUSED' || autopilotMode === 'OFF';
  const isDigestOnly =
    req.nextUrl.searchParams.get('digestOnly') === '1' ||
    req.nextUrl.searchParams.get('digestOnly') === 'true';
  const recipient = req.nextUrl.searchParams.get('email') || DEFAULT_CANDIDATE.email;

  try {
    await syncPersistentHistory(undefined, true);
    const storageHealth = getStorageHealth();
    const sentToday = await d1CountSentToday();

    // ===== PRIORITY 1: Verified Remote Engineering Job Dispatch & Form Reminders =====
    const scanResult = await fetchRemoteJobs();
    const autoDispatched: string[] = [];
    const blockedDuplicates: string[] = [];
    const failedDispatches: string[] = [];
    const formRemindersLogged: string[] = [];
    let jobAppsRemaining = Math.max(0, 10 - sentToday.jobApps);

    const directEmailJobs = scanResult.matchedJobs.filter(
      (j) =>
        j.instructions?.applicationRoute === 'DIRECT_EMAIL' &&
        j.instructions?.hasDirectEmail &&
        Boolean(j.instructions?.recipientEmail) &&
        j.matchScore >= 75 &&
        j.safety?.riskLevel === 'VERIFIED_SAFE' &&
        !isAlreadyApplied(j.id, j.company, j.title, j.instructions?.recipientEmail, j.applyUrl || j.url)
    );

    const batchLimit = parseInt(
      req.nextUrl.searchParams.get('limit') || getEnvVar('CRON_AUTO_APPLY_LIMIT') || '3',
      10
    );

    if (!isPaused && !isDigestOnly && jobAppsRemaining > 0 && batchLimit > 0) {
      const selectedDirect = selectDiverseUniqueCompanies(
        directEmailJobs,
        Math.min(batchLimit, jobAppsRemaining)
      );

      for (const job of selectedDirect) {
        if (Date.now() - startMs > 22000) break;
        const pkg = generateApplicationPackage(job);

        // Protected by all 5 fail-closed gates (Osean Labs DNC + MX + Gmail Sent IMAP + D1/Supabase lock)
        const res = await sendApplicationOnBehalf(job, pkg, undefined, 'JOB_APP');

        if (res.mode === 'DUPLICATE_BLOCKED' || res.mode === 'SUPPRESSED') {
          blockedDuplicates.push(`${job.company}: ${res.error || res.mode}`);
          await appendEngineLog({
            level: 'WARN',
            category: 'DEDUP',
            company: job.company,
            jobTitle: job.title,
            target: res.recipient,
            message: `[CRON] ${res.error || 'Duplicate/Suppressed target blocked before sending'}`,
          });
          continue;
        }

        const record: ApplicationRecord = {
          id: res.lockRecordId || `cron-app-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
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

        if (!res.lockedInDb) {
          await recordApplicationAsync(record);
        }

        if (res.success) {
          jobAppsRemaining -= 1;
          autoDispatched.push(`${job.company} (${job.title}) -> ${res.recipient}`);
          await syncApplicationToGoogleSheet({
            company: job.company,
            jobTitle: job.title,
            tier: job.opportunityTier || 'STRONG_FIT',
            matchScore: job.matchScore,
            channel: 'DIRECT_EMAIL',
            status: 'SENT',
            target: res.recipient,
            cvAttached: res.cvAttached,
            notes: res.note,
          });
          await appendEngineLog({
            level: 'SUCCESS',
            category: 'DISPATCH',
            company: job.company,
            jobTitle: job.title,
            target: res.recipient,
            message: `[CRON] Verified email sent to ${res.recipient}`,
            detail: res.note,
          });
        } else {
          failedDispatches.push(`${job.company}: ${res.error || 'Failed'}`);
          await appendEngineLog({
            level: 'ERROR',
            category: res.deliveryMode === 'BLOCKED_NO_PERSISTENT_DEDUP' ? 'STORAGE' : res.mxVerified ? 'DISPATCH' : 'MX_VERIFY',
            company: job.company,
            jobTitle: job.title,
            target: res.recipient,
            message: `[CRON] Delivery blocked/failed`,
            detail: res.error || res.note,
          });
        }
      }
    }

    // Queue top Form-Only matched engineering roles (including high-upside Stretch roles >= 60%)
    if (!isDigestOnly && Date.now() - startMs < 26000) {
      const formOnlyJobs = scanResult.matchedJobs.filter(
        (j) =>
          j.instructions?.applicationRoute === 'FORM_ONLY' &&
          j.matchScore >= 60 &&
          j.safety?.riskLevel === 'VERIFIED_SAFE' &&
          !isAlreadyApplied(j.id, j.company, j.title, undefined, j.applyUrl || j.url)
      );

      const formTargets = selectDiverseUniqueCompanies(formOnlyJobs, 4);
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
          subject: `Form Apply Ready: ${job.title} at ${job.company}`,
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
          await syncApplicationToGoogleSheet({
            company: job.company,
            jobTitle: job.title,
            tier: job.opportunityTier || 'STRONG_FIT',
            matchScore: job.matchScore,
            channel: 'FORM_REMINDER',
            status: 'FORM_REMINDER',
            target: job.applyUrl || job.url,
            cvAttached: pkg.recommendedCVFile,
            notes: job.stretchBridgeNote || 'Web form application reminder queued',
          });
        }
      }

      if (reminderItems.length > 0) {
        await sendFormReminderDigest(reminderItems, recipient);
      }
    }

    // ===== PRIORITY 2: Optional Workflow-Gap SMB Business Scout (only if D1 or explicit flag & time remains) =====
    const leadsQueued: string[] = [];
    const leadsAutoSent: string[] = [];
    const presetParam = req.nextUrl.searchParams.get('preset');
    const slotIndex = Math.floor(Date.now() / (4 * 3600 * 1000)) % DISCOVERY_PRESETS.length;
    const activePreset =
      DISCOVERY_PRESETS.find((p) => p.id === presetParam) || DISCOVERY_PRESETS[slotIndex];

    const shouldRunScout =
      (storageHealth.backend === 'CLOUDFLARE_D1' || req.nextUrl.searchParams.get('includeScout') === '1') &&
      Date.now() - startMs < 18000;

    if (shouldRunScout) {
      let outreachRemaining = Math.max(0, 12 - sentToday.outreach);
      const rawBusinesses = await discoverBusinessesFromOSM(activePreset.id, 8);
      for (const biz of rawBusinesses) {
        if (leadsQueued.length >= 3 || Date.now() - startMs > 28000) break;

        let domain = '';
        try {
          domain = new URL(biz.website).hostname.replace(/^www\./, '').toLowerCase();
        } catch {
          continue;
        }
        if (await d1HasLeadDomain(domain)) continue;

        const lead = await auditBusinessWebsite({
          businessName: biz.name,
          websiteUrl: biz.website,
          niche: biz.niche,
          region: biz.region,
          knownEmail: biz.emailFromDirectory,
        });

        if (!lead) continue;
        await d1UpsertWorkflowLead(lead);
        leadsQueued.push(`${lead.businessName} (${lead.domain})`);

        if (autopilotMode === 'AUTO' && outreachRemaining > 0 && lead.contactEmail && lead.mxVerified) {
          const res = await sendPlainPersonalOutreach({
            recipientEmail: lead.contactEmail,
            subject: lead.pitchSubject,
            textBody: lead.pitchBody,
            companyName: lead.businessName,
          });
          await d1UpdateWorkflowLeadStatus(lead.id, {
            status: res.success ? 'SENT' : 'DRAFT',
            messageId: res.messageId,
            errorMessage: res.error,
            sentAt: res.success ? new Date().toISOString() : undefined,
          });
          if (res.success) {
            outreachRemaining -= 1;
            leadsAutoSent.push(`${lead.businessName} -> ${lead.contactEmail}`);
          }
        }
      }
    }

    await appendEngineLog({
      level: 'SUCCESS',
      category: 'CRON',
      message: `Scheduled sweep (${autopilotMode}) · ${autoDispatched.length} verified job app(s) sent, ${blockedDuplicates.length} duplicate/DNC blocked, ${failedDispatches.length} failed, ${formRemindersLogged.length} form reminder(s) queued`,
    });

    return NextResponse.json({
      status: 'ok',
      autopilotMode,
      storage: storageHealth.backend,
      scanned: scanResult.totalScanned,
      directEmailCandidates: directEmailJobs.length,
      jobAppsAutoSent: autoDispatched,
      blockedDuplicates,
      failedDispatches,
      formRemindersQueued: formRemindersLogged,
      businessLeadsQueued: leadsQueued,
      businessLeadsAutoSent: leadsAutoSent,
      durationMs: Date.now() - startMs,
    });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : 'Cron job execution failed';
    console.error('Cron job error:', errorMsg);
    await appendEngineLog({
      level: 'ERROR',
      category: 'CRON',
      message: 'Scheduled cron sweep failed',
      detail: errorMsg,
    });
    return NextResponse.json({ success: false, error: errorMsg, status: 'error' }, { status: 500 });
  }
}
