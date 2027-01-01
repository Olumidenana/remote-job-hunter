#!/usr/bin/env node
/**
 * Remote Job Hunter — Restructured Playwright ATS Crawler, Researcher, CV Tailor & Form-Filler Worker
 *
 * Usage:
 *   node ats-worker/run.mjs --mode=dry-run --limit=5       (crawl + research + generate tailored CVs + test form fill without submitting)
 *   node ats-worker/run.mjs --mode=assisted --limit=5      (visible Chrome: fills fields + uploads tailored PDF CV, pauses for your 1-click submit/CAPTCHA)
 *   node ats-worker/run.mjs --mode=auto --limit=5          (headless: auto-submits clean non-CAPTCHA ATS forms, pauses/flags CAPTCHA or login walls)
 *   node ats-worker/run.mjs --mode=assisted --url="https://boards.greenhouse.io/..."
 *   node ats-worker/run.mjs --mode=dry-run --lang=de --limit=3
 */

import fs from 'fs';
import path from 'path';
import { crawlLiveAtsJobs, detectAtsPlatform, scoreJobAgainstProfile } from './lib/ats-crawler.mjs';
import {
  isDuplicateApplication,
  isSuppressedCompany,
  loadLedger,
  recordLedgerEntry,
} from './lib/dedup-store.mjs';
import { generateGroundedApplicationCopy, researchCompany } from './lib/company-researcher.mjs';
import { generateTailoredPdfCv } from './lib/tailored-cv-generator.mjs';
import { fillAndSubmitAtsForm } from './lib/form-filler.mjs';
import { syncRowToGoogleSheet } from './lib/sheets-tracker.mjs';

function loadDotEnv() {
  for (const fname of ['.env.local', '.env']) {
    const p = path.join(process.cwd(), fname);
    if (!fs.existsSync(p)) continue;
    const lines = fs.readFileSync(p, 'utf-8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
      const idx = trimmed.indexOf('=');
      const k = trimmed.slice(0, idx).trim();
      const v = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      if (k && !process.env[k]) process.env[k] = v;
    }
  }
}

function parseArgs(argv) {
  const args = {
    mode: 'dry-run',
    limit: 5,
    lang: 'en',
    includeStretch: true,
    url: '',
    company: '',
    title: '',
  };
  for (const a of argv.slice(2)) {
    if (a.startsWith('--mode=')) args.mode = a.slice(7).toLowerCase();
    else if (a.startsWith('--limit=')) args.limit = Math.max(1, parseInt(a.slice(8), 10) || 5);
    else if (a.startsWith('--lang=')) args.lang = a.slice(7).toLowerCase();
    else if (a === '--no-stretch') args.includeStretch = false;
    else if (a.startsWith('--url=')) args.url = a.slice(6).trim();
    else if (a.startsWith('--company=')) args.company = a.slice(10).trim();
    else if (a.startsWith('--title=')) args.title = a.slice(8).trim();
  }
  return args;
}

async function launchPlaywrightBrowser(headless) {
  try {
    const pw = await import('playwright');
    return await pw.chromium.launch({ headless });
  } catch (err) {
    console.warn(
      `\n[PLAYWRIGHT NOTICE] Playwright Chromium is not installed yet (${err.message}).\n` +
        `Run once to enable real browser form-filling & PDF printing:\n` +
        `  npm install -D playwright && npx playwright install chromium\n`
    );
    return null;
  }
}

async function main() {
  loadDotEnv();
  const args = parseArgs(process.argv);
  const profilePath = path.join(process.cwd(), 'ats-worker', 'profile.json');
  const profile = JSON.parse(fs.readFileSync(profilePath, 'utf-8'));

  console.log(`\n=============================================================`);
  console.log(`  Remote Job Hunter — ATS Form-Filler & Tailoring Worker`);
  console.log(`  Mode: ${args.mode.toUpperCase()} | Limit: ${args.limit} | Lang: ${args.lang} | Stretch: ${args.includeStretch}`);
  console.log(`=============================================================\n`);

  let candidates = [];

  if (args.url) {
    const ats = detectAtsPlatform(args.url);
    const company = args.company || new URL(args.url).hostname.replace(/^www\./, '').split('.')[0];
    const title = args.title || 'Full-Stack Software Engineer';
    const scored = scoreJobAgainstProfile(title, '', 'Remote');
    candidates = [
      {
        id: `direct-${Date.now()}`,
        ats,
        boardSlug: company.toLowerCase(),
        company,
        title,
        location: 'Remote',
        applyUrl: args.url,
        url: args.url,
        description: '',
        matchScore: Math.max(scored.score, 75),
        tier: scored.tier === 'LOW_FIT' ? 'STRETCH_OPPORTUNITY' : scored.tier,
        matchedSkills: scored.matchedSkills,
        stretchGaps: scored.stretchGaps,
      },
    ];
  } else {
    console.log('[1/4] Crawling live Greenhouse, Lever & Ashby remote engineering boards...');
    candidates = await crawlLiveAtsJobs({ includeStretch: args.includeStretch, maxPerCompany: 1 });
    console.log(
      `      Discovered ${candidates.length} eligible ATS job(s) (${
        candidates.filter((c) => c.tier === 'STRONG_FIT').length
      } Strong Fit, ${candidates.filter((c) => c.tier === 'STRETCH_OPPORTUNITY').length} Stretch Opportunities).`
    );
  }

  const ledger = loadLedger();
  const queue = [];

  for (const job of candidates) {
    const sup = isSuppressedCompany(job.company, job.applyUrl);
    if (sup.suppressed) {
      console.log(`  [DNC BLOCKED] ${job.company}: ${sup.reason}`);
      continue;
    }
    const dup = isDuplicateApplication(job, ledger);
    if (dup.duplicate) {
      console.log(`  [DEDUP SKIP]  ${job.company} (${job.title}): ${dup.reason}`);
      continue;
    }
    queue.push(job);
    if (queue.length >= args.limit) break;
  }

  if (queue.length === 0) {
    console.log('\nNo new unapplied ATS jobs in queue. Zero duplicates sent.');
    return;
  }

  const headless = args.mode !== 'assisted';
  const browser = await launchPlaywrightBrowser(headless);

  const summary = { submitted: 0, humanReview: 0, dryRun: 0, failed: 0 };

  try {
    for (let i = 0; i < queue.length; i++) {
      const job = queue[i];
      console.log(`\n-------------------------------------------------------------`);
      console.log(`[${i + 1}/${queue.length}] ${job.company} — ${job.title}`);
      console.log(`    Tier: ${job.tier} (${job.matchScore}%) | ATS: ${job.ats} | URL: ${job.applyUrl}`);

      // Stage 3A: Research real company website
      console.log(`  [2/4] Researching ${job.company} website...`);
      const research = await researchCompany(job);
      console.log(
        `        ${research.fetched ? `Verified (${research.websiteUrl}): ${research.summary.slice(0, 110)}` : 'Using JD context (homepage unreachable)'}`
      );

      // Stage 3B: Generate grounded cover letter + per-job tailored PDF CV
      const copy = await generateGroundedApplicationCopy(job, research, profile, args.lang);
      const cvResult = await generateTailoredPdfCv({
        browser,
        job,
        research,
        profile,
        topProjects: copy.topProjects,
        lang: args.lang,
      });
      console.log(
        `  [3/4] Tailored CV ready (${cvResult.tailored ? 'Custom PDF' : 'HTML + Static PDF'}): ${path.basename(cvResult.pdfPath)}`
      );

      // Stage 2: Fill (and optionally submit) the real ATS form via Playwright
      const entryId = `ats-${Date.now()}-${i}`;
      let formRes;
      if (browser) {
        console.log(`  [4/4] Opening ${job.ats} form in Playwright (${args.mode})...`);
        formRes = await fillAndSubmitAtsForm({
          browser,
          job,
          profile,
          copy,
          pdfPath: cvResult.pdfPath,
          mode: args.mode,
          onBeforeSubmit: async () => {
            if (args.mode !== 'dry-run') {
              recordLedgerEntry({
                id: entryId,
                jobId: job.id,
                company: job.company,
                title: job.title,
                tier: job.tier,
                matchScore: job.matchScore,
                ats: job.ats,
                applyUrl: job.applyUrl,
                status: 'LOCKED_SUBMITTING',
                cvFile: cvResult.pdfPath,
                reason: 'Pre-submit anti-duplicate lock acquired before clicking Submit',
              });
            }
          },
        });
      } else {
        formRes = {
          status: 'NEEDS_HUMAN_REVIEW',
          reason: 'Playwright Chromium not installed yet — tailored CV & cover letter saved locally.',
          filledFields: [],
        };
      }

      console.log(`        Result: [${formRes.status}] ${formRes.reason}`);

      if (formRes.status === 'SUBMITTED') summary.submitted++;
      else if (formRes.status === 'DRY_RUN_READY') summary.dryRun++;
      else if (formRes.status === 'NEEDS_HUMAN_REVIEW') summary.humanReview++;
      else summary.failed++;

      // Record final result in dedup ledger (preserve LOCKED_SUBMITTING if Submit was already clicked so we NEVER double-submit!)
      if (args.mode !== 'dry-run') {
        const existingLocked = loadLedger().find((e) => e.id === entryId && e.status === 'LOCKED_SUBMITTING');
        const finalStatus =
          formRes.status === 'SUBMITTED'
            ? 'SUBMITTED'
            : existingLocked
            ? 'LOCKED_SUBMITTING'
            : formRes.status;
        recordLedgerEntry({
          id: entryId,
          jobId: job.id,
          company: job.company,
          title: job.title,
          tier: job.tier,
          matchScore: job.matchScore,
          ats: job.ats,
          applyUrl: job.applyUrl,
          status: finalStatus,
          cvFile: cvResult.pdfPath,
          screenshotPath: formRes.screenshotPath,
          reason: formRes.reason,
        });
      }

      // Stage 4: Sync to Google Sheets + local CSV tracker
      const sheetRes = await syncRowToGoogleSheet({
        company: job.company,
        title: job.title,
        tier: job.tier,
        matchScore: job.matchScore,
        channel: 'ATS_FORM',
        ats: job.ats,
        status: formRes.status,
        applyUrl: job.applyUrl,
        cvFile: cvResult.pdfPath,
        companySummary: research.summary,
        notes: formRes.reason,
      });
      console.log(`        Tracker: ${sheetRes.synced ? `Synced to Google Sheets (${sheetRes.method})` : `Logged to CSV (${path.basename(sheetRes.csvPath)})`}`);
    }
  } finally {
    if (browser) await browser.close();
  }

  console.log(`\n=============================================================`);
  console.log(
    `  DONE — Submitted: ${summary.submitted} | Human Review: ${summary.humanReview} | Dry-Run: ${summary.dryRun} | Failed: ${summary.failed}`
  );
  console.log(`  Spreadsheet CSV: ats-worker/output/applications-tracker.csv`);
  console.log(`=============================================================\n`);
}

main().catch((err) => {
  console.error('[ATS WORKER FATAL]:', err);
  process.exit(1);
});
