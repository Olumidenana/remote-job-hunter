import { getEnvVar } from './cf-env';

const SHEET_HEADERS = [
  'Timestamp',
  'Company',
  'Role',
  'Tier',
  'MatchScore',
  'Channel',
  'ATSPlatform',
  'Status',
  'ApplyURL',
  'TailoredCV',
  'CompanySummary',
  'Notes',
];

/**
 * Stage 4: Appends a verified sent email or Form Reminder row directly to Olumide's
 * Google Sheet via GOOGLE_SHEETS_WEBHOOK_URL (Apps Script Web App).
 * Runs cleanly on both Cloudflare Workers and Vercel/Node using standard fetch().
 */
export async function syncApplicationToGoogleSheet(entry: {
  company: string;
  jobTitle: string;
  tier?: string;
  matchScore?: number;
  channel: 'DIRECT_EMAIL' | 'FORM_REMINDER' | 'ATS_FORM';
  status: string;
  target: string;
  cvAttached?: string;
  notes?: string;
}): Promise<{ synced: boolean; error?: string }> {
  const webhookUrl = getEnvVar('GOOGLE_SHEETS_WEBHOOK_URL');
  if (!webhookUrl) {
    return { synced: false };
  }

  const row = [
    new Date().toISOString(),
    entry.company,
    entry.jobTitle,
    entry.tier || 'STRONG_FIT',
    entry.matchScore !== undefined ? String(entry.matchScore) : '',
    entry.channel,
    entry.channel === 'DIRECT_EMAIL' ? 'EMAIL' : 'WEB_FORM',
    entry.status,
    entry.target,
    entry.cvAttached || '',
    '',
    entry.notes || '',
  ];

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ headers: SHEET_HEADERS, row }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      return { synced: false, error: `Google Sheets webhook returned HTTP ${res.status}` };
    }
    return { synced: true };
  } catch (err: unknown) {
    return { synced: false, error: err instanceof Error ? err.message : String(err) };
  }
}
