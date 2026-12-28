'use client';

import React, { useEffect, useState } from 'react';
import { WorkflowLead } from '@/types/job';
import {
  Globe2,
  AlertTriangle,
  CheckCircle2,
  Send,
  Mail,
  Zap,
  Building2,
  RefreshCw,
  Copy,
  Check,
  ExternalLink,
  Search,
  Sparkles,
  Trash2,
  Save,
  ShieldCheck,
} from 'lucide-react';

interface PresetItem {
  id: string;
  label: string;
  niche: string;
  region: string;
}

interface OutreachSectionProps {
  onDispatched?: () => void;
}

export function OutreachSection({ onDispatched }: OutreachSectionProps) {
  const [leads, setLeads] = useState<WorkflowLead[]>([]);
  const [presets, setPresets] = useState<PresetItem[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('lagos-food');
  const [autopilotMode, setAutopilotMode] = useState<string>('ASSISTED');
  const [statusFilter, setStatusFilter] = useState<'DRAFT' | 'SENT' | 'ALL'>('DRAFT');
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isScouting, setIsScouting] = useState<boolean>(false);
  const [scoutMessage, setScoutMessage] = useState<{ text: string; success: boolean } | null>(null);

  // Per-card editable drafts
  const [edits, setEdits] = useState<
    Record<string, { email: string; subject: string; body: string }>
  >({});
  const [busyLeadId, setBusyLeadId] = useState<string | null>(null);
  const [cardFeedback, setCardFeedback] = useState<
    Record<string, { text: string; success: boolean }>
  >({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Single custom URL auditor
  const [showUrlForm, setShowUrlForm] = useState(false);
  const [customUrl, setCustomUrl] = useState('');
  const [customName, setCustomName] = useState('');
  const [customNiche, setCustomNiche] = useState('Food & Hospitality');
  const [customRegion, setCustomRegion] = useState('Lagos, Nigeria');
  const [customEmail, setCustomEmail] = useState('');

  const syncEditsFromLeads = (list: WorkflowLead[]) => {
    setEdits((prev) => {
      const next = { ...prev };
      for (const l of list) {
        if (!next[l.id]) {
          next[l.id] = {
            email: l.contactEmail || '',
            subject: l.pitchSubject || '',
            body: l.pitchBody || '',
          };
        }
      }
      return next;
    });
  };

  const fetchLeads = async () => {
    setIsLoading(true);
    try {
      const res = await fetch('/api/workflow-scout');
      const data = await res.json();
      if (data.success) {
        setLeads(data.leads || []);
        syncEditsFromLeads(data.leads || []);
        if (Array.isArray(data.presets) && data.presets.length > 0) {
          setPresets(data.presets);
        }
        if (data.autopilotMode) setAutopilotMode(data.autopilotMode);
      }
    } catch {
      // Ignore temporary fetch issues
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchLeads();
  }, []);

  const handleRunScout = async () => {
    setIsScouting(true);
    setScoutMessage(null);
    try {
      const res = await fetch('/api/workflow-scout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ presetId: selectedPresetId, limit: 4 }),
      });
      const data = await res.json();
      if (data.success) {
        setLeads(data.leads || []);
        syncEditsFromLeads(data.leads || []);
        setScoutMessage({ text: data.message || 'Scout complete.', success: true });
        if (onDispatched) onDispatched();
      } else {
        setScoutMessage({ text: data.error || 'Scout failed.', success: false });
      }
    } catch (err: unknown) {
      setScoutMessage({
        text: err instanceof Error ? err.message : 'Network error during scout',
        success: false,
      });
    } finally {
      setIsScouting(false);
    }
  };

  const handleAuditCustomUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customUrl.trim()) return;
    setIsScouting(true);
    setScoutMessage(null);
    try {
      const res = await fetch('/api/workflow-scout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customUrl: customUrl.trim(),
          customBusinessName: customName.trim() || undefined,
          customNiche,
          customRegion,
          customEmail: customEmail.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setLeads(data.leads || []);
        syncEditsFromLeads(data.leads || []);
        setScoutMessage({ text: data.message, success: true });
        setCustomUrl('');
        setCustomName('');
        setCustomEmail('');
        setShowUrlForm(false);
      } else {
        setScoutMessage({ text: data.error || 'Audit failed.', success: false });
      }
    } catch (err: unknown) {
      setScoutMessage({
        text: err instanceof Error ? err.message : 'Network error auditing URL',
        success: false,
      });
    } finally {
      setIsScouting(false);
    }
  };

  const runLeadAction = async (
    lead: WorkflowLead,
    action: 'UPDATE_DRAFT' | 'SEND' | 'MARK_SENT' | 'DISMISS'
  ) => {
    setBusyLeadId(lead.id);
    const current = edits[lead.id] || {
      email: lead.contactEmail,
      subject: lead.pitchSubject,
      body: lead.pitchBody,
    };

    try {
      const res = await fetch('/api/workflow-scout/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leadId: lead.id,
          action,
          contactEmail: current.email,
          pitchSubject: current.subject,
          pitchBody: current.body,
        }),
      });
      const data = await res.json();
      if (Array.isArray(data.leads)) {
        setLeads(data.leads);
      }
      setCardFeedback((prev) => ({
        ...prev,
        [lead.id]: {
          text: data.message || data.error || 'Updated',
          success: Boolean(data.success),
        },
      }));
      if (data.success && onDispatched) onDispatched();
    } catch (err: unknown) {
      setCardFeedback((prev) => ({
        ...prev,
        [lead.id]: {
          text: err instanceof Error ? err.message : 'Request failed',
          success: false,
        },
      }));
    } finally {
      setBusyLeadId(null);
    }
  };

  const buildGmailComposeUrl = (email: string, subject: string, body: string) => {
    return `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(
      email
    )}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  };

  const copyText = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const draftCount = leads.filter((l) => l.status === 'DRAFT' || l.status === 'FAILED').length;
  const sentCount = leads.filter((l) => l.status === 'SENT').length;

  const visibleLeads = leads.filter((l) => {
    if (l.status === 'DISMISSED') return false;
    if (statusFilter === 'DRAFT') return l.status === 'DRAFT' || l.status === 'FAILED';
    if (statusFilter === 'SENT') return l.status === 'SENT';
    return true;
  });

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 sm:p-8 mb-8 shadow-xl relative overflow-hidden">
      <div className="absolute top-0 left-1/4 w-80 h-80 bg-emerald-600/5 rounded-full blur-3xl pointer-events-none" />

      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6">
        <div>
          <div className="flex flex-wrap items-center gap-2 mb-1.5">
            <span className="text-xs font-mono font-bold text-emerald-300 bg-emerald-950/60 px-2.5 py-0.5 rounded border border-emerald-700/60 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" />
              WORKFLOW-GAP BUSINESS SCOUT · {autopilotMode === 'AUTO' ? 'FULL AUTO' : 'ASSISTED DRAFT QUEUE'}
            </span>
            <span className="text-xs font-mono text-slate-400">
              • Live Website Audits + Workers AI Human Pitches + Cloudflare D1 Dedup
            </span>
          </div>
          <h2 className="text-xl sm:text-2xl font-extrabold text-white flex items-center gap-2">
            <Globe2 className="w-6 h-6 text-emerald-400" />
            Automated Business Research &amp; Personalized Pitch Queue
          </h2>
          <p className="text-xs sm:text-sm text-slate-300 max-w-3xl mt-1">
            Automatically finds real businesses (OpenStreetMap), audits their live websites for verifiable gaps (manual WhatsApp ordering, missing booking/Paystack checkout, slow mobile pages), verifies public emails via DNS MX, and drafts a short human pitch in your voice.
          </p>
        </div>

        <button
          onClick={() => setShowUrlForm(!showUrlForm)}
          className="inline-flex items-center gap-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition cursor-pointer whitespace-nowrap self-start lg:self-auto"
        >
          <Search className="w-4 h-4 text-cyan-400" />
          {showUrlForm ? 'Close URL Auditor' : 'Audit Specific Business URL'}
        </button>
      </div>

      {/* Automated Discovery Bar */}
      <div className="bg-slate-950 border border-slate-800 rounded-xl p-4 mb-6 flex flex-col md:flex-row items-stretch md:items-center gap-3">
        <div className="flex-1">
          <label className="text-[11px] font-mono text-slate-400 block mb-1">
            AUTOMATED DISCOVERY TARGET (CITY + NICHE)
          </label>
          <select
            value={selectedPresetId}
            onChange={(e) => setSelectedPresetId(e.target.value)}
            className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs sm:text-sm text-white focus:outline-none focus:border-emerald-500"
          >
            {(presets.length > 0
              ? presets
              : [
                  { id: 'lagos-food', label: 'Lagos · Restaurants, Bakeries & Food Brands', niche: '', region: '' },
                  { id: 'lagos-beauty-health', label: 'Lagos · Salons, Spas & Clinics', niche: '', region: '' },
                  { id: 'lagos-auto-schools', label: 'Lagos · Auto Dealerships, Repair & Schools', niche: '', region: '' },
                  { id: 'abuja-smb', label: 'Abuja · Clinics, Hotels, Restaurants & Salons', niche: '', region: '' },
                  { id: 'london-smb', label: 'London (UK) · Independent Salons, Clinics & Restaurants', niche: '', region: '' },
                  { id: 'austin-smb', label: 'Austin (US) · Local Clinics, Auto & Hospitality', niche: '', region: '' },
                ]
            ).map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>

        <button
          onClick={handleRunScout}
          disabled={isScouting}
          className="inline-flex items-center justify-center gap-2 bg-gradient-to-r from-emerald-400 to-cyan-400 hover:from-emerald-300 hover:to-cyan-300 text-slate-950 px-5 py-2.5 rounded-xl text-xs sm:text-sm font-black transition cursor-pointer shadow-lg shadow-emerald-500/15 disabled:opacity-50 md:self-end"
        >
          <RefreshCw className={`w-4 h-4 ${isScouting ? 'animate-spin' : ''}`} />
          {isScouting ? 'Scanning & Auditing Live Sites...' : 'Run Live Business Scout (4 Leads)'}
        </button>
      </div>

      {/* Single Custom Business URL Auditor */}
      {showUrlForm && (
        <form
          onSubmit={handleAuditCustomUrl}
          className="bg-slate-950 p-5 rounded-xl border border-cyan-500/30 mb-6 space-y-3"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Zap className="w-4 h-4 text-cyan-400" />
              Audit Any Specific Business Website Live
            </h3>
            <span className="text-xs text-slate-400">
              Checks real HTML/speed/booking gaps &amp; drafts a tailored human pitch
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="lg:col-span-2">
              <label className="text-xs text-slate-400 block mb-1">Business Website URL *</label>
              <input
                type="text"
                placeholder="https://examplebusiness.com"
                value={customUrl}
                onChange={(e) => setCustomUrl(e.target.value)}
                required
                className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-500"
              />
            </div>
            <div>
              <label className="text-xs text-slate-400 block mb-1">Business Name (Optional)</label>
              <input
                type="text"
                placeholder="e.g. Glow Studio Lagos"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-500"
              />
            </div>
            <div>
              <label className="text-xs text-slate-400 block mb-1">Niche</label>
              <select
                value={customNiche}
                onChange={(e) => setCustomNiche(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white"
              >
                <option value="Food & Hospitality">Food / Restaurant / Bakery</option>
                <option value="Beauty & Healthcare">Salon / Spa / Clinic</option>
                <option value="Automotive & Dealership">Auto Dealership / Repair</option>
                <option value="Education & Schools">School / Academy</option>
                <option value="E-Commerce & Retail">Skincare / Retail Store</option>
              </select>
            </div>
            <div>
              <label className="text-xs text-slate-400 block mb-1">Email Override (Optional)</label>
              <input
                type="email"
                placeholder="Auto-extracted from site"
                value={customEmail}
                onChange={(e) => setCustomEmail(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white font-mono"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <input
              type="text"
              placeholder="Region (e.g. Lagos, Nigeria or London, UK)"
              value={customRegion}
              onChange={(e) => setCustomRegion(e.target.value)}
              className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-200 w-64"
            />
            <button
              type="submit"
              disabled={isScouting}
              className="px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-black text-xs cursor-pointer disabled:opacity-50"
            >
              {isScouting ? 'Auditing...' : 'Audit Website & Draft Pitch'}
            </button>
          </div>
        </form>
      )}

      {scoutMessage && (
        <div
          className={`mb-5 p-3.5 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
            scoutMessage.success
              ? 'bg-emerald-950/60 border-emerald-600/50 text-emerald-200'
              : 'bg-rose-950/60 border-rose-600/50 text-rose-200'
          }`}
        >
          {scoutMessage.success ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-rose-400 flex-shrink-0" />
          )}
          <span>{scoutMessage.text}</span>
        </div>
      )}

      {/* Queue Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5 border-b border-slate-800 pb-3">
        <div className="flex gap-2">
          <button
            onClick={() => setStatusFilter('DRAFT')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
              statusFilter === 'DRAFT'
                ? 'bg-emerald-400 text-slate-950'
                : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            }`}
          >
            Ready to Review &amp; Send ({draftCount})
          </button>
          <button
            onClick={() => setStatusFilter('SENT')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
              statusFilter === 'SENT'
                ? 'bg-cyan-400 text-slate-950'
                : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            }`}
          >
            Sent &amp; Locked ({sentCount})
          </button>
          <button
            onClick={() => setStatusFilter('ALL')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
              statusFilter === 'ALL'
                ? 'bg-white text-slate-950'
                : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            }`}
          >
            All Active ({draftCount + sentCount})
          </button>
        </div>

        <span className="text-[11px] font-mono text-slate-400">
          3-Day Assisted Mode: Click &ldquo;Open in Gmail&rdquo; to send from your real inbox in 1 click, then click &ldquo;Mark Sent&rdquo;.
        </span>
      </div>

      {/* Empty State */}
      {!isLoading && visibleLeads.length === 0 && (
        <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-8 text-center space-y-2">
          <div className="text-sm font-bold text-white">
            {statusFilter === 'DRAFT'
              ? 'No pending business drafts yet — click "Run Live Business Scout" above.'
              : 'No leads in this view yet.'}
          </div>
          <p className="text-xs text-slate-400 max-w-lg mx-auto">
            The Cloudflare Cron Trigger also runs automatically 3x/day (09:00, 13:00, 17:00 WAT) to discover new businesses, audit their live sites, and queue personalized drafts here in Cloudflare D1.
          </p>
        </div>
      )}

      {/* Lead Cards */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        {visibleLeads.map((lead) => {
          const edit = edits[lead.id] || {
            email: lead.contactEmail,
            subject: lead.pitchSubject,
            body: lead.pitchBody,
          };
          const busy = busyLeadId === lead.id;
          const fb = cardFeedback[lead.id];
          const gmailUrl = buildGmailComposeUrl(edit.email, edit.subject, edit.body);

          return (
            <div
              key={lead.id}
              className="bg-slate-950 border border-slate-800 hover:border-slate-700 rounded-xl p-5 flex flex-col justify-between gap-4 shadow-md"
            >
              <div className="space-y-3">
                {/* Top Row */}
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5 mb-1">
                      <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-cyan-500/10 text-cyan-300 border border-cyan-500/30">
                        {lead.niche} · {lead.region}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${
                          lead.pitchSource === 'WORKERS_AI'
                            ? 'bg-purple-500/10 text-purple-300 border-purple-500/30'
                            : 'bg-slate-800 text-slate-300 border-slate-700'
                        }`}
                      >
                        {lead.pitchSource === 'WORKERS_AI' ? 'Workers AI Humanized' : 'Grounded Draft'}
                      </span>
                      {lead.mxVerified && (
                        <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-emerald-500/10 text-emerald-300 border border-emerald-500/30 inline-flex items-center gap-1">
                          <ShieldCheck className="w-3 h-3" /> MX Verified
                        </span>
                      )}
                    </div>

                    <h3 className="text-base font-bold text-white flex items-center gap-2">
                      <Building2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                      <span>{lead.businessName}</span>
                    </h3>
                    <a
                      href={lead.websiteUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs font-mono text-cyan-400 hover:underline inline-flex items-center gap-1 mt-0.5"
                    >
                      {lead.websiteUrl}
                      <ExternalLink className="w-3 h-3" />
                      {lead.responseTimeMs ? (
                        <span className="text-slate-500 ml-1">({lead.responseTimeMs}ms)</span>
                      ) : null}
                    </a>
                  </div>

                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-mono font-black uppercase ${
                      lead.status === 'SENT'
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                        : lead.status === 'FAILED'
                        ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                        : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                    }`}
                  >
                    {lead.status}
                  </span>
                </div>

                {/* Real Verified Website Gaps */}
                <div className="bg-amber-950/25 border border-amber-800/40 rounded-lg p-3 space-y-1.5">
                  <div className="text-[11px] font-bold text-amber-300 uppercase tracking-wide">
                    Verified Live Website Gap(s) Found:
                  </div>
                  {lead.gaps.slice(0, 3).map((g, idx) => (
                    <div key={idx} className="text-xs text-slate-200 leading-snug">
                      <span className="font-bold text-amber-200">• {g.label}:</span>{' '}
                      <span className="text-slate-300">{g.evidence}</span>
                    </div>
                  ))}
                  <div className="text-[11px] text-emerald-300 pt-1 border-t border-amber-900/40">
                    Matched Demo: <strong>{lead.matchedRepoName}</strong>
                  </div>
                </div>

                {/* Editable Recipient, Subject & Human Pitch */}
                <div className="space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label className="text-[10px] font-mono text-slate-400 block mb-0.5">
                        VERIFIED CONTACT EMAIL
                      </label>
                      <input
                        type="email"
                        value={edit.email}
                        onChange={(e) =>
                          setEdits((p) => ({
                            ...p,
                            [lead.id]: { ...edit, email: e.target.value },
                          }))
                        }
                        className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-emerald-300"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-mono text-slate-400 block mb-0.5">
                        SUBJECT LINE
                      </label>
                      <input
                        type="text"
                        value={edit.subject}
                        onChange={(e) =>
                          setEdits((p) => ({
                            ...p,
                            [lead.id]: { ...edit, subject: e.target.value },
                          }))
                        }
                        className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white"
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-0.5">
                      <label className="text-[10px] font-mono text-slate-400">
                        PERSONALIZED PITCH (EDITABLE)
                      </label>
                      <button
                        type="button"
                        onClick={() => copyText(edit.body, lead.id)}
                        className="text-[11px] text-cyan-400 hover:text-white inline-flex items-center gap-1 cursor-pointer"
                      >
                        {copiedId === lead.id ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-400" /> Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" /> Copy Body
                          </>
                        )}
                      </button>
                    </div>
                    <textarea
                      rows={6}
                      value={edit.body}
                      onChange={(e) =>
                        setEdits((p) => ({
                          ...p,
                          [lead.id]: { ...edit, body: e.target.value },
                        }))
                      }
                      className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 text-xs text-slate-200 leading-relaxed focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>
              </div>

              {/* Footer Actions */}
              <div className="space-y-2 pt-2 border-t border-slate-800">
                {fb && (
                  <div
                    className={`text-xs p-2 rounded-lg font-medium ${
                      fb.success
                        ? 'bg-emerald-950/70 text-emerald-300 border border-emerald-700/50'
                        : 'bg-rose-950/70 text-rose-300 border border-rose-700/50'
                    }`}
                  >
                    {fb.text}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => runLeadAction(lead, 'UPDATE_DRAFT')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" /> Save
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => runLeadAction(lead, 'DISMISS')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-rose-950 text-slate-400 hover:text-rose-300 text-xs font-semibold cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Dismiss
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={gmailUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gradient-to-r from-emerald-400 to-cyan-400 hover:from-emerald-300 hover:to-cyan-300 text-slate-950 text-xs font-black transition cursor-pointer"
                    >
                      <Mail className="w-3.5 h-3.5" />
                      Open in Gmail
                    </a>

                    {lead.status !== 'SENT' && (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => runLeadAction(lead, 'MARK_SENT')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-950 hover:bg-emerald-900 text-emerald-300 border border-emerald-700/60 text-xs font-bold cursor-pointer disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" /> Mark Sent
                        </button>

                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => runLeadAction(lead, 'SEND')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-cyan-700/50 text-xs font-bold cursor-pointer disabled:opacity-50"
                        >
                          <Send className="w-3.5 h-3.5" />
                          {busy ? 'Sending...' : 'API Send'}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
