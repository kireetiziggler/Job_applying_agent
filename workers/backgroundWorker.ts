/**
 * ApplyPilot AI — Cloud Background Worker & On-Demand Pipeline Runner
 *
 * Production Cloud Architecture:
 *   Google Cloud Scheduler (hourly / configurable)
 *     -> Cloud Run Job (`workers/backgroundWorker.ts`) OR POST /api/worker/cron
 *     -> Firestore (queries users with workerSettings.autoApplyEnabled == true)
 *     -> Job Discovery Engine (permitted connectors only)
 *     -> AI Matching Engine (Gemini 4 Hydrogen, skips unchanged descriptionHash)
 *     -> Application Preparation (tailored resume, cover letter, approved Q&A)
 *     -> Transactional STOP APPLYING Check before EVERY submission
 *     -> Authorized Submission Connector (idempotency-key guarded) OR Manual Handoff Pack
 *     -> Application Tracking & Deduplicated Notifications
 */

import { stopRegistry } from '../backend/stopRegistry.ts';
import { computeIdempotencyKey } from '../backend/urlGuard.ts';
import {
  getConnectorById,
  runPermittedJobDiscovery,
  type DiscoveredJobItem,
} from '../integrations/jobConnectors.ts';
import {
  evaluateJobMatchWithGemini,
  generateApplicationPackageWithGemini,
} from '../services/geminiService.ts';
import {
  buildApplicationChecklist,
  computeTodayDateStr,
  evaluateSubmissionEligibility,
  getEffectiveDailyCount,
  isCompanyExcluded,
  isDuplicateJobMatch,
} from '../services/applicationPolicy.ts';
import type {
  ExtractedResumeData,
  JobPreferences,
  MatchReport,
  QuestionBankItem,
  UserProfile,
  WorkerSettings,
} from '../shared/types.ts';

export interface PipelineRunInput {
  uid: string;
  profile: Partial<UserProfile>;
  preferences: Partial<JobPreferences>;
  resumeData?: Partial<ExtractedResumeData>;
  activeResumeId: string;
  activeResumeLabel: string;
  questionBank: Array<Pick<QuestionBankItem, 'id' | 'question' | 'answer' | 'status'>>;
  existingJobs: Array<{
    id: string;
    sourceId: string;
    sourceJobId?: string;
    canonicalUrl: string;
    title: string;
    company: string;
    descriptionHash?: string;
  }>;
  existingApplicationKeys: string[];
  workerSettings: WorkerSettings;
  checkStopFlag?: () => Promise<boolean>;
}

export interface PipelineDiscoveredResult {
  job: DiscoveredJobItem;
  matchReport: MatchReport;
  meetsThreshold: boolean;
}

export interface PipelinePreparedApplication {
  jobUrl: string;
  jobTitle: string;
  company: string;
  location: string;
  sourceId: string;
  sourceName: string;
  sourceCapability: DiscoveredJobItem['sourceCapability'];
  sourceJobId: string;
  idempotencyKey: string;
  matchScore: number;
  tailoredResumeMarkdown: string;
  coverLetter: string;
  generatedAnswers: Array<{
    question: string;
    answer: string;
    status: 'verified' | 'needs_user_input';
    sourceQuestionId?: string;
  }>;
  missingFields: string[];
  checklist: ReturnType<typeof buildApplicationChecklist>;
  status: 'ready_for_review' | 'needs_user_input' | 'submitted' | 'submission_failed';
  submissionMode: 'authorized_auto' | 'manual_handoff';
  confirmationId?: string;
  submissionError?: string;
  submittedAt?: string;
  blockReasons: string[];
}

export interface PipelineRunOutput {
  status: 'completed' | 'stopped' | 'failed';
  stopTriggered: boolean;
  jobsDiscovered: number;
  jobsMatched: number;
  appsPrepared: number;
  appsSubmitted: number;
  appsSkipped: number;
  geminiCallsUsed: number;
  discoveredResults: PipelineDiscoveredResult[];
  preparedApplications: PipelinePreparedApplication[];
  connectorReports: Array<{ connectorId: string; status: 'ok' | 'skipped'; count: number; note: string }>;
  summary: string;
}

function logStructured(level: 'info' | 'warn' | 'error', event: string, meta: Record<string, unknown>) {
  // Never log raw emails, phones, tokens, or resume text
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      service: 'applypilot-worker',
      level,
      event,
      ...meta,
    })
  );
}

/**
 * Executes one compliant discovery -> match -> prepare -> authorized-submit/handoff cycle
 * for a single user, honoring worker leases, idempotency keys, cost budgets, and STOP APPLYING.
 */
export async function executeUserAutomationCycle(input: PipelineRunInput): Promise<PipelineRunOutput> {
  const { uid, workerSettings } = input;
  const leaseId = stopRegistry.acquireLease(uid);
  if (!leaseId) {
    return {
      status: 'failed',
      stopTriggered: false,
      jobsDiscovered: 0,
      jobsMatched: 0,
      appsPrepared: 0,
      appsSubmitted: 0,
      appsSkipped: 0,
      geminiCallsUsed: 0,
      discoveredResults: [],
      preparedApplications: [],
      connectorReports: [],
      summary: 'Another worker cycle is already running for this user (duplicate execution prevented by lease lock).',
    };
  }

  const checkStoppedNow = async (): Promise<boolean> => {
    if (stopRegistry.isStopped(uid)) return true;
    if (input.checkStopFlag) {
      return await input.checkStopFlag();
    }
    return false;
  };

  let geminiCallsUsed = 0;
  const discoveredResults: PipelineDiscoveredResult[] = [];
  const preparedApplications: PipelinePreparedApplication[] = [];
  let appsSubmitted = 0;
  let appsSkipped = 0;
  let stopTriggered = false;

  try {
    if (await checkStoppedNow()) {
      stopTriggered = true;
      return {
        status: 'stopped',
        stopTriggered: true,
        jobsDiscovered: 0,
        jobsMatched: 0,
        appsPrepared: 0,
        appsSubmitted: 0,
        appsSkipped: 0,
        geminiCallsUsed: 0,
        discoveredResults: [],
        preparedApplications: [],
        connectorReports: [],
        summary: 'Execution halted immediately: STOP APPLYING is active.',
      };
    }

    const searchQuery =
      input.preferences.primaryRole ||
      input.preferences.targetJobTitles?.[0] ||
      input.profile.currentDesignation ||
      'Software Engineer';

    logStructured('info', 'worker_cycle_started', {
      uidHash: uid.slice(0, 8),
      connectorsCount: workerSettings.enabledConnectors.length,
    });

    // Step 1: Discover jobs across permitted connectors only
    const discovery = await runPermittedJobDiscovery({
      query: searchQuery,
      skills: input.preferences.requiredSkills || [],
      locations: input.preferences.preferredLocations || ['Bengaluru'],
      workModes: input.preferences.workModes || ['Hybrid', 'Remote'],
      enabledConnectors: workerSettings.enabledConnectors,
      minExperienceYears: input.preferences.minExperienceYears,
      maxSalaryLpa: input.preferences.maxSalaryLpa,
    });

    // Deduplicate against already saved jobs and company exclusions
    const freshJobs: DiscoveredJobItem[] = [];
    for (const job of discovery.jobs) {
      if (isCompanyExcluded(job.company, input.preferences)) {
        appsSkipped++;
        continue;
      }
      if (isDuplicateJobMatch(job, input.existingJobs)) {
        appsSkipped++;
        continue;
      }
      freshJobs.push(job);
    }

    // Cost control: process up to 3 fresh jobs per cycle
    const batch = freshJobs.slice(0, 3);
    const minMatchScore = input.preferences.minMatchScore ?? 75;
    const maxDaily = input.preferences.maxDailyApplications ?? 10;
    let runningDailyCount = getEffectiveDailyCount(workerSettings);
    const existingAppKeySet = new Set(input.existingApplicationKeys);

    // Step 2: Score each job with Gemini
    for (const job of batch) {
      if (await checkStoppedNow()) {
        stopTriggered = true;
        break;
      }

      const matchReport = await evaluateJobMatchWithGemini({
        job,
        profile: input.profile,
        preferences: input.preferences,
        resumeData: input.resumeData,
      });
      geminiCallsUsed++;

      const meetsThreshold = matchReport.overallScore >= minMatchScore && matchReport.recommendation !== 'reject';
      discoveredResults.push({ job, matchReport, meetsThreshold });

      if (!meetsThreshold) {
        appsSkipped++;
        continue;
      }

      const idempotencyKey = computeIdempotencyKey(uid, job.sourceId, job.canonicalUrl);
      if (existingAppKeySet.has(idempotencyKey)) {
        appsSkipped++;
        continue;
      }

      if (await checkStoppedNow()) {
        stopTriggered = true;
        break;
      }

      // Step 3: Prepare tailored resume, cover letter, and verified answers
      const pack = await generateApplicationPackageWithGemini({
        job,
        profile: input.profile,
        preferences: input.preferences,
        resumeData: input.resumeData,
        approvedQuestions: input.questionBank,
      });
      geminiCallsUsed++;

      const connector = getConnectorById(job.sourceId);
      const stopBeforeSubmit = await checkStoppedNow();
      if (stopBeforeSubmit) {
        stopTriggered = true;
      }

      const eligibility = evaluateSubmissionEligibility({
        sourceId: job.sourceId,
        sourceCapability: job.sourceCapability,
        connectorSupportsAutoSubmit: Boolean(connector?.definition.supportsAuthorizedAutoSubmit),
        userAutoApplyEnabled: workerSettings.autoApplyEnabled && !stopBeforeSubmit,
        userAllowAuthorizedAutoSubmit: Boolean(workerSettings.allowAuthorizedAutoSubmit),
        stopSignalActive: stopBeforeSubmit,
        matchScore: matchReport.overallScore,
        minMatchScore,
        missingFields: pack.missingFields,
        generatedAnswers: pack.screeningAnswers,
        dailyAppliedCount: runningDailyCount,
        maxDailyApplications: maxDaily,
        alreadySubmitted: existingAppKeySet.has(idempotencyKey) || Boolean(stopRegistry.getReceipt(idempotencyKey)),
      });

      let finalStatus: PipelinePreparedApplication['status'] =
        eligibility.resultingStatus === 'needs_user_input' ? 'needs_user_input' : 'ready_for_review';
      let confirmationId: string | undefined;
      let submissionError: string | undefined;
      let submittedAt: string | undefined;

      // Step 4: Submit ONLY when every compliance gate + STOP check passes
      if (eligibility.canAutoSubmit && connector?.submitAuthorized) {
        // Final transactional STOP check right before external network call
        if (await checkStoppedNow()) {
          stopTriggered = true;
          finalStatus = 'ready_for_review';
        } else {
          const submitRes = await connector.submitAuthorized({
            uid,
            jobId: job.sourceJobId,
            sourceId: job.sourceId,
            sourceJobId: job.sourceJobId,
            idempotencyKey,
            candidateName: input.profile.fullName || '',
            candidateEmail: input.profile.email || '',
            candidatePhone: input.profile.mobile || '',
            tailoredResumeMarkdown: pack.tailoredResumeMarkdown,
            coverLetter: pack.coverLetter,
            answers: pack.screeningAnswers
              .filter((a) => a.status === 'verified' && a.answer.trim())
              .map((a) => ({ question: a.question, answer: a.answer })),
          });

          if (submitRes.success && submitRes.confirmationId) {
            finalStatus = 'submitted';
            confirmationId = submitRes.confirmationId;
            submittedAt = submitRes.submittedAt || new Date().toISOString();
            appsSubmitted++;
            runningDailyCount++;
            existingAppKeySet.add(idempotencyKey);
            stopRegistry.recordReceipt({
              idempotencyKey,
              uid,
              sourceId: job.sourceId,
              jobId: job.sourceJobId,
              confirmationId,
              submittedAt,
              status: 'submitted',
            });
          } else {
            finalStatus = 'submission_failed';
            submissionError = submitRes.error || 'Authorized submission returned failure.';
          }
        }
      }

      preparedApplications.push({
        jobUrl: job.canonicalUrl,
        jobTitle: job.title,
        company: job.company,
        location: job.location,
        sourceId: job.sourceId,
        sourceName: job.sourceName,
        sourceCapability: job.sourceCapability,
        sourceJobId: job.sourceJobId,
        idempotencyKey,
        matchScore: matchReport.overallScore,
        tailoredResumeMarkdown: pack.tailoredResumeMarkdown,
        coverLetter: pack.coverLetter,
        generatedAnswers: pack.screeningAnswers,
        missingFields: pack.missingFields,
        checklist: buildApplicationChecklist({
          hasTailoredResume: Boolean(pack.tailoredResumeMarkdown),
          hasCoverLetter: Boolean(pack.coverLetter),
          missingFieldsCount: pack.missingFields.length,
          submissionMode: eligibility.submissionMode,
          submitted: finalStatus === 'submitted',
        }),
        status: finalStatus,
        submissionMode: eligibility.submissionMode,
        confirmationId,
        submissionError,
        submittedAt,
        blockReasons: eligibility.blockReasons,
      });
    }

    const jobsMatched = discoveredResults.filter((r) => r.meetsThreshold).length;
    const summary = stopTriggered
      ? `Stopped cleanly on STOP APPLYING signal. Discovered ${freshJobs.length} new job(s), prepared ${preparedApplications.length} application(s), submitted ${appsSubmitted}.`
      : `Cycle complete (${computeTodayDateStr()}). Discovered ${freshJobs.length} new job(s), ${jobsMatched} matched >= ${minMatchScore}%, prepared ${preparedApplications.length} application pack(s), auto-submitted ${appsSubmitted} via authorized partner.`;

    logStructured('info', 'worker_cycle_finished', {
      uidHash: uid.slice(0, 8),
      jobsDiscovered: freshJobs.length,
      jobsMatched,
      appsPrepared: preparedApplications.length,
      appsSubmitted,
      stopTriggered,
      geminiCallsUsed,
    });

    return {
      status: stopTriggered ? 'stopped' : 'completed',
      stopTriggered,
      jobsDiscovered: freshJobs.length,
      jobsMatched,
      appsPrepared: preparedApplications.length,
      appsSubmitted,
      appsSkipped,
      geminiCallsUsed,
      discoveredResults,
      preparedApplications,
      connectorReports: discovery.connectorReports,
      summary,
    };
  } finally {
    stopRegistry.releaseLease(uid, leaseId);
  }
}

/**
 * Standalone Cloud Run Job entrypoint (invoked via `tsx workers/backgroundWorker.ts`
 * on Google Cloud Run Jobs with Application Default Credentials & user-owned GCP IAM).
 */
async function runStandaloneCloudRunJob() {
  logStructured('info', 'cloud_run_job_boot', {
    project: process.env.GOOGLE_CLOUD_PROJECT || 'not-set',
    schedulerConfigured: process.env.CLOUD_SCHEDULER_CONFIGURED === 'true',
  });

  const { getApps, getApp, initializeApp } = await import('firebase-admin/app');
  const { getFirestore, FieldValue } = await import('firebase-admin/firestore');
  const fs = await import('fs');
  const path = await import('path');

  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  const config = fs.existsSync(configPath)
    ? JSON.parse(fs.readFileSync(configPath, 'utf-8'))
    : { projectId: process.env.GOOGLE_CLOUD_PROJECT, firestoreDatabaseId: process.env.FIRESTORE_DATABASE_ID };

  const app = getApps().length ? getApp() : initializeApp({ projectId: config.projectId });
  const db =
    config.firestoreDatabaseId && config.firestoreDatabaseId !== '(default)'
      ? getFirestore(app, config.firestoreDatabaseId)
      : getFirestore(app);

  // Collection group query finds all users with autoApplyEnabled == true
  const activeSettingsSnap = await db
    .collectionGroup('workerSettings')
    .where('autoApplyEnabled', '==', true)
    .get();

  logStructured('info', 'cloud_run_active_users_found', { count: activeSettingsSnap.size });

  for (const settingsDoc of activeSettingsSnap.docs) {
    const settings = settingsDoc.data() as WorkerSettings;
    const uid = settings.uid;
    if (!uid) continue;

    // Live transactional check against Firestore STOP APPLYING flag
    const checkLiveStopFlag = async (): Promise<boolean> => {
      const fresh = await settingsDoc.ref.get();
      const data = fresh.data() as WorkerSettings | undefined;
      return !data || data.autoApplyEnabled !== true || data.automationState === 'stopped';
    };

    if (await checkLiveStopFlag()) continue;

    const [profileSnap, prefSnap, resumesSnap, qbSnap, jobsSnap, appsSnap] = await Promise.all([
      db.doc(`users/${uid}/profile/default`).get(),
      db.doc(`users/${uid}/preferences/default`).get(),
      db.collection(`users/${uid}/resumes`).where('isActive', '==', true).limit(1).get(),
      db.collection(`users/${uid}/questionBank`).where('status', '==', 'approved').get(),
      db.collection(`users/${uid}/savedJobs`).limit(200).get(),
      db.collection(`users/${uid}/applications`).limit(200).get(),
    ]);

    const activeResume = resumesSnap.docs[0];
    const result = await executeUserAutomationCycle({
      uid,
      profile: (profileSnap.data() || {}) as Partial<UserProfile>,
      preferences: (prefSnap.data() || {}) as Partial<JobPreferences>,
      resumeData: activeResume?.data()?.extractedData,
      activeResumeId: activeResume?.id || 'master',
      activeResumeLabel: activeResume?.data()?.label || 'Master Resume',
      questionBank: qbSnap.docs.map((d) => ({
        id: d.id,
        question: d.data().question,
        answer: d.data().answer || '',
        status: d.data().status,
      })),
      existingJobs: jobsSnap.docs.map((d) => ({
        id: d.id,
        sourceId: d.data().sourceId,
        sourceJobId: d.data().sourceJobId,
        canonicalUrl: d.data().canonicalUrl,
        title: d.data().title,
        company: d.data().company,
        descriptionHash: d.data().descriptionHash,
      })),
      existingApplicationKeys: appsSnap.docs.map((d) => d.data().idempotencyKey).filter(Boolean),
      workerSettings: settings,
      checkStopFlag: checkLiveStopFlag,
    });

    // Persist discovered jobs, prepared applications, worker logs, and updated timestamps
    for (const item of result.discoveredResults) {
      const jobRef = db.collection(`users/${uid}/savedJobs`).doc();
      await jobRef.set({
        uid,
        ...item.job,
        matchScore: item.matchReport.overallScore,
        matchReport: item.matchReport,
        status: item.meetsThreshold ? 'matched' : 'below_threshold',
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    for (const appItem of result.preparedApplications) {
      const appRef = db.collection(`users/${uid}/applications`).doc();
      await appRef.set({
        uid,
        jobId: appItem.sourceJobId.replace(/[^a-zA-Z0-9_-]/g, '_'),
        jobTitle: appItem.jobTitle,
        company: appItem.company,
        location: appItem.location,
        sourceId: appItem.sourceId,
        sourceName: appItem.sourceName,
        sourceCapability: appItem.sourceCapability,
        jobUrl: appItem.jobUrl,
        idempotencyKey: appItem.idempotencyKey,
        matchScore: appItem.matchScore,
        resumeId: activeResume?.id || 'master',
        resumeVersionLabel: activeResume?.data()?.label || 'Master Resume',
        tailoredResumeMarkdown: appItem.tailoredResumeMarkdown,
        coverLetter: appItem.coverLetter,
        generatedAnswers: appItem.generatedAnswers,
        missingFields: appItem.missingFields,
        checklist: appItem.checklist,
        status: appItem.status,
        submissionMode: appItem.submissionMode,
        ...(appItem.confirmationId ? { confirmationId: appItem.confirmationId } : {}),
        ...(appItem.submissionError ? { submissionError: appItem.submissionError } : {}),
        ...(appItem.submittedAt ? { submittedAt: appItem.submittedAt } : {}),
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    await db.collection(`users/${uid}/workerLogs`).add({
      uid,
      trigger: 'cloud_scheduler',
      status: result.status,
      jobsDiscovered: result.jobsDiscovered,
      jobsMatched: result.jobsMatched,
      appsPrepared: result.appsPrepared,
      appsSubmitted: result.appsSubmitted,
      appsSkipped: result.appsSkipped,
      stopTriggered: result.stopTriggered,
      summary: result.summary,
      createdAt: FieldValue.serverTimestamp(),
    });

    const nextRun = new Date(Date.now() + (settings.intervalMinutes || 60) * 60_000).toISOString();
    await settingsDoc.ref.update({
      lastRunAt: new Date().toISOString(),
      nextScheduledRunAt: result.stopTriggered ? '' : nextRun,
      automationState: result.stopTriggered
        ? 'stopped'
        : result.appsPrepared > result.appsSubmitted
          ? 'waiting_review'
          : 'searching',
      dailyAppliedCount: getEffectiveDailyCount(settings) + result.appsSubmitted,
      dailyAppliedDate: computeTodayDateStr(),
      estimatedApiCalls: (settings.estimatedApiCalls || 0) + result.geminiCallsUsed,
      estimatedMonthSpendUsd: Number(
        ((settings.estimatedMonthSpendUsd || 0) + result.geminiCallsUsed * 0.0015).toFixed(4)
      ),
      updatedAt: FieldValue.serverTimestamp(),
    });
  }
}

// Only execute standalone job when invoked directly as CLI script
const isDirectCli = process.argv[1]?.endsWith('backgroundWorker.ts');
if (isDirectCli) {
  runStandaloneCloudRunJob()
    .then(() => process.exit(0))
    .catch((err) => {
      logStructured('error', 'cloud_run_job_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      process.exit(1);
    });
}
