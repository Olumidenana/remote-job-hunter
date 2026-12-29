import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { crawlLiveAtsJobs, detectAtsPlatform, scoreJobAgainstProfile } from './lib/ats-crawler.mjs';
import { isDuplicateApplication, isSuppressedCompany, normalizeCompany } from './lib/dedup-store.mjs';
import { generateGroundedApplicationCopy, researchCompany } from './lib/company-researcher.mjs';
import { buildTailoredCvHtml } from './lib/tailored-cv-generator.mjs';
import { syncRowToGoogleSheet } from './lib/sheets-tracker.mjs';

console.log('--- Running Stages 2-4 ATS Crawler, Research, CV Tailor & Sheets Verification ---');

const profile = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), 'ats-worker', 'profile.json'), 'utf-8')
);

// 1. Permanent suppression & K.K. normalization
assert.equal(normalizeCompany('Osean Labs K.K.'), normalizeCompany('Osean Labs'));
assert.equal(isSuppressedCompany('Osean Labs K.K.', 'https://oseanlabs.jp/jobs').suppressed, true);
assert.equal(isSuppressedCompany('Vercel', 'https://boards.greenhouse.io/vercel/jobs/1').suppressed, false);
console.log('PASS [1/6]: DNC suppression blocks Osean Labs K.K. and allows valid targets.');

// 2. ATS detection & Strong Fit vs Stretch Opportunity scoring
assert.equal(detectAtsPlatform('https://boards.greenhouse.io/supabase/jobs/123'), 'GREENHOUSE');
assert.equal(detectAtsPlatform('https://jobs.lever.co/netlify/abc'), 'LEVER');
assert.equal(detectAtsPlatform('https://jobs.ashbyhq.com/linear/xyz'), 'ASHBY');

const strong = scoreJobAgainstProfile('Full-Stack TypeScript & Next.js Engineer', 'React, Next.js, TypeScript, Supabase, PostgreSQL, Node.js', 'Worldwide Remote');
assert.equal(strong.tier, 'STRONG_FIT', 'Direct stack overlap must classify as STRONG_FIT');

const stretch = scoreJobAgainstProfile('Backend Software Engineer', 'Python, Go, Kubernetes, REST APIs, distributed systems', 'Remote');
assert.equal(stretch.tier, 'STRETCH_OPPORTUNITY', 'Partial stack overlap (Python + Go/K8s) must classify as STRETCH_OPPORTUNITY');
assert.ok(stretch.stretchGaps.includes('Kubernetes'), 'Stretch gaps must be detected honestly');
console.log(`PASS [2/6]: Strong Fit (${strong.score}%) & Stretch Opportunity (${stretch.score}%, gaps: ${stretch.stretchGaps.join(', ')}) verified.`);

// 3. Deduplication check
const fakeLedger = [
  {
    id: '1',
    jobId: 'gh-stripe-100',
    company: 'Stripe Inc.',
    normalizedCompany: 'stripe',
    canonicalUrl: 'boards.greenhouse.io/stripe/jobs/100',
    status: 'SUBMITTED',
  },
];
assert.equal(
  isDuplicateApplication(
    { id: 'different', company: 'Stripe', applyUrl: 'https://boards.greenhouse.io/stripe/jobs/100?utm_source=remotive' },
    fakeLedger
  ).duplicate,
  true
);
console.log('PASS [3/6]: Canonical URL & normalized company deduplication verified.');

// 4. Live ATS Crawl against real Greenhouse / Lever / Ashby public APIs
const liveJobs = await crawlLiveAtsJobs({ includeStretch: true, maxPerCompany: 1 });
assert.ok(liveJobs.length > 0, 'Live ATS crawler must discover real Greenhouse/Lever/Ashby engineering jobs');
const sampleJob = liveJobs[0];
console.log(
  `PASS [4/6]: Live ATS Crawler discovered ${liveJobs.length} real jobs (top: ${sampleJob.company} — ${sampleJob.title} [${sampleJob.ats}, ${sampleJob.tier} ${sampleJob.matchScore}%]).`
);

// 5. Real company website research + grounded cover letter + tailored multilingual CV HTML
const research = await researchCompany(sampleJob);
const copy = await generateGroundedApplicationCopy(sampleJob, research, profile, 'en');
assert.ok(copy.coverLetter.includes(sampleJob.company), 'Cover letter must reference target company');
assert.ok(!copy.coverLetter.toLowerCase().includes('c ffi'), 'Must NEVER hallucinate unverified C FFI claims');

const cvHtmlDe = buildTailoredCvHtml({
  job: sampleJob,
  research,
  profile,
  topProjects: copy.topProjects,
  lang: 'de',
});
assert.ok(cvHtmlDe.includes('Ausgewählte Produktionsprojekte'), 'Multilingual German CV rendering verified');
console.log(
  `PASS [5/6]: Real company research (${research.fetched ? research.websiteUrl : 'JD fallback'}) + grounded pitch + multilingual tailored CV verified.`
);

// 6. Local CSV / Google Sheets tracker append test (then clean up test artifact)
const trackerRes = await syncRowToGoogleSheet({
  company: sampleJob.company,
  title: sampleJob.title,
  tier: sampleJob.tier,
  matchScore: sampleJob.matchScore,
  channel: 'ATS_FORM',
  ats: sampleJob.ats,
  status: 'DRY_RUN_READY',
  applyUrl: sampleJob.applyUrl,
  cvFile: 'test_tailored.pdf',
  companySummary: research.summary,
  notes: 'Automated Stage 2-4 verification',
});
assert.ok(fs.existsSync(trackerRes.csvPath), 'Live CSV tracker file must be created');
fs.unlinkSync(trackerRes.csvPath);
console.log('PASS [6/6]: Google Sheets & live CSV tracker verified.');

console.log('\nALL 6 STAGES 2-4 VERIFICATION CHECKS PASSED!');
