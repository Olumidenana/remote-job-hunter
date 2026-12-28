import { WebsiteAuditFinding } from '@/types/job';
import { getCloudflareEnv } from './cf-env';
import { DEFAULT_CANDIDATE } from './profile';

interface LeadPitchInput {
  businessName: string;
  websiteUrl: string;
  niche: string;
  region: string;
  siteTitle: string;
  siteSummary: string;
  gaps: WebsiteAuditFinding[];
  matchedRepoName: string;
  matchedRepoDemoUrl: string;
}

export interface GeneratedLeadPitch {
  subject: string;
  body: string;
  source: 'WORKERS_AI' | 'GROUNDED_TEMPLATE';
}

function buildGroundedFallbackPitch(input: LeadPitchInput): GeneratedLeadPitch {
  const topGap = input.gaps[0];
  const isNigeria = input.region.toLowerCase().includes('nigeria') || input.region.toLowerCase().includes('lagos') || input.region.toLowerCase().includes('abuja');
  const paymentNote = isNigeria ? 'Paystack + WhatsApp confirmation' : 'online booking/checkout';

  let gapSentence = `I was looking through ${input.websiteUrl} today and noticed ${topGap.label.toLowerCase()} — ${topGap.evidence}`;
  if (topGap.code === 'WHATSAPP_MANUAL_ONLY') {
    gapSentence = `I checked out ${input.websiteUrl} today and noticed customers currently have to message on WhatsApp to confirm availability or place orders manually.`;
  } else if (topGap.code === 'NO_ONLINE_CHECKOUT') {
    gapSentence = `I was checking ${input.websiteUrl} today and noticed visitors can browse your page, but there isn't a quick online checkout for customers who want to order and pay immediately.`;
  } else if (topGap.code === 'NO_ONLINE_BOOKING') {
    gapSentence = `I checked ${input.websiteUrl} today and noticed visitors can't pick an appointment slot directly online without calling or waiting on a reply.`;
  } else if (topGap.code === 'SLOW_LOAD') {
    const secs = topGap.label.match(/[\d.]+s/)?.[0] || 'several seconds';
    gapSentence = `I opened ${input.websiteUrl} on my phone today and noticed the homepage took about ${secs} just to respond, which makes mobile customers drop off before browsing or ordering.`;
  } else if (topGap.code === 'NO_MOBILE_VIEWPORT') {
    gapSentence = `I opened ${input.websiteUrl} on mobile today and noticed the layout isn't scaled for phone screens (missing mobile viewport setup), which makes it harder for customers to browse or order on their phones.`;
  } else if (topGap.code === 'NO_HTTPS') {
    gapSentence = `I visited ${input.websiteUrl} today and noticed the site still opens over plain HTTP (showing a "Not Secure" browser warning to visitors).`;
  }

  let solutionSentence = `I'm Olumide, a full-stack web developer. I recently built a working ${input.matchedRepoName} (${paymentNote}, automatic order/booking tracking, and clean mobile UX) that solves this exact bottleneck without heavy monthly software fees.`;
  if (topGap.code === 'NO_HTTPS' || topGap.code === 'NO_MOBILE_VIEWPORT') {
    solutionSentence = `I'm Olumide, a full-stack web developer. I help businesses move onto fast, secure HTTPS mobile websites—with optional ${paymentNote} built in—without expensive agency retainers.`;
  }

  const subject = `Quick idea for ${input.businessName}'s website`;

  const body = `Hi ${input.businessName} team,

${gapSentence}

${solutionSentence}

If you'd like, I can put together a quick 60-second preview using ${input.businessName}'s real services so you can see how it feels—no commitment at all. Worth sending over?

Best,
${DEFAULT_CANDIDATE.name}
Portfolio: ${DEFAULT_CANDIDATE.portfolioUrl}
WhatsApp / Phone: ${DEFAULT_CANDIDATE.phone}`;

  return {
    subject,
    body,
    source: 'GROUNDED_TEMPLATE',
  };
}

/**
 * Generates a short, natural, human-sounding email grounded ONLY in real verified website
 * audit findings. Uses Cloudflare Workers AI when bound on Cloudflare Workers, with a clean
 * human fallback locally.
 */
export async function writePersonalizedLeadPitch(
  input: LeadPitchInput
): Promise<GeneratedLeadPitch> {
  const fallback = buildGroundedFallbackPitch(input);
  const ai = getCloudflareEnv()?.AI;
  if (!ai) return fallback;

  const topGapsText = input.gaps
    .slice(0, 2)
    .map((g) => `- ${g.label}: ${g.evidence}`)
    .join('\n');

  const systemPrompt = `You write short, plain, natural cold emails on behalf of Olumide Adeyemi-Nana, a practical full-stack software developer from Lagos, Nigeria.
STRICT RULES:
1. Sound like a real human writing a 1-on-1 email from Gmail — warm, concise, direct, zero corporate hype.
2. NEVER use banned buzzwords: "synergy", "sovereign", "architectural vulnerability", "game-changer", "I hope this email finds you well", "cutting-edge", "leverage", "unleash", "elevate".
3. NEVER invent problems or fake stats. ONLY reference the exact verified website finding provided below.
4. Keep the email body between 75 and 115 words total.
5. End with a low-friction question offering to send a quick 60-second preview using their brand name.
6. Return ONLY valid JSON with keys "subject" (4-8 words, lowercase/natural, no clickbait or ALL CAPS) and "body" (plain text email including sign-off).`;

  const userPrompt = `Business Name: ${input.businessName}
Website: ${input.websiteUrl}
Niche & Location: ${input.niche} (${input.region})
Homepage Title: ${input.siteTitle}
Homepage Snippet: ${input.siteSummary}
Verified Website Gaps Found:
${topGapsText}
Relevant Work Olumide Already Built: ${input.matchedRepoName} (${input.matchedRepoDemoUrl})
Portfolio: ${DEFAULT_CANDIDATE.portfolioUrl}
Phone/WhatsApp: ${DEFAULT_CANDIDATE.phone}

Write the JSON {"subject": "...", "body": "..."} now.`;

  try {
    const result = await ai.run('@cf/meta/llama-3.1-8b-instruct', {
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      max_tokens: 320,
      temperature: 0.45,
    });

    const raw =
      result?.response ||
      result?.choices?.[0]?.message?.content ||
      '';

    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return fallback;

    const parsed = JSON.parse(jsonMatch[0]) as { subject?: string; body?: string };
    const subject = (parsed.subject || '').trim();
    const body = (parsed.body || '').trim();

    if (subject.length >= 8 && subject.length <= 90 && body.length >= 120 && body.length <= 1200) {
      return {
        subject,
        body,
        source: 'WORKERS_AI',
      };
    }
  } catch (err) {
    console.warn('[WORKERS AI] Pitch generation fallback triggered:', err);
  }

  return fallback;
}
