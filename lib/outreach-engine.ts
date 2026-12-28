import { DEFAULT_CANDIDATE } from './profile';

export type OutreachSector =
  | 'FINTECH_PAYMENTS'
  | 'QUANT_TRADING'
  | 'SATELLITE_INTELLIGENCE'
  | 'HIGH_CONCURRENCY_SAAS'
  | 'GEOSPATIAL_LOGISTICS'
  | 'GERMAN_FINTECH'
  | 'GERMAN_CLOUD_SAAS'
  | 'KUWAIT_GULF_FINTECH'
  | 'GULF_QUANT_PROP';

export interface OutreachTarget {
  id: string;
  company: string;
  domain: string;
  contactEmail: string;
  sector: OutreachSector;
  diagnosedProblem: string;
  consequenceOfDelay: string;
  solvedBySystem: string;
  candidateFlagshipUsed: string;
  urgencyHook: string;
  recommendedCV: 'FullStack' | 'Quant';
  language?: 'de' | 'en' | 'ar';
  region?: 'GERMANY' | 'KUWAIT_GULF' | 'GLOBAL' | 'US_AMERICAS';
}

export interface DiagnosticPitchPackage {
  target: OutreachTarget;
  subject: string;
  hookPitch: string;
  fullBody: string;
  mailtoUrl: string;
  recommendedCVFile: string;
  recommendedCVName: string;
}

export const CURATED_OUTREACH_TARGETS: OutreachTarget[] = [];

/**
 * Generates a short, grounded, human-sounding outreach email for manually verified companies.
 */
export function generateDiagnosticPitch(target: OutreachTarget): DiagnosticPitchPackage {
  const candidate = DEFAULT_CANDIDATE;
  const isPython = target.recommendedCV === 'Quant';
  const cvFile = isPython ? candidate.cvFiles.quant.filename : candidate.cvFiles.fullStack.filename;
  const cvName = isPython ? candidate.cvFiles.quant.name : candidate.cvFiles.fullStack.name;

  const subject = `Quick workflow note for ${target.company}`;

  const fullBody = `Hi ${target.company} team,

I was looking through ${target.domain} and noticed ${target.diagnosedProblem}

I'm Olumide, a full-stack developer (TypeScript/Next.js, Node.js/Express, Python/FastAPI). I've built practical systems for this exact workflow — including ${target.candidateFlagshipUsed} (${target.solvedBySystem}).

If you're open to it, I can record a short 60-second walkthrough showing how this could work for ${target.company}—no obligation. Worth sending over?

Best,
${candidate.name}
Portfolio: ${candidate.portfolioUrl}
GitHub: ${candidate.githubUrl}
WhatsApp / Phone: ${candidate.phone}`;

  const hookPitch = `Hi ${target.company} team — I noticed ${target.diagnosedProblem} on ${target.domain}. I built ${target.candidateFlagshipUsed} to solve this exact workflow. Happy to send a quick 60-second preview for ${target.company} if helpful.`;

  const mailtoUrl = `mailto:${target.contactEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(fullBody)}`;

  return {
    target,
    subject,
    hookPitch,
    fullBody,
    mailtoUrl,
    recommendedCVFile: cvFile,
    recommendedCVName: cvName,
  };
}

export function createCustomOutreachTarget(
  company: string,
  domain: string,
  verifiedEmail: string,
  sector: OutreachSector,
  customProblem?: string
): OutreachTarget {
  let defaultProblem = 'manual ordering/booking steps that could be automated into a fast web checkout.';
  let defaultConsequence = 'Lost after-hours customers and repetitive manual chat follow-ups.';
  let defaultSolved = 'Next.js/TypeScript + Node.js/Express + Paystack HMAC-verified webhooks + Supabase/Google Sheets sync.';
  let defaultFlagship = 'SMB Booking & Paystack Checkout Suite';
  let defaultCV: 'FullStack' | 'Quant' = 'FullStack';

  if (sector === 'QUANT_TRADING' || sector === 'SATELLITE_INTELLIGENCE') {
    defaultProblem = 'manual data workflows or slow Python/API automations.';
    defaultConsequence = 'Time wasted on repetitive data handling and fragile scripts.';
    defaultSolved = 'Async Python 3.12 + FastAPI + Pydantic v2 services and interactive dashboards.';
    defaultFlagship = 'AutoCare AI & Python FastAPI Automation Backends';
    defaultCV = 'Quant';
  }

  const cleanDomain = domain.toLowerCase().replace(/https?:\/\//, '').split('/')[0].trim();
  const contactEmail = verifiedEmail.trim().toLowerCase();

  return {
    id: `custom-outreach-${Date.now()}`,
    company,
    domain: cleanDomain,
    contactEmail,
    sector,
    diagnosedProblem: customProblem || defaultProblem,
    consequenceOfDelay: defaultConsequence,
    solvedBySystem: defaultSolved,
    candidateFlagshipUsed: defaultFlagship,
    urgencyHook: customProblem || defaultProblem,
    recommendedCV: defaultCV,
  };
}
