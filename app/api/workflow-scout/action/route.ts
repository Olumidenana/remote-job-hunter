import { NextRequest, NextResponse } from 'next/server';
import {
  d1GetWorkflowLeadById,
  d1ListWorkflowLeads,
  d1UpdateWorkflowLeadStatus,
} from '@/lib/d1-client';
import { sendPlainPersonalOutreach } from '@/lib/outbound-mailer';
import { appendEngineLog } from '@/lib/tracker';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      leadId?: string;
      action?: 'UPDATE_DRAFT' | 'SEND' | 'MARK_SENT' | 'DISMISS';
      pitchSubject?: string;
      pitchBody?: string;
      contactEmail?: string;
    };

    if (!body.leadId || !body.action) {
      return NextResponse.json(
        { success: false, error: 'leadId and action are required' },
        { status: 400 }
      );
    }

    const lead = await d1GetWorkflowLeadById(body.leadId);
    if (!lead) {
      return NextResponse.json({ success: false, error: 'Lead not found in D1' }, { status: 404 });
    }

    const finalEmail = (body.contactEmail ?? lead.contactEmail).trim().toLowerCase();
    const finalSubject = (body.pitchSubject ?? lead.pitchSubject).trim();
    const finalBody = (body.pitchBody ?? lead.pitchBody).trim();

    if (body.action === 'DISMISS') {
      await d1UpdateWorkflowLeadStatus(lead.id, { status: 'DISMISSED' });
      const leads = await d1ListWorkflowLeads(100);
      return NextResponse.json({ success: true, leads, message: `Dismissed ${lead.businessName}.` });
    }

    if (body.action === 'UPDATE_DRAFT') {
      await d1UpdateWorkflowLeadStatus(lead.id, {
        status: lead.status,
        contactEmail: finalEmail,
        pitchSubject: finalSubject,
        pitchBody: finalBody,
      });
      const leads = await d1ListWorkflowLeads(100);
      return NextResponse.json({ success: true, leads, message: 'Draft saved to Cloudflare D1.' });
    }

    if (body.action === 'MARK_SENT') {
      const sentAt = new Date().toISOString();
      await d1UpdateWorkflowLeadStatus(lead.id, {
        status: 'SENT',
        contactEmail: finalEmail,
        pitchSubject: finalSubject,
        pitchBody: finalBody,
        sentAt,
      });
      await appendEngineLog({
        level: 'SUCCESS',
        category: 'DISPATCH',
        company: lead.businessName,
        target: finalEmail,
        message: `Marked sent via Gmail for ${lead.businessName} (${finalEmail})`,
      });
      const leads = await d1ListWorkflowLeads(100);
      return NextResponse.json({
        success: true,
        leads,
        message: `Marked ${lead.businessName} as SENT in Cloudflare D1 (dedup locked).`,
      });
    }

    // action === 'SEND' -> automated API dispatch
    if (!finalEmail) {
      return NextResponse.json(
        { success: false, error: 'A verified contact email is required before dispatching.' },
        { status: 422 }
      );
    }

    const dispatch = await sendPlainPersonalOutreach({
      recipientEmail: finalEmail,
      subject: finalSubject,
      textBody: finalBody,
      companyName: lead.businessName,
    });

    const nowIso = new Date().toISOString();
    await d1UpdateWorkflowLeadStatus(lead.id, {
      status: dispatch.success ? 'SENT' : 'FAILED',
      contactEmail: finalEmail,
      pitchSubject: finalSubject,
      pitchBody: finalBody,
      messageId: dispatch.messageId,
      errorMessage: dispatch.error,
      sentAt: dispatch.success ? nowIso : undefined,
    });

    await appendEngineLog({
      level: dispatch.success ? 'SUCCESS' : 'ERROR',
      category: 'DISPATCH',
      company: lead.businessName,
      target: finalEmail,
      message: dispatch.success
        ? `Sent personalized pitch to ${lead.businessName} (${finalEmail})`
        : dispatch.error || 'Dispatch failed',
      detail: dispatch.note,
    });

    const leads = await d1ListWorkflowLeads(100);
    return NextResponse.json(
      {
        success: dispatch.success,
        dispatch,
        leads,
        error: dispatch.error,
        message: dispatch.success
          ? `Sent personalized email to ${lead.businessName} (${finalEmail})!`
          : dispatch.error || 'Could not dispatch via API — use "Open in Gmail" button or add RESEND_API_KEY.',
      },
      { status: dispatch.success ? 200 : 422 }
    );
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Action failed' },
      { status: 500 }
    );
  }
}
