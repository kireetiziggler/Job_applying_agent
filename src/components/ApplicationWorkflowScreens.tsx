import React, { useEffect, useMemo, useState } from 'react';
import {
  Copy,
  Check,
  ExternalLink,
  Send,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Calendar,
  Search,
  Save,
} from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { apiJson } from '../lib/apiClient.ts';
import {
  addQuestionBankItem,
  createDeduplicatedNotification,
  recordApplicationSubmission,
  updateApplicationContent,
  updateApplicationInterview,
  updateSavedJob,
  updateWorkerSettings,
} from '../lib/firestoreRepo.ts';
import type { ApplicationRecord, ApplicationStatus, GeneratedAnswerItem } from '../../shared/types.ts';

const ALL_STATUSES: ApplicationStatus[] = [
  'new',
  'matched',
  'preparing',
  'ready_for_review',
  'needs_user_input',
  'submitted',
  'submission_failed',
  'skipped',
  'rejected',
  'interview_scheduled',
  'offer_received',
];

function statusTone(status: ApplicationStatus): string {
  switch (status) {
    case 'submitted':
    case 'interview_scheduled':
    case 'offer_received':
      return 'text-emerald-700 dark:text-emerald-400';
    case 'needs_user_input':
    case 'ready_for_review':
    case 'preparing':
      return 'text-amber-700 dark:text-amber-400';
    case 'submission_failed':
    case 'rejected':
      return 'text-red-700 dark:text-red-400';
    default:
      return 'text-slate-600 dark:text-slate-400';
  }
}

// ---------------------------------------------------------------------------
// Screen 11: Application Review (Manual Handoff Pack & Authorized Auto-Submit)
// ---------------------------------------------------------------------------

export function ApplicationReviewScreen() {
  const {
    firebaseUser,
    applications,
    selectedApplicationId,
    setSelectedApplicationId,
    profile,
    preferences,
    workerSettings,
    setActiveScreen,
    notify,
  } = useApp();

  const activeApp = useMemo(
    () =>
      applications.find((a) => a.id === selectedApplicationId) ||
      applications.find((a) => ['ready_for_review', 'needs_user_input'].includes(a.status)) ||
      applications[0] ||
      null,
    [applications, selectedApplicationId]
  );

  const [resumeDraft, setResumeDraft] = useState('');
  const [coverDraft, setCoverDraft] = useState('');
  const [answersDraft, setAnswersDraft] = useState<GeneratedAnswerItem[]>([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (activeApp) {
      setResumeDraft(activeApp.tailoredResumeMarkdown || '');
      setCoverDraft(activeApp.coverLetter || '');
      setAnswersDraft(activeApp.generatedAnswers || []);
    }
  }, [activeApp]);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
      notify('info', 'Copied to clipboard.');
    } catch {
      notify('error', 'Clipboard access denied by browser.');
    }
  };

  const handleSavePackEdits = async () => {
    if (!firebaseUser || !activeApp) return;
    if (activeApp.status === 'archived') {
      notify('warning', 'Archived applications are locked and cannot be modified.');
      return;
    }
    setSaving(true);
    try {
      const updatedAnswers = answersDraft.map((a) => ({
        ...a,
        status: a.answer.trim() ? ('verified' as const) : ('needs_user_input' as const),
      }));
      const remainingMissing = updatedAnswers
        .filter((a) => a.status === 'needs_user_input')
        .map((a) => a.question);

      await updateApplicationContent(firebaseUser.uid, activeApp.id, {
        tailoredResumeMarkdown: resumeDraft,
        coverLetter: coverDraft,
        generatedAnswers: updatedAnswers,
        missingFields: remainingMissing,
        status:
          activeApp.status === 'submitted'
            ? 'submitted'
            : remainingMissing.length > 0
              ? 'needs_user_input'
              : 'ready_for_review',
      });
      notify('success', 'Application pack edits saved.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save edits.');
    } finally {
      setSaving(false);
    }
  };

  const handleLearnAnswerToBank = async (item: GeneratedAnswerItem) => {
    if (!firebaseUser || !item.answer.trim()) return;
    try {
      await addQuestionBankItem(firebaseUser.uid, {
        question: item.question,
        answer: item.answer.trim(),
        category: 'Custom',
        contextTag: activeApp?.company || 'Learned',
        status: 'approved',
        aiGenerated: false,
      });
      notify('success', 'Saved answer into your permanent Question Bank for future applications.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not save to Question Bank.');
    }
  };

  const handleMarkSubmittedManually = async () => {
    if (!firebaseUser || !activeApp) return;
    if (activeApp.status === 'archived') {
      notify('warning', 'Archived applications cannot be modified.');
      return;
    }
    try {
      const submittedAt = new Date().toISOString();
      await recordApplicationSubmission(firebaseUser.uid, activeApp.id, {
        status: 'submitted',
        confirmationId: `MANUAL-${Date.now().toString(36).toUpperCase()}`,
        submittedAt,
        checklist: (activeApp.checklist || []).map((c) => ({ ...c, completed: true })),
      });
      await updateSavedJob(firebaseUser.uid, activeApp.jobId, { status: 'applied' }).catch(() => {});
      notify('success', 'Marked as manually submitted in your Application Tracker.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to mark submitted.');
    }
  };

  const handleAuthorizedSubmit = async () => {
    if (!firebaseUser || !activeApp || !workerSettings) return;
    setSubmitting(true);
    try {
      const today = new Date().toISOString().slice(0, 10);
      const dailyCount =
        workerSettings.dailyAppliedDate === today ? workerSettings.dailyAppliedCount || 0 : 0;

      const resp = await apiJson<{
        success: boolean;
        confirmationId: string;
        submittedAt: string;
        duplicatePrevented?: boolean;
      }>('/api/applications/submit-authorized', {
        method: 'POST',
        body: {
          jobId: activeApp.jobId,
          sourceId: activeApp.sourceId,
          sourceCapability: activeApp.sourceCapability,
          idempotencyKey: activeApp.idempotencyKey,
          matchScore: activeApp.matchScore,
          minMatchScore: preferences?.minMatchScore ?? 75,
          dailyAppliedCount: dailyCount,
          maxDailyApplications: preferences?.maxDailyApplications ?? 10,
          autoApplyEnabled: workerSettings.autoApplyEnabled,
          allowAuthorizedAutoSubmit: workerSettings.allowAuthorizedAutoSubmit,
          candidateName: profile?.fullName || '',
          candidateEmail: profile?.email || firebaseUser.email || '',
          candidatePhone: profile?.mobile || '',
          tailoredResumeMarkdown: resumeDraft,
          coverLetter: coverDraft,
          generatedAnswers: answersDraft.map((a) => ({
            question: a.question,
            answer: a.answer,
            status: a.answer.trim() ? 'verified' : 'needs_user_input',
          })),
          missingFields: answersDraft.filter((a) => !a.answer.trim()).map((a) => a.question),
        },
      });

      await recordApplicationSubmission(firebaseUser.uid, activeApp.id, {
        status: 'submitted',
        confirmationId: resp.confirmationId,
        submittedAt: resp.submittedAt,
        checklist: (activeApp.checklist || []).map((c) => ({ ...c, completed: true })),
      });

      await updateWorkerSettings(firebaseUser.uid, {
        dailyAppliedCount: dailyCount + (resp.duplicatePrevented ? 0 : 1),
        dailyAppliedDate: today,
      });

      await createDeduplicatedNotification(firebaseUser.uid, {
        eventKey: `sub_${activeApp.idempotencyKey}`,
        type: 'app_submitted',
        title: `Authorized Submission Confirmed: ${activeApp.jobTitle}`,
        message: `${activeApp.company} returned confirmation ${resp.confirmationId}.`,
        actionScreen: 'application-tracker',
        relatedId: activeApp.id,
      });

      notify(
        'success',
        resp.duplicatePrevented
          ? `Idempotency guard: already submitted (${resp.confirmationId}).`
          : `Submitted via authorized connector! Confirmation ID: ${resp.confirmationId}`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Authorized submission blocked.';
      notify('error', msg);
    } finally {
      setSubmitting(false);
    }
  };

  if (!activeApp) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-12 text-center space-y-3">
        <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
          No application packs prepared yet.
        </p>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Select a matching job in Job Discovery or click RUN NOW on the Dashboard to generate your first application pack.
        </p>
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

  const copyFullPack = () => {
    const fullText = [
      `=== APPLICATION PACK: ${activeApp.jobTitle} @ ${activeApp.company} ===`,
      `Source: ${activeApp.sourceName}`,
      `URL: ${activeApp.jobUrl}`,
      '',
      '--- SCREENING ANSWERS ---',
      ...answersDraft.map((a, i) => `Q${i + 1}: ${a.question}\nA: ${a.answer || '[NEEDS USER INPUT]'}`),
      '',
      '--- COVER LETTER ---',
      coverDraft,
      '',
      '--- TAILORED RESUME ---',
      resumeDraft,
    ].join('\n');
    void copyText('full_pack', fullText);
  };

  const canUseAuthorizedConnector =
    activeApp.sourceCapability === 'authorized_partner' || activeApp.sourceCapability === 'official_api';
  const unresolvedCount = answersDraft.filter((a) => !a.answer.trim()).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold">Application Review</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
            Inspect tailored resume, cover letter, screening answers, and compliance handoff before submission.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={activeApp.id}
            onChange={(e) => setSelectedApplicationId(e.target.value)}
            className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs max-w-xs"
          >
            {applications.map((a) => (
              <option key={a.id} value={a.id}>
                {a.jobTitle} — {a.company} ({a.status.replace(/_/g, ' ')})
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Action & Compliance Bar */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-display text-lg font-bold">
              {activeApp.jobTitle} — {activeApp.company}
            </h2>
            <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-2">
              <span>{activeApp.sourceName}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{activeApp.matchScore}% match</span>
              <span aria-hidden="true">·</span>
              <span className={`font-semibold ${statusTone(activeApp.status)}`}>
                {activeApp.status.replace(/_/g, ' ')}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-[11px]">{(activeApp.idempotencyKey || '').slice(0, 26)}…</span>
            </div>
            {activeApp.confirmationId && (
              <div className="text-xs text-emerald-700 dark:text-emerald-400 font-medium pt-1">
                Confirmed Receipt ID: <span className="font-mono">{activeApp.confirmationId}</span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleSavePackEdits}
              disabled={saving || activeApp.status === 'archived'}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 rounded-lg cursor-pointer"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              Save Edits
            </button>
            <button
              type="button"
              onClick={copyFullPack}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
            >
              {copiedKey === 'full_pack' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              Copy Full Answer Pack
            </button>

            {canUseAuthorizedConnector && activeApp.status !== 'submitted' && activeApp.status !== 'archived' && (
              <button
                type="button"
                onClick={handleAuthorizedSubmit}
                disabled={submitting}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 rounded-lg cursor-pointer"
              >
                {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                Submit via Authorized Partner
              </button>
            )}

            {(activeApp.jobUrl || '').startsWith('http') && !(activeApp.jobUrl || '').includes('.local') && (
              <a
                href={activeApp.jobUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
              >
                Open Official Job URL
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}

            {activeApp.status !== 'submitted' && activeApp.status !== 'archived' && (
              <button
                type="button"
                onClick={handleMarkSubmittedManually}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-900 dark:text-white bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Mark Submitted Manually
              </button>
            )}
          </div>
        </div>

        {/* Checklist & Missing Warning */}
        {unresolvedCount > 0 && (
          <div className="p-3.5 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              <strong>{unresolvedCount} screening question(s) marked NEEDS USER INPUT.</strong> Automated submission is blocked until you provide truthful answers below.
            </span>
          </div>
        )}

        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-2">
          {(activeApp.checklist || []).map((c) => (
            <div
              key={c.id}
              className="flex items-start gap-2 text-xs p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
            >
              <CheckCircle2
                className={`w-4 h-4 shrink-0 mt-0.5 ${
                  c.completed ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'
                }`}
              />
              <span className="text-slate-700 dark:text-slate-300">{c.label}</span>
            </div>
          ))}
        </div>
      </section>

      {/* Screening Answers with Individual Copy Buttons */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <h3 className="font-display text-base font-semibold">Prepared Application Answers</h3>
        <div className="divide-y divide-slate-200 dark:divide-slate-800">
          {answersDraft.map((ans, idx) => (
            <div key={idx} className="py-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-medium">
                  {idx + 1}. {ans.question}
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <span
                    className={
                      ans.answer.trim()
                        ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                        : 'text-amber-700 dark:text-amber-400 font-semibold'
                    }
                  >
                    {ans.answer.trim() ? 'Verified' : 'NEEDS USER INPUT'}
                  </span>
                  <button
                    type="button"
                    onClick={() => copyText(`ans_${idx}`, ans.answer)}
                    disabled={!ans.answer.trim()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                  >
                    {copiedKey === `ans_${idx}` ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                    Copy
                  </button>
                  <button
                    type="button"
                    onClick={() => handleLearnAnswerToBank(ans)}
                    disabled={!ans.answer.trim()}
                    className="text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-40 cursor-pointer"
                  >
                    Save to Question Bank
                  </button>
                </div>
              </div>
              <textarea
                rows={2}
                value={ans.answer}
                onChange={(e) => {
                  const next = [...answersDraft];
                  next[idx] = {
                    ...next[idx],
                    answer: e.target.value,
                    status: e.target.value.trim() ? 'verified' : 'needs_user_input',
                  };
                  setAnswersDraft(next);
                }}
                placeholder="NEEDS USER INPUT — enter your honest answer here…"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
          ))}
        </div>
      </section>

      {/* Tailored Resume & Cover Letter Side-by-Side */}
      <div className="grid lg:grid-cols-2 gap-6">
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-sm font-semibold">
              Tailored Resume ({activeApp.resumeVersionLabel})
            </h3>
            <button
              type="button"
              onClick={() => copyText('resume', resumeDraft)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-slate-300 dark:border-slate-700 rounded-md cursor-pointer"
            >
              {copiedKey === 'resume' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
              Copy
            </button>
          </div>
          <textarea
            rows={18}
            value={resumeDraft}
            onChange={(e) => setResumeDraft(e.target.value)}
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-3 text-xs font-mono leading-relaxed"
          />
        </section>

        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-sm font-semibold">Personalized Cover Letter</h3>
            <button
              type="button"
              onClick={() => copyText('cover', coverDraft)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-slate-300 dark:border-slate-700 rounded-md cursor-pointer"
            >
              {copiedKey === 'cover' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
              Copy
            </button>
          </div>
          <textarea
            rows={18}
            value={coverDraft}
            onChange={(e) => setCoverDraft(e.target.value)}
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-3 text-sm leading-relaxed"
          />
        </section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Screen 12: Application Tracker
// ---------------------------------------------------------------------------

export function ApplicationTrackerScreen() {
  const { firebaseUser, applications, setSelectedApplicationId, setActiveScreen, notify } = useApp();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');

  const filtered = useMemo(() => {
    return applications.filter((a) => {
      if (statusFilter !== 'all' && a.status !== statusFilter) return false;
      if (search.trim()) {
        const s = search.toLowerCase();
        return (
          a.jobTitle.toLowerCase().includes(s) ||
          a.company.toLowerCase().includes(s) ||
          a.sourceName.toLowerCase().includes(s)
        );
      }
      return true;
    });
  }, [applications, search, statusFilter]);

  const handleStatusChange = async (app: ApplicationRecord, nextStatus: ApplicationStatus) => {
    if (!firebaseUser) return;
    if (app.status === 'archived') {
      notify('warning', 'Archived applications are locked and cannot change status.');
      return;
    }
    try {
      await updateApplicationInterview(firebaseUser.uid, app.id, { status: nextStatus });
      if (nextStatus === 'interview_scheduled') {
        await createDeduplicatedNotification(firebaseUser.uid, {
          eventKey: `interview_${app.id}`,
          type: 'interview',
          title: `Interview Scheduled: ${app.jobTitle}`,
          message: `Track interview rounds and notes for ${app.company} in Interview Tracker.`,
          actionScreen: 'interview-tracker',
          relatedId: app.id,
        });
      }
      notify('success', `Status updated to ${nextStatus.replace(/_/g, ' ')}.`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Status update failed.');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold">Application Tracker</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
          Full persistent audit history of every prepared, manual-handoff, and authorized-submitted application across sessions.
        </p>
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by role, company, or portal…"
            className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
        >
          <option value="all">All Statuses ({applications.length})</option>
          {ALL_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s.replace(/_/g, ' ')}
            </option>
          ))}
        </select>
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">No applications match your filter.</div>
        ) : (
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                <th className="py-3 px-4 font-medium">Role & Company</th>
                <th className="py-3 px-4 font-medium">Source & Mode</th>
                <th className="py-3 px-4 font-medium text-right">Match</th>
                <th className="py-3 px-4 font-medium">Status</th>
                <th className="py-3 px-4 font-medium">Confirmation</th>
                <th className="py-3 px-4 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {filtered.map((app) => (
                <tr key={app.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                  <td className="py-3.5 px-4">
                    <div className="font-semibold text-slate-900 dark:text-white">{app.jobTitle}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {app.company} · {app.location}
                    </div>
                  </td>
                  <td className="py-3.5 px-4 text-xs">
                    <div className="text-slate-800 dark:text-slate-200">{app.sourceName}</div>
                    <div className="text-slate-500 dark:text-slate-400">
                      {app.submissionMode === 'authorized_auto' ? 'Authorized Partner' : 'Manual Handoff'}
                    </div>
                  </td>
                  <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold">
                    {app.matchScore}%
                  </td>
                  <td className="py-3.5 px-4">
                    <select
                      value={app.status}
                      onChange={(e) => handleStatusChange(app, e.target.value as ApplicationStatus)}
                      className={`text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 ${statusTone(app.status)}`}
                    >
                      {ALL_STATUSES.map((s) => (
                        <option key={s} value={s}>
                          {s.replace(/_/g, ' ')}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="py-3.5 px-4 text-xs font-mono text-slate-500 dark:text-slate-400">
                    {app.confirmationId || 'Pending'}
                  </td>
                  <td className="py-3.5 px-4 text-right">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedApplicationId(app.id);
                        setActiveScreen('application-review');
                      }}
                      className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap cursor-pointer"
                    >
                      Review Pack
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Screen 13: Interview Tracker
// ---------------------------------------------------------------------------

export function InterviewTrackerScreen() {
  const { firebaseUser, applications, notify } = useApp();
  const [notesMap, setNotesMap] = useState<
    Record<string, { date: string; round: string; notes: string; offer: string }>
  >({});

  const candidates = useMemo(
    () =>
      applications.filter((a) =>
        ['submitted', 'interview_scheduled', 'offer_received'].includes(a.status)
      ),
    [applications]
  );

  const handleSaveInterview = async (app: ApplicationRecord, markOffer = false) => {
    if (!firebaseUser) return;
    const entry = notesMap[app.id] || {
      date: app.interviewDate || '',
      round: app.interviewRound || '',
      notes: app.interviewNotes || '',
      offer: app.offerDetails || '',
    };
    try {
      await updateApplicationInterview(firebaseUser.uid, app.id, {
        status: markOffer ? 'offer_received' : 'interview_scheduled',
        interviewDate: entry.date,
        interviewRound: entry.round,
        interviewNotes: entry.notes,
        offerDetails: entry.offer,
      });
      notify('success', markOffer ? 'Offer recorded in tracker!' : 'Interview details saved.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to update interview tracker.');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold">Interview Tracker</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
          Track scheduled interview rounds, technical prep notes, and received offers for submitted applications.
        </p>
      </div>

      {candidates.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-12 text-center space-y-2">
          <Calendar className="w-8 h-8 text-slate-400 mx-auto" />
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
            No submitted applications or interviews yet
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Once you submit an application (authorized or manual), it appears here so you can log interview rounds and offers.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {candidates.map((app) => {
            const draft = notesMap[app.id] || {
              date: app.interviewDate || '',
              round: app.interviewRound || '',
              notes: app.interviewNotes || '',
              offer: app.offerDetails || '',
            };
            return (
              <div
                key={app.id}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-base font-semibold">
                      {app.jobTitle} — {app.company}
                    </h2>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      Status:{' '}
                      <strong className={statusTone(app.status)}>{app.status.replace(/_/g, ' ')}</strong>
                      {app.confirmationId ? ` · Confirmation ${app.confirmationId}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleSaveInterview(app, false)}
                      className="px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg cursor-pointer"
                    >
                      Save Interview Round
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSaveInterview(app, true)}
                      className="px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg cursor-pointer"
                    >
                      Mark Offer Received
                    </button>
                  </div>
                </div>

                <div className="grid sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs text-slate-500 mb-1">Interview Date & Time</label>
                    <input
                      type="datetime-local"
                      value={draft.date}
                      onChange={(e) =>
                        setNotesMap({ ...notesMap, [app.id]: { ...draft, date: e.target.value } })
                      }
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-500 mb-1">Current Round</label>
                    <input
                      type="text"
                      value={draft.round}
                      onChange={(e) =>
                        setNotesMap({ ...notesMap, [app.id]: { ...draft, round: e.target.value } })
                      }
                      placeholder="e.g. L1 Coding + Playwright Framework"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-500 mb-1">Offer Details (LPA / Joining)</label>
                    <input
                      type="text"
                      value={draft.offer}
                      onChange={(e) =>
                        setNotesMap({ ...notesMap, [app.id]: { ...draft, offer: e.target.value } })
                      }
                      placeholder="Optional offer compensation notes"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                    />
                  </div>
                </div>
                <textarea
                  rows={2}
                  value={draft.notes}
                  onChange={(e) =>
                    setNotesMap({ ...notesMap, [app.id]: { ...draft, notes: e.target.value } })
                  }
                  placeholder="Interviewer feedback, prep checklist, follow-up items…"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
