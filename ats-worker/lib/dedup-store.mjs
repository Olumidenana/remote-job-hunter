import fs from 'fs';
import path from 'path';

const DATA_DIR = path.join(process.cwd(), 'ats-worker', 'data');
const LEDGER_FILE = path.join(DATA_DIR, 'submitted-ledger.json');

const SUPPRESSED_ROOTS = [
  'osean',
  'oseanlab',
  'oseanlabs',
  'oseanlabskk',
  'oceanlab',
  'oceanlabs',
];

const CORPORATE_SUFFIX_REGEX =
  /\b(inc|incorporated|corp|corporation|llc|ltd|limited|gmbh|ag|k\.?k\.?|kk|pty|pte|bv|sarl|sas|srl|oy|ab|sdn|bhd|technologies|technology|tech|labs|holdings|group|software|solutions|consulting|enterprises|international|global|co)\b/gi;

export function normalizeCompany(name = '') {
  return String(name)
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .replace(CORPORATE_SUFFIX_REGEX, '')
    .replace(/\band\b/gi, '')
    .replace(/&/g, '')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

export function canonicalizeUrl(rawUrl = '') {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    const kept = new URLSearchParams();
    parsed.searchParams.forEach((v, k) => {
      const kl = k.toLowerCase();
      if (
        !kl.startsWith('utm_') &&
        !['ref', 'source', 'src', 'gh_src', 'lever-source', 'fbclid', 'gclid'].includes(kl)
      ) {
        kept.append(kl, v);
      }
    });
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const pathname = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    const qs = kept.toString();
    return `${host}${pathname}${qs ? `?${qs}` : ''}`;
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, '');
  }
}

export function isSuppressedCompany(company = '', url = '') {
  const hay = `${company} ${url} ${normalizeCompany(company)}`.toLowerCase();
  const envExtra = (process.env.SUPPRESSED_TARGETS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  for (const root of [...SUPPRESSED_ROOTS, ...envExtra]) {
    if (root.length >= 3 && hay.includes(root)) {
      return { suppressed: true, reason: `Permanent Do-Not-Contact suppression matched "${root}"` };
    }
  }
  return { suppressed: false };
}

export function loadLedger() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(LEDGER_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(LEDGER_FILE, 'utf-8'));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (err) {
    console.warn('[DEDUP] Could not load ledger:', err.message);
  }
  return [];
}

export function saveLedger(entries) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(LEDGER_FILE, JSON.stringify(entries, null, 2), 'utf-8');
}

// ONLY lock permanently on actual submissions or pre-submit locks (never let a prior non-submitted pause block a fixed run,
// while GUARANTEED never to submit twice once Submit is ever clicked!)
const LOCKING_STATUSES = new Set(['SUBMITTED', 'LOCKED_SUBMITTING', 'SENT', 'LOCKED']);

export function isDuplicateApplication(job, ledger) {
  const cUrl = canonicalizeUrl(job.applyUrl || job.url);
  const cNorm = normalizeCompany(job.company);

  for (const entry of ledger) {
    if (!LOCKING_STATUSES.has(entry.status)) continue;
    if (job.id && entry.jobId === job.id) {
      return { duplicate: true, reason: `Exact jobId match (${job.id})` };
    }
    if (cUrl && entry.canonicalUrl === cUrl) {
      return { duplicate: true, reason: `Canonical URL already processed (${cUrl})` };
    }
    if (cNorm && cNorm.length >= 4 && entry.normalizedCompany === cNorm) {
      return { duplicate: true, reason: `Company "${job.company}" already contacted/submitted` };
    }
  }
  return { duplicate: false };
}

export function recordLedgerEntry(entry) {
  const ledger = loadLedger();
  const normalized = {
    ...entry,
    canonicalUrl: canonicalizeUrl(entry.applyUrl || entry.url),
    normalizedCompany: normalizeCompany(entry.company),
    recordedAt: entry.recordedAt || new Date().toISOString(),
  };
  const next = [normalized, ...ledger.filter((e) => e.id !== normalized.id)].slice(0, 2000);
  saveLedger(next);
  return normalized;
}
