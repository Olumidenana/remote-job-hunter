import { NextRequest, NextResponse } from 'next/server';
import { ApplicationRecord, RemoteJob } from '@/types/job';
import { generateApplicationPackage } from '@/lib/pitch-generator';
import { sendApplicationOnBehalf } from '@/lib/outbound-mailer';
import { checkSuppression } from '@/lib/suppression-list';
import { syncApplicationToGoogleSheet } from '@/lib/google-sheets-sync';
import {
  recordApplicationAsync,
  syncPersistentHistory,
  isAlreadyApplied,
  canonicalizeJobUrl,
  appendEngineLog,
  getEngineLogs,
} from '@/lib/tracker';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const { job, overrideRecipient }: { job: RemoteJob; overrideRecipient?: string } = await req.json();

    if (!job || !job.title || !job.company) {
      return NextResponse.json(
        { success: false, error: 'Invalid job data provided' },
        { status: 400 }
      );
    }

    await syncPersistentHistory(undefined, true);

    const targetEmail = (overrideRecipient || job.instructions?.recipientEmail || '').trim().toLowerCase();

    const sup = checkSuppression({ company: job.company, recipientEmail: targetEmail, jobUrl: job.applyUrl || job.url });
    if (sup.suppressed) {
      await appendEngineLog({
        level: 'WARN',
        category: 'DEDUP',
        company: job.company,
        jobTitle: job.title,
        target: targetEmail || job.applyUrl,
        message: sup.reason || 'Suppressed employer blocked',
      });
      return NextResponse.json(
        { success: false, suppressed: true, error: sup.reason, logs: getEngineLogs() },
        { status: 403 }
      );
    }

    // Strict deduplication check before sending
    if (isAlreadyApplied(job.id, job.company, job.title, targetEmail, job.applyUrl || job.url)) {
      const msg = `Duplicate blocked: you already applied to or logged a reminder for ${job.company} (${job.title}).`;
      await appendEngineLog({
        level: 'WARN',
        category: 'DEDUP',
        company: job.company,
        jobTitle: job.title,
        target: targetEmail || job.applyUrl,
        message: msg,
      });
      return NextResponse.json(
        { success: false, duplicateBlocked: true, error: msg, logs: getEngineLogs() },
        { status: 409 }
      );
    }

    const pkg = generateApplicationPackage(job);
    const dispatchResult = await sendApplicationOnBehalf(job, pkg, overrideRecipient);

    if (dispatchResult.mode === 'DUPLICATE_BLOCKED' || dispatchResult.mode === 'SUPPRESSED') {
      await appendEngineLog({
        level: 'WARN',
        category: 'DEDUP',
        company: job.company,
        jobTitle: job.title,
        target: dispatchResult.recipient || job.applyUrl,
        message: dispatchResult.error || 'Duplicate/Suppressed target blocked before sending',
      });
      return NextResponse.json(
        {
          success: false,
          duplicateBlocked: dispatchResult.mode === 'DUPLICATE_BLOCKED',
          suppressed: dispatchResult.mode === 'SUPPRESSED',
          error: dispatchResult.error || dispatchResult.note,
          dispatch: dispatchResult,
          logs: getEngineLogs(),
        },
        { status: dispatchResult.mode === 'SUPPRESSED' ? 403 : 409 }
      );
    }

    const record: ApplicationRecord = {
      id: dispatchResult.lockRecordId || `app-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      type: 'JOB_APP',
      messageId: dispatchResult.messageId,
      jobId: job.id,
      company: job.company,
      jobTitle: job.title,
      recipientEmail: dispatchResult.targetCompanyEmail || dispatchResult.recipient,
      companyEmailPicked: dispatchResult.targetCompanyEmail || dispatchResult.recipient,
      actualDeliveredTo: dispatchResult.actualDeliveredTo,
      deliveryMode: dispatchResult.deliveryMode,
      mailtoUrl: dispatchResult.mailtoUrl,
      applyUrl: job.applyUrl,
      canonicalJobUrl: canonicalizeJobUrl(job.applyUrl || job.url),
      subject: dispatchResult.subject,
      status: dispatchResult.success ? 'SENT' : 'FAILED',
      sentAt: new Date().toISOString(),
      cvAttached: dispatchResult.cvAttached,
      mxVerified: dispatchResult.mxVerified,
      errorMessage: dispatchResult.error,
      complianceNotes: dispatchResult.instructionsApplied,
    };

    if (!dispatchResult.lockedInDb) {
      await recordApplicationAsync(record);
    }
    if (dispatchResult.success) {
      await syncApplicationToGoogleSheet({
        company: job.company,
        jobTitle: job.title,
        tier: job.opportunityTier || 'STRONG_FIT',
        matchScore: job.matchScore,
        channel: 'DIRECT_EMAIL',
        status: 'SENT',
        target: dispatchResult.recipient,
        cvAttached: dispatchResult.cvAttached,
        notes: dispatchResult.note,
      });
    }
    await appendEngineLog({
      level: dispatchResult.success ? 'SUCCESS' : 'ERROR',
      category: dispatchResult.mxVerified ? 'DISPATCH' : 'MX_VERIFY',
      company: job.company,
      jobTitle: job.title,
      target: dispatchResult.recipient || job.applyUrl,
      message: dispatchResult.success
        ? `Manual application sent to ${dispatchResult.recipient}`
        : dispatchResult.error || 'Email dispatch failed',
      detail: dispatchResult.note,
    });

    if (!dispatchResult.success) {
      return NextResponse.json(
        {
          success: false,
          error: dispatchResult.error || dispatchResult.note || 'Email dispatch failed',
          dispatch: dispatchResult,
          record,
          logs: getEngineLogs(),
        },
        { status: dispatchResult.mxVerified ? 502 : 422 }
      );
    }

    return NextResponse.json({
      success: true,
      dispatch: dispatchResult,
      record,
      logs: getEngineLogs(),
    });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : 'Failed to dispatch application email';
    await appendEngineLog({
      level: 'ERROR',
      category: 'DISPATCH',
      message: 'Unhandled send error',
      detail: errorMsg,
    });
    return NextResponse.json(
      { success: false, error: errorMsg, logs: getEngineLogs() },
      { status: 500 }
    );
  }
}
