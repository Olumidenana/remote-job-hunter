import { RemoteJob, ScanResult } from '@/types/job';
import { analyzeJobInstructions } from './instruction-reader';
import { analyzeJobSafety } from './scam-shield';
import { detectAndTranslateJob } from './translator';
import { analyzeATSMatch } from './cv-tailor';
import { fetchHackerNewsHiringJobs } from './social-feed-engine';
import { checkSuppression } from './suppression-list';

interface ArbeitnowJob {
  slug: string;
  title: string;
  company_name: string;
  description: string;
  remote: boolean;
  url: string;
  tags: string[];
  location: string;
  created_at: number;
}

interface JobicyJob {
  id: number;
  url: string;
  jobTitle: string;
  companyName: string;
  companyLogo?: string;
  jobGeo?: string;
  pubDate: string;
  annualSalaryMin?: string | number;
  annualSalaryMax?: string | number;
  salaryCurrency?: string;
  jobDescription?: string;
}

interface RemotiveJob {
  id: number;
  url: string;
  title: string;
  company_name: string;
  company_logo?: string;
  candidate_required_location?: string;
  tags?: string[];
  salary?: string;
  publication_date: string;
  description?: string;
}

// Non-engineering roles or closed listings that must NEVER appear as engineering matches
const EXCLUDED_TITLE_PATTERNS = [
  /applications?\s+closed/i,
  /\baccount\s+executive\b/i,
  /\bsales\b/i,
  /\brecruiter\b/i,
  /\btalent\s+acquisition\b/i,
  /\bproject\s+manager\b/i,
  /\bproduct\s+operations\b/i,
  /\boperations\s+manager\b/i,
  /\bcustomer\s+support\b/i,
  /\bcustomer\s+success\b/i,
  /\bmarketing\b/i,
  /\bcopywriter\b/i,
  /\bcontent\s+writer\b/i,
  /\bhuman\s+resources\b/i,
  /\blegal\b/i,
  /\bfinance\s+manager\b/i,
  /\boffensive\s+security\b/i,
  /\bred\s+team\b/i,
];

// Primary stacks Olumide does NOT use — avoid wasting applications on mismatched specialist titles
const MISMATCHED_STACK_TITLE_PATTERNS = [
  /\brails\b/i,
  /\bruby\b/i,
  /\b\.net\b/i,
  /\bc#\b/i,
  /\bphp\b/i,
  /\blaravel\b/i,
  /\bsymfony\b/i,
  /\bwordpress\b/i,
  /\bios\s+engineer\b/i,
  /\bswift\b/i,
  /\bandroid\s+engineer\b/i,
  /\bkotlin\b/i,
  /\bsalesforce\b/i,
  /\bsap\b/i,
  /\bjava\s+developer\b/i,
  /\bspring\s+boot\b/i,
  /\bgolang\b/i,
  /\brust\s+engineer\b/i,
  /\bembedded\b/i,
  /\bfirmware\b/i,
];

export function isRelevantEngineeringRole(title: string, company: string): boolean {
  const combined = `${title} ${company}`.trim();
  if (!title || !company) return false;
  if (EXCLUDED_TITLE_PATTERNS.some((rx) => rx.test(combined))) return false;
  if (MISMATCHED_STACK_TITLE_PATTERNS.some((rx) => rx.test(title))) return false;

  const isDevTitle =
    /\b(engineer|developer|full[\s-]?stack|front[\s-]?end|back[\s-]?end|software|web|python|typescript|next\.?js|react|node\.?js|fastapi|ai\s+engineer|automation)\b/i.test(
      title
    );
  return isDevTitle;
}

export function detectShiftType(
  title: string,
  tags: string[] = [],
  description: string = '',
  location: string = ''
): {
  isNightShift: boolean;
  shiftType: 'NIGHT_SHIFT' | 'US_EVENING' | 'FLEXIBLE_ASYNC' | 'STANDARD_DAY';
  shiftReason: string;
} {
  const text = `${title} ${tags.join(' ')} ${description} ${location}`.toLowerCase();

  if (
    text.includes('night shift') ||
    text.includes('overnight') ||
    text.includes('on-call') ||
    text.includes('after-hours')
  ) {
    return {
      isNightShift: true,
      shiftType: 'NIGHT_SHIFT',
      shiftReason: 'Explicit night / on-call coverage role',
    };
  }

  if (
    text.includes('est') ||
    text.includes('pst') ||
    text.includes('americas') ||
    text.includes('us hours') ||
    text.includes('us overlap')
  ) {
    return {
      isNightShift: true,
      shiftType: 'US_EVENING',
      shiftReason: 'US hours align with WAT (GMT+1) afternoon/evening schedule',
    };
  }

  if (
    text.includes('async') ||
    text.includes('asynchronous') ||
    text.includes('flexible hours') ||
    text.includes('flexible schedule')
  ) {
    return {
      isNightShift: true,
      shiftType: 'FLEXIBLE_ASYNC',
      shiftReason: 'Asynchronous / flexible remote schedule',
    };
  }

  return {
    isNightShift: false,
    shiftType: 'STANDARD_DAY',
    shiftReason: 'Standard business hours (GMT+1 / Europe friendly)',
  };
}

function cleanHtml(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/<[^>]*>?/gm, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/gi, '/')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function isLocationCompatible(loc: string = ''): boolean {
  const l = loc.toLowerCase();
  if (
    l.includes('usa only') ||
    l.includes('us only') ||
    l.includes('united states only') ||
    l.includes('canada only') ||
    l.includes('uk only') ||
    l.includes('germany only') ||
    l.includes('eu only') ||
    l.includes('europe only')
  ) {
    return false;
  }
  return true;
}

/**
 * Scores strictly against Olumide's 5 verified real stacks (no fake keyword inflation).
 */
function calculateMatchScore(
  title: string,
  tags: string[],
  description: string
): {
  score: number;
  reasons: string[];
  synergy: string[];
} {
  const text = `${title} ${tags.join(' ')} ${description}`.toLowerCase();
  const reasons: string[] = [];
  const synergy: string[] = [];

  let score = 45;

  const stackChecks = [
    { key: 'typescript', name: 'TypeScript', points: 14, reason: 'Matches your core TypeScript stack' },
    { key: 'next.js', name: 'Next.js', points: 15, reason: 'Direct match for your Next.js App Router experience' },
    { key: 'nextjs', name: 'Next.js', points: 15, reason: 'Direct match for your Next.js App Router experience' },
    { key: 'react', name: 'React', points: 12, reason: 'Matches your React + Vite/Next.js frontend work' },
    { key: 'tailwind', name: 'Tailwind CSS', points: 6, reason: 'Matches your Tailwind CSS styling workflow' },
    { key: 'node.js', name: 'Node.js', points: 12, reason: 'Matches your Node.js + Express backend projects' },
    { key: 'express', name: 'Express', points: 10, reason: 'Direct match for your Express API & webhook backends' },
    { key: 'python', name: 'Python', points: 14, reason: 'Matches your Python 3.12 async backend stack' },
    { key: 'fastapi', name: 'FastAPI', points: 14, reason: 'Direct match for your FastAPI + Pydantic v2 APIs' },
    { key: 'supabase', name: 'Supabase', points: 10, reason: 'Matches your Supabase + PostgreSQL apps' },
    { key: 'postgres', name: 'PostgreSQL', points: 8, reason: 'Aligns with your PostgreSQL/Supabase schema experience' },
    { key: 'cloudflare', name: 'Cloudflare Workers', points: 12, reason: 'Direct match for your Cloudflare Workers + D1 deployments' },
    { key: 'full stack', name: 'Full-Stack', points: 10, reason: 'Strong full-stack web delivery fit' },
    { key: 'full-stack', name: 'Full-Stack', points: 10, reason: 'Strong full-stack web delivery fit' },
    { key: 'javascript', name: 'JavaScript', points: 8, reason: 'Matches your core JavaScript ES6+ experience' },
    { key: 'whatsapp', name: 'WhatsApp Automation', points: 10, reason: 'Direct match for your AutoCare AI WhatsApp workflows' },
    { key: 'webhook', name: 'Webhooks & Payments', points: 8, reason: 'Matches your HMAC-verified payment webhook backends' },
    { key: 'ai', name: 'AI Workflows', points: 6, reason: 'Aligns with your practical AI API integrations' },
  ];

  for (const item of stackChecks) {
    if (text.includes(item.key)) {
      score += item.points;
      if (!synergy.includes(item.name)) synergy.push(item.name);
      if (reasons.length < 3 && !reasons.includes(item.reason)) {
        reasons.push(item.reason);
      }
    }
  }

  // Cap honestly so non-matching roles stay below the 70 threshold
  score = Math.min(Math.max(score, 40), 96);

  if (reasons.length === 0) {
    reasons.push('General software engineering listing');
  }

  return { score, reasons, synergy };
}

export async function fetchRemoteJobs(): Promise<ScanResult> {
  const jobs: RemoteJob[] = [];
  const now = new Date();
  let suspiciousCount = 0;

  // 1. Hacker News "Who is Hiring?" direct founder posts
  try {
    const hnHiringJobs = await fetchHackerNewsHiringJobs();
    for (const h of hnHiringJobs) {
      if (isRelevantEngineeringRole(h.title, h.company)) {
        jobs.push(h);
      }
    }
  } catch (err) {
    console.error('Error in HN hiring fetch:', err);
  }

  // 2. Arbeitnow API
  try {
    const res = await fetch('https://www.arbeitnow.com/api/job-board-api', {
      headers: { 'User-Agent': 'RemoteJobHunter/2.0' },
      next: { revalidate: 1800 },
    });
    if (res.ok) {
      const data = await res.json();
      const rawList: ArbeitnowJob[] = data.data || [];

      for (const item of rawList.slice(0, 80)) {
        if (!item.remote) continue;
        if (!isRelevantEngineeringRole(item.title, item.company_name)) continue;
        const cleanDesc = cleanHtml(item.description);
        const { score, reasons, synergy } = calculateMatchScore(item.title, item.tags || [], cleanDesc);

        if (score >= 55 && isLocationCompatible(item.location)) {
          const publishedDate = new Date(item.created_at * 1000);
          const isUrgent = now.getTime() - publishedDate.getTime() < 48 * 3600 * 1000;

          const safety = analyzeJobSafety({
            title: item.title,
            company: item.company_name,
            description: cleanDesc,
            applyUrl: item.url,
            source: 'Arbeitnow',
          });

          if (safety.riskLevel === 'SUSPICIOUS_SCAM') {
            suspiciousCount++;
            continue;
          }

          const instructions = analyzeJobInstructions({
            title: item.title,
            company: item.company_name,
            description: cleanDesc,
            applyUrl: item.url,
            tags: item.tags || [],
          });

          const translation = detectAndTranslateJob(item.title, cleanDesc, item.company_name);
          const atsAnalysis = analyzeATSMatch({ title: item.title, tags: item.tags || [], description: cleanDesc });

          jobs.push({
            id: `arbeitnow-${item.slug}`,
            title: item.title,
            company: item.company_name,
            location: item.location || 'Remote (Worldwide / EMEA)',
            isWorldwide: isLocationCompatible(item.location),
            url: item.url,
            applyUrl: item.url,
            source: 'Arbeitnow',
            tags: item.tags || ['Remote'],
            description: cleanDesc.slice(0, 360) + '...',
            publishedAt: publishedDate.toISOString(),
            matchScore: score,
            matchReasons: reasons,
            synergyStack: synergy,
            urgent: isUrgent,
            instructions,
            safety,
            translation,
            atsAnalysis,
          });
        }
      }
    }
  } catch (err) {
    console.error('Error fetching from Arbeitnow:', err);
  }

  // 3. Jobicy API (engineering category only!)
  try {
    const res = await fetch('https://jobicy.com/api/v2/remote-jobs?count=35&industry=dev', {
      headers: { 'User-Agent': 'RemoteJobHunter/2.0' },
      next: { revalidate: 1800 },
    });
    if (res.ok) {
      const data = await res.json();
      const rawList: JobicyJob[] = data.jobs || [];

      for (const item of rawList) {
        const cleanTitle = cleanHtml(item.jobTitle);
        const cleanCompany = cleanHtml(item.companyName);
        if (!isRelevantEngineeringRole(cleanTitle, cleanCompany)) continue;

        const cleanDesc = cleanHtml(item.jobDescription || '');
        const { score, reasons, synergy } = calculateMatchScore(cleanTitle, ['Remote', 'Software'], cleanDesc);

        if (score >= 55 && isLocationCompatible(item.jobGeo)) {
          const publishedDate = new Date(item.pubDate);
          const isUrgent = now.getTime() - publishedDate.getTime() < 72 * 3600 * 1000;
          const salaryText =
            item.annualSalaryMin && item.annualSalaryMax
              ? `${item.salaryCurrency || '$'}${item.annualSalaryMin}–${item.annualSalaryMax}`
              : undefined;

          const safety = analyzeJobSafety({
            title: cleanTitle,
            company: cleanCompany,
            description: cleanDesc,
            applyUrl: item.url,
            source: 'Jobicy',
          });

          if (safety.riskLevel === 'SUSPICIOUS_SCAM') {
            suspiciousCount++;
            continue;
          }

          const instructions = analyzeJobInstructions({
            title: cleanTitle,
            company: cleanCompany,
            description: cleanDesc,
            applyUrl: item.url,
            tags: ['Remote', 'Engineering'],
          });

          const translation = detectAndTranslateJob(cleanTitle, cleanDesc, cleanCompany);
          const atsAnalysis = analyzeATSMatch({ title: cleanTitle, tags: ['Remote', 'Engineering'], description: cleanDesc });

          jobs.push({
            id: `jobicy-${item.id}`,
            title: cleanTitle,
            company: cleanCompany,
            companyLogo: item.companyLogo,
            location: item.jobGeo || 'Worldwide Remote',
            isWorldwide: isLocationCompatible(item.jobGeo),
            url: item.url,
            applyUrl: item.url,
            source: 'Jobicy',
            tags: ['Remote', 'Engineering'],
            description: cleanDesc.slice(0, 360) + '...',
            salary: salaryText,
            publishedAt: publishedDate.toISOString(),
            matchScore: score,
            matchReasons: reasons,
            synergyStack: synergy,
            urgent: isUrgent,
            instructions,
            safety,
            translation,
            atsAnalysis,
          });
        }
      }
    }
  } catch (err) {
    console.error('Error fetching from Jobicy:', err);
  }

  // 4. Remotive API (software-dev)
  try {
    const res = await fetch('https://remotive.com/api/remote-jobs?category=software-dev&limit=35', {
      headers: { 'User-Agent': 'RemoteJobHunter/2.0' },
      next: { revalidate: 1800 },
    });
    if (res.ok) {
      const data = await res.json();
      const rawList: RemotiveJob[] = data.jobs || [];

      for (const item of rawList) {
        if (!isRelevantEngineeringRole(item.title, item.company_name)) continue;
        const cleanDesc = cleanHtml(item.description || '');
        const { score, reasons, synergy } = calculateMatchScore(item.title, item.tags || [], cleanDesc);

        if (score >= 55 && isLocationCompatible(item.candidate_required_location)) {
          const publishedDate = new Date(item.publication_date);
          const isUrgent = now.getTime() - publishedDate.getTime() < 72 * 3600 * 1000;

          const safety = analyzeJobSafety({
            title: item.title,
            company: item.company_name,
            description: cleanDesc,
            applyUrl: item.url,
            source: 'Remotive',
          });

          if (safety.riskLevel === 'SUSPICIOUS_SCAM') {
            suspiciousCount++;
            continue;
          }

          const instructions = analyzeJobInstructions({
            title: item.title,
            company: item.company_name,
            description: cleanDesc,
            applyUrl: item.url,
            tags: item.tags || ['Remote', 'Software'],
          });

          const translation = detectAndTranslateJob(item.title, cleanDesc, item.company_name);
          const atsAnalysis = analyzeATSMatch({
            title: item.title,
            tags: item.tags || ['Remote', 'Software'],
            description: cleanDesc,
          });

          jobs.push({
            id: `remotive-${item.id}`,
            title: item.title,
            company: item.company_name,
            companyLogo: item.company_logo,
            location: item.candidate_required_location || 'Worldwide Remote',
            isWorldwide: isLocationCompatible(item.candidate_required_location),
            url: item.url,
            applyUrl: item.url,
            source: 'Remotive',
            tags: item.tags || ['Remote', 'Software'],
            description: cleanDesc.slice(0, 360) + '...',
            salary: item.salary || undefined,
            publishedAt: publishedDate.toISOString(),
            matchScore: score,
            matchReasons: reasons,
            synergyStack: synergy,
            urgent: isUrgent,
            instructions,
            safety,
            translation,
            atsAnalysis,
          });
        }
      }
    }
  } catch (err) {
    console.error('Error fetching from Remotive:', err);
  }

  // Apply shift detection & Strong Fit vs Stretch Opportunity tiering
  for (const j of jobs) {
    if (j.isNightShift === undefined) {
      const shift = detectShiftType(j.title, j.tags, j.description, j.location);
      j.isNightShift = shift.isNightShift;
      j.shiftType = shift.shiftType;
      j.shiftReason = shift.shiftReason;
    }
    if (j.matchScore >= 78) {
      j.opportunityTier = 'STRONG_FIT';
    } else {
      j.opportunityTier = 'STRETCH_OPPORTUNITY';
      const overlapText = j.synergyStack.length > 0 ? j.synergyStack.slice(0, 3).join(', ') : 'Full-Stack TypeScript & Python APIs';
      j.stretchBridgeNote = `Stretch Opportunity (${j.matchScore}% overlap via ${overlapText}): Lead with your shipped end-to-end production apps (Next.js App Router, FastAPI, Supabase/D1, Paystack webhooks) and rapid cross-stack execution velocity — teams rarely require 100% checkbox match.`;
    }
  }

  // Deduplicate & permanently exclude Do-Not-Contact employers (e.g. Osean Labs K.K.)
  const seen = new Set<string>();
  const uniqueJobs = jobs.filter((job) => {
    if (checkSuppression({ company: job.company, recipientEmail: job.instructions?.recipientEmail, jobUrl: job.applyUrl || job.url }).suppressed) {
      return false;
    }
    const key = `${job.title.toLowerCase().trim()}-${job.company.toLowerCase().trim()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  uniqueJobs.sort((a, b) => {
    if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
    return new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime();
  });

  const highMatchCount = uniqueJobs.filter((j) => j.matchScore >= 80).length;
  const urgentCount = uniqueJobs.filter((j) => j.urgent).length;
  const directEmailCount = uniqueJobs.filter((j) => j.instructions?.hasDirectEmail).length;
  const safeCount = uniqueJobs.filter((j) => j.safety?.riskLevel === 'VERIFIED_SAFE').length;
  const averageScore =
    uniqueJobs.length > 0
      ? Math.round(uniqueJobs.reduce((acc, j) => acc + j.matchScore, 0) / uniqueJobs.length)
      : 0;

  return {
    timestamp: now.toISOString(),
    totalScanned: uniqueJobs.length,
    matchedJobs: uniqueJobs,
    stats: {
      urgentCount,
      highMatchCount,
      averageScore,
      directEmailCount,
      safeCount,
      suspiciousFilteredCount: suspiciousCount,
    },
  };
}
