/**
 * ApplyPilot AI — Portable Automation Pipeline Core
 *
 * Runtime-agnostic pipeline runner shared by Node/Express (`server.ts`),
 * Cloud Run Jobs (`workers/backgroundWorker.ts`), and Cloudflare Workers
 * (`cloudflare/worker.ts`). Contains zero Node-only `fs` or `firebase-admin` imports.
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
  apiKey?: string;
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

export function logPipelineEvent(level: 'info' | 'warn' | 'error', event: string, meta: Record<string, unknown>) {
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

    logPipelineEvent('info', 'worker_cycle_started', {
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
        apiKey: input.apiKey,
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
        apiKey: input.apiKey,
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

    logPipelineEvent('info', 'worker_cycle_finished', {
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
