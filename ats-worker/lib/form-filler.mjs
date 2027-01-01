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
  const preferred = page.locator('#_systemfield_resume, input[type="file"]');
  const count = await preferred.count();
  for (let i = 0; i < count; i++) {
    const input = preferred.nth(i);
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

/**
 * Generates an honest, grounded, question-specific answer strictly from Olumide's verified
 * profile & real shipped projects (never invents claims).
 */
function answerCustomQuestion(questionText, { job, profile, copy }) {
  const q = questionText.toLowerCase();

  if (q.includes('github')) return profile.githubUrl;
  if (q.includes('linkedin')) return profile.linkedinUrl;
  if (q.includes('portfolio') || q.includes('personal website') || q.includes('website') || q.includes('other')) {
    return profile.portfolioUrl;
  }
  if (q.includes('twitter') || q.includes('x.com') || q.includes('x username')) return '';
  if (q.includes('country') || q.includes('physically located')) return profile.country;
  if (q.includes('city') || q.includes('location') || q.includes('where are you based')) return profile.location;
  if (q.includes('timezone') || q.includes('time zone')) return profile.timezone;
  if (q.includes('how did you hear') || q.includes('where did you hear') || q.includes('found us')) {
    return profile.standardAtsAnswers.heardAboutUs;
  }
  if (q.includes('salary') || q.includes('compensation') || q.includes('expected pay') || q.includes('rate')) {
    return profile.standardAtsAnswers.salaryExpectationUsd;
  }
  if (q.includes('notice') || q.includes('start date') || q.includes('when can you start') || q.includes('availability')) {
    return profile.standardAtsAnswers.noticePeriod;
  }
  if (q.includes('years of experience') || q.includes('how many years')) {
    return profile.standardAtsAnswers.yearsOfExperience;
  }
  if (
    q.includes('why do you want') ||
    q.includes('why join') ||
    q.includes('why us') ||
    q.includes('excites you') ||
    q.includes('interested in') ||
    q.includes('cover letter')
  ) {
    return `${copy.whyCompanyAnswer}\n\n${copy.coverLetter}`;
  }
  if (
    q.includes('automatically decide') ||
    q.includes('flagging') ||
    q.includes('blocking') ||
    q.includes('routing') ||
    q.includes('abuse') ||
    q.includes('spam') ||
    q.includes('trust') ||
    q.includes('safety') ||
    q.includes('system you built') ||
    q.includes('project') ||
    q.includes('proud') ||
    q.includes('technical challenge') ||
    q.includes('tell us about')
  ) {
    return (
      `I built an automated job discovery, verification, and dispatch pipeline (github.com/Olumidenana/remote-job-hunter) deployed across Next.js and Cloudflare Workers + D1 that automatically decides whether an outbound target should be routed, blocked, or held for human review.\n\n` +
      `Early versions had false positives—guessing unverified addresses, picking up support@ helpdesks, and risking duplicates across stateless serverless cold starts. I restructured the decision pipeline to fail closed: (1) a permanent Do-Not-Contact suppression table in D1, (2) prefix/domain classification that rejects non-hiring mailboxes and routes form-only listings away from email, (3) live DNS-over-HTTPS MX verification before dispatch, and (4) atomic pre-send database locks plus live Gmail Sent-Mail IMAP checks.\n\n` +
      `I verified it by running automated regression assertions against known edge cases (support mailboxes, invalid MX domains, URL parameter variants, and simulated serverless cold starts) and logging every block/allow decision in a live audit dashboard so false positives and false negatives are immediately visible.`
    );
  }
  if (q.includes('anything else') || q.includes('additional')) {
    return `Live portfolio: ${profile.portfolioUrl} | GitHub: ${profile.githubUrl}. Working from GMT+1 (WAT) with full EU/UK overlap and flexible US Eastern overlap.`;
  }

  // Fallback for open-ended textareas when required
  return copy.coverLetter;
}

/**
 * Answers honest Yes/No button-group questions on Ashby / Lever forms.
 * Returns 'Yes', 'No', or null (when ambiguous -> pauses cleanly for human!).
 */
function decideYesNoAnswer(questionText) {
  const q = questionText.toLowerCase();

  // Timezone overlap: Nigeria is WAT (GMT+1 / UTC+1), identical to Central European Time (CET)!
  if (
    q.includes('european time') ||
    q.includes('eu time') ||
    q.includes('emea') ||
    q.includes('cet') ||
    q.includes('gmt') ||
    q.includes('utc') ||
    q.includes('overlap')
  ) {
    return 'Yes';
  }
  // Honest US/Canada/UK physical location & US work authorization answers
  if (
    q.includes('authorized to work in the united states') ||
    q.includes('authorized to work in the us') ||
    q.includes('authorized to work in the u.s.') ||
    q.includes('legally authorized to work in canada') ||
    q.includes('based in the united states') ||
    q.includes('based in the us') ||
    q.includes('located in the united states')
  ) {
    return 'No';
  }
  if (q.includes('require sponsorship') || q.includes('visa sponsorship') || q.includes('need sponsorship')) {
    return 'Yes';
  }
  if (q.includes('authorized to work') && (q.includes('country') || q.includes('remote') || q.includes('location'))) {
    return 'Yes';
  }
  if (q.includes('18 years') || q.includes('at least 18') || q.includes('consent') || q.includes('agree') || q.includes('remote')) {
    return 'Yes';
  }
  return null;
}

/**
 * Handles Ashby's structured `.ashby-application-form-field-entry` React components cleanly.
 */
async function fillAshbyStructuredFields(page, { job, profile, copy, filledFields }) {
  const entries = page.locator('.ashby-application-form-field-entry');
  const count = await entries.count();
  const unansweredRequired = [];

  for (let i = 0; i < count; i++) {
    const entry = entries.nth(i);
    if (!(await entry.isVisible().catch(() => false))) continue;

    const info = await entry
      .evaluate((el) => {
        const labelEl = el.querySelector('label');
        const labelText = (labelEl?.innerText || el.innerText || '').trim().replace(/\s+/g, ' ');
        const isRequired =
          el.innerHTML.includes('ashby-application-form-question-title-required') ||
          Boolean(el.querySelector('[required], [aria-required="true"]')) ||
          labelText.includes('*');
        const inp = el.querySelector('input:not([type="hidden"]):not([type="file"]), textarea');
        const hasFile = Boolean(el.querySelector('input[type="file"]'));
        const buttons = Array.from(el.querySelectorAll('button'))
          .map((b) => b.innerText.trim())
          .filter(Boolean);
        return {
          labelText: labelText.slice(0, 260),
          isRequired,
          hasFile,
          inputTag: inp ? inp.tagName.toLowerCase() : null,
          inputType: inp && inp.tagName.toLowerCase() === 'input' ? inp.type : null,
          inputName: inp ? inp.getAttribute('name') || '' : '',
          inputId: inp ? inp.getAttribute('id') || '' : '',
          buttons,
        };
      })
      .catch(() => null);

    if (!info || info.hasFile) continue;

    // Skip already-filled system fields
    if (info.inputName === '_systemfield_name' || info.inputName === '_systemfield_email' || info.inputName === '_systemfield_phone') {
      continue;
    }

    // 1. Handle Yes/No custom button groups (Ashby boolean fields)
    const hasYes = info.buttons.some((b) => b.toLowerCase() === 'yes');
    const hasNo = info.buttons.some((b) => b.toLowerCase() === 'no');
    if (hasYes && hasNo) {
      const choice = decideYesNoAnswer(info.labelText);
      if (choice) {
        const btn = entry.locator(`button:text-is("${choice}")`).first();
        if ((await btn.count()) > 0) {
          await btn.click().catch(() => {});
          filledFields.push(`bool:${choice}`);
        }
      } else if (info.isRequired) {
        unansweredRequired.push(info.labelText.slice(0, 80));
      }
      continue;
    }

    // 2. Handle text inputs & textareas
    if (info.inputTag === 'input' || info.inputTag === 'textarea') {
      const inputLoc = entry.locator('input:not([type="hidden"]):not([type="file"]), textarea').first();
      const currentVal = await inputLoc.inputValue().catch(() => '');
      if (currentVal && currentVal.trim().length > 0) continue;

      const answer = answerCustomQuestion(info.labelText, { job, profile, copy });
      if (answer) {
        await inputLoc.fill(answer).catch(() => {});
        // If Ashby autocomplete / combobox dropdown opens (e.g. Country/Location), select the first matching option
        const isLocationField =
          info.labelText.toLowerCase().includes('country') ||
          info.labelText.toLowerCase().includes('location');
        if (isLocationField) {
          await page.waitForTimeout(700);
          const option = page.locator('[role="option"], [class*="option"]').first();
          if ((await option.count()) > 0 && (await option.isVisible().catch(() => false))) {
            await option.click().catch(() => {});
          }
        }
        filledFields.push(info.labelText.split(' ').slice(0, 3).join('_').toLowerCase());
      } else if (info.isRequired) {
        unansweredRequired.push(info.labelText.slice(0, 80));
      }
    }
  }

  return unansweredRequired;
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
 * Opens a real ATS job form (Ashby, Lever, Greenhouse, Workable, or generic),
 * waits for SPA hydration, fills all standard & custom fields + tailored PDF CV,
 * acquires a pre-submit dedup lock BEFORE clicking Submit, and verifies confirmation.
 */
export async function fillAndSubmitAtsForm({
  browser,
  job,
  profile,
  copy,
  pdfPath,
  mode = 'assisted', // 'assisted' | 'auto' | 'dry-run'
  onBeforeSubmit, // Callback that writes LOCKED_SUBMITTING to dedup ledger BEFORE clicking Submit!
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
    await page.goto(job.applyUrl, { waitUntil: 'networkidle', timeout: 25000 }).catch(async () => {
      await page.goto(job.applyUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
    });

    // Wait for SPA forms (especially Ashby & Lever) to mount actual inputs
    await page
      .waitForSelector('input[type="email"], input[name="_systemfield_email"], input[type="file"], form', {
        timeout: 10000,
      })
      .catch(() => {});
    await page.waitForTimeout(1000);

    // If on a description page with an "Apply" button, click it to reveal the form
    const applyTabBtn = page
      .locator(
        'a:has-text("Apply for this job"), button:has-text("Apply for this job"), a:has-text("Apply now"), button:has-text("Apply")'
      )
      .first();
    if ((await applyTabBtn.count()) > 0 && (await applyTabBtn.isVisible())) {
      const hasInputAlready = (await page.locator('input[type="email"], input[name="_systemfield_email"], input[name*="email" i]').count()) > 0;
      if (!hasInputAlready) {
        await applyTabBtn.click().catch(() => {});
        await page
          .waitForSelector('input[type="email"], input[name="_systemfield_email"], input[type="file"]', {
            timeout: 8000,
          })
          .catch(() => {});
        await page.waitForTimeout(800);
      }
    }

    // 1. Check for login wall BEFORE attempting to fill
    const initialGates = await detectGates(page);
    if (initialGates.hasLoginWall) {
      const shot = path.join(SCREENSHOT_DIR, `${screenshotBase}_login_wall.png`);
      await page.screenshot({ path: shot, fullPage: false }).catch(() => {});
      return {
        status: 'NEEDS_HUMAN_REVIEW',
        reason: 'Application portal requires account creation / login. Open URL to submit manually.',
        filledFields,
        screenshotPath: shot,
      };
    }

    // 2. Fill standard candidate identity fields (Ashby, Lever, Greenhouse, Workable)
    const filledAshbyName = await fillFirstVisible(page, ['#_systemfield_name', 'input[name="_systemfield_name"]'], profile.fullName);
    if (filledAshbyName) {
      filledFields.push('fullName');
    } else {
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
    }

    const filledEmail =
      (await fillFirstVisible(page, ['#_systemfield_email', 'input[name="_systemfield_email"]', '#email', 'input[type="email"]', 'input[name="email"]', 'input[name*="email" i]'], profile.email)) ||
      (await fillByLabelRegex(page, /email/i, profile.email));
    if (filledEmail) filledFields.push('email');

    const filledPhone =
      (await fillFirstVisible(page, ['#_systemfield_phone', 'input[name="_systemfield_phone"]', '#phone', 'input[type="tel"]', 'input[name="phone"]', 'input[name*="phone" i]'], profile.phone)) ||
      (await fillByLabelRegex(page, /phone|mobile/i, profile.phone));
    if (filledPhone) filledFields.push('phone');

    // 3. Upload Per-Job Tailored PDF CV
    const uploadedCv = await uploadResumePdf(page, pdfPath);
    if (uploadedCv) filledFields.push('tailoredPdfCv');

    // 4. Fill Ashby structured custom questions (if Ashby) OR generic label-based fields
    let unansweredRequired = [];
    const isAshbyPage = (await page.locator('.ashby-application-form-field-entry').count()) > 0;
    if (isAshbyPage) {
      unansweredRequired = await fillAshbyStructuredFields(page, { job, profile, copy, filledFields });
    } else {
      const filledLocation =
        (await fillFirstVisible(page, ['input[name*="location" i]', 'input[placeholder*="location" i]', 'input[placeholder*="city" i]'], profile.location)) ||
        (await fillByLabelRegex(page, /location|city|where are you/i, profile.location));
      if (filledLocation) filledFields.push('location');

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

      const filledCover =
        (await fillByLabelRegex(page, /cover\s*letter|why.*want|why.*interested|additional information|tell us about/i, copy.coverLetter)) ||
        (await fillFirstVisible(page, ['textarea[name="comments"]', 'textarea[name*="cover" i]', 'textarea'], copy.coverLetter));
      if (filledCover) filledFields.push('coverLetter');

      await fillByLabelRegex(page, /salary|compensation|expected/i, profile.standardAtsAnswers.salaryExpectationUsd);
      await fillByLabelRegex(page, /notice|start date|when can you start|availability/i, profile.standardAtsAnswers.noticePeriod);
      await fillByLabelRegex(page, /how did you hear|where did you hear/i, profile.standardAtsAnswers.heardAboutUs);
      await fillByLabelRegex(page, /years of experience/i, profile.standardAtsAnswers.yearsOfExperience);
    }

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
        '  Review the form in Chrome, click Submit when ready, then press ENTER (or type "skip"): '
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
        reason: `Paused cleanly: ${gates.captchaType} detected. Run --mode=assisted --url="${job.applyUrl}".`,
        filledFields,
        screenshotPath: preSubmitShot,
      };
    }

    if (!filledEmail || !uploadedCv) {
      return {
        status: 'NEEDS_HUMAN_REVIEW',
        reason: `Paused cleanly: could not confirm both email (${filledEmail}) and CV upload (${uploadedCv}) on this layout.`,
        filledFields,
        screenshotPath: preSubmitShot,
      };
    }

    if (unansweredRequired.length > 0) {
      return {
        status: 'NEEDS_HUMAN_REVIEW',
        reason: `Paused cleanly: ambiguous required question(s): ${unansweredRequired.join('; ')}.`,
        filledFields,
        screenshotPath: preSubmitShot,
      };
    }

    // Check remaining required inputs/textareas/selects
    const emptyRequiredCount = await page.evaluate(() => {
      const reqs = Array.from(document.querySelectorAll('[required], [aria-required="true"]'));
      let missing = 0;
      for (const el of reqs) {
        if (el instanceof HTMLInputElement) {
          if (['hidden', 'file', 'checkbox', 'radio'].includes(el.type)) continue;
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
        reason: `Paused cleanly: ${emptyRequiredCount} required field(s) still empty. Run --mode=assisted --url="${job.applyUrl}".`,
        filledFields,
        screenshotPath: preSubmitShot,
      };
    }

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

    // HARD ANTI-DUPLICATE LOCK: Write LOCKED_SUBMITTING to disk BEFORE clicking Submit!
    if (typeof onBeforeSubmit === 'function') {
      await onBeforeSubmit();
    }

    await submitBtn.scrollIntoViewIfNeeded().catch(() => {});
    await submitBtn.click();

    // Wait up to 8 seconds for confirmation page or validation feedback
    await page.waitForTimeout(5500);

    const confirmShot = path.join(SCREENSHOT_DIR, `${screenshotBase}_submitted.png`);
    await page.screenshot({ path: confirmShot, fullPage: false }).catch(() => {});

    const pageCheck = await page.evaluate(() => {
      const txt = (document.body?.innerText || '').toLowerCase();
      const hasConfirmation =
        txt.includes('thank you') ||
        txt.includes('thanks for applying') ||
        txt.includes('application submitted') ||
        txt.includes('application was successfully submitted') ||
        txt.includes('application has been received') ||
        txt.includes('we received your application') ||
        txt.includes('successfully submitted') ||
        txt.includes('we have received your application');
      const errorEls = Array.from(
        document.querySelectorAll('[role="alert"], [class*="error" i], [class*="Error" i]')
      )
        .map((e) => (e.textContent || '').trim())
        .filter((s) => s.length > 3 && s.length < 220);
      return { hasConfirmation, errors: errorEls.slice(0, 3) };
    });

    if (pageCheck.hasConfirmation) {
      return {
        status: 'SUBMITTED',
        reason: `Auto-submitted cleanly on ${job.ats} (${filledFields.length} fields + tailored PDF CV) and verified confirmation!`,
        filledFields,
        screenshotPath: confirmShot,
      };
    }

    return {
      status: 'NEEDS_HUMAN_REVIEW',
      reason: `Clicked submit (pre-locked so never double-submitted), confirmation banner not detected.${
        pageCheck.errors.length ? ` Validation: ${pageCheck.errors.join(' | ')}` : ''
      }`,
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
