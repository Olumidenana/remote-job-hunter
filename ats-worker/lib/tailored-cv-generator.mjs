import fs from 'fs';
import path from 'path';

const CV_OUTPUT_DIR = path.join(process.cwd(), 'ats-worker', 'output', 'cvs');

const LABELS = {
  en: {
    summary: 'Professional Summary',
    skills: 'Core Technical Stack',
    projects: 'Selected Production Projects',
    education: 'Education',
  },
  de: {
    summary: 'Kurzprofil',
    skills: 'Technischer Schwerpunkt',
    projects: 'Ausgewählte Produktionsprojekte',
    education: 'Ausbildung',
  },
  fr: {
    summary: 'Profil Professionnel',
    skills: 'Compétences Techniques',
    projects: 'Projets en Production',
    education: 'Formation',
  },
  es: {
    summary: 'Resumen Profesional',
    skills: 'Stack Técnico Principal',
    projects: 'Proyectos en Producción',
    education: 'Educación',
  },
};

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function slugify(str = '') {
  return String(str)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 42);
}

/**
 * Builds clean, single-column, ATS-parseable HTML tailored specifically to the target job.
 */
export function buildTailoredCvHtml({ job, research, profile, topProjects, lang = 'en' }) {
  const L = LABELS[lang] || LABELS.en;
  const matchedKeywords = (job.matchedSkills || []).slice(0, 8);
  const tailoredSummary =
    matchedKeywords.length > 0
      ? `${profile.summary} Directly aligned with ${job.company}'s ${job.title} role across ${matchedKeywords.join(', ')}.`
      : profile.summary;

  const projectsHtml = (topProjects || profile.verifiedProjects.slice(0, 4))
    .slice(0, 4)
    .map(
      (p) => `
      <div class="proj">
        <div class="proj-head">
          <strong>${escapeHtml(p.name)}</strong>
          <span class="proj-repo">${escapeHtml(p.repo.replace('https://', ''))}</span>
        </div>
        <div class="proj-tech">${escapeHtml(p.tech.join(' · '))}</div>
        <ul>
          ${p.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('')}
        </ul>
      </div>`
    )
    .join('');

  const skillsHtml = profile.verifiedCoreStacks
    .map(
      (group) =>
        `<div class="skill-row"><strong>${escapeHtml(group.category)}:</strong> ${escapeHtml(
          group.skills.join(', ')
        )}</div>`
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="${escapeHtml(lang)}">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(profile.fullName)} — ${escapeHtml(job.title)}</title>
  <style>
    @page { size: A4; margin: 14mm 15mm; }
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      color: #0f172a;
      font-size: 10pt;
      line-height: 1.42;
      margin: 0;
    }
    header { border-bottom: 2px solid #0f172a; padding-bottom: 8px; margin-bottom: 12px; }
    h1 { font-size: 18pt; margin: 0 0 2px 0; letter-spacing: -0.02em; }
    .headline { font-size: 10.2pt; font-weight: 600; color: #0369a1; margin-bottom: 4px; }
    .contact { font-size: 8.8pt; color: #334155; }
    .contact a { color: #0369a1; text-decoration: none; }
    h2 {
      font-size: 10.5pt;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #0f172a;
      border-bottom: 1px solid #cbd5e1;
      padding-bottom: 2px;
      margin: 12px 0 6px 0;
    }
    p { margin: 0 0 6px 0; }
    .skill-row { margin-bottom: 3px; font-size: 9.5pt; }
    .proj { margin-bottom: 8px; }
    .proj-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
    .proj-repo { font-size: 8.5pt; color: #0369a1; }
    .proj-tech { font-size: 8.7pt; color: #475569; margin-bottom: 2px; }
    ul { margin: 2px 0 0 0; padding-left: 16px; }
    li { margin-bottom: 2px; font-size: 9.4pt; }
    .target-note { font-size: 8.5pt; color: #475569; margin-top: 4px; }
  </style>
</head>
<body>
  <header>
    <h1>${escapeHtml(profile.fullName)}</h1>
    <div class="headline">${escapeHtml(job.title)} Candidate · ${escapeHtml(profile.headline)}</div>
    <div class="contact">
      ${escapeHtml(profile.location)} · ${escapeHtml(profile.email)} · ${escapeHtml(profile.phone)}<br/>
      Portfolio: <a href="${escapeHtml(profile.portfolioUrl)}">${escapeHtml(profile.portfolioUrl.replace('https://', ''))}</a> ·
      GitHub: <a href="${escapeHtml(profile.githubUrl)}">${escapeHtml(profile.githubUrl.replace('https://', ''))}</a> ·
      LinkedIn: <a href="${escapeHtml(profile.linkedinUrl)}">${escapeHtml(profile.linkedinUrl.replace('https://', ''))}</a>
    </div>
  </header>

  <section>
    <h2>${escapeHtml(L.summary)}</h2>
    <p>${escapeHtml(tailoredSummary)}</p>
    ${research?.fetched ? `<p class="target-note">Tailored for ${escapeHtml(job.company)} (${escapeHtml(research.websiteUrl || '')})</p>` : ''}
  </section>

  <section>
    <h2>${escapeHtml(L.skills)}</h2>
    ${skillsHtml}
  </section>

  <section>
    <h2>${escapeHtml(L.projects)}</h2>
    ${projectsHtml}
  </section>

  <section>
    <h2>${escapeHtml(L.education)}</h2>
    <div><strong>${escapeHtml(profile.education.institution)}</strong> — ${escapeHtml(profile.education.degree)} (${escapeHtml(profile.education.location)})</div>
  </section>
</body>
</html>`;
}

/**
 * Generates a real per-job ATS-clean PDF CV using an existing Playwright browser instance.
 * Falls back cleanly to saving the HTML + returning Olumide's verified static PDF if browser is unavailable.
 */
export async function generateTailoredPdfCv({ browser, job, research, profile, topProjects, lang = 'en' }) {
  if (!fs.existsSync(CV_OUTPUT_DIR)) {
    fs.mkdirSync(CV_OUTPUT_DIR, { recursive: true });
  }

  const baseName = `Olumide_CV_${slugify(job.company)}_${slugify(job.title)}_${lang}`;
  const htmlPath = path.join(CV_OUTPUT_DIR, `${baseName}.html`);
  const pdfPath = path.join(CV_OUTPUT_DIR, `${baseName}.pdf`);

  const html = buildTailoredCvHtml({ job, research, profile, topProjects, lang });
  fs.writeFileSync(htmlPath, html, 'utf-8');

  if (browser) {
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await page.setContent(html, { waitUntil: 'load' });
      await page.pdf({
        path: pdfPath,
        format: 'A4',
        printBackground: true,
        margin: { top: '12mm', right: '14mm', bottom: '12mm', left: '14mm' },
      });
      return { pdfPath, htmlPath, tailored: true };
    } finally {
      await context.close();
    }
  }

  const fallbackPdf = path.join(
    process.cwd(),
    'public',
    'cv',
    'Olumide_Adeyemi-Nana_FullStack_Systems_Architect_CV.pdf'
  );
  return { pdfPath: fallbackPdf, htmlPath, tailored: false };
}
