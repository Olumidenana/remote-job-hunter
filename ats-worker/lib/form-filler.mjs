import fs from 'fs';
import path from 'path';
import readline from 'readline';

const SCREENSHOT_DIR = path.join(process.cwd(), 'ats-worker', 'output', 'screenshots');

function slugify(str = '') {
  return String(str)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40);
}

/**
 * Strictly detects CAPTCHAs, anti-bot challenges, or login walls.
 * Policy: NEVER bypass or solve CAPTCHAs — pause cleanly for human completion!
 */
async function detectGates(page) {
  return await page.evaluate(() => {
    const bodyText = (document.body?.innerText || '').toLowerCase();
    const hasRecaptcha = Boolean(
      document.querySelector('iframe[src*="recaptcha"], .g-recaptcha, [data-sitekey]')
    );
    const hasHcaptcha = Boolean(document.querySelector('iframe[src*="hcaptcha"], .h-captcha'));
    const hasTurnstile = Boolean(
      document.querySelector('iframe[src*="challenges.cloudflare.com"], .cf-turnstile')
    );
    const hasHumanCheckText =
      bodyText.includes('verify you are human') ||
      bodyText.includes('i am not a robot') ||
      bodyText.includes('complete the captcha');
    const hasLoginWall =
      Boolean(document.querySelector('input[type="password"]')) &&
      (bodyText.includes('sign in') || bodyText.includes('create account') || bodyText.includes('log in'));

    return {
      hasCaptcha: hasRecaptcha || hasHcaptcha || hasTurnstile || hasHumanCheckText,
      captchaType: hasTurnstile
        ? 'Cloudflare Turnstile'
        : hasHcaptcha
        ? 'hCaptcha'
        : hasRecaptcha
        ? 'reCAPTCHA'
        : hasHumanCheckText
        ? 'Anti-bot verification'
        : null,
      hasLoginWall,
    };
  });
}

async function fillFirstVisible(page, selectors, value) {
  if (!value) return false;
  for (const sel of selectors) {
    try {
      const loc = page.locator(sel).first();
      if ((await loc.count()) > 0 && (await loc.isVisible())) {
        const current = await loc.inputValue().catch(() => '');
        if (!current) {
          await loc.fill(String(value));
        }
        return true;
      }
    } catch {
      // Try next selector
    }
  }
  return false;
}

async function fillByLabelRegex(page, regex, value) {
  if (!value) return false;
  try {
    const loc = page.getByLabel(regex).first();
    if ((await loc.count()) > 0 && (await loc.isVisible())) {
      const tag = await loc.evaluate((el) => el.tagName.toLowerCase());
      if (tag === 'input' || tag === 'textarea') {
        const current = await loc.inputValue().catch(() => '');
        if (!current) {
          await loc.fill(String(value));
        }
        return true;
      }
    }
  } catch {
    // Ignore label lookup miss
  }
  return false;
}

async function uploadResumePdf(page, pdfPath) {
  if (!pdfPath || !fs.existsSync(pdfPath)) return false;
  const fileInputs = page.locator('input[type="file"]');
  const count = await fileInputs.count();
  for (let i = 0; i < count; i++) {
    const input = fileInputs.nth(i);
    const meta = await input
      .evaluate((el) => `${el.id} ${el.name} ${el.getAttribute('aria-label') || ''} ${el.accept || ''}`.toLowerCase())
      .catch(() => '');
    if (!meta.includes('cover')) {
      try {
        await input.setInputFiles(pdfPath);
        return true;
      } catch {
        // Try next file input
      }
    }
  }
  return false;
}

function askTerminal(promptText) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(promptText, (ans) => {
      rl.close();
      resolve(ans.trim().toLowerCase());
    });
  });
}

/**
 * Opens a real ATS job form (Greenhouse, Lever, Ashby, Workable, or generic),
 * fills all standard candidate fields + tailored PDF CV + company-researched answers,
 * and either submits cleanly (headless auto mode when NO CAPTCHA/login exists)
 * or hands off cleanly to human review.
 */
export async function fillAndSubmitAtsForm({
  browser,
  job,
  profile,
  copy,
  pdfPath,
  mode = 'assisted', // 'assisted' | 'auto' | 'dry-run'
}) {
  if (!fs.existsSync(SCREENSHOT_DIR)) {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  }

  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  const page = await context.newPage();

  const screenshotBase = `${slugify(job.company)}_${slugify(job.title)}_${Date.now()}`;
  const filledFields = [];

  try {
    await page.goto(job.applyUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
    await page.waitForTimeout(1800);

    // If on a Greenhouse / Ashby / Lever description page with an "Apply" button, click it to reveal the form
    const applyTabBtn = page
      .locator(
        'a:has-text("Apply for this job"), button:has-text("Apply for this job"), a:has-text("Apply now"), button:has-text("Apply")'
      )
      .first();
    if ((await applyTabBtn.count()) > 0 && (await applyTabBtn.isVisible())) {
      const hasInputAlready = (await page.locator('input[type="email"], input[name*="email" i]').count()) > 0;
      if (!hasInputAlready) {
        await applyTabBtn.click().catch(() => {});
        await page.waitForTimeout(1500);
      }
    }

    // 1. Check for login wall BEFORE attempting to fill
    const initialGates = await detectGates(page);
    if (initialGates.hasLoginWall) {
      const shot = path.join(SCREENSHOT_DIR, `${screenshotBase}_login_wall.png`);
      await page.screenshot({ path: shot, fullPage: false }).catch(() => {});
      return {
        status: 'NEEDS_HUMAN_REVIEW',
        reason: 'Application portal requires account creation / login (e.g. Workday). Open URL to submit manually.',
        filledFields,
        screenshotPath: shot,
      };
    }

    // 2. Fill standard candidate identity fields (supports Greenhouse, Lever, Ashby, Workable & generic forms)
    const filledFirst =
      (await fillFirstVisible(page, ['#first_name', 'input[name="first_name"]', 'input[name*="first" i]'], profile.firstName)) ||
      (await fillByLabelRegex(page, /first\s*name/i, profile.firstName));
    if (filledFirst) filledFields.push('firstName');

    const filledLast =
      (await fillFirstVisible(page, ['#last_name', 'input[name="last_name"]', 'input[name*="last" i]'], profile.lastName)) ||
      (await fillByLabelRegex(page, /last\s*name/i, profile.lastName));
    if (filledLast) filledFields.push('lastName');

    if (!filledFirst && !filledLast) {
      const filledFull =
        (await fillFirstVisible(page, ['input[name="name"]', 'input[name*="full_name" i]', 'input[placeholder*="full name" i]'], profile.fullName)) ||
        (await fillByLabelRegex(page, /full\s*name|^name$/i, profile.fullName));
      if (filledFull) filledFields.push('fullName');
    }

    const filledEmail =
      (await fillFirstVisible(page, ['#email', 'input[type="email"]', 'input[name="email"]', 'input[name*="email" i]'], profile.email)) ||
      (await fillByLabelRegex(page, /email/i, profile.email));
    if (filledEmail) filledFields.push('email');

    const filledPhone =
      (await fillFirstVisible(page, ['#phone', 'input[type="tel"]', 'input[name="phone"]', 'input[name*="phone" i]'], profile.phone)) ||
      (await fillByLabelRegex(page, /phone|mobile/i, profile.phone));
    if (filledPhone) filledFields.push('phone');

    const filledLocation =
      (await fillFirstVisible(page, ['input[name*="location" i]', 'input[placeholder*="location" i]', 'input[placeholder*="city" i]'], profile.location)) ||
      (await fillByLabelRegex(page, /location|city|where are you/i, profile.location));
    if (filledLocation) filledFields.push('location');

    // 3. Links (LinkedIn, GitHub, Portfolio)
    const filledLinkedin =
      (await fillFirstVisible(page, ['input[name*="linkedin" i]', 'input[placeholder*="linkedin" i]'], profile.linkedinUrl)) ||
      (await fillByLabelRegex(page, /linkedin/i, profile.linkedinUrl));
    if (filledLinkedin) filledFields.push('linkedin');

    const filledGithub =
      (await fillFirstVisible(page, ['input[name*="github" i]', 'input[placeholder*="github" i]'], profile.githubUrl)) ||
      (await fillByLabelRegex(page, /github/i, profile.githubUrl));
    if (filledGithub) filledFields.push('github');

    const filledPortfolio =
      (await fillFirstVisible(page, ['input[name*="portfolio" i]', 'input[name*="website" i]', 'input[name*="urls[Other]" i]'], profile.portfolioUrl)) ||
      (await fillByLabelRegex(page, /portfolio|website|personal site/i, profile.portfolioUrl));
    if (filledPortfolio) filledFields.push('portfolio');

    // 4. Upload Per-Job Tailored PDF CV
    const uploadedCv = await uploadResumePdf(page, pdfPath);
    if (uploadedCv) filledFields.push('tailoredPdfCv');

    // 5. Fill Cover Letter / "Why this company?" / Additional Info textareas
    const filledCover =
      (await fillByLabelRegex(page, /cover\s*letter|why.*want|why.*interested|additional information|tell us about/i, copy.coverLetter)) ||
      (await fillFirstVisible(page, ['textarea[name="comments"]', 'textarea[name*="cover" i]', 'textarea'], copy.coverLetter));
    if (filledCover) filledFields.push('coverLetter');

    // 6. Standard screening text inputs (notice period, salary, heard about)
    await fillByLabelRegex(page, /salary|compensation|expected/i, profile.standardAtsAnswers.salaryExpectationUsd);
    await fillByLabelRegex(page, /notice|start date|when can you start|availability/i, profile.standardAtsAnswers.noticePeriod);
    await fillByLabelRegex(page, /how did you hear|where did you hear/i, profile.standardAtsAnswers.heardAboutUs);
    await fillByLabelRegex(page, /years of experience/i, profile.standardAtsAnswers.yearsOfExperience);

    // Re-check for CAPTCHA after interacting with the form
    const gates = await detectGates(page);
    const preSubmitShot = path.join(SCREENSHOT_DIR, `${screenshotBase}_filled.png`);
    await page.screenshot({ path: preSubmitShot, fullPage: false }).catch(() => {});

    if (mode === 'dry-run') {
      return {
        status: 'DRY_RUN_READY',
        reason: `Dry run complete. Filled ${filledFields.length} field(s): ${filledFields.join(', ')}${gates.hasCaptcha ? ` (CAPTCHA present: ${gates.captchaType})` : ''}.`,
        filledFields,
        screenshotPath: preSubmitShot,
      };
    }

    if (mode === 'assisted') {
      console.log(`\n[ASSISTED REVIEW] Browser is open for ${job.company} — ${job.title}`);
      console.log(`  Filled fields: ${filledFields.join(', ') || 'none'}`);
      if (gates.hasCaptcha) {
        console.log(`  ⚠️  ${gates.captchaType} detected — please complete it directly in the browser window.`);
      }
      const answer = await askTerminal(
        '  Review the form in Chrome, click Submit when ready, then press ENTER (or type "skip" to mark skipped): '
      );
      const afterShot = path.join(SCREENSHOT_DIR, `${screenshotBase}_assisted_done.png`);
      await page.screenshot({ path: afterShot, fullPage: false }).catch(() => {});
      if (answer === 'skip') {
        return {
          status: 'NEEDS_HUMAN_REVIEW',
          reason: 'Skipped during assisted review.',
          filledFields,
          screenshotPath: afterShot,
        };
      }
      return {
        status: 'SUBMITTED',
        reason: `Submitted via assisted human review (${filledFields.length} fields auto-filled + tailored PDF CV).`,
        filledFields,
        screenshotPath: afterShot,
      };
    }

    // AUTO MODE (strict compliance: NEVER attempt to bypass CAPTCHA!)
    if (gates.hasCaptcha) {
      return {
        status: 'NEEDS_HUMAN_REVIEW',
        reason: `Paused cleanly: ${gates.captchaType} detected. Form fields & tailored PDF are ready — run --mode=assisted --url="${job.applyUrl}" or open URL directly.`,
        filledFields,
        screenshotPath: preSubmitShot,
      };
    }

    if (!filledEmail || !uploadedCv) {
      return {
        status: 'NEEDS_HUMAN_REVIEW',
        reason: `Paused cleanly: could not confirm both email (${filledEmail}) and CV upload (${uploadedCv}) on this custom layout.`,
        filledFields,
        screenshotPath: preSubmitShot,
      };
    }

    // Check if any required inputs/selects are still empty before clicking Submit
    const emptyRequiredCount = await page.evaluate(() => {
      const reqs = Array.from(document.querySelectorAll('[required], [aria-required="true"]'));
      let missing = 0;
      for (const el of reqs) {
        if (el instanceof HTMLInputElement) {
          if (el.type === 'hidden' || el.type === 'file') continue;
          if (el.type === 'checkbox' || el.type === 'radio') continue;
          if (!el.value.trim()) missing++;
        } else if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
          if (!el.value.trim()) missing++;
        }
      }
      return missing;
    });

    if (emptyRequiredCount > 0) {
      return {
        status: 'NEEDS_HUMAN_REVIEW',
        reason: `Paused cleanly: ${emptyRequiredCount} custom required field(s) need human input. Run --mode=assisted --url="${job.applyUrl}".`,
        filledFields,
        screenshotPath: preSubmitShot,
      };
    }

    // Click Submit on clean, CAPTCHA-free ATS form
    const submitBtn = page
      .locator(
        'button[type="submit"], input[type="submit"], button:has-text("Submit application"), button:has-text("Submit Application")'
      )
      .first();

    if ((await submitBtn.count()) === 0) {
      return {
        status: 'NEEDS_HUMAN_REVIEW',
        reason: 'Could not locate Submit button cleanly.',
        filledFields,
        screenshotPath: preSubmitShot,
      };
    }

    await submitBtn.click();
    await page.waitForTimeout(3500);

    const confirmShot = path.join(SCREENSHOT_DIR, `${screenshotBase}_submitted.png`);
    await page.screenshot({ path: confirmShot, fullPage: false }).catch(() => {});

    const confirmationText = await page.evaluate(() => (document.body?.innerText || '').toLowerCase());
    const confirmed =
      confirmationText.includes('thank you') ||
      confirmationText.includes('application submitted') ||
      confirmationText.includes('application has been received') ||
      confirmationText.includes('we received your application') ||
      confirmationText.includes('successfully submitted');

    if (confirmed) {
      return {
        status: 'SUBMITTED',
        reason: `Auto-submitted cleanly on ${job.ats} and verified confirmation page.`,
        filledFields,
        screenshotPath: confirmShot,
      };
    }

    return {
      status: 'NEEDS_HUMAN_REVIEW',
      reason: 'Clicked submit, but confirmation banner was not detected (custom validation or CAPTCHA may have appeared). Check screenshot.',
      filledFields,
      screenshotPath: confirmShot,
    };
  } catch (err) {
    return {
      status: 'FAILED',
      reason: err instanceof Error ? err.message : String(err),
      filledFields,
    };
  } finally {
    await context.close();
  }
}
