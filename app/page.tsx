'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { RemoteJob, ScanResult, CandidateProfile, ApplicationRecord, EngineLogEvent, StorageHealth } from '@/types/job';
import { DEFAULT_CANDIDATE } from '@/lib/profile';
import { CandidateHeader } from '@/components/CandidateHeader';
import { JobCard } from '@/components/JobCard';
import { ApplyModal } from '@/components/ApplyModal';
import { EmailDigestModal } from '@/components/EmailDigestModal';
import { OutboxDrawer } from '@/components/OutboxDrawer';
import { SprintWarRoom } from '@/components/SprintWarRoom';
import { OutreachSection } from '@/components/OutreachSection';
import { AutopilotSwitchboard } from '@/components/AutopilotSwitchboard';
import { MasterCatalogueModal } from '@/components/MasterCatalogueModal';
import {
  Search,
  RefreshCw,
  Mail,
  Briefcase,
  AlertCircle,
  Send,
  ShieldCheck,
  Flame,
  Globe2,
  Award,
  Zap,
  CheckCircle2,
  EyeOff,
  Eye,
  CheckCheck,
  Clock,
  Radio,
} from 'lucide-react';

export default function Home() {
  const [candidate, setCandidate] = useState<CandidateProfile>(DEFAULT_CANDIDATE);
  const [jobs, setJobs] = useState<RemoteJob[]>([]);
  const [stats, setStats] = useState<ScanResult['stats']>({
    urgentCount: 0,
    highMatchCount: 0,
    averageScore: 0,
    directEmailCount: 0,
    safeCount: 0,
    suspiciousFilteredCount: 0,
  });
  const [applications, setApplications] = useState<ApplicationRecord[]>([]);
  const [engineLogs, setEngineLogs] = useState<EngineLogEvent[]>([]);
  const [storageHealth, setStorageHealth] = useState<StorageHealth | null>(null);
  const [outboxInitialTab, setOutboxInitialTab] = useState<'ALL' | 'SENT' | 'FORM_REMINDER' | 'FAILED' | 'LOGS'>('ALL');
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedFilter, setSelectedFilter] = useState<'all' | 'stretch' | 'night' | 'ransica' | 'hn' | 'direct_email' | 'german' | 'gulf' | 'translated' | 'godseye' | 'urgent' | 'top' | 'nextjs' | 'python'>('all');
  const [hideApplied, setHideApplied] = useState(false);
  const [activeApplyJob, setActiveApplyJob] = useState<RemoteJob | null>(null);
  const [activeMode, setActiveMode] = useState<'jobs' | 'outreach'>('outreach');
  const [isEmailModalOpen, setIsEmailModalOpen] = useState(false);
  const [isOutboxOpen, setIsOutboxOpen] = useState(false);
  const [isWarRoomOpen, setIsWarRoomOpen] = useState(false);
  const [isCatalogueOpen, setIsCatalogueOpen] = useState(false);
  const [isAutoApplying, setIsAutoApplying] = useState(false);
  const [autoApplyFeedback, setAutoApplyFeedback] = useState<{
    success: boolean;
    message: string;
    mode?: string;
    recipient?: string;
    cvAttached?: string;
    details?: string[];
  } | null>(null);

  const triggerAutoApply = async (isTest: boolean) => {
    setIsAutoApplying(true);
    setAutoApplyFeedback(null);
    try {
      const payload = {
        test: isTest,
        recipient: isTest ? candidate.email : undefined,
        limit: 20,
        outreach: true,
        outreachLimit: 5,
        clientHistory: applications,
      };

      const res = await fetch('/api/auto-apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();

      if (data.success) {
        const mergedApps: ApplicationRecord[] = data.applications || applications;
        setApplications(mergedApps);
        if (Array.isArray(data.logs)) setEngineLogs(data.logs);
        if (data.storageHealth) setStorageHealth(data.storageHealth);
        try {
          localStorage.setItem('remote_job_hunter_outbox', JSON.stringify(mergedApps));
        } catch {}

        const jobCount = data.jobAppsDispatched ?? 0;
        const formCount = data.formRemindersCreated ?? 0;
        const failCount = data.failedCount ?? 0;

        setAutoApplyFeedback({
          success: failCount === 0 || jobCount > 0 || formCount > 0,
          message: data.message || 'Sweep completed.',
          mode: data.mode,
          recipient: isTest
            ? candidate.email
            : `${jobCount} verified email(s) · ${formCount} Form Reminder(s) · ${failCount} blocked/failed`,
          cvAttached: data.cvAttached || (data.dispatchedJobs && data.dispatchedJobs[0]?.cvAttached) || 'Tailored PDF CV',
          details: data.notes || (data.record ? [data.record.subject] : []),
        });
      } else {
        if (Array.isArray(data.logs)) setEngineLogs(data.logs);
        setAutoApplyFeedback({
          success: false,
          message: data.error || 'Failed to execute auto-application cycle.',
        });
      }
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : 'Network error during auto-apply';
      setAutoApplyFeedback({
        success: false,
        message: errorMsg,
      });
    } finally {
      setIsAutoApplying(false);
    }
  };

  const fetchJobs = async () => {
    setIsLoading(true);
    try {
      // 1. Read persistent outbox from localStorage
      let cachedHistory: ApplicationRecord[] = [];
      try {
        const stored = localStorage.getItem('remote_job_hunter_outbox');
        if (stored) {
          const parsed = JSON.parse(stored);
          if (Array.isArray(parsed)) {
            cachedHistory = parsed;
            setApplications(parsed);
          }
        }
      } catch {}

      // 2. Fetch fresh jobs & sync outbox with server
      const [jobsRes, historyRes] = await Promise.all([
        fetch('/api/jobs/search'),
        fetch('/api/apply/history', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clientHistory: cachedHistory }),
        }),
      ]);

      const jobsData = await jobsRes.json();
      const historyData = await historyRes.json();

      if (jobsData.success) {
        setJobs(jobsData.matchedJobs || []);
        setStats(jobsData.stats || {
          urgentCount: 0,
          highMatchCount: 0,
          averageScore: 0,
          directEmailCount: 0,
          safeCount: 0,
          suspiciousFilteredCount: 0,
        });
        if (jobsData.candidate) {
          setCandidate(jobsData.candidate);
        }
      }

      if (historyData.success && Array.isArray(historyData.applications)) {
        setApplications(historyData.applications);
        if (Array.isArray(historyData.logs)) setEngineLogs(historyData.logs);
        if (historyData.storageHealth) setStorageHealth(historyData.storageHealth);
        try {
          localStorage.setItem('remote_job_hunter_outbox', JSON.stringify(historyData.applications));
        } catch {}
      }
    } catch (err) {
      console.error('Failed to load jobs or application history:', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchJobs();
    // Background polling: automatically checks feeds every 30 minutes while dashboard is open
    const interval = setInterval(() => {
      fetchJobs();
    }, 30 * 60 * 1000);
    return () => clearInterval(interval);
  }, []);

  const appliedJobIds = useMemo(() => {
    return new Set(
      applications
        .filter((a) => a.status === 'SENT' || a.status === 'FORM_REMINDER' || a.status === 'PORTAL')
        .map((a) => a.jobId)
    );
  }, [applications]);

  const formReminderCount = useMemo(
    () => applications.filter((a) => a.status === 'FORM_REMINDER').length,
    [applications]
  );
  const failedDispatchCount = useMemo(
    () => applications.filter((a) => a.status === 'FAILED').length,
    [applications]
  );
  const verifiedSentCount = useMemo(
    () => applications.filter((a) => a.status === 'SENT').length,
    [applications]
  );

  const openOutboxTab = (tab: 'ALL' | 'SENT' | 'FORM_REMINDER' | 'FAILED' | 'LOGS') => {
    setOutboxInitialTab(tab);
    setIsOutboxOpen(true);
  };

  const handleApplicationDispatched = async (_jobId: string) => {
    try {
      const res = await fetch('/api/apply/history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientHistory: applications }),
      });
      const data = await res.json();
      if (data.success && Array.isArray(data.applications)) {
        setApplications(data.applications);
        if (Array.isArray(data.logs)) setEngineLogs(data.logs);
        if (data.storageHealth) setStorageHealth(data.storageHealth);
        try {
          localStorage.setItem('remote_job_hunter_outbox', JSON.stringify(data.applications));
        } catch {}
      }
    } catch {}
  };

  const jobAppCount = useMemo(
    () => applications.filter(a => a.type !== 'OUTREACH').length,
    [applications]
  );
  const outreachCount = useMemo(
    () => applications.filter(a => a.type === 'OUTREACH').length,
    [applications]
  );

  const filteredJobs = useMemo(() => {
    return jobs.filter((job) => {
      // Hide applied filter toggle
      if (hideApplied && appliedJobIds.has(job.id)) {
        return false;
      }

      // Search text query
      const matchSearch =
        !searchQuery ||
        job.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
        job.company.toLowerCase().includes(searchQuery.toLowerCase()) ||
        job.tags.some((t) => t.toLowerCase().includes(searchQuery.toLowerCase())) ||
        job.synergyStack.some((s) => s.toLowerCase().includes(searchQuery.toLowerCase()));

      if (!matchSearch) return false;

      // Filter category
      if (selectedFilter === 'stretch') return job.opportunityTier === 'STRETCH_OPPORTUNITY' || (job.matchScore >= 55 && job.matchScore < 78);
      if (selectedFilter === 'night') return !!job.isNightShift;
      if (selectedFilter === 'ransica') return job.source === 'Ransica';
      if (selectedFilter === 'hn') return job.source === 'HackerNews';
      if (selectedFilter === 'direct_email') return job.instructions?.hasDirectEmail;
      if (selectedFilter === 'german') {
        return (
          job.translation?.detectedLanguage === 'German (Deutsch)' ||
          /germany|deutschland|berlin|munich|münchen|frankfurt|hamburg|cologne|köln|dach|austria|switzerland/i.test(job.location)
        );
      }
      if (selectedFilter === 'gulf') {
        return (
          /kuwait|uae|united arab emirates|dubai|abu dhabi|saudi|riyadh|jeddah|qatar|doha|bahrain|manama|oman|muscat|gulf/i.test(job.location) ||
          /kuwait|dubai/i.test(job.title.toLowerCase())
        );
      }
      if (selectedFilter === 'translated') return job.translation?.isTranslated;
      if (selectedFilter === 'godseye') {
        const text = `${job.title} ${job.tags.join(' ')} ${job.synergyStack.join(' ')} ${job.description}`.toLowerCase();
        return text.includes('ai') || text.includes('machine learning') || text.includes('python') || text.includes('vision') || text.includes('quant') || text.includes('trading') || text.includes('stream') || text.includes('systems') || text.includes('fastapi');
      }
      if (selectedFilter === 'urgent') return job.urgent;
      if (selectedFilter === 'top') return job.matchScore >= 88;
      if (selectedFilter === 'nextjs') {
        const text = `${job.title} ${job.tags.join(' ')} ${job.synergyStack.join(' ')}`.toLowerCase();
        return text.includes('next') || text.includes('react') || text.includes('typescript');
      }
      if (selectedFilter === 'python') {
        const text = `${job.title} ${job.tags.join(' ')} ${job.synergyStack.join(' ')}`.toLowerCase();
        return text.includes('python') || text.includes('fastapi') || text.includes('django');
      }

      return true;
    });
  }, [jobs, searchQuery, selectedFilter, hideApplied, appliedJobIds]);

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 py-8 px-4 sm:px-6 lg:px-8 font-sans selection:bg-cyan-500 selection:text-slate-950">
      <div className="max-w-7xl mx-auto">
        
        {/* Candidate Profile Dossier Header */}
        <CandidateHeader candidate={candidate} onRefreshProfile={fetchJobs} />

        {/* Autonomous Autopilot Switchboard */}
        <AutopilotSwitchboard
          totalJobsScanned={jobs.length}
          totalApplied={applications.length}
          jobAppCount={jobAppCount}
          outreachCount={outreachCount}
          isRunningCycle={isAutoApplying}
          onRunCycleNow={() => triggerAutoApply(false)}
          onOpenOutbox={() => setIsOutboxOpen(true)}
          onOpenWarRoom={() => setIsWarRoomOpen(true)}
        />

        {/* Live Feedback Toast/Banner */}
        {autoApplyFeedback && (
          <div className={`mt-0 mb-6 p-4 rounded-xl border text-xs sm:text-sm ${
            autoApplyFeedback.success
              ? 'bg-emerald-950/70 border-emerald-500/50 text-emerald-200'
              : 'bg-rose-950/70 border-rose-500/50 text-rose-200'
          }`}>
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-1">
                <div className="font-bold flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  {autoApplyFeedback.message}
                </div>
                {autoApplyFeedback.recipient && (
                  <div className="text-slate-300 text-xs">
                    Target: <span className="font-mono text-cyan-300">{autoApplyFeedback.recipient}</span> · Attached CV: <span className="font-mono text-amber-300">{autoApplyFeedback.cvAttached}</span>
                  </div>
                )}
                {autoApplyFeedback.details && autoApplyFeedback.details.length > 0 && (
                  <div className="text-xs text-slate-400 mt-2 space-y-0.5">
                    {autoApplyFeedback.details.map((d, i) => (
                      <div key={i}>• {d}</div>
                    ))}
                  </div>
                )}
              </div>
              <button
                onClick={() => setIsOutboxOpen(true)}
                className="text-xs underline text-cyan-400 hover:text-cyan-300 cursor-pointer font-bold whitespace-nowrap"
              >
                View in Outbox →
              </button>
            </div>
          </div>
        )}

        {/* Dual-Engine Mode Switcher */}
        <div className="flex flex-wrap items-center gap-3 mb-6">
          <button
            onClick={() => setActiveMode('outreach')}
            className={`flex items-center gap-2 px-5 py-3 rounded-xl text-xs sm:text-sm font-extrabold transition cursor-pointer shadow-md ${
              activeMode === 'outreach'
                ? 'bg-gradient-to-r from-emerald-400 to-cyan-400 text-slate-950 shadow-emerald-500/20'
                : 'bg-slate-900 border border-slate-800 text-slate-400 hover:text-white'
            }`}
          >
            <Globe2 className="w-4 h-4" />
            <span>Track A: Workflow-Gap Business Scout (Fast Cash)</span>
            <span className="px-1.5 py-0.5 rounded text-[10px] bg-emerald-950 text-emerald-300 border border-emerald-800 font-mono">
              D1 LIVE
            </span>
          </button>

          <button
            onClick={() => setActiveMode('jobs')}
            className={`flex items-center gap-2 px-5 py-3 rounded-xl text-xs sm:text-sm font-extrabold transition cursor-pointer shadow-md ${
              activeMode === 'jobs'
                ? 'bg-cyan-500 text-slate-950 shadow-cyan-500/20'
                : 'bg-slate-900 border border-slate-800 text-slate-400 hover:text-white'
            }`}
          >
            <Briefcase className="w-4 h-4" />
            <span>Track B: Cleaned Remote Dev Jobs ({jobs.length} Matched)</span>
            {jobAppCount > 0 && (
              <span className="px-2 py-0.5 rounded text-[10px] bg-cyan-950 text-cyan-200 border border-cyan-700 font-mono">
                {jobAppCount} Logged
              </span>
            )}
          </button>
        </div>

        {/* Mode: Proactive Problem-Solver Outreach */}
        {activeMode === 'outreach' && (
          <OutreachSection onDispatched={fetchJobs} />
        )}

        {/* Mode: Inbound Job Hunter */}
        {activeMode === 'jobs' && (
          <>
        {/* Action & Stats Control Bar */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 mb-8 shadow-lg">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-5">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <span className="text-xs font-mono font-bold text-emerald-400 bg-emerald-950/60 px-2.5 py-0.5 rounded border border-emerald-800/60 flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Scam Shield Active ({stats.safeCount} Verified Safe · {stats.suspiciousFilteredCount} Filtered)
                </span>
              </div>
              <h2 className="text-xl font-extrabold text-white flex items-center gap-2">
                <Briefcase className="w-5 h-5 text-cyan-400" />
                Worldwide Autonomous Job Engine &amp; Scam Shield
              </h2>
              <p className="text-xs sm:text-sm text-slate-400">
                Scans HN Founders, RemoteOK, Arbeitnow, Jobicy &amp; Remotive. Translates foreign listings, customizes ATS CVs, and auto-dispatches.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                onClick={() => setIsWarRoomOpen(true)}
                className="inline-flex items-center gap-2 bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-extrabold transition cursor-pointer shadow-md shadow-amber-500/10"
              >
                <Flame className="w-4 h-4" />
                30-Day Sprint War Room
              </button>

              <button
                onClick={() => setIsCatalogueOpen(true)}
                className="inline-flex items-center gap-2 bg-cyan-950/70 hover:bg-cyan-900/80 text-cyan-300 border border-cyan-800/80 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition cursor-pointer"
              >
                <Briefcase className="w-4 h-4 text-cyan-400" />
                Catalogue ({jobs.length})
              </button>

              <button
                onClick={() => setIsOutboxOpen(true)}
                className="inline-flex items-center gap-2 bg-emerald-950/60 hover:bg-emerald-900/60 text-emerald-300 border border-emerald-800/80 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition cursor-pointer"
              >
                <Send className="w-4 h-4 text-emerald-400" />
                Outbox ({applications.length})
              </button>

              <button
                onClick={() => setIsEmailModalOpen(true)}
                className="inline-flex items-center gap-2 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition cursor-pointer"
              >
                <Mail className="w-4 h-4 text-cyan-400" />
                Daily Alert
              </button>

              <button
                onClick={fetchJobs}
                disabled={isLoading}
                className="inline-flex items-center gap-2 bg-gradient-to-r from-cyan-500 to-blue-500 hover:from-cyan-400 hover:to-blue-400 disabled:opacity-50 text-slate-950 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition cursor-pointer shadow-md shadow-cyan-500/10"
              >
                <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
                {isLoading ? 'Scanning...' : 'Scan Now'}
              </button>
            </div>
          </div>

          {/* Quick Metrics */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-4 border-t border-slate-800">
            <div className="bg-slate-950/70 p-3 rounded-xl border border-slate-800/80">
              <div className="text-xs text-slate-400">Total Scanned</div>
              <div className="text-xl font-bold font-mono text-white mt-0.5">{jobs.length}</div>
            </div>
            <div className="bg-slate-950/70 p-3 rounded-xl border border-slate-800/80">
              <div className="text-xs text-slate-400">Direct Recruiter Emails</div>
              <div className="text-xl font-bold font-mono text-emerald-400 mt-0.5">{stats.directEmailCount ?? 0}</div>
            </div>
            <div className="bg-slate-950/70 p-3 rounded-xl border border-slate-800/80">
              <div className="text-xs text-slate-400">High Match (&ge;85%)</div>
              <div className="text-xl font-bold font-mono text-cyan-400 mt-0.5">{stats.highMatchCount}</div>
            </div>
            <div className="bg-slate-950/70 p-3 rounded-xl border border-slate-800/80">
              <div className="text-xs text-slate-400">Scam Shield Verified</div>
              <div className="text-xl font-bold font-mono text-emerald-300 mt-0.5">{stats.safeCount} Safe</div>
            </div>
            <div className="bg-slate-950/70 p-3 rounded-xl border border-slate-800/80 col-span-2 sm:col-span-1">
              <div className="text-xs text-slate-400">Total Dispatched</div>
              <div className="text-xl font-bold font-mono text-amber-400 mt-0.5 flex items-baseline gap-1.5">
                <span>{applications.length}</span>
                <span className="text-[10px] text-slate-400 font-normal">
                  ({jobAppCount} apps · {outreachCount} outreach)
                </span>
              </div>
            </div>
          </div>

          {/* Search & Filter Strip */}
          <div className="mt-5 pt-4 border-t border-slate-800 flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by title, company, or stack (e.g. Next.js, Python, PostgreSQL, WebSockets)..."
                className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-10 pr-4 py-2.5 text-xs sm:text-sm text-white focus:outline-none focus:border-cyan-400 transition"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: 'all', label: 'All Matches' },
                { id: 'stretch', label: '🚀 Stretch Opportunities (55–77%)' },
                { id: 'night', label: '🌙 Night / US-Hours Shift' },
                { id: 'ransica', label: '🌍 Ransica Global' },
                { id: 'german', label: '🇩🇪 German / DACH Market' },
                { id: 'gulf', label: '🇰🇼 Kuwait & Gulf Remote' },
                { id: 'hn', label: '🔥 HN Founder Posts' },
                { id: 'direct_email', label: '✉️ Direct Recruiter Email' },
                { id: 'godseye', label: "👁️ GOD'S EYE / Quant" },
                { id: 'translated', label: '🌐 Translated Non-English' },
                { id: 'urgent', label: 'Urgent ⚡' },
                { id: 'top', label: 'Top Fit (90%+)' },
                { id: 'nextjs', label: 'Next.js / React' },
                { id: 'python', label: 'Python / FastAPI' },
              ].map((f) => (
                <button
                  key={f.id}
                  onClick={() => setSelectedFilter(f.id as any)}
                  className={`px-3 py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    selectedFilter === f.id
                      ? 'bg-cyan-500 text-slate-950 font-bold'
                      : 'bg-slate-800/80 text-slate-400 hover:text-white hover:bg-slate-700/80 border border-slate-700/60'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Master Tracking HUD & Live In-Site Engine Log Strip */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-4 mb-6 shadow-md">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-800">
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex items-center gap-1.5 text-xs font-bold font-mono text-cyan-400 uppercase tracking-wider">
                <Radio className="w-3.5 h-3.5 text-cyan-400 animate-pulse" />
                Live Engine Audit HUD:
              </span>
              <span className="text-xs text-slate-300 font-mono">
                Sent: <strong className="text-emerald-400">{verifiedSentCount}</strong> · Form Reminders:{' '}
                <strong className="text-amber-300">{formReminderCount}</strong> · Failed/Blocked:{' '}
                <strong className="text-rose-400">{failedDispatchCount}</strong>
              </span>
              {storageHealth && (
                <span
                  className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded border ${
                    storageHealth.backend === 'SUPABASE'
                      ? 'bg-emerald-950/70 text-emerald-300 border-emerald-700/60'
                      : storageHealth.backend === 'EPHEMERAL_TMP'
                      ? 'bg-rose-950/70 text-rose-300 border-rose-700/60'
                      : 'bg-amber-950/70 text-amber-300 border-amber-700/60'
                  }`}
                >
                  DB: {storageHealth.backend}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => openOutboxTab('FORM_REMINDER')}
                className="inline-flex items-center gap-1.5 bg-amber-950/60 hover:bg-amber-900/60 text-amber-300 border border-amber-700/60 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer"
              >
                <span>Form Reminders ({formReminderCount})</span>
              </button>

              <button
                onClick={() => openOutboxTab('LOGS')}
                className="inline-flex items-center gap-1.5 bg-purple-950/60 hover:bg-purple-900/60 text-purple-300 border border-purple-700/60 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer"
              >
                <span>Engine Logs ({engineLogs.length})</span>
              </button>

              <button
                onClick={() => setHideApplied(!hideApplied)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer border ${
                  hideApplied
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 shadow-sm'
                    : 'bg-slate-800 text-slate-400 hover:text-white border-slate-700'
                }`}
                title="Toggle visibility of jobs already applied to or reminded"
              >
                {hideApplied ? (
                  <>
                    <Eye className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Hiding Processed ({appliedJobIds.size})</span>
                  </>
                ) : (
                  <>
                    <EyeOff className="w-3.5 h-3.5 text-slate-400" />
                    <span>Hide Processed ({appliedJobIds.size})</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {storageHealth?.warning && (
            <div className="mt-2.5 px-3 py-2 rounded-lg bg-amber-950/40 border border-amber-800/50 text-[11px] text-amber-200 font-mono">
              ⚠️ {storageHealth.warning}
            </div>
          )}

          {engineLogs.length > 0 && (
            <div className="mt-2.5 pt-2.5 border-t border-slate-800/70 space-y-1">
              <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500">
                Latest Engine Events (Visible In-Site):
              </div>
              {engineLogs.slice(0, 3).map((ev) => (
                <div key={ev.id} className="text-[11px] font-mono flex items-center justify-between gap-2 text-slate-300">
                  <span className="truncate">
                    <span
                      className={
                        ev.level === 'SUCCESS'
                          ? 'text-emerald-400 font-bold'
                          : ev.level === 'ERROR'
                          ? 'text-rose-400 font-bold'
                          : ev.level === 'WARN'
                          ? 'text-amber-300 font-bold'
                          : 'text-cyan-400 font-bold'
                      }
                    >
                      [{ev.level}:{ev.category}]
                    </span>{' '}
                    {ev.company ? `${ev.company} — ` : ''}
                    {ev.message}
                  </span>
                  <span className="text-[10px] text-slate-500 shrink-0">
                    {new Date(ev.timestamp).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Job Listings Grid */}
        <div>
          <div className="flex items-center justify-between mb-4">
            <span className="text-sm font-semibold text-slate-400">
              Showing <span className="text-white font-bold">{filteredJobs.length}</span> positions {hideApplied && appliedJobIds.size > 0 && <span className="text-emerald-400 text-xs">({appliedJobIds.size} already applied hidden)</span>}
            </span>
            <span className="text-xs text-slate-500">
              Scam Shield &amp; ATS Compatibility Active
            </span>
          </div>

          {isLoading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <div
                  key={n}
                  className="bg-slate-900 border border-slate-800 rounded-xl p-6 animate-pulse h-64"
                >
                  <div className="h-4 bg-slate-800 rounded w-1/3 mb-4" />
                  <div className="h-6 bg-slate-800 rounded w-2/3 mb-3" />
                  <div className="h-4 bg-slate-800 rounded w-1/2 mb-4" />
                  <div className="h-16 bg-slate-800/60 rounded mb-4" />
                  <div className="h-8 bg-slate-800 rounded w-full mt-auto" />
                </div>
              ))}
            </div>
          ) : filteredJobs.length === 0 ? (
            <div className="bg-slate-900/50 border border-slate-800/80 rounded-2xl p-12 text-center max-w-md mx-auto my-12">
              <AlertCircle className="w-10 h-10 text-slate-500 mx-auto mb-3" />
              <h3 className="text-lg font-bold text-white mb-1">No Jobs Found</h3>
              <p className="text-xs sm:text-sm text-slate-400 mb-4">
                No roles match your current search query or filter. Try clearing filters or resetting the view.
              </p>
              <button
                onClick={() => {
                  setSearchQuery('');
                  setSelectedFilter('all');
                  setHideApplied(false);
                }}
                className="bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-bold px-4 py-2 rounded-lg transition"
              >
                Reset All Filters
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {filteredJobs.map((job) => (
                <JobCard
                  key={job.id}
                  job={job}
                  isApplied={appliedJobIds.has(job.id)}
                  applicationRecord={applications.find(a => a.jobId === job.id)}
                  onOpenApply={(selected) => setActiveApplyJob(selected)}
                />
              ))}
            </div>
          )}
        </div>
        </>
        )}

        {/* Footer */}
        <footer className="mt-16 pt-8 border-t border-slate-800/80 text-center text-xs text-slate-500">
          <p className="mb-2">
            Engineered for <span className="text-slate-300 font-semibold">{candidate.name}</span> · Deployable on Vercel with automated daily cron.
          </p>
          <p>
            Portfolio: <a href={candidate.portfolioUrl} className="text-cyan-400 hover:underline">olumidenana.github.io/olumide-portfolio</a> · GitHub: <a href={candidate.githubUrl} className="text-cyan-400 hover:underline">github.com/Olumidenana</a>
          </p>
        </footer>

      </div>

      {/* Apply Assistant Modal */}
      <ApplyModal
        job={activeApplyJob}
        onClose={() => setActiveApplyJob(null)}
        onApplicationSent={handleApplicationDispatched}
      />

      {/* Email Digest & Cron Modal */}
      <EmailDigestModal
        isOpen={isEmailModalOpen}
        onClose={() => setIsEmailModalOpen(false)}
        jobs={jobs}
        stats={stats}
        recipientEmail={candidate.email}
      />

      {/* Applications Outbox, Form Reminders & Live Logs Drawer */}
      <OutboxDrawer
        isOpen={isOutboxOpen}
        onClose={() => setIsOutboxOpen(false)}
        applications={applications}
        logs={engineLogs}
        storageHealth={storageHealth}
        initialTab={outboxInitialTab}
      />

      {/* 30-Day Employment Sprint War Room */}
      <SprintWarRoom
        isOpen={isWarRoomOpen}
        onClose={() => setIsWarRoomOpen(false)}
        sentCount={applications.length}
      />

      {/* Master Catalogue & Applied Summary Modal */}
      <MasterCatalogueModal
        isOpen={isCatalogueOpen}
        onClose={() => setIsCatalogueOpen(false)}
        jobs={jobs}
        applications={applications}
        onOpenJob={(selected) => setActiveApplyJob(selected)}
      />
    </main>
  );
}
