import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { ref, uploadBytes, deleteObject } from 'firebase/storage';
import { db, handleFirestoreError, OperationType, storage } from './firebase.ts';
import { clampNum } from '../../shared/sanitize.ts';
import { DEFAULT_FAQ_QUESTIONS, DEFAULT_NOTIFICATION_PREFS } from '../../shared/constants.ts';
import type {
  ApplicationRecord,
  AutomationState,
  DirectJobResult,
  DirectJobSearchSession,
  EmailHistoryRecord,
  GmailConnectionMetadata,
  JobPreferences,
  NotificationItem,
  NotificationType,
  QuestionBankItem,
  ResumeRecord,
  SavedDirectJobRecord,
  SavedJob,
  UserAccount,
  UserProfile,
  WorkerLog,
  WorkerSettings,
} from '../../shared/types.ts';

function sanitizeId(raw: string): string {
  const clean = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  return clean || `doc_${Date.now()}`;
}

function clampStr(val: string | undefined, max: number): string {
  return (val || '').trim().slice(0, max);
}

function clampList(arr: string[] | undefined, maxItems: number, maxItemLen = 180): string[] {
  if (!Array.isArray(arr)) return [];
  return arr
    .map((s) => String(s || '').trim().slice(0, maxItemLen))
    .filter(Boolean)
    .slice(0, maxItems);
}

function todayStr(): string {
  return new Date().toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// 1. Bootstrap User Workspace on First Sign-In
// ---------------------------------------------------------------------------

export async function ensureUserInitialized(params: {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
}): Promise<UserAccount> {
  const userPath = `users/${params.uid}`;
  const userRef = doc(db, 'users', params.uid);

  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      const accountPayload = {
        uid: params.uid,
        email: clampStr(params.email, 254),
        displayName: clampStr(params.displayName || params.email.split('@')[0], 150),
        photoURL: clampStr(params.photoURL, 1000),
        onboardingCompleted: false,
        onboardingStep: 1,
        themePreference: 'light' as const,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(userRef, accountPayload);

      // Initialize default profile, preferences, workerSettings, and 20 starter FAQs
      const profileRef = doc(db, 'users', params.uid, 'profile', 'default');
      await setDoc(profileRef, {
        uid: params.uid,
        fullName: clampStr(params.displayName, 150),
        email: clampStr(params.email, 254),
        mobile: '',
        currentCity: 'Bengaluru',
        state: 'Karnataka',
        country: 'India',
        currentCompany: '',
        currentDesignation: '',
        totalExperienceYears: 0,
        currentCtcLpa: 0,
        expectedCtcLpa: 0,
        noticePeriodDays: 30,
        lastWorkingDate: '',
        earliestJoiningDate: '',
        preferredEmploymentTypes: ['Full-time'],
        willingToRelocate: true,
        workAuthorization: 'Legally authorized to work in India',
        preferredWorkMode: 'Hybrid',
        linkedinUrl: '',
        githubUrl: '',
        portfolioUrl: '',
        summary: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const prefRef = doc(db, 'users', params.uid, 'preferences', 'default');
      await setDoc(prefRef, {
        uid: params.uid,
        targetJobTitles: ['Senior SDET', 'QA Automation Engineer'],
        primaryRole: 'Senior SDET',
        secondaryRoles: ['Full-Stack Software Engineer'],
        requiredSkills: ['Selenium', 'Playwright', 'Java', 'API Testing'],
        optionalSkills: ['CI/CD', 'TypeScript', 'Docker'],
        minExperienceYears: 2,
        maxExperienceYears: 8,
        minSalaryLpa: 12,
        maxSalaryLpa: 35,
        preferredLocations: ['Bengaluru', 'Hyderabad', 'Pune', 'Remote (India)'],
        workModes: ['Hybrid', 'Remote'],
        companyType: 'Both',
        preferredIndustries: ['FinTech', 'SaaS', 'Cloud Infrastructure'],
        companyExclusions: [],
        employmentTypes: ['Full-time'],
        willingToRelocate: true,
        maxDailyApplications: 10,
        minMatchScore: 75,
        resumeTailoringMode: 'balanced',
        autoPrepareCoverLetter: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const workerRef = doc(db, 'users', params.uid, 'workerSettings', 'default');
      await setDoc(workerRef, {
        uid: params.uid,
        autoApplyEnabled: false,
        allowAuthorizedAutoSubmit: false,
        automationState: 'stopped',
        stopRequestedAt: '',
        cancellationToken: '',
        intervalMinutes: 60,
        lastRunAt: '',
        nextScheduledRunAt: '',
        dailyAppliedCount: 0,
        dailyAppliedDate: todayStr(),
        enabledConnectors: ['applypilot_sandbox_ats', 'greenhouse_public', 'lever_public', 'remotive_public', 'jobicy_apac'],
        monthlyBudgetUsd: 15,
        estimatedMonthSpendUsd: 0,
        estimatedApiCalls: 0,
        notificationPrefs: DEFAULT_NOTIFICATION_PREFS,
        lastError: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      // Seed standard Indian job application questions (including pre-approved default "No" disclosures)
      const batch = writeBatch(db);
      for (const item of DEFAULT_FAQ_QUESTIONS) {
        const qRef = doc(db, 'users', params.uid, 'questionBank', item.id);
        batch.set(qRef, {
          uid: params.uid,
          question: item.question,
          answer: item.defaultAnswer || '',
          category: item.category,
          contextTag: item.contextTag,
          status: item.defaultStatus || 'needs_user_input',
          aiGenerated: false,
          isDefault: true,
          usageCount: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();

      return {
        uid: params.uid,
        email: params.email,
        displayName: params.displayName,
        photoURL: params.photoURL,
        onboardingCompleted: false,
        onboardingStep: 1,
        themePreference: 'light',
      };
    }

    // Backfill newly introduced pre-answered default disclosure questions for existing accounts
    const autoDefaultFaqs = DEFAULT_FAQ_QUESTIONS.filter((item) => Boolean(item.defaultAnswer));
    if (autoDefaultFaqs.length > 0) {
      try {
        const existingQSnap = await getDocs(
          query(collection(db, 'users', params.uid, 'questionBank'), where('uid', '==', params.uid))
        );
        const existingIds = new Set(existingQSnap.docs.map((d) => d.id));
        const missingDefaults = autoDefaultFaqs.filter((item) => !existingIds.has(item.id));
        if (missingDefaults.length > 0) {
          const backfillBatch = writeBatch(db);
          for (const item of missingDefaults) {
            const qRef = doc(db, 'users', params.uid, 'questionBank', item.id);
            backfillBatch.set(qRef, {
              uid: params.uid,
              question: item.question,
              answer: item.defaultAnswer || 'No',
              category: item.category,
              contextTag: item.contextTag,
              status: item.defaultStatus || 'approved',
              aiGenerated: false,
              isDefault: true,
              usageCount: 0,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
          await backfillBatch.commit();
        }
      } catch {
        // Non-fatal: do not block workspace login if backfill fails transiently
      }
    }

    return snap.data() as UserAccount;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }
}

export async function updateUserAccount(
  uid: string,
  patch: Partial<Pick<UserAccount, 'displayName' | 'onboardingCompleted' | 'onboardingStep' | 'themePreference'>>
) {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      ...patch,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// ---------------------------------------------------------------------------
// 2. Profile & Preferences
// ---------------------------------------------------------------------------

export async function saveUserProfile(uid: string, data: Partial<UserProfile>) {
  const path = `users/${uid}/profile/default`;
  const refDoc = doc(db, 'users', uid, 'profile', 'default');
  try {
    const existing = await getDoc(refDoc);
    const payload = {
      fullName: clampStr(data.fullName, 150),
      email: clampStr(data.email, 254),
      mobile: clampStr(data.mobile, 30),
      currentCity: clampStr(data.currentCity, 100),
      state: clampStr(data.state, 100),
      country: clampStr(data.country || 'India', 100),
      currentCompany: clampStr(data.currentCompany, 150),
      currentDesignation: clampStr(data.currentDesignation, 150),
      totalExperienceYears: clampNum(data.totalExperienceYears, 0, 0, 60),
      currentCtcLpa: clampNum(data.currentCtcLpa, 0, 0, 500),
      expectedCtcLpa: clampNum(data.expectedCtcLpa, 0, 0, 500),
      noticePeriodDays: clampNum(data.noticePeriodDays, 0, 0, 365),
      lastWorkingDate: clampStr(data.lastWorkingDate, 32),
      earliestJoiningDate: clampStr(data.earliestJoiningDate, 32),
      preferredEmploymentTypes: clampList(data.preferredEmploymentTypes, 10),
      willingToRelocate: Boolean(data.willingToRelocate),
      workAuthorization: clampStr(data.workAuthorization, 120),
      preferredWorkMode: data.preferredWorkMode || 'Hybrid',
      linkedinUrl: clampStr(data.linkedinUrl, 500),
      githubUrl: clampStr(data.githubUrl, 500),
      portfolioUrl: clampStr(data.portfolioUrl, 500),
      summary: clampStr(data.summary, 3000),
      updatedAt: serverTimestamp(),
    };

    if (existing.exists()) {
      await updateDoc(refDoc, payload);
    } else {
      await setDoc(refDoc, { uid, ...payload, createdAt: serverTimestamp() });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveJobPreferences(uid: string, data: Partial<JobPreferences>) {
  const path = `users/${uid}/preferences/default`;
  const refDoc = doc(db, 'users', uid, 'preferences', 'default');
  try {
    const existing = await getDoc(refDoc);
    const payload = {
      targetJobTitles: clampList(data.targetJobTitles, 25),
      primaryRole: clampStr(data.primaryRole || 'Software Engineer', 150),
      secondaryRoles: clampList(data.secondaryRoles, 20),
      requiredSkills: clampList(data.requiredSkills, 50),
      optionalSkills: clampList(data.optionalSkills, 50),
      minExperienceYears: clampNum(data.minExperienceYears, 0, 0, 60),
      maxExperienceYears: clampNum(data.maxExperienceYears, 10, 0, 60),
      minSalaryLpa: clampNum(data.minSalaryLpa, 0, 0, 500),
      maxSalaryLpa: clampNum(data.maxSalaryLpa, 50, 0, 500),
      preferredLocations: clampList(data.preferredLocations, 25),
      workModes: clampList(data.workModes, 10),
      companyType: data.companyType || 'Both',
      preferredIndustries: clampList(data.preferredIndustries, 25),
      companyExclusions: clampList(data.companyExclusions, 50),
      employmentTypes: clampList(data.employmentTypes, 10),
      willingToRelocate: Boolean(data.willingToRelocate),
      maxDailyApplications: clampNum(data.maxDailyApplications, 10, 1, 100),
      minMatchScore: clampNum(data.minMatchScore, 75, 0, 100),
      resumeTailoringMode: data.resumeTailoringMode || 'balanced',
      autoPrepareCoverLetter: data.autoPrepareCoverLetter !== false,
      updatedAt: serverTimestamp(),
    };

    if (existing.exists()) {
      await updateDoc(refDoc, payload);
    } else {
      await setDoc(refDoc, { uid, ...payload, createdAt: serverTimestamp() });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// ---------------------------------------------------------------------------
// 3. Resumes (Master + Private Cloud Storage Upload + Tailored Versions)
// ---------------------------------------------------------------------------

export async function createResumeVersion(
  uid: string,
  params: {
    file?: File;
    fileName: string;
    fileType: string;
    fileSizeBytes: number;
    versionNumber: number;
    label: string;
    isMaster: boolean;
    isActive: boolean;
    targetJobId?: string;
    rawText?: string;
    tailoredMarkdown?: string;
    extractedData?: ResumeRecord['extractedData'];
    userVerified: boolean;
  }
): Promise<string> {
  const resumeId = sanitizeId(`res_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  const path = `users/${uid}/resumes/${resumeId}`;
  let storagePath = '';

  // Attempt private Firebase Cloud Storage upload if file binary provided
  if (params.file) {
    try {
      const safeName = `${resumeId}_${params.file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      storagePath = `users/${uid}/resumes/${safeName}`;
      const storageRef = ref(storage, storagePath);
      await uploadBytes(storageRef, params.file, { contentType: params.file.type || 'application/pdf' });
    } catch {
      // Storage bucket may not be activated on free tier; structured content remains safely stored in Firestore
      storagePath = '';
    }
  }

  try {
    const payload: Record<string, unknown> = {
      uid,
      fileName: clampStr(params.fileName, 255),
      fileType: clampStr(params.fileType, 100),
      fileSizeBytes: clampNum(params.fileSizeBytes, 0, 0, 15000000),
      versionNumber: clampNum(params.versionNumber, 1, 1, 10000),
      label: clampStr(params.label, 200),
      isMaster: params.isMaster,
      isActive: params.isActive,
      userVerified: params.userVerified,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    if (params.targetJobId) payload.targetJobId = sanitizeId(params.targetJobId);
    if (storagePath) payload.storagePath = clampStr(storagePath, 500);
    if (params.rawText) payload.rawText = params.rawText.slice(0, 45000);
    if (params.tailoredMarkdown) payload.tailoredMarkdown = params.tailoredMarkdown.slice(0, 45000);
    if (params.extractedData) payload.extractedData = params.extractedData;

    await setDoc(doc(db, 'users', uid, 'resumes', resumeId), payload);
    return resumeId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateResumeRecord(
  uid: string,
  resumeId: string,
  patch: Partial<Pick<ResumeRecord, 'label' | 'isActive' | 'extractedData' | 'tailoredMarkdown' | 'userVerified'>>
) {
  const path = `users/${uid}/resumes/${resumeId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'resumes', resumeId), {
      ...patch,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteResumeRecord(uid: string, resume: ResumeRecord) {
  const path = `users/${uid}/resumes/${resume.id}`;
  try {
    if (resume.storagePath) {
      try {
        await deleteObject(ref(storage, resume.storagePath));
      } catch {
        // Ignore if file was not uploaded to Storage bucket
      }
    }
    await deleteDoc(doc(db, 'users', uid, 'resumes', resume.id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ---------------------------------------------------------------------------
// 4. Question Bank
// ---------------------------------------------------------------------------

export async function addQuestionBankItem(
  uid: string,
  item: {
    question: string;
    answer: string;
    category: string;
    contextTag: string;
    status: QuestionBankItem['status'];
    aiGenerated: boolean;
  }
): Promise<string> {
  const id = sanitizeId(`q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
  const path = `users/${uid}/questionBank/${id}`;
  try {
    await setDoc(doc(db, 'users', uid, 'questionBank', id), {
      uid,
      question: clampStr(item.question, 500),
      answer: clampStr(item.answer, 5000),
      category: clampStr(item.category || 'Custom', 80),
      contextTag: clampStr(item.contextTag || 'General', 80),
      status: item.status,
      aiGenerated: item.aiGenerated,
      isDefault: false,
      usageCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateQuestionBankItem(
  uid: string,
  questionId: string,
  patch: Partial<Pick<QuestionBankItem, 'question' | 'answer' | 'category' | 'contextTag' | 'status' | 'aiGenerated' | 'usageCount'>>
) {
  const path = `users/${uid}/questionBank/${questionId}`;
  try {
    const cleanPatch: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (patch.question !== undefined) cleanPatch.question = clampStr(patch.question, 500);
    if (patch.answer !== undefined) cleanPatch.answer = clampStr(patch.answer, 5000);
    if (patch.category !== undefined) cleanPatch.category = clampStr(patch.category, 80);
    if (patch.contextTag !== undefined) cleanPatch.contextTag = clampStr(patch.contextTag, 80);
    if (patch.status !== undefined) cleanPatch.status = patch.status;
    if (patch.aiGenerated !== undefined) cleanPatch.aiGenerated = patch.aiGenerated;
    if (patch.usageCount !== undefined) cleanPatch.usageCount = patch.usageCount;

    await updateDoc(doc(db, 'users', uid, 'questionBank', questionId), cleanPatch);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteQuestionBankItem(uid: string, questionId: string) {
  const path = `users/${uid}/questionBank/${questionId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'questionBank', questionId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ---------------------------------------------------------------------------
// 5. Saved Jobs
// ---------------------------------------------------------------------------

export async function saveDiscoveredJob(
  uid: string,
  job: Omit<SavedJob, 'id' | 'uid' | 'createdAt' | 'updatedAt'>
): Promise<string> {
  const id = sanitizeId(`job_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  const path = `users/${uid}/savedJobs/${id}`;
  try {
    const payload: Record<string, unknown> = {
      uid,
      title: clampStr(job.title, 200),
      company: clampStr(job.company, 150),
      location: clampStr(job.location, 150),
      workMode: clampStr(job.workMode, 40),
      employmentType: clampStr(job.employmentType, 60),
      salaryRange: clampStr(job.salaryRange, 120),
      experienceRange: clampStr(job.experienceRange, 80),
      sourceId: clampStr(job.sourceId, 80),
      sourceName: clampStr(job.sourceName, 100),
      sourceCapability: job.sourceCapability,
      sourceJobId: clampStr(job.sourceJobId, 200),
      canonicalUrl: clampStr(job.canonicalUrl, 1000),
      description: clampStr(job.description, 25000),
      descriptionHash: clampStr(job.descriptionHash, 128),
      postedAt: clampStr(job.postedAt, 64),
      isExpired: Boolean(job.isExpired),
      status: job.status,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (job.matchScore !== undefined) payload.matchScore = clampNum(job.matchScore, 0, 0, 100);
    if (job.matchReport !== undefined) payload.matchReport = job.matchReport;

    await setDoc(doc(db, 'users', uid, 'savedJobs', id), payload);
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateSavedJob(
  uid: string,
  jobId: string,
  patch: Partial<Pick<SavedJob, 'matchScore' | 'matchReport' | 'status' | 'isExpired' | 'descriptionHash'>>
) {
  const path = `users/${uid}/savedJobs/${jobId}`;
  try {
    const cleanPatch: Record<string, unknown> = { ...patch, updatedAt: serverTimestamp() };
    if (patch.matchScore !== undefined) {
      cleanPatch.matchScore = clampNum(patch.matchScore, 0, 0, 100);
    }
    await updateDoc(doc(db, 'users', uid, 'savedJobs', jobId), cleanPatch);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteSavedJob(uid: string, jobId: string) {
  const path = `users/${uid}/savedJobs/${jobId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'savedJobs', jobId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ---------------------------------------------------------------------------
// 6. Applications
// ---------------------------------------------------------------------------

export async function createApplicationRecord(
  uid: string,
  appData: Omit<ApplicationRecord, 'id' | 'uid' | 'createdAt' | 'updatedAt'>
): Promise<string> {
  const id = sanitizeId(`app_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  const path = `users/${uid}/applications/${id}`;
  try {
    const payload: Record<string, unknown> = {
      uid,
      jobId: sanitizeId(appData.jobId),
      jobTitle: clampStr(appData.jobTitle, 200),
      company: clampStr(appData.company, 150),
      location: clampStr(appData.location, 150),
      sourceId: clampStr(appData.sourceId, 80),
      sourceName: clampStr(appData.sourceName, 100),
      sourceCapability: appData.sourceCapability,
      jobUrl: clampStr(appData.jobUrl, 1000),
      idempotencyKey: clampStr(appData.idempotencyKey, 180),
      matchScore: clampNum(appData.matchScore, 0, 0, 100),
      resumeId: clampStr(appData.resumeId, 128),
      resumeVersionLabel: clampStr(appData.resumeVersionLabel, 200),
      tailoredResumeMarkdown: (appData.tailoredResumeMarkdown || '').slice(0, 45000),
      coverLetter: (appData.coverLetter || '').slice(0, 15000),
      generatedAnswers: (appData.generatedAnswers || []).slice(0, 50),
      missingFields: clampList(appData.missingFields, 50),
      checklist: (appData.checklist || []).slice(0, 30),
      status: appData.status,
      submissionMode: appData.submissionMode,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (appData.confirmationId) payload.confirmationId = clampStr(appData.confirmationId, 200);
    if (appData.submissionError) payload.submissionError = clampStr(appData.submissionError, 1000);
    if (appData.submittedAt) payload.submittedAt = clampStr(appData.submittedAt, 64);

    await setDoc(doc(db, 'users', uid, 'applications', id), payload);
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateApplicationContent(
  uid: string,
  appId: string,
  patch: Partial<
    Pick<
      ApplicationRecord,
      | 'resumeId'
      | 'resumeVersionLabel'
      | 'tailoredResumeMarkdown'
      | 'coverLetter'
      | 'generatedAnswers'
      | 'missingFields'
      | 'checklist'
      | 'status'
    >
  >
) {
  const path = `users/${uid}/applications/${appId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'applications', appId), {
      ...patch,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function recordApplicationSubmission(
  uid: string,
  appId: string,
  patch: {
    status: 'submitted' | 'submission_failed' | 'skipped';
    confirmationId?: string;
    submissionError?: string;
    submittedAt?: string;
    checklist?: ApplicationRecord['checklist'];
  }
) {
  const path = `users/${uid}/applications/${appId}`;
  try {
    const clean: Record<string, unknown> = {
      status: patch.status,
      updatedAt: serverTimestamp(),
    };
    if (patch.confirmationId !== undefined) clean.confirmationId = clampStr(patch.confirmationId, 200);
    if (patch.submissionError !== undefined) clean.submissionError = clampStr(patch.submissionError, 1000);
    if (patch.submittedAt !== undefined) clean.submittedAt = clampStr(patch.submittedAt, 64);
    if (patch.checklist !== undefined) clean.checklist = patch.checklist;
    await updateDoc(doc(db, 'users', uid, 'applications', appId), clean);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateApplicationInterview(
  uid: string,
  appId: string,
  patch: Partial<Pick<ApplicationRecord, 'status' | 'interviewDate' | 'interviewRound' | 'interviewNotes' | 'offerDetails'>>
) {
  const path = `users/${uid}/applications/${appId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'applications', appId), {
      ...patch,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// ---------------------------------------------------------------------------
// 7. Worker Settings & Atomic STOP APPLYING Kill Switch
// ---------------------------------------------------------------------------

export async function triggerStopApplyingInFirestore(
  uid: string,
  stopRequestedAt: string,
  cancellationToken: string,
  queuedApps: ApplicationRecord[]
) {
  const settingsPath = `users/${uid}/workerSettings/default`;
  try {
    await updateDoc(doc(db, 'users', uid, 'workerSettings', 'default'), {
      autoApplyEnabled: false,
      automationState: 'stopped',
      stopRequestedAt: clampStr(stopRequestedAt, 64),
      cancellationToken: clampStr(cancellationToken, 128),
      updatedAt: serverTimestamp(),
    });

    // Cancel any queued 'preparing' applications so nothing submits
    for (const app of queuedApps) {
      if (app.status === 'preparing') {
        await updateDoc(doc(db, 'users', uid, 'applications', app.id), {
          status: 'ready_for_review',
          updatedAt: serverTimestamp(),
        });
      }
    }

    await appendWorkerLog(uid, {
      trigger: 'stop_signal',
      status: 'stopped',
      jobsDiscovered: 0,
      jobsMatched: 0,
      appsPrepared: 0,
      appsSubmitted: 0,
      appsSkipped: 0,
      stopTriggered: true,
      summary: `STOP APPLYING activated at ${stopRequestedAt}. All automatic submissions immediately disabled.`,
    });

    await createDeduplicatedNotification(uid, {
      eventKey: `stop_${stopRequestedAt}`,
      type: 'automation_stopped',
      title: 'STOP APPLYING Activated',
      message: 'Automatic application submission has been halted immediately and persisted across sessions.',
      actionScreen: 'automation-settings',
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, settingsPath);
  }
}

export async function updateWorkerSettings(
  uid: string,
  patch: Partial<
    Pick<
      WorkerSettings,
      | 'autoApplyEnabled'
      | 'allowAuthorizedAutoSubmit'
      | 'automationState'
      | 'cancellationToken'
      | 'intervalMinutes'
      | 'lastRunAt'
      | 'nextScheduledRunAt'
      | 'dailyAppliedCount'
      | 'dailyAppliedDate'
      | 'enabledConnectors'
      | 'monthlyBudgetUsd'
      | 'estimatedMonthSpendUsd'
      | 'estimatedApiCalls'
      | 'notificationPrefs'
      | 'lastError'
    >
  >
) {
  const path = `users/${uid}/workerSettings/default`;
  try {
    const cleanPatch: Record<string, unknown> = { ...patch, updatedAt: serverTimestamp() };
    if (patch.intervalMinutes !== undefined) {
      cleanPatch.intervalMinutes = clampNum(patch.intervalMinutes, 60, 5, 1440);
    }
    if (patch.dailyAppliedCount !== undefined) {
      cleanPatch.dailyAppliedCount = clampNum(patch.dailyAppliedCount, 0, 0, 1000);
    }
    if (patch.monthlyBudgetUsd !== undefined) {
      cleanPatch.monthlyBudgetUsd = clampNum(patch.monthlyBudgetUsd, 15, 1, 10000);
    }
    if (patch.estimatedMonthSpendUsd !== undefined) {
      cleanPatch.estimatedMonthSpendUsd = clampNum(patch.estimatedMonthSpendUsd, 0, 0, 100000);
    }
    if (patch.estimatedApiCalls !== undefined) {
      cleanPatch.estimatedApiCalls = clampNum(patch.estimatedApiCalls, 0, 0, 1000000);
    }
    await updateDoc(doc(db, 'users', uid, 'workerSettings', 'default'), cleanPatch);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function setAutomationState(
  uid: string,
  state: AutomationState,
  autoApplyEnabled?: boolean
) {
  await updateWorkerSettings(uid, {
    automationState: state,
    ...(autoApplyEnabled !== undefined ? { autoApplyEnabled } : {}),
  });
}

// ---------------------------------------------------------------------------
// 8. Deduplicated Notifications & Worker Audit Logs
// ---------------------------------------------------------------------------

export async function createDeduplicatedNotification(
  uid: string,
  item: {
    eventKey: string;
    type: NotificationType;
    title: string;
    message: string;
    actionScreen?: string;
    relatedId?: string;
  }
) {
  const id = sanitizeId(`ntf_${item.eventKey}`);
  const path = `users/${uid}/notifications/${id}`;
  try {
    const docRef = doc(db, 'users', uid, 'notifications', id);
    const existing = await getDoc(docRef);
    if (existing.exists()) {
      return; // Strict event deduplication: never send duplicate notifications for the same event
    }
    const payload: Record<string, unknown> = {
      uid,
      eventKey: clampStr(item.eventKey, 200),
      type: item.type,
      title: clampStr(item.title, 180),
      message: clampStr(item.message, 1000),
      read: false,
      createdAt: serverTimestamp(),
    };
    if (item.actionScreen) payload.actionScreen = clampStr(item.actionScreen, 60);
    if (item.relatedId) payload.relatedId = clampStr(item.relatedId, 128);
    await setDoc(docRef, payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function markNotificationRead(uid: string, notificationId: string, read = true) {
  const path = `users/${uid}/notifications/${notificationId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'notifications', notificationId), { read });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function appendWorkerLog(
  uid: string,
  log: Omit<WorkerLog, 'id' | 'uid' | 'createdAt'>
) {
  const id = sanitizeId(`log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
  const path = `users/${uid}/workerLogs/${id}`;
  try {
    await setDoc(doc(db, 'users', uid, 'workerLogs', id), {
      uid,
      trigger: log.trigger,
      status: log.status,
      jobsDiscovered: log.jobsDiscovered || 0,
      jobsMatched: log.jobsMatched || 0,
      appsPrepared: log.appsPrepared || 0,
      appsSubmitted: log.appsSubmitted || 0,
      appsSkipped: log.appsSkipped || 0,
      stopTriggered: Boolean(log.stopTriggered),
      summary: clampStr(log.summary, 1000),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

// ---------------------------------------------------------------------------
// 9. Direct Job Links with Ready Content (Searches, Results, Saved, Email History, Gmail Metadata)
// ---------------------------------------------------------------------------

export async function createDirectJobSearchSession(
  uid: string,
  session: Omit<DirectJobSearchSession, 'id' | 'uid' | 'createdAt'>
): Promise<string> {
  const id = sanitizeId(`dsearch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
  const path = `users/${uid}/directJobSearches/${id}`;
  try {
    await setDoc(doc(db, 'users', uid, 'directJobSearches', id), {
      uid,
      resumeId: clampStr(session.resumeId, 128),
      resumeFileName: clampStr(session.resumeFileName, 255),
      primaryRole: clampStr(session.primaryRole || 'Role Search', 160),
      secondaryRoles: clampList(session.secondaryRoles, 10, 120),
      derivedSearchQueries: clampList(session.derivedSearchQueries, 12, 160),
      skills: clampList(session.skills, 30, 80),
      preferredLocations: clampList(session.preferredLocations, 15, 80),
      windowStartIso: clampStr(session.windowStartIso, 64),
      windowEndIso: clampStr(session.windowEndIso, 64),
      windowStartIst: clampStr(session.windowStartIst, 80),
      windowEndIst: clampStr(session.windowEndIst, 80),
      timezone: clampStr(session.timezone || 'Asia/Kolkata', 40),
      totalDiscovered: clampNum(session.totalDiscovered, 0, 0, 5000),
      verified24hCount: clampNum(session.verified24hCount, 0, 0, 5000),
      unverifiedDateCount: clampNum(session.unverifiedDateCount, 0, 0, 5000),
      olderCount: clampNum(session.olderCount, 0, 0, 5000),
      sourcesSearched: clampList(session.sourcesSearched, 20, 120),
      status: session.status,
      createdAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function persistDirectJobResultsBatch(
  uid: string,
  searchId: string,
  jobs: Array<Omit<DirectJobResult, 'id' | 'uid' | 'searchId' | 'createdAt' | 'updatedAt'>>
): Promise<string[]> {
  const safeSearchId = sanitizeId(searchId);
  const createdIds: string[] = [];
  const batch = writeBatch(db);
  const limited = jobs.slice(0, 40);

  for (let i = 0; i < limited.length; i++) {
    const job = limited[i];
    const id = sanitizeId(`djob_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`);
    createdIds.push(id);
    const payload: Record<string, unknown> = {
      uid,
      searchId: safeSearchId,
      title: clampStr(job.title, 200),
      company: clampStr(job.company, 150),
      location: clampStr(job.location, 150),
      workMode: clampStr(job.workMode, 40),
      employmentType: clampStr(job.employmentType, 60),
      salaryRange: clampStr(job.salaryRange || 'Not disclosed', 120),
      experienceRange: clampStr(job.experienceRange || 'Not specified', 80),
      sourceId: clampStr(job.sourceId, 80),
      sourceName: clampStr(job.sourceName, 120),
      sourceCapability: job.sourceCapability,
      sourceJobId: clampStr(job.sourceJobId, 200),
      originalJobUrl: clampStr(job.originalJobUrl, 1000),
      directApplicationUrl: clampStr(job.directApplicationUrl, 1000),
      description: clampStr(job.description, 25000),
      descriptionHash: clampStr(job.descriptionHash, 128),
      originalPostedAt: clampStr(job.originalPostedAt, 64),
      postedAtIst: clampStr(job.postedAtIst, 80),
      lastUpdatedAt: clampStr(job.lastUpdatedAt, 64),
      freshnessStatus: job.freshnessStatus,
      isExpired: Boolean(job.isExpired),
      hrEmail: clampStr(job.hrEmail, 254),
      hrEmailVerified: Boolean(job.hrEmailVerified),
      hrEmailSource: clampStr(job.hrEmailSource, 200),
      matchScore: clampNum(job.matchScore, 0, 0, 100),
      matchedSkills: clampList(job.matchedSkills, 25, 100),
      missingSkills: clampList(job.missingSkills, 25, 100),
      matchExplanation: clampStr(job.matchExplanation, 1000),
      saved: Boolean(job.saved),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (job.matchReport) payload.matchReport = job.matchReport;
    batch.set(doc(db, 'users', uid, 'directJobResults', id), payload);
  }

  try {
    if (limited.length > 0) {
      await batch.commit();
    }
    return createdIds;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${uid}/directJobResults`);
  }
}

export async function toggleSaveDirectJob(
  uid: string,
  job: DirectJobResult,
  currentlySavedDocId?: string
): Promise<boolean> {
  try {
    if (currentlySavedDocId) {
      await deleteDoc(doc(db, 'users', uid, 'savedDirectJobs', currentlySavedDocId));
      if (job.id && !job.id.startsWith('tmp_')) {
        await updateDoc(doc(db, 'users', uid, 'directJobResults', job.id), {
          saved: false,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
      return false;
    }

    const saveId = sanitizeId(`sdj_${job.sourceJobId || job.id || Date.now()}`);
    await setDoc(doc(db, 'users', uid, 'savedDirectJobs', saveId), {
      uid,
      jobId: clampStr(job.id || job.sourceJobId, 128),
      title: clampStr(job.title, 200),
      company: clampStr(job.company, 150),
      location: clampStr(job.location, 150),
      workMode: clampStr(job.workMode, 40),
      salaryRange: clampStr(job.salaryRange || 'Not disclosed', 120),
      experienceRange: clampStr(job.experienceRange || 'Not specified', 80),
      directApplicationUrl: clampStr(job.directApplicationUrl, 1000),
      originalJobUrl: clampStr(job.originalJobUrl, 1000),
      sourceName: clampStr(job.sourceName, 120),
      hrEmail: clampStr(job.hrEmail, 254),
      matchScore: clampNum(job.matchScore, 0, 0, 100),
      matchedSkills: clampList(job.matchedSkills, 25, 100),
      freshnessStatus: job.freshnessStatus,
      postedAtIst: clampStr(job.postedAtIst, 80),
      createdAt: serverTimestamp(),
    });

    if (job.id && !job.id.startsWith('tmp_')) {
      await updateDoc(doc(db, 'users', uid, 'directJobResults', job.id), {
        saved: true,
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${uid}/savedDirectJobs`);
  }
}

export async function removeSavedDirectJob(uid: string, savedDocId: string): Promise<void> {
  const path = `users/${uid}/savedDirectJobs/${savedDocId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'savedDirectJobs', savedDocId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function recordHrEmailHistory(
  uid: string,
  entry: Omit<EmailHistoryRecord, 'id' | 'uid' | 'createdAt'>
): Promise<string> {
  const id = sanitizeId(`mail_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
  const path = `users/${uid}/emailHistory/${id}`;
  try {
    await setDoc(doc(db, 'users', uid, 'emailHistory', id), {
      uid,
      jobId: clampStr(entry.jobId, 128),
      company: clampStr(entry.company, 150),
      jobTitle: clampStr(entry.jobTitle, 200),
      recipientEmail: clampStr(entry.recipientEmail, 254),
      senderEmail: clampStr(entry.senderEmail, 254),
      subject: clampStr(entry.subject, 240),
      bodyPreview: clampStr(entry.bodyPreview, 2000),
      attachmentFileName: clampStr(entry.attachmentFileName, 200),
      attachmentIncluded: Boolean(entry.attachmentIncluded),
      status: entry.status,
      gmailMessageId: clampStr(entry.gmailMessageId, 200),
      gmailThreadId: clampStr(entry.gmailThreadId, 200),
      errorMessage: clampStr(entry.errorMessage, 1000),
      sentAt: clampStr(entry.sentAt, 64),
      createdAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function saveGmailConnectionMetadata(
  uid: string,
  data: Partial<Omit<GmailConnectionMetadata, 'uid' | 'createdAt' | 'updatedAt'>> & {
    connected: boolean;
    status: GmailConnectionMetadata['status'];
  }
): Promise<void> {
  const path = `users/${uid}/gmailConnections/default`;
  const refDoc = doc(db, 'users', uid, 'gmailConnections', 'default');
  try {
    // Use owner-scoped list check instead of getDoc on potentially non-existent doc
    const existingSnap = await getDocs(
      query(collection(db, 'users', uid, 'gmailConnections'), where('uid', '==', uid))
    );
    const hasDefault = existingSnap.docs.some((d) => d.id === 'default');
    const payload = {
      connected: Boolean(data.connected),
      gmailAddress: clampStr(data.gmailAddress, 254),
      scopeGranted: clampStr(data.scopeGranted, 200),
      status: data.status,
      connectedAt: clampStr(data.connectedAt, 64),
      lastVerifiedAt: clampStr(data.lastVerifiedAt, 64),
      lastSendAt: clampStr(data.lastSendAt, 64),
      updatedAt: serverTimestamp(),
    };
    if (hasDefault) {
      await updateDoc(refDoc, payload);
    } else {
      await setDoc(refDoc, { uid, ...payload, createdAt: serverTimestamp() });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// ---------------------------------------------------------------------------
// 10. Personal Data Export & Full Account Deletion (Multi-User Privacy)
// ---------------------------------------------------------------------------

const SUBCOLLECTIONS = [
  'profile',
  'preferences',
  'resumes',
  'questionBank',
  'savedJobs',
  'applications',
  'workerSettings',
  'notifications',
  'workerLogs',
  'directJobSearches',
  'directJobResults',
  'emailHistory',
  'gmailConnections',
  'savedDirectJobs',
] as const;

export async function exportAllUserData(uid: string): Promise<Record<string, unknown>> {
  const output: Record<string, unknown> = { exportedAt: new Date().toISOString(), uid };
  try {
    const rootSnap = await getDoc(doc(db, 'users', uid));
    output.account = rootSnap.exists() ? rootSnap.data() : null;

    for (const sub of SUBCOLLECTIONS) {
      const q = query(collection(db, 'users', uid, sub), where('uid', '==', uid));
      const snap = await getDocs(q);
      output[sub] = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    }
    return output;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `users/${uid}`);
  }
}

export async function deleteAllUserData(uid: string): Promise<void> {
  try {
    for (const sub of SUBCOLLECTIONS) {
      const q = query(collection(db, 'users', uid, sub), where('uid', '==', uid));
      const snap = await getDocs(q);
      for (const d of snap.docs) {
        await deleteDoc(d.ref);
      }
    }
    await deleteDoc(doc(db, 'users', uid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `users/${uid}`);
  }
}
