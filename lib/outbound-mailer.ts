import fs from 'fs';
import path from 'path';
import nodemailer, { type Transporter } from 'nodemailer';
import { ApplicationPackage, RemoteJob } from '@/types/job';
import { DEFAULT_CANDIDATE } from './profile';
import { verifyRecipientEmail } from './email-verifier';
import {
  canDispatch,
  recordDispatchSuccess,
  markResendDailyLimitExceeded,
  paceResendDispatch,
} from './quota-tracker';

export interface DispatchResponse {
  success: boolean;
  messageId?: string;
  recipient: string;
  targetCompanyEmail: string;
  actualDeliveredTo: string;
  deliveryMode:
    | 'LIVE_COMPANY_INBOX'
    | 'SANDBOX_FORWARD_READY'
    | 'FORM_REMINDER_EMAIL'
    | 'BLOCKED_INVALID_EMAIL'
    | 'DELIVERY_FAILED';
  mailtoUrl?: string;
  subject: string;
  cvAttached: string;
  bccConfirmation: string;
  mode: 'LIVE_DISPATCH' | 'FAILED' | 'QUOTA_DEFERRED';
  mxVerified: boolean;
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
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function createGmailTransporter(): { transporter: Transporter; user: string } | null {
  const gmailAppPassword = process.env.GMAIL_APP_PASSWORD;
  const gmailUser = process.env.GMAIL_USER || DEFAULT_CANDIDATE.email;
  if (!gmailAppPassword) return null;

  const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: {
      user: gmailUser,
      pass: gmailAppPassword.replace(/\s+/g, ''),
    },
  });

  return { transporter, user: gmailUser };
}

export async function sendApplicationOnBehalf(
  job: RemoteJob,
  pkg: ApplicationPackage,
  overrideRecipient?: string,
  dispatchType: 'JOB_APP' | 'OUTREACH' = 'JOB_APP'
): Promise<DispatchResponse> {
  const candidate = DEFAULT_CANDIDATE;
  const recipient = (overrideRecipient || pkg.recipientEmail || '').trim().toLowerCase();

  // 1. Locate CV PDF on disk (strict PDF enforcement)
  let cvFilename = pkg.recommendedCVFile || 'Olumide_Adeyemi-Nana_FullStack_Systems_Architect_CV.pdf';
  if (cvFilename.endsWith('.html')) {
    cvFilename = cvFilename.replace(/\.html$/i, '.pdf');
  }

  let cvFilePath = path.join(process.cwd(), 'public', 'cv', cvFilename);
  let cvBase64: string | undefined;

  try {
    if (!fs.existsSync(cvFilePath)) {
      cvFilename = 'Olumide_Adeyemi-Nana_FullStack_Systems_Architect_CV.pdf';
      cvFilePath = path.join(process.cwd(), 'public', 'cv', cvFilename);
    }
    if (fs.existsSync(cvFilePath)) {
      cvBase64 = fs.readFileSync(cvFilePath).toString('base64');
    }
  } catch (err) {
    console.error(`[MAILER] Could not read CV attachment at ${cvFilePath}:`, err);
  }

  // 2. HARD GATE: Refuse guessed/missing emails and verify live DNS MX records BEFORE sending!
  if (!overrideRecipient && pkg.instructions?.applicationRoute === 'FORM_ONLY') {
    const reason = 'Blocked: This job requires an external web form (no direct recruiter email). Routed to Form Reminder instead.';
    return {
      success: false,
      recipient: '',
      targetCompanyEmail: '',
      actualDeliveredTo: '',
      deliveryMode: 'BLOCKED_INVALID_EMAIL',
      mailtoUrl: '',
      subject: pkg.subject,
      cvAttached: cvFilename,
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
    const reason = verification.reason || `Recipient "${recipient}" failed pre-flight MX verification.`;
    return {
      success: false,
      recipient,
      targetCompanyEmail: recipient,
      actualDeliveredTo: '',
      deliveryMode: 'BLOCKED_INVALID_EMAIL',
      mailtoUrl: pkg.mailtoUrl,
      subject: pkg.subject,
      cvAttached: cvFilename,
      bccConfirmation: candidate.email,
      mode: 'FAILED',
      mxVerified: false,
      error: reason,
      instructionsApplied: pkg.instructions.detectedInstructions,
      note: `[MX SHIELD BLOCKED] ${reason}`,
    };
  }

  // 3. Pre-flight Quota Gatekeeper
  const quotaCheck = canDispatch(dispatchType);
  if (!quotaCheck.allowed) {
    return {
      success: false,
      recipient,
      targetCompanyEmail: recipient,
      actualDeliveredTo: '',
      deliveryMode: 'DELIVERY_FAILED',
      mailtoUrl: pkg.mailtoUrl,
      subject: pkg.subject,
      cvAttached: cvFilename,
      bccConfirmation: candidate.email,
      mode: 'QUOTA_DEFERRED',
      mxVerified: true,
      mxRecords: verification.mxRecords,
      error: quotaCheck.reason,
      instructionsApplied: pkg.instructions.detectedInstructions,
      note: `[DAILY QUOTA GUARD] ${quotaCheck.reason}`,
    };
  }

  // 4. Format HTML email body
  const formattedHtml = `
    <!DOCTYPE html>
    <html>
    <head><meta charset="utf-8"></head>
    <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 14px; line-height: 1.6; color: #1e293b;">
      <div style="max-width: 650px; margin: 0 auto; padding: 20px;">
        <div style="white-space: pre-wrap; font-size: 14px; color: #1e293b; margin-bottom: 24px;">
${escapeHtml(pkg.fullCoverLetter)}
        </div>

        <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 24px 0;" />

        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px 18px; font-size: 12.5px; color: #475569;">
          <strong>Candidate Links &amp; Shipped Systems:</strong><br />
          • <strong>Portfolio:</strong> <a href="${candidate.portfolioUrl}" style="color: #0284c7;">${candidate.portfolioUrl}</a><br />
          • <strong>GitHub:</strong> <a href="${candidate.githubUrl}" style="color: #0284c7;">${candidate.githubUrl}</a><br />
          • <strong>Phone:</strong> ${candidate.phone}<br />
          • <strong>Email:</strong> <a href="mailto:${candidate.email}" style="color: #0284c7;">${candidate.email}</a><br />
          • <strong>Attached CV:</strong> ${pkg.recommendedCVName} (${cvFilename})
        </div>
      </div>
    </body>
    </html>
  `;

  const providerErrors: string[] = [];

  // 5. Priority Option: Direct Gmail SMTP
  const gmail = createGmailTransporter();
  if (gmail) {
    try {
      const attachments =
        cvFilePath && fs.existsSync(cvFilePath)
          ? [{ filename: cvFilename, path: cvFilePath }]
          : cvBase64
          ? [{ filename: cvFilename, content: Buffer.from(cvBase64, 'base64') }]
          : [];

      const info = await gmail.transporter.sendMail({
        from: `"${candidate.name}" <${gmail.user}>`,
        to: recipient,
        bcc: candidate.email,
        subject: pkg.subject,
        html: formattedHtml,
        text: pkg.fullCoverLetter,
        attachments,
      });

      recordDispatchSuccess(dispatchType);

      return {
        success: true,
        messageId: info.messageId,
        recipient,
        targetCompanyEmail: recipient,
        actualDeliveredTo: recipient,
        deliveryMode: 'LIVE_COMPANY_INBOX',
        mailtoUrl: pkg.mailtoUrl,
        subject: pkg.subject,
        cvAttached: cvFilename,
        bccConfirmation: candidate.email,
        mode: 'LIVE_DISPATCH',
        mxVerified: true,
        mxRecords: verification.mxRecords,
        instructionsApplied: pkg.instructions.detectedInstructions,
        note: `[GMAIL VERIFIED DISPATCH] MX verified (${verification.mxRecords[0]}). Delivered to ${recipient} with PDF CV attached; BCC sent to ${candidate.email}.`,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[GMAIL SMTP ERROR]:', msg);
      providerErrors.push(`Gmail SMTP: ${msg}`);
    }
  } else {
    providerErrors.push('Gmail SMTP: GMAIL_APP_PASSWORD is not configured');
  }

  // 6. Fallback: Resend API (ONLY sends directly to external companies when custom EMAIL_FROM domain is verified)
  const resendApiKey = process.env.RESEND_API_KEY;
  if (resendApiKey) {
    try {
      await paceResendDispatch(650);

      const attachments = cvBase64 ? [{ filename: cvFilename, content: cvBase64 }] : [];
      const senderEmail = process.env.EMAIL_FROM || 'Olumide Adeyemi-Nana <onboarding@resend.dev>';
      const isSandboxTestingDomain = senderEmail.includes('resend.dev');

      const targetSendEmail = !isSandboxTestingDomain ? recipient : candidate.email;
      const isDirectCompany = targetSendEmail === recipient && !isSandboxTestingDomain;

      const emailSubject = isDirectCompany
        ? pkg.subject
        : `[FORWARD-READY] To: ${recipient} — ${pkg.subject}`;

      const emailHtmlContent = isDirectCompany
        ? formattedHtml
        : `
          <div style="background-color: #f0fdf4; border: 1px solid #86efac; border-radius: 8px; padding: 14px 18px; margin-bottom: 20px; font-family: sans-serif; font-size: 13px; color: #166534;">
            <div style="font-weight: 800; font-size: 14px; margin-bottom: 6px;">MX-Verified Recruiter Email: ${recipient}</div>
            • <strong>Company:</strong> ${escapeHtml(job.company)} (${escapeHtml(job.title)})<br/>
            • <strong>MX Host Verified:</strong> ${verification.mxRecords[0]}<br/>
            • <strong>Attached CV:</strong> ${cvFilename}<br/>
            • <strong>Note:</strong> Resend is on sandbox domain (onboarding@resend.dev), so this forward-ready copy was sent to your inbox. Add GMAIL_APP_PASSWORD or verify a custom domain in Resend for direct delivery.<br/>
            ${pkg.mailtoUrl ? `<a href="${pkg.mailtoUrl}" style="display: inline-block; background-color: #15803d; color: #ffffff; padding: 6px 12px; border-radius: 4px; text-decoration: none; font-weight: bold; margin-top: 8px;">Forward to ${recipient} &rarr;</a>` : ''}
          </div>
          ${formattedHtml}
        `;

      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: senderEmail,
          to: targetSendEmail,
          reply_to: candidate.email,
          subject: emailSubject,
          html: emailHtmlContent,
          text: pkg.fullCoverLetter,
          attachments,
        }),
      });

      if (res.ok) {
        const data = (await res.json()) as { id?: string };
        recordDispatchSuccess(dispatchType);

        return {
          success: true,
          messageId: data.id,
          recipient,
          targetCompanyEmail: recipient,
          actualDeliveredTo: targetSendEmail,
          deliveryMode: isDirectCompany ? 'LIVE_COMPANY_INBOX' : 'SANDBOX_FORWARD_READY',
          mailtoUrl: pkg.mailtoUrl,
          subject: emailSubject,
          cvAttached: cvFilename,
          bccConfirmation: candidate.email,
          mode: 'LIVE_DISPATCH',
          mxVerified: true,
          mxRecords: verification.mxRecords,
          instructionsApplied: pkg.instructions.detectedInstructions,
          note: isDirectCompany
            ? `[RESEND LIVE DISPATCH] MX verified (${verification.mxRecords[0]}). Delivered directly to ${recipient}.`
            : `[RESEND SANDBOX] Delivered forward-ready copy to ${candidate.email} (set GMAIL_APP_PASSWORD or custom Resend domain for direct delivery).`,
        };
      } else {
        const errorData = (await res.json().catch(() => ({ message: 'Resend API error' }))) as { message?: string };
        const errMsg = errorData?.message || `HTTP ${res.status}`;
        if (res.status === 429 || errMsg.toLowerCase().includes('quota') || errMsg.toLowerCase().includes('limit')) {
          markResendDailyLimitExceeded();
        }
        providerErrors.push(`Resend API (${res.status}): ${errMsg}`);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      providerErrors.push(`Resend API: ${msg}`);
    }
  } else {
    providerErrors.push('Resend API: RESEND_API_KEY is not configured');
  }

  // 7. Honest failure — NEVER pretend an email was sent when no mail provider succeeded!
  const combinedError = providerErrors.join(' | ');
  return {
    success: false,
    recipient,
    targetCompanyEmail: recipient,
    actualDeliveredTo: '',
    deliveryMode: 'DELIVERY_FAILED',
    mailtoUrl: pkg.mailtoUrl,
    subject: pkg.subject,
    cvAttached: cvFilename,
    bccConfirmation: candidate.email,
    mode: 'FAILED',
    mxVerified: true,
    mxRecords: verification.mxRecords,
    error: combinedError,
    instructionsApplied: pkg.instructions.detectedInstructions,
    note: `[DELIVERY FAILED] ${combinedError}`,
  };
}

/**
 * Sends Olumide a clean, actionable Form Application Reminder email for high-match jobs
 * that require filling out an external ATS form (Greenhouse, Lever, Ashby, Workday, etc.)
 * instead of guessing fake email addresses.
 */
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
  const recipient = targetEmail || process.env.JOB_ALERT_EMAIL || candidate.email;
  const subject = `📝 Action Required: ${items.length} High-Match Job Form${items.length === 1 ? '' : 's'} Ready to Apply`;

  const cardsHtml = items
    .map(({ job, pkg }, idx) => {
      const answersHtml =
        pkg.instructions.requiredAnswers.length > 0
          ? `<div style="margin-top:8px;padding:8px 10px;background:#f8fafc;border-left:3px solid #f59e0b;font-size:12px;">
              <strong>Pre-Written Screening Answers:</strong><br/>
              ${pkg.instructions.requiredAnswers
                .map((a) => `• <em>${escapeHtml(a.question)}:</em> ${escapeHtml(a.answer)}`)
                .join('<br/>')}
            </div>`
          : '';

      return `
        <div style="border:1px solid #e2e8f0;border-radius:10px;padding:16px;margin-bottom:14px;background:#ffffff;">
          <div style="font-size:12px;font-weight:700;color:#0284c7;text-transform:uppercase;">
            #${idx + 1} · ${job.matchScore}% Match · ${escapeHtml(job.source)} · Form Application Required
          </div>
          <h3 style="margin:6px 0 2px 0;font-size:16px;color:#0f172a;">${escapeHtml(job.title)}</h3>
          <div style="font-size:13px;color:#475569;margin-bottom:10px;">
            <strong>${escapeHtml(job.company)}</strong> · ${escapeHtml(job.location)}
          </div>
          <div style="font-size:12px;color:#334155;margin-bottom:8px;">
            <strong>Recommended CV:</strong> ${escapeHtml(pkg.recommendedCVName)} (${escapeHtml(pkg.recommendedCVFile)})
          </div>
          <div style="margin:10px 0;">
            <a href="${job.applyUrl}" target="_blank" style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-size:13px;font-weight:700;padding:9px 16px;border-radius:6px;">
              Open Application Form &rarr;
            </a>
          </div>
          ${answersHtml}
          <div style="margin-top:10px;padding:10px;background:#0f172a;color:#e2e8f0;border-radius:6px;font-size:11.5px;white-space:pre-wrap;font-family:monospace;">${escapeHtml(pkg.hookPitch)}</div>
        </div>
      `;
    })
    .join('');

  const html = `
    <!DOCTYPE html>
    <html>
    <head><meta charset="utf-8"></head>
    <body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f1f5f9;margin:0;padding:20px;">
      <div style="max-width:680px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;">
        <div style="background:#0f172a;color:#ffffff;padding:22px 24px;">
          <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;color:#fbbf24;text-transform:uppercase;">
            Smart Anti-Bounce Form Reminder
          </div>
          <h2 style="margin:6px 0 4px 0;font-size:20px;">${items.length} High-Match Role${items.length === 1 ? '' : 's'} Require Manual Form Submission</h2>
          <p style="margin:0;font-size:13px;color:#cbd5e1;">
            These listings do not publish a direct recruiter email. Instead of guessing fake addresses and bouncing, the engine prepared your tailored pitch and CV below so you can apply cleanly in 60 seconds.
          </p>
        </div>
        <div style="padding:20px;">${cardsHtml}</div>
      </div>
    </body>
    </html>
  `;

  // Try Gmail SMTP first
  const gmail = createGmailTransporter();
  if (gmail) {
    try {
      const info = await gmail.transporter.sendMail({
        from: `"Remote Job Hunter" <${gmail.user}>`,
        to: recipient,
        subject,
        html,
      });
      return {
        success: true,
        provider: 'GmailSMTP',
        messageId: info.messageId,
        count: items.length,
        note: `Form reminder email sent to ${recipient} for ${items.length} form-based job(s) via Gmail SMTP.`,
      };
    } catch (err: unknown) {
      console.error('[FORM REMINDER GMAIL ERROR]:', err);
    }
  }

  // Fallback to Resend
  const resendApiKey = process.env.RESEND_API_KEY;
  if (resendApiKey) {
    try {
      await paceResendDispatch(650);
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: process.env.EMAIL_FROM || 'Remote Job Hunter <onboarding@resend.dev>',
          to: recipient,
          subject,
          html,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { id?: string };
        return {
          success: true,
          provider: 'Resend',
          messageId: data.id,
          count: items.length,
          note: `Form reminder email sent to ${recipient} for ${items.length} form-based job(s) via Resend.`,
        };
      }
    } catch (err: unknown) {
      console.error('[FORM REMINDER RESEND ERROR]:', err);
    }
  }

  return {
    success: false,
    provider: 'UI_ONLY',
    count: items.length,
    error: 'No email provider configured (set GMAIL_APP_PASSWORD or RESEND_API_KEY). Reminders are saved in the dashboard Form Reminders tab.',
    note: `Saved ${items.length} Form Reminder(s) in the web dashboard (configure GMAIL_APP_PASSWORD or RESEND_API_KEY to also email reminders to ${recipient}).`,
  };
}
