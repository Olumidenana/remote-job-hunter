import { getEnvVar } from './cf-env';

export interface QuotaStatus {
  date: string; // YYYY-MM-DD (UTC)
  totalSent: number;
  dailyLimit: number;
  remainingTotal: number;
  jobAppCount: number;
  jobAppBudget: number;
  remainingJobApps: number;
  outreachCount: number;
  outreachBudget: number;
  remainingOutreach: number;
  digestCount: number;
  isHardCapped: boolean;
  resetsAt: string;
}

// Conservative default daily cap (15/day) to protect inbox reputation & stay in Primary Inbox.
const DEFAULT_DAILY_LIMIT = 15;
const DEFAULT_JOB_APP_BUDGET = 8;
const DEFAULT_OUTREACH_BUDGET = 12;

function getUtcTodayDate(): string {
  return new Date().toISOString().split('T')[0];
}

function getNextUtcMidnight(): string {
  const tomorrow = new Date();
  tomorrow.setUTCHours(24, 0, 0, 0);
  return tomorrow.toISOString();
}

let memoryState = {
  date: getUtcTodayDate(),
  jobAppCount: 0,
  outreachCount: 0,
  digestCount: 0,
  isHardCapped: false,
};

function ensureToday() {
  const today = getUtcTodayDate();
  if (memoryState.date !== today) {
    memoryState = {
      date: today,
      jobAppCount: 0,
      outreachCount: 0,
      digestCount: 0,
      isHardCapped: false,
    };
  }
}

export function getQuotaStatus(): QuotaStatus {
  ensureToday();
  const dailyLimit = parseInt(getEnvVar('DAILY_EMAIL_QUOTA') || `${DEFAULT_DAILY_LIMIT}`, 10);
  const jobAppBudget = parseInt(getEnvVar('DAILY_JOB_APP_BUDGET') || `${DEFAULT_JOB_APP_BUDGET}`, 10);
  const outreachBudget = parseInt(getEnvVar('DAILY_OUTREACH_BUDGET') || `${DEFAULT_OUTREACH_BUDGET}`, 10);

  const totalSent = memoryState.jobAppCount + memoryState.outreachCount + (memoryState.digestCount || 0);
  const remainingTotal = Math.max(0, dailyLimit - totalSent);
  const remainingJobApps = Math.max(0, jobAppBudget - memoryState.jobAppCount);
  const remainingOutreach = Math.max(0, outreachBudget - memoryState.outreachCount);

  return {
    date: memoryState.date,
    totalSent,
    dailyLimit,
    remainingTotal: memoryState.isHardCapped ? 0 : remainingTotal,
    jobAppCount: memoryState.jobAppCount,
    jobAppBudget,
    remainingJobApps: memoryState.isHardCapped ? 0 : Math.min(remainingJobApps, remainingTotal),
    outreachCount: memoryState.outreachCount,
    outreachBudget,
    remainingOutreach: memoryState.isHardCapped ? 0 : Math.min(remainingOutreach, remainingTotal),
    digestCount: memoryState.digestCount || 0,
    isHardCapped: memoryState.isHardCapped || remainingTotal <= 0,
    resetsAt: getNextUtcMidnight(),
  };
}

export function canDispatch(type: 'JOB_APP' | 'OUTREACH' | 'DIGEST'): {
  allowed: boolean;
  reason?: string;
  remaining: number;
} {
  const status = getQuotaStatus();

  if (status.isHardCapped || status.remainingTotal <= 0) {
    return {
      allowed: false,
      reason: `Daily deliverability cap reached (${status.totalSent}/${status.dailyLimit} emails today). Resets at 00:00 UTC.`,
      remaining: 0,
    };
  }

  if (type === 'DIGEST') {
    return { allowed: true, remaining: status.remainingTotal };
  }

  if (type === 'JOB_APP' && status.remainingJobApps <= 0) {
    return {
      allowed: false,
      reason: `Daily Job Application budget reached (${status.jobAppCount}/${status.jobAppBudget}).`,
      remaining: 0,
    };
  }

  if (type === 'OUTREACH' && status.remainingOutreach <= 0) {
    return {
      allowed: false,
      reason: `Daily Business Outreach budget reached (${status.outreachCount}/${status.outreachBudget}).`,
      remaining: 0,
    };
  }

  return {
    allowed: true,
    remaining: type === 'JOB_APP' ? status.remainingJobApps : status.remainingOutreach,
  };
}

export function recordDispatchSuccess(type: 'JOB_APP' | 'OUTREACH' | 'DIGEST') {
  ensureToday();
  if (type === 'JOB_APP') memoryState.jobAppCount += 1;
  else if (type === 'OUTREACH') memoryState.outreachCount += 1;
  else if (type === 'DIGEST') memoryState.digestCount += 1;
}

export function markResendDailyLimitExceeded() {
  ensureToday();
  memoryState.isHardCapped = true;
}

export async function paceResendDispatch(ms: number = 650): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
