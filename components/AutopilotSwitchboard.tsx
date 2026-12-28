'use client';

import React, { useState, useEffect } from 'react';
import {
  Zap,
  Briefcase,
  Globe2,
  Send,
  RefreshCw,
  Flame,
  Database,
} from 'lucide-react';
import { QuotaStatus } from '@/lib/quota-tracker';

interface AutopilotSwitchboardProps {
  totalJobsScanned: number;
  totalApplied: number;
  jobAppCount?: number;
  outreachCount?: number;
  onRunCycleNow: () => void;
  isRunningCycle: boolean;
  onOpenOutbox: () => void;
  onOpenWarRoom: () => void;
}

export function AutopilotSwitchboard({
  totalJobsScanned,
  totalApplied,
  jobAppCount = 0,
  outreachCount = 0,
  onRunCycleNow,
  isRunningCycle,
  onOpenOutbox,
  onOpenWarRoom,
}: AutopilotSwitchboardProps) {
  const [quota, setQuota] = useState<QuotaStatus | null>(null);
  const [autopilotMode, setAutopilotMode] = useState<string>('ASSISTED');
  const [d1Connected, setD1Connected] = useState<boolean>(false);

  const fetchQuota = async () => {
    try {
      const res = await fetch('/api/quota/status');
      if (res.ok) {
        const data = await res.json();
        if (data.quota) setQuota(data.quota);
        if (data.autopilotMode) setAutopilotMode(data.autopilotMode);
        setD1Connected(Boolean(data.d1Connected));
      }
    } catch {
      // Ignore network errors
    }
  };

  useEffect(() => {
    fetchQuota();
    const interval = setInterval(fetchQuota, 30000);
    return () => clearInterval(interval);
  }, [totalApplied]);

  const handleManualSweep = () => {
    onRunCycleNow();
    setTimeout(fetchQuota, 3000);
  };

  return (
    <div className="bg-gradient-to-r from-slate-900 via-slate-900 to-indigo-950/80 border-2 border-cyan-500/30 rounded-2xl p-5 sm:p-6 mb-8 shadow-2xl relative overflow-hidden">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-800">
        <div>
          <div className="flex flex-wrap items-center gap-2 mb-1">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded text-xs font-mono font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/40">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              CLOUDFLARE CRON ARMED (3x/DAY · 09:00, 13:00, 17:00 WAT)
            </span>
            <span className="inline-flex items-center gap-1 text-xs font-mono text-cyan-300 bg-cyan-950/60 px-2 py-0.5 rounded border border-cyan-800/60">
              <Database className="w-3 h-3" />
              {d1Connected ? 'Cloudflare D1 Live' : 'Local Mode'}
            </span>
            <span className="text-xs font-mono text-amber-300">
              • Mode: {autopilotMode === 'AUTO' ? 'FULL AUTO' : 'ASSISTED (3-Day Review Queue)'}
            </span>
          </div>
          <h2 className="text-lg sm:text-xl font-black text-white flex items-center gap-2">
            <Zap className="w-5 h-5 text-cyan-400" />
            Dual-Track Income Engine (Workflow-Gap SMBs + Remote Dev Jobs)
          </h2>
          <p className="text-xs sm:text-sm text-slate-300 max-w-2xl mt-0.5">
            Track A scouts real businesses with verifiable website gaps and drafts short human pitches in your voice. Track B filters honest remote engineering roles matching your real 5 stacks.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={onOpenWarRoom}
            className="inline-flex items-center gap-1.5 bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 px-3.5 py-2 rounded-xl text-xs font-black transition cursor-pointer shadow-md"
          >
            <Flame className="w-3.5 h-3.5" />
            Sprint Plan
          </button>

          <button
            onClick={onOpenOutbox}
            className="inline-flex items-center gap-1.5 bg-emerald-950/70 hover:bg-emerald-900/80 text-emerald-300 border border-emerald-700/60 px-3.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer"
          >
            <Send className="w-3.5 h-3.5 text-emerald-400" />
            Outbox &amp; Logs ({totalApplied})
          </button>

          <button
            onClick={handleManualSweep}
            disabled={isRunningCycle || (quota?.isHardCapped ?? false)}
            className="inline-flex items-center gap-1.5 bg-gradient-to-r from-cyan-400 to-blue-500 hover:from-cyan-300 hover:to-blue-400 text-slate-950 px-4 py-2 rounded-xl text-xs font-black transition cursor-pointer shadow-lg shadow-cyan-500/20 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRunningCycle ? 'animate-spin' : ''}`} />
            {isRunningCycle ? 'Running Job Sweep...' : 'Run Job Sweep Now'}
          </button>
        </div>
      </div>

      <div className="my-4 p-3 bg-slate-950/90 border border-slate-800 rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
        <div className="flex items-center gap-2.5">
          <span className="w-2.5 h-2.5 rounded-full bg-cyan-400 animate-pulse" />
          <span className="text-slate-300 font-bold">DAILY DELIVERABILITY GUARD:</span>
          <span className="text-cyan-300 font-black">
            {quota?.totalSent ?? 0} / 15 SAFE DAILY CAP
          </span>
        </div>

        <div className="flex items-center gap-3.5 text-[11px]">
          <span className="text-slate-400">
            Job Apps: <strong className="text-emerald-400">{jobAppCount}</strong> ({quota?.jobAppCount ?? 0} today)
          </span>
          <span className="text-slate-700">•</span>
          <span className="text-slate-400">
            Business Outreach: <strong className="text-purple-400">{outreachCount}</strong> ({quota?.outreachCount ?? 0} today)
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
        <div className="p-4 rounded-xl border bg-slate-950/80 border-emerald-500/40">
          <div className="flex items-center gap-2 mb-2">
            <div className="p-2 bg-emerald-500/10 border border-emerald-500/20 rounded-lg text-emerald-400">
              <Globe2 className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">
                Track A: Automated Business Workflow-Gap Scout
              </h3>
              <span className="text-[11px] font-mono text-emerald-300">
                Fastest Cash Path · Real Site Audits + Workers AI Human Pitches
              </span>
            </div>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Discovers real SMBs (food brands, salons, clinics, auto shops, UK/US SMBs), audits live websites for manual WhatsApp/booking/checkout gaps, and queues personalized emails ready to send in 1 click.
          </p>
        </div>

        <div className="p-4 rounded-xl border bg-slate-950/80 border-cyan-500/40">
          <div className="flex items-center gap-2 mb-2">
            <div className="p-2 bg-cyan-500/10 border border-cyan-500/20 rounded-lg text-cyan-400">
              <Briefcase className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">
                Track B: Cleaned Remote Engineering Scout
              </h3>
              <span className="text-[11px] font-mono text-cyan-300">
                {totalJobsScanned} Filtered Dev Roles (Closed/Sales/Mismatched Removed)
              </span>
            </div>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Scores strictly against TypeScript, Next.js, React, Node/Express, Python/FastAPI, Supabase, and Cloudflare Workers — with short, honest cover letters that match your real GitHub code.
          </p>
        </div>
      </div>
    </div>
  );
}
