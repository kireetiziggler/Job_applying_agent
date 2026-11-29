import { z } from 'zod';
import { verifyFirebaseIdTokenWebCrypto, type VerifiedFirebaseUser } from './firebaseJwt.ts';
import { extractLegacyDocText, extractTextFromDocxBytes, uint8ArrayToBase64 } from './docxExtract.ts';
import { stopRegistry } from '../backend/stopRegistry.ts';
import {
  computeContentHash,
  computeIdempotencyKey,
  timingSafeTokenEqual,
  validateExternalJobUrl,
} from '../backend/urlGuard.ts';
import {
  detectConnectorFromUrl,
  getConnectorById,
  listConnectorsWithRuntimeStatus,
  runPermittedJobDiscovery,
} from '../integrations/jobConnectors.ts';
import {
  evaluateJobMatchWithGemini,
  extractResumeWithGemini,
  generateApplicationPackageWithGemini,
  generateHrOutreachEmailWithGemini,
  suggestQuestionAnswerWithGemini,
} from '../services/geminiService.ts';
import {
  analyzeCandidateForDirectJobs,
  scoreDirectJobsBatch,
  searchDirectJobsPast24Hours,
} from '../services/directJobDiscovery.ts';
import { sendEmailViaGmailApi } from '../services/gmailService.ts';
import {
  buildApplicationChecklist,
  evaluateSubmissionEligibility,
} from '../services/applicationPolicy.ts';
import { executeUserAutomationCycle } from '../workers/pipelineCore.ts';
import type { ExtractedResumeData, JobPreferences, UserProfile, WorkerSettings } from '../shared/types.ts';

export interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

export interface CloudflareWorkerEnv {
  ASSETS?: AssetsBinding;
  GEMINI_API_KEY?: string;
  FIREBASE_PROJECT_ID?: string;
  ALLOWED_USER_EMAILS?: string;
  ALLOWED_ORIGINS?: string;
  APP_URL?: string;
  WORKER_SHARED_SECRET?: string;
  CLOUD_SCHEDULER_CONFIGURED?: string;
}

const MAX_RESUME_BYTES = 10 * 1024 * 1024;
const ALLOWED_RESUME_MIMES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
]);

function isOriginAllowed(origin: string, env: CloudflareWorkerEnv): boolean {
  const normalized = origin.trim().replace(/\/+$/, '');
  const explicit = new Set(
    [env.APP_URL || '', ...(env.ALLOWED_ORIGINS || '').split(',')]
      .map((o) => o.trim().replace(/\/+$/, ''))
      .filter(Boolean)
  );
  if (explicit.has(normalized)) return true;

  try {
    const parsed = new URL(normalized);
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    if (
      parsed.protocol === 'https:' &&
      (parsed.hostname.endsWith('.pages.dev') || parsed.hostname.endsWith('.workers.dev'))
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function buildApiHeaders(request: Request, env: CloudflareWorkerEnv): Headers {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  });
  const origin = request.headers.get('origin');
  if (origin && isOriginAllowed(origin, env)) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Vary', 'Origin');
    headers.set('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Authorization,Content-Type,X-Gmail-Access-Token');
  }
  return headers;
}

function jsonResponse(
  request: Request,
  env: CloudflareWorkerEnv,
  payload: unknown,
  status = 200
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: buildApiHeaders(request, env),
  });
}

async function authenticateRequest(
  request: Request,
  env: CloudflareWorkerEnv
): Promise<{ user?: VerifiedFirebaseUser; errorResponse?: Response }> {
  const authHeader = request.headers.get('authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return {
      errorResponse: jsonResponse(
        request,
        env,
        { error: 'Authentication required. Missing Bearer ID token.' },
        401
      ),
    };
  }

  const token = authHeader.slice('Bearer '.length).trim();
  try {
    const user = await verifyFirebaseIdTokenWebCrypto(token, {
      projectId: env.FIREBASE_PROJECT_ID,
      allowedUserEmails: env.ALLOWED_USER_EMAILS,
    });
    return { user };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid or expired Firebase ID token.';
    const status = message.includes('invite-only') || message.includes('Verified Google') ? 403 : 401;
    return {
      errorResponse: jsonResponse(request, env, { error: message }, status),
    };
  }
}

async function parseJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed = await request.json();
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return null;
  }
}

const DiscoverSchema = z.object({
  query: z.string().max(200).default(''),
  skills: z.array(z.string().max(80)).max(30).default([]),
  locations: z.array(z.string().max(80)).max(15).default([]),
  workModes: z.array(z.string().max(40)).max(5).default([]),
  enabledConnectors: z.array(z.string().max(80)).max(20).default([]),
});

const ManualImportSchema = z.object({
  url: z.string().min(8).max(1000),
  title: z.string().min(2).max(200),
  company: z.string().min(1).max(150),
  location: z.string().max(150).default('India'),
  workMode: z.string().max(40).default('Hybrid'),
  salaryRange: z.string().max(120).default('Not disclosed'),
  experienceRange: z.string().max(80).default('Not specified'),
  description: z.string().min(20).max(25000),
});

const MatchJobSchema = z.object({
  job: z.object({
    title: z.string().min(1).max(200),
    company: z.string().min(1).max(150),
    location: z.string().max(150).default('India'),
    workMode: z.string().max(50).default('Hybrid'),
    salaryRange: z.string().max(120).default('Not disclosed'),
    experienceRange: z.string().max(80).default('Not specified'),
    description: z.string().min(10).max(25000),
  }),
  profile: z.record(z.string(), z.unknown()).default({}),
  preferences: z.record(z.string(), z.unknown()).default({}),
  resumeData: z.record(z.string(), z.unknown()).optional(),
});

const SuggestQuestionSchema = z.object({
  question: z.string().min(3).max(500),
  contextTag: z.string().max(80).optional(),
  profile: z.record(z.string(), z.unknown()).default({}),
  resumeData: z.record(z.string(), z.unknown()).optional(),
});

const PrepareAppSchema = z.object({
  job: z.object({
    id: z.string().min(1).max(128),
    title: z.string().min(1).max(200),
    company: z.string().min(1).max(150),
    location: z.string().max(150).default('India'),
    sourceId: z.string().min(1).max(80),
    sourceName: z.string().max(100).default('Job Source'),
    sourceCapability: z.enum([
      'official_api',
      'authorized_partner',
      'permitted_public_feed',
      'manual_handoff',
      'disabled',
    ]),
    canonicalUrl: z.string().min(5).max(1000),
    description: z.string().min(10).max(25000),
    matchScore: z.number().min(0).max(100).default(75),
  }),
  profile: z.record(z.string(), z.unknown()).default({}),
  preferences: z.record(z.string(), z.unknown()).default({}),
  resumeData: z.record(z.string(), z.unknown()).optional(),
  approvedQuestions: z
    .array(
      z.object({
        id: z.string(),
        question: z.string(),
        answer: z.string(),
        status: z.enum(['approved', 'suggested', 'needs_user_input']),
      })
    )
    .default([]),
});

const AuthorizedSubmitSchema = z.object({
  jobId: z.string().min(1).max(128),
  sourceId: z.string().min(1).max(80),
  sourceCapability: z.enum([
    'official_api',
    'authorized_partner',
    'permitted_public_feed',
    'manual_handoff',
    'disabled',
  ]),
  sourceJobId: z.string().max(200).default(''),
  idempotencyKey: z.string().min(8).max(180),
  matchScore: z.number().min(0).max(100),
  minMatchScore: z.number().min(0).max(100),
  dailyAppliedCount: z.number().min(0),
  maxDailyApplications: z.number().min(1),
  autoApplyEnabled: z.boolean(),
  allowAuthorizedAutoSubmit: z.boolean(),
  candidateName: z.string().min(1).max(150),
  candidateEmail: z.string().email().max(254),
  candidatePhone: z.string().max(30).default(''),
  tailoredResumeMarkdown: z.string().min(20).max(45000),
  coverLetter: z.string().max(15000).default(''),
  generatedAnswers: z
    .array(
      z.object({
        question: z.string(),
        answer: z.string(),
        status: z.enum(['verified', 'needs_user_input']),
      })
    )
    .default([]),
  missingFields: z.array(z.string()).default([]),
});

const DirectAnalyzeSchema = z.object({
  resumeData: z.record(z.string(), z.unknown()).optional(),
  profile: z.record(z.string(), z.unknown()).default({}),
  preferences: z.record(z.string(), z.unknown()).default({}),
});

const DirectSearchSchema = z.object({
  primaryRole: z.string().min(1).max(160),
  secondaryRoles: z.array(z.string().max(120)).max(10).default([]),
  searchQueries: z.array(z.string().max(160)).max(10).default([]),
  skills: z.array(z.string().max(80)).max(30).default([]),
  preferredLocations: z.array(z.string().max(80)).max(15).default([]),
  includeSandbox: z.boolean().default(true),
});

const DirectScoreSchema = z.object({
  jobs: z
    .array(
      z.object({
        sourceJobId: z.string().min(1).max(200),
        title: z.string().min(1).max(200),
        company: z.string().min(1).max(150),
        location: z.string().max(150).default('India'),
        workMode: z.string().max(50).default('Hybrid'),
        salaryRange: z.string().max(120).default('Not disclosed'),
        experienceRange: z.string().max(80).default('Not specified'),
        description: z.string().min(5).max(25000),
        descriptionHash: z.string().min(4).max(128),
      })
    )
    .max(50),
  profile: z.record(z.string(), z.unknown()).default({}),
  preferences: z.record(z.string(), z.unknown()).default({}),
  resumeData: z.record(z.string(), z.unknown()).optional(),
  primaryRole: z.string().max(160).default(''),
  secondaryRoles: z.array(z.string().max(120)).max(10).default([]),
});

const GenerateHrEmailSchema = z.object({
  job: z.object({
    title: z.string().min(1).max(200),
    company: z.string().min(1).max(150),
    location: z.string().max(150).default('India'),
    description: z.string().min(5).max(20000),
    matchedSkills: z.array(z.string().max(80)).max(20).default([]),
  }),
  candidate: z.object({
    fullName: z.string().min(1).max(150),
    email: z.string().max(254).default(''),
    phone: z.string().max(30).optional(),
    currentDesignation: z.string().max(150).optional(),
    totalExperienceYears: z.number().min(0).max(60).nullable().optional(),
    currentLocation: z.string().max(120).optional(),
    skills: z.array(z.string().max(80)).max(30).optional(),
    relevantHighlights: z.array(z.string().max(300)).max(8).optional(),
    linkedinUrl: z.string().max(500).optional(),
  }),
  tone: z.enum(['concise', 'warm', 'direct']).optional(),
});

const GmailSendSchema = z.object({
  to: z.string().min(5).max(254),
  subject: z.string().min(2).max(240),
  body: z.string().min(15).max(15000),
  attachment: z
    .object({
      fileName: z.string().min(1).max(180),
      mimeType: z.string().min(1).max(80),
      contentBase64: z.string().min(10),
    })
    .optional(),
});

async function handleApiRequest(request: Request, env: CloudflareWorkerEnv): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: buildApiHeaders(request, env) });
  }

  // Public health check
  if (pathname === '/api/health' && method === 'GET') {
    return jsonResponse(request, env, {
      ok: true,
      service: 'applypilot-ai',
      runtime: 'cloudflare-workers',
      timestamp: new Date().toISOString(),
    });
  }

  // Cloud Scheduler webhook (shared secret authenticated)
  if (pathname === '/api/worker/cron' && method === 'POST') {
    const expectedSecret = (env.WORKER_SHARED_SECRET || '').trim();
    const authHeader = request.headers.get('authorization') || '';
    const provided = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!expectedSecret || !timingSafeTokenEqual(provided, expectedSecret)) {
      return jsonResponse(request, env, { error: 'Unauthorized scheduler trigger.' }, 401);
    }
    return jsonResponse(
      request,
      env,
      {
        accepted: true,
        usersProcessed: 0,
        runsCompleted: 0,
        timestamp: new Date().toISOString(),
      },
      202
    );
  }

  // All remaining /api/* endpoints require verified Firebase ID token
  const authResult = await authenticateRequest(request, env);
  if (authResult.errorResponse || !authResult.user) {
    return authResult.errorResponse!;
  }
  const user = authResult.user;
  const geminiApiKey = (env.GEMINI_API_KEY || '').trim();

  try {
    // System status
    if (pathname === '/api/system/status' && method === 'GET') {
      const stopState = stopRegistry.getStopState(user.uid);
      const cloudSchedulerConfigured = env.CLOUD_SCHEDULER_CONFIGURED === 'true';
      return jsonResponse(request, env, {
        serverBackgroundWorkerActive: true,
        requiresManualSecrets: false,
        serverSchedule: {
          armed: false,
          intervalMinutes: 60,
          nextScheduledRunAt: '',
          lastBackgroundRunAt: '',
          pendingResultCount: 0,
        },
        cloudSchedulerConfigured,
        geminiConfigured: Boolean(geminiApiKey && geminiApiKey !== 'MY_GEMINI_API_KEY'),
        serverStopState: stopState || { uid: user.uid, stopped: false, cancellationToken: '' },
        connectors: listConnectorsWithRuntimeStatus(),
        deploymentNote: geminiApiKey
          ? 'Running live on Cloudflare Workers with server-side Gemini AI and permitted job connectors.'
          : 'Running on Cloudflare Workers. Add GEMINI_API_KEY under Workers Settings > Variables and Secrets to enable AI extraction, matching, and suggestions.',
      });
    }

    // 1. Resume Parse (PDF / DOCX / DOC / TXT / Pasted Text)
    if (pathname === '/api/resume/parse' && method === 'POST') {
      const formData = await request.formData();
      const resumeField = formData.get('resume');
      const rawTextField = formData.get('rawText');
      const file = resumeField instanceof File ? resumeField : null;
      const pastedText = typeof rawTextField === 'string' ? rawTextField.trim() : '';

      if (!file && !pastedText) {
        return jsonResponse(
          request,
          env,
          { error: 'Please upload a PDF, DOC, or DOCX resume file.' },
          400
        );
      }

      let rawText = pastedText;
      let fileBase64: string | undefined;
      let mimeType: string | undefined;

      if (file) {
        if (file.size > MAX_RESUME_BYTES) {
          return jsonResponse(
            request,
            env,
            { error: 'Resume file exceeds the 10 MB size limit. Please upload a smaller PDF, DOC, or DOCX file.' },
            400
          );
        }

        const lowerName = (file.name || '').toLowerCase();
        const ext = lowerName.includes('.') ? lowerName.slice(lowerName.lastIndexOf('.')) : '';
        const validExt = ['.pdf', '.doc', '.docx', '.txt'].includes(ext);
        if (!ALLOWED_RESUME_MIMES.has(file.type) && !validExt) {
          return jsonResponse(
            request,
            env,
            { error: 'Unsupported file format. Upload PDF, DOC, or DOCX resume files only.' },
            400
          );
        }

        const bytes = new Uint8Array(await file.arrayBuffer());

        if (ext === '.pdf' || file.type === 'application/pdf') {
          const header = new TextDecoder().decode(bytes.subarray(0, 4));
          if (header !== '%PDF') {
            return jsonResponse(
              request,
              env,
              { error: 'Uploaded PDF file appears corrupted or invalid.' },
              400
            );
          }
          fileBase64 = uint8ArrayToBase64(bytes);
          mimeType = 'application/pdf';
        } else if (
          ext === '.docx' ||
          file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        ) {
          rawText = await extractTextFromDocxBytes(bytes);
          if (!rawText) {
            return jsonResponse(
              request,
              env,
              { error: 'Could not extract readable text from the DOCX file.' },
              400
            );
          }
        } else if (ext === '.doc' || file.type === 'application/msword') {
          rawText = extractLegacyDocText(bytes);
          if (rawText.length < 40) {
            return jsonResponse(
              request,
              env,
              {
                error:
                  'Legacy .DOC binary format had limited readable text. Please save as PDF or DOCX and re-upload.',
              },
              400
            );
          }
        } else {
          rawText = new TextDecoder('utf-8', { fatal: false }).decode(bytes).trim();
        }
      }

      const extractedData = await extractResumeWithGemini({
        fileBase64,
        mimeType,
        rawText: rawText || undefined,
        apiKey: geminiApiKey,
      });

      return jsonResponse(request, env, {
        fileName: file?.name || 'pasted-resume.txt',
        fileType: file?.type || 'text/plain',
        fileSizeBytes: file?.size || new TextEncoder().encode(rawText).byteLength,
        rawText: rawText.slice(0, 45000),
        extractedData,
      });
    }

    // 2. Job Discovery
    if (pathname === '/api/jobs/discover' && method === 'POST') {
      const body = await parseJsonBody(request);
      if (!body) return jsonResponse(request, env, { error: 'Invalid JSON request body.' }, 400);
      const parsed = DiscoverSchema.safeParse(body);
      if (!parsed.success) {
        return jsonResponse(
          request,
          env,
          { error: 'Invalid job search parameters.', details: parsed.error.flatten() },
          400
        );
      }
      const result = await runPermittedJobDiscovery(parsed.data);
      return jsonResponse(request, env, result);
    }

    // 2b. Manual URL Import
    if (pathname === '/api/jobs/import-url' && method === 'POST') {
      const body = await parseJsonBody(request);
      if (!body) return jsonResponse(request, env, { error: 'Invalid JSON request body.' }, 400);
      const parsed = ManualImportSchema.safeParse(body);
      if (!parsed.success) {
        return jsonResponse(
          request,
          env,
          { error: 'Please complete URL, job title, company, and job description.' },
          400
        );
      }
      const urlCheck = validateExternalJobUrl(parsed.data.url);
      if (!urlCheck.valid || !urlCheck.normalizedUrl) {
        return jsonResponse(request, env, { error: urlCheck.error || 'Invalid job URL.' }, 400);
      }
      const detected = detectConnectorFromUrl(urlCheck.normalizedUrl);
      return jsonResponse(request, env, {
        job: {
          title: parsed.data.title.trim(),
          company: parsed.data.company.trim(),
          location: parsed.data.location.trim(),
          workMode: parsed.data.workMode.trim(),
          employmentType: 'Full-time',
          salaryRange: parsed.data.salaryRange.trim(),
          experienceRange: parsed.data.experienceRange.trim(),
          sourceId: detected.sourceId,
          sourceName: detected.sourceName,
          sourceCapability: detected.sourceCapability,
          sourceJobId: `manual_${computeContentHash(urlCheck.normalizedUrl).slice(0, 16)}`,
          canonicalUrl: urlCheck.normalizedUrl,
          description: parsed.data.description.trim(),
          descriptionHash: computeContentHash(parsed.data.description),
          postedAt: new Date().toISOString(),
          isExpired: false,
        },
      });
    }

    // 3. AI Job Match
    if (pathname === '/api/jobs/match' && method === 'POST') {
      const body = await parseJsonBody(request);
      if (!body) return jsonResponse(request, env, { error: 'Invalid JSON request body.' }, 400);
      const parsed = MatchJobSchema.safeParse(body);
      if (!parsed.success) {
        return jsonResponse(request, env, { error: 'Invalid match request payload.' }, 400);
      }
      const report = await evaluateJobMatchWithGemini({
        job: parsed.data.job,
        profile: parsed.data.profile as Partial<UserProfile>,
        preferences: parsed.data.preferences as Partial<JobPreferences>,
        resumeData: parsed.data.resumeData as Partial<ExtractedResumeData> | undefined,
        apiKey: geminiApiKey,
      });
      return jsonResponse(request, env, { matchReport: report });
    }

    // 4. Question Bank AI Suggestion (with deterministic auto-"No" disclosure rules)
    if (pathname === '/api/questions/suggest' && method === 'POST') {
      const body = await parseJsonBody(request);
      if (!body) return jsonResponse(request, env, { error: 'Invalid JSON request body.' }, 400);
      const parsed = SuggestQuestionSchema.safeParse(body);
      if (!parsed.success) {
        return jsonResponse(request, env, { error: 'Invalid question payload.' }, 400);
      }
      const suggestion = await suggestQuestionAnswerWithGemini({
        question: parsed.data.question,
        contextTag: parsed.data.contextTag,
        profile: parsed.data.profile as Partial<UserProfile>,
        resumeData: parsed.data.resumeData as Partial<ExtractedResumeData> | undefined,
        apiKey: geminiApiKey,
      });
      return jsonResponse(request, env, suggestion);
    }

    // 5. Application Preparation
    if (pathname === '/api/applications/prepare' && method === 'POST') {
      const body = await parseJsonBody(request);
      if (!body) return jsonResponse(request, env, { error: 'Invalid JSON request body.' }, 400);
      const parsed = PrepareAppSchema.safeParse(body);
      if (!parsed.success) {
        return jsonResponse(request, env, { error: 'Invalid application preparation request.' }, 400);
      }
      const { job } = parsed.data;
      const pack = await generateApplicationPackageWithGemini({
        job,
        profile: parsed.data.profile as Partial<UserProfile>,
        preferences: parsed.data.preferences as Partial<JobPreferences>,
        resumeData: parsed.data.resumeData as Partial<ExtractedResumeData> | undefined,
        approvedQuestions: parsed.data.approvedQuestions,
        apiKey: geminiApiKey,
      });

      const connector = getConnectorById(job.sourceId);
      const idempotencyKey = computeIdempotencyKey(user.uid, job.sourceId, job.canonicalUrl);
      const canAutoMode =
        Boolean(connector?.definition.supportsAuthorizedAutoSubmit) &&
        (job.sourceCapability === 'official_api' || job.sourceCapability === 'authorized_partner');

      const hasMissing =
        pack.missingFields.length > 0 || pack.screeningAnswers.some((a) => a.status === 'needs_user_input');

      const submissionMode = canAutoMode ? 'authorized_auto' : 'manual_handoff';
      const checklist = buildApplicationChecklist({
        hasTailoredResume: Boolean(pack.tailoredResumeMarkdown),
        hasCoverLetter: Boolean(pack.coverLetter),
        missingFieldsCount:
          pack.missingFields.length +
          pack.screeningAnswers.filter((a) => a.status === 'needs_user_input').length,
        submissionMode,
        submitted: false,
      });

      return jsonResponse(request, env, {
        idempotencyKey,
        submissionMode,
        status: hasMissing ? 'needs_user_input' : 'ready_for_review',
        tailoredResumeMarkdown: pack.tailoredResumeMarkdown,
        coverLetter: pack.coverLetter,
        generatedAnswers: pack.screeningAnswers,
        missingFields: pack.missingFields,
        checklist,
      });
    }

    // 6. Authorized-Only Application Submission
    if (pathname === '/api/applications/submit-authorized' && method === 'POST') {
      const body = await parseJsonBody(request);
      if (!body) return jsonResponse(request, env, { error: 'Invalid JSON request body.' }, 400);
      const parsed = AuthorizedSubmitSchema.safeParse(body);
      if (!parsed.success) {
        return jsonResponse(
          request,
          env,
          { error: 'Invalid submission payload.', details: parsed.error.flatten() },
          400
        );
      }

      const data = parsed.data;
      const connector = getConnectorById(data.sourceId);

      const priorReceipt = stopRegistry.getReceipt(data.idempotencyKey);
      if (priorReceipt && priorReceipt.uid === user.uid) {
        return jsonResponse(request, env, {
          success: true,
          duplicatePrevented: true,
          confirmationId: priorReceipt.confirmationId,
          submittedAt: priorReceipt.submittedAt,
        });
      }

      const serverStopped = stopRegistry.isStopped(user.uid);
      const decision = evaluateSubmissionEligibility({
        sourceId: data.sourceId,
        sourceCapability: data.sourceCapability,
        connectorSupportsAutoSubmit: Boolean(connector?.definition.supportsAuthorizedAutoSubmit),
        userAutoApplyEnabled: data.autoApplyEnabled && !serverStopped,
        userAllowAuthorizedAutoSubmit: data.allowAuthorizedAutoSubmit,
        stopSignalActive: serverStopped,
        matchScore: data.matchScore,
        minMatchScore: data.minMatchScore,
        missingFields: data.missingFields,
        generatedAnswers: data.generatedAnswers,
        dailyAppliedCount: data.dailyAppliedCount,
        maxDailyApplications: data.maxDailyApplications,
        alreadySubmitted: false,
      });

      if (!decision.canAutoSubmit || !connector?.submitAuthorized) {
        return jsonResponse(
          request,
          env,
          {
            error: 'Automated submission blocked by compliance or STOP APPLYING policy.',
            blockReasons: decision.blockReasons,
            submissionMode: 'manual_handoff',
          },
          403
        );
      }

      const submitResult = await connector.submitAuthorized({
        uid: user.uid,
        jobId: data.jobId,
        sourceId: data.sourceId,
        sourceJobId: data.sourceJobId || data.jobId,
        idempotencyKey: data.idempotencyKey,
        candidateName: data.candidateName,
        candidateEmail: data.candidateEmail,
        candidatePhone: data.candidatePhone,
        tailoredResumeMarkdown: data.tailoredResumeMarkdown,
        coverLetter: data.coverLetter,
        answers: data.generatedAnswers
          .filter((a) => a.status === 'verified' && a.answer.trim())
          .map((a) => ({ question: a.question, answer: a.answer })),
      });

      if (!submitResult.success || !submitResult.confirmationId) {
        return jsonResponse(
          request,
          env,
          { error: submitResult.error || 'Authorized connector rejected the submission.' },
          422
        );
      }

      const submittedAt = submitResult.submittedAt || new Date().toISOString();
      stopRegistry.recordReceipt({
        idempotencyKey: data.idempotencyKey,
        uid: user.uid,
        sourceId: data.sourceId,
        jobId: data.jobId,
        confirmationId: submitResult.confirmationId,
        submittedAt,
        status: 'submitted',
      });

      return jsonResponse(request, env, {
        success: true,
        confirmationId: submitResult.confirmationId,
        submittedAt,
        duplicatePrevented: Boolean(submitResult.duplicatePrevented),
      });
    }

    // 7. STOP APPLYING & Worker Controls
    if (pathname === '/api/worker/stop' && method === 'POST') {
      const record = stopRegistry.triggerStop(user.uid);
      return jsonResponse(request, env, {
        stopped: true,
        stopRequestedAt: record.stopRequestedAt,
        cancellationToken: record.cancellationToken,
      });
    }

    if (pathname === '/api/worker/pause' && method === 'POST') {
      return jsonResponse(request, env, { paused: true });
    }

    if (pathname === '/api/worker/start' && method === 'POST') {
      const body = (await parseJsonBody(request)) || {};
      const record = stopRegistry.clearStop(user.uid);
      const ws = (body.workerSettings || {}) as Partial<WorkerSettings>;
      const intervalMinutes = Math.min(1440, Math.max(15, Number(ws.intervalMinutes || 60)));
      const nextScheduledRunAt = new Date(Date.now() + intervalMinutes * 60_000).toISOString();
      return jsonResponse(request, env, {
        stopped: false,
        armed: true,
        cancellationToken: record.cancellationToken,
        nextScheduledRunAt,
        intervalMinutes,
        serverBackgroundWorkerActive: true,
      });
    }

    if (pathname === '/api/worker/pending-results' && method === 'GET') {
      return jsonResponse(request, env, {
        runs: [],
        schedule: {
          armed: !stopRegistry.isStopped(user.uid),
          intervalMinutes: 60,
          nextScheduledRunAt: '',
          lastBackgroundRunAt: '',
          pendingResultCount: 0,
        },
      });
    }

    if (pathname === '/api/worker/pending-results/ack' && method === 'POST') {
      return jsonResponse(request, env, { acknowledged: 0 });
    }

    if (pathname === '/api/worker/run-now' && method === 'POST') {
      const body = await parseJsonBody(request);
      if (!body || !body.workerSettings || typeof body.workerSettings !== 'object') {
        return jsonResponse(request, env, { error: 'Worker settings snapshot is required.' }, 400);
      }

      const workerSettings = {
        ...(body.workerSettings as unknown as WorkerSettings),
        uid: user.uid,
      };
      if (!workerSettings.autoApplyEnabled && stopRegistry.isStopped(user.uid)) {
        stopRegistry.clearStop(user.uid);
      }

      const output = await executeUserAutomationCycle({
        uid: user.uid,
        profile: (body.profile || {}) as Partial<UserProfile>,
        preferences: (body.preferences || {}) as Partial<JobPreferences>,
        resumeData: body.resumeData as Partial<ExtractedResumeData> | undefined,
        activeResumeId: typeof body.activeResumeId === 'string' ? body.activeResumeId : 'master',
        activeResumeLabel: typeof body.activeResumeLabel === 'string' ? body.activeResumeLabel : 'Master Resume',
        questionBank: Array.isArray(body.questionBank) ? body.questionBank : [],
        existingJobs: Array.isArray(body.existingJobs) ? body.existingJobs : [],
        existingApplicationKeys: Array.isArray(body.existingApplicationKeys) ? body.existingApplicationKeys : [],
        workerSettings,
        apiKey: geminiApiKey,
      });

      return jsonResponse(request, env, output);
    }

    // 8. Direct Job Links with Ready Content (24h IST Discovery + HR Email + Gmail Send)
    if (pathname === '/api/direct-jobs/analyze-profile' && method === 'POST') {
      const body = await parseJsonBody(request);
      if (!body) return jsonResponse(request, env, { error: 'Invalid JSON request body.' }, 400);
      const parsed = DirectAnalyzeSchema.safeParse(body);
      if (!parsed.success) {
        return jsonResponse(request, env, { error: 'Invalid candidate profile payload for role analysis.' }, 400);
      }
      const result = await analyzeCandidateForDirectJobs({
        resumeData: parsed.data.resumeData as Partial<ExtractedResumeData> | undefined,
        profile: parsed.data.profile as Partial<UserProfile>,
        preferences: parsed.data.preferences as Partial<JobPreferences>,
        apiKey: geminiApiKey,
      });
      return jsonResponse(request, env, result);
    }

    if (pathname === '/api/direct-jobs/search-postings' && method === 'POST') {
      const body = await parseJsonBody(request);
      if (!body) return jsonResponse(request, env, { error: 'Invalid JSON request body.' }, 400);
      const parsed = DirectSearchSchema.safeParse(body);
      if (!parsed.success) {
        return jsonResponse(request, env, { error: 'Invalid direct job search parameters.' }, 400);
      }
      const result = await searchDirectJobsPast24Hours(parsed.data);
      return jsonResponse(request, env, result);
    }

    if (pathname === '/api/direct-jobs/score-matches' && method === 'POST') {
      const body = await parseJsonBody(request);
      if (!body) return jsonResponse(request, env, { error: 'Invalid JSON request body.' }, 400);
      const parsed = DirectScoreSchema.safeParse(body);
      if (!parsed.success) {
        return jsonResponse(request, env, { error: 'Invalid job match scoring payload.' }, 400);
      }
      const result = await scoreDirectJobsBatch({
        jobs: parsed.data.jobs,
        profile: parsed.data.profile as Partial<UserProfile>,
        preferences: parsed.data.preferences as Partial<JobPreferences>,
        resumeData: parsed.data.resumeData as Partial<ExtractedResumeData> | undefined,
        primaryRole: parsed.data.primaryRole,
        secondaryRoles: parsed.data.secondaryRoles,
        apiKey: geminiApiKey,
      });
      return jsonResponse(request, env, result);
    }

    if (pathname === '/api/direct-jobs/generate-email' && method === 'POST') {
      const body = await parseJsonBody(request);
      if (!body) return jsonResponse(request, env, { error: 'Invalid JSON request body.' }, 400);
      const parsed = GenerateHrEmailSchema.safeParse(body);
      if (!parsed.success) {
        return jsonResponse(request, env, { error: 'Invalid HR email generation request.' }, 400);
      }
      const draft = await generateHrOutreachEmailWithGemini({
        ...parsed.data,
        apiKey: geminiApiKey,
      });
      return jsonResponse(request, env, draft);
    }

    if (pathname === '/api/gmail/send' && method === 'POST') {
      const body = await parseJsonBody(request);
      if (!body) return jsonResponse(request, env, { error: 'Invalid JSON request body.' }, 400);
      const parsed = GmailSendSchema.safeParse(body);
      if (!parsed.success) {
        return jsonResponse(
          request,
          env,
          { error: 'Invalid email payload. Check recipient, subject, and message body.' },
          400
        );
      }
      const gmailToken = (request.headers.get('x-gmail-access-token') || '').trim();
      const result = await sendEmailViaGmailApi({
        accessToken: gmailToken,
        to: parsed.data.to,
        subject: parsed.data.subject,
        body: parsed.data.body,
        attachment: parsed.data.attachment,
      });
      if (!result.sent) {
        return jsonResponse(
          request,
          env,
          {
            sent: false,
            error: result.error || 'Failed to send email via Gmail.',
            reconnectRequired: Boolean(result.reconnectRequired),
          },
          result.httpStatus || 500
        );
      }
      return jsonResponse(request, env, {
        sent: true,
        messageId: result.messageId,
        threadId: result.threadId,
        sentAt: result.sentAt,
      });
    }

    return jsonResponse(request, env, { error: 'API endpoint not found.' }, 404);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected worker error.';
    return jsonResponse(request, env, { error: message }, 500);
  }
}

export default {
  async fetch(request: Request, env: CloudflareWorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      return handleApiRequest(request, env);
    }
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response('Static assets binding (ASSETS) not configured.', { status: 404 });
  },
};
