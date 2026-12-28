import fs from 'fs';
import path from 'path';
import { ApplicationRecord, EngineLogEvent, StorageHealth } from '@/types/job';
import {
  getD1,
  d1FetchApplications,
  d1InsertApplication,
  d1AcquireAtomicSendLock,
  d1FinalizeAtomicSendLock,
  d1FetchLogs,
  d1InsertLog,
} from './d1-client';

// On Vercel serverless, filesystem is read-only except /tmp (which resets on cold starts!)
const IS_VERCEL = Boolean(process.env.VERCEL);
const BASE_DIR = IS_VERCEL ? '/tmp' : process.cwd();
const DATA_DIR = path.join(BASE_DIR, 'data');
const OUTBOX_FILE = path.join(DATA_DIR, 'outbox.json');
const LOGS_FILE = path.join(DATA_DIR, 'engine-logs.json');

const DEFAULT_USER_ID = 'owner';

// Public consumer webmail domains and aggregator/ATS platforms that must NOT be blocked domain-wide
const IGNORED_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.uk',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'proton.me',
  'protonmail.com',
  'resend.dev',
  'resend.com',
  'aol.com',
  'mail.com',
  'zoho.com',
  'fastmail.com',
  'yandex.com',
  'gmx.com',
  // Job boards and ATS aggregators
  'weworkremotely.com',
  'remotive.com',
  'remoteok.com',
  'remoteok.io',
  'arbeitnow.com',
  'jobicy.com',
  'hiringcafe.com',
  'ycombinator.com',
  'news.ycombinator.com',
  'github.com',
  'linkedin.com',
  'indeed.com',
  'glassdoor.com',
  'ziprecruiter.com',
  'greenhouse.io',
  'boards.greenhouse.io',
  'job-boards.greenhouse.io',
  'lever.co',
  'jobs.lever.co',
  'ashbyhq.com',
  'jobs.ashbyhq.com',
  'workable.com',
  'apply.workable.com',
  'breezy.hr',
  'smartrecruiters.com',
  'jobvite.com',
  'workday.com',
  'myworkdayjobs.com',
  'recruitee.com',
  'applytojob.com',
  'bamboohr.com',
  'wellfound.com',
]);

const CORPORATE_SUFFIX_REGEX = /\b(inc|incorporated|corp|corporation|llc|ltd|limited|gmbh|ag|k\.?k\.?|kk|pty|pte|bv|sarl|sas|srl|oy|ab|sdn|bhd|technologies|technology|tech|labs|holdings|group|software|solutions|consulting|enterprises|international|global|co)\b/gi;

// Statuses that count as "already applied/processed" for strict deduplication.
// LOCKED_SENDING prevents concurrent/overlapping runs from double-sending.
// FAILED records are logged visibly for debugging, but do NOT falsely claim the job was sent.
const DEDUP_LOCKED_STATUSES = new Set<ApplicationRecord['status']>([
  'LOCKED_SENDING',
  'SENT',
  'FORM_REMINDER',
  'PORTAL',
]);

// In-memory cache & fast lookup sets
let memoryOutbox: ApplicationRecord[] = [];
let memoryLogs: EngineLogEvent[] = [];
let appliedJobIds = new Set<string>();
let appliedCanonicalUrls = new Set<string>();
let appliedEmails = new Set<string>();
let appliedCompanyNormalized = new Set<string>();
let appliedCompanyRoleKeys = new Set<string>();
let appliedCorporateDomains = new Set<string>();
let isInitialized = false;
let lastSyncTimestamp = 0;

function getSupabaseConfig(): { url: string; key: string } | null {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!url || !key) return null;
  return { url, key };
}

/**
 * Reports the real persistence status so the dashboard never hides ephemeral storage risks.
 */
export function getStorageHealth(): StorageHealth {
  if (getD1()) {
    return {
      backend: 'CLOUDFLARE_D1',
      isPersistent: true,
    };
  }
  if (getSupabaseConfig()) {
    return {
      backend: 'SUPABASE',
      isPersistent: true,
    };
  }
  if (IS_VERCEL) {
    return {
      backend: 'EPHEMERAL_TMP',
      isPersistent: false,
      warning:
        'No Cloudflare D1 or Supabase database configured. Serverless /tmp resets on cold starts.',
    };
  }
  return {
    backend: 'LOCAL_FILE',
    isPersistent: true,
    warning:
      'Running in local JSON mode (data/outbox.json). On Cloudflare Workers this automatically switches to D1 (remote-job-hunter-db).',
  };
}

/**
 * Normalizes company names to eliminate legal suffix variations
 * e.g. "Vexcash AG" -> "vexcash", "Stripe, Inc." -> "stripe"
 */
export function normalizeCompany(name?: string): string {
  if (!name) return '';
  let cleaned = name.toLowerCase();
  cleaned = cleaned.replace(/\([^)]*\)/g, '');
  cleaned = cleaned.replace(CORPORATE_SUFFIX_REGEX, '');
  cleaned = cleaned.replace(/\band\b/gi, '').replace(/&/g, '');
  return cleaned.replace(/[^a-z0-9]/g, '').trim();
}

export function normalizeTitle(title?: string): string {
  if (!title) return '';
  return title.toLowerCase().replace(/[^a-z0-9]/g, '').trim();
}

/**
 * Normalizes job URLs by stripping tracking query parameters (utm_*, ref, gh_src, etc.),
 * fragments, and trailing slashes so the same job from two links produces one canonical key.
 */
export function canonicalizeJobUrl(rawUrl?: string): string {
  if (!rawUrl) return '';
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('mailto:')) return trimmed.toLowerCase();
  try {
    const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    const paramsToKeep = new URLSearchParams();
    parsed.searchParams.forEach((value, key) => {
      const k = key.toLowerCase();
      if (
        !k.startsWith('utm_') &&
        k !== 'ref' &&
        k !== 'source' &&
        k !== 'src' &&
        k !== 'gh_src' &&
        k !== 'lever-source' &&
        k !== 'fbclid' &&
        k !== 'gclid'
      ) {
        paramsToKeep.append(k, value);
      }
    });
    const cleanHost = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const cleanPath = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    const qs = paramsToKeep.toString();
    return `${cleanHost}${cleanPath}${qs ? `?${qs}` : ''}`;
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, '');
  }
}

export function isCompanyMatch(companyA?: string, companyB?: string): boolean {
  const normA = normalizeCompany(companyA);
  const normB = normalizeCompany(companyB);
  if (!normA || !normB) return false;
  if (normA === normB) return true;
  if (normA.length >= 4 && normB.length >= 4) {
    if (normA.startsWith(normB) || normB.startsWith(normA)) {
      return true;
    }
  }
  return false;
}

/**
 * Extracts true corporate domain, ignoring public webmail & ATS job board hosts
 */
export function extractDomain(emailOrUrl?: string): string {
  if (!emailOrUrl) return '';
  const str = emailOrUrl.toLowerCase().trim();

  if (str.includes('@')) {
    const domain = str.split('@')[1]?.trim();
    if (domain && !IGNORED_DOMAINS.has(domain)) {
      return domain;
    }
    return '';
  }

  try {
    const url = str.startsWith('http') ? new URL(str) : new URL(`https://${str}`);
    let hostname = url.hostname.replace(/^www\./, '');
    if (hostname.startsWith('jobs.') || hostname.startsWith('careers.') || hostname.startsWith('boards.')) {
      hostname = hostname.replace(/^(jobs|careers|boards)\./, '');
    }
    if (hostname && !IGNORED_DOMAINS.has(hostname) && hostname.includes('.')) {
      return hostname;
    }
  } catch {
    // Invalid URL string
  }
  return '';
}

/**
 * Rebuilds fast lookup sets ONLY from active deduplication-locked records
 * (SENT, FORM_REMINDER, PORTAL). FAILED records are kept in memoryOutbox so the UI shows them,
 * but do not pretend the job was successfully applied to.
 */
function rebuildLookupSets(): void {
  appliedJobIds.clear();
  appliedCanonicalUrls.clear();
  appliedEmails.clear();
  appliedCompanyNormalized.clear();
  appliedCompanyRoleKeys.clear();
  appliedCorporateDomains.clear();

  for (const record of memoryOutbox) {
    if (!DEDUP_LOCKED_STATUSES.has(record.status)) continue;

    if (record.jobId) appliedJobIds.add(record.jobId);
    if (record.id) appliedJobIds.add(record.id);

    const canonical = record.canonicalJobUrl || canonicalizeJobUrl(record.applyUrl);
    if (canonical) appliedCanonicalUrls.add(canonical);

    const email = (record.companyEmailPicked || record.recipientEmail || '').toLowerCase().trim();
    if (email && email.includes('@')) {
      appliedEmails.add(email);
      const domain = extractDomain(email);
      if (domain) appliedCorporateDomains.add(domain);
    }

    if (record.company) {
      const cNorm = normalizeCompany(record.company);
      if (cNorm) {
        appliedCompanyNormalized.add(cNorm);
        const tNorm = normalizeTitle(record.jobTitle);
        if (tNorm) appliedCompanyRoleKeys.add(`${cNorm}::${tNorm}`);
      }
      const cDomain = extractDomain(record.applyUrl);
      if (cDomain) appliedCorporateDomains.add(cDomain);
    }
  }
}

function writeDiskSafe(filePath: string, data: unknown): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
  } catch {
    // Best-effort disk write
  }
}

function ensureInitializedSync(): void {
  if (isInitialized) return;

  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (fs.existsSync(OUTBOX_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(OUTBOX_FILE, 'utf-8'));
      if (Array.isArray(parsed)) {
        memoryOutbox = parsed;
      }
    }
    if (fs.existsSync(LOGS_FILE)) {
      const parsedLogs = JSON.parse(fs.readFileSync(LOGS_FILE, 'utf-8'));
      if (Array.isArray(parsedLogs)) {
        memoryLogs = parsedLogs;
      }
    }
  } catch (err) {
    console.warn('[TRACKER] Local initialization warning:', err);
  }

  rebuildLookupSets();
  isInitialized = true;
}

/**
 * Fetch application records from Supabase Postgres REST API (if configured)
 */
async function fetchSupabaseHistory(): Promise<ApplicationRecord[]> {
  const cfg = getSupabaseConfig();
  if (!cfg) return [];

  try {
    const res = await fetch(
      `${cfg.url}/rest/v1/applications?user_id=eq.${encodeURIComponent(DEFAULT_USER_ID)}&order=sent_at.desc&limit=500`,
      {
        headers: {
          apikey: cfg.key,
          Authorization: `Bearer ${cfg.key}`,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(4500),
      }
    );

    if (!res.ok) {
      console.warn(`[TRACKER] Supabase read returned ${res.status}`);
      return [];
    }

    const rows = (await res.json()) as Array<{
      id: string;
      job_id: string;
      record_type?: ApplicationRecord['type'];
      company: string;
      job_title: string;
      canonical_job_url?: string;
      apply_url?: string;
      recipient_email?: string;
      actual_delivered_to?: string;
      delivery_mode?: ApplicationRecord['deliveryMode'];
      status: ApplicationRecord['status'];
      mx_verified?: boolean;
      message_id?: string;
      error_message?: string;
      subject?: string;
      cv_attached?: string;
      sent_at: string;
      payload?: Partial<ApplicationRecord>;
    }>;

    return rows.map((row) => ({
      ...(row.payload || {}),
      id: row.id,
      jobId: row.job_id,
      type: row.record_type || row.payload?.type || 'JOB_APP',
      company: row.company,
      jobTitle: row.job_title,
      canonicalJobUrl: row.canonical_job_url || row.payload?.canonicalJobUrl,
      applyUrl: row.apply_url || row.payload?.applyUrl,
      recipientEmail: row.recipient_email || '',
      companyEmailPicked: row.recipient_email || row.payload?.companyEmailPicked || '',
      actualDeliveredTo: row.actual_delivered_to || row.payload?.actualDeliveredTo,
      deliveryMode: row.delivery_mode || row.payload?.deliveryMode,
      status: row.status,
      mxVerified: row.mx_verified,
      messageId: row.message_id || row.payload?.messageId,
      errorMessage: row.error_message || row.payload?.errorMessage,
      subject: row.subject || row.payload?.subject || '',
      cvAttached: row.cv_attached || row.payload?.cvAttached || '',
      sentAt: row.sent_at,
      complianceNotes: Array.isArray(row.payload?.complianceNotes) ? row.payload.complianceNotes : [],
    }));
  } catch (err) {
    console.warn('[TRACKER] Supabase fetch error:', err);
    return [];
  }
}

/**
 * Persist a single ApplicationRecord to Supabase Postgres.
 * Returns { duplicateBlocked: true } if Postgres UNIQUE constraint rejects a duplicate!
 */
async function persistRecordToSupabase(record: ApplicationRecord): Promise<{ ok: boolean; duplicateBlocked?: boolean; error?: string }> {
  const cfg = getSupabaseConfig();
  if (!cfg) return { ok: false };

  const canonical = record.canonicalJobUrl || canonicalizeJobUrl(record.applyUrl);
  const corporateDomain = extractDomain(record.recipientEmail) || extractDomain(record.applyUrl) || null;

  const row = {
    id: record.id,
    user_id: DEFAULT_USER_ID,
    job_id: record.jobId,
    record_type: record.type || 'JOB_APP',
    company: record.company,
    normalized_company: normalizeCompany(record.company),
    job_title: record.jobTitle,
    normalized_title: normalizeTitle(record.jobTitle),
    canonical_job_url: canonical || null,
    apply_url: record.applyUrl || null,
    recipient_email: (record.recipientEmail || '').toLowerCase().trim(),
    corporate_domain: corporateDomain,
    actual_delivered_to: record.actualDeliveredTo || null,
    delivery_mode: record.deliveryMode || null,
    status: record.status,
    mx_verified: Boolean(record.mxVerified),
    message_id: record.messageId || null,
    error_message: record.errorMessage || null,
    subject: record.subject || '',
    cv_attached: record.cvAttached || '',
    payload: record,
    sent_at: record.sentAt || new Date().toISOString(),
  };

  try {
    const res = await fetch(`${cfg.url}/rest/v1/applications`, {
      method: 'POST',
      headers: {
        apikey: cfg.key,
        Authorization: `Bearer ${cfg.key}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify(row),
      signal: AbortSignal.timeout(4500),
    });

    if (res.ok) {
      return { ok: true };
    }

    const bodyText = await res.text().catch(() => '');
    if (res.status === 409 || bodyText.includes('23505')) {
      return { ok: false, duplicateBlocked: true, error: 'Blocked by Postgres UNIQUE deduplication constraint' };
    }
    return { ok: false, error: `Supabase insert error (${res.status}): ${bodyText}` };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : 'Supabase request failed' };
  }
}

async function fetchSupabaseLogs(): Promise<EngineLogEvent[]> {
  const cfg = getSupabaseConfig();
  if (!cfg) return [];

  try {
    const res = await fetch(
      `${cfg.url}/rest/v1/engine_logs?user_id=eq.${encodeURIComponent(DEFAULT_USER_ID)}&order=created_at.desc&limit=150`,
      {
        headers: {
          apikey: cfg.key,
          Authorization: `Bearer ${cfg.key}`,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(3500),
      }
    );
    if (!res.ok) return [];
    const rows = (await res.json()) as Array<{
      id: string;
      created_at: string;
      level: EngineLogEvent['level'];
      category: EngineLogEvent['category'];
      company?: string;
      job_title?: string;
      target?: string;
      message: string;
      detail?: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      timestamp: r.created_at,
      level: r.level,
      category: r.category,
      company: r.company,
      jobTitle: r.job_title,
      target: r.target,
      message: r.message,
      detail: r.detail,
    }));
  } catch {
    return [];
  }
}

async function persistLogToSupabase(event: EngineLogEvent): Promise<void> {
  const cfg = getSupabaseConfig();
  if (!cfg) return;

  try {
    await fetch(`${cfg.url}/rest/v1/engine_logs`, {
      method: 'POST',
      headers: {
        apikey: cfg.key,
        Authorization: `Bearer ${cfg.key}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify({
        id: event.id,
        user_id: DEFAULT_USER_ID,
        level: event.level,
        category: event.category,
        company: event.company || null,
        job_title: event.jobTitle || null,
        target: event.target || null,
        message: event.message,
        detail: event.detail || null,
        created_at: event.timestamp,
      }),
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    // Best-effort log write
  }
}

/**
 * Append a structured event to the live Engine Activity Log (visible directly in the site UI).
 */
export async function appendEngineLog(
  event: Omit<EngineLogEvent, 'id' | 'timestamp'>
): Promise<EngineLogEvent> {
  ensureInitializedSync();

  const fullEvent: EngineLogEvent = {
    ...event,
    id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
  };

  memoryLogs = [fullEvent, ...memoryLogs].slice(0, 200);
  writeDiskSafe(LOGS_FILE, memoryLogs);
  if (getD1()) {
    await d1InsertLog(fullEvent);
  } else {
    await persistLogToSupabase(fullEvent);
  }

  return fullEvent;
}

export function getEngineLogs(): EngineLogEvent[] {
  ensureInitializedSync();
  return memoryLogs;
}

/**
 * Synchronizes persistent history from Supabase (if configured) + local disk + client state.
 * Note: We intentionally DO NOT rely on Resend's API as a dedup source because Gmail SMTP sends
 * are invisible to Resend (which caused silent duplicate re-sends in the old engine).
 */
export async function syncPersistentHistory(
  clientHistory?: ApplicationRecord[],
  forceRemote = false
): Promise<ApplicationRecord[]> {
  ensureInitializedSync();

  const now = Date.now();
  const shouldFetchRemote = forceRemote || now - lastSyncTimestamp > 10000;

  let remoteRecords: ApplicationRecord[] = [];
  if (shouldFetchRemote && getD1()) {
    lastSyncTimestamp = now;
    const [apps, logs] = await Promise.all([d1FetchApplications(), d1FetchLogs()]);
    remoteRecords = apps;
    if (logs.length > 0) {
      const seenLogIds = new Set<string>();
      const mergedLogs: EngineLogEvent[] = [];
      for (const l of [...logs, ...memoryLogs]) {
        if (!seenLogIds.has(l.id)) {
          seenLogIds.add(l.id);
          mergedLogs.push(l);
        }
      }
      memoryLogs = mergedLogs.slice(0, 200);
      writeDiskSafe(LOGS_FILE, memoryLogs);
    }
  } else if (shouldFetchRemote && getSupabaseConfig()) {
    lastSyncTimestamp = now;
    const [apps, logs] = await Promise.all([fetchSupabaseHistory(), fetchSupabaseLogs()]);
    remoteRecords = apps;
    if (logs.length > 0) {
      const seenLogIds = new Set<string>();
      const mergedLogs: EngineLogEvent[] = [];
      for (const l of [...logs, ...memoryLogs]) {
        if (!seenLogIds.has(l.id)) {
          seenLogIds.add(l.id);
          mergedLogs.push(l);
        }
      }
      memoryLogs = mergedLogs.slice(0, 200);
      writeDiskSafe(LOGS_FILE, memoryLogs);
    }
  }

  // Merge: Cloudflare D1 / Supabase > Disk/Memory > Client cache
  const allCandidates = [
    ...remoteRecords,
    ...memoryOutbox,
    ...(Array.isArray(clientHistory) ? clientHistory : []),
  ];

  const deduped: ApplicationRecord[] = [];
  const seenIds = new Set<string>();

  for (const item of allCandidates) {
    const key = item.id || `${item.jobId}-${item.status}-${item.sentAt}`;
    if (!seenIds.has(key)) {
      seenIds.add(key);
      deduped.push({
        ...item,
        canonicalJobUrl: item.canonicalJobUrl || canonicalizeJobUrl(item.applyUrl),
      });
    }
  }

  deduped.sort((a, b) => new Date(b.sentAt).getTime() - new Date(a.sentAt).getTime());
  memoryOutbox = deduped.slice(0, 500);
  rebuildLookupSets();
  writeDiskSafe(OUTBOX_FILE, memoryOutbox);

  return memoryOutbox;
}

export function getApplicationHistory(clientHistory?: ApplicationRecord[]): ApplicationRecord[] {
  ensureInitializedSync();

  if (Array.isArray(clientHistory) && clientHistory.length > 0) {
    const seen = new Set(memoryOutbox.map((m) => m.id));
    let hasNew = false;
    for (const item of clientHistory) {
      if (item.id && !seen.has(item.id)) {
        memoryOutbox.push(item);
        seen.add(item.id);
        hasNew = true;
      }
    }
    if (hasNew) {
      memoryOutbox.sort((a, b) => new Date(b.sentAt).getTime() - new Date(a.sentAt).getTime());
      memoryOutbox = memoryOutbox.slice(0, 500);
      rebuildLookupSets();
      writeDiskSafe(OUTBOX_FILE, memoryOutbox);
    }
  }

  return memoryOutbox;
}

/**
 * Awaits persistence to Supabase (when configured) and writes to local disk.
 * Always use this in async API routes so serverless functions finish writing before responding.
 */
export async function recordApplicationAsync(
  record: ApplicationRecord
): Promise<{ saved: boolean; duplicateBlocked?: boolean }> {
  ensureInitializedSync();

  const normalizedRecord: ApplicationRecord = {
    ...record,
    canonicalJobUrl: record.canonicalJobUrl || canonicalizeJobUrl(record.applyUrl),
  };

  if (getD1()) {
    const canonical = normalizedRecord.canonicalJobUrl || '';
    const corporateDomain =
      extractDomain(normalizedRecord.recipientEmail) || extractDomain(normalizedRecord.applyUrl) || '';
    const d1Result = await d1InsertApplication(
      normalizedRecord,
      normalizeCompany(normalizedRecord.company),
      normalizeTitle(normalizedRecord.jobTitle),
      canonical,
      corporateDomain
    );
    if (d1Result.duplicateBlocked) {
      return { saved: false, duplicateBlocked: true };
    }
  } else {
    const supabaseResult = await persistRecordToSupabase(normalizedRecord);
    if (supabaseResult.duplicateBlocked) {
      return { saved: false, duplicateBlocked: true };
    }
  }

  const filtered = memoryOutbox.filter((r) => r.id !== normalizedRecord.id);
  memoryOutbox = [normalizedRecord, ...filtered].slice(0, 500);
  rebuildLookupSets();
  writeDiskSafe(OUTBOX_FILE, memoryOutbox);

  return { saved: true };
}

export function isPersistentDbConfigured(): boolean {
  return Boolean(getD1()) || Boolean(getSupabaseConfig());
}

/**
 * Atomic pre-send reservation lock (Cloudflare D1 FIRST, then Supabase Postgres).
 * Reserves a `LOCKED_SENDING` row BEFORE SMTP/Resend is ever called so concurrent runs
 * or cold-start serverless isolates cannot double-send.
 */
export async function acquireAtomicSendLock(record: ApplicationRecord): Promise<{
  backend: 'CLOUDFLARE_D1' | 'SUPABASE' | 'NONE';
  acquired: boolean;
  duplicateBlocked?: boolean;
  suppressed?: boolean;
  error?: string;
}> {
  const canonical = record.canonicalJobUrl || canonicalizeJobUrl(record.applyUrl);
  const corporateDomain = extractDomain(record.recipientEmail) || extractDomain(record.applyUrl) || '';
  const normCompany = normalizeCompany(record.company);
  const normTitle = normalizeTitle(record.jobTitle);

  if (getD1()) {
    const res = await d1AcquireAtomicSendLock(record, normCompany, normTitle, canonical, corporateDomain);
    return {
      backend: 'CLOUDFLARE_D1',
      acquired: res.acquired,
      duplicateBlocked: res.duplicateBlocked,
      suppressed: res.suppressed,
      error: res.error,
    };
  }

  const cfg = getSupabaseConfig();
  if (cfg) {
    const lockRecord: ApplicationRecord = {
      ...record,
      status: 'LOCKED_SENDING',
      canonicalJobUrl: canonical,
    };
    const res = await persistRecordToSupabase(lockRecord);
    if (res.ok) return { backend: 'SUPABASE', acquired: true };
    if (res.duplicateBlocked) {
      return {
        backend: 'SUPABASE',
        acquired: false,
        duplicateBlocked: true,
        error: res.error || 'Duplicate blocked by Supabase UNIQUE lock',
      };
    }
    return {
      backend: 'SUPABASE',
      acquired: false,
      error: res.error || 'Supabase unreachable — failing closed to prevent duplicate send',
    };
  }

  return { backend: 'NONE', acquired: false };
}

export async function finalizeAtomicSendLock(
  id: string,
  finalRecord: ApplicationRecord
): Promise<void> {
  if (getD1()) {
    await d1FinalizeAtomicSendLock(id, finalRecord);
  } else {
    const cfg = getSupabaseConfig();
    if (cfg) {
      try {
        await fetch(
          `${cfg.url}/rest/v1/applications?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(DEFAULT_USER_ID)}`,
          {
            method: 'PATCH',
            headers: {
              apikey: cfg.key,
              Authorization: `Bearer ${cfg.key}`,
              'Content-Type': 'application/json',
              Prefer: 'return=minimal',
            },
            body: JSON.stringify({
              status: finalRecord.status,
              message_id: finalRecord.messageId || null,
              actual_delivered_to: finalRecord.actualDeliveredTo || null,
              delivery_mode: finalRecord.deliveryMode || null,
              error_message: finalRecord.errorMessage || null,
              mx_verified: Boolean(finalRecord.mxVerified),
              payload: finalRecord,
              sent_at: finalRecord.sentAt || new Date().toISOString(),
            }),
            signal: AbortSignal.timeout(4500),
          }
        );
      } catch (err) {
        console.warn('[TRACKER] Could not finalize Supabase lock row:', err);
      }
    }
  }

  // Update in-memory outbox immediately so same-isolate follow-up checks see final state
  const normalizedRecord: ApplicationRecord = {
    ...finalRecord,
    canonicalJobUrl: finalRecord.canonicalJobUrl || canonicalizeJobUrl(finalRecord.applyUrl),
  };
  memoryOutbox = [normalizedRecord, ...memoryOutbox.filter((r) => r.id !== normalizedRecord.id)].slice(0, 500);
  rebuildLookupSets();
  writeDiskSafe(OUTBOX_FILE, memoryOutbox);
}

export function recordApplication(record: ApplicationRecord): void {
  ensureInitializedSync();

  const normalizedRecord: ApplicationRecord = {
    ...record,
    canonicalJobUrl: record.canonicalJobUrl || canonicalizeJobUrl(record.applyUrl),
  };

  const filtered = memoryOutbox.filter((r) => r.id !== normalizedRecord.id);
  memoryOutbox = [normalizedRecord, ...filtered].slice(0, 500);
  rebuildLookupSets();
  writeDiskSafe(OUTBOX_FILE, memoryOutbox);

  if (getSupabaseConfig()) {
    persistRecordToSupabase(normalizedRecord).catch(() => {});
  }
}

export function recordApplicationsBatch(records: ApplicationRecord[]): void {
  ensureInitializedSync();

  const newIds = new Set(records.map((r) => r.id));
  const filtered = memoryOutbox.filter((r) => !newIds.has(r.id));
  memoryOutbox = [...records, ...filtered].slice(0, 500);
  rebuildLookupSets();
  writeDiskSafe(OUTBOX_FILE, memoryOutbox);
}

/**
 * Strict Anti-Duplicate Verification:
 * Checks ONLY active locked statuses (SENT, FORM_REMINDER, PORTAL).
 * Blocks duplicates by:
 * 1. Exact Job ID
 * 2. Canonical Job URL (ignoring utm/tracking query params)
 * 3. Exact verified recipient email
 * 4. Corporate domain (e.g., @stripe.com)
 * 5. Normalized company name (ignoring Inc/LLC/AG/GmbH)
 */
export function isAlreadyApplied(
  jobId: string,
  company?: string,
  title?: string,
  recipientEmail?: string,
  jobUrl?: string,
  extraHistory?: ApplicationRecord[]
): boolean {
  ensureInitializedSync();

  const canonical = canonicalizeJobUrl(jobUrl);
  const emailNorm = recipientEmail?.toLowerCase().trim();
  const corporateDomain = extractDomain(recipientEmail) || extractDomain(jobUrl);
  const cNorm = normalizeCompany(company);
  const tNorm = normalizeTitle(title);

  if (jobId && appliedJobIds.has(jobId)) return true;
  if (canonical && appliedCanonicalUrls.has(canonical)) return true;
  if (emailNorm && appliedEmails.has(emailNorm)) return true;
  if (corporateDomain && appliedCorporateDomains.has(corporateDomain)) return true;
  if (cNorm && tNorm && appliedCompanyRoleKeys.has(`${cNorm}::${tNorm}`)) return true;
  if (cNorm && appliedCompanyNormalized.has(cNorm)) return true;

  if (cNorm && cNorm.length >= 4) {
    for (const pastNorm of appliedCompanyNormalized) {
      if (pastNorm.length >= 4 && (pastNorm.startsWith(cNorm) || cNorm.startsWith(pastNorm))) {
        return true;
      }
    }
  }

  if (Array.isArray(extraHistory) && extraHistory.length > 0) {
    return extraHistory.some((r) => {
      if (!DEDUP_LOCKED_STATUSES.has(r.status)) return false;
      if (jobId && (r.jobId === jobId || r.id === jobId)) return true;
      if (canonical && (r.canonicalJobUrl || canonicalizeJobUrl(r.applyUrl)) === canonical) return true;
      if (emailNorm && r.recipientEmail && emailNorm === r.recipientEmail.toLowerCase().trim()) return true;
      if (corporateDomain) {
        const pastDom = extractDomain(r.recipientEmail) || extractDomain(r.applyUrl);
        if (pastDom && pastDom === corporateDomain) return true;
      }
      if (cNorm && r.company && isCompanyMatch(company, r.company)) return true;
      return false;
    });
  }

  return false;
}
