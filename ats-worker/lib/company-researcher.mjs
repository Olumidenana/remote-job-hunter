/**
 * Stage 3: Real Company Research Pipeline + Grounded Answer & Stretch-Bridge Synthesis.
 * Fetches the real company website before writing any pitch or tailoring a CV,
 * ensuring zero hallucinated claims and honest stretch-role positioning.
 */

function extractMeta(html, attrName, attrVal) {
  const regex = new RegExp(
    `<meta[^>]*${attrName}=["']${attrVal}["'][^>]*content=["']([^"']+)["']|<meta[^>]*content=["']([^"']+)["'][^>]*${attrName}=["']${attrVal}["']`,
    'i'
  );
  const m = html.match(regex);
  return (m?.[1] || m?.[2] || '').replace(/\s+/g, ' ').trim();
}

function extractTagText(html, tag) {
  const regex = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = html.match(regex);
  if (!m?.[1]) return '';
  return m[1]
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

const NON_COMPANY_HOSTS = new Set([
  'greenhouse.io',
  'lever.co',
  'ashbyhq.com',
  'workable.com',
  'workday.com',
  'myworkdayjobs.com',
  'linkedin.com',
  'twitter.com',
  'x.com',
  'github.com',
  'youtube.com',
  'youtu.be',
  'vimeo.com',
  'instagram.com',
  'facebook.com',
  'tiktok.com',
  'reddit.com',
  'medium.com',
  'glassdoor.com',
  'wikipedia.org',
  'google.com',
  'docs.google.com',
  'drive.google.com',
  'zoom.us',
  'calendly.com',
  'discord.gg',
  'discord.com',
  'slack.com',
  'notion.so',
  'w3.org',
  'gov.uk',
  'eeoc.gov',
]);

function isThirdPartyHost(host) {
  for (const blocked of NON_COMPANY_HOSTS) {
    if (host === blocked || host.endsWith(`.${blocked}`)) return true;
  }
  return false;
}

function inferCandidateDomains(job) {
  const domains = [];
  const slug = (job.boardSlug || job.company || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

  // Priority 1: Direct official domain from the company's ATS board slug (e.g. gitlab.com, supabase.com)
  if (slug && slug.length >= 2) {
    for (const tld of ['.com', '.io', '.dev', '.ai', '.co']) {
      const candidate = `${slug}${tld}`;
      if (!domains.includes(candidate)) domains.push(candidate);
    }
  }

  // Priority 2: Official URLs mentioned in the job description (excluding YouTube/social/ATS/gov links)
  const urlMatches = (job.description || '').match(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi) || [];
  for (const u of urlMatches) {
    try {
      const host = new URL(u).hostname.replace(/^www\./, '').toLowerCase();
      if (!isThirdPartyHost(host) && !domains.includes(host)) {
        domains.push(host);
      }
    } catch {
      // Ignore malformed URLs
    }
  }

  return domains.slice(0, 6);
}

/**
 * Fetches live company website metadata so pitches reference real company context.
 */
export async function researchCompany(job) {
  const candidateDomains = inferCandidateDomains(job);
  let websiteUrl = '';
  let siteTitle = '';
  let metaDescription = '';
  let heroHeadline = '';
  let fetched = false;

  for (const domain of candidateDomains) {
    const url = `https://${domain}`;
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; RemoteJobHunterResearch/3.0)',
          Accept: 'text/html',
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(5000),
      });

      if (res.ok) {
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (!ct.includes('text/html')) continue;
        const html = (await res.text()).slice(0, 60000);
        const title = extractTagText(html, 'title');
        const desc =
          extractMeta(html, 'name', 'description') ||
          extractMeta(html, 'property', 'og:description');
        const h1 = extractTagText(html, 'h1');

        if (title || desc || h1) {
          websiteUrl = res.url || url;
          siteTitle = title.slice(0, 120);
          metaDescription = desc.slice(0, 260);
          heroHeadline = h1.slice(0, 140);
          fetched = true;
          break;
        }
      }
    } catch {
      // Try next TLD
    }
  }

  const companySummary =
    metaDescription ||
    heroHeadline ||
    siteTitle ||
    `${job.company}'s engineering team building ${job.title}-focused systems`;

  return {
    company: job.company,
    websiteUrl,
    siteTitle,
    metaDescription,
    heroHeadline,
    fetched,
    summary: companySummary,
  };
}

/**
 * Ranks Olumide's verified projects from profile.json against a specific job description.
 */
export function rankVerifiedProjects(job, profile) {
  const text = `${job.title} ${job.description} ${(job.matchedSkills || []).join(' ')}`.toLowerCase();
  const scored = profile.verifiedProjects.map((proj) => {
    let score = 0;
    for (const t of proj.tech) {
      if (text.includes(t.toLowerCase())) score += 4;
    }
    for (const tag of proj.tags) {
      if (text.includes(tag.toLowerCase())) score += 2;
    }
    return { ...proj, relevanceScore: score };
  });

  scored.sort((a, b) => b.relevanceScore - a.relevanceScore);
  return scored;
}

/**
 * Generates a grounded, company-researched cover letter and standard ATS screening answers.
 * Optional Gemini enhancement if GEMINI_API_KEY is present; always falls back cleanly to
 * deterministic, non-hallucinated copy grounded in profile.json + live company research.
 */
export async function generateGroundedApplicationCopy(job, research, profile, lang = 'en') {
  const rankedProjects = rankVerifiedProjects(job, profile);
  const top1 = rankedProjects[0];
  const top2 = rankedProjects[1];
  const matchedList = (job.matchedSkills || []).slice(0, 5).join(', ') || 'TypeScript, Next.js, Python, and PostgreSQL';

  const stretchParagraph =
    job.tier === 'STRETCH_OPPORTUNITY' && job.stretchGaps?.length
      ? `\nI noticed this role also touches ${job.stretchGaps.join(', ')}. While my deepest production work is in ${matchedList}, I ramp quickly across adjacent ecosystems—shipping end-to-end systems independently from schema design and typed APIs to edge deployment and automated verification.\n`
      : '';

  const companyHook = research.fetched
    ? `I looked into ${job.company}${research.websiteUrl ? ` (${research.websiteUrl})` : ''} and what stood out is your focus on "${research.summary}".`
    : `Your ${job.title} opening at ${job.company} caught my attention because it sits directly at the intersection of practical product engineering and reliable backend execution.`;

  const baseCoverLetter =
    lang === 'de'
      ? `Sehr geehrtes Recruiting-Team bei ${job.company},

ich bewerbe mich auf die Position als ${job.title}. ${companyHook}

Als Full-Stack Software Engineer mit Schwerpunkt auf ${matchedList} liefere ich produktive Systeme von der Architektur bis zum Deployment. Zwei relevante, öffentlich überprüfbare Projekte aus meinem GitHub-Portfolio:
• ${top1.name} (${top1.repo}): ${top1.bullets[0]}
• ${top2.name} (${top2.repo}): ${top2.bullets[0]}
${stretchParagraph}
Ich arbeite aus der Zeitzone GMT+1 (WAT), komplett synchron mit Deutschland/MEZ, und bin ab sofort verfügbar.

Portfolio: ${profile.portfolioUrl}
GitHub: ${profile.githubUrl}
LinkedIn: ${profile.linkedinUrl}

Mit freundlichen Grüßen,
${profile.fullName}`
      : `Hi ${job.company} Hiring Team,

I'm applying for the ${job.title} role. ${companyHook}

I'm a Full-Stack Software Engineer working daily across ${matchedList}. Two verifiable production systems I've built that map directly to this role:
• ${top1.name} (${top1.repo}): ${top1.bullets[0]}
• ${top2.name} (${top2.repo}): ${top2.bullets[0]}
${stretchParagraph}
I operate remotely from GMT+1 (WAT), giving full-day overlap with European/UK teams and strong daily overlap with US Eastern hours, and I'm available to start immediately.

Portfolio: ${profile.portfolioUrl}
GitHub: ${profile.githubUrl}
LinkedIn: ${profile.linkedinUrl}

Best regards,
${profile.fullName}`;

  const whyCompanyAnswer = research.fetched
    ? `I'm drawn to ${job.company}'s work on "${research.summary}" and the chance to contribute across ${matchedList} with fast, end-to-end production ownership.`
    : `I'm excited about ${job.company}'s ${job.title} role because it aligns directly with my shipped TypeScript/Next.js, Python/FastAPI, and database backend experience.`;

  // Optional Gemini API refinement (strictly grounded in profile + research)
  const geminiKey = process.env.GEMINI_API_KEY;
  if (geminiKey) {
    try {
      const prompt = `Write a concise, human, non-generic 160-word cover letter in language "${lang}" for ${profile.fullName} applying to "${job.title}" at "${job.company}".
Company research (real fetched website): ${research.summary} (${research.websiteUrl || 'N/A'})
Job excerpt: ${job.description.slice(0, 900)}
STRICT FACTUAL RULES: ONLY cite skills and projects listed below. Never invent Rust, C FFI, Prisma, or unlisted metrics.
Candidate verified projects:
1. ${top1.name}: ${top1.bullets[0]}
2. ${top2.name}: ${top2.bullets[0]}
Overlapping skills: ${matchedList}
${job.tier === 'STRETCH_OPPORTUNITY' ? `This is a Stretch role (gaps: ${(job.stretchGaps || []).join(', ')}). Confidently emphasize rapid cross-stack execution without lying.` : ''}
Return ONLY the plain-text cover letter.`;

      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.4, maxOutputTokens: 350 },
          }),
          signal: AbortSignal.timeout(9000),
        }
      );
      if (res.ok) {
        const data = await res.json();
        const aiText = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (aiText && aiText.length > 120) {
          return {
            coverLetter: aiText,
            whyCompanyAnswer,
            topProjects: rankedProjects.slice(0, 4),
            generatedBy: 'GEMINI_GROUNDED',
          };
        }
      }
    } catch {
      // Fall back cleanly to deterministic copy
    }
  }

  return {
    coverLetter: baseCoverLetter,
    whyCompanyAnswer,
    topProjects: rankedProjects.slice(0, 4),
    generatedBy: 'DETERMINISTIC_GROUNDED',
  };
}
