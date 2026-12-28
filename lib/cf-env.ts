export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: boolean }>;
  run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}

export interface D1DatabaseBinding {
  prepare(query: string): D1PreparedStatement;
}

export interface WorkersAIBinding {
  run(
    model: string,
    inputs: {
      messages?: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
      prompt?: string;
      max_tokens?: number;
      temperature?: number;
    }
  ): Promise<{ response?: string; choices?: Array<{ message?: { content?: string } }> }>;
}

export interface CloudflareWorkerEnv {
  DB?: D1DatabaseBinding;
  AI?: WorkersAIBinding;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  GMAIL_APP_PASSWORD?: string;
  GMAIL_USER?: string;
  AUTOPILOT_MODE?: string; // 'ASSISTED' | 'AUTO'
  CRON_SECRET?: string;
  DAILY_EMAIL_QUOTA?: string;
  DAILY_JOB_APP_BUDGET?: string;
  DAILY_OUTREACH_BUDGET?: string;
  NEXT_PUBLIC_APP_URL?: string;
  [key: string]: unknown;
}

const GLOBAL_ENV_KEY = '__RJH_CF_ENV__';

export function setCloudflareEnv(env: CloudflareWorkerEnv): void {
  (globalThis as Record<string, unknown>)[GLOBAL_ENV_KEY] = env;
}

export function getCloudflareEnv(): CloudflareWorkerEnv | null {
  const g = globalThis as Record<string, unknown>;
  const existing = g[GLOBAL_ENV_KEY] as CloudflareWorkerEnv | undefined;
  if (existing && (existing.DB || existing.AI || existing.RESEND_API_KEY || existing.AUTOPILOT_MODE)) {
    return existing;
  }
  return null;
}

export function getEnvVar(name: string): string | undefined {
  const cfEnv = getCloudflareEnv();
  if (cfEnv && typeof cfEnv[name] === 'string' && (cfEnv[name] as string).length > 0) {
    return cfEnv[name] as string;
  }
  if (typeof process !== 'undefined' && process.env && process.env[name]) {
    return process.env[name];
  }
  return undefined;
}
