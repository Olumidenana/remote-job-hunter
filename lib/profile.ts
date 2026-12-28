import { CandidateProfile } from '@/types/job';

export const DEFAULT_CANDIDATE: CandidateProfile = {
  name: 'Olumide Adeyemi-Nana',
  headline: 'Full-Stack Software Engineer (TypeScript · Next.js · Node.js · Python/FastAPI)',
  email: 'olumideadeyeminana@gmail.com',
  phone: '+234 814 964 0122',
  location: 'Lagos / Osun, Nigeria (WAT / GMT+1 · Full Europe & US-Morning Overlap)',
  portfolioUrl: 'https://olumidenana.github.io/olumide-portfolio/',
  githubUrl: 'https://github.com/Olumidenana',
  linkedinUrl: 'https://www.linkedin.com/in/olumideadeyemi-nana',
  coreStack: [
    'TypeScript',
    'Next.js (App Router)',
    'React + Vite',
    'Tailwind CSS',
    'Node.js + Express',
    'Python 3.12',
    'FastAPI + Pydantic v2',
    'PostgreSQL / Supabase',
    'Cloudflare Workers & D1',
    'Paystack Webhooks (HMAC-SHA512)',
    'Google Sheets API',
    'WhatsApp Workflow Automation',
  ],
  specialties: [
    'Full-Stack Web Applications (Next.js App Router, React, TypeScript, Tailwind CSS)',
    'SMB Ordering, Booking & Payment Backends (Node.js/Express, Paystack HMAC-SHA512, Supabase & Google Sheets)',
    'Async Python APIs & AI Workflow Backends (FastAPI, Pydantic v2, AsyncIO, SQLModel)',
    'Cloudflare Workers, D1 Serverless Databases & Automated Background Jobs',
    'Multilingual WhatsApp Assistants & Business Workflow Automation',
  ],
  cvFiles: {
    fullStack: {
      name: 'Full-Stack Software Engineer CV (PDF)',
      filename: 'Olumide_Adeyemi-Nana_FullStack_Systems_Architect_CV.pdf',
      url: '/cv/Olumide_Adeyemi-Nana_FullStack_Systems_Architect_CV.pdf',
    },
    quant: {
      name: 'Python & Data Systems Engineer CV (PDF)',
      filename: 'Olumide_Adeyemi-Nana_Quant_Algorithmic_Engineer_CV.pdf',
      url: '/cv/Olumide_Adeyemi-Nana_Quant_Algorithmic_Engineer_CV.pdf',
    },
    german: {
      name: 'German Full-Stack Engineer Lebenslauf (PDF)',
      filename: 'Olumide_Adeyemi-Nana_Systems_Architect_Lebenslauf_DE.pdf',
      url: '/cv/Olumide_Adeyemi-Nana_Systems_Architect_Lebenslauf_DE.pdf',
    },
  },
  keyProjects: [
    {
      name: 'SMB Ordering, Booking & Paystack Checkout Suite',
      description:
        'End-to-end ordering, appointment booking, and payment backends for food vendors, skincare stores, and salons—built with Node.js/Express, raw-body HMAC-SHA512 Paystack webhook verification, Supabase SQL schemas, and automatic Google Sheets order syncing.',
      metrics:
        'Live Paystack checkout + signature-verified webhooks replacing manual WhatsApp/DM order tracking',
      tech: ['Node.js', 'Express', 'Paystack API', 'Supabase', 'PostgreSQL', 'Google Sheets API', 'JavaScript'],
      relevanceTags: [
        'ecommerce',
        'fintech',
        'payments',
        'paystack',
        'booking',
        'nodejs',
        'express',
        'backend',
        'fullstack',
        'webhooks',
        'smb',
        'salon',
        'restaurant',
        'food',
        'store',
      ],
    },
    {
      name: 'AutoCare AI · Multilingual WhatsApp Diagnostic Assistant',
      description:
        'Async Python 3.12 + FastAPI customer diagnostic and retention assistant built for automotive dealerships and drivers, supporting English, Nigerian Pidgin, Yoruba, and Igbo over WhatsApp without extra hardware.',
      metrics:
        'Structured FastAPI + SQLModel/aiosqlite backend with multilingual symptom-to-service routing',
      tech: ['Python 3.12', 'FastAPI', 'Pydantic v2', 'AsyncIO', 'SQLModel', 'WhatsApp Cloud API'],
      relevanceTags: [
        'python',
        'fastapi',
        'ai',
        'llm',
        'whatsapp',
        'automation',
        'chatbot',
        'automotive',
        'dealership',
        'backend',
        'api',
      ],
    },
    {
      name: 'Motion OAU & Ojaja Cinemas Booking Platforms',
      description:
        'Real-time campus transit tracking app built with Next.js, TypeScript, Leaflet GPS, and Supabase pub/sub, alongside a cinema seat-selection and Paystack QR ticketing frontend.',
      metrics:
        'Live mobile-friendly booking and real-time map tracking interfaces deployed on Cloudflare Workers',
      tech: ['Next.js', 'TypeScript', 'React', 'Supabase', 'Leaflet', 'Tailwind CSS', 'Paystack'],
      relevanceTags: [
        'nextjs',
        'react',
        'typescript',
        'frontend',
        'fullstack',
        'supabase',
        'realtime',
        'booking',
        'maps',
        'cinema',
        'mobile',
      ],
    },
    {
      name: 'Remote Job Hunter & Live Workflow Gap Auditor',
      description:
        'Full-stack Next.js 15 + TypeScript + Cloudflare Workers/D1 platform that scans remote engineering feeds, audits business websites for real conversion and workflow gaps, and drafts grounded personalized outreach.',
      metrics:
        'Cloudflare D1 persistent deduplication, DNS-over-HTTPS MX checks, and scheduled Worker automation',
      tech: ['Next.js 15', 'TypeScript', 'React 19', 'Cloudflare Workers', 'Cloudflare D1', 'Tailwind CSS'],
      relevanceTags: [
        'nextjs',
        'typescript',
        'react',
        'cloudflare',
        'workers',
        'automation',
        'saas',
        'fullstack',
        'ai',
        'email',
      ],
    },
    {
      name: 'Resend Mission Control & Email Linter Utilities',
      description:
        'Developer email diagnostics, inbound webhook inspection, and HTML email linting utilities built in clean Vanilla JS / Node ESM to catch broken layouts and deliverability issues before sending.',
      metrics:
        'Zero-dependency Node ESM utilities and real-time email webhook telemetry dashboards',
      tech: ['JavaScript', 'Node.js', 'HTML/CSS', 'Resend API', 'DNS Diagnostics', 'Webhooks'],
      relevanceTags: ['email', 'resend', 'developer-tools', 'javascript', 'nodejs', 'webhooks', 'api'],
    },
    {
      name: 'School Portal OS & Business Brand Storefronts',
      description:
        'Responsive web portals and luxury brand storefronts (Joie Cakes, Mahro Empire, School Portal OS) built with React + Vite + Tailwind CSS and clean static hosting for fast mobile load times.',
      metrics:
        'Fast static Vite/Tailwind deployments built for mobile conversion and low-bandwidth reliability',
      tech: ['React', 'Vite', 'Tailwind CSS', 'JavaScript', 'HTML5', 'CSS3'],
      relevanceTags: ['react', 'vite', 'frontend', 'ui', 'tailwind', 'school', 'bakery', 'ecommerce', 'landing'],
    },
    {
      name: 'ICT Flux Desk & Lean Sentinel (Python Async Telemetry)',
      description:
        'Python 3.12 async services and MetaTrader 5 charting dashboards pairing FastAPI, Pydantic v2, NumPy, and lightweight-charts.js for live signal monitoring.',
      metrics:
        'Typed async Python data pipelines and interactive browser charting dashboards',
      tech: ['Python 3.12', 'FastAPI', 'AsyncIO', 'Pydantic v2', 'MetaTrader5', 'lightweight-charts.js'],
      relevanceTags: ['python', 'data', 'trading', 'fintech', 'charts', 'analytics', 'fastapi', 'backend'],
    },
  ],
};

export async function fetchLiveGitHubProfile(): Promise<{
  publicRepos: number;
  recentProjects: string[];
  lastUpdated: string;
  latestPushedRepo?: string;
  latestPushedAt?: string;
}> {
  const headers: Record<string, string> = {
    'User-Agent': 'RemoteJobHunter/2.0',
    Accept: 'application/vnd.github.v3+json',
  };

  if (process.env.GITHUB_TOKEN) {
    headers['Authorization'] = `token ${process.env.GITHUB_TOKEN}`;
  }

  try {
    const res = await fetch('https://api.github.com/users/Olumidenana/repos?sort=pushed&per_page=30', {
      headers,
      next: { revalidate: 300 },
    });

    if (res.ok) {
      const repos = await res.json();
      if (Array.isArray(repos) && repos.length > 0) {
        return {
          publicRepos: repos.length,
          recentProjects: repos.slice(0, 10).map((r: { name: string }) => r.name),
          lastUpdated: new Date().toISOString(),
          latestPushedRepo: repos[0]?.name,
          latestPushedAt: repos[0]?.pushed_at,
        };
      }
    }
  } catch (err) {
    console.error('Failed to fetch live GitHub stats:', err);
  }

  return {
    publicRepos: 27,
    recentProjects: [
      'remote-job-hunter',
      'olumide-portfolio',
      'autocare-ai',
      'food-vendor-ordering',
      'beauty-salon-booking',
      'skincare-brand-store',
      'ojaja-cinemas',
    ],
    lastUpdated: new Date().toISOString(),
    latestPushedRepo: 'remote-job-hunter',
    latestPushedAt: new Date().toISOString(),
  };
}

let cachedDynamicProfile: CandidateProfile | null = null;
let lastSyncTime = 0;
const CACHE_TTL_MS = 5 * 60 * 1000;

export async function getDynamicCandidateProfile(forceRefresh = false): Promise<CandidateProfile> {
  const now = Date.now();
  if (!forceRefresh && cachedDynamicProfile && now - lastSyncTime < CACHE_TTL_MS) {
    return cachedDynamicProfile;
  }

  // Keep verified curated projects primary so unverified auto-guessed labels never pollute pitches
  cachedDynamicProfile = DEFAULT_CANDIDATE;
  lastSyncTime = now;
  return DEFAULT_CANDIDATE;
}
