import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import {
  auth,
  db,
  FIREBASE_PROJECT_ID,
  logFirestoreError,
  OperationType,
  resolveGoogleRedirectResult,
  signOutUser,
} from '../lib/firebase.ts';
import { formatFirebaseAuthError, type AuthErrorDiagnosis } from '../lib/authDiagnostics.ts';
import {
  appendWorkerLog,
  createApplicationRecord,
  createDeduplicatedNotification,
  ensureUserInitialized,
  saveDiscoveredJob,
  triggerStopApplyingInFirestore,
  updateUserAccount,
  updateWorkerSettings,
} from '../lib/firestoreRepo.ts';
import { apiJson } from '../lib/apiClient.ts';
import { ESTIMATED_COST_PER_GEMINI_CALL_USD } from '../../shared/constants.ts';
import type {
  ApplicationRecord,
  DirectJobResult,
  DirectJobSearchSession,
  EmailHistoryRecord,
  GmailConnectionMetadata,
  JobConnectorDefinition,
  JobPreferences,
  NotificationItem,
  QuestionBankItem,
  ResumeRecord,
  SavedDirectJobRecord,
  SavedJob,
  ScreenId,
  UserAccount,
  UserProfile,
  WorkerLog,
  WorkerSettings,
} from '../../shared/types.ts';
import type { PipelineRunOutput } from '../../workers/backgroundWorker.ts';

export interface ServerScheduleInfo {
  armed: boolean;
  intervalMinutes: number;
  nextScheduledRunAt: string;
  lastBackgroundRunAt: string;
  pendingResultCount: number;
}

export interface SystemRuntimeStatus {
  serverBackgroundWorkerActive: boolean;
  requiresManualSecrets: boolean;
  serverSchedule?: ServerScheduleInfo;
  cloudSchedulerConfigured: boolean;
  geminiConfigured: boolean;
  connectors: JobConnectorDefinition[];
  deploymentNote: string;
}

export interface ToastNotice {
  id: string;
  tone: 'success' | 'error' | 'info' | 'warning';
  message: string;
}

interface AppContextValue {
  firebaseUser: User | null;
  authLoading: boolean;
  dataLoading: boolean;
  authError: AuthErrorDiagnosis | null;
  clearAuthError: () => void;
  initError: string | null;
  retryWorkspaceInit: () => void;
  account: UserAccount | null;
  profile: UserProfile | null;
  preferences: JobPreferences | null;
  resumes: ResumeRecord[];
  activeMasterResume: ResumeRecord | null;
  questionBank: QuestionBankItem[];
  savedJobs: SavedJob[];
  applications: ApplicationRecord[];
  workerSettings: WorkerSettings | null;
  notifications: NotificationItem[];
  workerLogs: WorkerLog[];
  directJobSearches: DirectJobSearchSession[];
  directJobResults: DirectJobResult[];
  savedDirectJobs: SavedDirectJobRecord[];
  emailHistory: EmailHistoryRecord[];
  gmailConnection: GmailConnectionMetadata | null;
  systemStatus: SystemRuntimeStatus | null;
  activeScreen: ScreenId;
  setActiveScreen: (screen: ScreenId) => void;
  selectedJobId: string | null;
  setSelectedJobId: (id: string | null) => void;
  selectedApplicationId: string | null;
  setSelectedApplicationId: (id: string | null) => void;
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  toasts: ToastNotice[];
  notify: (tone: ToastNotice['tone'], message: string) => void;
  dismissToast: (id: string) => void;
  isStopping: boolean;
  isRunningWorker: boolean;
  handleStopApplying: () => Promise<void>;
  handleStartApplying: () => Promise<void>;
  handlePauseApplying: () => Promise<void>;
  handleRunNow: () => Promise<void>;
  refreshSystemStatus: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

function toMillis(val: unknown): number {
  if (!val) return 0;
  if (typeof val === 'object' && val !== null && 'toMillis' in val && typeof (val as { toMillis: () => number }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  if (typeof val === 'string') {
    const t = Date.parse(val);
    return Number.isNaN(t) ? 0 : t;
  }
  return 0;
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [dataLoading, setDataLoading] = useState(false);
  const [initializedUid, setInitializedUid] = useState<string | null>(null);
  const [authError, setAuthError] = useState<AuthErrorDiagnosis | null>(null);
  const [initError, setInitError] = useState<string | null>(null);
  const [initRetryCount, setInitRetryCount] = useState(0);

  const [account, setAccount] = useState<UserAccount | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [preferences, setPreferences] = useState<JobPreferences | null>(null);
  const [resumes, setResumes] = useState<ResumeRecord[]>([]);
  const [questionBank, setQuestionBank] = useState<QuestionBankItem[]>([]);
  const [savedJobs, setSavedJobs] = useState<SavedJob[]>([]);
  const [applications, setApplications] = useState<ApplicationRecord[]>([]);
  const [workerSettings, setWorkerSettings] = useState<WorkerSettings | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [workerLogs, setWorkerLogs] = useState<WorkerLog[]>([]);
  const [directJobSearches, setDirectJobSearches] = useState<DirectJobSearchSession[]>([]);
  const [directJobResults, setDirectJobResults] = useState<DirectJobResult[]>([]);
  const [savedDirectJobs, setSavedDirectJobs] = useState<SavedDirectJobRecord[]>([]);
  const [emailHistory, setEmailHistory] = useState<EmailHistoryRecord[]>([]);
  const [gmailConnection, setGmailConnection] = useState<GmailConnectionMetadata | null>(null);
  const [systemStatus, setSystemStatus] = useState<SystemRuntimeStatus | null>(null);

  const [activeScreen, setActiveScreen] = useState<ScreenId>('dashboard');
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [selectedApplicationId, setSelectedApplicationId] = useState<string | null>(null);

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window !== 'undefined') {
      const stored = window.localStorage.getItem('applypilot_theme');
      if (stored === 'dark' || stored === 'light') return stored;
    }
    return 'light';
  });

  const [toasts, setToasts] = useState<ToastNotice[]>([]);
  const [isStopping, setIsStopping] = useState(false);
  const [isRunningWorker, setIsRunningWorker] = useState(false);

  const notify = useCallback((tone: ToastNotice['tone'], message: string) => {
    const id = `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-3), { id, tone, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    window.localStorage.setItem('applypilot_theme', theme);
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';
      if (firebaseUser) {
        void updateUserAccount(firebaseUser.uid, { themePreference: next }).catch(() => {});
      }
      return next;
    });
  }, [firebaseUser]);

  const refreshSystemStatus = useCallback(async () => {
    if (!auth.currentUser) return;
    try {
      const status = await apiJson<SystemRuntimeStatus>('/api/system/status');
      setSystemStatus(status);
    } catch {
      // Non-fatal
    }
  }, []);

  const clearAuthError = useCallback(() => setAuthError(null), []);
  const retryWorkspaceInit = useCallback(() => {
    setInitError(null);
    setInitRetryCount((c) => c + 1);
  }, []);

  // Resolve any pending Google Sign-In redirect result on page boot
  useEffect(() => {
    let active = true;
    void resolveGoogleRedirectResult().catch((err) => {
      if (!active) return;
      setAuthError(formatFirebaseAuthError(err, undefined, FIREBASE_PROJECT_ID));
    });
    return () => {
      active = false;
    };
  }, []);

  // Auth listener
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      if (user && !user.emailVerified) {
        setAuthError(
          formatFirebaseAuthError({ code: 'auth/email-not-verified' }, undefined, FIREBASE_PROJECT_ID)
        );
        void signOutUser().catch(() => {});
        setFirebaseUser(null);
        setInitializedUid(null);
        setAuthLoading(false);
        return;
      }

      setFirebaseUser(user);
      setAuthLoading(false);
      if (!user) {
        setInitializedUid(null);
        setInitError(null);
        setAccount(null);
        setProfile(null);
        setPreferences(null);
        setResumes([]);
        setQuestionBank([]);
        setSavedJobs([]);
        setApplications([]);
        setWorkerSettings(null);
        setNotifications([]);
        setWorkerLogs([]);
        setDirectJobSearches([]);
        setDirectJobResults([]);
        setSavedDirectJobs([]);
        setEmailHistory([]);
        setGmailConnection(null);
        setSystemStatus(null);
      }
    });
    return () => unsub();
  }, []);

  // Bootstrap user workspace strictly BEFORE attaching Firestore real-time listeners
  useEffect(() => {
    if (!firebaseUser) return;
    let cancelled = false;

    setDataLoading(true);
    setInitError(null);

    void (async () => {
      try {
        const initializedAccount = await ensureUserInitialized({
          uid: firebaseUser.uid,
          email: firebaseUser.email || '',
          displayName: firebaseUser.displayName || firebaseUser.email?.split('@')[0] || 'User',
          photoURL: firebaseUser.photoURL || '',
        });
        if (cancelled) return;
        setAccount(initializedAccount);
        setInitializedUid(firebaseUser.uid);
        void refreshSystemStatus();
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : 'Failed to initialize user workspace.';
        setInitError(msg);
        notify('error', 'Could not initialize your workspace. Click Retry to reconnect.');
      } finally {
        if (!cancelled) {
          setDataLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [firebaseUser, initRetryCount, notify, refreshSystemStatus]);

  // Real-time Firestore subscriptions (attached strictly AFTER workspace initialization succeeds)
  useEffect(() => {
    if (!firebaseUser || initializedUid !== firebaseUser.uid) return;
    const uid = firebaseUser.uid;
    const unsubs: Array<() => void> = [];
    const onSnapError = (op: OperationType, path: string) => (err: unknown) => {
      if (!auth.currentUser) return;
      logFirestoreError(err, op, path);
    };

    unsubs.push(
      onSnapshot(
        doc(db, 'users', uid),
        (snap) => {
          if (snap.exists()) {
            const acc = snap.data() as UserAccount;
            setAccount(acc);
          }
        },
        onSnapError(OperationType.GET, `users/${uid}`)
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'users', uid, 'profile', 'default'),
        (snap) => setProfile(snap.exists() ? (snap.data() as UserProfile) : null),
        onSnapError(OperationType.GET, `users/${uid}/profile/default`)
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'users', uid, 'preferences', 'default'),
        (snap) => setPreferences(snap.exists() ? (snap.data() as JobPreferences) : null),
        onSnapError(OperationType.GET, `users/${uid}/preferences/default`)
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'users', uid, 'workerSettings', 'default'),
        (snap) => setWorkerSettings(snap.exists() ? (snap.data() as WorkerSettings) : null),
        onSnapError(OperationType.GET, `users/${uid}/workerSettings/default`)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'users', uid, 'resumes'), where('uid', '==', uid)),
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<ResumeRecord, 'id'>) }))
            .sort((a, b) => (b.versionNumber || 0) - (a.versionNumber || 0));
          setResumes(list);
        },
        onSnapError(OperationType.LIST, `users/${uid}/resumes`)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'users', uid, 'questionBank'), where('uid', '==', uid)),
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<QuestionBankItem, 'id'>) }))
            .sort((a, b) => a.id.localeCompare(b.id));
          setQuestionBank(list);
        },
        onSnapError(OperationType.LIST, `users/${uid}/questionBank`)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'users', uid, 'savedJobs'), where('uid', '==', uid)),
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<SavedJob, 'id'>) }))
            .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
          setSavedJobs(list);
        },
        onSnapError(OperationType.LIST, `users/${uid}/savedJobs`)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'users', uid, 'applications'), where('uid', '==', uid)),
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<ApplicationRecord, 'id'>) }))
            .sort((a, b) => toMillis(b.updatedAt) - toMillis(a.updatedAt));
          setApplications(list);
        },
        onSnapError(OperationType.LIST, `users/${uid}/applications`)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'users', uid, 'notifications'), where('uid', '==', uid)),
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<NotificationItem, 'id'>) }))
            .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
          setNotifications(list);
        },
        onSnapError(OperationType.LIST, `users/${uid}/notifications`)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'users', uid, 'workerLogs'), where('uid', '==', uid)),
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<WorkerLog, 'id'>) }))
            .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
          setWorkerLogs(list);
        },
        onSnapError(OperationType.LIST, `users/${uid}/workerLogs`)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'users', uid, 'directJobSearches'), where('uid', '==', uid)),
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<DirectJobSearchSession, 'id'>) }))
            .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
          setDirectJobSearches(list);
        },
        onSnapError(OperationType.LIST, `users/${uid}/directJobSearches`)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'users', uid, 'directJobResults'), where('uid', '==', uid)),
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<DirectJobResult, 'id'>) }))
            .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
          setDirectJobResults(list);
        },
        onSnapError(OperationType.LIST, `users/${uid}/directJobResults`)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'users', uid, 'savedDirectJobs'), where('uid', '==', uid)),
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<SavedDirectJobRecord, 'id'>) }))
            .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
          setSavedDirectJobs(list);
        },
        onSnapError(OperationType.LIST, `users/${uid}/savedDirectJobs`)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'users', uid, 'emailHistory'), where('uid', '==', uid)),
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<EmailHistoryRecord, 'id'>) }))
            .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
          setEmailHistory(list);
        },
        onSnapError(OperationType.LIST, `users/${uid}/emailHistory`)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'users', uid, 'gmailConnections'), where('uid', '==', uid)),
        (snap) => {
          const defaultDoc = snap.docs.find((d) => d.id === 'default') || snap.docs[0];
          setGmailConnection(defaultDoc ? (defaultDoc.data() as GmailConnectionMetadata) : null);
        },
        onSnapError(OperationType.LIST, `users/${uid}/gmailConnections`)
      )
    );

    return () => unsubs.forEach((fn) => fn());
  }, [firebaseUser, initializedUid]);

  const activeMasterResume = useMemo(() => {
    return (
      resumes.find((r) => r.isMaster && r.isActive) ||
      resumes.find((r) => r.isMaster) ||
      resumes[0] ||
      null
    );
  }, [resumes]);

  const buildWorkerSnapshotPayload = useCallback(() => {
    if (!workerSettings) return null;
    return {
      profile: profile || {},
      preferences: preferences || {},
      resumeData: activeMasterResume?.extractedData,
      activeResumeId: activeMasterResume?.id || 'master',
      activeResumeLabel: activeMasterResume?.label || activeMasterResume?.fileName || 'Master Resume',
      questionBank: questionBank.map((q) => ({
        id: q.id,
        question: q.question,
        answer: q.answer || '',
        status: q.status,
      })),
      existingJobs: savedJobs.map((j) => ({
        id: j.id,
        sourceId: j.sourceId,
        sourceJobId: j.sourceJobId,
        canonicalUrl: j.canonicalUrl,
        title: j.title,
        company: j.company,
        descriptionHash: j.descriptionHash,
      })),
      existingApplicationKeys: applications.map((a) => a.idempotencyKey),
      workerSettings,
    };
  }, [activeMasterResume, applications, preferences, profile, questionBank, savedJobs, workerSettings]);

  const persistPipelineOutputToFirestore = useCallback(
    async (
      uid: string,
      result: PipelineRunOutput,
      trigger: 'manual_run_now' | 'cloud_scheduler',
      nextRunAtOverride?: string
    ) => {
      const existingUrlSet = new Set(savedJobs.map((j) => j.canonicalUrl.toLowerCase()));
      const existingKeySet = new Set(applications.map((a) => a.idempotencyKey));
      const jobIdByUrl = new Map<string, string>();

      for (const item of result.discoveredResults) {
        const lowerUrl = item.job.canonicalUrl.toLowerCase();
        if (existingUrlSet.has(lowerUrl)) continue;
        existingUrlSet.add(lowerUrl);

        const newJobId = await saveDiscoveredJob(uid, {
          ...item.job,
          matchScore: item.matchReport.overallScore,
          matchReport: item.matchReport,
          status: item.meetsThreshold ? 'matched' : 'below_threshold',
        });
        jobIdByUrl.set(item.job.canonicalUrl, newJobId);

        if (item.meetsThreshold) {
          await createDeduplicatedNotification(uid, {
            eventKey: `match_${item.job.sourceJobId}`,
            type: 'new_match',
            title: `Strong match (${item.matchReport.overallScore}%): ${item.job.title}`,
            message: `${item.job.company} · ${item.job.location} matched your profile above ${preferences?.minMatchScore ?? 75}%.`,
            actionScreen: 'job-details',
            relatedId: newJobId,
          });
        }
      }

      for (const appItem of result.preparedApplications) {
        if (existingKeySet.has(appItem.idempotencyKey)) continue;
        existingKeySet.add(appItem.idempotencyKey);

        const linkedJobId = jobIdByUrl.get(appItem.jobUrl) || appItem.sourceJobId;
        const appId = await createApplicationRecord(uid, {
          jobId: linkedJobId,
          jobTitle: appItem.jobTitle,
          company: appItem.company,
          location: appItem.location,
          sourceId: appItem.sourceId,
          sourceName: appItem.sourceName,
          sourceCapability: appItem.sourceCapability,
          jobUrl: appItem.jobUrl,
          idempotencyKey: appItem.idempotencyKey,
          matchScore: appItem.matchScore,
          resumeId: activeMasterResume?.id || 'master',
          resumeVersionLabel: activeMasterResume?.label || 'Master Resume',
          tailoredResumeMarkdown: appItem.tailoredResumeMarkdown,
          coverLetter: appItem.coverLetter,
          generatedAnswers: appItem.generatedAnswers,
          missingFields: appItem.missingFields,
          checklist: appItem.checklist,
          status: appItem.status,
          submissionMode: appItem.submissionMode,
          confirmationId: appItem.confirmationId,
          submissionError: appItem.submissionError,
          submittedAt: appItem.submittedAt,
        });

        await createDeduplicatedNotification(uid, {
          eventKey: `app_${appItem.idempotencyKey}_${appItem.status}`,
          type:
            appItem.status === 'submitted'
              ? 'app_submitted'
              : appItem.status === 'needs_user_input'
                ? 'needs_action'
                : 'app_prepared',
          title:
            appItem.status === 'submitted'
              ? `Submitted via Authorized Partner: ${appItem.jobTitle}`
              : appItem.status === 'needs_user_input'
                ? `Needs your input: ${appItem.jobTitle}`
                : `Ready for review: ${appItem.jobTitle}`,
          message:
            appItem.status === 'submitted'
              ? `${appItem.company} confirmed receipt (${appItem.confirmationId}).`
              : `${appItem.company} — tailored resume, cover letter, and answers prepared.`,
          actionScreen: 'application-review',
          relatedId: appId,
        });
      }

      await appendWorkerLog(uid, {
        trigger,
        status: result.status,
        jobsDiscovered: result.jobsDiscovered,
        jobsMatched: result.jobsMatched,
        appsPrepared: result.appsPrepared,
        appsSubmitted: result.appsSubmitted,
        appsSkipped: result.appsSkipped,
        stopTriggered: result.stopTriggered,
        summary: result.summary,
      });

      const today = new Date().toISOString().slice(0, 10);
      const prevDaily = workerSettings?.dailyAppliedDate === today ? workerSettings.dailyAppliedCount : 0;
      const addedSpend = result.geminiCallsUsed * ESTIMATED_COST_PER_GEMINI_CALL_USD;

      await updateWorkerSettings(uid, {
        lastRunAt: new Date().toISOString(),
        ...(nextRunAtOverride !== undefined ? { nextScheduledRunAt: nextRunAtOverride } : {}),
        automationState: result.stopTriggered
          ? 'stopped'
          : result.appsPrepared > result.appsSubmitted
            ? 'waiting_review'
            : workerSettings?.autoApplyEnabled
              ? 'searching'
              : 'stopped',
        dailyAppliedCount: prevDaily + result.appsSubmitted,
        dailyAppliedDate: today,
        estimatedApiCalls: (workerSettings?.estimatedApiCalls || 0) + result.geminiCallsUsed,
        estimatedMonthSpendUsd: Number(((workerSettings?.estimatedMonthSpendUsd || 0) + addedSpend).toFixed(4)),
      });
    },
    [activeMasterResume, applications, preferences, savedJobs, workerSettings]
  );

  // On workspace load / reconnect: sync any unattended server background runs into Firestore
  // and re-arm the built-in server background scheduler if autoApplyEnabled is active.
  const syncedOnMountRef = useRef<string | null>(null);
  useEffect(() => {
    if (!firebaseUser || !workerSettings || !profile || !preferences) return;
    if (syncedOnMountRef.current === firebaseUser.uid) return;
    syncedOnMountRef.current = firebaseUser.uid;

    void (async () => {
      try {
        const pendingResp = await apiJson<{
          runs: Array<{ runId: string; completedAt: string; output: PipelineRunOutput }>;
          schedule: ServerScheduleInfo;
        }>('/api/worker/pending-results');

        if (pendingResp.runs.length > 0) {
          const ackIds: string[] = [];
          for (const run of pendingResp.runs) {
            await persistPipelineOutputToFirestore(
              firebaseUser.uid,
              run.output,
              'cloud_scheduler',
              pendingResp.schedule.nextScheduledRunAt || ''
            );
            ackIds.push(run.runId);
          }
          await apiJson('/api/worker/pending-results/ack', {
            method: 'POST',
            body: { runIds: ackIds },
          });
          notify(
            'info',
            `Synced ${pendingResp.runs.length} unattended background worker run(s) completed while you were away.`
          );
        }

        // Re-arm built-in server background scheduler seamlessly if user previously enabled automation
        if (workerSettings.autoApplyEnabled && !pendingResp.schedule.armed) {
          const payload = buildWorkerSnapshotPayload();
          if (payload) {
            const armedResp = await apiJson<{ nextScheduledRunAt: string; cancellationToken: string }>(
              '/api/worker/start',
              { method: 'POST', body: payload }
            );
            if (armedResp.nextScheduledRunAt) {
              await updateWorkerSettings(firebaseUser.uid, {
                nextScheduledRunAt: armedResp.nextScheduledRunAt,
                cancellationToken: armedResp.cancellationToken,
              });
            }
          }
        }
        await refreshSystemStatus();
      } catch {
        // Non-fatal on initial reconnect
      }
    })();
  }, [
    buildWorkerSnapshotPayload,
    firebaseUser,
    notify,
    persistPipelineOutputToFirestore,
    preferences,
    profile,
    refreshSystemStatus,
    workerSettings,
  ]);

  // Reset reconnect ref on sign-out
  useEffect(() => {
    if (!firebaseUser) {
      syncedOnMountRef.current = null;
    }
  }, [firebaseUser]);

  // ---------------------------------------------------------------------------
  // Global Automation & STOP APPLYING Controls
  // ---------------------------------------------------------------------------

  const handleStopApplying = useCallback(async () => {
    if (!firebaseUser) return;
    setIsStopping(true);
    try {
      const serverResp = await apiJson<{ stopRequestedAt: string; cancellationToken: string }>(
        '/api/worker/stop',
        { method: 'POST' }
      );
      await triggerStopApplyingInFirestore(
        firebaseUser.uid,
        serverResp.stopRequestedAt,
        serverResp.cancellationToken,
        applications
      );
      await refreshSystemStatus();
      notify('warning', 'STOP APPLYING activated. All scheduled and automatic submissions have been halted immediately.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to trigger STOP APPLYING.');
    } finally {
      setIsStopping(false);
    }
  }, [applications, firebaseUser, notify, refreshSystemStatus]);

  const handleStartApplying = useCallback(async () => {
    if (!firebaseUser || !workerSettings) return;
    try {
      const payload = buildWorkerSnapshotPayload();
      const serverResp = await apiJson<{
        cancellationToken: string;
        nextScheduledRunAt: string;
        intervalMinutes?: number;
      }>('/api/worker/start', {
        method: 'POST',
        body: payload || {},
      });
      await updateWorkerSettings(firebaseUser.uid, {
        autoApplyEnabled: true,
        automationState: 'searching',
        cancellationToken: serverResp.cancellationToken,
        nextScheduledRunAt: serverResp.nextScheduledRunAt || '',
        lastError: '',
      });
      await refreshSystemStatus();
      notify(
        'success',
        `Built-in server background worker active — automatically scanning every ${serverResp.intervalMinutes || workerSettings.intervalMinutes || 60} min even when you close the app.`
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to start automation.');
    }
  }, [buildWorkerSnapshotPayload, firebaseUser, notify, refreshSystemStatus, workerSettings]);

  const handlePauseApplying = useCallback(async () => {
    if (!firebaseUser) return;
    try {
      await apiJson('/api/worker/pause', { method: 'POST' });
      await updateWorkerSettings(firebaseUser.uid, {
        autoApplyEnabled: false,
        automationState: 'paused',
        nextScheduledRunAt: '',
      });
      await refreshSystemStatus();
      notify('info', 'Background automation paused. You can resume or run manually anytime.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to pause automation.');
    }
  }, [firebaseUser, notify, refreshSystemStatus]);

  const handleRunNow = useCallback(async () => {
    if (!firebaseUser || !workerSettings || !profile || !preferences) {
      notify('warning', 'Complete your profile and job preferences before running the worker.');
      return;
    }
    setIsRunningWorker(true);
    try {
      await updateWorkerSettings(firebaseUser.uid, {
        automationState: 'searching',
        lastError: '',
      });

      const payload = buildWorkerSnapshotPayload();
      const result = await apiJson<PipelineRunOutput>('/api/worker/run-now', {
        method: 'POST',
        body: payload || {},
      });

      await persistPipelineOutputToFirestore(firebaseUser.uid, result, 'manual_run_now');
      await refreshSystemStatus();
      notify('success', result.summary);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Worker cycle failed.';
      await updateWorkerSettings(firebaseUser.uid, {
        automationState: 'error',
        lastError: msg.slice(0, 900),
      }).catch(() => {});
      notify('error', msg);
    } finally {
      setIsRunningWorker(false);
    }
  }, [
    buildWorkerSnapshotPayload,
    firebaseUser,
    notify,
    persistPipelineOutputToFirestore,
    preferences,
    profile,
    refreshSystemStatus,
    workerSettings,
  ]);

  const value: AppContextValue = {
    firebaseUser,
    authLoading,
    dataLoading,
    authError,
    clearAuthError,
    initError,
    retryWorkspaceInit,
    account,
    profile,
    preferences,
    resumes,
    activeMasterResume,
    questionBank,
    savedJobs,
    applications,
    workerSettings,
    notifications,
    workerLogs,
    directJobSearches,
    directJobResults,
    savedDirectJobs,
    emailHistory,
    gmailConnection,
    systemStatus,
    activeScreen,
    setActiveScreen,
    selectedJobId,
    setSelectedJobId,
    selectedApplicationId,
    setSelectedApplicationId,
    theme,
    toggleTheme,
    toasts,
    notify,
    dismissToast,
    isStopping,
    isRunningWorker,
    handleStopApplying,
    handleStartApplying,
    handlePauseApplying,
    handleRunNow,
    refreshSystemStatus,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
