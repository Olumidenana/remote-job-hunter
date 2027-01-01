import { isSuppressedCompany, normalizeCompany } from './dedup-store.mjs';

/**
 * Curated high-velocity remote-friendly tech companies using public Greenhouse / Lever / Ashby APIs.
 * Users can also pass custom slugs via ATS_GREENHOUSE_SLUGS / ATS_LEVER_SLUGS / ATS_ASHBY_SLUGS env vars
 * or target any single URL with `--url=https://...`.
 */
const DEFAULT_GREENHOUSE_BOARDS = [
  'gitlab',
  'vercel',
  'supabase',
  'cloudflare',
  'stripe',
  'figma',
  'datadog',
  'twilio',
  'airbnb',
  'coinbase',
  'airtable',
  'webflow',
  'retool',
  'mixpanel',
  'remotecom',
  'deel',
  'posthog',
  'automattic',
  'zapier',
  'calendly',
];

const DEFAULT_LEVER_BOARDS = [
  'netlify',
  'plaid',
  'palantir',
  'spotify',
  'ro',
  'wealthsimple',
  'mistral',
];

const DEFAULT_ASHBY_BOARDS = [
  'resend',
  'linear',
  'inngest',
  'cal',
  'dub',
  'neon',
  'liveblocks',
  'trigger',
  'modal',
  'turso',
  'fly',
  'raycast',
  'railway',
  'render',
  'mintlify',
  'knock',
  'infisical',
  'upstash',
  'tinybird',
  'convex',
  'e2b',
  'browserbase',
  'firecrawl',
  'langfuse',
  'posthog',
  'replit',
  'clerk',
];

const ENGINEERING_TITLE_REGEX =
  /\b(software|full[\s-]?stack|frontend|front[\s-]?end|backend|back[\s-]?end|web|typescript|javascript|react|next\.?js|node\.?js|python|fastapi|api|platform|product engineer|systems|cloud|devops|ai engineer|automation|developer|founding engineer)\b/i;

const EXCLUDE_TITLE_REGEX =
  /\b(intern|internship|director|vp\b|vice president|chief|recruiter|account executive|sales|marketing|customer support|legal|counsel|payroll|accounting|hr\b|people ops|designer|graphic|video editor|nurse|clinical|warehouse|driver)\b/i;

const RESTRICTED_GEO_REGEX =
  /\b(us only|usa only|united states only|u\.s\. only|must reside in the us|must be located in the united states|canada only|uk only|germany only|onsite only|in-office only|hybrid -|hybrid \()\b/i;

const REMOTE_SIGNAL_REGEX = /\b(remote|worldwide|anywhere|distributed|emea|global|async)\b/i;

function stripHtml(raw = '') {
  return String(raw)
    .replace(/<[^>]*>?/gm, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectAtsPlatform(url = '') {
  const u = String(url).toLowerCase();
  if (u.includes('greenhouse.io')) return 'GREENHOUSE';
  if (u.includes('lever.co')) return 'LEVER';
  if (u.includes('ashbyhq.com')) return 'ASHBY';
  if (u.includes('workable.com')) return 'WORKABLE';
  if (u.includes('myworkdayjobs.com') || u.includes('workday.com')) return 'WORKDAY';
  return 'GENERIC';
}

/**
 * Scores job fit honestly against Olumide's verified 5 stacks,
 * returning BOTH Strong Fit (78%+) and Stretch Opportunities (55–77%).
 */
export function scoreJobAgainstProfile(title, description, location = '') {
  const text = `${title} ${description}`.toLowerCase();
  let score = 45;
  const matchedSkills = [];
  const stretchGaps = [];

  const coreSkills = [
    { key: 'typescript', label: 'TypeScript', pts: 14 },
    { key: 'next.js', label: 'Next.js', pts: 14 },
    { key: 'nextjs', label: 'Next.js', pts: 14 },
    { key: 'react', label: 'React', pts: 12 },
    { key: 'node.js', label: 'Node.js', pts: 12 },
    { key: 'nodejs', label: 'Node.js', pts: 12 },
    { key: 'python', label: 'Python', pts: 13 },
    { key: 'fastapi', label: 'FastAPI', pts: 14 },
    { key: 'postgres', label: 'PostgreSQL', pts: 9 },
    { key: 'supabase', label: 'Supabase', pts: 10 },
    { key: 'cloudflare', label: 'Cloudflare Workers', pts: 12 },
    { key: 'tailwind', label: 'Tailwind CSS', pts: 6 },
    { key: 'express', label: 'Express', pts: 9 },
    { key: 'javascript', label: 'JavaScript', pts: 8 },
    { key: 'full-stack', label: 'Full-Stack', pts: 8 },
    { key: 'full stack', label: 'Full-Stack', pts: 8 },
    { key: 'rest api', label: 'REST APIs', pts: 6 },
    { key: 'webhook', label: 'Webhooks', pts: 7 },
    { key: 'ai', label: 'AI Integrations', pts: 6 },
    { key: 'playwright', label: 'Playwright', pts: 8 },
  ];

  const stretchSignals = [
    { key: 'golang', label: 'Go' },
    { key: 'rust', label: 'Rust' },
    { key: 'kubernetes', label: 'Kubernetes' },
    { key: 'terraform', label: 'Terraform' },
    { key: 'graphql', label: 'GraphQL' },
    { key: 'kafka', label: 'Kafka' },
    { key: 'ruby on rails', label: 'Ruby on Rails' },
    { key: 'django', label: 'Django' },
    { key: 'aws', label: 'AWS' },
  ];

  for (const s of coreSkills) {
    if (text.includes(s.key)) {
      score += s.pts;
      if (!matchedSkills.includes(s.label)) matchedSkills.push(s.label);
    }
  }

  for (const g of stretchSignals) {
    if (text.includes(g.key) && !stretchGaps.includes(g.label)) {
      stretchGaps.push(g.label);
    }
  }

  if (REMOTE_SIGNAL_REGEX.test(`${location} ${title}`)) {
    score += 4;
  }

  score = Math.min(Math.max(score, 40), 96);
  const tier = score >= 78 ? 'STRONG_FIT' : score >= 55 ? 'STRETCH_OPPORTUNITY' : 'LOW_FIT';

  return {
    score,
    tier,
    matchedSkills,
    stretchGaps: stretchGaps.slice(0, 4),
  };
}

function isRemoteEligible(title, location, description) {
  const loc = String(location || '').toLowerCase();
  const combined = `${title} ${loc} ${description.slice(0, 500)}`.toLowerCase();
  if (RESTRICTED_GEO_REGEX.test(loc)) return false;
  if (loc && !REMOTE_SIGNAL_REGEX.test(loc) && !REMOTE_SIGNAL_REGEX.test(title)) {
    // Allow if description clearly states remote/worldwide/EMEA
    return /\b(remote|worldwide|emea|distributed|work from anywhere)\b/i.test(combined);
  }
  return true;
}

async function fetchGreenhouseBoard(slug) {
  const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'RemoteJobHunter-ATS-Crawler/3.0' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data?.jobs) ? data.jobs : [];
    const out = [];

    for (const item of list) {
      const title = item.title || '';
      if (!ENGINEERING_TITLE_REGEX.test(title) || EXCLUDE_TITLE_REGEX.test(title)) continue;
      const location = item.location?.name || '';
      const desc = stripHtml(item.content || '');
      if (!isRemoteEligible(title, location, desc)) continue;

      const company = slug.charAt(0).toUpperCase() + slug.slice(1);
      const applyUrl = item.absolute_url || `https://boards.greenhouse.io/${slug}/jobs/${item.id}`;
      if (isSuppressedCompany(company, applyUrl).suppressed) continue;

      const scored = scoreJobAgainstProfile(title, desc, location);
      if (scored.tier === 'LOW_FIT') continue;

      out.push({
        id: `gh-${slug}-${item.id}`,
        ats: 'GREENHOUSE',
        boardSlug: slug,
        company,
        title,
        location: location || 'Remote',
        applyUrl,
        url: applyUrl,
        description: desc,
        matchScore: scored.score,
        tier: scored.tier,
        matchedSkills: scored.matchedSkills,
        stretchGaps: scored.stretchGaps,
        publishedAt: item.updated_at || new Date().toISOString(),
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchLeverBoard(slug) {
  const url = `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'RemoteJobHunter-ATS-Crawler/3.0' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const list = await res.json();
    if (!Array.isArray(list)) return [];
    const out = [];

    for (const item of list) {
      const title = item.text || '';
      if (!ENGINEERING_TITLE_REGEX.test(title) || EXCLUDE_TITLE_REGEX.test(title)) continue;
      const location = item.categories?.location || item.workplaceType || '';
      const desc = stripHtml(
        `${item.descriptionPlain || item.description || ''} ${(item.lists || [])
          .map((l) => `${l.text}: ${l.content}`)
          .join(' ')}`
      );
      if (!isRemoteEligible(title, location, desc)) continue;

      const company = slug.charAt(0).toUpperCase() + slug.slice(1);
      const applyUrl = item.applyUrl || item.hostedUrl || '';
      if (!applyUrl || isSuppressedCompany(company, applyUrl).suppressed) continue;

      const scored = scoreJobAgainstProfile(title, desc, location);
      if (scored.tier === 'LOW_FIT') continue;

      out.push({
        id: `lever-${slug}-${item.id}`,
        ats: 'LEVER',
        boardSlug: slug,
        company,
        title,
        location: location || 'Remote',
        applyUrl,
        url: item.hostedUrl || applyUrl,
        description: desc,
        matchScore: scored.score,
        tier: scored.tier,
        matchedSkills: scored.matchedSkills,
        stretchGaps: scored.stretchGaps,
        publishedAt: item.createdAt ? new Date(item.createdAt).toISOString() : new Date().toISOString(),
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchAshbyBoard(slug) {
  const url = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'RemoteJobHunter-ATS-Crawler/3.0' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data?.jobs) ? data.jobs : [];
    const out = [];

    for (const item of list) {
      const title = item.title || '';
      if (!ENGINEERING_TITLE_REGEX.test(title) || EXCLUDE_TITLE_REGEX.test(title)) continue;
      const location = item.location || (item.isRemote ? 'Remote' : '');
      const desc = stripHtml(item.descriptionPlain || item.descriptionHtml || '');
      if (!item.isRemote && !isRemoteEligible(title, location, desc)) continue;

      const company = slug.charAt(0).toUpperCase() + slug.slice(1);
      const applyUrl = item.applyUrl || item.jobUrl || '';
      if (!applyUrl || isSuppressedCompany(company, applyUrl).suppressed) continue;

      const scored = scoreJobAgainstProfile(title, desc, location);
      if (scored.tier === 'LOW_FIT') continue;

      out.push({
        id: `ashby-${slug}-${item.id}`,
        ats: 'ASHBY',
        boardSlug: slug,
        company,
        title,
        location: location || 'Remote',
        applyUrl,
        url: item.jobUrl || applyUrl,
        description: desc,
        matchScore: scored.score,
        tier: scored.tier,
        matchedSkills: scored.matchedSkills,
        stretchGaps: scored.stretchGaps,
        publishedAt: item.publishedAt || new Date().toISOString(),
      });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Crawls live Greenhouse, Lever, and Ashby boards in parallel and returns deduplicated
 * Strong Fit + Stretch Opportunity ATS jobs with real form URLs.
 */
export async function crawlLiveAtsJobs({ includeStretch = true, maxPerCompany = 1 } = {}) {
  const ghSlugs = (process.env.ATS_GREENHOUSE_SLUGS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const leverSlugs = (process.env.ATS_LEVER_SLUGS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const ashbySlugs = (process.env.ATS_ASHBY_SLUGS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const boards = [
    ...(ghSlugs.length ? ghSlugs : DEFAULT_GREENHOUSE_BOARDS).map((s) => () => fetchGreenhouseBoard(s)),
    ...(leverSlugs.length ? leverSlugs : DEFAULT_LEVER_BOARDS).map((s) => () => fetchLeverBoard(s)),
    ...(ashbySlugs.length ? ashbySlugs : DEFAULT_ASHBY_BOARDS).map((s) => () => fetchAshbyBoard(s)),
  ];

  // Fetch in clean batches of 8 so we don't overwhelm network sockets
  const all = [];
  for (let i = 0; i < boards.length; i += 8) {
    const batch = boards.slice(i, i + 8).map((fn) => fn());
    const settled = await Promise.all(batch);
    for (const list of settled) all.push(...list);
  }

  const filtered = all.filter((j) => (includeStretch ? true : j.tier === 'STRONG_FIT'));

  // Sort: in auto mode prioritize CAPTCHA-free ATS platforms (ASHBY, LEVER) ahead of reCAPTCHA-heavy Greenhouse, then by score
  const atsPriority = { ASHBY: 2, LEVER: 1, GREENHOUSE: 0 };
  filtered.sort((a, b) => {
    const pDiff = (atsPriority[b.ats] || 0) - (atsPriority[a.ats] || 0);
    if (pDiff !== 0) return pDiff;
    return b.matchScore - a.matchScore;
  });

  const companyCounts = new Map();
  const diverse = [];
  for (const job of filtered) {
    const cNorm = normalizeCompany(job.company);
    const count = companyCounts.get(cNorm) || 0;
    if (count >= maxPerCompany) continue;
    companyCounts.set(cNorm, count + 1);
    diverse.push(job);
  }

  return diverse;
}
