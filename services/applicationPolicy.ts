import type {
  ChecklistItem,
  ConnectorCapability,
  GeneratedAnswerItem,
  JobPreferences,
  WorkerSettings,
} from '../shared/types.ts';

export interface SubmissionEligibilityInput {
  sourceId: string;
  sourceCapability: ConnectorCapability;
  connectorSupportsAutoSubmit: boolean;
  userAutoApplyEnabled: boolean;
  userAllowAuthorizedAutoSubmit: boolean;
  stopSignalActive: boolean;
  matchScore: number;
  minMatchScore: number;
  missingFields: string[];
  generatedAnswers: GeneratedAnswerItem[];
  dailyAppliedCount: number;
  maxDailyApplications: number;
  alreadySubmitted: boolean;
}

export interface SubmissionEligibilityDecision {
  canAutoSubmit: boolean;
  submissionMode: 'authorized_auto' | 'manual_handoff';
  resultingStatus: 'ready_for_review' | 'needs_user_input' | 'preparing';
  blockReasons: string[];
}

/**
 * Enforces every single compliance and safety invariant before an automatic
 * application submission can occur. If ANY check fails, falls back strictly to
 * manual_handoff / ready_for_review or needs_user_input.
 */
export function evaluateSubmissionEligibility(
  input: SubmissionEligibilityInput
): SubmissionEligibilityDecision {
  const blockReasons: string[] = [];

  if (input.stopSignalActive || !input.userAutoApplyEnabled) {
    blockReasons.push('STOP APPLYING is active or automation is disabled.');
  }
  if (!input.userAllowAuthorizedAutoSubmit) {
    blockReasons.push('User has not opted in to authorized automatic submissions.');
  }
  const permittedCapability =
    input.sourceCapability === 'official_api' || input.sourceCapability === 'authorized_partner';
  if (!permittedCapability || !input.connectorSupportsAutoSubmit) {
    blockReasons.push(
      `Source "${input.sourceId}" (${input.sourceCapability}) does not permit automated third-party submission; manual handoff required.`
    );
  }
  if (input.matchScore < input.minMatchScore) {
    blockReasons.push(
      `Match score (${input.matchScore}%) is below your configured threshold (${input.minMatchScore}%).`
    );
  }
  const unresolvedAnswers = input.generatedAnswers.filter((a) => a.status === 'needs_user_input');
  if (input.missingFields.length > 0 || unresolvedAnswers.length > 0) {
    blockReasons.push(
      `${input.missingFields.length + unresolvedAnswers.length} required field(s) or screening question(s) need your input.`
    );
  }
  if (input.dailyAppliedCount >= input.maxDailyApplications) {
    blockReasons.push(
      `Daily application limit reached (${input.dailyAppliedCount}/${input.maxDailyApplications}).`
    );
  }
  if (input.alreadySubmitted) {
    blockReasons.push('Application has already been submitted (duplicate prevented).');
  }

  const canAutoSubmit = blockReasons.length === 0;
  const hasMissing = input.missingFields.length > 0 || unresolvedAnswers.length > 0;

  return {
    canAutoSubmit,
    submissionMode: canAutoSubmit ? 'authorized_auto' : 'manual_handoff',
    resultingStatus: hasMissing ? 'needs_user_input' : 'ready_for_review',
    blockReasons,
  };
}

export function buildApplicationChecklist(params: {
  hasTailoredResume: boolean;
  hasCoverLetter: boolean;
  missingFieldsCount: number;
  submissionMode: 'authorized_auto' | 'manual_handoff';
  submitted: boolean;
}): ChecklistItem[] {
  return [
    {
      id: 'chk_resume',
      label: 'Tailored resume verified against your real employment history',
      completed: params.hasTailoredResume,
      required: true,
    },
    {
      id: 'chk_cover_letter',
      label: 'Personalized cover letter prepared',
      completed: params.hasCoverLetter,
      required: false,
    },
    {
      id: 'chk_answers',
      label:
        params.missingFieldsCount === 0
          ? 'All screening questions answered from your approved Question Bank'
          : `Complete ${params.missingFieldsCount} question(s) marked Needs User Input`,
      completed: params.missingFieldsCount === 0,
      required: true,
    },
    {
      id: 'chk_submit',
      label:
        params.submissionMode === 'authorized_auto'
          ? 'Submit via authorized partner connector with idempotency key'
          : 'Open official job URL, paste prepared answers, and submit manually',
      completed: params.submitted,
      required: true,
    },
  ];
}

export function isDuplicateJobMatch(
  candidate: { sourceId: string; sourceJobId?: string; canonicalUrl: string; title: string; company: string },
  existingJobs: Array<{ sourceId: string; sourceJobId?: string; canonicalUrl: string; title: string; company: string }>
): boolean {
  const normUrl = candidate.canonicalUrl.trim().toLowerCase();
  const normTitleCompany = `${candidate.title.trim().toLowerCase()}|${candidate.company.trim().toLowerCase()}`;

  return existingJobs.some((existing) => {
    if (existing.canonicalUrl.trim().toLowerCase() === normUrl) return true;
    if (
      candidate.sourceJobId &&
      existing.sourceJobId &&
      existing.sourceId === candidate.sourceId &&
      existing.sourceJobId === candidate.sourceJobId
    ) {
      return true;
    }
    const exTitleCompany = `${existing.title.trim().toLowerCase()}|${existing.company.trim().toLowerCase()}`;
    return exTitleCompany === normTitleCompany;
  });
}

export function computeTodayDateStr(): string {
  return new Date().toISOString().slice(0, 10);
}

export function getEffectiveDailyCount(settings: Pick<WorkerSettings, 'dailyAppliedCount' | 'dailyAppliedDate'>): number {
  const today = computeTodayDateStr();
  if (settings.dailyAppliedDate !== today) return 0;
  return settings.dailyAppliedCount || 0;
}

export function isCompanyExcluded(company: string, preferences?: Partial<JobPreferences>): boolean {
  const exclusions = preferences?.companyExclusions || [];
  if (exclusions.length === 0) return false;
  const lower = company.trim().toLowerCase();
  return exclusions.some((ex) => ex.trim() && lower.includes(ex.trim().toLowerCase()));
}
