import { NextResponse } from 'next/server';
import { getQuotaStatus } from '@/lib/quota-tracker';
import { d1CountSentToday, getD1 } from '@/lib/d1-client';
import { getEnvVar } from '@/lib/cf-env';

export const dynamic = 'force-dynamic';

export async function GET() {
  const baseQuota = getQuotaStatus();
  const d1Today = getD1() ? await d1CountSentToday() : null;

  const jobAppCount = d1Today ? Math.max(baseQuota.jobAppCount, d1Today.jobApps) : baseQuota.jobAppCount;
  const outreachCount = d1Today ? Math.max(baseQuota.outreachCount, d1Today.outreach) : baseQuota.outreachCount;
  const totalSent = jobAppCount + outreachCount + (baseQuota.digestCount || 0);

  const quota = {
    ...baseQuota,
    jobAppCount,
    outreachCount,
    totalSent,
    remainingTotal: Math.max(0, baseQuota.dailyLimit - totalSent),
    remainingJobApps: Math.max(0, baseQuota.jobAppBudget - jobAppCount),
    remainingOutreach: Math.max(0, baseQuota.outreachBudget - outreachCount),
  };

  const apiKey = getEnvVar('RESEND_API_KEY');
  const autopilotMode = (getEnvVar('AUTOPILOT_MODE') || 'ASSISTED').toUpperCase();

  return NextResponse.json({
    success: true,
    quota,
    autopilotMode,
    d1Connected: Boolean(getD1()),
    hasResendKey: Boolean(apiKey),
    resendStatus: apiKey ? 'CONFIGURED' : 'NO_KEY',
  });
}
