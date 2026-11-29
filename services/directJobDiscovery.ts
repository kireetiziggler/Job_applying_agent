// Direct Job Links with Ready Content — Backend Discovery, 24h Asia/Kolkata Window,
// Freshness Verification, Public HR Email Extraction, Deduplication & Cached Matching.
// Portable across Node/Express and Cloudflare Workers (zero Node-only fs dependencies).

import { computeContentHash, validateExternalJobUrl } from '../backend/urlGuard.ts';
import {
  evaluateJobMatchWithGemini,
  identifyRolesFromResumeWithGemini,
  type ResumeRoleProfile,
} from './geminiService.ts';
import type {
  ConnectorCapability,
  DirectJobConnectorReport,
  DirectJobFreshnessStatus,
  DirectJobResult,
  ExtractedResumeData,
  JobPreferences,
  MatchReport,
  UserProfile,
} from '../shared/types.ts';

export interface Ist24HourWindow {
  timezone: 'Asia/Kolkata';
  windowStartIso: string;
  windowEndIso: string;
  windowStartMs: number;
  windowEndMs: number;
  windowStartIst: string;
  windowEndIst: string;
}

export interface RawDirectJobCandidate {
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
  originalJobUrl: string;
  directApplicationUrl: string;
  description: string;
  descriptionHash: string;
  originalPostedAt: string;
  lastUpdatedAt: string;
  hasVerifiedPostedDate: boolean;
  isExpired: boolean;
}

export interface DirectJobSearchOutput {
  window: Ist24HourWindow;
  jobs: Array<Omit<DirectJobResult, 'id' | 'uid' | 'searchId' | 'createdAt' | 'updatedAt'>>;
  connectorReports: DirectJobConnectorReport[];
  manualOnlyPortalsNote: string;
  stats: {
    totalDiscovered: number;
    verified24hCount: number;
    unverifiedDateCount: number;
    olderCount: number;
    withPublicHrEmailCount: number;
  };
}

// ---------------------------------------------------------------------------
// 1. Asia/Kolkata (IST) 24-Hour Time Window & Strict Freshness Classifier
// ---------------------------------------------------------------------------

export function formatIstDateTime(dateInput: Date | string | number): string {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(date.getTime())) return 'Date unverified';
  try {
    return (
      new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      }).format(date) + ' IST'
    );
  } catch {
    // Fallback manual +05:30 calculation if ICU timezone data is unavailable
    const istMs = date.getTime() + 5.5 * 60 * 60 * 1000;
    const ist = new Date(istMs);
    return `${ist.toISOString().replace('T', ' ').slice(0, 16)} IST`;
  }
}

export function computeIst24HourWindow(now: Date = new Date()): Ist24HourWindow {
  const windowEndMs = now.getTime();
  const windowStartMs = windowEndMs - 24 * 60 * 60 * 1000;
  const startDate = new Date(windowStartMs);
  const endDate = new Date(windowEndMs);

  return {
    timezone: 'Asia/Kolkata',
    windowStartIso: startDate.toISOString(),
    windowEndIso: endDate.toISOString(),
    windowStartMs,
    windowEndMs,
    windowStartIst: formatIstDateTime(startDate),
    windowEndIst: formatIstDateTime(endDate),
  };
}

export function classifyPostingFreshness(params: {
  originalPostedAt?: string;
  hasVerifiedPostedDate: boolean;
  window: Ist24HourWindow;
}): { freshnessStatus: DirectJobFreshnessStatus; postedAtIst: string } {
  if (!params.hasVerifiedPostedDate || !params.originalPostedAt) {
    return {
      freshnessStatus: 'unverified_date',
      postedAtIst: 'Posting date unverified',
    };
  }

  const parsedMs = Date.parse(params.originalPostedAt);
  if (Number.isNaN(parsedMs)) {
    return {
      freshnessStatus: 'unverified_date',
      postedAtIst: 'Posting date unverified',
    };
  }

  // Allow tiny 5-minute clock skew ahead of server time
  const within24h = parsedMs >= params.window.windowStartMs && parsedMs <= params.window.windowEndMs + 5 * 60_000;
  return {
    freshnessStatus: within24h ? 'verified_24h' : 'older_than_24h',
    postedAtIst: formatIstDateTime(parsedMs),
  };
}

// ---------------------------------------------------------------------------
// 2. Honest Public HR Email Extraction (NEVER Guesses hr@company.com)
// ---------------------------------------------------------------------------

const EMAIL_SCAN_REGEX = /\b([a-zA-Z0-9._%+-]{2,64}@[a-zA-Z0-9.-]{2,180}\.[a-zA-Z]{2,12})\b/g;

const BLOCKED_EMAIL_PREFIXES = [
  'noreply',
  'no-reply',
  'donotreply',
  'do-not-reply',
  'bounce',
  'mailer-daemon',
  'postmaster',
  'privacy',
  'legal',
  'dpo',
  'gdpr',
  'security',
  'abuse',
  'support',
  'help',
  'billing',
  'invoice',
  'sales',
  'marketing',
  'press',
  'media',
  'unsubscribe',
  'webmaster',
  'info',
];

const BLOCKED_EMAIL_DOMAINS = [
  'example.com',
  'example.org',
  'test.com',
  'localhost',
  'sentry.io',
  'w3.org',
  'schema.org',
  'yourdomain.com',
  'company.com',
  'domain.com',
];

const PREFERRED_HR_PREFIXES = [
  'hr',
  'recruit',
  'talent',
  'hiring',
  'career',
  'jobs',
  'people',
  'ta',
  'staffing',
  'campus',
];

export function extractPublicHrEmail(
  postingText: string,
  sourceLabel = 'Public Job Posting'
): { hrEmail: string; hrEmailVerified: boolean; hrEmailSource: string } {
  if (!postingText || postingText.length < 6) {
    return { hrEmail: '', hrEmailVerified: false, hrEmailSource: '' };
  }

  const matches = new Set<string>();
  let match: RegExpExecArray | null;
  EMAIL_SCAN_REGEX.lastIndex = 0;

  while ((match = EMAIL_SCAN_REGEX.exec(postingText)) !== null) {
    const email = match[1].toLowerCase().trim();
    const [local, domain] = email.split('@');
    if (!local || !domain) continue;
    if (BLOCKED_EMAIL_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) continue;
    if (BLOCKED_EMAIL_PREFIXES.some((p) => local === p || local.startsWith(`${p}.`) || local.startsWith(`${p}-`))) {
      continue;
    }
    // Reject image/asset lookalikes like icon@2x.png
    if (/\.(png|jpg|jpeg|svg|gif|webp|css|js)$/i.test(domain)) continue;
    matches.add(email);
  }

  if (matches.size === 0) {
    return { hrEmail: '', hrEmailVerified: false, hrEmailSource: '' };
  }

  const all = Array.from(matches);
  const preferred = all.find((email) => {
    const local = email.split('@')[0];
    return PREFERRED_HR_PREFIXES.some((p) => local.includes(p));
  });

  return {
    hrEmail: preferred || all[0],
    hrEmailVerified: true,
    hrEmailSource: `Publicly listed in ${sourceLabel}`,
  };
}

// ---------------------------------------------------------------------------
// 3. Explicit Salary & Experience Extraction (Never Fabricates)
// ---------------------------------------------------------------------------

export function extractPublishedSalaryRange(explicitSalary?: string, description = ''): string {
  const cleanExplicit = (explicitSalary || '').trim();
  if (
    cleanExplicit &&
    cleanExplicit.toLowerCase() !== 'not disclosed' &&
    cleanExplicit.toLowerCase() !== 'n/a' &&
    cleanExplicit.length <= 120
  ) {
    return cleanExplicit;
  }

  // Only capture unambiguous published salary ranges from the job description
  const lpaMatch = description.match(
    /(?:₹|INR|Rs\.?)\s*\d{1,3}(?:\.\d+)?\s*(?:-|–|to)\s*(?:₹|INR|Rs\.?)?\s*\d{1,3}(?:\.\d+)?\s*LPA\b/i
  );
  if (lpaMatch) return lpaMatch[0].trim().slice(0, 120);

  const plainLpaMatch = description.match(/\b\d{1,2}(?:\.\d+)?\s*(?:-|–|to)\s*\d{1,2}(?:\.\d+)?\s*LPA\b/i);
  if (plainLpaMatch) return `₹${plainLpaMatch[0].trim()}`.slice(0, 120);

  const usdMatch = description.match(
    /\$\s*\d{2,3},\d{3}\s*(?:-|–|to)\s*\$\s*\d{2,3},\d{3}(?:\s*(?:\/yr|per year|annually|USD))?/i
  );
  if (usdMatch) return usdMatch[0].trim().slice(0, 120);

  return 'Not disclosed';
}

export function extractPublishedExperienceRange(explicitExp?: string, description = ''): string {
  const cleanExplicit = (explicitExp || '').trim();
  if (
    cleanExplicit &&
    cleanExplicit.toLowerCase() !== 'see description' &&
    cleanExplicit.toLowerCase() !== 'not specified'
  ) {
    return cleanExplicit.slice(0, 80);
  }

  const rangeMatch = description.match(/\b(\d{1,2})\s*(?:-|–|to)\s*(\d{1,2})\+?\s*(?:years?|yrs?)\b/i);
  if (rangeMatch) {
    return `${rangeMatch[1]} – ${rangeMatch[2]} years`;
  }
  const minMatch = description.match(/\b(\d{1,2})\+\s*(?:years?|yrs?)\b/i);
  if (minMatch) {
    return `${minMatch[1]}+ years`;
  }
  return 'Not specified';
}

export function resolveDirectApplicationUrl(
  sourceId: string,
  originalJobUrl: string,
  explicitApplyUrl?: string
): string {
  if (explicitApplyUrl) {
    const check = validateExternalJobUrl(explicitApplyUrl);
    if (check.valid && check.normalizedUrl) return check.normalizedUrl;
  }

  const origCheck = validateExternalJobUrl(originalJobUrl);
  const safeOriginal = origCheck.valid && origCheck.normalizedUrl ? origCheck.normalizedUrl : originalJobUrl;

  if (sourceId === 'greenhouse_public' && safeOriginal.includes('greenhouse.io') && !safeOriginal.includes('#app')) {
    return `${safeOriginal}#app`;
  }
  if (sourceId === 'lever_public' && safeOriginal.includes('lever.co') && !safeOriginal.endsWith('/apply')) {
    return `${safeOriginal.replace(/\/+$/, '')}/apply`;
  }
  return safeOriginal;
}

// ---------------------------------------------------------------------------
// 4. Role & Skill Profile Analysis (Deterministic Fallback + Gemini Primary)
// ---------------------------------------------------------------------------

export function buildDeterministicRoleProfile(params: {
  resumeData?: Partial<ExtractedResumeData>;
  profile?: Partial<UserProfile>;
  preferences?: Partial<JobPreferences>;
}): ResumeRoleProfile {
  const currentJobTitle =
    params.profile?.currentDesignation?.trim() ||
    params.resumeData?.employmentHistory?.find((e) => e.isCurrent)?.jobTitle?.trim() ||
    params.resumeData?.employmentHistory?.[0]?.jobTitle?.trim() ||
    params.preferences?.primaryRole?.trim() ||
    'Software Engineer';

  const secondarySet = new Set<string>();
  for (const r of params.preferences?.secondaryRoles || []) {
    if (r.trim() && r.trim().toLowerCase() !== currentJobTitle.toLowerCase()) {
      secondarySet.add(r.trim());
    }
  }
  for (const title of params.preferences?.targetJobTitles || []) {
    if (title.trim() && title.trim().toLowerCase() !== currentJobTitle.toLowerCase()) {
      secondarySet.add(title.trim());
    }
  }
  for (const emp of params.resumeData?.employmentHistory || []) {
    if (emp.jobTitle?.trim() && emp.jobTitle.trim().toLowerCase() !== currentJobTitle.toLowerCase()) {
      secondarySet.add(emp.jobTitle.trim());
    }
  }

  const skillsSet = new Set<string>();
  for (const s of [
    ...(params.resumeData?.technicalSkills || []),
    ...(params.resumeData?.automationTestingSkills || []),
    ...(params.resumeData?.programmingLanguages || []),
    ...(params.resumeData?.frameworks || []),
    ...(params.resumeData?.toolsAndTechnologies || []),
    ...(params.preferences?.requiredSkills || []),
  ]) {
    if (s.trim()) skillsSet.add(s.trim());
  }

  const locationsSet = new Set<string>();
  for (const loc of params.preferences?.preferredLocations || []) {
    if (loc.trim()) locationsSet.add(loc.trim());
  }
  if (params.profile?.currentCity?.trim()) locationsSet.add(params.profile.currentCity.trim());
  if (params.resumeData?.currentLocation?.trim()) locationsSet.add(params.resumeData.currentLocation.trim());
  if (locationsSet.size === 0) {
    locationsSet.add('Bengaluru');
    locationsSet.add('Remote (India)');
  }

  const secondaryRoles = Array.from(secondarySet).slice(0, 4);
  const coreSkills = Array.from(skillsSet).slice(0, 12);
  const searchQueries = Array.from(
    new Set(
      [
        currentJobTitle,
        ...secondaryRoles.slice(0, 2),
        coreSkills.length >= 2 ? `${currentJobTitle} ${coreSkills[0]}` : '',
        coreSkills.slice(0, 2).join(' '),
      ].filter((q) => q.trim().length >= 2)
    )
  ).slice(0, 5);

  return {
    primaryRole: currentJobTitle,
    secondaryRoles,
    searchQueries: searchQueries.length > 0 ? searchQueries : [currentJobTitle],
    coreSkills,
    experienceYears:
      params.profile?.totalExperienceYears ?? params.resumeData?.totalYearsOfExperience ?? null,
    preferredLocations: Array.from(locationsSet).slice(0, 8),
    summaryNote: `Targeting ${currentJobTitle}${secondaryRoles.length ? ` and ${secondaryRoles.slice(0, 2).join(', ')}` : ''} opportunities across India & remote-eligible teams.`,
  };
}

export async function analyzeCandidateForDirectJobs(params: {
  resumeData?: Partial<ExtractedResumeData>;
  profile?: Partial<UserProfile>;
  preferences?: Partial<JobPreferences>;
  apiKey?: string;
}): Promise<{ roleProfile: ResumeRoleProfile; usedAi: boolean }> {
  try {
    const aiProfile = await identifyRolesFromResumeWithGemini(params);
    const fallback = buildDeterministicRoleProfile(params);
    return {
      roleProfile: {
        primaryRole: aiProfile.primaryRole || fallback.primaryRole,
        secondaryRoles: aiProfile.secondaryRoles.length ? aiProfile.secondaryRoles : fallback.secondaryRoles,
        searchQueries: aiProfile.searchQueries.length ? aiProfile.searchQueries : fallback.searchQueries,
        coreSkills: aiProfile.coreSkills.length ? aiProfile.coreSkills : fallback.coreSkills,
        experienceYears: aiProfile.experienceYears ?? fallback.experienceYears,
        preferredLocations: aiProfile.preferredLocations.length
          ? aiProfile.preferredLocations
          : fallback.preferredLocations,
        summaryNote: aiProfile.summaryNote || fallback.summaryNote,
      },
      usedAi: true,
    };
  } catch {
    return {
      roleProfile: buildDeterministicRoleProfile(params),
      usedAi: false,
    };
  }
}

// ---------------------------------------------------------------------------
// 5. Permitted Public Source Connectors (With Verifiable Posting Timestamps)
// ---------------------------------------------------------------------------

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

const INDIA_LOCATION_KEYWORDS = [
  'india',
  'bengaluru',
  'bangalore',
  'hyderabad',
  'pune',
  'mumbai',
  'chennai',
  'delhi',
  'ncr',
  'gurugram',
  'gurgaon',
  'noida',
  'kolkata',
  'ahmedabad',
  'kochi',
  'jaipur',
  'indore',
  'chandigarh',
  'remote',
  'apac',
  'asia',
  'worldwide',
  'anywhere',
];

function isIndiaOrRemoteEligible(location: string): boolean {
  const loc = (location || '').toLowerCase();
  if (!loc) return true;
  return INDIA_LOCATION_KEYWORDS.some((kw) => loc.includes(kw));
}

function buildSearchTerms(queries: string[], skills: string[]): string[] {
  const stopWords = new Set(['and', 'the', 'for', 'with', 'senior', 'junior', 'lead', 'engineer', 'developer', 'in', 'of']);
  const tokens = [...queries, ...skills]
    .join(' ')
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .filter((t) => t.length >= 2 && !stopWords.has(t));
  return Array.from(new Set(tokens)).slice(0, 25);
}

function relevanceKeywordScore(text: string, terms: string[], roleQueries: string[]): number {
  const lower = text.toLowerCase();
  let score = 0;
  for (const q of roleQueries) {
    if (q.length >= 3 && lower.includes(q.toLowerCase())) score += 5;
  }
  for (const t of terms) {
    if (lower.includes(t)) score += 1;
  }
  return score;
}

// In-memory 5-minute TTL cache for public connector responses to minimize latency & external load
const connectorCache = new Map<string, { expiresAt: number; items: RawDirectJobCandidate[] }>();
const CONNECTOR_CACHE_TTL_MS = 5 * 60 * 1000;

async function fetchGreenhouseDirectJobs(
  terms: string[],
  roleQueries: string[]
): Promise<{ items: RawDirectJobCandidate[]; report: DirectJobConnectorReport }> {
  const boards = ['stripe', 'databricks', 'rubrik', 'zscaler', 'twilio', 'mongodb', 'postman', 'browserstack'];
  const cacheKey = `gh:${boards.join(',')}`;
  let pool: RawDirectJobCandidate[] = [];

  const cached = connectorCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    pool = cached.items;
  } else {
    const fetched: RawDirectJobCandidate[] = [];
    await Promise.all(
      boards.map(async (boardToken) => {
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 5500);
          const resp = await fetch(
            `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(boardToken)}/jobs?content=true`,
            { signal: controller.signal, headers: { Accept: 'application/json' } }
          );
          clearTimeout(timeout);
          if (!resp.ok) return;
          const payload = (await resp.json()) as {
            jobs?: Array<{
              id: number;
              title: string;
              absolute_url: string;
              location?: { name?: string };
              first_published?: string;
              updated_at?: string;
              content?: string;
            }>;
          };
          const jobs = Array.isArray(payload.jobs) ? payload.jobs : [];
          for (const job of jobs) {
            const locName = job.location?.name || 'India';
            if (!isIndiaOrRemoteEligible(locName)) continue;
            const cleanDesc = stripHtml(job.content || '').slice(0, 12000);
            const hasFirstPublished = Boolean(job.first_published && !Number.isNaN(Date.parse(job.first_published)));
            fetched.push({
              title: (job.title || 'Technology Role').slice(0, 200),
              company: boardToken.charAt(0).toUpperCase() + boardToken.slice(1),
              location: locName.slice(0, 150),
              workMode: locName.toLowerCase().includes('remote') ? 'Remote' : 'Hybrid',
              employmentType: 'Full-time',
              salaryRange: extractPublishedSalaryRange('', cleanDesc),
              experienceRange: extractPublishedExperienceRange('', cleanDesc),
              sourceId: 'greenhouse_public',
              sourceName: 'Greenhouse Public Career Pages',
              sourceCapability: 'permitted_public_feed',
              sourceJobId: `gh-${boardToken}-${job.id}`,
              originalJobUrl: job.absolute_url,
              directApplicationUrl: resolveDirectApplicationUrl('greenhouse_public', job.absolute_url),
              description: cleanDesc || `${job.title} at ${boardToken} (${locName})`,
              descriptionHash: computeContentHash(cleanDesc || job.title),
              // Strictly use first_published for original posting date; updated_at alone stays unverified_date!
              originalPostedAt: hasFirstPublished ? new Date(job.first_published!).toISOString() : '',
              lastUpdatedAt: job.updated_at || '',
              hasVerifiedPostedDate: hasFirstPublished,
              isExpired: false,
            });
          }
        } catch {
          // Non-fatal single board timeout
        }
      })
    );
    pool = fetched;
    connectorCache.set(cacheKey, { expiresAt: Date.now() + CONNECTOR_CACHE_TTL_MS, items: pool });
  }

  const ranked = pool
    .map((item) => ({
      item,
      rel: relevanceKeywordScore(`${item.title} ${item.company} ${item.location} ${item.description.slice(0, 800)}`, terms, roleQueries),
    }))
    .filter((entry) => (terms.length > 0 ? entry.rel > 0 : true))
    .sort((a, b) => b.rel - a.rel)
    .slice(0, 12)
    .map((e) => e.item);

  return {
    items: ranked,
    report: {
      connectorId: 'greenhouse_public',
      sourceName: 'Greenhouse Public Career Pages',
      status: 'ok',
      totalFetched: ranked.length,
      verified24hCount: 0,
      unverifiedDateCount: 0,
      note: `Searched ${boards.length} India-hiring public Greenhouse boards.`,
    },
  };
}

async function fetchLeverDirectJobs(
  terms: string[],
  roleQueries: string[]
): Promise<{ items: RawDirectJobCandidate[]; report: DirectJobConnectorReport }> {
  const slugs = ['paytm', 'cred', 'fampay', 'hevo', 'meesho', 'razorpay'];
  const cacheKey = `lever:${slugs.join(',')}`;
  let pool: RawDirectJobCandidate[] = [];

  const cached = connectorCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    pool = cached.items;
  } else {
    const fetched: RawDirectJobCandidate[] = [];
    await Promise.all(
      slugs.map(async (slug) => {
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 5500);
          const resp = await fetch(`https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`, {
            signal: controller.signal,
            headers: { Accept: 'application/json' },
          });
          clearTimeout(timeout);
          if (!resp.ok) return;
          const postings = (await resp.json()) as Array<{
            id: string;
            text: string;
            hostedUrl: string;
            applyUrl?: string;
            categories?: { location?: string; commitment?: string; team?: string };
            workplaceType?: string;
            descriptionPlain?: string;
            createdAt?: number;
          }>;
          if (!Array.isArray(postings)) return;
          for (const post of postings) {
            const locName = post.categories?.location || 'India';
            if (!isIndiaOrRemoteEligible(locName)) continue;
            const cleanDesc = (post.descriptionPlain || `${post.text} at ${slug} (${locName})`).slice(0, 12000);
            const wp = (post.workplaceType || '').toLowerCase();
            const workMode =
              wp.includes('remote') || locName.toLowerCase().includes('remote')
                ? 'Remote'
                : wp.includes('on-site') || wp.includes('onsite')
                  ? 'Office'
                  : 'Hybrid';
            const hasCreated = typeof post.createdAt === 'number' && post.createdAt > 0;
            fetched.push({
              title: (post.text || 'Technology Role').slice(0, 200),
              company: slug.charAt(0).toUpperCase() + slug.slice(1),
              location: locName.slice(0, 150),
              workMode,
              employmentType: (post.categories?.commitment || 'Full-time').slice(0, 60),
              salaryRange: extractPublishedSalaryRange('', cleanDesc),
              experienceRange: extractPublishedExperienceRange('', cleanDesc),
              sourceId: 'lever_public',
              sourceName: 'Lever Public Career Pages',
              sourceCapability: 'permitted_public_feed',
              sourceJobId: `lever-${slug}-${post.id}`,
              originalJobUrl: post.hostedUrl,
              directApplicationUrl: resolveDirectApplicationUrl('lever_public', post.hostedUrl, post.applyUrl),
              description: cleanDesc,
              descriptionHash: computeContentHash(cleanDesc || post.text),
              originalPostedAt: hasCreated ? new Date(post.createdAt!).toISOString() : '',
              lastUpdatedAt: '',
              hasVerifiedPostedDate: hasCreated,
              isExpired: false,
            });
          }
        } catch {
          // Non-fatal timeout
        }
      })
    );
    pool = fetched;
    connectorCache.set(cacheKey, { expiresAt: Date.now() + CONNECTOR_CACHE_TTL_MS, items: pool });
  }

  const ranked = pool
    .map((item) => ({
      item,
      rel: relevanceKeywordScore(`${item.title} ${item.company} ${item.location} ${item.description.slice(0, 800)}`, terms, roleQueries),
    }))
    .filter((entry) => (terms.length > 0 ? entry.rel > 0 : true))
    .sort((a, b) => b.rel - a.rel)
    .slice(0, 10)
    .map((e) => e.item);

  return {
    items: ranked,
    report: {
      connectorId: 'lever_public',
      sourceName: 'Lever Public Career Pages',
      status: 'ok',
      totalFetched: ranked.length,
      verified24hCount: 0,
      unverifiedDateCount: 0,
      note: `Searched ${slugs.length} public Lever company boards with original createdAt timestamps.`,
    },
  };
}

async function fetchRemotiveDirectJobs(
  primaryQuery: string
): Promise<{ items: RawDirectJobCandidate[]; report: DirectJobConnectorReport }> {
  try {
    const searchParam = encodeURIComponent(primaryQuery || 'software');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    const resp = await fetch(`https://remotive.com/api/remote-jobs?search=${searchParam}&limit=16`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    clearTimeout(timeout);
    if (!resp.ok) {
      return {
        items: [],
        report: {
          connectorId: 'remotive_public',
          sourceName: 'Remotive Public Feed',
          status: 'error',
          totalFetched: 0,
          verified24hCount: 0,
          unverifiedDateCount: 0,
          note: `Remotive returned HTTP ${resp.status}.`,
        },
      };
    }

    const data = (await resp.json()) as {
      jobs?: Array<{
        id: number;
        url: string;
        title: string;
        company_name: string;
        candidate_required_location?: string;
        job_type?: string;
        salary?: string;
        publication_date?: string;
        description?: string;
      }>;
    };

    const jobs = Array.isArray(data.jobs) ? data.jobs : [];
    const items: RawDirectJobCandidate[] = jobs
      .filter((j) => isIndiaOrRemoteEligible(j.candidate_required_location || 'Worldwide'))
      .slice(0, 10)
      .map((j) => {
        const cleanDesc = stripHtml(j.description || '').slice(0, 12000);
        const hasPubDate = Boolean(j.publication_date && !Number.isNaN(Date.parse(j.publication_date)));
        return {
          title: (j.title || 'Remote Role').slice(0, 200),
          company: (j.company_name || 'Employer').slice(0, 150),
          location: (j.candidate_required_location || 'Remote (India Eligible)').slice(0, 150),
          workMode: 'Remote',
          employmentType: (j.job_type || 'Full-time').replace(/_/g, ' '),
          salaryRange: extractPublishedSalaryRange(j.salary, cleanDesc),
          experienceRange: extractPublishedExperienceRange('', cleanDesc),
          sourceId: 'remotive_public',
          sourceName: 'Remotive Public Feed',
          sourceCapability: 'permitted_public_feed',
          sourceJobId: `remotive-${j.id}`,
          originalJobUrl: j.url,
          directApplicationUrl: resolveDirectApplicationUrl('remotive_public', j.url),
          description: cleanDesc || `${j.title} at ${j.company_name}`,
          descriptionHash: computeContentHash(cleanDesc || j.title),
          originalPostedAt: hasPubDate ? new Date(j.publication_date!).toISOString() : '',
          lastUpdatedAt: '',
          hasVerifiedPostedDate: hasPubDate,
          isExpired: false,
        };
      });

    return {
      items,
      report: {
        connectorId: 'remotive_public',
        sourceName: 'Remotive Public Feed',
        status: 'ok',
        totalFetched: items.length,
        verified24hCount: 0,
        unverifiedDateCount: 0,
        note: 'Queried Remotive public API with publication_date verification.',
      },
    };
  } catch {
    return {
      items: [],
      report: {
        connectorId: 'remotive_public',
        sourceName: 'Remotive Public Feed',
        status: 'error',
        totalFetched: 0,
        verified24hCount: 0,
        unverifiedDateCount: 0,
        note: 'Remotive public API timed out or unreachable.',
      },
    };
  }
}

async function fetchJobicyDirectJobs(
  primaryQuery: string
): Promise<{ items: RawDirectJobCandidate[]; report: DirectJobConnectorReport }> {
  try {
    const tag = encodeURIComponent((primaryQuery || 'engineer').split(/\s+/)[0].toLowerCase());
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    const resp = await fetch(`https://jobicy.com/api/v2/remote-jobs?count=16&geo=apac&tag=${tag}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    clearTimeout(timeout);
    if (!resp.ok) {
      return {
        items: [],
        report: {
          connectorId: 'jobicy_apac',
          sourceName: 'Jobicy APAC & India Public Feed',
          status: 'error',
          totalFetched: 0,
          verified24hCount: 0,
          unverifiedDateCount: 0,
          note: `Jobicy returned HTTP ${resp.status}.`,
        },
      };
    }

    const data = (await resp.json()) as {
      jobs?: Array<{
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
      }>;
    };

    const jobs = Array.isArray(data.jobs) ? data.jobs : [];
    const items: RawDirectJobCandidate[] = jobs.slice(0, 10).map((j) => {
      const cleanDesc = stripHtml(j.jobDescription || j.jobExcerpt || `${j.jobTitle} at ${j.companyName}`).slice(
        0,
        12000
      );
      const explicitSalary =
        j.annualSalaryMin && j.annualSalaryMax
          ? `${j.salaryCurrency || 'USD'} ${j.annualSalaryMin} – ${j.annualSalaryMax}`
          : '';
      const hasPubDate = Boolean(j.pubDate && !Number.isNaN(Date.parse(j.pubDate)));
      return {
        title: (j.jobTitle || 'Technology Role').slice(0, 200),
        company: (j.companyName || 'Employer').slice(0, 150),
        location: (j.jobGeo || 'APAC / India Remote').slice(0, 150),
        workMode: 'Remote',
        employmentType: (j.jobType?.[0] || 'Full-time').slice(0, 60),
        salaryRange: extractPublishedSalaryRange(explicitSalary, cleanDesc),
        experienceRange: extractPublishedExperienceRange('', cleanDesc),
        sourceId: 'jobicy_apac',
        sourceName: 'Jobicy APAC & India Public Feed',
        sourceCapability: 'permitted_public_feed',
        sourceJobId: `jobicy-${j.id}`,
        originalJobUrl: j.url,
        directApplicationUrl: resolveDirectApplicationUrl('jobicy_apac', j.url),
        description: cleanDesc,
        descriptionHash: computeContentHash(cleanDesc || j.jobTitle),
        originalPostedAt: hasPubDate ? new Date(j.pubDate!).toISOString() : '',
        lastUpdatedAt: '',
        hasVerifiedPostedDate: hasPubDate,
        isExpired: false,
      };
    });

    return {
      items,
      report: {
        connectorId: 'jobicy_apac',
        sourceName: 'Jobicy APAC & India Public Feed',
        status: 'ok',
        totalFetched: items.length,
        verified24hCount: 0,
        unverifiedDateCount: 0,
        note: 'Queried Jobicy APAC public API with pubDate verification.',
      },
    };
  } catch {
    return {
      items: [],
      report: {
        connectorId: 'jobicy_apac',
        sourceName: 'Jobicy APAC & India Public Feed',
        status: 'error',
        totalFetched: 0,
        verified24hCount: 0,
        unverifiedDateCount: 0,
        note: 'Jobicy public API timed out or unreachable.',
      },
    };
  }
}

// Authorized Sandbox ATS listings (clearly labelled as Authorized Partner Sandbox so fresh <24h
// India listings with verified timestamps and optional publicly listed HR emails can be tested end-to-end).
function getAuthorizedSandboxDirectJobs(
  now: Date,
  terms: string[],
  roleQueries: string[]
): { items: RawDirectJobCandidate[]; report: DirectJobConnectorReport } {
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 60 * 60 * 1000).toISOString();
  const catalog = [
    {
      sourceJobId: 'sbx-dir-sdet-blr-201',
      title: 'Senior SDET — Playwright, Java & API Automation',
      company: 'Veridian FinTech Systems (Authorized Sandbox ATS)',
      location: 'Bengaluru, Karnataka',
      workMode: 'Hybrid',
      employmentType: 'Full-time',
      salaryRange: '₹18 – 28 LPA',
      experienceRange: '3 – 6 years',
      originalJobUrl: 'https://sandbox-ats.applypilot.local/jobs/veridian-sdet-playwright-java-blr',
      directApplicationUrl: 'https://sandbox-ats.applypilot.local/jobs/veridian-sdet-playwright-java-blr/apply',
      postedAt: hoursAgo(4),
      description:
        'Hiring a Senior SDET in Bengaluru (Hybrid) to architect UI and REST API automation frameworks using Playwright, Selenium WebDriver, Java, TypeScript, RestAssured, GitHub Actions CI/CD, and Agile quality gates. Published compensation: ₹18 – 28 LPA. Candidates may apply directly via the ATS link or send their resume to talent.veridian@sandbox-ats.applypilot.local.',
    },
    {
      sourceJobId: 'sbx-dir-fs-hyd-202',
      title: 'Full-Stack Software Engineer (React, TypeScript, Node.js)',
      company: 'Kaveri Cloud Logistics (Authorized Sandbox ATS)',
      location: 'Hyderabad, Telangana',
      workMode: 'Hybrid',
      employmentType: 'Full-time',
      salaryRange: '₹16 – 26 LPA',
      experienceRange: '2 – 5 years',
      originalJobUrl: 'https://sandbox-ats.applypilot.local/jobs/kaveri-fullstack-react-node-hyd',
      directApplicationUrl: 'https://sandbox-ats.applypilot.local/jobs/kaveri-fullstack-react-node-hyd/apply',
      postedAt: hoursAgo(7),
      description:
        'Build real-time supply chain web applications in Hyderabad. Core stack: React, TypeScript, Node.js, Express, REST APIs, PostgreSQL, Firestore, Tailwind CSS, Docker, and automated integration tests. Apply via direct ATS link; recruiter contact is not publicly listed for this role.',
    },
    {
      sourceJobId: 'sbx-dir-qa-pune-203',
      title: 'QA Automation Lead — Microservices & CI/CD',
      company: 'Deccan HealthTech Labs (Authorized Sandbox ATS)',
      location: 'Pune, Maharashtra',
      workMode: 'Remote',
      employmentType: 'Full-time',
      salaryRange: '₹20 – 32 LPA',
      experienceRange: '4 – 8 years',
      originalJobUrl: 'https://sandbox-ats.applypilot.local/jobs/deccan-qa-lead-api-cicd-pune',
      directApplicationUrl: 'https://sandbox-ats.applypilot.local/jobs/deccan-qa-lead-api-cicd-pune/apply',
      postedAt: hoursAgo(11),
      description:
        'Remote India role (HQ Pune). Lead QA automation across web and backend services using Playwright, Selenium, Java, TestNG, RestAssured, JMeter, Docker, and Jenkins CI/CD. Direct inquiries: hiring.deccan@sandbox-ats.applypilot.local.',
    },
    {
      sourceJobId: 'sbx-dir-be-blr-204',
      title: 'Backend Engineer — Node.js, Python & Cloud APIs',
      company: 'IndusPay Infrastructure (Authorized Sandbox ATS)',
      location: 'Bengaluru, Karnataka',
      workMode: 'Office',
      employmentType: 'Full-time',
      salaryRange: 'Not disclosed',
      experienceRange: '3 – 7 years',
      originalJobUrl: 'https://sandbox-ats.applypilot.local/jobs/induspay-backend-nodejs-cloud-blr',
      directApplicationUrl: 'https://sandbox-ats.applypilot.local/jobs/induspay-backend-nodejs-cloud-blr/apply',
      postedAt: hoursAgo(15),
      description:
        'Architect high-throughput payment APIs in Bengaluru. Requirements: Node.js, TypeScript or Python, PostgreSQL, Redis, distributed queues, idempotency design, Google Cloud / AWS, and automated testing. Salary not disclosed publicly.',
    },
    {
      sourceJobId: 'sbx-dir-data-mum-205',
      title: 'Data & Analytics Engineer — SQL, Python & Cloud BI',
      company: 'Sahyadri Retail Analytics (Authorized Sandbox ATS)',
      location: 'Mumbai, Maharashtra',
      workMode: 'Hybrid',
      employmentType: 'Full-time',
      salaryRange: '₹15 – 24 LPA',
      experienceRange: '2 – 5 years',
      originalJobUrl: 'https://sandbox-ats.applypilot.local/jobs/sahyadri-data-analytics-mum',
      directApplicationUrl: 'https://sandbox-ats.applypilot.local/jobs/sahyadri-data-analytics-mum/apply',
      postedAt: hoursAgo(19),
      description:
        'Design scalable analytics pipelines and dashboards in Mumbai. Core stack: SQL, Python, BigQuery, dbt, Airflow, Looker/Power BI, and data quality automation. Public recruiting contact: careers.sahyadri@sandbox-ats.applypilot.local.',
    },
  ];

  const items: RawDirectJobCandidate[] = catalog
    .map((j) => ({
      item: {
        title: j.title,
        company: j.company,
        location: j.location,
        workMode: j.workMode,
        employmentType: j.employmentType,
        salaryRange: j.salaryRange,
        experienceRange: j.experienceRange,
        sourceId: 'applypilot_sandbox_ats',
        sourceName: 'ApplyPilot Authorized Sandbox ATS',
        sourceCapability: 'authorized_partner' as ConnectorCapability,
        sourceJobId: j.sourceJobId,
        originalJobUrl: j.originalJobUrl,
        directApplicationUrl: j.directApplicationUrl,
        description: j.description,
        descriptionHash: computeContentHash(j.description),
        originalPostedAt: j.postedAt,
        lastUpdatedAt: j.postedAt,
        hasVerifiedPostedDate: true,
        isExpired: false,
      },
      rel: relevanceKeywordScore(`${j.title} ${j.description} ${j.location}`, terms, roleQueries),
    }))
    .sort((a, b) => b.rel - a.rel)
    .map((e) => e.item);

  return {
    items,
    report: {
      connectorId: 'applypilot_sandbox_ats',
      sourceName: 'ApplyPilot Authorized Sandbox ATS',
      status: 'ok',
      totalFetched: items.length,
      verified24hCount: items.length,
      unverifiedDateCount: 0,
      note: 'Authorized partner sandbox feed with verified <24h IST timestamps for live testing.',
    },
  };
}

// ---------------------------------------------------------------------------
// 6. Main Direct Job Search Orchestrator (Deduplicate + Verify Dates + Extract HR Email)
// ---------------------------------------------------------------------------

export async function searchDirectJobsPast24Hours(params: {
  primaryRole: string;
  secondaryRoles?: string[];
  searchQueries?: string[];
  skills?: string[];
  preferredLocations?: string[];
  includeSandbox?: boolean;
  now?: Date;
}): Promise<DirectJobSearchOutput> {
  const now = params.now || new Date();
  const window = computeIst24HourWindow(now);
  const roleQueries = Array.from(
    new Set([params.primaryRole, ...(params.secondaryRoles || []), ...(params.searchQueries || [])].filter(Boolean))
  );
  const terms = buildSearchTerms(roleQueries, params.skills || []);
  const primaryQuery = params.primaryRole || params.skills?.[0] || 'software';

  const [greenhouse, lever, remotive, jobicy] = await Promise.all([
    fetchGreenhouseDirectJobs(terms, roleQueries),
    fetchLeverDirectJobs(terms, roleQueries),
    fetchRemotiveDirectJobs(primaryQuery),
    fetchJobicyDirectJobs(primaryQuery),
  ]);

  const sandbox =
    params.includeSandbox !== false
      ? getAuthorizedSandboxDirectJobs(now, terms, roleQueries)
      : null;

  const allReports = [
    greenhouse.report,
    lever.report,
    remotive.report,
    jobicy.report,
    ...(sandbox ? [sandbox.report] : []),
  ];

  const combinedRaw = [
    ...(sandbox ? sandbox.items : []),
    ...lever.items,
    ...remotive.items,
    ...jobicy.items,
    ...greenhouse.items,
  ];

  // Deduplicate across sources by normalized canonical URL and (company + title + location)
  const seenUrls = new Set<string>();
  const seenSignatures = new Set<string>();
  const enrichedJobs: Array<Omit<DirectJobResult, 'id' | 'uid' | 'searchId' | 'createdAt' | 'updatedAt'>> = [];

  const reportById = new Map(allReports.map((r) => [r.connectorId, r]));

  for (const raw of combinedRaw) {
    if (raw.isExpired) continue;
    const normUrl = raw.originalJobUrl.trim().toLowerCase().replace(/\/+$/, '');
    const sig = `${raw.company.toLowerCase().trim()}|${raw.title.toLowerCase().trim()}|${raw.location.toLowerCase().trim()}`;
    if (seenUrls.has(normUrl) || seenSignatures.has(sig)) continue;
    seenUrls.add(normUrl);
    seenSignatures.add(sig);

    const freshness = classifyPostingFreshness({
      originalPostedAt: raw.originalPostedAt,
      hasVerifiedPostedDate: raw.hasVerifiedPostedDate,
      window,
    });

    const hr = extractPublicHrEmail(raw.description, raw.sourceName);
    const rep = reportById.get(raw.sourceId);
    if (rep) {
      if (freshness.freshnessStatus === 'verified_24h') rep.verified24hCount += 1;
      if (freshness.freshnessStatus === 'unverified_date') rep.unverifiedDateCount += 1;
    }

    enrichedJobs.push({
      title: raw.title,
      company: raw.company,
      location: raw.location,
      workMode: raw.workMode,
      employmentType: raw.employmentType,
      salaryRange: raw.salaryRange || 'Not disclosed',
      experienceRange: raw.experienceRange || 'Not specified',
      sourceId: raw.sourceId,
      sourceName: raw.sourceName,
      sourceCapability: raw.sourceCapability,
      sourceJobId: raw.sourceJobId,
      originalJobUrl: raw.originalJobUrl,
      directApplicationUrl: raw.directApplicationUrl,
      description: raw.description,
      descriptionHash: raw.descriptionHash,
      originalPostedAt: raw.originalPostedAt,
      postedAtIst: freshness.postedAtIst,
      lastUpdatedAt: raw.lastUpdatedAt,
      freshnessStatus: freshness.freshnessStatus,
      isExpired: false,
      hrEmail: hr.hrEmail,
      hrEmailVerified: hr.hrEmailVerified,
      hrEmailSource: hr.hrEmailSource,
      matchScore: 0,
      matchedSkills: [],
      missingSkills: [],
      matchExplanation: '',
      saved: false,
    });
  }

  // Sort: verified_24h newest first, then unverified_date, then older_than_24h
  const freshnessRank: Record<DirectJobFreshnessStatus, number> = {
    verified_24h: 0,
    unverified_date: 1,
    older_than_24h: 2,
  };

  enrichedJobs.sort((a, b) => {
    const rankDiff = freshnessRank[a.freshnessStatus] - freshnessRank[b.freshnessStatus];
    if (rankDiff !== 0) return rankDiff;
    const tA = a.originalPostedAt ? Date.parse(a.originalPostedAt) : 0;
    const tB = b.originalPostedAt ? Date.parse(b.originalPostedAt) : 0;
    return tB - tA;
  });

  const verified24hCount = enrichedJobs.filter((j) => j.freshnessStatus === 'verified_24h').length;
  const unverifiedDateCount = enrichedJobs.filter((j) => j.freshnessStatus === 'unverified_date').length;
  const olderCount = enrichedJobs.filter((j) => j.freshnessStatus === 'older_than_24h').length;
  const withPublicHrEmailCount = enrichedJobs.filter((j) => j.hrEmailVerified).length;

  return {
    window,
    jobs: enrichedJobs,
    connectorReports: allReports,
    manualOnlyPortalsNote:
      'Searched only permitted public APIs and authorized ATS feeds (Greenhouse, Lever, Remotive, Jobicy APAC, Authorized Sandbox ATS). Closed portals like LinkedIn, Naukri, Indeed, Foundit, and Instahyre are not scraped to respect platform terms.',
    stats: {
      totalDiscovered: enrichedJobs.length,
      verified24hCount,
      unverifiedDateCount,
      olderCount,
      withPublicHrEmailCount,
    },
  };
}

// ---------------------------------------------------------------------------
// 7. Cached Explainable Match Scoring (0–100, Gemini + Honest Deterministic Fallback)
// ---------------------------------------------------------------------------

const matchResultCache = new Map<string, { expiresAt: number; report: MatchReport }>();
const MATCH_CACHE_TTL_MS = 30 * 60 * 1000;

export function computeDeterministicMatchFallback(params: {
  job: { title: string; company: string; location: string; workMode: string; salaryRange: string; description: string };
  candidateSkills: string[];
  primaryRole: string;
  secondaryRoles: string[];
  preferredLocations: string[];
}): MatchReport {
  const haystack = `${params.job.title} ${params.job.description}`.toLowerCase();
  const uniqueSkills = Array.from(new Set(params.candidateSkills.map((s) => s.trim()).filter((s) => s.length >= 2)));

  const matchedSkills: string[] = [];
  for (const skill of uniqueSkills) {
    if (haystack.includes(skill.toLowerCase())) {
      matchedSkills.push(skill);
    }
  }

  // Common tech keywords mentioned in JD that candidate didn't list
  const commonKeywords = [
    'Playwright', 'Selenium', 'Cypress', 'Java', 'TypeScript', 'JavaScript', 'Python', 'Go', 'React', 'Node.js',
    'SQL', 'PostgreSQL', 'MongoDB', 'AWS', 'GCP', 'Docker', 'Kubernetes', 'REST', 'GraphQL', 'CI/CD', 'Jenkins',
    'GitHub Actions', 'Appium', 'JMeter', 'TestNG', 'RestAssured', 'Redis', 'Kafka', 'Spring Boot', 'Angular', 'Next.js',
  ];
  const candidateLower = new Set(uniqueSkills.map((s) => s.toLowerCase()));
  const missingSkills = commonKeywords
    .filter((kw) => haystack.includes(kw.toLowerCase()) && !candidateLower.has(kw.toLowerCase()))
    .slice(0, 6);

  const totalJdSignals = Math.max(1, matchedSkills.length + missingSkills.length);
  const skillsScore = Math.min(100, Math.round((matchedSkills.length / totalJdSignals) * 100));

  const titleLower = params.job.title.toLowerCase();
  const roleTokens = [params.primaryRole, ...params.secondaryRoles]
    .join(' ')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
  const titleHits = roleTokens.filter((w) => titleLower.includes(w)).length;
  const titleScore = roleTokens.length > 0 ? Math.min(100, Math.round((titleHits / Math.min(3, roleTokens.length)) * 100)) : 50;

  const locLower = params.job.location.toLowerCase();
  const locMatched =
    locLower.includes('remote') ||
    params.preferredLocations.some((l) => locLower.includes(l.toLowerCase().split(',')[0].trim()));
  const locationScore = locMatched ? 90 : isIndiaOrRemoteEligible(locLower) ? 70 : 45;
  const experienceScore = 70;
  const responsibilitiesScore = Math.round((skillsScore * 0.65 + titleScore * 0.35));
  const salaryScore = params.job.salaryRange && params.job.salaryRange !== 'Not disclosed' ? 80 : 65;

  const overallScore = Math.max(
    15,
    Math.min(
      98,
      Math.round(
        skillsScore * 0.38 +
          titleScore * 0.22 +
          responsibilitiesScore * 0.16 +
          experienceScore * 0.1 +
          locationScore * 0.08 +
          salaryScore * 0.06
      )
    )
  );

  const recommendation: MatchReport['recommendation'] =
    overallScore >= 82
      ? 'strong_match'
      : overallScore >= 68
        ? 'good_match'
        : overallScore >= 52
          ? 'borderline'
          : 'reject';

  return {
    overallScore,
    breakdown: {
      skillsScore,
      experienceScore,
      titleScore,
      responsibilitiesScore,
      locationScore,
      salaryScore,
    },
    matchedSkills: matchedSkills.slice(0, 10),
    missingSkills,
    relevantExperience: `Evaluated against ${params.primaryRole} background (${matchedSkills.length} overlapping skill signals).`,
    experienceGap: missingSkills.length
      ? `Job description mentions ${missingSkills.slice(0, 3).join(', ')} not explicitly found in resume.`
      : 'No major missing technical keywords detected.',
    salaryCompatibility:
      params.job.salaryRange === 'Not disclosed'
        ? 'Salary not publicly disclosed on this posting.'
        : `Published compensation: ${params.job.salaryRange}.`,
    locationCompatibility: locMatched
      ? `Matches preferred location or remote mode (${params.job.location}).`
      : `Listed in ${params.job.location}.`,
    recommendation,
    reasonsToRecommend: matchedSkills.length
      ? [`Matches ${matchedSkills.slice(0, 4).join(', ')} from your verified resume.`]
      : ['Role domain aligns with your search criteria.'],
    reasonsToReject: missingSkills.length
      ? [`Missing explicit resume mention of: ${missingSkills.slice(0, 3).join(', ')}.`]
      : [],
  };
}

export async function scoreDirectJobsBatch(params: {
  jobs: Array<{
    sourceJobId: string;
    title: string;
    company: string;
    location: string;
    workMode: string;
    salaryRange: string;
    experienceRange: string;
    description: string;
    descriptionHash: string;
  }>;
  profile: Partial<UserProfile>;
  preferences: Partial<JobPreferences>;
  resumeData?: Partial<ExtractedResumeData>;
  primaryRole: string;
  secondaryRoles: string[];
  apiKey?: string;
}): Promise<{
  scores: Record<
    string,
    {
      matchScore: number;
      matchedSkills: string[];
      missingSkills: string[];
      matchExplanation: string;
      matchReport: MatchReport;
      scoredBy: 'gemini' | 'cache' | 'fallback';
    }
  >;
  geminiCallsUsed: number;
}> {
  const candidateSkills = [
    ...(params.resumeData?.technicalSkills || []),
    ...(params.resumeData?.automationTestingSkills || []),
    ...(params.resumeData?.programmingLanguages || []),
    ...(params.resumeData?.frameworks || []),
    ...(params.resumeData?.toolsAndTechnologies || []),
    ...(params.preferences?.requiredSkills || []),
  ];
  const candidateFingerprint = computeContentHash(
    JSON.stringify({
      role: params.primaryRole,
      exp: params.profile.totalExperienceYears ?? params.resumeData?.totalYearsOfExperience ?? 0,
      skills: candidateSkills.slice(0, 20),
      locs: params.preferences.preferredLocations || [],
    })
  ).slice(0, 16);

  const scores: Record<
    string,
    {
      matchScore: number;
      matchedSkills: string[];
      missingSkills: string[];
      matchExplanation: string;
      matchReport: MatchReport;
      scoredBy: 'gemini' | 'cache' | 'fallback';
    }
  > = {};

  let geminiCallsUsed = 0;
  // Cap live Gemini calls to top 12 postings per search for cost & latency control;
  // remaining postings use honest deterministic keyword overlap scoring.
  const MAX_AI_SCORED = 12;
  const CONCURRENCY = 3;

  const jobsToAiScore = params.jobs.slice(0, MAX_AI_SCORED);
  const overflowJobs = params.jobs.slice(MAX_AI_SCORED);

  for (let i = 0; i < jobsToAiScore.length; i += CONCURRENCY) {
    const batch = jobsToAiScore.slice(i, i + CONCURRENCY);
    await Promise.all(
      batch.map(async (job) => {
        const cacheKey = `${candidateFingerprint}:${job.descriptionHash}`;
        const cached = matchResultCache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
          const r = cached.report;
          scores[job.sourceJobId] = {
            matchScore: r.overallScore,
            matchedSkills: r.matchedSkills.slice(0, 12),
            missingSkills: r.missingSkills.slice(0, 10),
            matchExplanation:
              r.reasonsToRecommend[0] || r.relevantExperience || 'Evaluated against your verified resume.',
            matchReport: r,
            scoredBy: 'cache',
          };
          return;
        }

        try {
          const report = await evaluateJobMatchWithGemini({
            job: {
              title: job.title,
              company: job.company,
              location: job.location,
              workMode: job.workMode,
              salaryRange: job.salaryRange,
              experienceRange: job.experienceRange,
              description: job.description,
            },
            profile: params.profile,
            preferences: params.preferences,
            resumeData: params.resumeData,
            apiKey: params.apiKey,
          });
          geminiCallsUsed += 1;
          matchResultCache.set(cacheKey, { expiresAt: Date.now() + MATCH_CACHE_TTL_MS, report });
          scores[job.sourceJobId] = {
            matchScore: report.overallScore,
            matchedSkills: report.matchedSkills.slice(0, 12),
            missingSkills: report.missingSkills.slice(0, 10),
            matchExplanation:
              report.reasonsToRecommend[0] ||
              report.relevantExperience ||
              'Evaluated against your verified resume.',
            matchReport: report,
            scoredBy: 'gemini',
          };
        } catch {
          const fallbackReport = computeDeterministicMatchFallback({
            job,
            candidateSkills,
            primaryRole: params.primaryRole,
            secondaryRoles: params.secondaryRoles,
            preferredLocations: params.preferences.preferredLocations || [],
          });
          scores[job.sourceJobId] = {
            matchScore: fallbackReport.overallScore,
            matchedSkills: fallbackReport.matchedSkills,
            missingSkills: fallbackReport.missingSkills,
            matchExplanation: fallbackReport.reasonsToRecommend[0] || fallbackReport.relevantExperience,
            matchReport: fallbackReport,
            scoredBy: 'fallback',
          };
        }
      })
    );
  }

  for (const job of overflowJobs) {
    const fallbackReport = computeDeterministicMatchFallback({
      job,
      candidateSkills,
      primaryRole: params.primaryRole,
      secondaryRoles: params.secondaryRoles,
      preferredLocations: params.preferences.preferredLocations || [],
    });
    scores[job.sourceJobId] = {
      matchScore: fallbackReport.overallScore,
      matchedSkills: fallbackReport.matchedSkills,
      missingSkills: fallbackReport.missingSkills,
      matchExplanation: fallbackReport.reasonsToRecommend[0] || fallbackReport.relevantExperience,
      matchReport: fallbackReport,
      scoredBy: 'fallback',
    };
  }

  return { scores, geminiCallsUsed };
}
