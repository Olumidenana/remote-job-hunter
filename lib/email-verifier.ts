export interface EmailVerificationResult {
  valid: boolean;
  email: string;
  domain: string;
  mxRecords: string[];
  reason?: string;
}

const STRICT_EMAIL_REGEX =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

const BLOCKED_LOCAL_PARTS = new Set([
  // No-reply & system addresses
  'noreply',
  'no-reply',
  'donotreply',
  'do-not-reply',
  'mailer-daemon',
  'postmaster',
  'webmaster',
  'hostmaster',
  'admin',
  'administrator',
  'notifications',
  'notification',
  'alerts',
  'alert',
  'newsletter',
  'news',
  'unsubscribe',
  'sentry',
  'wixpress',
  // Customer support & helpdesk (NEVER send job applications here!)
  'support',
  'help',
  'helpdesk',
  'customer',
  'customers',
  'customerservice',
  'customersupport',
  'care',
  'customercare',
  'service',
  'services',
  'feedback',
  'bugs',
  'bug',
  'report',
  'complaints',
  'ticket',
  'tickets',
  // Sales, billing, generic inquiries, legal, PR
  'sales',
  'billing',
  'invoice',
  'invoices',
  'accounts',
  'accounting',
  'finance',
  'payments',
  'info',
  'information',
  'hello',
  'hi',
  'hey',
  'contact',
  'contactus',
  'general',
  'office',
  'reception',
  'enquiries',
  'inquiries',
  'enquiry',
  'inquiry',
  'marketing',
  'partners',
  'partnerships',
  'investor',
  'investors',
  'press',
  'media',
  'pr',
  'events',
  'security',
  'sec',
  'cert',
  'compliance',
  'gdpr',
  'dpo',
  'legal',
  'privacy',
  'terms',
  'dmca',
  'abuse',
]);

const BLOCKED_LOCAL_PREFIXES = [
  'noreply',
  'no-reply',
  'donotreply',
  'do-not-reply',
  'support',
  'helpdesk',
  'customer',
  'billing',
  'sales',
  'marketing',
  'privacy',
  'legal',
  'security',
  'abuse',
];

export function isNonHiringLocalPart(localPart: string): boolean {
  const lp = localPart.trim().toLowerCase();
  if (!lp) return true;
  if (BLOCKED_LOCAL_PARTS.has(lp)) return true;
  return BLOCKED_LOCAL_PREFIXES.some(
    (prefix) => lp === prefix || lp.startsWith(`${prefix}-`) || lp.startsWith(`${prefix}_`) || lp.startsWith(`${prefix}.`) || lp.startsWith(`${prefix}+`)
  );
}

const BLOCKED_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'domain.com',
  'test.com',
  'localhost',
  'w3.org',
  'sentry.io',
  'wixpress.com',
  'sentry-next.wixpress.com',
  'arbeitnow.com',
  'jobicy.com',
  'remotive.com',
  'remoteok.com',
  'remoteok.io',
  'weworkremotely.com',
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

const mxCache = new Map<string, { mxRecords: string[]; expiresAt: number; error?: string }>();
const MX_CACHE_TTL_MS = 15 * 60 * 1000;

interface DohAnswer {
  type?: number;
  data?: string;
}

interface DohResponse {
  Status?: number;
  Answer?: DohAnswer[];
}

/**
 * Resolves DNS MX records via Cloudflare DNS-over-HTTPS (works identically in
 * Cloudflare Workers edge runtime AND Node.js without Node `dns` dependency).
 */
async function resolveMxOverHttps(domain: string, timeoutMs = 4000): Promise<string[]> {
  const cached = mxCache.get(domain);
  if (cached && cached.expiresAt > Date.now()) {
    if (cached.error) throw new Error(cached.error);
    return cached.mxRecords;
  }

  try {
    const res = await fetch(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`,
      {
        headers: { Accept: 'application/dns-json' },
        signal: AbortSignal.timeout(timeoutMs),
      }
    );

    if (!res.ok) {
      throw new Error(`DoH returned HTTP ${res.status} for ${domain}`);
    }

    const data = (await res.json()) as DohResponse;
    // Status 3 = NXDOMAIN (domain does not exist)
    if (data.Status === 3) {
      throw new Error(`Domain "${domain}" does not exist (NXDOMAIN)`);
    }

    const answers = Array.isArray(data.Answer) ? data.Answer : [];
    const parsed = answers
      .filter((a) => a.type === 15 && typeof a.data === 'string')
      .map((a) => {
        const parts = (a.data || '').trim().split(/\s+/);
        const priority = parseInt(parts[0] || '10', 10);
        const exchange = (parts[1] || '').replace(/\.$/, '').toLowerCase();
        return { priority: Number.isNaN(priority) ? 10 : priority, exchange };
      })
      .filter((r) => r.exchange && r.exchange !== '.')
      .sort((a, b) => a.priority - b.priority)
      .map((r) => r.exchange);

    mxCache.set(domain, {
      mxRecords: parsed,
      expiresAt: Date.now() + MX_CACHE_TTL_MS,
    });

    return parsed;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'DNS MX resolution failed';
    mxCache.set(domain, {
      mxRecords: [],
      expiresAt: Date.now() + 2 * 60 * 1000,
      error: msg,
    });
    throw new Error(msg);
  }
}

export async function verifyRecipientEmail(rawEmail?: string): Promise<EmailVerificationResult> {
  const email = (rawEmail || '').trim().toLowerCase();

  if (!email) {
    return {
      valid: false,
      email: '',
      domain: '',
      mxRecords: [],
      reason: 'No recipient email address present.',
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

  // Reject image/asset filenames mistakenly matched by regex (e.g. icon@2x.png)
  if (/\.(png|jpg|jpeg|gif|svg|webp|ico|css|js)$/i.test(domain)) {
    return {
      valid: false,
      email,
      domain,
      mxRecords: [],
      reason: `Rejected non-email asset string ("${email}").`,
    };
  }

  if (isNonHiringLocalPart(localPart)) {
    return {
      valid: false,
      email,
      domain,
      mxRecords: [],
      reason: `Blocked non-hiring / customer support mailbox ("${localPart}@${domain}") — applications must only go to hiring, engineering, or founder addresses.`,
    };
  }

  if (BLOCKED_DOMAINS.has(domain)) {
    return {
      valid: false,
      email,
      domain,
      mxRecords: [],
      reason: `Blocked placeholder or aggregator domain ("${domain}").`,
    };
  }

  try {
    const mxRecords = await resolveMxOverHttps(domain);
    if (mxRecords.length === 0) {
      return {
        valid: false,
        email,
        domain,
        mxRecords: [],
        reason: `Domain "${domain}" publishes zero active MX records. Blocked before sending.`,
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
      reason: `DNS MX verification failed for "${domain}": ${errText}.`,
    };
  }
}
