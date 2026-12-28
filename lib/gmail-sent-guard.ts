import tls from 'tls';
import { extractDomain, normalizeCompany } from './tracker';

export interface GmailSentCheckResult {
  checked: boolean; // true ONLY if IMAP login + Sent folder search genuinely succeeded
  alreadySent: boolean;
  matchedQuery?: string;
  matchedCount?: number;
  error?: string;
}

function quoteImap(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, ' ')}"`;
}

function sanitizeImapAscii(value: string): string {
  return value.replace(/[^\x20-\x7E]/g, ' ').replace(/["\\]/g, '').trim();
}

/**
 * Minimal, zero-dependency RFC 3501 IMAP over TLS client specifically for read-only
 * deduplication checks against Gmail's permanent Sent mailbox (`\Sent`).
 *
 * Uses the exact same GMAIL_USER + GMAIL_APP_PASSWORD credentials as nodemailer,
 * so deduplication survives Vercel serverless cold starts even without Supabase.
 */
class SimpleImapClient {
  private socket: tls.TLSSocket | null = null;
  private buffer = '';
  private tagCounter = 0;

  async connect(host: string, port: number, timeoutMs = 7000): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.destroy();
        reject(new Error(`IMAP connection timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      const socket = tls.connect({ host, port, servername: host }, () => {
        // Wait for server greeting line (* OK ...)
      });
      this.socket = socket;

      const onData = (chunk: Buffer) => {
        this.buffer += chunk.toString('utf8');
        if (this.buffer.includes('\r\n')) {
          clearTimeout(timer);
          socket.off('data', onData);
          socket.off('error', onErr);
          const firstLineEnd = this.buffer.indexOf('\r\n');
          const greeting = this.buffer.slice(0, firstLineEnd);
          this.buffer = this.buffer.slice(firstLineEnd + 2);
          if (greeting.startsWith('* OK')) {
            resolve();
          } else {
            this.destroy();
            reject(new Error(`Unexpected IMAP greeting: ${greeting}`));
          }
        }
      };

      const onErr = (err: Error) => {
        clearTimeout(timer);
        this.destroy();
        reject(err);
      };

      socket.on('data', onData);
      socket.on('error', onErr);
    });
  }

  async command(cmd: string, timeoutMs = 6000): Promise<string[]> {
    if (!this.socket || this.socket.destroyed) {
      throw new Error('IMAP socket is not connected');
    }

    const tag = `A${String(++this.tagCounter).padStart(4, '0')}`;
    const socket = this.socket;

    return await new Promise<string[]>((resolve, reject) => {
      const lines: string[] = [];
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`IMAP command timed out (${tag})`));
      }, timeoutMs);

      const processBuffer = () => {
        let idx = this.buffer.indexOf('\r\n');
        while (idx !== -1) {
          const line = this.buffer.slice(0, idx);
          this.buffer = this.buffer.slice(idx + 2);
          lines.push(line);

          if (line.startsWith(`${tag} `)) {
            cleanup();
            if (line.startsWith(`${tag} OK`)) {
              resolve(lines);
            } else {
              reject(new Error(`IMAP command failed: ${line}`));
            }
            return;
          }
          idx = this.buffer.indexOf('\r\n');
        }
      };

      const onData = (chunk: Buffer) => {
        this.buffer += chunk.toString('utf8');
        processBuffer();
      };

      const onError = (err: Error) => {
        cleanup();
        reject(err);
      };

      const onClose = () => {
        cleanup();
        reject(new Error('IMAP connection closed unexpectedly'));
      };

      const cleanup = () => {
        clearTimeout(timer);
        socket.off('data', onData);
        socket.off('error', onError);
        socket.off('close', onClose);
      };

      socket.on('data', onData);
      socket.on('error', onError);
      socket.on('close', onClose);
      socket.write(`${tag} ${cmd}\r\n`);
      // In case buffered data already contains lines
      processBuffer();
    });
  }

  async close(): Promise<void> {
    try {
      if (this.socket && !this.socket.destroyed) {
        await this.command('LOGOUT', 2000).catch(() => {});
      }
    } finally {
      this.destroy();
    }
  }

  destroy(): void {
    if (this.socket && !this.socket.destroyed) {
      this.socket.destroy();
    }
    this.socket = null;
  }
}

function parseSearchHits(lines: string[]): number[] {
  const hits: number[] = [];
  for (const line of lines) {
    if (line.startsWith('* SEARCH')) {
      const rest = line.slice('* SEARCH'.length).trim();
      if (!rest) continue;
      for (const token of rest.split(/\s+/)) {
        const num = parseInt(token, 10);
        if (!Number.isNaN(num)) hits.push(num);
      }
    }
  }
  return hits;
}

function extractSentMailboxName(listLines: string[]): string {
  for (const line of listLines) {
    // Example: * LIST (\HasNoChildren \Sent) "/" "[Gmail]/Sent Mail"
    if (/\\Sent\b/i.test(line)) {
      const quotedMatch = line.match(/"([^"]+)"\s*$/);
      if (quotedMatch && quotedMatch[1]) {
        return quotedMatch[1];
      }
      const parts = line.trim().split(' ');
      const last = parts[parts.length - 1];
      if (last) return last.replace(/^"|"$/g, '');
    }
  }
  return '[Gmail]/Sent Mail';
}

/**
 * Checks Gmail's permanent server-side `[Gmail]/Sent Mail` folder via IMAP before sending.
 *
 * Searches for:
 * 1. Exact recipient email (TO or TEXT)
 * 2. Entire corporate domain (e.g. `@oseanlabs.com` — prevents emailing two addresses at same company)
 * 3. Company name in Sent subjects/text (catches employers using different domains or personal Gmail)
 *
 * FAIL-CLOSED: Returns `checked: false` with an `error` if credentials are missing or IMAP fails,
 * so callers can refuse to send rather than risking duplicate spam!
 */
export async function checkGmailSentHistory(params: {
  recipientEmail: string;
  company?: string;
  jobUrl?: string;
}): Promise<GmailSentCheckResult> {
  const gmailAppPassword = process.env.GMAIL_APP_PASSWORD;
  const gmailUser = process.env.GMAIL_USER || 'olumideadeyeminana@gmail.com';

  if (!gmailAppPassword) {
    return {
      checked: false,
      alreadySent: false,
      error: 'GMAIL_APP_PASSWORD is not configured (cannot verify Gmail Sent Mail).',
    };
  }

  const email = params.recipientEmail.trim().toLowerCase();
  const domain = extractDomain(email) || extractDomain(params.jobUrl);
  const cleanCompany = sanitizeImapAscii((params.company || '').replace(/\b(inc|llc|ltd|corp|gmbh|ag|k\.?k\.?)\b/gi, '').trim());
  const normComp = normalizeCompany(params.company);

  const queries: Array<{ label: string; imapSearch: string }> = [];

  if (email) {
    queries.push({
      label: `TO ${email}`,
      imapSearch: `SEARCH TO ${quoteImap(email)}`,
    });
  }

  if (domain && domain.length >= 4) {
    queries.push({
      label: `TO @${domain}`,
      imapSearch: `SEARCH TO ${quoteImap(`@${domain}`)}`,
    });
  }

  // Also check Sent email subjects/bodies for distinctive company names (>= 5 chars)
  if (cleanCompany.length >= 5 && normComp.length >= 4) {
    queries.push({
      label: `SUBJECT "${cleanCompany}"`,
      imapSearch: `SEARCH SUBJECT ${quoteImap(cleanCompany)}`,
    });
  }

  if (queries.length === 0) {
    return {
      checked: false,
      alreadySent: false,
      error: 'No valid recipient email, domain, or company token available to verify against Gmail Sent Mail.',
    };
  }

  const client = new SimpleImapClient();
  try {
    await client.connect('imap.gmail.com', 993, 7000);
    await client.command(`LOGIN ${quoteImap(gmailUser)} ${quoteImap(gmailAppPassword.replace(/\s+/g, ''))}`);

    const listLines = await client.command('LIST "" "*"');
    const sentFolder = extractSentMailboxName(listLines);

    // Strictly read-only EXAMINE (never alters read/unread flags)
    await client.command(`EXAMINE ${quoteImap(sentFolder)}`);

    for (const q of queries) {
      const searchLines = await client.command(q.imapSearch);
      const hits = parseSearchHits(searchLines);
      if (hits.length > 0) {
        return {
          checked: true,
          alreadySent: true,
          matchedQuery: q.label,
          matchedCount: hits.length,
        };
      }
    }

    return {
      checked: true,
      alreadySent: false,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[GMAIL IMAP SENT GUARD ERROR]:', msg);
    return {
      checked: false,
      alreadySent: false,
      error: `Gmail Sent Mail IMAP verification failed: ${msg}`,
    };
  } finally {
    await client.close();
  }
}
