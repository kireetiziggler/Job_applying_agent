import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildDeterministicRoleProfile,
  classifyPostingFreshness,
  computeDeterministicMatchFallback,
  computeIst24HourWindow,
  extractPublicHrEmail,
  extractPublishedExperienceRange,
  extractPublishedSalaryRange,
  resolveDirectApplicationUrl,
} from '../services/directJobDiscovery.ts';
import {
  buildMimeEmail,
  sanitizeHeaderValue,
  sendEmailViaGmailApi,
  validateGmailSendInput,
} from '../services/gmailService.ts';
import {
  buildStructuredResumeLines,
  generateResumePdfBytes,
  uint8ArrayToBase64Client,
} from '../src/lib/resumePdf.ts';
import worker from '../cloudflare/worker.ts';

describe('Direct Job Links — Asia/Kolkata 24-Hour Freshness Integrity', () => {
  it('computes an exact 24-hour window in Asia/Kolkata (IST)', () => {
    const fixedNow = new Date('2026-05-10T10:00:00.000Z');
    const win = computeIst24HourWindow(fixedNow);

    expect(win.timezone).toBe('Asia/Kolkata');
    expect(win.windowEndMs - win.windowStartMs).toBe(24 * 60 * 60 * 1000);
    expect(win.windowStartIst).toContain('IST');
    expect(win.windowEndIst).toContain('IST');
  });

  it('classifies postings strictly as verified_24h, older_than_24h, or unverified_date (never faking freshness)', () => {
    const fixedNow = new Date('2026-05-10T10:00:00.000Z');
    const win = computeIst24HourWindow(fixedNow);

    const recent = classifyPostingFreshness({
      originalPostedAt: '2026-05-10T04:00:00.000Z', // 6 hours ago
      hasVerifiedPostedDate: true,
      window: win,
    });
    expect(recent.freshnessStatus).toBe('verified_24h');
    expect(recent.postedAtIst).toContain('IST');

    const older = classifyPostingFreshness({
      originalPostedAt: '2026-05-08T10:00:00.000Z', // 48 hours ago
      hasVerifiedPostedDate: true,
      window: win,
    });
    expect(older.freshnessStatus).toBe('older_than_24h');

    const unverified = classifyPostingFreshness({
      originalPostedAt: '',
      hasVerifiedPostedDate: false,
      window: win,
    });
    expect(unverified.freshnessStatus).toBe('unverified_date');
    expect(unverified.postedAtIst).toBe('Posting date unverified');
  });
});

describe('Direct Job Links — Public HR Email Extraction, Salary/Experience & Direct URLs', () => {
  it('extracts genuine publicly listed recruiter emails and prefers HR/talent prefixes', () => {
    const result = extractPublicHrEmail(
      'Questions? Contact general@acme.in or send your CV directly to talent.india@acme.in.',
      'Greenhouse'
    );
    expect(result.hrEmailVerified).toBe(true);
    expect(result.hrEmail).toBe('talent.india@acme.in');
    expect(result.hrEmailSource).toContain('Greenhouse');
  });

  it('rejects noreply/support/placeholder addresses and never guesses hr@company.com when absent', () => {
    const blocked = extractPublicHrEmail(
      'Automated notices come from noreply@acme.in. Privacy: privacy@acme.in. Example: hr@example.com.'
    );
    expect(blocked.hrEmailVerified).toBe(false);
    expect(blocked.hrEmail).toBe('');

    const none = extractPublicHrEmail('Apply online via our careers portal today. Great culture in Bengaluru.');
    expect(none.hrEmailVerified).toBe(false);
    expect(none.hrEmail).toBe('');
  });

  it('extracts published salary & experience honestly and returns Not disclosed / Not specified when absent', () => {
    expect(extractPublishedSalaryRange('', 'Compensation range is ₹18 – 28 LPA plus ESOPs.')).toContain('18');
    expect(extractPublishedSalaryRange('', 'Competitive market compensation and benefits.')).toBe('Not disclosed');

    expect(extractPublishedExperienceRange('', 'Requires 3 - 6 years of backend engineering experience.')).toBe(
      '3 – 6 years'
    );
    expect(extractPublishedExperienceRange('', 'We welcome passionate engineers.')).toBe('Not specified');
  });

  it('resolves direct ATS application URLs cleanly for Greenhouse and Lever', () => {
    expect(
      resolveDirectApplicationUrl('greenhouse_public', 'https://boards.greenhouse.io/razorpay/jobs/12345')
    ).toBe('https://boards.greenhouse.io/razorpay/jobs/12345#app');

    expect(
      resolveDirectApplicationUrl('lever_public', 'https://jobs.lever.co/cred/abc-def-123')
    ).toBe('https://jobs.lever.co/cred/abc-def-123/apply');
  });
});

describe('Direct Job Links — Zero Hardcoded Role Bias & Match Fallback', () => {
  it('derives role profile strictly from the candidate resume without hardcoded QA/SDET defaults', () => {
    const profile = buildDeterministicRoleProfile({
      resumeData: {
        fullName: 'Ananya Rao',
        currentLocation: 'Mumbai',
        totalYearsOfExperience: 5,
        technicalSkills: ['Product Strategy', 'SQL', 'A/B Testing', 'Figma'],
        employmentHistory: [
          {
            company: 'FinStack',
            jobTitle: 'Senior Product Manager',
            location: 'Mumbai',
            startDate: '2022',
            endDate: 'Present',
            isCurrent: true,
            highlights: [],
          },
        ],
      },
      profile: {},
      preferences: {},
    });

    expect(profile.primaryRole).toBe('Senior Product Manager');
    expect(profile.coreSkills).toContain('Product Strategy');
    expect(profile.primaryRole.toLowerCase()).not.toContain('sdet');
  });

  it('scores skill overlap deterministically without inflating unrelated jobs', () => {
    const strong = computeDeterministicMatchFallback({
      job: {
        title: 'Senior Full-Stack Engineer (React, TypeScript, Node.js)',
        company: 'Acme Cloud',
        location: 'Bengaluru, Karnataka',
        workMode: 'Hybrid',
        salaryRange: '₹22 – 30 LPA',
        description: 'Build apps with React, TypeScript, Node.js, PostgreSQL, Docker, and REST APIs.',
      },
      candidateSkills: ['React', 'TypeScript', 'Node.js', 'PostgreSQL', 'Docker'],
      primaryRole: 'Full-Stack Engineer',
      secondaryRoles: ['Frontend Engineer'],
      preferredLocations: ['Bengaluru'],
    });

    const weak = computeDeterministicMatchFallback({
      job: {
        title: 'SAP ABAP Consultant',
        company: 'Legacy Corp',
        location: 'Chennai',
        workMode: 'Office',
        salaryRange: 'Not disclosed',
        description: 'SAP S/4HANA ABAP modules and ERP migration.',
      },
      candidateSkills: ['React', 'TypeScript', 'Node.js', 'PostgreSQL', 'Docker'],
      primaryRole: 'Full-Stack Engineer',
      secondaryRoles: [],
      preferredLocations: ['Bengaluru'],
    });

    expect(strong.overallScore).toBeGreaterThan(weak.overallScore);
    expect(strong.matchedSkills).toEqual(expect.arrayContaining(['React', 'TypeScript', 'Node.js']));
  });
});

describe('Direct Job Links — PDF Generation, RFC 2822 MIME & Gmail API Send', () => {
  it('generates a valid standards-compliant PDF 1.4 document with %PDF header', () => {
    const lines = buildStructuredResumeLines({
      resume: null,
      extracted: {
        fullName: 'Rohan Mehta',
        email: 'rohan@example.in',
        phone: '+91 98765 43210',
        currentLocation: 'Bengaluru',
        technicalSkills: ['TypeScript', 'React', 'Node.js'],
      },
      profile: null,
    });
    const bytes = generateResumePdfBytes(lines);
    const text = new TextDecoder().decode(bytes);
    const b64 = uint8ArrayToBase64Client(bytes);

    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('%%EOF');
    expect(b64.startsWith('JVBERi')).toBe(true);
  });

  it('sanitizes CRLF header injection and builds multipart/mixed MIME with PDF attachment', () => {
    expect(sanitizeHeaderValue('Hello\r\nBcc: evil@attacker.com')).toBe('Hello Bcc: evil@attacker.com');

    const pdfBytes = generateResumePdfBytes(['Candidate Resume', 'Skills: Playwright, Java']);
    const pdfB64 = uint8ArrayToBase64Client(pdfBytes);

    const validation = validateGmailSendInput({
      to: 'recruiter@acme.in',
      subject: 'Application for Senior SDET – Rohan',
      body: 'Hi Hiring Team, please find my attached resume for the Senior SDET opening in Bengaluru.',
      attachment: {
        fileName: 'Rohan_Resume.pdf',
        mimeType: 'application/pdf',
        contentBase64: pdfB64,
      },
    });
    expect(validation.valid).toBe(true);

    const mime = buildMimeEmail({
      to: 'recruiter@acme.in',
      subject: 'Application for Senior SDET – Rohan',
      body: 'Hi Hiring Team, please find my attached resume for the Senior SDET opening in Bengaluru.',
      attachment: {
        fileName: 'Rohan_Resume.pdf',
        mimeType: 'application/pdf',
        contentBase64: pdfB64,
      },
      boundary: 'test_boundary_123',
    });

    expect(mime.rawMime).toContain('Content-Type: multipart/mixed; boundary="test_boundary_123"');
    expect(mime.rawMime).toContain('Content-Type: application/pdf; name="Rohan_Resume.pdf"');
    expect(mime.rawMime).toContain('Content-Disposition: attachment; filename="Rohan_Resume.pdf"');
    expect(mime.rawBase64Url).not.toContain('+');
    expect(mime.rawBase64Url).not.toContain('/');
    expect(mime.rawBase64Url).not.toContain('=');
  });

  it('rejects non-PDF attachments masquerading as PDFs', () => {
    const check = validateGmailSendInput({
      to: 'recruiter@acme.in',
      subject: 'Application for Engineer',
      body: 'Hello hiring team, I am interested in this opportunity and attaching my profile.',
      attachment: {
        fileName: 'fake.pdf',
        mimeType: 'application/pdf',
        contentBase64: Buffer.from('NOT A REAL PDF FILE').toString('base64'),
      },
    });
    expect(check.valid).toBe(false);
    expect(check.error).toContain('not a valid PDF');
  });

  it('confirms delivery only when Gmail API returns a real message ID and flags 401/403 as reconnectRequired', async () => {
    const mockOkFetch = vi.fn(async () =>
      new Response(JSON.stringify({ id: '18f9a01bc234', threadId: '18f9a01bc000' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    ) as unknown as typeof fetch;

    const okRes = await sendEmailViaGmailApi(
      {
        accessToken: 'ya29.test-token',
        to: 'hr@acme.in',
        subject: 'Application for Backend Engineer',
        body: 'Hi Hiring Team, I would love to be considered for the Backend Engineer position.',
      },
      mockOkFetch
    );
    expect(okRes.sent).toBe(true);
    expect(okRes.messageId).toBe('18f9a01bc234');

    const mockAuthFailFetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: { code: 401, message: 'Invalid Credentials' } }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    ) as unknown as typeof fetch;

    const failRes = await sendEmailViaGmailApi(
      {
        accessToken: 'ya29.expired-token',
        to: 'hr@acme.in',
        subject: 'Application for Backend Engineer',
        body: 'Hi Hiring Team, I would love to be considered for the Backend Engineer position.',
      },
      mockAuthFailFetch
    );
    expect(failRes.sent).toBe(false);
    expect(failRes.reconnectRequired).toBe(true);
    expect(failRes.httpStatus).toBe(401);
  });
});

describe('Direct Job Links — Cloudflare Worker Parity & Hardened Firestore Rules', () => {
  it('routes all 5 new /api/direct-jobs/* and /api/gmail/send endpoints through Cloudflare Worker with JSON 401 auth guard', async () => {
    const endpoints = [
      '/api/direct-jobs/analyze-profile',
      '/api/direct-jobs/search-postings',
      '/api/direct-jobs/score-matches',
      '/api/direct-jobs/generate-email',
      '/api/gmail/send',
    ];

    for (const ep of endpoints) {
      const resp = await worker.fetch(
        new Request(`https://job-applying-agent.workers.dev${ep}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }),
        {}
      );
      expect(resp.status).toBe(401);
      const data = (await resp.json()) as { error?: string };
      expect(data.error).toContain('Authentication required');
    }
  });

  it('enforces owner isolation on all 5 new Firestore collections and never allows raw OAuth token fields', () => {
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
    expect(rules).toContain('match /directJobSearches/{searchId}');
    expect(rules).toContain('match /directJobResults/{jobId}');
    expect(rules).toContain('match /emailHistory/{emailId}');
    expect(rules).toContain('match /gmailConnections/{connectionId}');
    expect(rules).toContain('match /savedDirectJobs/{jobId}');

    // Ensure gmailConnections strictly forbids accessToken / refreshToken keys via hasOnly
    const gmailBlockStart = rules.indexOf('function isValidGmailConnection');
    const gmailBlock = rules.slice(gmailBlockStart, gmailBlockStart + 800);
    expect(gmailBlock).toContain('hasOnly');
    expect(gmailBlock).not.toContain('accessToken');
    expect(gmailBlock).not.toContain('refreshToken');
  });
});
