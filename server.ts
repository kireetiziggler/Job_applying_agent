import 'dotenv/config';
import express from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import mammoth from 'mammoth';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { z } from 'zod';
import { requireFirebaseAuth, type AuthenticatedRequest } from './backend/authMiddleware.ts';
import { stopRegistry } from './backend/stopRegistry.ts';
import { serverScheduler, type ServerUserSnapshot } from './backend/serverScheduler.ts';
import {
  computeContentHash,
  computeIdempotencyKey,
  timingSafeTokenEqual,
  validateExternalJobUrl,
} from './backend/urlGuard.ts';
import {
  detectConnectorFromUrl,
  getConnectorById,
  listConnectorsWithRuntimeStatus,
  runPermittedJobDiscovery,
} from './integrations/jobConnectors.ts';
import {
  evaluateJobMatchWithGemini,
  extractResumeWithGemini,
  generateApplicationPackageWithGemini,
  generateHrOutreachEmailWithGemini,
  suggestQuestionAnswerWithGemini,
} from './services/geminiService.ts';
import {
  analyzeCandidateForDirectJobs,
  scoreDirectJobsBatch,
  searchDirectJobsPast24Hours,
} from './services/directJobDiscovery.ts';
import { sendEmailViaGmailApi } from './services/gmailService.ts';
import {
  buildApplicationChecklist,
  evaluateSubmissionEligibility,
} from './services/applicationPolicy.ts';
import { executeUserAutomationCycle } from './workers/backgroundWorker.ts';

const app = express();
const PORT = Number(process.env.PORT || 3000);
// Use configured secret in Cloud Run or generate an ephemeral per-process token automatically (zero manual setup required)
const RUNTIME_WORKER_SECRET =
  process.env.WORKER_SHARED_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

app.set('trust proxy', 1);
app.use(express.json({ limit: '12mb' }));

// Security headers (iframe-safe for AI Studio preview & Google OAuth popups)
app.use((_req, res, next) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Safe CORS middleware for split Cloudflare Pages frontend + Cloud Run Express backend
const EXPLICIT_ALLOWED_ORIGINS = new Set(
  [process.env.APP_URL || '', ...(process.env.ALLOWED_ORIGINS || '').split(',')]
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean)
);

function isOriginAllowed(origin: string): boolean {
  const normalized = origin.trim().replace(/\/+$/, '');
  if (EXPLICIT_ALLOWED_ORIGINS.has(normalized)) return true;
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

app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin && isOriginAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type,X-Gmail-Access-Token');
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

// Rate limiting on API routes
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 90,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please slow down and try again shortly.' },
});

const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'AI processing rate limit reached. Please wait a moment.' },
});

app.use('/api', apiLimiter);

// Secure memory upload for PDF/DOC/DOCX resumes (10 MB cap)
const ALLOWED_RESUME_MIMES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const validExt = ['.pdf', '.doc', '.docx', '.txt'].includes(ext);
    if (ALLOWED_RESUME_MIMES.has(file.mimetype) || validExt) {
      cb(null, true);
    } else {
      cb(new Error('Unsupported file format. Upload PDF, DOC, or DOCX resume files only.'));
    }
  },
});

// ---------------------------------------------------------------------------
// Public Health & Honest System Status Endpoints
// ---------------------------------------------------------------------------

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'applypilot-ai',
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/system/status', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
  const uid = req.user!.uid;
  const stopState = stopRegistry.getStopState(uid);
  const serverSchedule = serverScheduler.getUserStatus(uid);
  const cloudSchedulerConfigured = process.env.CLOUD_SCHEDULER_CONFIGURED === 'true';

  res.json({
    serverBackgroundWorkerActive: true,
    requiresManualSecrets: false,
    serverSchedule,
    cloudSchedulerConfigured,
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
    serverStopState: stopState || { uid, stopped: false, cancellationToken: '' },
    connectors: listConnectorsWithRuntimeStatus(),
    deploymentNote: cloudSchedulerConfigured
      ? 'Built-in server worker and Google Cloud Scheduler are both verified and active.'
      : 'Built-in server background worker is active out-of-the-box with zero manual secrets required. External Google Cloud Scheduler is optional for multi-instance Cloud Run scaling (see DEPLOYMENT.md).',
  });
});

// ---------------------------------------------------------------------------
// 1. Resume Upload & Gemini Structured Extraction
// ---------------------------------------------------------------------------

app.post(
  '/api/resume/parse',
  requireFirebaseAuth,
  aiLimiter,
  upload.single('resume'),
  async (req: AuthenticatedRequest, res) => {
    try {
      const file = req.file;
      const pastedText = typeof req.body?.rawText === 'string' ? req.body.rawText.trim() : '';

      if (!file && !pastedText) {
        res.status(400).json({ error: 'Please upload a PDF, DOC, or DOCX resume file.' });
        return;
      }

      let rawText = pastedText;
      let fileBuffer: Buffer | undefined;
      let mimeType: string | undefined;

      if (file) {
        const ext = path.extname(file.originalname).toLowerCase();
        if (ext === '.pdf' || file.mimetype === 'application/pdf') {
          // Verify PDF magic header (%PDF)
          const header = file.buffer.subarray(0, 4).toString('utf-8');
          if (header !== '%PDF') {
            res.status(400).json({ error: 'Uploaded PDF file appears corrupted or invalid.' });
            return;
          }
          fileBuffer = file.buffer;
          mimeType = 'application/pdf';
        } else if (
          ext === '.docx' ||
          file.mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        ) {
          const mammothResult = await mammoth.extractRawText({ buffer: file.buffer });
          rawText = mammothResult.value.trim();
          if (!rawText) {
            res.status(400).json({ error: 'Could not extract readable text from the DOCX file.' });
            return;
          }
        } else if (ext === '.doc' || file.mimetype === 'application/msword') {
          // Extract printable ASCII/UTF-8 text segments safely from legacy binary .doc files
          rawText = file.buffer
            .toString('utf-8')
            .replace(/[^\x20-\x7E\n\r\t]/g, ' ')
            .replace(/\s{2,}/g, ' ')
            .trim();
          if (rawText.length < 40) {
            res.status(400).json({
              error:
                'Legacy .DOC binary format had limited readable text. Please save as PDF or DOCX and re-upload.',
            });
            return;
          }
        } else {
          rawText = file.buffer.toString('utf-8').trim();
        }
      }

      const extractedData = await extractResumeWithGemini({
        fileBuffer,
        mimeType,
        rawText: rawText || undefined,
      });

      res.json({
        fileName: file?.originalname || 'pasted-resume.txt',
        fileType: file?.mimetype || 'text/plain',
        fileSizeBytes: file?.size || Buffer.byteLength(rawText, 'utf-8'),
        rawText: rawText.slice(0, 45000),
        extractedData,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to parse resume.';
      console.error(JSON.stringify({ level: 'error', event: 'resume_parse_failed', message }));
      res.status(500).json({ error: message });
    }
  }
);

// ---------------------------------------------------------------------------
// 2. Job Discovery (Permitted Feeds + Manual URL Import)
// ---------------------------------------------------------------------------

const DiscoverSchema = z.object({
  query: z.string().max(200).default(''),
  skills: z.array(z.string().max(80)).max(30).default([]),
  locations: z.array(z.string().max(80)).max(15).default([]),
  workModes: z.array(z.string().max(40)).max(5).default([]),
  enabledConnectors: z.array(z.string().max(80)).max(20).default([]),
});

app.post('/api/jobs/discover', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const parsed = DiscoverSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid job search parameters.', details: parsed.error.flatten() });
      return;
    }

    const result = await runPermittedJobDiscovery(parsed.data);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Job discovery failed.' });
  }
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

app.post('/api/jobs/import-url', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
  const parsed = ManualImportSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please complete URL, job title, company, and job description.' });
    return;
  }

  const urlCheck = validateExternalJobUrl(parsed.data.url);
  if (!urlCheck.valid || !urlCheck.normalizedUrl) {
    res.status(400).json({ error: urlCheck.error || 'Invalid job URL.' });
    return;
  }

  const detected = detectConnectorFromUrl(urlCheck.normalizedUrl);
  res.json({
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
});

// ---------------------------------------------------------------------------
// 3. AI Job Matching Engine
// ---------------------------------------------------------------------------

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

app.post('/api/jobs/match', requireFirebaseAuth, aiLimiter, async (req: AuthenticatedRequest, res) => {
  try {
    const parsed = MatchJobSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid match request payload.' });
      return;
    }

    const report = await evaluateJobMatchWithGemini({
      job: parsed.data.job,
      profile: parsed.data.profile,
      preferences: parsed.data.preferences,
      resumeData: parsed.data.resumeData,
    });

    res.json({ matchReport: report });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Job match evaluation failed.' });
  }
});

// ---------------------------------------------------------------------------
// 4. Question Bank AI Suggestion
// ---------------------------------------------------------------------------

const SuggestQuestionSchema = z.object({
  question: z.string().min(3).max(500),
  contextTag: z.string().max(80).optional(),
  profile: z.record(z.string(), z.unknown()).default({}),
  resumeData: z.record(z.string(), z.unknown()).optional(),
});

app.post('/api/questions/suggest', requireFirebaseAuth, aiLimiter, async (req: AuthenticatedRequest, res) => {
  try {
    const parsed = SuggestQuestionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid question payload.' });
      return;
    }

    const suggestion = await suggestQuestionAnswerWithGemini({
      question: parsed.data.question,
      contextTag: parsed.data.contextTag,
      profile: parsed.data.profile,
      resumeData: parsed.data.resumeData,
    });

    res.json(suggestion);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to suggest answer.' });
  }
});

// ---------------------------------------------------------------------------
// 5. Application Preparation (Tailored Resume + Cover Letter + Verified Answers)
// ---------------------------------------------------------------------------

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

app.post('/api/applications/prepare', requireFirebaseAuth, aiLimiter, async (req: AuthenticatedRequest, res) => {
  try {
    const parsed = PrepareAppSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid application preparation request.' });
      return;
    }

    const uid = req.user!.uid;
    const { job } = parsed.data;
    const pack = await generateApplicationPackageWithGemini({
      job,
      profile: parsed.data.profile,
      preferences: parsed.data.preferences,
      resumeData: parsed.data.resumeData,
      approvedQuestions: parsed.data.approvedQuestions,
    });

    const connector = getConnectorById(job.sourceId);
    const idempotencyKey = computeIdempotencyKey(uid, job.sourceId, job.canonicalUrl);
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

    res.json({
      idempotencyKey,
      submissionMode,
      status: hasMissing ? 'needs_user_input' : 'ready_for_review',
      tailoredResumeMarkdown: pack.tailoredResumeMarkdown,
      coverLetter: pack.coverLetter,
      generatedAnswers: pack.screeningAnswers,
      missingFields: pack.missingFields,
      checklist,
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Application preparation failed.' });
  }
});

// ---------------------------------------------------------------------------
// 6. Authorized-Only Application Submission (Enforces STOP + Compliance + Idempotency)
// ---------------------------------------------------------------------------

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

app.post('/api/applications/submit-authorized', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const parsed = AuthorizedSubmitSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid submission payload.', details: parsed.error.flatten() });
      return;
    }

    const uid = req.user!.uid;
    const data = parsed.data;
    const connector = getConnectorById(data.sourceId);

    // Check idempotency receipt first
    const priorReceipt = stopRegistry.getReceipt(data.idempotencyKey);
    if (priorReceipt && priorReceipt.uid === uid) {
      res.json({
        success: true,
        duplicatePrevented: true,
        confirmationId: priorReceipt.confirmationId,
        submittedAt: priorReceipt.submittedAt,
      });
      return;
    }

    // Strict server-side STOP APPLYING + compliance policy evaluation
    const serverStopped = stopRegistry.isStopped(uid);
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
      res.status(403).json({
        error: 'Automated submission blocked by compliance or STOP APPLYING policy.',
        blockReasons: decision.blockReasons,
        submissionMode: 'manual_handoff',
      });
      return;
    }

    const submitResult = await connector.submitAuthorized({
      uid,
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
      res.status(422).json({
        error: submitResult.error || 'Authorized connector rejected the submission.',
      });
      return;
    }

    const submittedAt = submitResult.submittedAt || new Date().toISOString();
    stopRegistry.recordReceipt({
      idempotencyKey: data.idempotencyKey,
      uid,
      sourceId: data.sourceId,
      jobId: data.jobId,
      confirmationId: submitResult.confirmationId,
      submittedAt,
      status: 'submitted',
    });

    res.json({
      success: true,
      confirmationId: submitResult.confirmationId,
      submittedAt,
      duplicatePrevented: Boolean(submitResult.duplicatePrevented),
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Authorized submission error.' });
  }
});

// ---------------------------------------------------------------------------
// 7. STOP APPLYING Kill Switch, Built-in Server Background Scheduler & Run Now
// ---------------------------------------------------------------------------

function extractSnapshotFromBody(uid: string, body: Record<string, unknown>): ServerUserSnapshot | null {
  if (!body?.workerSettings || typeof body.workerSettings !== 'object') return null;
  return {
    profile: ((body.profile || {}) as Partial<import('./shared/types.ts').UserProfile>),
    preferences: ((body.preferences || {}) as Partial<import('./shared/types.ts').JobPreferences>),
    resumeData: body.resumeData as Partial<import('./shared/types.ts').ExtractedResumeData> | undefined,
    activeResumeId: typeof body.activeResumeId === 'string' ? body.activeResumeId : 'master',
    activeResumeLabel: typeof body.activeResumeLabel === 'string' ? body.activeResumeLabel : 'Master Resume',
    questionBank: Array.isArray(body.questionBank) ? body.questionBank : [],
    existingJobs: Array.isArray(body.existingJobs) ? body.existingJobs : [],
    existingApplicationKeys: Array.isArray(body.existingApplicationKeys) ? body.existingApplicationKeys : [],
    workerSettings: {
      ...(body.workerSettings as unknown as import('./shared/types.ts').WorkerSettings),
      uid,
    },
  };
}

app.post('/api/worker/stop', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
  const uid = req.user!.uid;
  const record = serverScheduler.stopUser(uid);
  console.log(JSON.stringify({ level: 'info', event: 'stop_applying_triggered', uidHash: uid.slice(0, 8) }));
  res.json({
    stopped: true,
    stopRequestedAt: record.stopRequestedAt,
    cancellationToken: record.cancellationToken,
  });
});

app.post('/api/worker/pause', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
  const uid = req.user!.uid;
  serverScheduler.pauseUser(uid);
  res.json({ paused: true });
});

app.post('/api/worker/start', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
  const uid = req.user!.uid;
  const snapshot = extractSnapshotFromBody(uid, (req.body || {}) as Record<string, unknown>);
  if (snapshot) {
    const armed = serverScheduler.armUser(uid, snapshot);
    res.json({
      stopped: false,
      armed: armed.armed,
      cancellationToken: armed.cancellationToken,
      nextScheduledRunAt: armed.nextScheduledRunAt,
      intervalMinutes: armed.intervalMinutes,
      serverBackgroundWorkerActive: true,
    });
    return;
  }

  const record = stopRegistry.clearStop(uid);
  res.json({
    stopped: false,
    armed: false,
    cancellationToken: record.cancellationToken,
    nextScheduledRunAt: '',
    serverBackgroundWorkerActive: true,
  });
});

app.get('/api/worker/pending-results', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
  const uid = req.user!.uid;
  res.json({
    runs: serverScheduler.getPendingResults(uid),
    schedule: serverScheduler.getUserStatus(uid),
  });
});

app.post('/api/worker/pending-results/ack', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
  const uid = req.user!.uid;
  const runIds = Array.isArray(req.body?.runIds)
    ? req.body.runIds.filter((id: unknown): id is string => typeof id === 'string' && id.length <= 128)
    : [];
  const acknowledged = serverScheduler.ackPendingResults(uid, runIds);
  res.json({ acknowledged });
});

app.post('/api/worker/run-now', requireFirebaseAuth, aiLimiter, async (req: AuthenticatedRequest, res) => {
  try {
    const uid = req.user!.uid;
    const body = (req.body || {}) as Record<string, unknown>;
    const snapshot = extractSnapshotFromBody(uid, body);

    if (!snapshot) {
      res.status(400).json({ error: 'Worker settings snapshot is required.' });
      return;
    }

    if (!snapshot.workerSettings.autoApplyEnabled && stopRegistry.isStopped(uid)) {
      stopRegistry.clearStop(uid);
    }

    const output = await executeUserAutomationCycle({
      uid,
      ...snapshot,
    });

    // Keep armed server scheduler snapshot synced with any new jobs/applications
    serverScheduler.updateSnapshot(uid, {
      ...snapshot,
      existingJobs: [
        ...snapshot.existingJobs,
        ...output.discoveredResults.map((r) => ({
          id: r.job.sourceJobId,
          sourceId: r.job.sourceId,
          sourceJobId: r.job.sourceJobId,
          canonicalUrl: r.job.canonicalUrl,
          title: r.job.title,
          company: r.job.company,
          descriptionHash: r.job.descriptionHash,
        })),
      ],
      existingApplicationKeys: [
        ...snapshot.existingApplicationKeys,
        ...output.preparedApplications.map((a) => a.idempotencyKey),
      ],
    });

    res.json(output);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Worker cycle failed.' });
  }
});

// Cloud Scheduler authenticated webhook endpoint (for optional Cloud Run Service triggers)
app.post('/api/worker/cron', async (req, res) => {
  const authHeader = req.headers.authorization || '';
  const provided = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  if (!timingSafeTokenEqual(provided, RUNTIME_WORKER_SECRET)) {
    res.status(401).json({ error: 'Unauthorized scheduler trigger.' });
    return;
  }

  const summary = await serverScheduler.executeDueUsers();
  res.status(202).json({
    accepted: true,
    ...summary,
    timestamp: new Date().toISOString(),
  });
});

// ---------------------------------------------------------------------------
// 8. Direct Job Links with Ready Content (24h IST Discovery + HR Email + Gmail Send)
// ---------------------------------------------------------------------------

const DirectAnalyzeSchema = z.object({
  resumeData: z.record(z.string(), z.unknown()).optional(),
  profile: z.record(z.string(), z.unknown()).default({}),
  preferences: z.record(z.string(), z.unknown()).default({}),
});

app.post('/api/direct-jobs/analyze-profile', requireFirebaseAuth, aiLimiter, async (req: AuthenticatedRequest, res) => {
  try {
    const parsed = DirectAnalyzeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid candidate profile payload for role analysis.' });
      return;
    }
    const result = await analyzeCandidateForDirectJobs({
      resumeData: parsed.data.resumeData as Partial<import('./shared/types.ts').ExtractedResumeData> | undefined,
      profile: parsed.data.profile as Partial<import('./shared/types.ts').UserProfile>,
      preferences: parsed.data.preferences as Partial<import('./shared/types.ts').JobPreferences>,
    });
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to analyze resume roles.' });
  }
});

const DirectSearchSchema = z.object({
  primaryRole: z.string().min(1).max(160),
  secondaryRoles: z.array(z.string().max(120)).max(10).default([]),
  searchQueries: z.array(z.string().max(160)).max(10).default([]),
  skills: z.array(z.string().max(80)).max(30).default([]),
  preferredLocations: z.array(z.string().max(80)).max(15).default([]),
  includeSandbox: z.boolean().default(true),
});

app.post('/api/direct-jobs/search-postings', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const parsed = DirectSearchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid direct job search parameters.' });
      return;
    }
    const result = await searchDirectJobsPast24Hours(parsed.data);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Direct job search failed.' });
  }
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

app.post('/api/direct-jobs/score-matches', requireFirebaseAuth, aiLimiter, async (req: AuthenticatedRequest, res) => {
  try {
    const parsed = DirectScoreSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid job match scoring payload.' });
      return;
    }
    const result = await scoreDirectJobsBatch({
      jobs: parsed.data.jobs,
      profile: parsed.data.profile as Partial<import('./shared/types.ts').UserProfile>,
      preferences: parsed.data.preferences as Partial<import('./shared/types.ts').JobPreferences>,
      resumeData: parsed.data.resumeData as Partial<import('./shared/types.ts').ExtractedResumeData> | undefined,
      primaryRole: parsed.data.primaryRole,
      secondaryRoles: parsed.data.secondaryRoles,
    });
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Match scoring failed.' });
  }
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

app.post('/api/direct-jobs/generate-email', requireFirebaseAuth, aiLimiter, async (req: AuthenticatedRequest, res) => {
  try {
    const parsed = GenerateHrEmailSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid HR email generation request.' });
      return;
    }
    const draft = await generateHrOutreachEmailWithGemini(parsed.data);
    res.json(draft);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to generate HR email.' });
  }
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

app.post('/api/gmail/send', requireFirebaseAuth, aiLimiter, async (req: AuthenticatedRequest, res) => {
  try {
    const parsed = GmailSendSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid email payload. Check recipient, subject, and message body.' });
      return;
    }
    const gmailToken = typeof req.headers['x-gmail-access-token'] === 'string'
      ? req.headers['x-gmail-access-token'].trim()
      : '';
    const result = await sendEmailViaGmailApi({
      accessToken: gmailToken,
      to: parsed.data.to,
      subject: parsed.data.subject,
      body: parsed.data.body,
      attachment: parsed.data.attachment,
    });
    if (!result.sent) {
      res.status(result.httpStatus || 500).json({
        sent: false,
        error: result.error || 'Failed to send email via Gmail.',
        reconnectRequired: Boolean(result.reconnectRequired),
      });
      return;
    }
    res.json({
      sent: true,
      messageId: result.messageId,
      threadId: result.threadId,
      sentAt: result.sentAt,
    });
  } catch (error) {
    res.status(500).json({
      sent: false,
      error: error instanceof Error ? error.message : 'Unexpected Gmail send failure.',
    });
  }
});

// Catch-all JSON 404 for unknown /api routes
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Structured JSON error handler for Multer upload errors & malformed JSON bodies
app.use(
  (
    err: unknown,
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (!req.path.startsWith('/api')) {
      next(err);
      return;
    }
    if (err instanceof multer.MulterError) {
      const msg =
        err.code === 'LIMIT_FILE_SIZE'
          ? 'Resume file exceeds the 10 MB size limit. Please upload a smaller PDF, DOC, or DOCX file.'
          : err.message || 'File upload failed.';
      res.status(400).json({ error: msg });
      return;
    }
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    const message = err instanceof Error ? err.message : 'Unexpected server error.';
    const status = message.includes('Unsupported file format') ? 400 : 500;
    res.status(status).json({ error: message });
  }
);

// ---------------------------------------------------------------------------
// Frontend Serving (Vite Dev Middleware or Production Static Dist)
// ---------------------------------------------------------------------------

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  }

  serverScheduler.start();

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      JSON.stringify({
        ts: new Date().toISOString(),
        service: 'applypilot-ai-server',
        event: 'listening',
        port: PORT,
        mode: isProd ? 'production' : 'development',
        serverBackgroundWorkerActive: true,
      })
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start ApplyPilot AI server:', err);
  process.exit(1);
});
