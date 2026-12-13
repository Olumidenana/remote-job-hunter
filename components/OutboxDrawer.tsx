'use client';

import React, { useState, useMemo } from 'react';
import { ApplicationRecord, EngineLogEvent, StorageHealth } from '@/types/job';
import {
  X,
  CheckCircle2,
  Clock,
  Mail,
  Paperclip,
  Building2,
  ShieldCheck,
  Send,
  Search,
  Download,
  Briefcase,
  AlertTriangle,
  ExternalLink,
  XCircle,
  ClipboardList,
  Database,
  Activity,
  Copy,
  Check,
} from 'lucide-react';

interface OutboxDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  applications: ApplicationRecord[];
  logs?: EngineLogEvent[];
  storageHealth?: StorageHealth | null;
  initialTab?: 'ALL' | 'SENT' | 'FORM_REMINDER' | 'FAILED' | 'LOGS';
}

export function OutboxDrawer({
  isOpen,
  onClose,
  applications,
  logs = [],
  storageHealth = null,
  initialTab = 'ALL',
}: OutboxDrawerProps) {
  const [activeTab, setActiveTab] = useState<'ALL' | 'SENT' | 'FORM_REMINDER' | 'FAILED' | 'LOGS'>(initialTab);
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  React.useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  const sentCount = useMemo(
    () => applications.filter((a) => a.status === 'SENT').length,
    [applications]
  );
  const formReminderCount = useMemo(
    () => applications.filter((a) => a.status === 'FORM_REMINDER').length,
    [applications]
  );
  const failedCount = useMemo(
    () => applications.filter((a) => a.status === 'FAILED').length,
    [applications]
  );

  const filteredApplications = useMemo(() => {
    return applications.filter((app) => {
      if (activeTab === 'SENT' && app.status !== 'SENT') return false;
      if (activeTab === 'FORM_REMINDER' && app.status !== 'FORM_REMINDER') return false;
      if (activeTab === 'FAILED' && app.status !== 'FAILED') return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        return (
          app.company?.toLowerCase().includes(q) ||
          app.jobTitle?.toLowerCase().includes(q) ||
          app.recipientEmail?.toLowerCase().includes(q) ||
          app.errorMessage?.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [applications, activeTab, searchQuery]);

  const filteredLogs = useMemo(() => {
    if (!searchQuery.trim()) return logs;
    const q = searchQuery.toLowerCase().trim();
    return logs.filter(
      (l) =>
        l.message.toLowerCase().includes(q) ||
        l.detail?.toLowerCase().includes(q) ||
        l.company?.toLowerCase().includes(q) ||
        l.target?.toLowerCase().includes(q) ||
        l.category.toLowerCase().includes(q)
    );
  }, [logs, searchQuery]);

  const handleExportJson = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      storageHealth,
      applications,
      logs,
    };
    const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(payload, null, 2));
    const downloadAnchor = document.createElement('a');
    downloadAnchor.setAttribute('href', dataStr);
    downloadAnchor.setAttribute('download', `jobhunter_audit_log_${new Date().toISOString().slice(0, 10)}.json`);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
  };

  const handleCopyPitch = (id: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-end p-0 bg-slate-950/70 backdrop-blur-sm animate-in fade-in duration-150">
      <div className="bg-slate-900 border-l border-slate-800 w-full max-w-2xl h-full flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="p-5 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Send className="w-5 h-5 text-emerald-400" />
            <div>
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <span>Outbox, Form Reminders &amp; Live Engine Log</span>
              </h3>
              <p className="text-xs text-slate-400">
                Every verified send, web-form reminder, duplicate block, and MX/SMTP error logged transparently
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Storage Health Banner */}
        <div className="bg-slate-950/80 border-b border-slate-800 p-3.5 text-xs space-y-1.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 font-mono font-bold">
              <Database className="w-3.5 h-3.5 text-cyan-400" />
              {storageHealth?.backend === 'SUPABASE' ? (
                <span className="text-emerald-400">STORAGE: SUPABASE POSTGRES (HARD UNIQUE DEDUP)</span>
              ) : storageHealth?.backend === 'EPHEMERAL_TMP' ? (
                <span className="text-rose-400">WARNING: EPHEMERAL /tmp (CONNECT SUPABASE!)</span>
              ) : (
                <span className="text-amber-300">STORAGE: LOCAL FILE (data/outbox.json)</span>
              )}
            </div>

            <button
              onClick={handleExportJson}
              className="text-xs text-emerald-400 hover:text-emerald-300 font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export Audit Log
            </button>
          </div>
          {storageHealth?.warning && (
            <p className="text-[11px] text-amber-200/90 leading-relaxed">{storageHealth.warning}</p>
          )}
        </div>

        {/* Filter Tabs & Search */}
        <div className="p-3 bg-slate-950/60 border-b border-slate-800 flex flex-col gap-2.5">
          <div className="grid grid-cols-5 gap-1 p-1 bg-slate-900 rounded-xl border border-slate-800">
            <button
              onClick={() => setActiveTab('ALL')}
              className={`py-1.5 px-2 rounded-lg text-[11px] font-bold transition cursor-pointer flex items-center justify-center gap-1 ${
                activeTab === 'ALL'
                  ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <span>All</span>
              <span className="font-mono opacity-80">({applications.length})</span>
            </button>

            <button
              onClick={() => setActiveTab('SENT')}
              className={`py-1.5 px-2 rounded-lg text-[11px] font-bold transition cursor-pointer flex items-center justify-center gap-1 ${
                activeTab === 'SENT'
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <span>Sent</span>
              <span className="font-mono opacity-80">({sentCount})</span>
            </button>

            <button
              onClick={() => setActiveTab('FORM_REMINDER')}
              className={`py-1.5 px-2 rounded-lg text-[11px] font-bold transition cursor-pointer flex items-center justify-center gap-1 ${
                activeTab === 'FORM_REMINDER'
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <ClipboardList className="w-3 h-3" />
              <span>Forms</span>
              <span className="font-mono opacity-80">({formReminderCount})</span>
            </button>

            <button
              onClick={() => setActiveTab('FAILED')}
              className={`py-1.5 px-2 rounded-lg text-[11px] font-bold transition cursor-pointer flex items-center justify-center gap-1 ${
                activeTab === 'FAILED'
                  ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <span>Failed</span>
              <span className="font-mono opacity-80">({failedCount})</span>
            </button>

            <button
              onClick={() => setActiveTab('LOGS')}
              className={`py-1.5 px-2 rounded-lg text-[11px] font-bold transition cursor-pointer flex items-center justify-center gap-1 ${
                activeTab === 'LOGS'
                  ? 'bg-purple-500/20 text-purple-300 border border-purple-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Activity className="w-3 h-3" />
              <span>Logs</span>
              <span className="font-mono opacity-80">({logs.length})</span>
            </button>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-500" />
            <input
              type="text"
              placeholder={
                activeTab === 'LOGS'
                  ? 'Filter engine logs by company, MX, DEDUP, error...'
                  : 'Search by company, job title, email, or error...'
              }
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-slate-900 border border-slate-800 rounded-xl pl-9 pr-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500 font-mono"
            />
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-3.5">
          {activeTab === 'LOGS' ? (
            filteredLogs.length === 0 ? (
              <div className="text-center py-12 text-slate-500">
                <Activity className="w-10 h-10 mx-auto mb-2 text-slate-600" />
                <div className="text-sm font-semibold text-slate-400">No engine activity logged yet</div>
                <p className="text-xs text-slate-500 mt-1">
                  Run a sweep or send an application to inspect live MX verification, deduplication, and SMTP results here.
                </p>
              </div>
            ) : (
              filteredLogs.map((log) => {
                const badgeStyle =
                  log.level === 'SUCCESS'
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                    : log.level === 'ERROR'
                    ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                    : log.level === 'WARN'
                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                    : 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40';

                return (
                  <div
                    key={log.id}
                    className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-1.5 text-xs font-mono"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-1.5">
                        <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${badgeStyle}`}>
                          {log.level} · {log.category}
                        </span>
                        {log.company && <span className="text-white font-bold">{log.company}</span>}
                      </div>
                      <span className="text-[10px] text-slate-500">
                        {new Date(log.timestamp).toLocaleString()}
                      </span>
                    </div>
                    <div className="text-slate-200 font-sans text-xs">{log.message}</div>
                    {log.target && (
                      <div className="text-[11px] text-cyan-400 break-all">Target: {log.target}</div>
                    )}
                    {log.detail && (
                      <div className="text-[11px] text-slate-400 bg-slate-900 p-2 rounded border border-slate-800 break-words">
                        {log.detail}
                      </div>
                    )}
                  </div>
                );
              })
            )
          ) : filteredApplications.length === 0 ? (
            <div className="text-center py-12 text-slate-500">
              <Mail className="w-10 h-10 mx-auto mb-2 text-slate-600" />
              <div className="text-sm font-semibold text-slate-400">No records in this view</div>
              <p className="text-xs text-slate-500 mt-1 max-w-xs mx-auto">
                Trigger an On-Demand Sweep to dispatch MX-verified email jobs and collect Form Reminders for web-form listings.
              </p>
            </div>
          ) : (
            filteredApplications.map((app) => {
              const isFormReminder = app.status === 'FORM_REMINDER';
              const isFailed = app.status === 'FAILED';

              return (
                <div
                  key={app.id}
                  className={`p-4 rounded-xl border shadow-sm space-y-3 transition ${
                    isFailed
                      ? 'bg-rose-950/20 border-rose-500/40'
                      : isFormReminder
                      ? 'bg-amber-950/15 border-amber-500/40'
                      : 'bg-slate-950 border-slate-800/80 hover:border-slate-700'
                  }`}
                >
                  {/* Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {isFormReminder ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                            <ClipboardList className="w-3 h-3" />
                            FORM APPLY REMINDER
                          </span>
                        ) : isFailed ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-rose-500/20 text-rose-300 border border-rose-500/40">
                            <XCircle className="w-3 h-3" />
                            BLOCKED / FAILED
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                            <Briefcase className="w-3 h-3" />
                            VERIFIED EMAIL DISPATCH
                          </span>
                        )}
                      </div>

                      <h4 className="text-sm font-bold text-white line-clamp-1">{app.jobTitle}</h4>

                      <div className="text-xs text-cyan-400 flex items-center gap-1 mt-0.5">
                        <Building2 className="w-3.5 h-3.5" />
                        <span className="font-semibold">{app.company}</span>
                      </div>
                    </div>

                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono font-bold border ${
                        isFailed
                          ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                          : isFormReminder
                          ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                          : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                      }`}
                    >
                      {isFailed ? (
                        <XCircle className="w-3 h-3" />
                      ) : isFormReminder ? (
                        <AlertTriangle className="w-3 h-3" />
                      ) : (
                        <CheckCircle2 className="w-3 h-3" />
                      )}
                      {app.status}
                    </span>
                  </div>

                  {/* Exact Error Banner if Failed */}
                  {isFailed && app.errorMessage && (
                    <div className="p-2.5 rounded-lg bg-rose-950/60 border border-rose-700/60 text-xs text-rose-200 font-mono break-words">
                      <strong>Reason:</strong> {app.errorMessage}
                    </div>
                  )}

                  {/* Details Box */}
                  <div className="text-xs text-slate-400 flex flex-col gap-1.5 font-mono bg-slate-900/60 p-2.5 rounded-lg border border-slate-800">
                    {isFormReminder ? (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-amber-300 font-bold">Application Form URL:</span>
                        <a
                          href={app.applyUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 bg-amber-500 hover:bg-amber-400 text-slate-950 font-sans font-bold px-3 py-1 rounded-md text-xs transition"
                        >
                          Open Form to Apply
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="text-slate-300 flex items-center gap-1.5 font-bold">
                          <Mail className="w-3.5 h-3.5 text-amber-400" />
                          Recipient:
                        </span>
                        <span className="text-amber-300 font-bold text-[11px] bg-amber-950/60 px-2 py-0.5 rounded border border-amber-800/60">
                          {app.companyEmailPicked || app.recipientEmail || 'None (Form Only)'}
                        </span>
                      </div>
                    )}

                    <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1 border-t border-slate-800/60">
                      <span className="flex items-center gap-1.5">
                        <Paperclip className="w-3.5 h-3.5 text-cyan-400" />
                        <span>{app.cvAttached}</span>
                      </span>
                      <span className="text-[10px] font-bold">
                        {app.mxVerified ? (
                          <span className="text-emerald-400">MX Verified ✓</span>
                        ) : isFormReminder ? (
                          <span className="text-amber-300">No Email Guessed ✓</span>
                        ) : (
                          <span className="text-rose-400">MX Blocked / Unverified</span>
                        )}
                      </span>
                    </div>
                  </div>

                  {/* Form Reminder Copyable Hook Pitch */}
                  {isFormReminder && app.hookPitch && (
                    <div className="bg-slate-900 border border-slate-800 rounded-lg p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-slate-400 font-semibold">Prepared Pitch for Form:</span>
                        <button
                          onClick={() => handleCopyPitch(app.id, app.hookPitch || '')}
                          className="inline-flex items-center gap-1 text-cyan-400 hover:text-cyan-300 cursor-pointer font-semibold"
                        >
                          {copiedId === app.id ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-400" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              Copy Pitch
                            </>
                          )}
                        </button>
                      </div>
                      <p className="text-[11px] text-slate-300 line-clamp-3 whitespace-pre-wrap">{app.hookPitch}</p>
                    </div>
                  )}

                  {/* Compliance Notes */}
                  {app.complianceNotes && app.complianceNotes.length > 0 && (
                    <div className="border-t border-slate-900 pt-2 text-[11px] text-slate-400 space-y-0.5">
                      <span className="text-emerald-400 font-semibold flex items-center gap-1">
                        <ShieldCheck className="w-3 h-3" />
                        Audit Notes:
                      </span>
                      {app.complianceNotes.slice(0, 3).map((note, idx) => (
                        <div key={idx} className="line-clamp-2 text-slate-400">
                          • {note}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Timestamp */}
                  <div className="text-[10px] text-slate-500 flex flex-wrap items-center justify-between gap-1 pt-1 font-mono border-t border-slate-900/60">
                    <div className="flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      <span>{new Date(app.sentAt).toLocaleString()}</span>
                    </div>
                    {app.messageId && (
                      <span className="text-slate-400 bg-slate-900 px-1.5 py-0.5 rounded border border-slate-800 text-[9px]">
                        ID: {app.messageId}
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-slate-800 bg-slate-950 flex justify-between items-center text-xs text-slate-400">
          <div className="flex items-center gap-3">
            <span>
              Sent: <strong className="text-emerald-400">{sentCount}</strong> · Forms:{' '}
              <strong className="text-amber-300">{formReminderCount}</strong> · Failed:{' '}
              <strong className="text-rose-400">{failedCount}</strong>
            </span>
          </div>

          <button
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 transition cursor-pointer font-bold"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
