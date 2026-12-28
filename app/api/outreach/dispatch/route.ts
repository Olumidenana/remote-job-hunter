import { NextRequest, NextResponse } from 'next/server';
import { OutreachTarget, generateDiagnosticPitch } from '@/lib/outreach-engine';
import { sendApplicationOnBehalf } from '@/lib/outbound-mailer';
import { checkSuppression } from '@/lib/suppression-list';
import {
  recordApplicationAsync,
  isAlreadyApplied,
  syncPersistentHistory,
  canonicalizeJobUrl,
  appendEngineLog,
  getEngineLogs,
} from '@/lib/tracker';
import { RemoteJob, ApplicationPackage, ApplicationRecord } from '@/types/job';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const { target }: { target: OutreachTarget } = await req.json();

    if (!target || !target.company || !target.contactEmail) {
      return NextResponse.json(
        { success: false, error: 'A real company name and verified contact email are required.' },
        { status: 400 }
      );
    }

    await syncPersistentHistory(undefined, true);

    const sup = checkSuppression({ company: target.company, recipientEmail: target.contactEmail, jobUrl: target.domain });
    if (sup.suppressed) {
      await appendEngineLog({
        level: 'WARN',
        category: 'DEDUP',
        company: target.company,
        target: target.contactEmail,
        message: sup.reason || 'Suppressed Do-Not-Contact target blocked',
      });
      return NextResponse.json(
        { success: false, suppressed: true, error: sup.reason, logs: getEngineLogs() },
        { status: 403 }
      );
    }

    if (isAlreadyApplied(target.id, target.company, undefined, target.contactEmail, target.domain)) {
      const msg = `Duplicate blocked: "${target.company}" (${target.contactEmail}) was already contacted.`;
      await appendEngineLog({
        level: 'WARN',
        category: 'DEDUP',
        company: target.company,
        target: target.contactEmail,
        message: msg,
      });
      return NextResponse.json(
        {
          success: false,
          duplicateBlocked: true,
          error: msg,
          logs: getEngineLogs(),
        },
        { status: 409 }
      );
    }

    const pitchPkg = generateDiagnosticPitch(target);

    const pseudoJob: RemoteJob = {
      id: target.id,
      title: `Architectural Diagnostic: ${target.urgencyHook}`,
      company: target.company,
      location: 'Global Proactive Outreach',
      isWorldwide: true,
      url: `https://${target.domain}`,
      applyUrl: `mailto:${target.contactEmail}`,
      source: 'Direct',
      tags: [target.sector.toLowerCase(), 'architecture', 'systems'],
      description: target.diagnosedProblem,
      publishedAt: new Date().toISOString(),
      matchScore: 98,
      matchReasons: [target.urgencyHook],
      synergyStack: ['Full-Stack Systems', 'API Reliability'],
    };

    const applicationPkg: ApplicationPackage = {
      jobId: target.id,
      jobTitle: `Strategic Architecture Diagnostic`,
      company: target.company,
      recipientEmail: target.contactEmail,
      subject: pitchPkg.subject,
      hookPitch: pitchPkg.hookPitch,
      fullCoverLetter: pitchPkg.fullBody,
      mailtoUrl: pitchPkg.mailtoUrl,
      recommendedCVFile: pitchPkg.recommendedCVFile,
      recommendedCVName: pitchPkg.recommendedCVName,
      instructions: {
        recipientEmail: target.contactEmail,
        emailSource: 'EXPLICIT_BODY',
        applicationRoute: 'DIRECT_EMAIL',
        secretCodeWords: [],
        detectedInstructions: [`Verified custom outreach for ${target.sector}`],
        requiredAnswers: [],
        recommendedCV: target.recommendedCV,
        recommendedCVFile: pitchPkg.recommendedCVFile,
        hasDirectEmail: true,
        complianceConfidence: 100,
      },
      atsAnalysis: {
        atsScore: 98,
        matchingKeywords: ['systems', 'architecture'],
        missingKeywords: [],
        recommendedHeadline: 'Full-Stack Systems Engineer',
        tailoredSummary: pitchPkg.hookPitch,
      },
      safety: {
        safetyScore: 100,
        riskLevel: 'VERIFIED_SAFE',
        flags: [],
        reasons: ['User-verified target'],
        isVerifiedCompany: true,
      },
    };

    const dispatchResult = await sendApplicationOnBehalf(pseudoJob, applicationPkg, target.contactEmail, 'OUTREACH');

    if (dispatchResult.mode === 'DUPLICATE_BLOCKED' || dispatchResult.mode === 'SUPPRESSED') {
      await appendEngineLog({
        level: 'WARN',
        category: 'DEDUP',
        company: target.company,
        target: target.contactEmail,
        message: dispatchResult.error || 'Duplicate/Suppressed target blocked before sending',
      });
      return NextResponse.json(
        {
          success: false,
          duplicateBlocked: dispatchResult.mode === 'DUPLICATE_BLOCKED',
          suppressed: dispatchResult.mode === 'SUPPRESSED',
          error: dispatchResult.error || dispatchResult.note,
          logs: getEngineLogs(),
        },
        { status: dispatchResult.mode === 'SUPPRESSED' ? 403 : 409 }
      );
    }

    const record: ApplicationRecord = {
      id: dispatchResult.lockRecordId || `outreach-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      type: 'OUTREACH',
      sector: target.sector,
      urgencyHook: target.urgencyHook,
      flagshipUsed: target.candidateFlagshipUsed,
      diagnosedProblem: target.diagnosedProblem,
      messageId: dispatchResult.messageId,
      jobId: target.id,
      company: target.company,
      jobTitle: `Diagnostic Pitch: ${target.sector}`,
      recipientEmail: target.contactEmail,
      companyEmailPicked: target.contactEmail,
      actualDeliveredTo: dispatchResult.actualDeliveredTo,
      deliveryMode: dispatchResult.deliveryMode,
      mailtoUrl: pitchPkg.mailtoUrl,
      applyUrl: `https://${target.domain}`,
      canonicalJobUrl: canonicalizeJobUrl(`https://${target.domain}`),
      subject: pitchPkg.subject,
      status: dispatchResult.success ? 'SENT' : 'FAILED',
      sentAt: new Date().toISOString(),
      cvAttached: pitchPkg.recommendedCVFile,
      mxVerified: dispatchResult.mxVerified,
      errorMessage: dispatchResult.error,
      complianceNotes: [
        `Urgency Hook: ${target.urgencyHook}`,
        `Flagship Cited: ${target.candidateFlagshipUsed}`,
      ],
    };

    if (!dispatchResult.supabaseLocked) {
      await recordApplicationAsync(record);
    }
    await appendEngineLog({
      level: dispatchResult.success ? 'SUCCESS' : 'ERROR',
      category: dispatchResult.mxVerified ? 'DISPATCH' : 'MX_VERIFY',
      company: target.company,
      target: target.contactEmail,
      message: dispatchResult.success
        ? `Custom outreach verified (MX ok) and sent to ${target.contactEmail}`
        : dispatchResult.error || 'Outreach dispatch failed',
      detail: dispatchResult.note,
    });

    if (!dispatchResult.success) {
      return NextResponse.json(
        {
          success: false,
          error: dispatchResult.error || dispatchResult.note || 'Outreach dispatch failed',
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
      mailtoUrl: pitchPkg.mailtoUrl,
      message: `Verified outreach sent to ${target.company} (${target.contactEmail})!`,
    });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : 'Failed to dispatch outreach';
    return NextResponse.json({ success: false, error: errorMsg, logs: getEngineLogs() }, { status: 500 });
  }
}
