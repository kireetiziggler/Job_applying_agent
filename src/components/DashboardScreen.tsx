import React, { useMemo } from 'react';
import {
  OctagonAlert,
  Play,
  Pause,
  Zap,
  ArrowUpRight,
  Clock,
  CheckCircle2,
  Loader2,
  FileWarning,
  ArrowRight,
  Mail,
  ExternalLink,
} from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { ApplicationAnalyticsCharts } from './ApplicationAnalyticsCharts.tsx';
import type { AutomationState } from '../../shared/types.ts';

const STATE_LABELS: Record<AutomationState, { label: string; colorClass: string; desc: string }> = {
  stopped: {
    label: 'Automation stopped',
    colorClass: 'text-slate-700 dark:text-slate-300',
    desc: 'All automated application submissions are halted. Manual discovery and preparation remain available.',
  },
  searching: {
    label: 'Searching for jobs',
    colorClass: 'text-emerald-700 dark:text-emerald-400',
    desc: 'Scanning enabled permitted feeds and company career pages matching your criteria.',
  },
  analyzing: {
    label: 'Analysing jobs',
    colorClass: 'text-blue-700 dark:text-blue-400',
    desc: 'Evaluating job descriptions against your verified resume and preferences.',
  },
  preparing: {
    label: 'Preparing applications',
    colorClass: 'text-blue-700 dark:text-blue-400',
    desc: 'Tailoring resumes, cover letters, and verified Question Bank answers.',
  },
  submitting: {
    label: 'Submitting authorised applications',
    colorClass: 'text-emerald-700 dark:text-emerald-400',
    desc: 'Submitting exclusively through explicitly authorized connectors after live STOP verification.',
  },
  waiting_review: {
    label: 'Waiting for user review',
    colorClass: 'text-amber-700 dark:text-amber-400',
    desc: 'Prepared manual-handoff application packs or Needs User Input items await your review.',
  },
  paused: {
    label: 'Paused',
    colorClass: 'text-amber-700 dark:text-amber-400',
    desc: 'Scheduled processing is paused until you resume.',
  },
  error: {
    label: 'Error',
    colorClass: 'text-red-700 dark:text-red-400',
    desc: 'Last worker execution encountered an error. Review logs or retry.',
  },
};

function formatDateTime(iso?: string): string {
  if (!iso) return 'Not scheduled yet';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function DashboardScreen() {
  const {
    account,
    profile,
    preferences,
    activeMasterResume,
    savedJobs,
    applications,
    workerSettings,
    workerLogs,
    directJobResults,
    emailHistory,
    systemStatus,
    setActiveScreen,
    setSelectedApplicationId,
    isStopping,
    isRunningWorker,
    handleStopApplying,
    handleStartApplying,
    handlePauseApplying,
    handleRunNow,
  } = useApp();

  const directJobs24hCount = useMemo(() => {
    return directJobResults.filter((j) => j.freshnessStatus === 'verified_24h').length;
  }, [directJobResults]);

  const sentHrEmailsCount = useMemo(() => {
    return emailHistory.filter((e) => e.status === 'sent').length;
  }, [emailHistory]);

  const resumeCompletionPct = useMemo(() => {
    let score = 0;
    if (profile?.fullName) score += 15;
    if (profile?.mobile) score += 10;
    if (profile?.currentCity) score += 10;
    if (profile?.currentDesignation) score += 15;
    if ((profile?.expectedCtcLpa || 0) > 0) score += 10;
    if (activeMasterResume) score += 25;
    if (activeMasterResume?.userVerified) score += 15;
    return Math.min(100, score);
  }, [activeMasterResume, profile]);

  const stats = useMemo(() => {
    const minScore = preferences?.minMatchScore ?? 75;
    const matchingJobs = savedJobs.filter((j) => (j.matchScore ?? 0) >= minScore).length;
    const prepared = applications.length;
    const submitted = applications.filter((a) =>
      ['submitted', 'interview_scheduled', 'offer_received'].includes(a.status)
    ).length;
    const needingReview = applications.filter((a) =>
      ['ready_for_review', 'needs_user_input'].includes(a.status)
    ).length;
    const interviews = applications.filter((a) => a.status === 'interview_scheduled').length;
    const today = new Date().toISOString().slice(0, 10);
    const dailyCount =
      workerSettings?.dailyAppliedDate === today ? workerSettings?.dailyAppliedCount || 0 : 0;

    return {
      totalJobs: savedJobs.length,
      matchingJobs,
      prepared,
      submitted,
      needingReview,
      interviews,
      dailyCount,
      maxDaily: preferences?.maxDailyApplications ?? 10,
    };
  }, [applications, preferences, savedJobs, workerSettings]);

  const currentState: AutomationState = workerSettings?.automationState || 'stopped';
  const stateMeta = STATE_LABELS[currentState];
  const isAutomationActive = Boolean(workerSettings?.autoApplyEnabled) || isRunningWorker;
  const cloudConfigured = Boolean(systemStatus?.cloudSchedulerConfigured);

  return (
    <div className="space-y-8">
      {/* Welcome Row */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Career Operations Dashboard · {profile?.currentCity || 'India'}
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight mt-1">
            Welcome back, {profile?.fullName || account?.displayName || 'Candidate'}
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-400">
          <span>
            Profile readiness:{' '}
            <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {resumeCompletionPct}%
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Target:{' '}
            <strong className="text-slate-900 dark:text-slate-100">
              {preferences?.primaryRole || 'Not configured'}
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Match floor:{' '}
            <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {preferences?.minMatchScore ?? 75}%
            </strong>
          </span>
        </div>
      </div>

      {/* Prominent Homepage Feature Card: Direct Job Links with Ready Content */}
      <section className="bg-white dark:bg-slate-900 border border-blue-200/80 dark:border-blue-900/70 rounded-2xl p-6 sm:p-7 overflow-hidden">
        <div className="grid lg:grid-cols-12 gap-6 items-center">
          <div className="lg:col-span-8 space-y-4">
            <div className="flex flex-wrap items-center gap-2 text-xs text-blue-700 dark:text-blue-400 font-medium">
              <span>Past 24 Hours · Asia/Kolkata (IST)</span>
              {directJobs24hCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                    {directJobs24hCount} new matching {directJobs24hCount === 1 ? 'opportunity' : 'opportunities'}
                  </span>
                </>
              )}
              {sentHrEmailsCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    {sentHrEmailsCount} HR {sentHrEmailsCount === 1 ? 'email' : 'emails'} sent
                  </span>
                </>
              )}
            </div>

            <div className="space-y-2">
              <h2 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                Direct Job Links with Ready Content
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
                Discover the latest jobs matching your resume, get direct application links, and send personalised emails to HR in seconds.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-600 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <ExternalLink className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span>Original company & ATS apply links</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Mail className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span>AI-drafted HR email + attached PDF resume via Gmail</span>
              </span>
            </div>

            <div className="pt-1 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => setActiveScreen('direct-jobs')}
                className="min-h-[46px] px-5 py-2.5 inline-flex items-center gap-2 text-sm font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-xl transition-colors cursor-pointer whitespace-nowrap"
              >
                <span>Discover Jobs</span>
                <ArrowRight className="w-4 h-4" />
              </button>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Upload a new resume or reuse your ApplyPilot AI profile resume.
              </span>
            </div>
          </div>

          {/* Crisp Editorial Vector Illustration (Zero External Asset Dependency) */}
          <div className="lg:col-span-4 flex justify-center lg:justify-end">
            <div className="w-full max-w-[280px] rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 p-4 space-y-3">
              <svg
                viewBox="0 0 240 124"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                className="w-full h-auto"
                aria-hidden="true"
              >
                <rect x="2" y="2" width="236" height="120" rx="12" className="fill-white dark:fill-slate-900 stroke-slate-200 dark:stroke-slate-800" strokeWidth="1.5" />
                <rect x="16" y="16" width="96" height="10" rx="3" className="fill-blue-600/85" />
                <rect x="16" y="34" width="132" height="7" rx="3" className="fill-slate-300 dark:fill-slate-700" />
                <rect x="176" y="16" width="48" height="24" rx="6" className="fill-emerald-500/15 stroke-emerald-600/50" strokeWidth="1" />
                <text x="200" y="32" textAnchor="middle" className="fill-emerald-700 dark:fill-emerald-400 text-[11px] font-mono font-bold">
                  92%
                </text>
                <line x1="16" y1="54" x2="224" y2="54" className="stroke-slate-200 dark:stroke-slate-800" strokeWidth="1" />
                <rect x="16" y="66" width="98" height="24" rx="6" className="fill-blue-600" />
                <text x="65" y="82" textAnchor="middle" className="fill-white text-[10px] font-semibold">
                  Apply Directly ↗
                </text>
                <rect x="122" y="66" width="102" height="24" rx="6" className="fill-slate-100 dark:fill-slate-800 stroke-slate-300 dark:stroke-slate-700" strokeWidth="1" />
                <text x="173" y="82" textAnchor="middle" className="fill-slate-800 dark:fill-slate-200 text-[10px] font-semibold">
                  Email HR + PDF
                </text>
                <rect x="16" y="100" width="208" height="8" rx="3" className="fill-slate-100 dark:fill-slate-800" />
              </svg>
              <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                <span>24h Verified Links</span>
                <span>Gmail Send Ready</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Prominent Automation Status & STOP APPLYING Control Panel */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-2 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2.5 text-xs">
              <span className="font-medium text-slate-500 dark:text-slate-400">Automation Status</span>
              <span aria-hidden="true" className="text-slate-400">·</span>
              <span className={`font-semibold ${stateMeta.colorClass}`}>
                {isRunningWorker ? 'Running pipeline cycle…' : stateMeta.label}
              </span>
              {workerSettings?.stopRequestedAt && currentState === 'stopped' && (
                <>
                  <span aria-hidden="true" className="text-slate-400">·</span>
                  <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    Stopped {formatDateTime(workerSettings.stopRequestedAt)}
                  </span>
                </>
              )}
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {stateMeta.desc}
            </p>
            {workerSettings?.lastError && currentState === 'error' && (
              <p className="text-xs text-red-600 dark:text-red-400">{workerSettings.lastError}</p>
            )}
          </div>

          {/* Primary Action Controls */}
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleStopApplying}
              disabled={isStopping}
              className="inline-flex items-center gap-2 px-5 py-3 text-sm font-bold text-white bg-red-600 hover:bg-red-700 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600"
            >
              {isStopping ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <OctagonAlert className="w-4 h-4" />
              )}
              <span>STOP APPLYING</span>
            </button>

            {!isAutomationActive ? (
              <button
                type="button"
                onClick={handleStartApplying}
                className="inline-flex items-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="w-4 h-4" />
                <span>{currentState === 'paused' ? 'RESUME' : 'START APPLYING'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handlePauseApplying}
                className="inline-flex items-center gap-2 px-4 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Pause className="w-4 h-4" />
                <span>PAUSE</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleRunNow}
              disabled={isRunningWorker}
              className="inline-flex items-center gap-2 px-4 py-3 text-sm font-semibold text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isRunningWorker ? <Loader2 className="w-4 h-4 animate-spin" /> : <Zap className="w-4 h-4" />}
              <span>{isRunningWorker ? 'Running…' : 'RUN NOW'}</span>
            </button>
          </div>
        </div>

        {/* Honest Server & Cloud Scheduling Status Strip */}
        <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <div className="flex items-start sm:items-center gap-2 text-slate-600 dark:text-slate-400">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5 sm:mt-0" />
            <span>
              <strong className="text-slate-900 dark:text-slate-100">
                {cloudConfigured ? 'Google Cloud Scheduler + Server Worker Active' : 'Built-in Server Background Worker Active'}
              </strong>{' '}
              (zero manual secrets required) · Interval:{' '}
              <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                every {workerSettings?.intervalMinutes || 60} min
              </strong>
              {!cloudConfigured && (
                <span className="text-slate-500 dark:text-slate-400">
                  {' '}· Optional GCP Cloud Scheduler script available in DEPLOYMENT.md
                </span>
              )}
            </span>
          </div>
          <div className="flex items-center gap-4 text-slate-500 dark:text-slate-400 font-mono tabular-nums whitespace-nowrap shrink-0">
            <span className="inline-flex items-center gap-1">
              <Clock className="w-3.5 h-3.5" />
              Last run: {formatDateTime(workerSettings?.lastRunAt)}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Next:{' '}
              {isAutomationActive
                ? formatDateTime(systemStatus?.serverSchedule?.nextScheduledRunAt || workerSettings?.nextScheduledRunAt)
                : 'Paused / Stopped'}
            </span>
          </div>
        </div>
      </section>

      {/* Primary KPI Grid (Single Elevation, Tabular Numerals) */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          {
            label: 'Total Jobs Discovered',
            value: stats.totalJobs,
            sub: `${stats.matchingJobs} matched ≥ ${preferences?.minMatchScore ?? 75}%`,
            action: () => setActiveScreen('job-discovery'),
          },
          {
            label: 'Applications Prepared',
            value: stats.prepared,
            sub: `${stats.needingReview} awaiting review/input`,
            action: () => setActiveScreen('application-review'),
          },
          {
            label: 'Applications Submitted',
            value: stats.submitted,
            sub: `${stats.dailyCount} / ${stats.maxDaily} daily limit used`,
            action: () => setActiveScreen('application-tracker'),
          },
          {
            label: 'Interviews Scheduled',
            value: stats.interviews,
            sub: `Est. AI spend $${(workerSettings?.estimatedMonthSpendUsd || 0).toFixed(3)}`,
            action: () => setActiveScreen('interview-tracker'),
          },
        ].map((kpi) => (
          <button
            key={kpi.label}
            type="button"
            onClick={kpi.action}
            className="text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-blue-500/60 rounded-xl p-5 transition-colors cursor-pointer"
          >
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>{kpi.label}</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </div>
            <div className="font-mono text-3xl font-semibold tabular-nums text-slate-900 dark:text-white mt-2">
              {kpi.value}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 mt-1.5">{kpi.sub}</div>
          </button>
        ))}
      </section>

      {/* Recharts Application Performance Analytics */}
      <ApplicationAnalyticsCharts />

      {/* Two-Column Action & Recent Activity Workspace */}
      <div className="grid lg:grid-cols-12 gap-6">
        {/* Applications Needing Review / Action */}
        <section className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-display text-base font-semibold">Applications Ready for Review</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Manual handoff packs and authorized applications ready for your confirmation
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveScreen('application-review')}
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              View all
            </button>
          </div>

          {applications.length === 0 ? (
            <div className="py-10 text-center space-y-3 border-t border-slate-100 dark:border-slate-800">
              <FileWarning className="w-8 h-8 text-slate-400 mx-auto" />
              <div className="text-sm font-medium text-slate-700 dark:text-slate-300">
                No applications prepared yet
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                Click <strong>RUN NOW</strong> above or discover jobs in Job Discovery to score openings and generate tailored application packs.
              </p>
              <button
                type="button"
                onClick={() => setActiveScreen('job-discovery')}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg cursor-pointer"
              >
                Open Job Discovery
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-slate-200 dark:border-slate-800">
              {applications.slice(0, 5).map((app) => (
                <div
                  key={app.id}
                  className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {app.jobTitle}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-1.5">
                      <span>{app.company}</span>
                      <span aria-hidden="true">·</span>
                      <span>{app.sourceName}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{app.matchScore}% match</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span
                      className={`text-xs font-medium ${
                        app.status === 'submitted' || app.status === 'interview_scheduled'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : app.status === 'needs_user_input' || app.status === 'ready_for_review'
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {app.status.replace(/_/g, ' ')}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedApplicationId(app.id);
                        setActiveScreen('application-review');
                      }}
                      className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg whitespace-nowrap cursor-pointer"
                    >
                      Open Pack
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Job Preferences Summary & Recent Worker Executions */}
        <section className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          <div>
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold">Preferences & Recent Activity</h2>
              <button
                type="button"
                onClick={() => setActiveScreen('preferences')}
                className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
              >
                Edit
              </button>
            </div>
            <div className="mt-3 space-y-2 text-xs text-slate-600 dark:text-slate-300">
              <div className="flex justify-between gap-4 py-1.5 border-b border-slate-100 dark:border-slate-800">
                <span className="text-slate-500 dark:text-slate-400">Locations</span>
                <span className="text-right font-medium">
                  {(preferences?.preferredLocations || []).slice(0, 4).join(', ') || 'Not set'}
                </span>
              </div>
              <div className="flex justify-between gap-4 py-1.5 border-b border-slate-100 dark:border-slate-800">
                <span className="text-slate-500 dark:text-slate-400">Target Salary</span>
                <span className="font-mono tabular-nums font-medium">
                  ₹{preferences?.minSalaryLpa ?? 0}–{preferences?.maxSalaryLpa ?? 0} LPA
                </span>
              </div>
              <div className="flex justify-between gap-4 py-1.5 border-b border-slate-100 dark:border-slate-800">
                <span className="text-slate-500 dark:text-slate-400">Authorized Auto-Submit</span>
                <span className="font-medium">
                  {workerSettings?.allowAuthorizedAutoSubmit ? 'Enabled (Authorized Partners Only)' : 'Manual Review Only'}
                </span>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Recent Worker Runs
            </h3>
            {workerLogs.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No worker executions recorded yet. Click RUN NOW to test discovery and matching.
              </p>
            ) : (
              <div className="space-y-2.5">
                {workerLogs.slice(0, 4).map((log) => (
                  <div
                    key={log.id}
                    className="py-2 border-t border-slate-100 dark:border-slate-800 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-slate-900 dark:text-slate-100">
                        {log.trigger === 'stop_signal'
                          ? 'STOP APPLYING Signal'
                          : log.trigger === 'cloud_scheduler'
                            ? 'Cloud Scheduler Run'
                            : 'Manual Run Now'}
                      </span>
                      <span
                        className={`font-mono ${
                          log.status === 'stopped'
                            ? 'text-red-600 dark:text-red-400'
                            : log.status === 'failed'
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                        }`}
                      >
                        {log.status}
                      </span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-400 leading-relaxed">{log.summary}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
