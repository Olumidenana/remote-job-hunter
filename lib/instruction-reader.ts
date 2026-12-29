import { InstructionAnalysis, RemoteJob } from '@/types/job';
import { DEFAULT_CANDIDATE } from './profile';
import { isNonHiringLocalPart } from './email-verifier';

// Email regex pattern
const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

// Ignored domain emails or prefixes that are never real recruiter hiring inboxes
const IGNORED_EMAILS = [
  'support@arbeitnow.com',
  'contact@arbeitnow.com',
  'support@jobicy.com',
  'hello@remotive.com',
  'contact@remoteok.com',
  'support@remoteok.io',
  'example@domain.com',
  'test@example.com',
  'noreply@',
  'no-reply@',
  'donotreply@',
  'privacy@',
  'terms@',
  'press@',
  'media@',
  'legal@',
  'w3.org',
];

export function analyzeJobInstructions(job: Pick<RemoteJob, 'title' | 'company' | 'description' | 'applyUrl' | 'tags'>): InstructionAnalysis {
  // ONLY de-obfuscate explicit bracketed/parenthesized obfuscation (e.g. "alex [at] startup [dot] io").
  // Never replace plain English words " at " or " dot ", which turns prose like "work at stripe.com" into bogus emails.
  const deobfuscated = job.description
    .replace(/\s*(?:\[at\]|\(at\)|\{at\})\s*/gi, '@')
    .replace(/\s*(?:\[dot\]|\(dot\)|\{dot\})\s*/gi, '.');

  const text = `${job.title}\n${job.description}\n${deobfuscated}\n${job.applyUrl}`;
  const detectedInstructions: string[] = [];
  const secretCodeWords: string[] = [];
  const requiredAnswers: { question: string; answer: string }[] = [];

  // 1. Extract ONLY explicit, real recruiter email addresses — NEVER guess jobs@company.com
  let recipientEmail: string | undefined = undefined;
  let emailSource: InstructionAnalysis['emailSource'] = 'FORM_ONLY';

  // Priority A: Explicit mailto: link in applyUrl
  if (job.applyUrl && job.applyUrl.toLowerCase().startsWith('mailto:')) {
    const mailtoAddr = job.applyUrl.replace(/^mailto:/i, '').split('?')[0].trim().toLowerCase();
    const localPart = mailtoAddr.split('@')[0] || '';
    const isIgnored = IGNORED_EMAILS.some(ign => mailtoAddr.includes(ign)) || isNonHiringLocalPart(localPart);
    if (mailtoAddr && EMAIL_REGEX.test(mailtoAddr) && !isIgnored) {
      recipientEmail = mailtoAddr;
      emailSource = 'MAILTO_LINK';
      detectedInstructions.push(`Verified mailto: application link detected: ${recipientEmail}`);
    } else if (mailtoAddr && isNonHiringLocalPart(localPart)) {
      detectedInstructions.push(`Ignored non-hiring / support mailbox (${mailtoAddr}) — routed to Form Reminder.`);
    }
    EMAIL_REGEX.lastIndex = 0;
  }

  // Priority B: Explicit email address written in the job listing body
  if (!recipientEmail) {
    const matches = text.match(EMAIL_REGEX) || [];
    for (const m of matches) {
      const cleanEmail = m.toLowerCase().trim();
      const localPart = cleanEmail.split('@')[0] || '';
      const isIgnored = IGNORED_EMAILS.some(ign => cleanEmail.includes(ign)) || isNonHiringLocalPart(localPart);
      if (isNonHiringLocalPart(localPart)) {
        detectedInstructions.push(`Ignored non-hiring / support mailbox (${cleanEmail}).`);
        continue;
      }
      if (!isIgnored && cleanEmail.includes('.') && !cleanEmail.endsWith('.')) {
        recipientEmail = cleanEmail;
        emailSource = 'EXPLICIT_BODY';
        detectedInstructions.push(`Explicit hiring email found in listing: ${recipientEmail}`);
        break;
      }
    }
  }

  // If no explicit email exists, route to FORM_ONLY instead of guessing a fake address
  const applicationRoute: InstructionAnalysis['applicationRoute'] = recipientEmail ? 'DIRECT_EMAIL' : 'FORM_ONLY';
  if (applicationRoute === 'FORM_ONLY') {
    detectedInstructions.push(
      `Web form application required (no explicit recruiter email in listing). Routed to Form Reminder: ${job.applyUrl || 'See job portal'}`
    );
  }

  // 2. Detect Subject Line Directives
  let customSubject: string | undefined = undefined;
  const subjectPatterns = [
    /subject(?: line)?[:\s]+["']?([^"'\n\r\.\<\>]{5,60})["']?/i,
    /use (?:the )?subject[:\s]+["']?([^"'\n\r\.\<\>]{5,60})["']?/i,
    /include ["']?([^"'\n\r\.\<\>]{3,30})["']? in (?:the|your) subject/i,
    /email (?:with )?subject[:\s]+["']?([^"'\n\r\.\<\>]{5,60})["']?/i,
  ];

  for (const pat of subjectPatterns) {
    const match = text.match(pat);
    if (match && match[1]) {
      customSubject = match[1].trim();
      detectedInstructions.push(`Required subject line format: "${customSubject}"`);
      break;
    }
  }

  // 3. Detect Secret Codewords / Anti-Bot Traps
  const codewordPatterns = [
    /(?:include|mention|write|type|put) (?:the )?(?:word|phrase|code)[:\s]+["']?([a-zA-Z0-9_\-\s]{2,20})["']? (?:in|at|to)/i,
    /(?:start|begin) (?:your )?(?:cover letter|email|application) with[:\s]+["']?([a-zA-Z0-9_\-\s]{2,25})["']?/i,
    /(?:tell us|let us know) (?:your )?favorite[:\s]+([a-zA-Z0-9_\-\s]{3,25})/i,
    /so we know you(?: have)? read this(?:[^,\.\n]+)?["']?([a-zA-Z0-9_\-\s]{2,20})["']?/i,
  ];

  for (const pat of codewordPatterns) {
    const match = text.match(pat);
    if (match && match[1]) {
      const code = match[1].trim();
      if (!secretCodeWords.includes(code)) {
        secretCodeWords.push(code);
        detectedInstructions.push(`Anti-bot requirement detected: "${code}"`);
      }
    }
  }

  // 4. Detect Specific Mandatory Questions
  const lowerText = text.toLowerCase();

  // Availability
  if (lowerText.includes('availability') || lowerText.includes('start date') || lowerText.includes('when can you start') || lowerText.includes('notice period')) {
    requiredAnswers.push({
      question: 'Availability & Earliest Start Date',
      answer: 'Immediately available to start this week (0 days notice period).',
    });
    detectedInstructions.push('Explicit question answered: Immediate availability this week');
  }

  // Timezone / Hours
  if (lowerText.includes('timezone') || lowerText.includes('time zone') || lowerText.includes('working hours') || lowerText.includes('overlap')) {
    requiredAnswers.push({
      question: 'Timezone & Working Hours Overlap',
      answer: 'Based in GMT+1 (WAT), fully flexible with US (EST/PST) and European (CET/GMT) working schedules.',
    });
    detectedInstructions.push('Explicit question answered: Timezone & global hours overlap');
  }

  // Salary Expectations
  if (lowerText.includes('salary expectation') || lowerText.includes('desired compensation') || lowerText.includes('rate')) {
    requiredAnswers.push({
      question: 'Salary / Compensation Expectations',
      answer: 'Open to competitive remote compensation aligned with company bands and role scope (typically $70,000–$120,000/yr).',
    });
    detectedInstructions.push('Explicit question answered: Transparent salary expectations');
  }

  // Portfolio / Repos
  if (lowerText.includes('portfolio') || lowerText.includes('github') || lowerText.includes('sample code') || lowerText.includes('live project')) {
    requiredAnswers.push({
      question: 'Portfolio & Production Repositories',
      answer: `Live Portfolio: ${DEFAULT_CANDIDATE.portfolioUrl} | GitHub: ${DEFAULT_CANDIDATE.githubUrl} (Featuring 20+ shipped production platforms including ChopOS, Resend Mission Control, AutoCare AI, and God's Eye).`,
    });
    detectedInstructions.push('Included links to live production code and interactive portfolio');
  }

  // 5. Select the Most Relevant CV
  const isQuantRole = /quant|algorithmic trading|hft|prop trader|metaTrader|fix protocol|quantitative analyst|arbitrage/i.test(`${job.title} ${job.tags.join(' ')}`);

  const recommendedCV: 'FullStack' | 'Quant' = isQuantRole ? 'Quant' : 'FullStack';
  const recommendedCVFile = isQuantRole
    ? DEFAULT_CANDIDATE.cvFiles.quant.filename
    : DEFAULT_CANDIDATE.cvFiles.fullStack.filename;

  detectedInstructions.push(
    `Selected CV: ${isQuantRole ? 'Quant Algorithmic Engineer CV' : 'Full-Stack Systems Architect CV'}`
  );

  let confidence = 75;
  if (recipientEmail) confidence += 15;
  if (customSubject) confidence += 5;
  if (secretCodeWords.length > 0) confidence += 5;

  return {
    recipientEmail,
    isEmailInferred: false,
    emailSource,
    applicationRoute,
    customSubject,
    secretCodeWords,
    detectedInstructions,
    requiredAnswers,
    recommendedCV,
    recommendedCVFile,
    hasDirectEmail: applicationRoute === 'DIRECT_EMAIL',
    complianceConfidence: Math.min(confidence, 100),
  };
}
