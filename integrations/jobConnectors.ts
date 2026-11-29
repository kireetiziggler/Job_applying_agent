import crypto from 'crypto';
import { JOB_SOURCE_CONNECTORS } from '../shared/constants.ts';
import type { ConnectorCapability, JobConnectorDefinition } from '../shared/types.ts';
import { computeContentHash, validateExternalJobUrl } from '../backend/urlGuard.ts';

export interface DiscoveredJobItem {
  title: string;
  company: string;
  location: string;
  workMode: string;
  employmentType: string;
  salaryRange: string;
  experienceRange: string;
  sourceId: string;
  sourceName: string;
  sourceCapability: ConnectorCapability;
  sourceJobId: string;
  canonicalUrl: string;
  description: string;
  descriptionHash: string;
  postedAt: string;
  isExpired: boolean;
}

export interface DiscoverySearchQuery {
  query: string;
  skills: string[];
  locations: string[];
  workModes: string[];
  enabledConnectors: string[];
  minExperienceYears?: number;
  maxSalaryLpa?: number;
}

export interface AuthorizedSubmissionPayload {
  uid: string;
  jobId: string;
  sourceId: string;
  sourceJobId: string;
  idempotencyKey: string;
  candidateName: string;
  candidateEmail: string;
  candidatePhone: string;
  tailoredResumeMarkdown: string;
  coverLetter: string;
  answers: Array<{ question: string; answer: string }>;
}

export interface AuthorizedSubmissionResult {
  success: boolean;
  confirmationId?: string;
  submittedAt?: string;
  duplicatePrevented?: boolean;
  error?: string;
}

export interface JobSourceConnector {
  definition: JobConnectorDefinition;
  discover?(query: DiscoverySearchQuery): Promise<DiscoveredJobItem[]>;
  submitAuthorized?(payload: AuthorizedSubmissionPayload): Promise<AuthorizedSubmissionResult>;
}

// ---------------------------------------------------------------------------
// 1. Authorized Partner Sandbox ATS (Real verifiable automated submission flow)
// ---------------------------------------------------------------------------

const SANDBOX_INDIA_JOBS: Array<{
  sourceJobId: string;
  title: string;
  company: string;
  location: string;
  workMode: string;
  employmentType: string;
  salaryRange: string;
  experienceRange: string;
  urlSlug: string;
  description: string;
}> = [
  {
    sourceJobId: 'sbx-sdet-blr-101',
    title: 'Senior SDET — Playwright & Java Automation',
    company: 'Veridian FinTech Systems (Authorized Partner ATS)',
    location: 'Bengaluru, Karnataka',
    workMode: 'Hybrid',
    employmentType: 'Full-time',
    salaryRange: '18 – 28 LPA',
    experienceRange: '3 – 6 years',
    urlSlug: 'veridian-sdet-playwright-java-blr',
    description:
      'We are hiring a Senior SDET in Bengaluru to architect end-to-end UI and API test automation suites. Required skills: Java or TypeScript, Playwright, Selenium WebDriver, REST API testing (RestAssured/Postman), CI/CD pipelines (GitHub Actions / Jenkins), and Agile sprint ownership. Responsibilities include building resilient regression frameworks, integrating automated quality gates into release pipelines, and mentoring QA engineers.',
  },
  {
    sourceJobId: 'sbx-fs-hyd-102',
    title: 'Full-Stack Software Engineer (React, Node.js, TypeScript)',
    company: 'Kaveri Cloud Logistics (Authorized Partner ATS)',
    location: 'Hyderabad, Telangana',
    workMode: 'Hybrid',
    employmentType: 'Full-time',
    salaryRange: '16 – 26 LPA',
    experienceRange: '2 – 5 years',
    urlSlug: 'kaveri-fullstack-react-node-hyd',
    description:
      'Join our core platform engineering team in Hyderabad building real-time supply chain tools. Required skills: React, TypeScript, Node.js, Express, REST APIs, PostgreSQL or Firestore, Git, and automated testing. Bonus: Google Cloud Run, Docker, and Tailwind CSS. Strong focus on clean code, reliability, and ownership.',
  },
  {
    sourceJobId: 'sbx-qa-pune-103',
    title: 'QA Automation Lead — API & CI/CD Quality Engineering',
    company: 'Deccan HealthTech Labs (Authorized Partner ATS)',
    location: 'Pune, Maharashtra',
    workMode: 'Remote',
    employmentType: 'Full-time',
    salaryRange: '20 – 32 LPA',
    experienceRange: '4 – 8 years',
    urlSlug: 'deccan-qa-lead-api-cicd-pune',
    description:
      'Remote India role (headquartered in Pune). Lead automated quality engineering across microservices and web apps. Core stack: Selenium, Playwright, Java, TestNG, RestAssured, API testing, JMeter performance testing, Docker, and Jenkins CI/CD. Collaborates closely with product managers and backend engineers in Agile squads.',
  },
  {
    sourceJobId: 'sbx-be-blr-104',
    title: 'Backend Engineer — Node.js & Cloud Architecture',
    company: 'IndusPay Infrastructure (Authorized Partner ATS)',
    location: 'Bengaluru, Karnataka',
    workMode: 'Office',
    employmentType: 'Full-time',
    salaryRange: '22 – 34 LPA',
    experienceRange: '3 – 7 years',
    urlSlug: 'induspay-backend-nodejs-cloud-blr',
    description:
      'Build high-throughput financial APIs in Bengaluru. Must have production experience with Node.js, TypeScript, distributed queues, idempotent API design, observability, and cloud deployment (GCP/AWS). Experience with automated integration testing and secure coding practices strongly valued.',
  },
];

const sandboxReceiptStore = new Map<string, { confirmationId: string; submittedAt: string }>();

const sandboxConnector: JobSourceConnector = {
  definition: JOB_SOURCE_CONNECTORS.find((c) => c.id === 'applypilot_sandbox_ats')!,
  async discover(query) {
    const terms = [query.query, ...query.skills]
      .join(' ')
      .toLowerCase()
      .split(/[\s,]+/)
      .filter((t) => t.length >= 2);

    const matched = SANDBOX_INDIA_JOBS.filter((job) => {
      if (terms.length === 0) return true;
      const haystack = `${job.title} ${job.company} ${job.location} ${job.description}`.toLowerCase();
      return terms.some((t) => haystack.includes(t));
    });

    const sourceList = matched.length > 0 ? matched : SANDBOX_INDIA_JOBS;
    const postedDate = new Date(Date.now() - 1000 * 60 * 60 * 18).toISOString();

    return sourceList.map((j) => ({
      title: j.title,
      company: j.company,
      location: j.location,
      workMode: j.workMode,
      employmentType: j.employmentType,
      salaryRange: j.salaryRange,
      experienceRange: j.experienceRange,
      sourceId: 'applypilot_sandbox_ats',
      sourceName: 'ApplyPilot Authorized Sandbox ATS',
      sourceCapability: 'authorized_partner',
      sourceJobId: j.sourceJobId,
      canonicalUrl: `https://sandbox-ats.applypilot.local/jobs/${j.urlSlug}`,
      description: j.description,
      descriptionHash: computeContentHash(j.description),
      postedAt: postedDate,
      isExpired: false,
    }));
  },
  async submitAuthorized(payload) {
    // Idempotency check
    const existing = sandboxReceiptStore.get(payload.idempotencyKey);
    if (existing) {
      return {
        success: true,
        confirmationId: existing.confirmationId,
        submittedAt: existing.submittedAt,
        duplicatePrevented: true,
      };
    }

    if (!payload.candidateName || !payload.candidateEmail || !payload.tailoredResumeMarkdown) {
      return {
        success: false,
        error: 'Missing mandatory applicant name, email, or tailored resume payload.',
      };
    }

    const confirmationId = `SBX-CONF-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const submittedAt = new Date().toISOString();
    sandboxReceiptStore.set(payload.idempotencyKey, { confirmationId, submittedAt });

    return {
      success: true,
      confirmationId,
      submittedAt,
      duplicatePrevented: false,
    };
  },
};

// ---------------------------------------------------------------------------
// 2. Remotive Permitted Public Job Feed (Real Live Public API)
// ---------------------------------------------------------------------------

interface RemotiveApiJob {
  id: number;
  url: string;
  title: string;
  company_name: string;
  candidate_required_location?: string;
  job_type?: string;
  salary?: string;
  publication_date?: string;
  description?: string;
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

const remotiveConnector: JobSourceConnector = {
  definition: JOB_SOURCE_CONNECTORS.find((c) => c.id === 'remotive_public')!,
  async discover(query) {
    try {
      const searchParam = encodeURIComponent(query.query || query.skills[0] || 'software');
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 7000);
      const resp = await fetch(`https://remotive.com/api/remote-jobs?search=${searchParam}&limit=12`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      clearTimeout(timeout);
      if (!resp.ok) return [];
      const data = (await resp.json()) as { jobs?: RemotiveApiJob[] };
      const jobs = Array.isArray(data.jobs) ? data.jobs : [];

      return jobs
        .filter((j) => {
          const loc = (j.candidate_required_location || '').toLowerCase();
          return (
            !loc ||
            loc.includes('worldwide') ||
            loc.includes('india') ||
            loc.includes('apac') ||
            loc.includes('asia') ||
            loc.includes('anywhere')
          );
        })
        .slice(0, 6)
        .map((j) => {
          const desc = stripHtmlTags(j.description || '').slice(0, 12000);
          return {
            title: (j.title || 'Remote Technology Role').slice(0, 200),
            company: (j.company_name || 'Unknown Company').slice(0, 150),
            location: (j.candidate_required_location || 'Remote (India Eligible)').slice(0, 150),
            workMode: 'Remote',
            employmentType: (j.job_type || 'Full-time').replace(/_/g, ' '),
            salaryRange: (j.salary || 'Not disclosed').slice(0, 120),
            experienceRange: 'See description',
            sourceId: 'remotive_public',
            sourceName: 'Remotive Public Feed',
            sourceCapability: 'permitted_public_feed',
            sourceJobId: `remotive-${j.id}`,
            canonicalUrl: j.url,
            description: desc || `${j.title} at ${j.company_name}`,
            descriptionHash: computeContentHash(desc || j.title),
            postedAt: j.publication_date || new Date().toISOString(),
            isExpired: false,
          };
        });
    } catch {
      return [];
    }
  },
};

// ---------------------------------------------------------------------------
// 3. Greenhouse Public Job Board API (India-hiring tech employers)
// ---------------------------------------------------------------------------

interface GreenhouseJob {
  id: number;
  title: string;
  absolute_url: string;
  location?: { name?: string };
  updated_at?: string;
  content?: string;
}

const DEFAULT_GREENHOUSE_BOARDS = ['stripe', 'databricks', 'rubrik', 'zscaler', 'twilio', 'mongodb'];

const greenhouseConnector: JobSourceConnector = {
  definition: JOB_SOURCE_CONNECTORS.find((c) => c.id === 'greenhouse_public')!,
  async discover(query) {
    const configuredTokens = (
      (typeof process !== 'undefined' && process.env ? process.env.GREENHOUSE_BOARD_TOKENS : '') || ''
    )
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const boards = configuredTokens.length > 0 ? configuredTokens : DEFAULT_GREENHOUSE_BOARDS;
    const keywords = [query.query, ...query.skills]
      .join(' ')
      .toLowerCase()
      .split(/[\s,]+/)
      .filter((k) => k.length >= 2);

    const results: DiscoveredJobItem[] = [];

    await Promise.all(
      boards.slice(0, 5).map(async (boardToken) => {
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 6000);
          const resp = await fetch(
            `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(boardToken)}/jobs?content=true`,
            { signal: controller.signal, headers: { Accept: 'application/json' } }
          );
          clearTimeout(timeout);
          if (!resp.ok) return;
          const payload = (await resp.json()) as { jobs?: GreenhouseJob[] };
          const jobs = Array.isArray(payload.jobs) ? payload.jobs : [];

          const indiaJobs = jobs.filter((job) => {
            const loc = (job.location?.name || '').toLowerCase();
            const isIndia =
              loc.includes('india') ||
              loc.includes('bangalore') ||
              loc.includes('bengaluru') ||
              loc.includes('mumbai') ||
              loc.includes('hyderabad') ||
              loc.includes('pune') ||
              loc.includes('chennai') ||
              loc.includes('delhi') ||
              loc.includes('gurugram') ||
              loc.includes('noida') ||
              loc.includes('remote');
            if (!isIndia) return false;
            if (keywords.length === 0) return true;
            const text = `${job.title} ${loc}`.toLowerCase();
            return keywords.some((k) => text.includes(k));
          });

          for (const job of indiaJobs.slice(0, 3)) {
            const cleanDesc = stripHtmlTags(job.content || '').slice(0, 12000);
            const locName = job.location?.name || 'India';
            results.push({
              title: job.title.slice(0, 200),
              company: boardToken.charAt(0).toUpperCase() + boardToken.slice(1),
              location: locName.slice(0, 150),
              workMode: locName.toLowerCase().includes('remote') ? 'Remote' : 'Hybrid',
              employmentType: 'Full-time',
              salaryRange: 'Not disclosed',
              experienceRange: 'See description',
              sourceId: 'greenhouse_public',
              sourceName: 'Greenhouse Public Career Page',
              sourceCapability: 'permitted_public_feed',
              sourceJobId: `gh-${boardToken}-${job.id}`,
              canonicalUrl: job.absolute_url,
              description: cleanDesc || `${job.title} at ${boardToken} (${locName})`,
              descriptionHash: computeContentHash(cleanDesc || job.title),
              postedAt: job.updated_at || new Date().toISOString(),
              isExpired: false,
            });
          }
        } catch {
          // Non-fatal network skip for individual public board
        }
      })
    );

    return results;
  },
};

// ---------------------------------------------------------------------------
// 3b. Lever Public Postings API (Verified live India-hiring companies)
// ---------------------------------------------------------------------------

interface LeverPosting {
  id: string;
  text: string;
  hostedUrl: string;
  categories?: {
    location?: string;
    commitment?: string;
    team?: string;
  };
  workplaceType?: string;
  descriptionPlain?: string;
  createdAt?: number;
}

const DEFAULT_LEVER_SLUGS = ['paytm', 'cred', 'fampay', 'hevo'];

const leverConnector: JobSourceConnector = {
  definition: JOB_SOURCE_CONNECTORS.find((c) => c.id === 'lever_public')!,
  async discover(query) {
    const configuredSlugs = (
      (typeof process !== 'undefined' && process.env ? process.env.LEVER_COMPANY_SLUGS : '') || ''
    )
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const slugs = configuredSlugs.length > 0 ? configuredSlugs : DEFAULT_LEVER_SLUGS;
    const keywords = [query.query, ...query.skills]
      .join(' ')
      .toLowerCase()
      .split(/[\s,]+/)
      .filter((k) => k.length >= 2);

    const results: DiscoveredJobItem[] = [];

    await Promise.all(
      slugs.slice(0, 5).map(async (companySlug) => {
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 6000);
          const resp = await fetch(
            `https://api.lever.co/v0/postings/${encodeURIComponent(companySlug)}?mode=json`,
            { signal: controller.signal, headers: { Accept: 'application/json' } }
          );
          clearTimeout(timeout);
          if (!resp.ok) return;
          const postings = (await resp.json()) as LeverPosting[];
          if (!Array.isArray(postings)) return;

          const indiaRoles = postings.filter((post) => {
            const loc = (post.categories?.location || '').toLowerCase();
            const isIndia =
              !loc ||
              loc.includes('india') ||
              loc.includes('bangalore') ||
              loc.includes('bengaluru') ||
              loc.includes('mumbai') ||
              loc.includes('hyderabad') ||
              loc.includes('pune') ||
              loc.includes('chennai') ||
              loc.includes('delhi') ||
              loc.includes('gurugram') ||
              loc.includes('gurgaon') ||
              loc.includes('noida') ||
              loc.includes('remote');
            if (!isIndia) return false;
            if (keywords.length === 0) return true;
            const text = `${post.text} ${loc} ${post.categories?.team || ''}`.toLowerCase();
            return keywords.some((k) => text.includes(k));
          });

          const selected = indiaRoles.length > 0 ? indiaRoles : postings;
          for (const post of selected.slice(0, 3)) {
            const locName = post.categories?.location || 'India';
            const cleanDesc = (post.descriptionPlain || `${post.text} at ${companySlug} (${locName})`).slice(0, 12000);
            const wp = (post.workplaceType || '').toLowerCase();
            const workMode = wp.includes('remote') || locName.toLowerCase().includes('remote')
              ? 'Remote'
              : wp.includes('on-site') || wp.includes('onsite')
                ? 'Office'
                : 'Hybrid';
            results.push({
              title: (post.text || 'Technology Role').slice(0, 200),
              company: companySlug.charAt(0).toUpperCase() + companySlug.slice(1),
              location: locName.slice(0, 150),
              workMode,
              employmentType: (post.categories?.commitment || 'Full-time').slice(0, 60),
              salaryRange: 'Not disclosed',
              experienceRange: 'See description',
              sourceId: 'lever_public',
              sourceName: 'Lever Public Career Page',
              sourceCapability: 'permitted_public_feed',
              sourceJobId: `lever-${companySlug}-${post.id}`,
              canonicalUrl: post.hostedUrl,
              description: cleanDesc,
              descriptionHash: computeContentHash(cleanDesc || post.text),
              postedAt: post.createdAt ? new Date(post.createdAt).toISOString() : new Date().toISOString(),
              isExpired: false,
            });
          }
        } catch {
          // Non-fatal network skip for individual public board
        }
      })
    );

    return results;
  },
};

// ---------------------------------------------------------------------------
// 4. Jobicy APAC & India Public Feed (Real Live Public API — Zero API Key)
// ---------------------------------------------------------------------------

interface JobicyApiJob {
  id: number;
  url: string;
  jobTitle: string;
  companyName: string;
  jobGeo?: string;
  jobType?: string[];
  jobExcerpt?: string;
  jobDescription?: string;
  pubDate?: string;
  annualSalaryMin?: string;
  annualSalaryMax?: string;
  salaryCurrency?: string;
}

const jobicyApacConnector: JobSourceConnector = {
  definition: JOB_SOURCE_CONNECTORS.find((c) => c.id === 'jobicy_apac')!,
  async discover(query) {
    try {
      const tag = encodeURIComponent(
        (query.query || query.skills[0] || 'engineer').split(/\s+/)[0].toLowerCase()
      );
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 7000);
      const resp = await fetch(`https://jobicy.com/api/v2/remote-jobs?count=12&geo=apac&tag=${tag}`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      clearTimeout(timeout);
      if (!resp.ok) return [];
      const data = (await resp.json()) as { jobs?: JobicyApiJob[] };
      const jobs = Array.isArray(data.jobs) ? data.jobs : [];

      return jobs.slice(0, 6).map((j) => {
        const desc = stripHtmlTags(j.jobDescription || j.jobExcerpt || `${j.jobTitle} at ${j.companyName}`).slice(
          0,
          12000
        );
        const salary =
          j.annualSalaryMin && j.annualSalaryMax
            ? `${j.salaryCurrency || 'USD'} ${j.annualSalaryMin} – ${j.annualSalaryMax}`
            : 'Not disclosed';
        return {
          title: (j.jobTitle || 'Technology Role').slice(0, 200),
          company: (j.companyName || 'Employer').slice(0, 150),
          location: (j.jobGeo || 'APAC / India Remote').slice(0, 150),
          workMode: 'Remote',
          employmentType: (j.jobType?.[0] || 'Full-time').slice(0, 60),
          salaryRange: salary.slice(0, 120),
          experienceRange: 'See description',
          sourceId: 'jobicy_apac',
          sourceName: 'Jobicy APAC & India Public Feed',
          sourceCapability: 'permitted_public_feed',
          sourceJobId: `jobicy-${j.id}`,
          canonicalUrl: j.url,
          description: desc,
          descriptionHash: computeContentHash(desc || j.jobTitle),
          postedAt: j.pubDate || new Date().toISOString(),
          isExpired: false,
        };
      });
    } catch {
      return [];
    }
  },
};

// ---------------------------------------------------------------------------
// Connector Registry & Manual URL Classifier
// ---------------------------------------------------------------------------

const REGISTERED_CONNECTORS: Record<string, JobSourceConnector> = {
  applypilot_sandbox_ats: sandboxConnector,
  remotive_public: remotiveConnector,
  greenhouse_public: greenhouseConnector,
  lever_public: leverConnector,
  jobicy_apac: jobicyApacConnector,
};

export function listConnectorsWithRuntimeStatus(): JobConnectorDefinition[] {
  return JOB_SOURCE_CONNECTORS.map((c) => ({
    ...c,
    requiresCredentials: false,
    credentialsConfigured: true,
  }));
}

export function getConnectorById(id: string): JobSourceConnector | undefined {
  return REGISTERED_CONNECTORS[id];
}

export function detectConnectorFromUrl(rawUrl: string): {
  sourceId: string;
  sourceName: string;
  sourceCapability: ConnectorCapability;
} {
  const check = validateExternalJobUrl(rawUrl);
  const host = (check.hostname || '').toLowerCase();

  if (host.includes('linkedin.com')) {
    return { sourceId: 'linkedin', sourceName: 'LinkedIn India', sourceCapability: 'manual_handoff' };
  }
  if (host.includes('naukri.com')) {
    return { sourceId: 'naukri', sourceName: 'Naukri.com', sourceCapability: 'manual_handoff' };
  }
  if (host.includes('indeed.com') || host.includes('indeed.co.in')) {
    return { sourceId: 'indeed_in', sourceName: 'Indeed India', sourceCapability: 'manual_handoff' };
  }
  if (host.includes('foundit.in')) {
    return { sourceId: 'foundit', sourceName: 'Foundit', sourceCapability: 'manual_handoff' };
  }
  if (host.includes('instahyre.com')) {
    return { sourceId: 'instahyre', sourceName: 'Instahyre', sourceCapability: 'manual_handoff' };
  }
  if (host.includes('wellfound.com')) {
    return { sourceId: 'wellfound', sourceName: 'Wellfound', sourceCapability: 'manual_handoff' };
  }
  if (host.includes('cutshort.io')) {
    return { sourceId: 'cutshort', sourceName: 'Cutshort', sourceCapability: 'manual_handoff' };
  }
  if (host.includes('timesjobs.com')) {
    return { sourceId: 'timesjobs', sourceName: 'TimesJobs', sourceCapability: 'manual_handoff' };
  }
  if (host.includes('iimjobs.com')) {
    return { sourceId: 'iimjobs', sourceName: 'iimjobs', sourceCapability: 'manual_handoff' };
  }
  if (host.includes('greenhouse.io')) {
    return { sourceId: 'greenhouse_public', sourceName: 'Company Career Page (Greenhouse)', sourceCapability: 'permitted_public_feed' };
  }
  if (host.includes('lever.co')) {
    return { sourceId: 'lever_public', sourceName: 'Company Career Page (Lever)', sourceCapability: 'permitted_public_feed' };
  }
  return { sourceId: 'company_career_page', sourceName: 'Company Career Page', sourceCapability: 'manual_handoff' };
}

export async function runPermittedJobDiscovery(query: DiscoverySearchQuery): Promise<{
  jobs: DiscoveredJobItem[];
  connectorReports: Array<{ connectorId: string; status: 'ok' | 'skipped'; count: number; note: string }>;
}> {
  const activeIds = query.enabledConnectors.length
    ? query.enabledConnectors
    : ['applypilot_sandbox_ats', 'greenhouse_public', 'lever_public', 'remotive_public', 'jobicy_apac'];

  const allJobs: DiscoveredJobItem[] = [];
  const connectorReports: Array<{ connectorId: string; status: 'ok' | 'skipped'; count: number; note: string }> = [];
  const seenKeys = new Set<string>();

  await Promise.all(
    activeIds.map(async (id) => {
      const connector = REGISTERED_CONNECTORS[id];
      if (!connector || !connector.discover) {
        const def = JOB_SOURCE_CONNECTORS.find((c) => c.id === id);
        connectorReports.push({
          connectorId: id,
          status: 'skipped',
          count: 0,
          note: def
            ? `${def.name} uses manual handoff only — paste URLs directly in Job Discovery.`
            : 'Connector does not support programmatic discovery.',
        });
        return;
      }

      try {
        const found = await connector.discover(query);
        let added = 0;
        for (const item of found) {
          const dedupeKey = `${item.sourceId}|${item.sourceJobId}|${item.title.toLowerCase()}|${item.company.toLowerCase()}`;
          if (!seenKeys.has(dedupeKey)) {
            seenKeys.add(dedupeKey);
            allJobs.push(item);
            added++;
          }
        }
        connectorReports.push({
          connectorId: id,
          status: 'ok',
          count: added,
          note: `Discovered ${added} compliant listing(s).`,
        });
      } catch (err) {
        connectorReports.push({
          connectorId: id,
          status: 'skipped',
          count: 0,
          note: err instanceof Error ? err.message : 'Discovery feed temporarily unavailable.',
        });
      }
    })
  );

  return { jobs: allJobs, connectorReports };
}
