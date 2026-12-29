import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const CSV_FILE = path.join(process.cwd(), 'ats-worker', 'output', 'applications-tracker.csv');

const HEADERS = [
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

function csvEscape(val = '') {
  const s = String(val ?? '').replace(/\r?\n/g, ' ');
  if (s.includes(',') || s.includes('"')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function appendLocalCsv(rowValues) {
  const dir = path.dirname(CSV_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const exists = fs.existsSync(CSV_FILE);
  if (!exists) {
    fs.writeFileSync(CSV_FILE, `${HEADERS.join(',')}\n`, 'utf-8');
  }
  fs.appendFileSync(CSV_FILE, `${rowValues.map(csvEscape).join(',')}\n`, 'utf-8');
}

function base64Url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

async function getGoogleAccessToken(clientEmail, privateKeyPem) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64Url(
    JSON.stringify({
      iss: clientEmail,
      scope: 'https://www.googleapis.com/auth/spreadsheets',
      aud: 'https://oauth2.googleapis.com/token',
      exp: now + 3600,
      iat: now,
    })
  );
  const signInput = `${header}.${claim}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signInput);
  const signature = signer
    .sign(privateKeyPem.replace(/\\n/g, '\n'), 'base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  const jwt = `${signInput}.${signature}`;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
    signal: AbortSignal.timeout(8000),
  });

  if (!res.ok) {
    throw new Error(`Google OAuth token exchange failed (${res.status}): ${await res.text()}`);
  }
  const data = await res.json();
  return data.access_token;
}

/**
 * Stage 4: Syncs every verified application / ATS form result to:
 *   1. Local live CSV spreadsheet (ats-worker/output/applications-tracker.csv — always updated)
 *   2. Google Sheets via Apps Script Webhook (GOOGLE_SHEETS_WEBHOOK_URL — 60s setup, zero GCP config!)
 *   3. OR Google Sheets REST API v4 via Service Account (GOOGLE_SHEETS_ID + GOOGLE_SERVICE_ACCOUNT_EMAIL + GOOGLE_PRIVATE_KEY)
 */
export async function syncRowToGoogleSheet(entry) {
  const rowValues = [
    entry.timestamp || new Date().toISOString(),
    entry.company || '',
    entry.title || '',
    entry.tier || 'STRONG_FIT',
    String(entry.matchScore ?? ''),
    entry.channel || 'ATS_FORM',
    entry.ats || '',
    entry.status || '',
    entry.applyUrl || '',
    entry.cvFile ? path.basename(entry.cvFile) : '',
    entry.companySummary || '',
    entry.notes || '',
  ];

  // Always write local CSV backup
  appendLocalCsv(rowValues);

  // Method A: Google Apps Script Webhook (simplest)
  const webhookUrl = process.env.GOOGLE_SHEETS_WEBHOOK_URL;
  if (webhookUrl) {
    try {
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ headers: HEADERS, row: rowValues }),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        return { synced: true, method: 'APPS_SCRIPT_WEBHOOK', csvPath: CSV_FILE };
      }
      return { synced: false, method: 'APPS_SCRIPT_WEBHOOK', error: `HTTP ${res.status}`, csvPath: CSV_FILE };
    } catch (err) {
      return { synced: false, method: 'APPS_SCRIPT_WEBHOOK', error: err.message, csvPath: CSV_FILE };
    }
  }

  // Method B: Google Sheets API v4 (Service Account JWT)
  const sheetId = process.env.GOOGLE_SHEETS_ID;
  const serviceEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const privateKey = process.env.GOOGLE_PRIVATE_KEY;
  const tabName = process.env.GOOGLE_SHEETS_TAB || 'Applications';

  if (sheetId && serviceEmail && privateKey) {
    try {
      const token = await getGoogleAccessToken(serviceEmail, privateKey);
      const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(
        `${tabName}!A:L`
      )}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ values: [rowValues] }),
        signal: AbortSignal.timeout(8000),
      });

      if (res.ok) {
        return { synced: true, method: 'GOOGLE_SHEETS_API_V4', csvPath: CSV_FILE };
      }
      return { synced: false, method: 'GOOGLE_SHEETS_API_V4', error: `HTTP ${res.status}: ${await res.text()}`, csvPath: CSV_FILE };
    } catch (err) {
      return { synced: false, method: 'GOOGLE_SHEETS_API_V4', error: err.message, csvPath: CSV_FILE };
    }
  }

  return {
    synced: false,
    method: 'LOCAL_CSV_ONLY',
    csvPath: CSV_FILE,
    note: 'Saved to local CSV. Set GOOGLE_SHEETS_WEBHOOK_URL or GOOGLE_SHEETS_ID + Service Account vars in .env.local to auto-sync live to Google Sheets.',
  };
}
