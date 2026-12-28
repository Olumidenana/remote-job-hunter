import { WebsiteAuditFinding, WorkflowLead } from '@/types/job';
import { verifyRecipientEmail } from './email-verifier';
import { writePersonalizedLeadPitch } from './ai-pitch-writer';

export interface DiscoveryPreset {
  id: string;
  label: string;
  niche: string;
  region: string;
  /** [south, west, north, east] bounding box for OpenStreetMap Overpass */
  bbox: [number, number, number, number];
  osmFilters: string[];
}

export const DISCOVERY_PRESETS: DiscoveryPreset[] = [
  {
    id: 'lagos-food',
    label: 'Lagos · Restaurants, Bakeries & Food Brands',
    niche: 'Food & Hospitality',
    region: 'Lagos, Nigeria',
    bbox: [6.40, 3.25, 6.66, 3.55],
    osmFilters: ['"amenity"~"restaurant|cafe|fast_food"', '"shop"~"bakery|pastry|confectionery"'],
  },
  {
    id: 'lagos-beauty-health',
    label: 'Lagos · Salons, Spas & Clinics',
    niche: 'Beauty & Healthcare',
    region: 'Lagos, Nigeria',
    bbox: [6.40, 3.25, 6.66, 3.55],
    osmFilters: ['"shop"~"beauty|hairdresser|cosmetics"', '"amenity"~"clinic|dentist|doctors"'],
  },
  {
    id: 'lagos-auto-schools',
    label: 'Lagos · Auto Dealerships, Repair & Schools',
    niche: 'Automotive & Education',
    region: 'Lagos, Nigeria',
    bbox: [6.40, 3.25, 6.66, 3.55],
    osmFilters: ['"shop"~"car|car_repair|car_parts"', '"amenity"~"school|college"'],
  },
  {
    id: 'abuja-smb',
    label: 'Abuja · Clinics, Hotels, Restaurants & Salons',
    niche: 'Local SMB Services',
    region: 'Abuja, Nigeria',
    bbox: [8.98, 7.38, 9.13, 7.55],
    osmFilters: ['"amenity"~"restaurant|clinic|dentist"', '"tourism"="hotel"', '"shop"~"beauty|hairdresser"'],
  },
  {
    id: 'london-smb',
    label: 'London (UK) · Independent Salons, Clinics & Restaurants',
    niche: 'UK Independent SMBs',
    region: 'London, UK',
    bbox: [51.46, -0.20, 51.56, -0.02],
    osmFilters: ['"shop"~"beauty|hairdresser|bakery"', '"amenity"~"dentist|clinic"'],
  },
  {
    id: 'austin-smb',
    label: 'Austin (US) · Local Clinics, Auto & Hospitality',
    niche: 'US Local SMBs',
    region: 'Austin, US',
    bbox: [30.22, -97.82, 30.36, -97.68],
    osmFilters: ['"amenity"~"dentist|clinic"', '"shop"~"car_repair|beauty|bakery"'],
  },
];

interface RawDiscoveredBusiness {
  name: string;
  website: string;
  emailFromDirectory?: string;
  niche: string;
  region: string;
}

const EMAIL_EXTRACT_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

const SKIP_EMAIL_PATTERNS = [
  'noreply',
  'no-reply',
  'donotreply',
  'tip-offs',
  'tipoffs',
  'whistleblow',
  'compliance@',
  'ethics@',
  'gdpr@',
  'dpo@',
  'privacy@',
  'legal@',
  'abuse@',
  'deloitte.',
  'kpmg.',
  'pwc.',
  'example.com',
  'domain.com',
  'wixpress',
  'sentry',
  'wordpress',
  'cloudflare',
  'schema.org',
  'w3.org',
  'gravatar',
  'facebook.com',
  'instagram.com',
  'twitter.com',
  'tiktok.com',
  'whatsapp.com',
  'google.com',
];

function normalizeWebsiteUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(withProto);
    const host = u.hostname.toLowerCase();
    // Skip pure social media profiles — we want businesses with real web domains
    if (
      host.includes('facebook.com') ||
      host.includes('instagram.com') ||
      host.includes('twitter.com') ||
      host.includes('x.com') ||
      host.includes('tiktok.com') ||
      host.includes('linkedin.com') ||
      host.includes('youtube.com') ||
      host.includes('wa.me') ||
      host.includes('linktr.ee')
    ) {
      return null;
    }
    return u.toString();
  } catch {
    return null;
  }
}

function cleanText(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function extractBestEmailFromHtml(html: string, siteDomain: string): string | undefined {
  const candidates: string[] = [];

  // 1. Prioritize explicit mailto: links
  const mailtoMatches = html.matchAll(/mailto:([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/gi);
  for (const m of mailtoMatches) {
    if (m[1]) candidates.push(m[1].toLowerCase().trim());
  }

  // 2. Fallback to visible emails in HTML
  const rawMatches = html.match(EMAIL_EXTRACT_REGEX) || [];
  for (const m of rawMatches) {
    candidates.push(m.toLowerCase().trim());
  }

  const seen = new Set<string>();
  const filtered: string[] = [];
  for (const c of candidates) {
    if (seen.has(c)) continue;
    seen.add(c);
    if (/\.(png|jpg|jpeg|gif|svg|webp|ico|css|js|woff|ttf)$/i.test(c)) continue;
    if (SKIP_EMAIL_PATTERNS.some((p) => c.includes(p))) continue;
    filtered.push(c);
  }

  if (filtered.length === 0) return undefined;

  // Prefer an email on the business's own domain (e.g. hello@company.com)
  const cleanSiteDom = siteDomain.replace(/^www\./, '').toLowerCase();
  const sameDomain = filtered.find((e) => e.endsWith(`@${cleanSiteDom}`) || e.includes(`.${cleanSiteDom}`));
  if (sameDomain) return sameDomain;

  // Allow common SMB owner webmail only (avoid unrelated 3rd-party footer emails like law firms/auditors)
  const smbWebmail = filtered.find((e) =>
    /@(gmail\.com|yahoo\.com|yahoo\.co\.uk|outlook\.com|hotmail\.com|icloud\.com|live\.com)$/i.test(e)
  );
  return smbWebmail;
}

function pickMatchedDemo(niche: string, gaps: WebsiteAuditFinding[]): { name: string; demoUrl: string } {
  const n = niche.toLowerCase();
  const gapCodes = new Set(gaps.map((g) => g.code));

  if (n.includes('auto') || n.includes('car') || n.includes('motor')) {
    return {
      name: 'AutoCare AI · WhatsApp Automotive Assistant & Service Booking',
      demoUrl: 'https://github.com/Olumidenana/autocare-ai',
    };
  }
  if (n.includes('school') || n.includes('education') || n.includes('academy')) {
    return {
      name: 'School Portal OS',
      demoUrl: 'https://github.com/Olumidenana/school-portal-os',
    };
  }
  if (n.includes('food') || n.includes('restaurant') || n.includes('bakery') || gapCodes.has('NO_ONLINE_CHECKOUT')) {
    return {
      name: 'Food & Store Ordering + Paystack Checkout Suite',
      demoUrl: 'https://github.com/Olumidenana/food-vendor-ordering',
    };
  }
  if (n.includes('beauty') || n.includes('salon') || n.includes('health') || n.includes('clinic') || gapCodes.has('NO_ONLINE_BOOKING')) {
    return {
      name: 'Online Booking & Deposit Backend (Paystack + Google Sheets/Supabase)',
      demoUrl: 'https://github.com/Olumidenana/beauty-salon-booking',
    };
  }
  return {
    name: 'Full-Stack Business Web & Automation Portfolio',
    demoUrl: 'https://olumidenana.github.io/olumide-portfolio/',
  };
}

/**
 * Fetches real businesses with published websites from OpenStreetMap Overpass API.
 * 100% free, no API key required, works directly from Cloudflare Workers.
 */
export async function discoverBusinessesFromOSM(
  presetId: string,
  limit = 10
): Promise<RawDiscoveredBusiness[]> {
  const preset = DISCOVERY_PRESETS.find((p) => p.id === presetId) || DISCOVERY_PRESETS[0];
  const [s, w, n, e] = preset.bbox;
  const bboxStr = `${s},${w},${n},${e}`;

  const filterClauses = preset.osmFilters
    .map(
      (f) => `node[${f}]["website"](${bboxStr});\n  way[${f}]["website"](${bboxStr});`
    )
    .join('\n  ');

  const query = `[out:json][timeout:18];
(
  ${filterClauses}
);
out tags ${Math.min(limit * 4, 60)};`;

  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
  ];

  for (const endpoint of endpoints) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'RemoteJobHunter-WorkflowScout/2.0',
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(15000),
      });

      if (!res.ok) continue;
      const data = (await res.json()) as {
        elements?: Array<{ tags?: Record<string, string> }>;
      };

      const seenDomains = new Set<string>();
      const businesses: RawDiscoveredBusiness[] = [];

      for (const el of data.elements || []) {
        const tags = el.tags || {};
        const name = (tags.name || '').trim();
        const rawUrl = tags.website || tags['contact:website'] || '';
        const normalizedUrl = normalizeWebsiteUrl(rawUrl);
        if (!name || !normalizedUrl) continue;

        const domain = new URL(normalizedUrl).hostname.replace(/^www\./, '').toLowerCase();
        if (seenDomains.has(domain)) continue;
        seenDomains.add(domain);

        const emailFromDir = (tags.email || tags['contact:email'] || '').trim().toLowerCase() || undefined;
        businesses.push({
          name,
          website: normalizedUrl,
          emailFromDirectory: emailFromDir,
          niche: preset.niche,
          region: preset.region,
        });

        if (businesses.length >= limit) break;
      }

      if (businesses.length > 0) return businesses;
    } catch (err) {
      console.warn(`[OSM DISCOVERY] ${endpoint} failed:`, err);
    }
  }

  return [];
}

/**
 * Fetches a real business website live, measures speed & HTML signals, extracts a verified
 * public contact email from the site (or /contact page), and generates a grounded human pitch.
 */
export async function auditBusinessWebsite(params: {
  businessName: string;
  websiteUrl: string;
  niche: string;
  region: string;
  knownEmail?: string;
}): Promise<WorkflowLead | null> {
  const normalizedUrl = normalizeWebsiteUrl(params.websiteUrl);
  if (!normalizedUrl) return null;

  const parsedUrl = new URL(normalizedUrl);
  const domain = parsedUrl.hostname.replace(/^www\./, '').toLowerCase();

  let html = '';
  let finalUrl = normalizedUrl;
  let httpStatus = 0;
  let responseTimeMs = 0;

  const start = Date.now();
  try {
    const res = await fetch(normalizedUrl, {
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (compatible; OlumideWorkflowAudit/1.0; +https://olumidenana.github.io/olumide-portfolio/)',
        Accept: 'text/html,application/xhtml+xml',
      },
      signal: AbortSignal.timeout(8000),
    });
    responseTimeMs = Date.now() - start;
    httpStatus = res.status;
    finalUrl = res.url || normalizedUrl;
    if (res.ok) {
      const fullText = await res.text();
      html = fullText.slice(0, 120000);
    }
  } catch {
    responseTimeMs = Date.now() - start;
    // Unreachable site — skip so we don't pitch dead businesses
    return null;
  }

  if (!html || httpStatus >= 400) return null;

  const lowerHtml = html.toLowerCase();
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const metaDescMatch = html.match(
    /<meta[^>]+name=["']description["'][^>]+content=["']([^"']{10,260})["']/i
  );
  const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);

  const siteTitle = titleMatch ? cleanText(titleMatch[1]).slice(0, 110) : params.businessName;
  const siteSummary = metaDescMatch
    ? cleanText(metaDescMatch[1]).slice(0, 200)
    : h1Match
    ? cleanText(h1Match[1]).slice(0, 160)
    : cleanText(html).slice(0, 180);

  // ===== REAL VERIFIABLE GAP CHECKS =====
  const gaps: WebsiteAuditFinding[] = [];

  if (!finalUrl.startsWith('https://')) {
    gaps.push({
      code: 'NO_HTTPS',
      severity: 'HIGH',
      label: 'Site still loads over insecure HTTP',
      evidence: `Final loaded URL (${finalUrl}) is not redirecting to HTTPS, which triggers browser "Not Secure" warnings.`,
      recommendedOffer: 'SSL migration + clean modern deployment on Cloudflare Pages/Workers',
    });
  }

  if (responseTimeMs > 2200) {
    gaps.push({
      code: 'SLOW_LOAD',
      severity: 'MEDIUM',
      label: `Slow initial server response (${(responseTimeMs / 1000).toFixed(1)}s)`,
      evidence: `Homepage took ${responseTimeMs}ms to respond, which causes mobile visitors to bounce before seeing services.`,
      recommendedOffer: 'Fast mobile-first rebuild/optimization on edge hosting',
    });
  }

  if (!lowerHtml.includes('name="viewport"') && !lowerHtml.includes("name='viewport'")) {
    gaps.push({
      code: 'NO_MOBILE_VIEWPORT',
      severity: 'HIGH',
      label: 'Missing mobile viewport tag',
      evidence: 'The homepage HTML has no <meta name="viewport"> tag, making text and buttons shrink on phones.',
      recommendedOffer: 'Responsive mobile-first layout upgrade',
    });
  }

  const hasWhatsApp =
    lowerHtml.includes('wa.me/') ||
    lowerHtml.includes('api.whatsapp.com') ||
    lowerHtml.includes('whatsapp');

  const hasOnlineCheckout =
    lowerHtml.includes('paystack') ||
    lowerHtml.includes('flutterwave') ||
    lowerHtml.includes('stripe.com') ||
    lowerHtml.includes('shopify') ||
    lowerHtml.includes('woocommerce') ||
    lowerHtml.includes('add-to-cart') ||
    lowerHtml.includes('checkout');

  const hasOnlineBooking =
    lowerHtml.includes('calendly') ||
    lowerHtml.includes('fresha') ||
    lowerHtml.includes('booksy') ||
    lowerHtml.includes('acuityscheduling') ||
    lowerHtml.includes('setmore') ||
    lowerHtml.includes('opentable') ||
    lowerHtml.includes('resy.com') ||
    lowerHtml.includes('square.site') ||
    lowerHtml.includes('book-now') ||
    lowerHtml.includes('/booking') ||
    lowerHtml.includes('/book-appointment');

  const hasLeadForm = lowerHtml.includes('<form');

  const nicheLower = `${params.niche} ${siteTitle} ${siteSummary}`.toLowerCase();
  const isFoodOrRetail =
    nicheLower.includes('food') ||
    nicheLower.includes('restaurant') ||
    nicheLower.includes('bakery') ||
    nicheLower.includes('cake') ||
    nicheLower.includes('cafe') ||
    nicheLower.includes('store') ||
    nicheLower.includes('shop') ||
    nicheLower.includes('skincare') ||
    nicheLower.includes('cosmetic');

  const isBookingService =
    nicheLower.includes('salon') ||
    nicheLower.includes('beauty') ||
    nicheLower.includes('hair') ||
    nicheLower.includes('spa') ||
    nicheLower.includes('clinic') ||
    nicheLower.includes('dentist') ||
    nicheLower.includes('doctor') ||
    nicheLower.includes('auto') ||
    nicheLower.includes('repair') ||
    nicheLower.includes('hotel');

  if (hasWhatsApp && !hasOnlineCheckout && !hasOnlineBooking) {
    gaps.push({
      code: 'WHATSAPP_MANUAL_ONLY',
      severity: 'HIGH',
      label: 'Orders/bookings rely on manual WhatsApp chat',
      evidence:
        'Your site links visitors to WhatsApp without an automated checkout or appointment slot picker, so staff have to confirm availability and payments manually.',
      recommendedOffer: 'Automated booking/ordering page with instant payment verification and WhatsApp confirmation',
    });
  } else if (isFoodOrRetail && !hasOnlineCheckout) {
    gaps.push({
      code: 'NO_ONLINE_CHECKOUT',
      severity: 'HIGH',
      label: 'No direct online ordering or checkout detected',
      evidence:
        'Visitors can browse your homepage, but there is no built-in Paystack/Stripe checkout or online order form to capture impulse orders 24/7.',
      recommendedOffer: 'Direct web ordering menu with verified Paystack/Stripe checkout and automatic order sheet sync',
    });
  } else if (isBookingService && !hasOnlineBooking) {
    gaps.push({
      code: 'NO_ONLINE_BOOKING',
      severity: 'HIGH',
      label: 'No self-service online appointment booking detected',
      evidence:
        'Clients visiting your website cannot pick an open slot or lock in a booking online without calling or waiting for a reply.',
      recommendedOffer: 'Simple self-service booking page with instant confirmation and optional deposit capture',
    });
  }

  if (!hasLeadForm) {
    gaps.push({
      code: 'NO_LEAD_FORM',
      severity: 'MEDIUM',
      label: 'No direct inquiry form on the homepage',
      evidence: 'The homepage does not contain a quick inquiry or callback form for after-hours visitors.',
      recommendedOffer: 'Lightweight lead-capture form synced straight to your email or Google Sheet',
    });
  }

  if (!metaDescMatch) {
    gaps.push({
      code: 'MISSING_META_SEO',
      severity: 'MEDIUM',
      label: 'Missing search description meta tag',
      evidence: 'The homepage is missing a <meta name="description"> tag, which reduces Google click-through rates.',
      recommendedOffer: 'Quick technical SEO & performance cleanup',
    });
  }

  // Sort HIGH severity workflow gaps ahead of MEDIUM technical observations
  gaps.sort((a, b) => (a.severity === 'HIGH' ? 0 : 1) - (b.severity === 'HIGH' ? 0 : 1));

  // Only keep businesses where we detected at least 1 real actionable workflow gap
  if (gaps.length === 0) return null;

  // ===== REAL PUBLIC EMAIL EXTRACTION (NEVER GUESSED!) =====
  let contactEmail = params.knownEmail?.trim().toLowerCase() || '';
  let emailSource: WorkflowLead['emailSource'] = contactEmail ? 'MANUAL_VERIFIED' : 'WEBSITE_HOMEPAGE';

  if (!contactEmail) {
    const homeEmail = extractBestEmailFromHtml(html, domain);
    if (homeEmail) {
      contactEmail = homeEmail;
      emailSource = 'WEBSITE_HOMEPAGE';
    }
  }

  // If homepage had no email, check /contact or /contact-us
  if (!contactEmail) {
    const contactPaths = ['/contact', '/contact-us', '/about'];
    for (const p of contactPaths) {
      try {
        const contactRes = await fetch(`${parsedUrl.origin}${p}`, {
          redirect: 'follow',
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; OlumideWorkflowAudit/1.0)' },
          signal: AbortSignal.timeout(4500),
        });
        if (contactRes.ok) {
          const contactHtml = (await contactRes.text()).slice(0, 80000);
          const found = extractBestEmailFromHtml(contactHtml, domain);
          if (found) {
            contactEmail = found;
            emailSource = 'WEBSITE_CONTACT_PAGE';
            break;
          }
        }
      } catch {
        // Ignore unreachable contact paths
      }
    }
  }

  // Verify MX via DNS-over-HTTPS if an email was found
  let mxVerified = false;
  if (contactEmail) {
    const check = await verifyRecipientEmail(contactEmail);
    mxVerified = check.valid;
    if (!check.valid) {
      // Clear invalid email so we never bounce
      contactEmail = '';
    }
  }

  // Require a verified real contact email for automated discovery leads
  if (!contactEmail && !params.knownEmail) {
    return null;
  }

  const demo = pickMatchedDemo(params.niche, gaps);
  const primaryGap = gaps[0];

  const pitch = await writePersonalizedLeadPitch({
    businessName: params.businessName,
    websiteUrl: finalUrl,
    niche: params.niche,
    region: params.region,
    siteTitle,
    siteSummary,
    gaps,
    matchedRepoName: demo.name,
    matchedRepoDemoUrl: demo.demoUrl,
  });

  return {
    id: `lead-${domain.replace(/[^a-z0-9]/g, '-')}-${Date.now().toString(36)}`,
    businessName: params.businessName,
    websiteUrl: finalUrl,
    domain,
    niche: params.niche,
    region: params.region,
    contactEmail,
    emailSource,
    mxVerified,
    siteTitle,
    siteSummary,
    responseTimeMs,
    httpStatus,
    gaps,
    primaryGapSummary: `${primaryGap.label}: ${primaryGap.evidence}`,
    matchedRepoName: demo.name,
    matchedRepoDemoUrl: demo.demoUrl,
    pitchSubject: pitch.subject,
    pitchBody: pitch.body,
    pitchSource: pitch.source,
    status: 'DRAFT',
    discoveredAt: new Date().toISOString(),
  };
}
