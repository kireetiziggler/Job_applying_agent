import React, { useMemo, useState } from 'react';
import {
  Search,
  Link2,
  Sparkles,
  ExternalLink,
  FilePlus2,
  Loader2,
  CheckCircle2,
  XCircle,
  ArrowLeft,
  ShieldCheck,
} from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { apiJson } from '../lib/apiClient.ts';
import {
  createApplicationRecord,
  createDeduplicatedNotification,
  createResumeVersion,
  saveDiscoveredJob,
  updateSavedJob,
  updateWorkerSettings,
} from '../lib/firestoreRepo.ts';
import { ESTIMATED_COST_PER_GEMINI_CALL_USD } from '../../shared/constants.ts';
import { isDuplicateJobMatch } from '../../services/applicationPolicy.ts';
import type { DiscoveredJobItem } from '../../integrations/jobConnectors.ts';
import type { MatchReport, SavedJob } from '../../shared/types.ts';

const CAPABILITY_LABEL: Record<string, string> = {
  official_api: 'Official API',
  authorized_partner: 'Authorized Partner (Auto-Submit Eligible)',
  permitted_public_feed: 'Permitted Public Feed (Manual Handoff)',
  manual_handoff: 'Manual Handoff Only',
  disabled: 'Disabled',
};

// ---------------------------------------------------------------------------
// Screen 8: Job Discovery (Permitted Feeds + Manual URL Paste/Import)
// ---------------------------------------------------------------------------

export function JobDiscoveryScreen() {
  const {
    firebaseUser,
    profile,
    preferences,
    activeMasterResume,
    savedJobs,
    workerSettings,
    setSelectedJobId,
    setActiveScreen,
    notify,
  } = useApp();

  const [queryText, setQueryText] = useState(preferences?.primaryRole || 'SDET Playwright Java');
  const [locationText, setLocationText] = useState(preferences?.preferredLocations?.[0] || 'Bengaluru');
  const [discovering, setDiscovering] = useState(false);
  const [scoringJobId, setScoringJobId] = useState<string | null>(null);
  const [connectorNotes, setConnectorNotes] = useState<
    Array<{ connectorId: string; status: string; count: number; note: string }>
  >([]);

  // Manual URL paste state (for LinkedIn, Indeed, Naukri, Instahyre, etc.)
  const [manualUrl, setManualUrl] = useState('');
  const [manualTitle, setManualTitle] = useState('');
  const [manualCompany, setManualCompany] = useState('');
  const [manualLocation, setManualLocation] = useState('Bengaluru, Karnataka');
  const [manualWorkMode, setManualWorkMode] = useState('Hybrid');
  const [manualSalary, setManualSalary] = useState('');
  const [manualDesc, setManualDesc] = useState('');
  const [importingUrl, setImportingUrl] = useState(false);

  const handleDiscover = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setDiscovering(true);
    try {
      const resp = await apiJson<{
        jobs: DiscoveredJobItem[];
        connectorReports: Array<{ connectorId: string; status: string; count: number; note: string }>;
      }>('/api/jobs/discover', {
        method: 'POST',
        body: {
          query: queryText,
          skills: preferences?.requiredSkills || [],
          locations: locationText ? [locationText] : preferences?.preferredLocations || ['Bengaluru'],
          workModes: preferences?.workModes || ['Hybrid', 'Remote'],
          enabledConnectors: workerSettings?.enabledConnectors || [
            'applypilot_sandbox_ats',
            'greenhouse_public',
            'lever_public',
            'remotive_public',
            'jobicy_apac',
          ],
        },
      });

      setConnectorNotes(resp.connectorReports);

      let addedCount = 0;
      let duplicateCount = 0;
      const seenPool: Array<{
        sourceId: string;
        sourceJobId?: string;
        canonicalUrl: string;
        title: string;
        company: string;
        descriptionHash?: string;
      }> = [...savedJobs];

      for (const item of resp.jobs) {
        if (isDuplicateJobMatch(item, seenPool)) {
          duplicateCount++;
          continue;
        }
        await saveDiscoveredJob(firebaseUser.uid, {
          ...item,
          status: 'new',
        });
        seenPool.push(item);
        addedCount++;
      }

      notify(
        'success',
        `Discovered ${resp.jobs.length} listing(s): saved ${addedCount} new job(s), skipped ${duplicateCount} duplicate(s).`
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Discovery failed.');
    } finally {
      setDiscovering(false);
    }
  };

  const handleManualImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setImportingUrl(true);
    try {
      const resp = await apiJson<{ job: DiscoveredJobItem }>('/api/jobs/import-url', {
        method: 'POST',
        body: {
          url: manualUrl,
          title: manualTitle,
          company: manualCompany,
          location: manualLocation,
          workMode: manualWorkMode,
          salaryRange: manualSalary || 'Not disclosed',
          description: manualDesc,
        },
      });

      if (isDuplicateJobMatch(resp.job, savedJobs)) {
        notify('warning', 'This job URL or company/title opening is already saved.');
        return;
      }

      const jobId = await saveDiscoveredJob(firebaseUser.uid, {
        ...resp.job,
        status: 'new',
      });

      setManualUrl('');
      setManualTitle('');
      setManualCompany('');
      setManualDesc('');
      notify(
        'success',
        `Imported from ${resp.job.sourceName} (${CAPABILITY_LABEL[resp.job.sourceCapability]}). Opening Job Details to run AI Match.`
      );
      setSelectedJobId(jobId);
      setActiveScreen('job-details');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to import job URL.');
    } finally {
      setImportingUrl(false);
    }
  };

  const handleEvaluateJob = async (job: SavedJob) => {
    if (!firebaseUser) return;
    setScoringJobId(job.id);
    try {
      const resp = await apiJson<{ matchReport: MatchReport }>('/api/jobs/match', {
        method: 'POST',
        body: {
          job: {
            title: job.title,
            company: job.company,
            location: job.location,
            workMode: job.workMode,
            salaryRange: job.salaryRange,
            experienceRange: job.experienceRange,
            description: job.description,
          },
          profile: profile || {},
          preferences: preferences || {},
          resumeData: activeMasterResume?.extractedData,
        },
      });

      const minScore = preferences?.minMatchScore ?? 75;
      const meets = resp.matchReport.overallScore >= minScore && resp.matchReport.recommendation !== 'reject';

      await updateSavedJob(firebaseUser.uid, job.id, {
        matchScore: resp.matchReport.overallScore,
        matchReport: resp.matchReport,
        status: meets ? 'matched' : 'below_threshold',
      });

      if (workerSettings) {
        await updateWorkerSettings(firebaseUser.uid, {
          estimatedApiCalls: (workerSettings.estimatedApiCalls || 0) + 1,
          estimatedMonthSpendUsd: Number(
            ((workerSettings.estimatedMonthSpendUsd || 0) + ESTIMATED_COST_PER_GEMINI_CALL_USD).toFixed(4)
          ),
        });
      }

      if (meets) {
        await createDeduplicatedNotification(firebaseUser.uid, {
          eventKey: `match_${job.id}`,
          type: 'new_match',
          title: `Matched (${resp.matchReport.overallScore}%): ${job.title}`,
          message: `${job.company} · ${job.location} meets your ${minScore}% threshold.`,
          actionScreen: 'job-details',
          relatedId: job.id,
        });
      }

      notify('success', `AI Match evaluated: ${resp.matchReport.overallScore}% (${resp.matchReport.recommendation.replace('_', ' ')}).`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Match evaluation failed.');
    } finally {
      setScoringJobId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold">Job Discovery</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
          Search permitted public feeds and authorized partner ATS listings, or paste any job URL from LinkedIn, Naukri, Indeed, Instahyre, or Wellfound for compliant manual-handoff preparation.
        </p>
      </div>

      <div className="grid lg:grid-cols-12 gap-6">
        {/* Left: Permitted Feed Search */}
        <form
          onSubmit={handleDiscover}
          className="lg:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
        >
          <div className="space-y-1">
            <h2 className="font-display text-base font-semibold">Search Permitted Indian Job Sources</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Queries enabled official APIs, Greenhouse/Remotive public feeds, and the Authorized Sandbox ATS without unauthorized scraping.
            </p>
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Role or Skill Keywords
              </label>
              <input
                type="text"
                value={queryText}
                onChange={(e) => setQueryText(e.target.value)}
                placeholder="e.g. Senior SDET, React, Java"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Indian City / Remote
              </label>
              <input
                type="text"
                value={locationText}
                onChange={(e) => setLocationText(e.target.value)}
                placeholder="Bengaluru, Hyderabad, Remote"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
          </div>
          <button
            type="submit"
            disabled={discovering}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg cursor-pointer"
          >
            {discovering ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
            {discovering ? 'Searching Permitted Sources…' : 'Discover Matching Jobs'}
          </button>

          {connectorNotes.length > 0 && (
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-1 text-xs text-slate-600 dark:text-slate-400">
              {connectorNotes.map((r) => (
                <div key={r.connectorId} className="flex justify-between gap-2">
                  <span className="font-mono">{r.connectorId}</span>
                  <span>{r.note}</span>
                </div>
              ))}
            </div>
          )}
        </form>

        {/* Right: Paste Restricted Portal URL (LinkedIn / Indeed / Naukri) */}
        <form
          onSubmit={handleManualImport}
          className="lg:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
        >
          <div className="space-y-1">
            <h2 className="font-display text-base font-semibold">Paste Job URL (Manual Handoff Import)</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              For LinkedIn, Naukri, Indeed, Wellfound, or company career pages: paste the URL and description to evaluate fit and prepare a tailored manual pack.
            </p>
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <input
              type="url"
              required
              value={manualUrl}
              onChange={(e) => setManualUrl(e.target.value)}
              placeholder="https://www.linkedin.com/jobs/view/..."
              className="sm:col-span-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
            <input
              type="text"
              required
              value={manualTitle}
              onChange={(e) => setManualTitle(e.target.value)}
              placeholder="Job Title *"
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
            <input
              type="text"
              required
              value={manualCompany}
              onChange={(e) => setManualCompany(e.target.value)}
              placeholder="Company Name *"
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
            <input
              type="text"
              value={manualLocation}
              onChange={(e) => setManualLocation(e.target.value)}
              placeholder="Location (e.g. Bengaluru)"
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
            <input
              type="text"
              value={manualSalary}
              onChange={(e) => setManualSalary(e.target.value)}
              placeholder="Salary Range (optional, e.g. 20-30 LPA)"
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
          <textarea
            rows={3}
            required
            value={manualDesc}
            onChange={(e) => setManualDesc(e.target.value)}
            placeholder="Paste the full job description here for honest AI matching & resume tailoring…"
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
          />
          <button
            type="submit"
            disabled={importingUrl}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-slate-900 dark:text-white border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
          >
            {importingUrl ? <Loader2 className="w-4 h-4 animate-spin" /> : <Link2 className="w-4 h-4" />}
            Import Job for AI Scoring
          </button>
        </form>
      </div>

      {/* Saved / Discovered Jobs Table */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h2 className="font-display text-base font-semibold">
            Discovered & Imported Jobs ({savedJobs.length})
          </h2>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Click Evaluate Match to run Gemini scoring
          </span>
        </div>

        {savedJobs.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
            No jobs discovered yet. Click <strong>Discover Matching Jobs</strong> or paste a job URL above.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {savedJobs.map((job) => (
              <div
                key={job.id}
                className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
              >
                <div className="min-w-0 space-y-1">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedJobId(job.id);
                      setActiveScreen('job-details');
                    }}
                    className="text-left text-sm font-semibold text-slate-900 dark:text-white hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer"
                  >
                    {job.title}
                  </button>
                  <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-slate-700 dark:text-slate-300">{job.company}</span>
                    <span aria-hidden="true">·</span>
                    <span>{job.location}</span>
                    <span aria-hidden="true">·</span>
                    <span>{job.workMode}</span>
                    <span aria-hidden="true">·</span>
                    <span>{job.sourceName}</span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={
                        job.sourceCapability === 'authorized_partner' || job.sourceCapability === 'official_api'
                          ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                          : 'text-slate-500 dark:text-slate-400'
                      }
                    >
                      {job.sourceCapability === 'authorized_partner'
                        ? 'Authorized Auto-Submit Eligible'
                        : 'Manual Handoff'}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 shrink-0">
                  {job.matchScore !== undefined ? (
                    <span
                      className={`font-mono text-sm font-semibold tabular-nums ${
                        job.matchScore >= (preferences?.minMatchScore ?? 75)
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {job.matchScore}% match
                    </span>
                  ) : (
                    <span className="text-xs text-slate-400">Not scored</span>
                  )}

                  <button
                    type="button"
                    onClick={() => handleEvaluateJob(job)}
                    disabled={scoringJobId === job.id}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-600 dark:text-blue-400 border border-blue-200 dark:border-blue-900 hover:bg-blue-50 dark:hover:bg-blue-950/40 rounded-lg whitespace-nowrap cursor-pointer"
                  >
                    {scoringJobId === job.id ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    {job.matchScore !== undefined ? 'Re-score' : 'Evaluate Match'}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setSelectedJobId(job.id);
                      setActiveScreen('job-details');
                    }}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 rounded-lg whitespace-nowrap cursor-pointer"
                  >
                    Inspect Details
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Screen 9: Recommended Jobs (Strictly Filtered by User Min Match Score)
// ---------------------------------------------------------------------------

export function RecommendedJobsScreen() {
  const { savedJobs, preferences, setSelectedJobId, setActiveScreen } = useApp();
  const minScore = preferences?.minMatchScore ?? 75;

  const recommended = useMemo(() => {
    return savedJobs
      .filter((j) => (j.matchScore ?? 0) >= minScore && j.matchReport?.recommendation !== 'reject')
      .sort((a, b) => (b.matchScore ?? 0) - (a.matchScore ?? 0));
  }, [minScore, savedJobs]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold">Recommended Jobs</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
            Only jobs scoring at or above your configured <span className="font-mono tabular-nums font-semibold">{minScore}%</span> matching floor appear here. Low-fit openings are never pushed to inflate counts.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setActiveScreen('job-discovery')}
          className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
        >
          Discover More Jobs
        </button>
      </div>

      {recommended.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-12 text-center space-y-3">
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
            No jobs currently meet your {minScore}% matching threshold.
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Go to Job Discovery to scan permitted feeds or paste a job URL and run AI Match evaluation.
          </p>
        </div>
      ) : (
        <div className="grid md:grid-cols-2 gap-4">
          {recommended.map((job) => (
            <div
              key={job.id}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col justify-between gap-4"
            >
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white leading-snug">
                    {job.title}
                  </h2>
                  <span className="font-mono text-base font-bold tabular-nums text-emerald-700 dark:text-emerald-400 shrink-0">
                    {job.matchScore}%
                  </span>
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {job.company} · {job.location} · {job.workMode} · {job.salaryRange}
                </div>
                {job.matchReport && (
                  <div className="pt-2 space-y-1.5 text-xs text-slate-600 dark:text-slate-300">
                    <div>
                      <span className="font-medium text-slate-900 dark:text-slate-100">Matched skills: </span>
                      {job.matchReport.matchedSkills.slice(0, 6).join(', ') || 'None specified'}
                    </div>
                    {job.matchReport.reasonsToRecommend[0] && (
                      <p className="text-slate-500 dark:text-slate-400 line-clamp-2">
                        {job.matchReport.reasonsToRecommend[0]}
                      </p>
                    )}
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                <span className="text-xs text-slate-500 dark:text-slate-400">{job.sourceName}</span>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedJobId(job.id);
                    setActiveScreen('job-details');
                  }}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg whitespace-nowrap cursor-pointer"
                >
                  Open Match Report & Prepare
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Screen 10: Job Details (Full AI Match Breakdown + Prepare Application Pack)
// ---------------------------------------------------------------------------

export function JobDetailsScreen() {
  const {
    firebaseUser,
    savedJobs,
    selectedJobId,
    profile,
    preferences,
    resumes,
    activeMasterResume,
    questionBank,
    applications,
    workerSettings,
    setActiveScreen,
    setSelectedApplicationId,
    notify,
  } = useApp();

  const [scoring, setScoring] = useState(false);
  const [preparing, setPreparing] = useState(false);

  const job = useMemo(
    () => savedJobs.find((j) => j.id === selectedJobId) || savedJobs[0] || null,
    [savedJobs, selectedJobId]
  );

  if (!job) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center space-y-3">
        <p className="text-sm text-slate-600 dark:text-slate-300">No job selected.</p>
        <button
          type="button"
          onClick={() => setActiveScreen('job-discovery')}
          className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 rounded-lg cursor-pointer"
        >
          Go to Job Discovery
        </button>
      </div>
    );
  }

  const existingApp = applications.find((a) => a.jobId === job.id || a.jobUrl === job.canonicalUrl);

  const handleRunMatch = async () => {
    if (!firebaseUser) return;
    setScoring(true);
    try {
      const resp = await apiJson<{ matchReport: MatchReport }>('/api/jobs/match', {
        method: 'POST',
        body: {
          job: {
            title: job.title,
            company: job.company,
            location: job.location,
            workMode: job.workMode,
            salaryRange: job.salaryRange,
            experienceRange: job.experienceRange,
            description: job.description,
          },
          profile: profile || {},
          preferences: preferences || {},
          resumeData: activeMasterResume?.extractedData,
        },
      });
      const minScore = preferences?.minMatchScore ?? 75;
      const meets = resp.matchReport.overallScore >= minScore && resp.matchReport.recommendation !== 'reject';
      await updateSavedJob(firebaseUser.uid, job.id, {
        matchScore: resp.matchReport.overallScore,
        matchReport: resp.matchReport,
        status: meets ? 'matched' : 'below_threshold',
      });
      notify('success', `Match report updated: ${resp.matchReport.overallScore}%.`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Match evaluation failed.');
    } finally {
      setScoring(false);
    }
  };

  const handlePreparePack = async () => {
    if (!firebaseUser) return;
    if (existingApp) {
      setSelectedApplicationId(existingApp.id);
      setActiveScreen('application-review');
      return;
    }

    setPreparing(true);
    try {
      const resp = await apiJson<{
        idempotencyKey: string;
        submissionMode: 'authorized_auto' | 'manual_handoff';
        status: 'ready_for_review' | 'needs_user_input';
        tailoredResumeMarkdown: string;
        coverLetter: string;
        generatedAnswers: Array<{
          question: string;
          answer: string;
          status: 'verified' | 'needs_user_input';
          sourceQuestionId?: string;
        }>;
        missingFields: string[];
        checklist: Array<{ id: string; label: string; completed: boolean; required: boolean }>;
      }>('/api/applications/prepare', {
        method: 'POST',
        body: {
          job: {
            id: job.id,
            title: job.title,
            company: job.company,
            location: job.location,
            sourceId: job.sourceId,
            sourceName: job.sourceName,
            sourceCapability: job.sourceCapability,
            canonicalUrl: job.canonicalUrl,
            description: job.description,
            matchScore: job.matchScore ?? 75,
          },
          profile: profile || {},
          preferences: preferences || {},
          resumeData: activeMasterResume?.extractedData,
          approvedQuestions: questionBank.map((q) => ({
            id: q.id,
            question: q.question,
            answer: q.answer || '',
            status: q.status,
          })),
        },
      });

      // Store tailored resume separately in Resume Version History
      const nextVer = Math.max(0, ...resumes.map((r) => r.versionNumber || 0)) + 1;
      const tailoredResumeId = await createResumeVersion(firebaseUser.uid, {
        fileName: `tailored_${job.company.replace(/[^a-zA-Z0-9]/g, '_')}.md`,
        fileType: 'text/markdown',
        fileSizeBytes: resp.tailoredResumeMarkdown.length,
        versionNumber: nextVer,
        label: `Tailored v${nextVer}: ${job.title} @ ${job.company}`,
        isMaster: false,
        isActive: false,
        targetJobId: job.id,
        tailoredMarkdown: resp.tailoredResumeMarkdown,
        userVerified: true,
      });

      const appId = await createApplicationRecord(firebaseUser.uid, {
        jobId: job.id,
        jobTitle: job.title,
        company: job.company,
        location: job.location,
        sourceId: job.sourceId,
        sourceName: job.sourceName,
        sourceCapability: job.sourceCapability,
        jobUrl: job.canonicalUrl,
        idempotencyKey: resp.idempotencyKey,
        matchScore: job.matchScore ?? 75,
        resumeId: tailoredResumeId,
        resumeVersionLabel: `Tailored v${nextVer}: ${job.company}`,
        tailoredResumeMarkdown: resp.tailoredResumeMarkdown,
        coverLetter: resp.coverLetter,
        generatedAnswers: resp.generatedAnswers,
        missingFields: resp.missingFields,
        checklist: resp.checklist,
        status: resp.status,
        submissionMode: resp.submissionMode,
      });

      await updateSavedJob(firebaseUser.uid, job.id, { status: 'preparing' });

      if (workerSettings) {
        await updateWorkerSettings(firebaseUser.uid, {
          estimatedApiCalls: (workerSettings.estimatedApiCalls || 0) + 1,
          estimatedMonthSpendUsd: Number(
            ((workerSettings.estimatedMonthSpendUsd || 0) + ESTIMATED_COST_PER_GEMINI_CALL_USD).toFixed(4)
          ),
        });
      }

      await createDeduplicatedNotification(firebaseUser.uid, {
        eventKey: `prep_${appId}`,
        type: resp.status === 'needs_user_input' ? 'needs_action' : 'app_prepared',
        title: `Application Pack Prepared: ${job.title}`,
        message: `${job.company} (${resp.submissionMode === 'authorized_auto' ? 'Authorized Partner' : 'Manual Handoff'}) is ready for your review.`,
        actionScreen: 'application-review',
        relatedId: appId,
      });

      notify('success', 'Tailored resume, cover letter, and answer pack created without fabricating any details.');
      setSelectedApplicationId(appId);
      setActiveScreen('application-review');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to prepare application pack.');
    } finally {
      setPreparing(false);
    }
  };

  const report = job.matchReport;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <button
          type="button"
          onClick={() => setActiveScreen('job-discovery')}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Job Discovery
        </button>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleRunMatch}
            disabled={scoring}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
          >
            {scoring ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            {report ? 'Re-evaluate Match' : 'Run AI Match Evaluation'}
          </button>
          <button
            type="button"
            onClick={handlePreparePack}
            disabled={preparing}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg cursor-pointer"
          >
            {preparing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FilePlus2 className="w-3.5 h-3.5" />}
            {existingApp
              ? 'Open Prepared Application Pack'
              : preparing
                ? 'Tailoring Resume & Answers…'
                : 'Prepare Tailored Application Pack'}
          </button>
        </div>
      </div>

      {/* Header Summary */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold">{job.title}</h1>
            <div className="text-sm text-slate-600 dark:text-slate-400 mt-1 flex flex-wrap items-center gap-2">
              <span className="font-medium text-slate-900 dark:text-slate-100">{job.company}</span>
              <span aria-hidden="true">·</span>
              <span>{job.location}</span>
              <span aria-hidden="true">·</span>
              <span>{job.workMode}</span>
              <span aria-hidden="true">·</span>
              <span>{job.salaryRange}</span>
              <span aria-hidden="true">·</span>
              <span>{job.experienceRange}</span>
            </div>
          </div>
          {report && (
            <div className="text-right shrink-0">
              <div className="font-mono text-3xl font-bold tabular-nums text-blue-600 dark:text-blue-400">
                {report.overallScore}%
              </div>
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                {report.recommendation.replace(/_/g, ' ')}
              </div>
            </div>
          )}
        </div>

        <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
            <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            <span>
              Source: <strong>{job.sourceName}</strong> · {CAPABILITY_LABEL[job.sourceCapability]}
            </span>
          </div>
          {job.canonicalUrl.startsWith('http') && !job.canonicalUrl.includes('.local') && (
            <a
              href={job.canonicalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline font-medium"
            >
              Open Official Posting
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </div>
      </section>

      {/* AI Match Report */}
      {report && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-6">
          <h2 className="font-display text-base font-semibold">AI Matching Report</h2>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              { label: 'Skills', val: report.breakdown.skillsScore },
              { label: 'Experience', val: report.breakdown.experienceScore },
              { label: 'Title Fit', val: report.breakdown.titleScore },
              { label: 'Responsibilities', val: report.breakdown.responsibilitiesScore },
              { label: 'Location', val: report.breakdown.locationScore },
              { label: 'Salary', val: report.breakdown.salaryScore },
            ].map((b) => (
              <div
                key={b.label}
                className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
              >
                <div className="text-xs text-slate-500 dark:text-slate-400">{b.label}</div>
                <div className="font-mono text-lg font-semibold tabular-nums mt-1">{b.val}%</div>
              </div>
            ))}
          </div>

          <div className="grid md:grid-cols-2 gap-6 text-sm">
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" />
                Matched Skills ({report.matchedSkills.length})
              </h3>
              <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                {report.matchedSkills.join(' · ') || 'None detected'}
              </p>
              <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200 pt-2">
                Reasons to Recommend
              </h3>
              <ul className="list-disc pl-5 text-xs text-slate-600 dark:text-slate-300 space-y-1">
                {report.reasonsToRecommend.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </div>

            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
                <XCircle className="w-4 h-4" />
                Missing Skills ({report.missingSkills.length})
              </h3>
              <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                {report.missingSkills.join(' · ') || 'No major gaps'}
              </p>
              <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200 pt-2">
                Risks / Reasons to Reject
              </h3>
              <ul className="list-disc pl-5 text-xs text-slate-600 dark:text-slate-300 space-y-1">
                {report.reasonsToReject.length > 0 ? (
                  report.reasonsToReject.map((r, i) => <li key={i}>{r}</li>)
                ) : (
                  <li>No major disqualifying factors identified.</li>
                )}
              </ul>
            </div>
          </div>

          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-4 border-t border-slate-200 dark:border-slate-800 text-xs">
            <div>
              <div className="text-slate-500 dark:text-slate-400">Relevant Experience</div>
              <div className="mt-1 text-slate-800 dark:text-slate-200">{report.relevantExperience}</div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Experience Gap</div>
              <div className="mt-1 text-slate-800 dark:text-slate-200">{report.experienceGap}</div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Salary Compatibility</div>
              <div className="mt-1 text-slate-800 dark:text-slate-200">{report.salaryCompatibility}</div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Location Compatibility</div>
              <div className="mt-1 text-slate-800 dark:text-slate-200">{report.locationCompatibility}</div>
            </div>
          </div>
        </section>
      )}

      {/* Full Job Description */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
        <h2 className="font-display text-base font-semibold">Job Description</h2>
        <div className="text-sm text-slate-700 dark:text-slate-300 whitespace-pre-wrap leading-relaxed max-h-[420px] overflow-y-auto">
          {job.description}
        </div>
      </section>
    </div>
  );
}
