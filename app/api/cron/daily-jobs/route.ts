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
 * Dual-Track Scheduled Sweep (invoked by Cloudflare Cron Trigger 3x/day or on-demand):
 * Track A: Discovers real SMBs via OpenStreetMap, audits live websites, drafts personalized
 *          human pitches via Cloudflare Workers AI, and queues in D1 (or sends if AUTOPILOT_MODE=AUTO).
 * Track B: Scans cleaned remote engineering feeds, queues Form Reminders in D1, and sends
 *          direct-email apps when AUTOPILOT_MODE=AUTO and mailer secret is configured.
 */
async function handleScheduledSweep(req: NextRequest) {
  const startMs = Date.now();
  const autopilotMode = (getEnvVar('AUTOPILOT_MODE') || 'ASSISTED').toUpperCase();
  const recipient = req.nextUrl.searchParams.get('email') || DEFAULT_CANDIDATE.email;

  try {
    await syncPersistentHistory(undefined, true);
    const storageHealth = getStorageHealth();
    const sentToday = await d1CountSentToday();

    // Rotate through discovery presets automatically across runs
    const presetParam = req.nextUrl.searchParams.get('preset');
    const slotIndex = Math.floor(Date.now() / (4 * 3600 * 1000)) % DISCOVERY_PRESETS.length;
    const activePreset =
      DISCOVERY_PRESETS.find((p) => p.id === presetParam) || DISCOVERY_PRESETS[slotIndex];

    // ===== TRACK A: Automated Workflow-Gap Business Scout =====
    const leadsQueued: string[] = [];
    const leadsAutoSent: string[] = [];
    let outreachRemaining = Math.max(0, 12 - sentToday.outreach);

    const rawBusinesses = await discoverBusinessesFromOSM(activePreset.id, 10);
    for (const biz of rawBusinesses) {
      if (leadsQueued.length >= 3 || Date.now() - startMs > 18000) break;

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

      // In full AUTO mode, dispatch up to the safe daily outreach cap (12/day)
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

    // ===== TRACK B: Cleaned Remote Engineering Job Scout =====
    const scanResult = await fetchRemoteJobs();
    const autoDispatched: string[] = [];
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

    const selectedDirect = selectDiverseUniqueCompanies(directEmailJobs, 3);
    for (const job of selectedDirect) {
      if (Date.now() - startMs > 25000) break;
      const pkg = generateApplicationPackage(job);

      if (autopilotMode === 'AUTO' && jobAppsRemaining > 0) {
        const res = await sendApplicationOnBehalf(job, pkg, undefined, 'JOB_APP');
        if (res.mode === 'DUPLICATE_BLOCKED' || res.mode === 'SUPPRESSED') {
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
          autoDispatched.push(`${job.company} (${job.title})`);
        }
      }
    }

    // Queue top Form-Only matched engineering roles into D1
    const formOnlyJobs = scanResult.matchedJobs.filter(
      (j) =>
        j.instructions?.applicationRoute === 'FORM_ONLY' &&
        j.matchScore >= 75 &&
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
      }
    }

    if (reminderItems.length > 0) {
      await sendFormReminderDigest(reminderItems, recipient);
    }

    await appendEngineLog({
      level: 'SUCCESS',
      category: 'CRON',
      message: `Scheduled sweep (${autopilotMode}) · Preset: ${activePreset.label} · ${leadsQueued.length} business draft(s), ${leadsAutoSent.length} outreach sent, ${autoDispatched.length} job app(s) sent, ${formRemindersLogged.length} form role(s) queued`,
    });

    return NextResponse.json({
      status: 'ok',
      autopilotMode,
      storage: storageHealth.backend,
      presetUsed: activePreset.id,
      businessLeadsQueued: leadsQueued,
      businessLeadsAutoSent: leadsAutoSent,
      jobsScanned: scanResult.totalScanned,
      jobAppsSent: autoDispatched,
      formRemindersLogged,
      durationMs: Date.now() - startMs,
    });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : 'Cron sweep failed';
    await appendEngineLog({
      level: 'ERROR',
      category: 'CRON',
      message: 'Scheduled sweep error',
      detail: errorMsg,
    });
    return NextResponse.json({ status: 'error', error: errorMsg }, { status: 500 });
  }
}
