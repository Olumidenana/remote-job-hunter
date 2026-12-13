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

/**
 * IMPORTANT (Stage 1 Anti-Bounce Fix):
 * Previously this array contained 9 fabricated placeholder domains (e.g. fintech-settlements.com,
 * quant-propdesks.com, kuwait-fintech.kw) that caused automatic Gmail "Address not found" bounce-backs.
 * It is intentionally empty by default: proactive outreach ONLY sends to real, user-verified companies
 * and verified email addresses added via the Custom Target form (and verified via DNS MX before dispatch).
 */
export const CURATED_OUTREACH_TARGETS: OutreachTarget[] = [];

export function generateDiagnosticPitch(target: OutreachTarget): DiagnosticPitchPackage {
  const candidate = DEFAULT_CANDIDATE;
  const isQuant = target.recommendedCV === 'Quant';
  let cvFile = isQuant ? candidate.cvFiles.quant.filename : candidate.cvFiles.fullStack.filename;
  let cvName = isQuant ? candidate.cvFiles.quant.name : candidate.cvFiles.fullStack.name;

  if (target.language === 'de') {
    cvFile = 'Olumide_Adeyemi-Nana_Systems_Architect_Lebenslauf_DE.pdf';
    cvName = 'German Systems Architect Lebenslauf (PDF)';
    const subject = `Architektur-Diagnose für ${target.company}: ${target.urgencyHook}`;
    const fullBody = `Sehr geehrtes Engineering-Team bei ${target.company},

ich wende mich direkt an Ihre technische Leitung bezüglich einer kritischen Architektur-Schwachstelle: ${target.diagnosedProblem}

${target.consequenceOfDelay}

Mein Name ist Olumide Adeyemi-Nana. Als Senior Full-Stack & Systems Architect mit fundierter Ingenieurausbildung (Obafemi Awolowo University) entwickle ich Software nach den Maßstäben kritischer Infrastruktur – mit klarem Fokus auf Latenz-Minimierung, Concurrency-Sicherheit und deterministische Fail-Safes.

Ich habe die Lösung für diese Herausforderung bereits in Produktion gebaut und verifiziert:
• Referenzsystem: ${target.candidateFlagshipUsed} (${target.solvedBySystem})
• Verifizierter Benchmark: Null Dateninkonsistenz, deterministische PostgreSQL Row-Level-Locks und sub-100ms Ausführungszeit unter hoher Last.
• Produktionsreferenzen und Live-Code:
  - Portfolio: ${candidate.portfolioUrl}
  - GitHub: ${candidate.githubUrl}
  - Flaggschiff: GOD'S EYE Sovereign Intelligence & ChopOS POS Architecture

Was ich ab sofort für ${target.company} leisten kann:
1. Sofortiges technisches Audit Ihrer Daten-Pipelines und Concurrency-Handler.
2. Beseitigung von Latenz-Engpässen und Race Conditions bei Transaktionen.
3. Bereitstellung deterministischer, hochskalierbarer Systeme ohne explodierende Cloud-Kosten.
4. Volle Zeitzonen-Synchronität: Ich arbeite aus der WAT-Zeitzone (GMT+1), zeitlich zu 100 % synchron mit Deutschland / MEZ (UTC+1).

Im Anhang finden Sie meinen aktuellen Lebenslauf als PDF (${cvName} – ${cvFile}). Ich stehe ab sofort für ein 15-minütiges technisches Gespräch zur Verfügung.

Kontakt:
• E-Mail: ${candidate.email}
• WhatsApp / Tel: ${candidate.phone}
• Live-Portfolio: ${candidate.portfolioUrl}

Mit freundlichen Grüßen,

${candidate.name}
${candidate.headline}
GitHub: @Olumidenana`;

    const hookPitch = `Sehr geehrtes Team bei ${target.company},

${target.urgencyHook} ${target.consequenceOfDelay}

Als Senior Systems Architect habe ich genau dieses Problem bereits in Produktion gelöst: ${target.candidateFlagshipUsed} (${target.solvedBySystem}). Ich arbeite aus GMT+1 (100% MEZ-synchron) und stehe ab sofort zur Verfügung. Live-Code: ${candidate.portfolioUrl} (GitHub: github.com/Olumidenana). Anbei mein Lebenslauf als PDF.`;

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

  // Kuwait / Gulf region customization
  const isGulf = target.region === 'KUWAIT_GULF';
  const gulfTimezoneNote = isGulf
    ? `\n• Timezone Alignment: Working from WAT (GMT+1), I am only 2 hours from Kuwait/Gulf time (GMT+3), providing full-day real-time business overlap with Kuwait City, Dubai, and Riyadh.`
    : '';

  const subject = isGulf
    ? `Technical Architecture Diagnostic for ${target.company} (Kuwait/Gulf GMT+3 Overlap) — ${target.urgencyHook}`
    : `Urgent Architecture Diagnostic for ${target.company} — ${target.urgencyHook}`;

  const fullBody = `Dear ${target.company} Engineering Leadership,

I am writing directly to address a critical architectural vulnerability that frequently compromises systems in your sector: ${target.diagnosedProblem}

${target.consequenceOfDelay}

My name is Olumide Adeyemi-Nana. I am a Full-Stack Systems Engineer and Sovereign Architecture Quant. My engineering foundation from Obafemi Awolowo University (OAU) approaches software like critical physical infrastructure—diagnosing stress points, friction, and concurrency bottlenecks before they trigger systemic failure.

I have already engineered and benchmarked the exact production solution to this problem:
• Built ${target.candidateFlagshipUsed}: ${target.solvedBySystem}
• Verified Benchmark: Zero data corruption, deterministic ACID row-level locking, and sub-100ms algorithmic execution under high concurrency.
• Live Production Proof: You can inspect my live code, test suites, and GitHub repositories directly at:
  - Portfolio: ${candidate.portfolioUrl}
  - GitHub: ${candidate.githubUrl}
  - Flagship: GOD'S EYE Sovereign Intelligence & MT5 Execution Architecture

What I can do for ${target.company} this week:
1. Conduct an immediate architectural audit of your data pipelines and concurrency handlers.
2. Eliminate latency bottlenecks and double-spending race conditions.
3. Deploy deterministic, high-throughput systems that scale seamlessly without ballooning cloud costs.${gulfTimezoneNote}

Attached is my ${cvName} (${cvFile}). I am available for immediate engagement and can deliver production improvements starting this week.

Let's schedule a 15-minute technical audit:
• Direct Email: ${candidate.email}
• Direct Phone / WhatsApp: ${candidate.phone}
• Live Portfolio: ${candidate.portfolioUrl}

Warm regards,

${candidate.name}
${candidate.headline}
Obafemi Awolowo University Alum
GitHub: @Olumidenana`;

  const hookPitch = `Hi ${target.company} Team,

${target.urgencyHook} If this is not resolved, ${target.consequenceOfDelay}

I'm Olumide, a Full-Stack Systems Engineer and Sovereign Architecture Quant. I have already solved this in production with ${target.candidateFlagshipUsed} (${target.solvedBySystem}).${isGulf ? ' Available immediately with full GMT+3 Kuwait/Gulf business hours overlap.' : ''} You can inspect my live code at ${candidate.portfolioUrl} and github.com/Olumidenana. Attached is my ${cvName}. Let's connect for 15 minutes this week.`;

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
  let defaultProblem = 'Scalability bottlenecks and brittle backend webhook / state handling.';
  let defaultConsequence = 'Silent state desynchronization, duplicate writes, and hard-to-debug production incidents.';
  let defaultSolved = 'Full-stack TypeScript (Next.js App Router), Python 3.12 (FastAPI + Pydantic v2), and Supabase/Postgres architectures with HMAC-verified webhooks.';
  let defaultFlagship = 'Remote Job Hunter & Motion OAU Production Systems';
  let defaultCV: 'FullStack' | 'Quant' = 'FullStack';

  if (sector === 'QUANT_TRADING') {
    defaultProblem = 'Delayed market signal telemetry and fragmented execution scripts across MetaTrader 5 feeds.';
    defaultConsequence = 'Missed entries, inconsistent chart telemetry, and manual execution overhead.';
    defaultSolved = 'Python 3.12 + MetaTrader5 integration paired with interactive lightweight-charts.js dashboards (ict-flux-desk).';
    defaultFlagship = 'ICT Flux Desk (Python + MetaTrader 5)';
    defaultCV = 'Quant';
  } else if (sector === 'SATELLITE_INTELLIGENCE') {
    defaultProblem = 'Unstructured async data ingestion and fragile API pipeline validation.';
    defaultConsequence = 'Pipeline crashes and unverified upstream responses breaking downstream analytics.';
    defaultSolved = 'Typed async Python 3.12 microservices using FastAPI, Pydantic v2, and httpx.';
    defaultFlagship = 'AutoCare AI & Lean Sentinel (FastAPI + AsyncIO)';
    defaultCV = 'Quant';
  } else if (sector === 'FINTECH_PAYMENTS') {
    defaultProblem = 'Unverified payment webhook handling and inconsistent order status synchronization.';
    defaultConsequence = 'Spoofed payment callbacks, dropped order updates, and manual reconciliation headaches.';
    defaultSolved = 'Node.js + Express raw-body HMAC-SHA512 Paystack webhook verification backed by Supabase SQL schemas and Google Sheets sync.';
    defaultFlagship = 'Skincare & Food Commerce Paystack Backends';
    defaultCV = 'FullStack';
  }

  const cleanDomain = domain.toLowerCase().replace(/https?:\/\//, '').split('/')[0].trim();
  // NEVER guess founders@domain — require an explicitly verified contact email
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
    urgencyHook: `Engineering note for ${company}: ${customProblem || defaultProblem}`,
    recommendedCV: defaultCV,
  };
}
