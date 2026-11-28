import type { ApplicationRecord, ApplicationStatus } from '../../shared/types.ts';

export type AnalyticsRangeDays = 7 | 14 | 30;
export type AnalyticsModeFilter = 'all' | 'authorized_auto' | 'manual_handoff';

export type StatusBucketKey = 'submitted' | 'pending' | 'failed' | 'closed';

export interface DailyTrendPoint {
  dateKey: string; // YYYY-MM-DD
  label: string; // e.g. "28 Nov"
  submitted: number;
  pending: number;
  failed: number;
  total: number;
  successRate: number | null; // null if no attempted submissions (submitted + failed) that day
  cumulativeSuccessRate: number | null;
}

export interface StatusDistributionSlice {
  key: StatusBucketKey;
  label: string;
  count: number;
  percentage: number;
  color: string;
}

export interface AnalyticsSummary {
  totalApplications: number;
  submittedCount: number;
  pendingCount: number;
  failedCount: number;
  closedCount: number;
  interviewOrOfferCount: number;
  submissionSuccessRate: number | null; // submitted / (submitted + failed)
  interviewConversionRate: number | null; // (interview + offer) / submitted
  averageMatchScore: number | null;
  dailySeries: DailyTrendPoint[];
  statusDistribution: StatusDistributionSlice[];
}

const SUBMITTED_STATUSES = new Set<ApplicationStatus>([
  'submitted',
  'interview_scheduled',
  'offer_received',
]);

const PENDING_STATUSES = new Set<ApplicationStatus>([
  'new',
  'matched',
  'preparing',
  'ready_for_review',
  'needs_user_input',
]);

const FAILED_STATUSES = new Set<ApplicationStatus>(['submission_failed']);

export function classifyStatusBucket(status: ApplicationStatus): StatusBucketKey {
  if (SUBMITTED_STATUSES.has(status)) return 'submitted';
  if (PENDING_STATUSES.has(status)) return 'pending';
  if (FAILED_STATUSES.has(status)) return 'failed';
  return 'closed';
}

export function extractApplicationTimestampMs(app: Pick<ApplicationRecord, 'submittedAt' | 'updatedAt' | 'createdAt'>): number {
  const candidates = [app.submittedAt, app.updatedAt, app.createdAt];
  for (const val of candidates) {
    if (!val) continue;
    if (typeof val === 'object' && val !== null && 'toMillis' in val && typeof (val as { toMillis: () => number }).toMillis === 'function') {
      const ms = (val as { toMillis: () => number }).toMillis();
      if (Number.isFinite(ms) && ms > 0) return ms;
    }
    if (typeof val === 'string') {
      const parsed = Date.parse(val);
      if (!Number.isNaN(parsed)) return parsed;
    }
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      return val;
    }
  }
  return Date.now();
}

function toLocalDateKey(ms: number): string {
  const d = new Date(ms);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatShortDateLabel(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const date = new Date(y, (m || 1) - 1, d || 1);
  return date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
}

export function computeApplicationAnalytics(
  applications: ApplicationRecord[],
  options: {
    rangeDays: AnalyticsRangeDays;
    modeFilter?: AnalyticsModeFilter;
    nowMs?: number;
  }
): AnalyticsSummary {
  const nowMs = options.nowMs ?? Date.now();
  const modeFilter = options.modeFilter ?? 'all';
  const filtered =
    modeFilter === 'all'
      ? applications
      : applications.filter((a) => a.submissionMode === modeFilter);

  // Build ordered daily date keys ending today
  const dateKeys: string[] = [];
  const startOfToday = new Date(nowMs);
  startOfToday.setHours(0, 0, 0, 0);

  for (let i = options.rangeDays - 1; i >= 0; i--) {
    const dayDate = new Date(startOfToday.getTime() - i * 86_400_000);
    dateKeys.push(toLocalDateKey(dayDate.getTime()));
  }

  const dailyMap = new Map<string, { submitted: number; pending: number; failed: number; closed: number }>();
  for (const key of dateKeys) {
    dailyMap.set(key, { submitted: 0, pending: 0, failed: 0, closed: 0 });
  }

  let submittedCount = 0;
  let pendingCount = 0;
  let failedCount = 0;
  let closedCount = 0;
  let interviewOrOfferCount = 0;
  let matchScoreSum = 0;
  let matchScoreCount = 0;

  for (const app of filtered) {
    const bucket = classifyStatusBucket(app.status);
    if (bucket === 'submitted') submittedCount++;
    else if (bucket === 'pending') pendingCount++;
    else if (bucket === 'failed') failedCount++;
    else closedCount++;

    if (app.status === 'interview_scheduled' || app.status === 'offer_received') {
      interviewOrOfferCount++;
    }

    if (typeof app.matchScore === 'number' && Number.isFinite(app.matchScore)) {
      matchScoreSum += app.matchScore;
      matchScoreCount++;
    }

    const dayKey = toLocalDateKey(extractApplicationTimestampMs(app));
    const dayEntry = dailyMap.get(dayKey);
    if (dayEntry) {
      dayEntry[bucket]++;
    }
  }

  let runningSubmitted = 0;
  let runningAttempted = 0;

  const dailySeries: DailyTrendPoint[] = dateKeys.map((dateKey) => {
    const entry = dailyMap.get(dateKey)!;
    const dayAttempted = entry.submitted + entry.failed;
    runningSubmitted += entry.submitted;
    runningAttempted += dayAttempted;

    return {
      dateKey,
      label: formatShortDateLabel(dateKey),
      submitted: entry.submitted,
      pending: entry.pending,
      failed: entry.failed,
      total: entry.submitted + entry.pending + entry.failed + entry.closed,
      successRate: dayAttempted > 0 ? Math.round((entry.submitted / dayAttempted) * 100) : null,
      cumulativeSuccessRate:
        runningAttempted > 0 ? Math.round((runningSubmitted / runningAttempted) * 100) : null,
    };
  });

  const totalApplications = filtered.length;
  const totalAttempted = submittedCount + failedCount;
  const submissionSuccessRate =
    totalAttempted > 0 ? Math.round((submittedCount / totalAttempted) * 100) : null;
  const interviewConversionRate =
    submittedCount > 0 ? Math.round((interviewOrOfferCount / submittedCount) * 100) : null;
  const averageMatchScore =
    matchScoreCount > 0 ? Math.round(matchScoreSum / matchScoreCount) : null;

  const rawSlices: Array<{ key: StatusBucketKey; label: string; count: number; color: string }> = [
    { key: 'submitted', label: 'Submitted & Active', count: submittedCount, color: '#16A34A' },
    { key: 'pending', label: 'Pending Review / Input', count: pendingCount, color: '#D97706' },
    { key: 'failed', label: 'Submission Failed', count: failedCount, color: '#DC2626' },
    { key: 'closed', label: 'Skipped / Rejected / Archived', count: closedCount, color: '#64748B' },
  ];

  const statusDistribution: StatusDistributionSlice[] = rawSlices.map((s) => ({
    ...s,
    percentage: totalApplications > 0 ? Math.round((s.count / totalApplications) * 100) : 0,
  }));

  return {
    totalApplications,
    submittedCount,
    pendingCount,
    failedCount,
    closedCount,
    interviewOrOfferCount,
    submissionSuccessRate,
    interviewConversionRate,
    averageMatchScore,
    dailySeries,
    statusDistribution,
  };
}
