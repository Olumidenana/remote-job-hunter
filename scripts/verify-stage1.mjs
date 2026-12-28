import { createJiti } from 'jiti';
import assert from 'node:assert/strict';

const jiti = createJiti(import.meta.url, {
  alias: {
    '@/': new URL('../', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'),
  },
});

const { analyzeJobInstructions } = await jiti.import('../lib/instruction-reader.ts');
const { verifyRecipientEmail } = await jiti.import('../lib/email-verifier.ts');
const { CURATED_OUTREACH_TARGETS } = await jiti.import('../lib/outreach-engine.ts');
const { generateApplicationPackage } = await jiti.import('../lib/pitch-generator.ts');
const {
  canonicalizeJobUrl,
  isAlreadyApplied,
  normalizeCompany,
  recordApplicationAsync,
  getEngineLogs,
  appendEngineLog,
} = await jiti.import('../lib/tracker.ts');
const { checkSuppression } = await jiti.import('../lib/suppression-list.ts');
const { sendApplicationOnBehalf } = await jiti.import('../lib/outbound-mailer.ts');

console.log('--- Running Stage 1 Anti-Bounce & Zero-Duplicate Verification ---');

// 1. No fake placeholder outreach targets
assert.equal(CURATED_OUTREACH_TARGETS.length, 0, 'CURATED_OUTREACH_TARGETS must be empty (no fake domains)');
console.log('PASS [1/6]: Placeholder fake outreach domains removed.');

// 2. Web-form job must route to FORM_ONLY and NEVER guess jobs@company.com
const formJob = {
  id: 'test-form-job-1',
  title: 'Senior Full-Stack Engineer',
  company: 'Acme Corp Inc.',
  location: 'Worldwide',
  isWorldwide: true,
  url: 'https://boards.greenhouse.io/acmecorp/jobs/12345?utm_source=remoteok',
  applyUrl: 'https://boards.greenhouse.io/acmecorp/jobs/12345?utm_source=remoteok',
  source: 'RemoteOK',
  tags: ['typescript', 'nextjs'],
  description: 'Come work at stripe.com style infrastructure and build our product. Apply via our Greenhouse form.',
  publishedAt: new Date().toISOString(),
  matchScore: 90,
  matchReasons: ['Next.js'],
  synergyStack: ['Next.js', 'TypeScript'],
};
const formInst = analyzeJobInstructions(formJob);
assert.equal(formInst.applicationRoute, 'FORM_ONLY', 'Form-only job must not be marked DIRECT_EMAIL');
assert.equal(formInst.hasDirectEmail, false, 'hasDirectEmail must be false when no real email exists');
assert.equal(formInst.recipientEmail, undefined, 'recipientEmail must not be guessed (and "work at stripe.com" must NOT become work@stripe.com!)');

const formPkg = generateApplicationPackage(formJob);
assert.equal(formPkg.recipientEmail, '', 'pitch-generator must NEVER invent careers@company.com');
assert.equal(formPkg.mailtoUrl, '', 'mailtoUrl must be empty for FORM_ONLY jobs');
console.log('PASS [2/6]: Form-only jobs route to FORM_ONLY; zero guessed emails; "at" prose bug fixed.');

// 3. Explicit obfuscated email [at] / [dot] still works
const directInst = analyzeJobInstructions({
  title: 'Backend Engineer',
  company: 'Real Startup',
  description: 'Email us directly at founders [at] gmail [dot] com with your GitHub.',
  applyUrl: 'https://news.ycombinator.com/item?id=999',
  tags: ['python'],
});
assert.equal(directInst.applicationRoute, 'DIRECT_EMAIL');
assert.equal(directInst.hasDirectEmail, true);
assert.equal(directInst.recipientEmail, 'founders@gmail.com');
console.log('PASS [3/6]: Explicit bracketed [at]/[dot] recruiter emails still parse cleanly.');

// 4. Live DNS MX & Blocklist verification
const fakeOutreachCheck = await verifyRecipientEmail('engineering@fintech-settlements.com');
assert.equal(fakeOutreachCheck.valid, false, 'Fake placeholder domain must be blocked');

const noReplyCheck = await verifyRecipientEmail('noreply@gmail.com');
assert.equal(noReplyCheck.valid, false, 'noreply@ must be blocked');

const nonexistentDomainCheck = await verifyRecipientEmail('jobs@this-domain-definitely-does-not-exist-xyz12345.invalid');
assert.equal(nonexistentDomainCheck.valid, false, 'Nonexistent domain must fail DNS MX check');

const validDomainCheck = await verifyRecipientEmail('test@gmail.com');
assert.equal(validDomainCheck.valid, true, 'Real domain with MX records (gmail.com) must pass');
assert.ok(validDomainCheck.mxRecords.length > 0, 'MX records must be returned');
console.log(`PASS [4/6]: Live DNS MX gate verified (gmail.com MX: ${validDomainCheck.mxRecords[0]}).`);

// 5. Canonical URL + Dedup checks (SENT blocks duplicates; FAILED does not falsely lock out)
const urlA = canonicalizeJobUrl('https://boards.greenhouse.io/acme/jobs/123/?utm_source=remotive&ref=abc');
const urlB = canonicalizeJobUrl('https://boards.greenhouse.io/acme/jobs/123');
assert.equal(urlA, urlB, 'Canonical URL must strip utm/ref params and trailing slashes');

await recordApplicationAsync({
  id: 'verify-failed-1',
  type: 'JOB_APP',
  jobId: 'job-failed-test',
  company: 'Retryable Co',
  jobTitle: 'Engineer',
  recipientEmail: 'hiring@retryable.example',
  applyUrl: 'https://retryable.example/job/1',
  subject: 'Test',
  status: 'FAILED',
  sentAt: new Date().toISOString(),
  cvAttached: 'cv.pdf',
  complianceNotes: [],
  errorMessage: 'Simulated SMTP failure',
});
assert.equal(
  isAlreadyApplied('job-failed-test', 'Retryable Co', 'Engineer', 'hiring@retryable.example', 'https://retryable.example/job/1'),
  false,
  'FAILED record must NOT falsely block future valid retries'
);

await recordApplicationAsync({
  id: 'verify-sent-1',
  type: 'JOB_APP',
  jobId: 'job-sent-test',
  company: 'UniqueWorks AG',
  jobTitle: 'Backend Engineer',
  recipientEmail: 'jobs@uniqueworks.io',
  applyUrl: 'https://boards.greenhouse.io/uniqueworks/jobs/55?utm_source=hn',
  subject: 'Test',
  status: 'SENT',
  sentAt: new Date().toISOString(),
  cvAttached: 'cv.pdf',
  complianceNotes: [],
});
assert.equal(
  isAlreadyApplied('different-id', 'UniqueWorks Inc.', 'Staff Engineer', undefined, 'https://boards.greenhouse.io/uniqueworks/jobs/55'),
  true,
  'SENT record must block duplicates by canonical URL and normalized company name'
);
console.log('PASS [5/6]: Deduplication locks SENT/FORM_REMINDER across URL params & company suffixes, while logging FAILED transparently.');

// 6. Live Engine Activity Logs work
await appendEngineLog({
  level: 'INFO',
  category: 'MX_VERIFY',
  company: 'Stage1Check',
  message: 'Verification suite log check passed',
});
assert.ok(getEngineLogs().some((l) => l.company === 'Stage1Check'), 'Engine log must be readable in-site');
console.log('PASS [6/9]: Live Engine Activity Logs verified.');

// 7. Permanent Do-Not-Contact suppression blocks Osean Labs K.K. across all variations
assert.equal(normalizeCompany('Osean Labs K.K.'), normalizeCompany('Osean Labs'), 'K.K. suffix must normalize cleanly');
assert.equal(checkSuppression({ company: 'Osean Labs K.K' }).suppressed, true, 'Osean Labs K.K must be suppressed');
assert.equal(checkSuppression({ recipientEmail: 'hiring@oseanlabs.jp' }).suppressed, true, 'oseanlabs.jp must be suppressed');
assert.equal(checkSuppression({ jobUrl: 'https://oseanlabs.com/careers/1' }).suppressed, true, 'oseanlabs.com URL must be suppressed');

const oseanJob = {
  id: 'hn-osean-test',
  title: 'Full-Stack Engineer',
  company: 'Osean Labs K.K.',
  location: 'Remote',
  isWorldwide: true,
  url: 'https://oseanlabs.com/jobs/1',
  applyUrl: 'mailto:jobs@gmail.com',
  source: 'HackerNews',
  tags: ['typescript'],
  description: 'Email jobs@gmail.com',
  publishedAt: new Date().toISOString(),
  matchScore: 95,
  matchReasons: ['Match'],
  synergyStack: ['TypeScript'],
};
const oseanPkg = generateApplicationPackage(oseanJob);
const oseanDispatch = await sendApplicationOnBehalf(oseanJob, oseanPkg, 'jobs@gmail.com');
assert.equal(oseanDispatch.success, false, 'Osean Labs K.K. send MUST fail');
assert.equal(oseanDispatch.mode, 'SUPPRESSED', 'Osean Labs K.K. must be blocked with SUPPRESSED mode');
console.log('PASS [7/9]: Osean Labs K.K. permanently suppressed at mailer gate.');

// 8. FAIL-CLOSED ON VERCEL: When neither Supabase nor Gmail IMAP is verified, MUST refuse to send!
const prevVercel = process.env.VERCEL;
const prevSupaUrl = process.env.SUPABASE_URL;
const prevSupaKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const prevGmailPass = process.env.GMAIL_APP_PASSWORD;

process.env.VERCEL = '1';
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.GMAIL_APP_PASSWORD;

const vercelTestJob = {
  id: 'vercel-failclosed-test',
  title: 'Staff Engineer',
  company: 'BrandNewStartup',
  location: 'Remote',
  isWorldwide: true,
  url: 'https://news.ycombinator.com/item?id=777',
  applyUrl: 'mailto:someone@gmail.com',
  source: 'HackerNews',
  tags: ['typescript'],
  description: 'Email someone@gmail.com',
  publishedAt: new Date().toISOString(),
  matchScore: 90,
  matchReasons: ['Match'],
  synergyStack: ['TypeScript'],
};
const vercelTestPkg = generateApplicationPackage(vercelTestJob);
const vercelDispatch = await sendApplicationOnBehalf(vercelTestJob, vercelTestPkg, 'someone@gmail.com');
assert.equal(vercelDispatch.success, false, 'Vercel without persistent dedup MUST FAIL CLOSED');
assert.equal(
  vercelDispatch.deliveryMode,
  'BLOCKED_NO_PERSISTENT_DEDUP',
  'Must return BLOCKED_NO_PERSISTENT_DEDUP when neither Supabase nor Gmail IMAP is verified on Vercel'
);

// 9. Even if GMAIL_APP_PASSWORD is set to an invalid password, IMAP fails -> MUST STILL FAIL CLOSED!
process.env.GMAIL_APP_PASSWORD = 'invalid-app-password-for-test';
const imapFailDispatch = await sendApplicationOnBehalf(vercelTestJob, vercelTestPkg, 'someone@gmail.com');
assert.equal(imapFailDispatch.success, false, 'Broken Gmail IMAP without Supabase MUST FAIL CLOSED');
assert.equal(imapFailDispatch.deliveryMode, 'BLOCKED_NO_PERSISTENT_DEDUP', 'Failed IMAP must block sending, never fail open');

// Restore env
if (prevVercel === undefined) delete process.env.VERCEL; else process.env.VERCEL = prevVercel;
if (prevSupaUrl !== undefined) process.env.SUPABASE_URL = prevSupaUrl;
if (prevSupaKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevSupaKey;
if (prevGmailPass === undefined) delete process.env.GMAIL_APP_PASSWORD; else process.env.GMAIL_APP_PASSWORD = prevGmailPass;

console.log('PASS [8/9]: Vercel without persistent dedup FAILS CLOSED (zero ephemeral /tmp sends).');
console.log('PASS [9/9]: Failed Gmail IMAP verification FAILS CLOSED (never falls through to SMTP).');

console.log('\nALL 9 FAIL-CLOSED ANTI-SPAM & DEDUP CHECKS PASSED!');
