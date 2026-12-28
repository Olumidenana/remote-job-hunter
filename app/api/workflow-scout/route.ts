import { NextRequest, NextResponse } from 'next/server';
import {
  DISCOVERY_PRESETS,
  auditBusinessWebsite,
  discoverBusinessesFromOSM,
} from '@/lib/website-auditor';
import {
  d1CountSentToday,
  d1HasLeadDomain,
  d1ListWorkflowLeads,
  d1UpsertWorkflowLead,
} from '@/lib/d1-client';
import { appendEngineLog, getStorageHealth } from '@/lib/tracker';
import { getEnvVar } from '@/lib/cf-env';
import { WorkflowLead } from '@/types/job';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const [leads, sentToday] = await Promise.all([
      d1ListWorkflowLeads(100),
      d1CountSentToday(),
    ]);
    const autopilotMode = (getEnvVar('AUTOPILOT_MODE') || 'ASSISTED').toUpperCase();
    const hasApiMailer = Boolean(getEnvVar('RESEND_API_KEY') || getEnvVar('GMAIL_APP_PASSWORD'));

    return NextResponse.json({
      success: true,
      leads,
      presets: DISCOVERY_PRESETS.map((p) => ({
        id: p.id,
        label: p.label,
        niche: p.niche,
        region: p.region,
      })),
      autopilotMode,
      hasApiMailer,
      sentToday,
      storageHealth: getStorageHealth(),
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load workflow leads' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      presetId?: string;
      limit?: number;
      customUrl?: string;
      customBusinessName?: string;
      customNiche?: string;
      customRegion?: string;
      customEmail?: string;
    };

    const newlyDiscovered: WorkflowLead[] = [];
    const skippedExisting: string[] = [];
    const auditedTotal: string[] = [];

    // Mode 1: Audit a single specific business URL pasted by Olumide
    if (body.customUrl && body.customUrl.trim()) {
      const url = body.customUrl.trim();
      const guessedName =
        body.customBusinessName?.trim() ||
        url.replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0].split('.')[0];

      const lead = await auditBusinessWebsite({
        businessName: guessedName.charAt(0).toUpperCase() + guessedName.slice(1),
        websiteUrl: url,
        niche: body.customNiche?.trim() || 'SMB Services',
        region: body.customRegion?.trim() || 'Lagos, Nigeria',
        knownEmail: body.customEmail?.trim() || undefined,
      });

      if (!lead) {
        return NextResponse.json(
          {
            success: false,
            error:
              'Could not audit that website (unreachable, no workflow gaps detected, or no MX-verified email found on site — add a verified email manually if the site hides it).',
          },
          { status: 422 }
        );
      }

      await d1UpsertWorkflowLead(lead);
      newlyDiscovered.push(lead);
      await appendEngineLog({
        level: 'SUCCESS',
        category: 'AUDIT',
        company: lead.businessName,
        target: lead.contactEmail || lead.websiteUrl,
        message: `Audited ${lead.domain}: found ${lead.gaps.length} gap(s) -> Draft ready (${lead.pitchSource})`,
        detail: lead.primaryGapSummary,
      });

      const allLeads = await d1ListWorkflowLeads(100);
      return NextResponse.json({
        success: true,
        discovered: newlyDiscovered,
        leads: allLeads,
        message: `Audited ${lead.businessName} (${lead.domain}) — ${lead.gaps.length} real gap(s) found and personalized pitch drafted.`,
      });
    }

    // Mode 2: Automated Discovery Sweep from OpenStreetMap Overpass API
    const presetId = body.presetId || DISCOVERY_PRESETS[0].id;
    const targetNewCount = Math.min(Math.max(Number(body.limit) || 4, 1), 6);
    const candidates = await discoverBusinessesFromOSM(presetId, targetNewCount * 3);

    for (const biz of candidates) {
      if (newlyDiscovered.length >= targetNewCount) break;

      let domain = '';
      try {
        domain = new URL(biz.website).hostname.replace(/^www\./, '').toLowerCase();
      } catch {
        continue;
      }

      if (await d1HasLeadDomain(domain)) {
        skippedExisting.push(domain);
        continue;
      }

      auditedTotal.push(domain);
      const lead = await auditBusinessWebsite({
        businessName: biz.name,
        websiteUrl: biz.website,
        niche: biz.niche,
        region: biz.region,
        knownEmail: biz.emailFromDirectory,
      });

      if (lead) {
        await d1UpsertWorkflowLead(lead);
        newlyDiscovered.push(lead);
        await appendEngineLog({
          level: 'SUCCESS',
          category: 'AUDIT',
          company: lead.businessName,
          target: lead.contactEmail,
          message: `Found real gap on ${lead.domain} (${lead.gaps[0]?.label}) — Draft queued`,
          detail: lead.primaryGapSummary,
        });
      }
    }

    const allLeads = await d1ListWorkflowLeads(100);
    return NextResponse.json({
      success: true,
      presetId,
      candidatesFound: candidates.length,
      sitesAudited: auditedTotal.length,
      skippedExisting: skippedExisting.length,
      discoveredCount: newlyDiscovered.length,
      discovered: newlyDiscovered,
      leads: allLeads,
      message:
        newlyDiscovered.length > 0
          ? `Scout complete: audited ${auditedTotal.length} live sites, queued ${newlyDiscovered.length} verified business lead(s) with personalized pitches.`
          : `Checked ${auditedTotal.length} sites (${skippedExisting.length} already in D1). Try another city/niche preset or paste a specific website URL.`,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Workflow scout sweep failed';
    await appendEngineLog({
      level: 'ERROR',
      category: 'AUDIT',
      message: 'Workflow scout sweep failed',
      detail: msg,
    });
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
