import { ApplicationRecord, EngineLogEvent, WebsiteAuditFinding, WorkflowLead } from '@/types/job';
import { D1DatabaseBinding, getCloudflareEnv } from './cf-env';

const DEFAULT_USER_ID = 'owner';

export function getD1(): D1DatabaseBinding | null {
  return getCloudflareEnv()?.DB || null;
}

export async function d1FetchApplications(limit = 300): Promise<ApplicationRecord[]> {
  const db = getD1();
  if (!db) return [];

  try {
    const res = await db
      .prepare(
        `SELECT id, job_id, record_type, company, job_title, canonical_job_url, apply_url,
                recipient_email, actual_delivered_to, delivery_mode, status, mx_verified,
                message_id, error_message, subject, cv_attached, payload, sent_at
         FROM applications
         WHERE user_id = ?
         ORDER BY sent_at DESC
         LIMIT ?`
      )
      .bind(DEFAULT_USER_ID, limit)
      .all<Record<string, unknown>>();

    return (res.results || []).map((row) => {
      let parsedPayload: Partial<ApplicationRecord> = {};
      if (typeof row.payload === 'string' && row.payload.trim().startsWith('{')) {
        try {
          parsedPayload = JSON.parse(row.payload) as Partial<ApplicationRecord>;
        } catch {
          parsedPayload = {};
        }
      }

      return {
        ...parsedPayload,
        id: String(row.id || ''),
        jobId: String(row.job_id || ''),
        type: (row.record_type as ApplicationRecord['type']) || parsedPayload.type || 'JOB_APP',
        company: String(row.company || ''),
        jobTitle: String(row.job_title || ''),
        canonicalJobUrl: row.canonical_job_url ? String(row.canonical_job_url) : parsedPayload.canonicalJobUrl,
        applyUrl: row.apply_url ? String(row.apply_url) : parsedPayload.applyUrl,
        recipientEmail: String(row.recipient_email || ''),
        companyEmailPicked: String(row.recipient_email || parsedPayload.companyEmailPicked || ''),
        actualDeliveredTo: row.actual_delivered_to ? String(row.actual_delivered_to) : parsedPayload.actualDeliveredTo,
        deliveryMode: (row.delivery_mode as ApplicationRecord['deliveryMode']) || parsedPayload.deliveryMode,
        status: (row.status as ApplicationRecord['status']) || 'SENT',
        mxVerified: Boolean(row.mx_verified),
        messageId: row.message_id ? String(row.message_id) : parsedPayload.messageId,
        errorMessage: row.error_message ? String(row.error_message) : parsedPayload.errorMessage,
        subject: String(row.subject || parsedPayload.subject || ''),
        cvAttached: String(row.cv_attached || parsedPayload.cvAttached || ''),
        sentAt: String(row.sent_at || new Date().toISOString()),
        complianceNotes: Array.isArray(parsedPayload.complianceNotes) ? parsedPayload.complianceNotes : [],
      };
    });
  } catch (err) {
    console.error('[D1] Failed to fetch applications:', err);
    return [];
  }
}

export async function d1IsSuppressed(params: {
  company?: string;
  normalizedCompany?: string;
  recipientEmail?: string;
  corporateDomain?: string;
}): Promise<{ suppressed: boolean; reason?: string }> {
  const db = getD1();
  if (!db) return { suppressed: false };

  try {
    const res = await db
      .prepare(`SELECT pattern, reason FROM suppressed_targets LIMIT 200`)
      .all<{ pattern: string; reason: string }>();
    const rows = res.results || [];
    const haystack = [
      params.company || '',
      params.normalizedCompany || '',
      params.recipientEmail || '',
      params.corporateDomain || '',
    ]
      .join(' ')
      .toLowerCase();

    for (const row of rows) {
      const pat = (row.pattern || '').trim().toLowerCase();
      if (pat.length >= 3 && haystack.includes(pat)) {
        return {
          suppressed: true,
          reason: `D1 Do-Not-Contact block ("${pat}"): ${row.reason}`,
        };
      }
    }
  } catch {
    // Table may not exist yet on fresh local DB
  }
  return { suppressed: false };
}

/**
 * Atomic pre-send reservation lock in Cloudflare D1.
 * Checks D1 `suppressed_targets` AND checks `applications` for ANY prior match on:
 *   - job_id
 *   - canonical_job_url
 *   - recipient_email
 *   - corporate_domain
 *   - normalized_company (guarantees 1 company = max 1 email forever!)
 * Then inserts a `LOCKED_SENDING` row BEFORE SMTP/Resend is ever invoked.
 */
export async function d1AcquireAtomicSendLock(
  record: ApplicationRecord,
  normalizedCompany: string,
  normalizedTitle: string,
  canonicalUrl: string,
  corporateDomain: string
): Promise<{
  d1Available: boolean;
  acquired: boolean;
  duplicateBlocked?: boolean;
  suppressed?: boolean;
  error?: string;
}> {
  const db = getD1();
  if (!db) return { d1Available: false, acquired: false };

  const email = (record.recipientEmail || '').toLowerCase().trim();

  try {
    // 1. Check D1 suppression table
    const sup = await d1IsSuppressed({
      company: record.company,
      normalizedCompany,
      recipientEmail: email,
      corporateDomain,
    });
    if (sup.suppressed) {
      return {
        d1Available: true,
        acquired: false,
        suppressed: true,
        error: sup.reason,
      };
    }

    // 2. Check existing active/locked rows across ALL dedup dimensions including normalized_company
    const existing = await db
      .prepare(
        `SELECT id, company, recipient_email, status FROM applications
         WHERE user_id = ?
           AND status IN ('LOCKED_SENDING', 'SENT', 'FORM_REMINDER', 'PORTAL')
           AND (
             job_id = ?
             OR (? != '' AND canonical_job_url = ?)
             OR (? != '' AND recipient_email = ?)
             OR (? != '' AND corporate_domain = ?)
             OR (? != '' AND normalized_company = ?)
           )
         LIMIT 1`
      )
      .bind(
        DEFAULT_USER_ID,
        record.jobId,
        canonicalUrl,
        canonicalUrl,
        email,
        email,
        corporateDomain,
        corporateDomain,
        normalizedCompany,
        normalizedCompany
      )
      .first<{ id: string; company: string; recipient_email: string; status: string }>();

    if (existing) {
      return {
        d1Available: true,
        acquired: false,
        duplicateBlocked: true,
        error: `Duplicate blocked in Cloudflare D1: already have ${existing.status} record for "${existing.company}" (${existing.recipient_email || existing.id}).`,
      };
    }

    // 3. Insert LOCKED_SENDING reservation BEFORE sending email
    const lockedRecord: ApplicationRecord = { ...record, status: 'LOCKED_SENDING' };
    await db
      .prepare(
        `INSERT INTO applications (
          id, user_id, job_id, record_type, company, normalized_company,
          job_title, normalized_title, canonical_job_url, apply_url,
          recipient_email, corporate_domain, actual_delivered_to, delivery_mode,
          status, mx_verified, message_id, error_message, subject, cv_attached,
          payload, sent_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'LOCKED_SENDING', ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        lockedRecord.id,
        DEFAULT_USER_ID,
        lockedRecord.jobId,
        lockedRecord.type || 'JOB_APP',
        lockedRecord.company,
        normalizedCompany,
        lockedRecord.jobTitle,
        normalizedTitle,
        canonicalUrl || null,
        lockedRecord.applyUrl || null,
        email,
        corporateDomain || null,
        null,
        'LIVE_COMPANY_INBOX',
        lockedRecord.mxVerified ? 1 : 0,
        null,
        null,
        lockedRecord.subject || '',
        lockedRecord.cvAttached || '',
        JSON.stringify(lockedRecord),
        lockedRecord.sentAt || new Date().toISOString()
      )
      .run();

    return { d1Available: true, acquired: true };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('unique constraint')) {
      return {
        d1Available: true,
        acquired: false,
        duplicateBlocked: true,
        error: `Duplicate blocked by Cloudflare D1 UNIQUE constraint: ${msg}`,
      };
    }
    return {
      d1Available: true,
      acquired: false,
      error: `Cloudflare D1 lock error (failing closed): ${msg}`,
    };
  }
}

export async function d1FinalizeAtomicSendLock(id: string, record: ApplicationRecord): Promise<void> {
  const db = getD1();
  if (!db) return;

  try {
    await db
      .prepare(
        `UPDATE applications
         SET status = ?,
             message_id = ?,
             actual_delivered_to = ?,
             delivery_mode = ?,
             error_message = ?,
             mx_verified = ?,
             payload = ?,
             sent_at = ?
         WHERE id = ? AND user_id = ?`
      )
      .bind(
        record.status,
        record.messageId || null,
        record.actualDeliveredTo || null,
        record.deliveryMode || null,
        record.errorMessage || null,
        record.mxVerified ? 1 : 0,
        JSON.stringify(record),
        record.sentAt || new Date().toISOString(),
        id,
        DEFAULT_USER_ID
      )
      .run();
  } catch (err) {
    console.error('[D1] Failed to finalize send lock:', err);
  }
}

export async function d1InsertApplication(
  record: ApplicationRecord,
  normalizedCompany: string,
  normalizedTitle: string,
  canonicalUrl: string,
  corporateDomain: string
): Promise<{ ok: boolean; duplicateBlocked?: boolean; error?: string }> {
  const db = getD1();
  if (!db) return { ok: false };

  try {
    // Dedup guard inside D1 for active statuses (including normalized_company & LOCKED_SENDING)
    if (
      record.status === 'LOCKED_SENDING' ||
      record.status === 'SENT' ||
      record.status === 'FORM_REMINDER' ||
      record.status === 'PORTAL'
    ) {
      const existing = await db
        .prepare(
          `SELECT id FROM applications
           WHERE user_id = ?
             AND status IN ('LOCKED_SENDING', 'SENT', 'FORM_REMINDER', 'PORTAL')
             AND (
               job_id = ?
               OR (? != '' AND canonical_job_url = ?)
               OR (? != '' AND recipient_email = ?)
               OR (? != '' AND corporate_domain = ?)
               OR (? != '' AND normalized_company = ?)
             )
           LIMIT 1`
        )
        .bind(
          DEFAULT_USER_ID,
          record.jobId,
          canonicalUrl,
          canonicalUrl,
          (record.recipientEmail || '').toLowerCase().trim(),
          (record.recipientEmail || '').toLowerCase().trim(),
          corporateDomain,
          corporateDomain,
          normalizedCompany,
          normalizedCompany
        )
        .first<{ id: string }>();

      if (existing) {
        return { ok: false, duplicateBlocked: true, error: 'Duplicate blocked in Cloudflare D1' };
      }
    }

    await db
      .prepare(
        `INSERT OR REPLACE INTO applications (
          id, user_id, job_id, record_type, company, normalized_company,
          job_title, normalized_title, canonical_job_url, apply_url,
          recipient_email, corporate_domain, actual_delivered_to, delivery_mode,
          status, mx_verified, message_id, error_message, subject, cv_attached,
          payload, sent_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        record.id,
        DEFAULT_USER_ID,
        record.jobId,
        record.type || 'JOB_APP',
        record.company,
        normalizedCompany,
        record.jobTitle,
        normalizedTitle,
        canonicalUrl || null,
        record.applyUrl || null,
        (record.recipientEmail || '').toLowerCase().trim(),
        corporateDomain || null,
        record.actualDeliveredTo || null,
        record.deliveryMode || null,
        record.status,
        record.mxVerified ? 1 : 0,
        record.messageId || null,
        record.errorMessage || null,
        record.subject || '',
        record.cvAttached || '',
        JSON.stringify(record),
        record.sentAt || new Date().toISOString()
      )
      .run();

    return { ok: true };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[D1] Insert application failed:', msg);
    return { ok: false, error: msg };
  }
}

export async function d1FetchLogs(limit = 150): Promise<EngineLogEvent[]> {
  const db = getD1();
  if (!db) return [];

  try {
    const res = await db
      .prepare(
        `SELECT id, level, category, company, job_title, target, message, detail, created_at
         FROM engine_logs
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .bind(DEFAULT_USER_ID, limit)
      .all<Record<string, unknown>>();

    return (res.results || []).map((r) => ({
      id: String(r.id || ''),
      timestamp: String(r.created_at || new Date().toISOString()),
      level: (r.level as EngineLogEvent['level']) || 'INFO',
      category: (r.category as EngineLogEvent['category']) || 'DISPATCH',
      company: r.company ? String(r.company) : undefined,
      jobTitle: r.job_title ? String(r.job_title) : undefined,
      target: r.target ? String(r.target) : undefined,
      message: String(r.message || ''),
      detail: r.detail ? String(r.detail) : undefined,
    }));
  } catch (err) {
    console.error('[D1] Failed to fetch logs:', err);
    return [];
  }
}

export async function d1InsertLog(event: EngineLogEvent): Promise<void> {
  const db = getD1();
  if (!db) return;

  try {
    await db
      .prepare(
        `INSERT OR IGNORE INTO engine_logs (
          id, user_id, level, category, company, job_title, target, message, detail, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        event.id,
        DEFAULT_USER_ID,
        event.level,
        event.category,
        event.company || null,
        event.jobTitle || null,
        event.target || null,
        event.message,
        event.detail || null,
        event.timestamp
      )
      .run();
  } catch (err) {
    console.error('[D1] Insert log failed:', err);
  }
}

// ===== WORKFLOW GAP LEADS (Assisted Autopilot & Autonomous Outreach Queue) =====

let localMemoryLeads: WorkflowLead[] = [];

function mapRowToLead(r: Record<string, unknown>): WorkflowLead {
  let gaps: WebsiteAuditFinding[] = [];
  if (typeof r.gaps_json === 'string') {
    try {
      gaps = JSON.parse(r.gaps_json) as WebsiteAuditFinding[];
    } catch {
      gaps = [];
    }
  }
  return {
    id: String(r.id || ''),
    businessName: String(r.business_name || ''),
    websiteUrl: String(r.website_url || ''),
    domain: String(r.domain || ''),
    niche: String(r.niche || ''),
    region: String(r.region || ''),
    contactEmail: String(r.contact_email || ''),
    emailSource: (r.email_source as WorkflowLead['emailSource']) || 'WEBSITE_HOMEPAGE',
    mxVerified: Boolean(r.mx_verified),
    siteTitle: r.site_title ? String(r.site_title) : undefined,
    siteSummary: r.site_summary ? String(r.site_summary) : undefined,
    responseTimeMs: typeof r.response_time_ms === 'number' ? r.response_time_ms : undefined,
    httpStatus: typeof r.http_status === 'number' ? r.http_status : undefined,
    gaps,
    primaryGapSummary: String(r.primary_gap_summary || ''),
    matchedRepoName: String(r.matched_repo_name || ''),
    matchedRepoDemoUrl: String(r.matched_repo_demo_url || ''),
    pitchSubject: String(r.pitch_subject || ''),
    pitchBody: String(r.pitch_body || ''),
    pitchSource: (r.pitch_source as WorkflowLead['pitchSource']) || 'GROUNDED_TEMPLATE',
    status: (r.status as WorkflowLead['status']) || 'DRAFT',
    messageId: r.message_id ? String(r.message_id) : undefined,
    errorMessage: r.error_message ? String(r.error_message) : undefined,
    discoveredAt: String(r.discovered_at || new Date().toISOString()),
    sentAt: r.sent_at ? String(r.sent_at) : undefined,
  };
}

export async function d1ListWorkflowLeads(limit = 100): Promise<WorkflowLead[]> {
  const db = getD1();
  if (!db) return localMemoryLeads.slice(0, limit);

  try {
    const res = await db
      .prepare(
        `SELECT * FROM workflow_leads
         ORDER BY CASE status WHEN 'DRAFT' THEN 0 WHEN 'SENT' THEN 1 WHEN 'FAILED' THEN 2 ELSE 3 END,
                  discovered_at DESC
         LIMIT ?`
      )
      .bind(limit)
      .all<Record<string, unknown>>();
    return (res.results || []).map(mapRowToLead);
  } catch (err) {
    console.error('[D1] Failed to list workflow leads:', err);
    return localMemoryLeads.slice(0, limit);
  }
}

export async function d1GetWorkflowLeadById(id: string): Promise<WorkflowLead | null> {
  const db = getD1();
  if (!db) return localMemoryLeads.find((l) => l.id === id) || null;

  try {
    const row = await db
      .prepare(`SELECT * FROM workflow_leads WHERE id = ? LIMIT 1`)
      .bind(id)
      .first<Record<string, unknown>>();
    return row ? mapRowToLead(row) : null;
  } catch {
    return null;
  }
}

export async function d1HasLeadDomain(domain: string): Promise<boolean> {
  const clean = domain.toLowerCase().replace(/^www\./, '').trim();
  const db = getD1();
  if (!db) return localMemoryLeads.some((l) => l.domain === clean);

  try {
    const row = await db
      .prepare(`SELECT id FROM workflow_leads WHERE domain = ? LIMIT 1`)
      .bind(clean)
      .first<{ id: string }>();
    return Boolean(row);
  } catch {
    return false;
  }
}

export async function d1UpsertWorkflowLead(lead: WorkflowLead): Promise<boolean> {
  const cleanDomain = lead.domain.toLowerCase().replace(/^www\./, '').trim();
  const normalizedLead = { ...lead, domain: cleanDomain };

  localMemoryLeads = [normalizedLead, ...localMemoryLeads.filter((l) => l.domain !== cleanDomain)].slice(0, 150);

  const db = getD1();
  if (!db) return true;

  try {
    await db
      .prepare(
        `INSERT INTO workflow_leads (
          id, business_name, website_url, domain, niche, region,
          contact_email, email_source, mx_verified, site_title, site_summary,
          response_time_ms, http_status, gaps_json, primary_gap_summary,
          matched_repo_name, matched_repo_demo_url, pitch_subject, pitch_body,
          pitch_source, status, message_id, error_message, discovered_at, sent_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(domain) DO UPDATE SET
          business_name = excluded.business_name,
          contact_email = CASE WHEN excluded.contact_email != '' THEN excluded.contact_email ELSE workflow_leads.contact_email END,
          mx_verified = excluded.mx_verified,
          site_title = excluded.site_title,
          site_summary = excluded.site_summary,
          response_time_ms = excluded.response_time_ms,
          http_status = excluded.http_status,
          gaps_json = excluded.gaps_json,
          primary_gap_summary = excluded.primary_gap_summary,
          matched_repo_name = excluded.matched_repo_name,
          matched_repo_demo_url = excluded.matched_repo_demo_url,
          pitch_subject = CASE WHEN workflow_leads.status = 'DRAFT' THEN excluded.pitch_subject ELSE workflow_leads.pitch_subject END,
          pitch_body = CASE WHEN workflow_leads.status = 'DRAFT' THEN excluded.pitch_body ELSE workflow_leads.pitch_body END,
          pitch_source = excluded.pitch_source`
      )
      .bind(
        normalizedLead.id,
        normalizedLead.businessName,
        normalizedLead.websiteUrl,
        normalizedLead.domain,
        normalizedLead.niche,
        normalizedLead.region,
        normalizedLead.contactEmail,
        normalizedLead.emailSource,
        normalizedLead.mxVerified ? 1 : 0,
        normalizedLead.siteTitle || null,
        normalizedLead.siteSummary || null,
        normalizedLead.responseTimeMs ?? null,
        normalizedLead.httpStatus ?? null,
        JSON.stringify(normalizedLead.gaps || []),
        normalizedLead.primaryGapSummary,
        normalizedLead.matchedRepoName,
        normalizedLead.matchedRepoDemoUrl,
        normalizedLead.pitchSubject,
        normalizedLead.pitchBody,
        normalizedLead.pitchSource,
        normalizedLead.status,
        normalizedLead.messageId || null,
        normalizedLead.errorMessage || null,
        normalizedLead.discoveredAt,
        normalizedLead.sentAt || null
      )
      .run();
    return true;
  } catch (err) {
    console.error('[D1] Upsert workflow lead failed:', err);
    return false;
  }
}

export async function d1UpdateWorkflowLeadStatus(
  id: string,
  updates: {
    status: WorkflowLead['status'];
    pitchSubject?: string;
    pitchBody?: string;
    contactEmail?: string;
    messageId?: string;
    errorMessage?: string;
    sentAt?: string;
  }
): Promise<boolean> {
  localMemoryLeads = localMemoryLeads.map((l) =>
    l.id === id
      ? {
          ...l,
          ...updates,
        }
      : l
  );

  const db = getD1();
  if (!db) return true;

  try {
    await db
      .prepare(
        `UPDATE workflow_leads
         SET status = ?,
             pitch_subject = COALESCE(?, pitch_subject),
             pitch_body = COALESCE(?, pitch_body),
             contact_email = COALESCE(?, contact_email),
             message_id = COALESCE(?, message_id),
             error_message = ?,
             sent_at = COALESCE(?, sent_at)
         WHERE id = ?`
      )
      .bind(
        updates.status,
        updates.pitchSubject ?? null,
        updates.pitchBody ?? null,
        updates.contactEmail ?? null,
        updates.messageId ?? null,
        updates.errorMessage ?? null,
        updates.sentAt ?? null,
        id
      )
      .run();
    return true;
  } catch (err) {
    console.error('[D1] Update lead status failed:', err);
    return false;
  }
}

export async function d1CountSentToday(): Promise<{ jobApps: number; outreach: number }> {
  const db = getD1();
  if (!db) return { jobApps: 0, outreach: 0 };

  const todayPrefix = new Date().toISOString().split('T')[0];
  try {
    const appRow = await db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM applications
         WHERE status = 'SENT' AND record_type = 'JOB_APP' AND sent_at LIKE ?`
      )
      .bind(`${todayPrefix}%`)
      .first<{ cnt: number }>();

    const outRow = await db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM workflow_leads
         WHERE status = 'SENT' AND sent_at LIKE ?`
      )
      .bind(`${todayPrefix}%`)
      .first<{ cnt: number }>();

    return {
      jobApps: Number(appRow?.cnt || 0),
      outreach: Number(outRow?.cnt || 0),
    };
  } catch {
    return { jobApps: 0, outreach: 0 };
  }
}
