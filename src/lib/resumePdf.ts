// Pure TypeScript standards-compliant PDF 1.4 resume generator & File-to-base64 utilities.
// Enables real PDF preview and real Gmail PDF attachments both for newly uploaded PDFs
// and for already-saved ApplyPilot AI profile resumes.

import type { ExtractedResumeData, ResumeRecord, UserProfile } from '../../shared/types.ts';

function escapePdfText(text: string): string {
  return text
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapLine(line: string, maxChars = 88): string[] {
  const trimmed = line.replace(/\s+/g, ' ').trim();
  if (!trimmed) return [''];
  if (trimmed.length <= maxChars) return [trimmed];
  const words = trimmed.split(' ');
  const out: string[] = [];
  let current = '';
  for (const w of words) {
    if ((current + ' ' + w).trim().length > maxChars) {
      if (current) out.push(current);
      current = w;
    } else {
      current = (current + ' ' + w).trim();
    }
  }
  if (current) out.push(current);
  return out;
}

export function buildStructuredResumeLines(params: {
  resume?: ResumeRecord | null;
  extracted?: Partial<ExtractedResumeData> | null;
  profile?: Partial<UserProfile> | null;
}): string[] {
  const ex = params.extracted || params.resume?.extractedData || {};
  const prof = params.profile || {};
  const lines: string[] = [];

  const fullName = ex.fullName || prof.fullName || 'Candidate Resume';
  lines.push(fullName.toUpperCase());

  const contactBits = [
    ex.email || prof.email || '',
    ex.phone || prof.mobile || '',
    ex.currentLocation || prof.currentCity || '',
    prof.linkedinUrl || '',
  ].filter(Boolean);
  if (contactBits.length) lines.push(contactBits.join(' | '));
  lines.push('');

  if (ex.professionalSummary || prof.summary) {
    lines.push('PROFESSIONAL SUMMARY');
    lines.push(...wrapLine(ex.professionalSummary || prof.summary || ''));
    lines.push('');
  }

  const allSkills = Array.from(
    new Set([
      ...(ex.technicalSkills || []),
      ...(ex.automationTestingSkills || []),
      ...(ex.programmingLanguages || []),
      ...(ex.frameworks || []),
      ...(ex.toolsAndTechnologies || []),
    ])
  ).filter(Boolean);
  if (allSkills.length > 0) {
    lines.push('TECHNICAL SKILLS');
    lines.push(...wrapLine(allSkills.join(', ')));
    lines.push('');
  }

  if (ex.employmentHistory && ex.employmentHistory.length > 0) {
    lines.push('EXPERIENCE');
    for (const emp of ex.employmentHistory) {
      const dates = [emp.startDate, emp.isCurrent ? 'Present' : emp.endDate].filter(Boolean).join(' - ');
      lines.push(...wrapLine(`${emp.jobTitle} | ${emp.company}${dates ? ` (${dates})` : ''}`));
      for (const h of (emp.highlights || []).slice(0, 4)) {
        lines.push(...wrapLine(`- ${h}`));
      }
      lines.push('');
    }
  }

  if (ex.projects && ex.projects.length > 0) {
    lines.push('PROJECTS');
    for (const p of ex.projects.slice(0, 5)) {
      const tech = p.technologies?.length ? ` [${p.technologies.join(', ')}]` : '';
      lines.push(...wrapLine(`${p.name}${tech}`));
      if (p.description) lines.push(...wrapLine(`  ${p.description}`));
    }
    lines.push('');
  }

  if (ex.education && ex.education.length > 0) {
    lines.push('EDUCATION');
    for (const edu of ex.education) {
      lines.push(
        ...wrapLine(
          `${edu.degree}${edu.fieldOfStudy ? ` in ${edu.fieldOfStudy}` : ''} - ${edu.institution}${edu.graduationYear ? ` (${edu.graduationYear})` : ''}`
        )
      );
    }
    lines.push('');
  }

  // If structured data is sparse, include raw text lines safely
  if (lines.length < 8 && params.resume?.rawText) {
    for (const rawLine of params.resume.rawText.split(/\r?\n/).slice(0, 80)) {
      lines.push(...wrapLine(rawLine));
    }
  }

  return lines.slice(0, 110);
}

export function generateResumePdfBytes(lines: string[]): Uint8Array {
  const LINES_PER_PAGE = 50;
  const pages: string[][] = [];
  for (let i = 0; i < Math.max(1, lines.length); i += LINES_PER_PAGE) {
    pages.push(lines.slice(i, i + LINES_PER_PAGE));
  }

  const objects: string[] = [];
  // 1: Catalog, 2: Pages, 3: Font Helvetica, 4: Font Helvetica-Bold
  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  const pageObjStart = 5;
  const kidsRefs: string[] = [];
  for (let p = 0; p < pages.length; p++) {
    kidsRefs.push(`${pageObjStart + p * 2} 0 R`);
  }
  objects.push(`2 0 obj\n<< /Type /Pages /Kids [${kidsRefs.join(' ')}] /Count ${pages.length} >>\nendobj\n`);
  objects.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');
  objects.push('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n');

  pages.forEach((pageLines, pageIdx) => {
    const pageObjId = pageObjStart + pageIdx * 2;
    const contentObjId = pageObjId + 1;

    const commands: string[] = ['BT'];
    let y = 760;
    pageLines.forEach((line, idx) => {
      const isHeading =
        (pageIdx === 0 && idx === 0) ||
        ['PROFESSIONAL SUMMARY', 'TECHNICAL SKILLS', 'EXPERIENCE', 'PROJECTS', 'EDUCATION'].includes(line);
      const font = isHeading ? '/F2' : '/F1';
      const fontSize = pageIdx === 0 && idx === 0 ? 15 : isHeading ? 11 : 10;
      commands.push(`${font} ${fontSize} Tf`);
      commands.push(`1 0 0 1 46 ${y} Tm`);
      commands.push(`(${escapePdfText(line)}) Tj`);
      y -= pageIdx === 0 && idx === 0 ? 20 : 14;
    });
    commands.push('ET');
    const stream = commands.join('\n');

    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`
    );
    objects.push(
      `${contentObjId} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`
    );
  });

  const encoder = new TextEncoder();
  const header = '%PDF-1.4\n';
  let body = header;
  const offsets: number[] = [0];

  for (const obj of objects) {
    offsets.push(encoder.encode(body).length);
    body += obj;
  }

  const xrefOffset = encoder.encode(body).length;
  body += `xref\n0 ${objects.length + 1}\n`;
  body += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return encoder.encode(body);
}

export function uint8ArrayToBase64Client(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export async function fileToBase64(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  return uint8ArrayToBase64Client(new Uint8Array(buf));
}
