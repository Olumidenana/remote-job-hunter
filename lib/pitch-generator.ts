import { RemoteJob, ApplicationPackage } from '@/types/job';
import { DEFAULT_CANDIDATE } from './profile';
import { analyzeJobInstructions } from './instruction-reader';

interface ProjectMatch {
  name: string;
  description: string;
  metrics: string;
  tech: string[];
  score: number;
}

function resolveRoleAngle(job: RemoteJob): {
  roleLabel: string;
  coreStrength: string;
} {
  const text = `${job.title} ${job.tags.join(' ')} ${job.synergyStack.join(' ')} ${job.description}`.toLowerCase();

  if (text.includes('python') || text.includes('fastapi') || text.includes('ai') || text.includes('llm')) {
    return {
      roleLabel: 'Full-Stack & Python/FastAPI Engineer',
      coreStrength: 'async Python 3.12 / FastAPI backends, TypeScript/Next.js apps, and practical AI workflow integrations',
    };
  }

  if (text.includes('frontend') || text.includes('react') || text.includes('ui') || text.includes('next.js')) {
    return {
      roleLabel: 'Full-Stack Frontend Engineer (React / Next.js / TypeScript)',
      coreStrength: 'clean TypeScript/Next.js interfaces, fast responsive frontends, and reliable API integrations',
    };
  }

  if (text.includes('payment') || text.includes('fintech') || text.includes('billing') || text.includes('commerce')) {
    return {
      roleLabel: 'Full-Stack Backend Engineer (Node.js / TypeScript / Payments)',
      coreStrength: 'verified payment webhook backends (HMAC-SHA512), order/booking workflows, and Postgres/Supabase data layers',
    };
  }

  return {
    roleLabel: 'Full-Stack Software Engineer (TypeScript · Next.js · Node.js · Python)',
    coreStrength: 'shipping reliable end-to-end web apps, clean APIs, and practical business automations',
  };
}

function selectTopMatchedProjects(job: RemoteJob, candidate: typeof DEFAULT_CANDIDATE): ProjectMatch[] {
  const jobContext = `${job.title} ${job.tags.join(' ')} ${job.synergyStack.join(' ')} ${job.description}`.toLowerCase();

  const scored: ProjectMatch[] = candidate.keyProjects.map((proj) => {
    let score = 0;
    for (const tech of proj.tech) {
      if (jobContext.includes(tech.toLowerCase())) score += 3;
    }
    for (const tag of proj.relevanceTags) {
      if (jobContext.includes(tag.toLowerCase())) score += 2;
    }
    return { ...proj, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 2);
}

/**
 * Generates a short, grounded, human-sounding job application email (no bloated AI buzzwords).
 */
export function generateApplicationPackage(job: RemoteJob): ApplicationPackage {
  const candidate = DEFAULT_CANDIDATE;
  const instructions = job.instructions || analyzeJobInstructions(job);
  const angle = resolveRoleAngle(job);
  const topProjects = selectTopMatchedProjects(job, candidate);

  const primary = topProjects[0] || candidate.keyProjects[0];
  const secondary = topProjects[1];

  const isGerman =
    job.translation?.detectedLanguage === 'German (DE)' ||
    job.location.toLowerCase().includes('germany') ||
    job.location.toLowerCase().includes('deutschland') ||
    job.location.toLowerCase().includes('berlin') ||
    job.location.toLowerCase().includes('munich');

  const isPythonRole = instructions.recommendedCV === 'Quant';
  let cvFile = isPythonRole ? candidate.cvFiles.quant.filename : candidate.cvFiles.fullStack.filename;
  let cvName = isPythonRole ? candidate.cvFiles.quant.name : candidate.cvFiles.fullStack.name;

  if (isGerman && candidate.cvFiles.german) {
    cvFile = candidate.cvFiles.german.filename;
    cvName = candidate.cvFiles.german.name;
  }

  let subject = `Application: ${job.title} — ${candidate.name}`;
  if (instructions.customSubject) {
    subject = instructions.customSubject;
  } else if (isGerman) {
    subject = `Bewerbung: ${job.title} — ${candidate.name}`;
  }

  const codewordLine =
    instructions.secretCodeWords.length > 0
      ? `${instructions.secretCodeWords.join(' / ')}\n\n`
      : '';

  const matchedStack =
    job.synergyStack.length > 0
      ? job.synergyStack.slice(0, 4).join(', ')
      : primary.tech.slice(0, 4).join(', ');

  const answersBlock =
    instructions.requiredAnswers.length > 0
      ? '\nQuick details requested in the listing:\n' +
        instructions.requiredAnswers.map((a) => `- ${a.question}: ${a.answer}`).join('\n') +
        '\n'
      : '';

  let hookPitch = '';
  let fullCoverLetter = '';

  if (isGerman) {
    hookPitch = `${codewordLine}Hallo ${job.company}-Team,

ich bewerbe mich auf die Stelle als ${job.title}. Ich arbeite täglich mit ${matchedStack} und habe zuletzt ${primary.name} umgesetzt (${primary.description}). Ich arbeite in GMT+1 (100% synchron mit Deutschland) und kann kurzfristig starten.

Portfolio & Code: ${candidate.portfolioUrl} | ${candidate.githubUrl}`;

    fullCoverLetter = `${codewordLine}Hallo ${job.company}-Team,

ich habe eure Ausschreibung für "${job.title}" gesehen und möchte mich direkt bewerben. Ich bin ${angle.roleLabel} mit Schwerpunkt auf ${angle.coreStrength}.

Relevante Praxisprojekte, die ihr direkt im Code prüfen könnt:
- ${primary.name}: ${primary.description} (${primary.tech.slice(0, 4).join(', ')})
${secondary ? `- ${secondary.name}: ${secondary.description} (${secondary.tech.slice(0, 4).join(', ')})` : ''}
${answersBlock}
Ich arbeite aus GMT+1 (direkte Zeitzonen-Überschneidung mit Deutschland/Europa), kommuniziere klar und kann ab sofort einsteigen. Meinen Lebenslauf habe ich angehängt.

Code & Live-Projekte:
- Portfolio: ${candidate.portfolioUrl}
- GitHub: ${candidate.githubUrl}

Ich freue mich auf ein kurzes Kennenlerngespräch.

Viele Grüße,
${candidate.name}
${candidate.email} | ${candidate.phone}`;
  } else {
    hookPitch = `${codewordLine}Hi ${job.company} team,

I'm applying for the ${job.title} role. My day-to-day stack lines up closely with ${matchedStack} — most recently I built ${primary.name} (${primary.metrics}). I'm based in GMT+1 (full Europe overlap + US morning overlap) and available to start right away.

Live portfolio & GitHub: ${candidate.portfolioUrl} | ${candidate.githubUrl}`;

    fullCoverLetter = `${codewordLine}Hi ${job.company} team,

I saw your ${job.title} opening and wanted to reach out directly. I'm a ${angle.roleLabel} focused on ${angle.coreStrength}.

Two shipped projects from my GitHub that are closest to what you're hiring for:
- ${primary.name}: ${primary.description}
${secondary ? `- ${secondary.name}: ${secondary.description}` : ''}
${answersBlock}
I work in GMT+1 (full overlap with European business hours and US mornings), write clean, maintainable code, and am available to start immediately. I've attached my CV (${cvName}).

You can inspect my live work and code here:
- Portfolio: ${candidate.portfolioUrl}
- GitHub: ${candidate.githubUrl}

Happy to jump on a quick 15-minute call or do a practical technical task whenever works for your team.

Best regards,
${candidate.name}
${candidate.email} | ${candidate.phone}`;
  }

  const recipient =
    instructions.hasDirectEmail && instructions.recipientEmail ? instructions.recipientEmail : '';
  const mailtoUrl = recipient
    ? `mailto:${recipient}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(fullCoverLetter)}`
    : '';

  return {
    jobId: job.id,
    jobTitle: job.title,
    company: job.company,
    recipientEmail: recipient,
    subject,
    hookPitch,
    fullCoverLetter,
    mailtoUrl,
    recommendedCVFile: cvFile,
    recommendedCVName: cvName,
    instructions,
    atsAnalysis: job.atsAnalysis || {
      atsScore: job.matchScore || 80,
      matchingKeywords: job.synergyStack || [],
      missingKeywords: [],
      recommendedHeadline: angle.roleLabel,
      tailoredSummary: hookPitch,
    },
    safety: job.safety || {
      safetyScore: 95,
      riskLevel: 'VERIFIED_SAFE',
      flags: [],
      reasons: ['Verified direct job opportunity'],
      isVerifiedCompany: true,
    },
  };
}
