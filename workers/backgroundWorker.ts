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

import { computeTodayDateStr, getEffectiveDailyCount } from '../services/applicationPolicy.ts';
import type {
  JobPreferences,
  UserProfile,
  WorkerSettings,
} from '../shared/types.ts';
import {
  executeUserAutomationCycle,
  logPipelineEvent,
  type PipelineDiscoveredResult,
  type PipelinePreparedApplication,
  type PipelineRunInput,
  type PipelineRunOutput,
} from './pipelineCore.ts';

export {
  executeUserAutomationCycle,
  type PipelineDiscoveredResult,
  type PipelinePreparedApplication,
  type PipelineRunInput,
  type PipelineRunOutput,
};

/**
 * Standalone Cloud Run Job entrypoint (invoked via `tsx workers/backgroundWorker.ts`
 * on Google Cloud Run Jobs with Application Default Credentials & user-owned GCP IAM).
 */
async function runStandaloneCloudRunJob() {
  logPipelineEvent('info', 'cloud_run_job_boot', {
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

  logPipelineEvent('info', 'cloud_run_active_users_found', { count: activeSettingsSnap.size });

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
      logPipelineEvent('error', 'cloud_run_job_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      process.exit(1);
    });
}
