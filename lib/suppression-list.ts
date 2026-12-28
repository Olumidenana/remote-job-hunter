import { extractDomain, normalizeCompany } from './tracker';

export interface SuppressionCheckResult {
  suppressed: boolean;
  reason?: string;
}

/**
 * Permanent Do-Not-Contact (DNC) list.
 * Any company, domain, or email matching these rules is HARD-BLOCKED across all routes,
 * cron jobs, manual sends, and outreach sweeps.
 */
const SUPPRESSED_COMPANY_ROOTS = [
  'osean',
  'oseanlab',
  'oseanlabs',
  'oseanlabskk',
  'oceanlab',
  'oceanlabs',
];

const SUPPRESSED_DOMAINS = [
  'oseanlabs.com',
  'oseanlabs.jp',
  'oseanlabs.io',
  'osean.jp',
  'osean.io',
  'osean-labs.com',
  'oceanlabs.com',
  'oceanlabs.io',
];

const SUPPRESSED_EMAILS: string[] = [];

function getEnvSuppressedEntries(): string[] {
  const raw = process.env.SUPPRESSED_TARGETS || '';
  return raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Checks whether a company, email address, or URL is on the permanent Do-Not-Contact list.
 */
export function checkSuppression(params: {
  company?: string;
  recipientEmail?: string;
  jobUrl?: string;
}): SuppressionCheckResult {
  const email = (params.recipientEmail || '').trim().toLowerCase();
  const domain = extractDomain(email) || extractDomain(params.jobUrl);
  const compNorm = normalizeCompany(params.company);
  const rawCompanyLower = (params.company || '').toLowerCase();
  const envEntries = getEnvSuppressedEntries();

  if (email && (SUPPRESSED_EMAILS.includes(email) || envEntries.includes(email))) {
    return {
      suppressed: true,
      reason: `Permanent Do-Not-Contact block: email "${email}" is suppressed.`,
    };
  }

  if (domain) {
    const matchedDomain =
      SUPPRESSED_DOMAINS.find((d) => domain === d || domain.endsWith(`.${d}`)) ||
      envEntries.find((e) => !e.includes('@') && (domain === e || domain.endsWith(`.${e}`)));
    if (matchedDomain) {
      return {
        suppressed: true,
        reason: `Permanent Do-Not-Contact block: domain "${domain}" matches suppressed target "${matchedDomain}".`,
      };
    }

    // Also catch domain roots containing suppressed company roots (e.g. oseanlabs.co.jp)
    const domainRoot = domain.replace(/[^a-z0-9]/g, '');
    const matchedRootInDomain = SUPPRESSED_COMPANY_ROOTS.find((root) => domainRoot.includes(root));
    if (matchedRootInDomain) {
      return {
        suppressed: true,
        reason: `Permanent Do-Not-Contact block: domain "${domain}" matches suppressed employer "${matchedRootInDomain}".`,
      };
    }
  }

  if (compNorm) {
    const matchedCompany = SUPPRESSED_COMPANY_ROOTS.find(
      (root) => compNorm === root || compNorm.includes(root) || root.includes(compNorm)
    );
    if (matchedCompany && compNorm.length >= 4) {
      return {
        suppressed: true,
        reason: `Permanent Do-Not-Contact block: company "${params.company}" is permanently suppressed.`,
      };
    }
  }

  if (rawCompanyLower.includes('osean') || rawCompanyLower.includes('ocean lab')) {
    return {
      suppressed: true,
      reason: `Permanent Do-Not-Contact block: company "${params.company}" is permanently suppressed.`,
    };
  }

  for (const envItem of envEntries) {
    if (envItem.length >= 4 && (rawCompanyLower.includes(envItem) || email.includes(envItem))) {
      return {
        suppressed: true,
        reason: `Permanent Do-Not-Contact block: matched SUPPRESSED_TARGETS entry "${envItem}".`,
      };
    }
  }

  return { suppressed: false };
}
