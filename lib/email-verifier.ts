import dns from 'dns/promises';

export interface EmailVerificationResult {
  valid: boolean;
  email: string;
  domain: string;
  mxRecords: string[];
  reason?: string;
}

// Strict RFC-safe syntax check (rejects spaces, double dots, invalid TLDs)
const STRICT_EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

// Non-deliverable, placeholder, or board-support prefixes/domains that must never receive applications
const BLOCKED_LOCAL_PARTS = new Set([
  'noreply',
  'no-reply',
  'donotreply',
  'do-not-reply',
  'mailer-daemon',
  'postmaster',
  'abuse',
  'privacy',
  'legal',
  'terms',
  'dmca',
  'unsubscribe',
]);

const BLOCKED_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'domain.com',
  'test.com',
  'localhost',
  'w3.org',
  // Job-board platform support addresses (never hiring desks)
  'arbeitnow.com',
  'jobicy.com',
  'remotive.com',
  'remoteok.com',
  'remoteok.io',
  'weworkremotely.com',
  // Legacy placeholder outreach domains that do not exist
  'fintech-settlements.com',
  'quant-propdesks.com',
  'satellite-commodities.com',
  'creativesaas-engine.com',
  'fleet-logistics-transit.com',
  'fintech-deutschland.de',
  'cloud-deutschland.de',
  'kuwait-fintech.kw',
  'gulf-quant.com',
]);

// Cache domain MX lookups for 15 minutes inside the running Node process
const mxCache = new Map<string, { mxRecords: string[]; expiresAt: number; error?: string }>();
const MX_CACHE_TTL_MS = 15 * 60 * 1000;

async function resolveMxWithTimeout(domain: string, timeoutMs = 3500): Promise<string[]> {
  const cached = mxCache.get(domain);
  if (cached && cached.expiresAt > Date.now()) {
    if (cached.error) throw new Error(cached.error);
    return cached.mxRecords;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const lookupPromise = dns.resolveMx(domain);
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`DNS MX lookup timed out after ${timeoutMs}ms for ${domain}`)), timeoutMs);
    });

    const records = await Promise.race([lookupPromise, timeoutPromise]);
    // RFC 7505 Null MX (exchange === '' or '.') explicitly signals domain accepts NO email
    const validExchanges = (records || [])
      .filter((r) => r.exchange && r.exchange !== '.' && r.exchange.trim().length > 0)
      .sort((a, b) => a.priority - b.priority)
      .map((r) => r.exchange.toLowerCase());

    mxCache.set(domain, {
      mxRecords: validExchanges,
      expiresAt: Date.now() + MX_CACHE_TTL_MS,
    });

    return validExchanges;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'DNS MX resolution failed';
    mxCache.set(domain, {
      mxRecords: [],
      expiresAt: Date.now() + 2 * 60 * 1000, // Cache failures briefly (2 mins)
      error: msg,
    });
    throw new Error(msg);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Verifies that a target email is syntactically valid, not a blocked/placeholder address,
 * and that its domain publishes active DNS MX mail servers capable of receiving email.
 * Prevents "Address not found" bounce-backs before SMTP is ever called.
 */
export async function verifyRecipientEmail(rawEmail?: string): Promise<EmailVerificationResult> {
  const email = (rawEmail || '').trim().toLowerCase();

  if (!email) {
    return {
      valid: false,
      email: '',
      domain: '',
      mxRecords: [],
      reason: 'No recipient email address present (job requires web form application).',
    };
  }

  if (!STRICT_EMAIL_REGEX.test(email)) {
    return {
      valid: false,
      email,
      domain: '',
      mxRecords: [],
      reason: `Invalid email syntax: "${email}".`,
    };
  }

  const [localPart, domain] = email.split('@');
  if (!localPart || !domain) {
    return {
      valid: false,
      email,
      domain: '',
      mxRecords: [],
      reason: `Malformed email address: "${email}".`,
    };
  }

  if (BLOCKED_LOCAL_PARTS.has(localPart) || localPart.startsWith('noreply') || localPart.startsWith('no-reply')) {
    return {
      valid: false,
      email,
      domain,
      mxRecords: [],
      reason: `Blocked non-reply mailbox prefix ("${localPart}@...") — cannot accept applications.`,
    };
  }

  if (BLOCKED_DOMAINS.has(domain)) {
    return {
      valid: false,
      email,
      domain,
      mxRecords: [],
      reason: `Blocked placeholder or job-board domain ("${domain}") — not a verified employer hiring inbox.`,
    };
  }

  try {
    const mxRecords = await resolveMxWithTimeout(domain);
    if (mxRecords.length === 0) {
      return {
        valid: false,
        email,
        domain,
        mxRecords: [],
        reason: `Domain "${domain}" publishes zero active MX records (cannot receive email). Blocked before sending.`,
      };
    }

    return {
      valid: true,
      email,
      domain,
      mxRecords,
    };
  } catch (err: unknown) {
    const errText = err instanceof Error ? err.message : String(err);
    return {
      valid: false,
      email,
      domain,
      mxRecords: [],
      reason: `DNS MX verification failed for "${domain}": ${errText}. Blocked before sending to avoid bounce-back.`,
    };
  }
}
