import { ATSMatchAnalysis, RemoteJob } from '@/types/job';
import { DEFAULT_CANDIDATE } from './profile';

export function analyzeATSMatch(job: {
  title: string;
  tags: string[];
  description: string;
}): ATSMatchAnalysis {
  const text = `${job.title} ${job.tags.join(' ')} ${job.description}`.toLowerCase();
  const candidate = DEFAULT_CANDIDATE;

  // Strictly verified skills present in Olumide's actual GitHub repositories
  const candidateKeywords = [
    'typescript', 'javascript', 'next.js', 'nextjs', 'react', 'vite', 'tailwind',
    'node.js', 'nodejs', 'express', 'python', 'fastapi', 'pydantic', 'asyncio',
    'postgresql', 'postgres', 'supabase', 'sql', 'sqlite', 'cloudflare', 'd1',
    'workers', 'paystack', 'webhooks', 'rest', 'api', 'full stack', 'full-stack',
    'backend', 'frontend', 'whatsapp', 'resend', 'email', 'html', 'css', 'git',
  ];

  const commonTechList = [
    'typescript', 'javascript', 'python', 'next.js', 'react', 'vite', 'node.js',
    'express', 'fastapi', 'django', 'flask', 'rails', 'ruby', 'go', 'golang',
    'rust', 'java', 'kotlin', 'swift', 'c#', '.net', 'php', 'laravel',
    'postgresql', 'postgres', 'supabase', 'mysql', 'mongodb', 'redis', 'sql',
    'graphql', 'rest', 'cloudflare', 'aws', 'gcp', 'docker', 'kubernetes',
    'tailwind', 'paystack', 'stripe', 'webhooks', 'whatsapp', 'resend', 'ai', 'llm',
  ];

  const matchingKeywords: string[] = [];
  const missingKeywords: string[] = [];

  for (const tech of commonTechList) {
    if (text.includes(tech)) {
      if (
        candidateKeywords.includes(tech) ||
        candidate.coreStack.some((s) => s.toLowerCase().includes(tech))
      ) {
        matchingKeywords.push(tech);
      } else {
        missingKeywords.push(tech);
      }
    }
  }

  const totalRelevant = matchingKeywords.length + missingKeywords.length;
  let atsScore = 60;
  if (totalRelevant > 0) {
    atsScore = Math.round((matchingKeywords.length / totalRelevant) * 65) + 30;
  }
  atsScore = Math.min(Math.max(atsScore, 35), 96);

  const isPythonFocus = text.includes('python') || text.includes('fastapi');
  const isFrontendFocus = text.includes('frontend') || text.includes('react') || text.includes('next.js');
  const isBackendFocus = text.includes('backend') || text.includes('node.js') || text.includes('express');

  let recommendedHeadline = 'Full-Stack Software Engineer (TypeScript · Next.js · Node.js · Python)';
  if (isPythonFocus && !isFrontendFocus) {
    recommendedHeadline = 'Python & FastAPI Backend Engineer';
  } else if (isFrontendFocus && !isBackendFocus) {
    recommendedHeadline = 'Frontend & Full-Stack Engineer (React · Next.js · TypeScript)';
  } else if (isBackendFocus) {
    recommendedHeadline = 'Full-Stack & Node.js Backend Engineer (Express · Postgres · Webhooks)';
  }

  const matchedStr =
    matchingKeywords.length > 0
      ? matchingKeywords.slice(0, 5).join(', ')
      : 'TypeScript, Next.js, Node.js, and Python/FastAPI';

  const tailoredSummary = `Full-Stack Software Engineer (B.Sc. Mechanical Engineering, Obafemi Awolowo University) building practical web apps, payment/booking backends, and async Python APIs using ${matchedStr}. Shipped real production tools across Next.js App Router, Node.js/Express with HMAC-SHA512 Paystack webhook verification, Supabase/Cloudflare D1 persistence, and FastAPI WhatsApp automation.`;

  return {
    atsScore,
    matchingKeywords,
    missingKeywords: missingKeywords.slice(0, 5),
    recommendedHeadline,
    tailoredSummary,
  };
}

export function generateTailoredCvHtml(
  job: RemoteJob,
  customCandidate?: typeof DEFAULT_CANDIDATE
): string {
  const candidate = customCandidate || DEFAULT_CANDIDATE;
  const ats = analyzeATSMatch(job);

  const jobWords = `${job.title} ${job.tags.join(' ')} ${job.description}`.toLowerCase();
  const sortedProjects = [...candidate.keyProjects].sort((a, b) => {
    let scoreA = 0;
    let scoreB = 0;
    a.relevanceTags.forEach((t) => {
      if (jobWords.includes(t.toLowerCase())) scoreA += 1;
    });
    a.tech.forEach((t) => {
      if (jobWords.includes(t.toLowerCase())) scoreA += 2;
    });
    b.relevanceTags.forEach((t) => {
      if (jobWords.includes(t.toLowerCase())) scoreB += 1;
    });
    b.tech.forEach((t) => {
      if (jobWords.includes(t.toLowerCase())) scoreB += 2;
    });
    return scoreB - scoreA;
  });

  return `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8">
      <title>${candidate.name} — CV Tailored for ${job.company} (${job.title})</title>
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <style>
        @page { size: A4; margin: 10mm 14mm; }
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; font-size: 9.2pt; line-height: 1.42; color: #0f172a; background: #f8fafc; padding: 20px; }
        .cv-card { max-width: 820px; margin: 0 auto; background: #ffffff; padding: 32px 40px; border: 1px solid #e2e8f0; border-radius: 8px; box-shadow: 0 4px 20px rgba(0,0,0,0.05); }
        .no-print { max-width: 820px; margin: 0 auto 14px auto; background: #0f172a; color: white; padding: 12px 20px; border-radius: 8px; display: flex; justify-content: space-between; align-items: center; }
        .btn-print { background: #0284c7; color: white; border: none; padding: 8px 16px; border-radius: 6px; font-weight: 700; cursor: pointer; font-size: 12px; }
        h1 { font-size: 22pt; font-weight: 800; color: #090d16; }
        .headline { font-size: 10.5pt; font-weight: 700; color: #0284c7; margin-top: 2px; }
        .contacts { display: flex; flex-wrap: wrap; gap: 8px 14px; font-size: 8pt; color: #475569; margin-top: 6px; padding-top: 6px; border-top: 1px dashed #cbd5e1; }
        .contacts a { color: #0284c7; text-decoration: none; }
        .section-title { font-size: 8.5pt; font-weight: 800; text-transform: uppercase; letter-spacing: 0.08em; border-bottom: 1.5px solid #0f172a; padding-bottom: 2px; margin: 12px 0 6px 0; }
        .job-item { margin-bottom: 9px; }
        .job-header { display: flex; justify-content: space-between; font-weight: 700; font-size: 9pt; }
        ul { padding-left: 16px; margin-top: 2px; }
        li { font-size: 8pt; color: #334155; margin-bottom: 2px; line-height: 1.38; }
        .badge { background: #e0f2fe; color: #0369a1; padding: 1px 5px; border-radius: 3px; font-family: monospace; font-size: 7.5pt; }
        @media print {
          .no-print { display: none; }
          body { background: white; padding: 0; }
          .cv-card { border: none; box-shadow: none; padding: 0; }
        }
      </style>
    </head>
    <body>
      <div class="no-print">
        <div>
          <strong>ATS Match Rating: ${ats.atsScore}%</strong> · Tailored for <strong>${job.company}</strong> (${job.title})
        </div>
        <button class="btn-print" onclick="window.print()">Print / Save as PDF</button>
      </div>

      <div class="cv-card">
        <header>
          <h1>${candidate.name}</h1>
          <div class="headline">${ats.recommendedHeadline}</div>
          <div class="contacts">
            <span>${candidate.location}</span>
            <span><a href="mailto:${candidate.email}">${candidate.email}</a></span>
            <span><a href="tel:${candidate.phone}">${candidate.phone}</a></span>
            <span><a href="${candidate.portfolioUrl}">Portfolio</a></span>
            <span><a href="${candidate.githubUrl}">GitHub</a></span>
            <span><a href="${candidate.linkedinUrl}">LinkedIn</a></span>
          </div>
        </header>

        <section>
          <div class="section-title">Professional Summary</div>
          <p style="font-size: 8.5pt; color: #334155; line-height: 1.4;">${ats.tailoredSummary}</p>
        </section>

        <section>
          <div class="section-title">Verified Technical Stack</div>
          <p style="font-size: 8pt; color: #475569; line-height: 1.45;">
            <strong>Frontend:</strong> TypeScript, JavaScript (ES6+), Next.js (App Router), React, Vite, Tailwind CSS, HTML5/CSS3<br/>
            <strong>Backend &amp; APIs:</strong> Node.js, Express, Python 3.12, FastAPI, Pydantic v2, AsyncIO, SQLModel<br/>
            <strong>Data &amp; Cloud:</strong> PostgreSQL, Supabase, Cloudflare Workers &amp; D1, Google Sheets API<br/>
            <strong>Integrations:</strong> Paystack Checkout &amp; HMAC-SHA512 Webhooks, Resend API, WhatsApp Cloud API, Leaflet GPS
          </p>
        </section>

        <section>
          <div class="section-title">Selected Shipped Projects</div>
          ${sortedProjects
            .slice(0, 5)
            .map(
              (proj) => `
            <div class="job-item">
              <div class="job-header">
                <span>${proj.name}</span>
                <span class="badge">${proj.tech.slice(0, 3).join(', ')}</span>
              </div>
              <p style="font-size: 8pt; color: #475569; margin: 1px 0;">${proj.description}</p>
              <ul>
                <li><strong>Outcome:</strong> ${proj.metrics}</li>
                <li><strong>Stack:</strong> ${proj.tech.join(' · ')}</li>
              </ul>
            </div>
          `
            )
            .join('')}
        </section>

        <section>
          <div class="section-title">Education</div>
          <div class="job-header">
            <span>B.Sc. Mechanical Engineering</span>
            <span style="font-weight: 500; font-size: 8pt; color: #64748b;">Obafemi Awolowo University (OAU)</span>
          </div>
        </section>
      </div>
    </body>
    </html>
  `;
}
