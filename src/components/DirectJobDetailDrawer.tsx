import React from 'react';
import {
  X,
  ExternalLink,
  Mail,
  Bookmark,
  BookmarkCheck,
  Clock,
  MapPin,
  Briefcase,
  Building2,
  CheckCircle2,
  AlertCircle,
  IndianRupee,
} from 'lucide-react';
import type { DirectJobResult } from '../../shared/types.ts';

interface DirectJobDetailDrawerProps {
  job: DirectJobResult | null;
  isSaved: boolean;
  onClose: () => void;
  onToggleSave: (job: DirectJobResult) => void;
  onOpenEmailComposer: (job: DirectJobResult) => void;
}

export function DirectJobDetailDrawer({
  job,
  isSaved,
  onClose,
  onToggleSave,
  onOpenEmailComposer,
}: DirectJobDetailDrawerProps) {
  if (!job) return null;

  const breakdown = job.matchReport?.breakdown;

  return (
    <div className="fixed inset-0 z-50 flex items-end lg:items-stretch lg:justify-end">
      <div
        className="fixed inset-0 bg-slate-950/55 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`${job.title} at ${job.company}`}
        className="relative w-full lg:max-w-2xl max-h-[90vh] lg:max-h-screen bg-white dark:bg-slate-900 border-t lg:border-t-0 lg:border-l border-slate-200 dark:border-slate-800 rounded-t-3xl lg:rounded-none flex flex-col overflow-hidden"
      >
        {/* Mobile grab handle */}
        <div className="lg:hidden flex justify-center pt-3 pb-1 shrink-0">
          <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700" />
        </div>

        {/* Header */}
        <div className="px-5 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-4 shrink-0">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span className="font-medium text-slate-700 dark:text-slate-200">{job.company}</span>
              <span aria-hidden="true">·</span>
              <span>{job.sourceName}</span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  job.freshnessStatus === 'verified_24h'
                    ? 'font-medium text-emerald-700 dark:text-emerald-400'
                    : 'text-amber-700 dark:text-amber-400'
                }
              >
                {job.freshnessStatus === 'verified_24h'
                  ? 'Verified past 24h'
                  : job.freshnessStatus === 'unverified_date'
                    ? 'Posting date unverified'
                    : 'Older than 24h'}
              </span>
            </div>
            <h2 className="font-display text-lg sm:text-xl font-bold text-slate-900 dark:text-white leading-snug">
              {job.title}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close job details"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white shrink-0 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-5 space-y-6">
          {/* Structured Key Metadata */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs border-b border-slate-200 dark:border-slate-800 pb-5">
            <div className="space-y-1">
              <div className="text-slate-500 dark:text-slate-400 flex items-center gap-1">
                <IndianRupee className="w-3.5 h-3.5" />
                <span>Salary</span>
              </div>
              <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {job.salaryRange || 'Not disclosed'}
              </div>
            </div>
            <div className="space-y-1">
              <div className="text-slate-500 dark:text-slate-400 flex items-center gap-1">
                <Briefcase className="w-3.5 h-3.5" />
                <span>Experience</span>
              </div>
              <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {job.experienceRange || 'Not specified'}
              </div>
            </div>
            <div className="space-y-1">
              <div className="text-slate-500 dark:text-slate-400 flex items-center gap-1">
                <MapPin className="w-3.5 h-3.5" />
                <span>Location</span>
              </div>
              <div className="font-medium text-slate-900 dark:text-slate-100">
                {job.location} · {job.workMode}
              </div>
            </div>
            <div className="space-y-1">
              <div className="text-slate-500 dark:text-slate-400 flex items-center gap-1">
                <Clock className="w-3.5 h-3.5" />
                <span>Posted (IST)</span>
              </div>
              <div className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {job.postedAtIst}
              </div>
            </div>
          </div>

          {/* Explainable AI Match Score */}
          <section className="space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                  AI Match Analysis
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 leading-relaxed">
                  {job.matchExplanation || 'Evaluated objectively against your verified resume details.'}
                </p>
              </div>
              <div className="text-right shrink-0">
                <div
                  className={`font-mono text-2xl font-bold tabular-nums ${
                    job.matchScore >= 80
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : job.matchScore >= 65
                        ? 'text-blue-700 dark:text-blue-400'
                        : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  {job.matchScore}%
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Match Score</div>
              </div>
            </div>

            {breakdown && (
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-2.5 text-xs pt-2">
                {[
                  { label: 'Skills', value: breakdown.skillsScore },
                  { label: 'Title', value: breakdown.titleScore },
                  { label: 'Experience', value: breakdown.experienceScore },
                  { label: 'Scope', value: breakdown.responsibilitiesScore },
                  { label: 'Location', value: breakdown.locationScore },
                  { label: 'Salary', value: breakdown.salaryScore },
                ].map((metric) => (
                  <div
                    key={metric.label}
                    className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50"
                  >
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">{metric.label}</div>
                    <div className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-white mt-0.5">
                      {metric.value}%
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="grid sm:grid-cols-2 gap-4 pt-1 text-xs">
              <div className="space-y-1.5">
                <div className="font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Matched Skills ({job.matchedSkills.length})</span>
                </div>
                <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                  {job.matchedSkills.length > 0
                    ? job.matchedSkills.join(' · ')
                    : 'No exact keyword overlap detected yet.'}
                </p>
              </div>

              <div className="space-y-1.5">
                <div className="font-semibold text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5" />
                  <span>Missing Skills ({job.missingSkills.length})</span>
                </div>
                <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                  {job.missingSkills.length > 0
                    ? job.missingSkills.join(' · ')
                    : 'No major missing keywords flagged.'}
                </p>
              </div>
            </div>
          </section>

          {/* HR Contact Status (Zero Guessing) */}
          <section className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Building2 className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                Public HR / Recruiter Contact
              </span>
              {job.hrEmailVerified && (
                <span className="text-emerald-700 dark:text-emerald-400 font-medium">Publicly listed</span>
              )}
            </div>
            {job.hrEmailVerified && job.hrEmail ? (
              <div className="space-y-1">
                <div className="font-mono text-sm font-medium text-slate-900 dark:text-slate-100">
                  {job.hrEmail}
                </div>
                <div className="text-slate-500 dark:text-slate-400">Source: {job.hrEmailSource}</div>
              </div>
            ) : (
              <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                HR email not publicly available. ApplyPilot AI never guesses recruiter addresses — use{' '}
                <strong>Apply Directly</strong> below, or open <strong>Email HR</strong> to draft a ready email if you already have a recruiter contact.
              </p>
            )}
          </section>

          {/* Original & Direct Application Links */}
          <section className="space-y-1.5 text-xs">
            <div className="font-semibold text-slate-900 dark:text-white">Direct Application Link</div>
            <a
              href={job.directApplicationUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-600 dark:text-blue-400 hover:underline break-all inline-flex items-center gap-1"
            >
              <span>{job.directApplicationUrl}</span>
              <ExternalLink className="w-3.5 h-3.5 shrink-0" />
            </a>
          </section>

          {/* Full Job Description */}
          <section className="space-y-2">
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Job Description
            </h3>
            <div className="text-xs sm:text-sm text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
              {job.description}
            </div>
          </section>
        </div>

        {/* Sticky Bottom Action Bar (Thumb-friendly >= 44px hitboxes) */}
        <div className="px-5 sm:px-6 py-4 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center gap-2.5 shrink-0">
          <a
            href={job.directApplicationUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex-1 min-w-[140px] min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap"
          >
            <span>Apply Directly</span>
            <ExternalLink className="w-4 h-4" />
          </a>

          <button
            type="button"
            onClick={() => onOpenEmailComposer(job)}
            className="flex-1 min-w-[125px] min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-semibold text-slate-900 dark:text-white bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <Mail className="w-4 h-4" />
            <span>Email HR</span>
          </button>

          <button
            type="button"
            onClick={() => onToggleSave(job)}
            className={`min-h-[44px] px-4 py-2.5 inline-flex items-center justify-center gap-1.5 text-xs sm:text-sm font-semibold rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
              isSaved
                ? 'border-blue-500 text-blue-700 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/40'
                : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            {isSaved ? <BookmarkCheck className="w-4 h-4" /> : <Bookmark className="w-4 h-4" />}
            <span>{isSaved ? 'Saved' : 'Save Job'}</span>
          </button>
        </div>
      </aside>
    </div>
  );
}
