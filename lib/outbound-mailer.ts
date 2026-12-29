import { ApplicationPackage, ApplicationRecord, RemoteJob } from '@/types/job';
import { DEFAULT_CANDIDATE } from './profile';
import { verifyRecipientEmail } from './email-verifier';
import { getCloudflareEnv, getEnvVar } from './cf-env';
import { checkSuppression } from './suppression-list';
import { d1IsSuppressed } from './d1-client';
import { checkGmailSentHistory } from './gmail-sent-guard';
import {
  acquireAtomicSendLock,
  canonicalizeJobUrl,
  extractDomain,
  finalizeAtomicSendLock,
  isAlreadyApplied,
  normalizeCompany,
  recordApplication,
} from './tracker';
import {
  canDispatch,
  recordDispatchSuccess,
  markResendDailyLimitExceeded,
  paceResendDispatch,
} from './quota-tracker';

export interface DispatchResponse {
  success: boolean;
  messageId?: string;
  lockRecordId?: string;
  lockedInDb?: boolean;
  recipient: string;
  targetCompanyEmail: string;
  actualDeliveredTo: string;
  deliveryMode:
    | 'LIVE_COMPANY_INBOX'
    | 'SANDBOX_FORWARD_READY'
    | 'FORM_REMINDER_EMAIL'
    | 'BLOCKED_INVALID_EMAIL'
    | 'BLOCKED_DUPLICATE'
    | 'BLOCKED_NO_PERSISTENT_DEDUP'
    | 'SUPPRESSED_DNC'
    | 'DELIVERY_FAILED';
  mailtoUrl?: string;
  subject: string;
  cvAttached: string;
  bccConfirmation: string;
  mode: 'LIVE_DISPATCH' | 'FAILED' | 'QUOTA_DEFERRED' | 'DUPLICATE_BLOCKED' | 'SUPPRESSED';
  mxVerified: boolean;
  gmailSentVerified?: boolean;
  mxRecords?: string[];
  error?: string;
  instructionsApplied: string[];
  note?: string;
}

export interface FormReminderItem {
  job: RemoteJob;
  pkg: ApplicationPackage;
}

export interface FormReminderDispatchResult {
  success: boolean;
  provider: 'GmailSMTP' | 'Resend' | 'UI_ONLY';
  messageId?: string;
  count: number;
  error?: string;
  note: string;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function tryReadCvBase64(cvFilename: string): Promise<{ filename: string; base64?: string }> {
  let targetFile = cvFilename || DEFAULT_CANDIDATE.cvFiles.fullStack.filename;
  if (targetFile.endsWith('.html')) {
    targetFile = targetFile.replace(/\.html$/i, '.pdf');
  }

  // On Node.js local runtime, read PDF from public/cv; on Workers edge, fetch from public asset URL if available
  try {
    const fsMod = await import('fs');
    const pathMod = await import('path');
    const fullPath = pathMod.join(process.cwd(), 'public', 'cv', targetFile);
    if (fsMod.existsSync(fullPath)) {
      return { filename: targetFile, base64: fsMod.readFileSync(fullPath).toString('base64') };
    }
  } catch {
    // Running inside Cloudflare Workers edge isolate without local fs
  }

  const appUrl = getEnvVar('NEXT_PUBLIC_APP_URL') || 'https://remote-job-hunter.olumidenana.workers.dev';
  try {
    const res = await fetch(`${appUrl.replace(/\/+$/, '')}/cv/${encodeURIComponent(targetFile)}`, {
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const buf = new Uint8Array(await res.arrayBuffer());
      let binary = '';
      for (let i = 0; i < buf.length; i++) {
        binary += String.fromCharCode(buf[i]);
      }
      return { filename: targetFile, base64: btoa(binary) };
    }
  } catch {
    // Continue without PDF attachment if unreachable
  }

  return { filename: targetFile };
}

async function trySendViaGmailSmtp(mail: {
  to: string;
  bcc?: string;
  subject: string;
  html: string;
  text: string;
  attachments?: Array<{ filename: string; content: string; encoding?: string }>;
}): Promise<{ ok: boolean; messageId?: string; error?: string }> {
  const gmailAppPassword = getEnvVar('GMAIL_APP_PASSWORD');
  const gmailUser = getEnvVar('GMAIL_USER') || DEFAULT_CANDIDATE.email;
  if (!gmailAppPassword) {
    return { ok: false, error: 'GMAIL_APP_PASSWORD is not configured' };
  }

  try {
    const nodemailer = (await import('nodemailer')).default;
    const transporter = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: {
        user: gmailUser,
        pass: gmailAppPassword.replace(/\s+/g, ''),
      },
    });

    const info = await transporter.sendMail({
      from: `"${DEFAULT_CANDIDATE.name}" <${gmailUser}>`,
      to: mail.to,
      bcc: mail.bcc,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      attachments: (mail.attachments || []).map((a) => ({
        filename: a.filename,
        content: a.content,
        encoding: 'base64',
      })),
    });

    return { ok: true, messageId: info.messageId };
  } catch (err: unknown) {
    return {
      ok: false,
      error: `Gmail SMTP: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function trySendViaResend(mail: {
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: Array<{ filename: string; content: string }>;
}): Promise<{
  ok: boolean;
  messageId?: string;
  actualDeliveredTo?: string;
  isDirectCompany?: boolean;
  error?: string;
}> {
  const resendApiKey = getEnvVar('RESEND_API_KEY');
  if (!resendApiKey) {
    return { ok: false, error: 'RESEND_API_KEY is not configured' };
  }

  try {
    await paceResendDispatch(650);

    const senderEmail = getEnvVar('EMAIL_FROM') || 'Olumide Adeyemi-Nana <onboarding@resend.dev>';
    const isSandbox = senderEmail.includes('resend.dev');
    const targetSendEmail = isSandbox ? DEFAULT_CANDIDATE.email : mail.to;
    const isDirectCompany = !isSandbox && targetSendEmail === mail.to;

    const finalSubject = isDirectCompany
      ? mail.subject
      : `[FORWARD-READY] To: ${mail.to} — ${mail.subject}`;

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: senderEmail,
        to: targetSendEmail,
        reply_to: DEFAULT_CANDIDATE.email,
        subject: finalSubject,
        html: mail.html,
        text: mail.text,
        attachments: mail.attachments || [],
      }),
    });

    if (res.ok) {
      const data = (await res.json()) as { id?: string };
      return {
        ok: true,
        messageId: data.id,
        actualDeliveredTo: targetSendEmail,
        isDirectCompany,
      };
    }

    const errData = (await res.json().catch(() => ({ message: `HTTP ${res.status}` }))) as {
      message?: string;
    };
    const errMsg = errData.message || `HTTP ${res.status}`;
    if (res.status === 429 || errMsg.toLowerCase().includes('quota') || errMsg.toLowerCase().includes('limit')) {
      markResendDailyLimitExceeded();
    }
    return { ok: false, error: `Resend API (${res.status}): ${errMsg}` };
  } catch (err: unknown) {
    return {
      ok: false,
      error: `Resend API: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Sends a clean, plain-looking 1-on-1 email for personalized Workflow-Gap business outreach.
 * Avoids heavy marketing HTML templates so it lands in Primary Inbox.
 */
export async function sendPlainPersonalOutreach(params: {
  recipientEmail: string;
  subject: string;
  textBody: string;
  companyName: string;
}): Promise<{
  success: boolean;
  messageId?: string;
  mxVerified: boolean;
  error?: string;
  note: string;
}> {
  const recipient = params.recipientEmail.trim().toLowerCase();

  // Permanent Do-Not-Contact suppression gate (code + D1)
  const codeSup = checkSuppression({ company: params.companyName, recipientEmail: recipient });
  if (codeSup.suppressed) {
    return {
      success: false,
      mxVerified: false,
      error: codeSup.reason,
      note: `[DO-NOT-CONTACT BLOCKED] ${codeSup.reason}`,
    };
  }
  const d1Sup = await d1IsSuppressed({
    company: params.companyName,
    normalizedCompany: normalizeCompany(params.companyName),
    recipientEmail: recipient,
    corporateDomain: extractDomain(recipient),
  });
  if (d1Sup.suppressed) {
    return {
      success: false,
      mxVerified: false,
      error: d1Sup.reason,
      note: `[D1 DO-NOT-CONTACT BLOCKED] ${d1Sup.reason}`,
    };
  }

  const verification = await verifyRecipientEmail(recipient);
  if (!verification.valid) {
    return {
      success: false,
      mxVerified: false,
      error: verification.reason || 'Email failed DNS MX check',
      note: `[MX BLOCKED] ${verification.reason}`,
    };
  }

  const quotaCheck = canDispatch('OUTREACH');
  if (!quotaCheck.allowed) {
    return {
      success: false,
      mxVerified: true,
      error: quotaCheck.reason,
      note: `[QUOTA GUARD] ${quotaCheck.reason}`,
    };
  }

  const cleanHtml = `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 14px; line-height: 1.55; color: #111827; white-space: pre-wrap;">${escapeHtml(
    params.textBody
  )}</div>`;

  // Priority 1 on Cloudflare Workers: Resend HTTP API
  const resend = await trySendViaResend({
    to: recipient,
    subject: params.subject,
    html: cleanHtml,
    text: params.textBody,
  });

  if (resend.ok) {
    recordDispatchSuccess('OUTREACH');
    return {
      success: true,
      messageId: resend.messageId,
      mxVerified: true,
      note: resend.isDirectCompany
        ? `Delivered via Resend directly to ${recipient}`
        : `Delivered forward-ready draft to ${DEFAULT_CANDIDATE.email} (verify a custom domain in Resend for direct cold sends)`,
    };
  }

  // Priority 2 (Node.js runtime): Gmail SMTP
  const gmail = await trySendViaGmailSmtp({
    to: recipient,
    bcc: DEFAULT_CANDIDATE.email,
    subject: params.subject,
    html: cleanHtml,
    text: params.textBody,
  });

  if (gmail.ok) {
    recordDispatchSuccess('OUTREACH');
    return {
      success: true,
      messageId: gmail.messageId,
      mxVerified: true,
      note: `Delivered via Gmail SMTP to ${recipient}`,
    };
  }

  const combinedError = [resend.error, gmail.error].filter(Boolean).join(' | ');
  return {
    success: false,
    mxVerified: true,
    error: `${combinedError}. Tip: Use the 1-click "Open in Gmail" button or add RESEND_API_KEY secret in Cloudflare.`,
    note: `[NO MAIL KEY CONFIGURED] ${combinedError}`,
  };
}

export async function sendApplicationOnBehalf(
  job: RemoteJob,
  pkg: ApplicationPackage,
  overrideRecipient?: string,
  dispatchType: 'JOB_APP' | 'OUTREACH' = 'JOB_APP'
): Promise<DispatchResponse> {
  const candidate = DEFAULT_CANDIDATE;
  const recipient = (overrideRecipient || pkg.recipientEmail || '').trim().toLowerCase();
  const isSelfTest = recipient === candidate.email.toLowerCase();
  const cvData = await tryReadCvBase64(pkg.recommendedCVFile);

  // GATE 1: Permanent Do-Not-Contact Suppression (hardcoded + Cloudflare D1 table)
  if (!isSelfTest) {
    const codeSup = checkSuppression({
      company: job.company,
      recipientEmail: recipient,
      jobUrl: job.applyUrl || job.url,
    });
    if (codeSup.suppressed) {
      return {
        success: false,
        recipient,
        targetCompanyEmail: recipient,
        actualDeliveredTo: '',
        deliveryMode: 'SUPPRESSED_DNC',
        mailtoUrl: '',
        subject: pkg.subject,
        cvAttached: cvData.filename,
        bccConfirmation: candidate.email,
        mode: 'SUPPRESSED',
        mxVerified: false,
        error: codeSup.reason,
        instructionsApplied: pkg.instructions.detectedInstructions,
        note: `[DO-NOT-CONTACT BLOCKED] ${codeSup.reason}`,
      };
    }

    const d1Sup = await d1IsSuppressed({
      company: job.company,
      normalizedCompany: normalizeCompany(job.company),
      recipientEmail: recipient,
      corporateDomain: extractDomain(recipient) || extractDomain(job.applyUrl || job.url),
    });
    if (d1Sup.suppressed) {
      return {
        success: false,
        recipient,
        targetCompanyEmail: recipient,
        actualDeliveredTo: '',
        deliveryMode: 'SUPPRESSED_DNC',
        mailtoUrl: '',
        subject: pkg.subject,
        cvAttached: cvData.filename,
        bccConfirmation: candidate.email,
        mode: 'SUPPRESSED',
        mxVerified: false,
        error: d1Sup.reason,
        instructionsApplied: pkg.instructions.detectedInstructions,
        note: `[D1 DO-NOT-CONTACT BLOCKED] ${d1Sup.reason}`,
      };
    }
  }

  // GATE 2: Form-only & DNS MX verification
  if (!overrideRecipient && pkg.instructions?.applicationRoute === 'FORM_ONLY') {
    const reason = 'Blocked: This job requires an external web form (no direct recruiter email).';
    return {
      success: false,
      recipient: '',
      targetCompanyEmail: '',
      actualDeliveredTo: '',
      deliveryMode: 'BLOCKED_INVALID_EMAIL',
      mailtoUrl: '',
      subject: pkg.subject,
      cvAttached: cvData.filename,
      bccConfirmation: candidate.email,
      mode: 'FAILED',
      mxVerified: false,
      error: reason,
      instructionsApplied: pkg.instructions.detectedInstructions,
      note: reason,
    };
  }

  const verification = await verifyRecipientEmail(recipient);
  if (!verification.valid) {
    const reason = verification.reason || `Recipient "${recipient}" failed DNS MX verification.`;
    return {
      success: false,
      recipient,
      targetCompanyEmail: recipient,
      actualDeliveredTo: '',
      deliveryMode: 'BLOCKED_INVALID_EMAIL',
      mailtoUrl: pkg.mailtoUrl,
      subject: pkg.subject,
      cvAttached: cvData.filename,
      bccConfirmation: candidate.email,
      mode: 'FAILED',
      mxVerified: false,
      error: reason,
      instructionsApplied: pkg.instructions.detectedInstructions,
      note: `[MX SHIELD BLOCKED] ${reason}`,
    };
  }

  // GATE 3: Synced / In-Memory Dedup Check
  if (!isSelfTest && isAlreadyApplied(job.id, job.company, job.title, recipient, job.applyUrl || job.url)) {
    const reason = `Duplicate blocked: already sent or locked application for ${job.company} (${recipient}).`;
    return {
      success: false,
      recipient,
      targetCompanyEmail: recipient,
      actualDeliveredTo: '',
      deliveryMode: 'BLOCKED_DUPLICATE',
      mailtoUrl: pkg.mailtoUrl,
      subject: pkg.subject,
      cvAttached: cvData.filename,
      bccConfirmation: candidate.email,
      mode: 'DUPLICATE_BLOCKED',
      mxVerified: true,
      mxRecords: verification.mxRecords,
      error: reason,
      instructionsApplied: pkg.instructions.detectedInstructions,
      note: `[DEDUP BLOCKED] ${reason}`,
    };
  }

  // GATE 4: Live Gmail `[Gmail]/Sent Mail` IMAP Verification (on Node/Vercel when GMAIL_APP_PASSWORD is set)
  const isCloudflareRuntime = Boolean(getCloudflareEnv());
  const hasGmailCreds = Boolean(getEnvVar('GMAIL_APP_PASSWORD'));
  let gmailSentVerified = false;
  let gmailCheckError: string | undefined;

  if (!isSelfTest && !isCloudflareRuntime && hasGmailCreds) {
    const sentCheck = await checkGmailSentHistory({
      recipientEmail: recipient,
      company: job.company,
      jobUrl: job.applyUrl || job.url,
    });

    if (sentCheck.alreadySent) {
      const reason = `DUPLICATE BLOCKED BY GMAIL SENT MAIL: Prior email already exists matching ${sentCheck.matchedQuery} (${sentCheck.matchedCount ?? 1} message(s) in Gmail Sent). Refused to send again.`;
      recordApplication({
        id: `gmail-seen-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        type: dispatchType,
        jobId: job.id,
        company: job.company,
        jobTitle: job.title,
        recipientEmail: recipient,
        companyEmailPicked: recipient,
        actualDeliveredTo: recipient,
        deliveryMode: 'BLOCKED_DUPLICATE',
        applyUrl: job.applyUrl,
        canonicalJobUrl: canonicalizeJobUrl(job.applyUrl || job.url),
        subject: pkg.subject,
        status: 'SENT',
        sentAt: new Date().toISOString(),
        cvAttached: cvData.filename,
        mxVerified: true,
        complianceNotes: [reason],
      });
      return {
        success: false,
        recipient,
        targetCompanyEmail: recipient,
        actualDeliveredTo: '',
        deliveryMode: 'BLOCKED_DUPLICATE',
        mailtoUrl: pkg.mailtoUrl,
        subject: pkg.subject,
        cvAttached: cvData.filename,
        bccConfirmation: candidate.email,
        mode: 'DUPLICATE_BLOCKED',
        mxVerified: true,
        gmailSentVerified: true,
        mxRecords: verification.mxRecords,
        error: reason,
        instructionsApplied: pkg.instructions.detectedInstructions,
        note: reason,
      };
    }

    gmailSentVerified = sentCheck.checked;
    gmailCheckError = sentCheck.error;
  }

  // GATE 5: Atomic Pre-Send Lock in Cloudflare D1 (or Supabase) + STRICT FAIL-CLOSED IN CLOUD!
  const lockRecordId = `app-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
  const baseLockRecord: ApplicationRecord = {
    id: lockRecordId,
    type: dispatchType,
    jobId: job.id,
    company: job.company,
    jobTitle: job.title,
    recipientEmail: recipient,
    companyEmailPicked: recipient,
    actualDeliveredTo: '',
    deliveryMode: 'LIVE_COMPANY_INBOX',
    mailtoUrl: pkg.mailtoUrl,
    applyUrl: job.applyUrl,
    canonicalJobUrl: canonicalizeJobUrl(job.applyUrl || job.url),
    subject: pkg.subject,
    status: 'LOCKED_SENDING',
    sentAt: new Date().toISOString(),
    cvAttached: cvData.filename,
    mxVerified: true,
    complianceNotes: pkg.instructions.detectedInstructions,
  };

  let lockedInDb = false;
  if (!isSelfTest) {
    const lockRes = await acquireAtomicSendLock(baseLockRecord);
    if (lockRes.suppressed) {
      return {
        success: false,
        recipient,
        targetCompanyEmail: recipient,
        actualDeliveredTo: '',
        deliveryMode: 'SUPPRESSED_DNC',
        mailtoUrl: '',
        subject: pkg.subject,
        cvAttached: cvData.filename,
        bccConfirmation: candidate.email,
        mode: 'SUPPRESSED',
        mxVerified: true,
        gmailSentVerified,
        mxRecords: verification.mxRecords,
        error: lockRes.error || 'Suppressed employer blocked in database',
        instructionsApplied: pkg.instructions.detectedInstructions,
        note: `[D1 DO-NOT-CONTACT BLOCKED] ${lockRes.error}`,
      };
    }

    if (lockRes.duplicateBlocked) {
      return {
        success: false,
        recipient,
        targetCompanyEmail: recipient,
        actualDeliveredTo: '',
        deliveryMode: 'BLOCKED_DUPLICATE',
        mailtoUrl: pkg.mailtoUrl,
        subject: pkg.subject,
        cvAttached: cvData.filename,
        bccConfirmation: candidate.email,
        mode: 'DUPLICATE_BLOCKED',
        mxVerified: true,
        gmailSentVerified,
        mxRecords: verification.mxRecords,
        error: lockRes.error || 'Duplicate blocked by atomic DB lock',
        instructionsApplied: pkg.instructions.detectedInstructions,
        note: `[DB UNIQUE LOCK BLOCKED] ${lockRes.error}`,
      };
    }

    lockedInDb = lockRes.acquired;

    const isCloudRuntime = isCloudflareRuntime || Boolean(process.env.VERCEL);
    const hasDurableDedupProof = lockedInDb || gmailSentVerified;
    if (!hasDurableDedupProof && (isCloudRuntime || hasGmailCreds)) {
      const details = [
        lockRes.backend !== 'NONE' ? `${lockRes.backend}: ${lockRes.error || 'lock failed'}` : 'DB: no D1/Supabase configured',
        gmailCheckError ? `Gmail IMAP: ${gmailCheckError}` : 'Gmail IMAP: not verified',
      ].join(' | ');
      const reason = `FAIL-CLOSED ANTI-SPAM BLOCK: Refusing to send external email to ${job.company} (${recipient}) because neither DB lock nor Gmail Sent-Mail IMAP could be verified (${details}).`;
      return {
        success: false,
        recipient,
        targetCompanyEmail: recipient,
        actualDeliveredTo: '',
        deliveryMode: 'BLOCKED_NO_PERSISTENT_DEDUP',
        mailtoUrl: pkg.mailtoUrl,
        subject: pkg.subject,
        cvAttached: cvData.filename,
        bccConfirmation: candidate.email,
        mode: 'FAILED',
        mxVerified: true,
        gmailSentVerified: false,
        mxRecords: verification.mxRecords,
        error: reason,
        instructionsApplied: pkg.instructions.detectedInstructions,
        note: reason,
      };
    }
  }

  const quotaCheck = canDispatch(dispatchType);
  if (!quotaCheck.allowed) {
    if (lockedInDb) {
      await finalizeAtomicSendLock(lockRecordId, {
        ...baseLockRecord,
        status: 'FAILED',
        deliveryMode: 'DELIVERY_FAILED',
        errorMessage: quotaCheck.reason,
      });
    }
    return {
      success: false,
      lockRecordId,
      lockedInDb,
      recipient,
      targetCompanyEmail: recipient,
      actualDeliveredTo: '',
      deliveryMode: 'DELIVERY_FAILED',
      mailtoUrl: pkg.mailtoUrl,
      subject: pkg.subject,
      cvAttached: cvData.filename,
      bccConfirmation: candidate.email,
      mode: 'QUOTA_DEFERRED',
      mxVerified: true,
      mxRecords: verification.mxRecords,
      error: quotaCheck.reason,
      instructionsApplied: pkg.instructions.detectedInstructions,
      note: `[DAILY QUOTA GUARD] ${quotaCheck.reason}`,
    };
  }

  const formattedHtml = `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 14px; line-height: 1.6; color: #111827; white-space: pre-wrap;">${escapeHtml(
    pkg.fullCoverLetter
  )}</div>`;

  const attachments = cvData.base64 ? [{ filename: cvData.filename, content: cvData.base64 }] : [];

  // Transport Order:
  // - On Node/Vercel with GMAIL_APP_PASSWORD: Gmail SMTP FIRST (so every sent email is permanently stored
  //   in Gmail's [Gmail]/Sent Mail folder and automatically caught by Gate 4 IMAP guard on all future runs!)
  // - On Cloudflare Workers: Resend HTTP API FIRST (Workers native HTTP).
  const providerErrors: string[] = [];

  if (!isCloudflareRuntime && hasGmailCreds) {
    const gmail = await trySendViaGmailSmtp({
      to: recipient,
      bcc: candidate.email,
      subject: pkg.subject,
      html: formattedHtml,
      text: pkg.fullCoverLetter,
      attachments,
    });

    if (gmail.ok) {
      recordDispatchSuccess(dispatchType);
      if (lockedInDb) {
        await finalizeAtomicSendLock(lockRecordId, {
          ...baseLockRecord,
          messageId: gmail.messageId,
          actualDeliveredTo: recipient,
          deliveryMode: 'LIVE_COMPANY_INBOX',
          status: 'SENT',
          sentAt: new Date().toISOString(),
        });
      }
      return {
        success: true,
        lockRecordId,
        lockedInDb,
        messageId: gmail.messageId,
        recipient,
        targetCompanyEmail: recipient,
        actualDeliveredTo: recipient,
        deliveryMode: 'LIVE_COMPANY_INBOX',
        mailtoUrl: pkg.mailtoUrl,
        subject: pkg.subject,
        cvAttached: cvData.filename,
        bccConfirmation: candidate.email,
        mode: 'LIVE_DISPATCH',
        mxVerified: true,
        gmailSentVerified,
        mxRecords: verification.mxRecords,
        instructionsApplied: pkg.instructions.detectedInstructions,
        note: `[GMAIL VERIFIED DISPATCH] Sent-Mail IMAP Guard + MX verified. Delivered directly to ${recipient} (BCC to ${candidate.email}).`,
      };
    }
    if (gmail.error) providerErrors.push(gmail.error);
  }

  // Resend HTTP API (Cloudflare Workers primary / Node fallback)
  const resend = await trySendViaResend({
    to: recipient,
    subject: pkg.subject,
    html: formattedHtml,
    text: pkg.fullCoverLetter,
    attachments,
  });

  if (resend.ok) {
    recordDispatchSuccess(dispatchType);
    const deliveryMode = resend.isDirectCompany ? 'LIVE_COMPANY_INBOX' : 'SANDBOX_FORWARD_READY';
    if (lockedInDb) {
      await finalizeAtomicSendLock(lockRecordId, {
        ...baseLockRecord,
        messageId: resend.messageId,
        actualDeliveredTo: resend.actualDeliveredTo || recipient,
        deliveryMode,
        status: 'SENT',
        sentAt: new Date().toISOString(),
      });
    }
    return {
      success: true,
      lockRecordId,
      lockedInDb,
      messageId: resend.messageId,
      recipient,
      targetCompanyEmail: recipient,
      actualDeliveredTo: resend.actualDeliveredTo || recipient,
      deliveryMode,
      mailtoUrl: pkg.mailtoUrl,
      subject: pkg.subject,
      cvAttached: cvData.filename,
      bccConfirmation: candidate.email,
      mode: 'LIVE_DISPATCH',
      mxVerified: true,
      gmailSentVerified,
      mxRecords: verification.mxRecords,
      instructionsApplied: pkg.instructions.detectedInstructions,
      note: resend.isDirectCompany
        ? `[RESEND LIVE] Atomic DB lock + MX verified. Delivered directly to ${recipient}.`
        : `[RESEND SANDBOX] Forward-ready copy sent to ${candidate.email}.`,
    };
  }
  if (resend.error) providerErrors.push(resend.error);

  const combinedError = providerErrors.join(' | ');
  if (lockedInDb) {
    await finalizeAtomicSendLock(lockRecordId, {
      ...baseLockRecord,
      status: 'FAILED',
      deliveryMode: 'DELIVERY_FAILED',
      errorMessage: combinedError,
    });
  }
  return {
    success: false,
    lockRecordId,
    lockedInDb,
    recipient,
    targetCompanyEmail: recipient,
    actualDeliveredTo: '',
    deliveryMode: 'DELIVERY_FAILED',
    mailtoUrl: pkg.mailtoUrl,
    subject: pkg.subject,
    cvAttached: cvData.filename,
    bccConfirmation: candidate.email,
    mode: 'FAILED',
    mxVerified: true,
    gmailSentVerified,
    mxRecords: verification.mxRecords,
    error: combinedError,
    instructionsApplied: pkg.instructions.detectedInstructions,
    note: `[DELIVERY FAILED] ${combinedError}`,
  };
}

export async function sendFormReminderDigest(
  items: FormReminderItem[],
  targetEmail?: string
): Promise<FormReminderDispatchResult> {
  if (items.length === 0) {
    return {
      success: true,
      provider: 'UI_ONLY',
      count: 0,
      note: 'No new form-based jobs requiring reminders.',
    };
  }

  const candidate = DEFAULT_CANDIDATE;
  const recipient = targetEmail || getEnvVar('JOB_ALERT_EMAIL') || candidate.email;
  const subject = `Action Required: ${items.length} Matched Job Form${items.length === 1 ? '' : 's'} Ready`;

  const html = `<div style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; max-width: 640px; margin: 0 auto;">
    <h2>${items.length} Matched Remote Roles Ready to Submit</h2>
    ${items
      .map(
        ({ job, pkg }, i) => `
      <div style="border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px; margin-bottom: 12px;">
        <strong>#${i + 1} · ${escapeHtml(job.title)} at ${escapeHtml(job.company)} (${job.matchScore}% match)</strong><br/>
        <a href="${job.applyUrl}">Open Application Form &rarr;</a>
        <pre style="white-space: pre-wrap; background: #f8fafc; padding: 10px; border-radius: 6px; font-size: 12px;">${escapeHtml(
          pkg.hookPitch
        )}</pre>
      </div>`
      )
      .join('')}
  </div>`;

  const plainText = items.map(({ job }) => `${job.title} at ${job.company}: ${job.applyUrl}`).join('\n');

  if (!getCloudflareEnv() && getEnvVar('GMAIL_APP_PASSWORD')) {
    const gmail = await trySendViaGmailSmtp({
      to: recipient,
      subject,
      html,
      text: plainText,
    });
    if (gmail.ok) {
      return {
        success: true,
        provider: 'GmailSMTP',
        messageId: gmail.messageId,
        count: items.length,
        note: `Form reminder email sent to ${recipient} via Gmail SMTP.`,
      };
    }
  }

  const resend = await trySendViaResend({
    to: recipient,
    subject,
    html,
    text: plainText,
  });
  if (resend.ok) {
    return {
      success: true,
      provider: 'Resend',
      messageId: resend.messageId,
      count: items.length,
      note: `Form reminder email sent to ${recipient} via Resend.`,
    };
  }

  return {
    success: false,
    provider: 'UI_ONLY',
    count: items.length,
    error: resend.error,
    note: `Logged ${items.length} form reminder(s) in dashboard (configure GMAIL_APP_PASSWORD or RESEND_API_KEY to also email digests).`,
  };
}
