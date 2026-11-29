import React, { useEffect, useMemo, useState } from 'react';
import { Save, Plus, Sparkles, Check, Search, Trash2, Loader2 } from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { apiJson } from '../lib/apiClient.ts';
import {
  addQuestionBankItem,
  deleteQuestionBankItem,
  saveJobPreferences,
  updateQuestionBankItem,
} from '../lib/firestoreRepo.ts';
import { DEFAULT_INDIAN_LOCATIONS, QUESTION_CATEGORIES } from '../../shared/constants.ts';
import { matchAutoNoDisclosureQuestion } from '../../shared/defaultDisclosures.ts';
import type { JobPreferences } from '../../shared/types.ts';

function splitCsv(text: string): string[] {
  return text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// Screen 6: Job Preferences
// ---------------------------------------------------------------------------

export function JobPreferencesScreen() {
  const { firebaseUser, preferences, notify } = useApp();
  const [form, setForm] = useState<Partial<JobPreferences>>({});
  const [titles, setTitles] = useState('');
  const [secondary, setSecondary] = useState('');
  const [reqSkills, setReqSkills] = useState('');
  const [optSkills, setOptSkills] = useState('');
  const [industries, setIndustries] = useState('');
  const [exclusions, setExclusions] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (preferences) {
      setForm(preferences);
      setTitles((preferences.targetJobTitles || []).join(', '));
      setSecondary((preferences.secondaryRoles || []).join(', '));
      setReqSkills((preferences.requiredSkills || []).join(', '));
      setOptSkills((preferences.optionalSkills || []).join(', '));
      setIndustries((preferences.preferredIndustries || []).join(', '));
      setExclusions((preferences.companyExclusions || []).join(', '));
    }
  }, [preferences]);

  const toggleItem = (key: 'preferredLocations' | 'workModes' | 'employmentTypes', val: string) => {
    const list = (form[key] as string[] | undefined) || [];
    const next = list.includes(val) ? list.filter((x) => x !== val) : [...list, val];
    setForm({ ...form, [key]: next });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setSaving(true);
    try {
      await saveJobPreferences(firebaseUser.uid, {
        ...form,
        targetJobTitles: splitCsv(titles),
        secondaryRoles: splitCsv(secondary),
        requiredSkills: splitCsv(reqSkills),
        optionalSkills: splitCsv(optSkills),
        preferredIndustries: splitCsv(industries),
        companyExclusions: splitCsv(exclusions),
      });
      notify('success', 'Job preferences saved.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not save preferences.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSave} className="max-w-5xl space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold">Job Preferences</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
            Controls discovery filters, AI matching weights, resume tailoring behavior, and daily application caps.
          </p>
        </div>
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          Save Preferences
        </button>
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-6">
        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Primary Role</label>
            <input
              type="text"
              value={form.primaryRole || ''}
              onChange={(e) => setForm({ ...form, primaryRole: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Target Job Titles (comma-separated)
            </label>
            <input
              type="text"
              value={titles}
              onChange={(e) => setTitles(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Secondary Roles (comma-separated)
            </label>
            <input
              type="text"
              value={secondary}
              onChange={(e) => setSecondary(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Company Type Preference
            </label>
            <select
              value={form.companyType || 'Both'}
              onChange={(e) =>
                setForm({ ...form, companyType: e.target.value as JobPreferences['companyType'] })
              }
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            >
              <option value="Product-based">Product-based</option>
              <option value="Service-based">Service-based</option>
              <option value="Both">Both</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Required Skills (comma-separated)
            </label>
            <input
              type="text"
              value={reqSkills}
              onChange={(e) => setReqSkills(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Optional Skills (comma-separated)
            </label>
            <input
              type="text"
              value={optSkills}
              onChange={(e) => setOptSkills(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Preferred Industries (comma-separated)
            </label>
            <input
              type="text"
              value={industries}
              onChange={(e) => setIndustries(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Company Exclusions (never recommend or apply)
            </label>
            <input
              type="text"
              value={exclusions}
              onChange={(e) => setExclusions(e.target.value)}
              placeholder="e.g. Current Employer Ltd"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
        </div>

        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-4 border-t border-slate-200 dark:border-slate-800">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Min Experience (Yrs)</label>
            <input
              type="number"
              value={form.minExperienceYears ?? 0}
              onChange={(e) => setForm({ ...form, minExperienceYears: Number(e.target.value) || 0 })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Max Experience (Yrs)</label>
            <input
              type="number"
              value={form.maxExperienceYears ?? 10}
              onChange={(e) => setForm({ ...form, maxExperienceYears: Number(e.target.value) || 0 })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Min Salary (LPA)</label>
            <input
              type="number"
              value={form.minSalaryLpa ?? 12}
              onChange={(e) => setForm({ ...form, minSalaryLpa: Number(e.target.value) || 0 })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Max Salary (LPA)</label>
            <input
              type="number"
              value={form.maxSalaryLpa ?? 35}
              onChange={(e) => setForm({ ...form, maxSalaryLpa: Number(e.target.value) || 0 })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums"
            />
          </div>
        </div>

        <div className="space-y-3 pt-4 border-t border-slate-200 dark:border-slate-800">
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Preferred Locations in India
          </label>
          <div className="flex flex-wrap gap-2">
            {DEFAULT_INDIAN_LOCATIONS.map((loc) => {
              const active = (form.preferredLocations || []).includes(loc);
              return (
                <button
                  key={loc}
                  type="button"
                  onClick={() => toggleItem('preferredLocations', loc)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                    active
                      ? 'bg-blue-600 border-blue-600 text-white'
                      : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {loc}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-4 border-t border-slate-200 dark:border-slate-800">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Min Match Score ({form.minMatchScore ?? 75}%)
            </label>
            <input
              type="range"
              min={50}
              max={95}
              value={form.minMatchScore ?? 75}
              onChange={(e) => setForm({ ...form, minMatchScore: Number(e.target.value) })}
              className="w-full accent-blue-600"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Max Daily Applications
            </label>
            <input
              type="number"
              min={1}
              max={100}
              value={form.maxDailyApplications ?? 10}
              onChange={(e) => setForm({ ...form, maxDailyApplications: Math.max(1, Number(e.target.value) || 1) })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Resume Tailoring Mode
            </label>
            <select
              value={form.resumeTailoringMode || 'balanced'}
              onChange={(e) =>
                setForm({
                  ...form,
                  resumeTailoringMode: e.target.value as JobPreferences['resumeTailoringMode'],
                })
              }
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            >
              <option value="conservative">Conservative (Minimal rewording)</option>
              <option value="balanced">Balanced (Highlight relevant projects)</option>
              <option value="keyword_focused">Keyword-focused (ATS phrasing)</option>
            </select>
          </div>
          <div className="flex items-center gap-2.5 pt-5">
            <input
              id="pref-cover"
              type="checkbox"
              checked={form.autoPrepareCoverLetter !== false}
              onChange={(e) => setForm({ ...form, autoPrepareCoverLetter: e.target.checked })}
              className="w-4 h-4 rounded border-slate-300 text-blue-600"
            />
            <label htmlFor="pref-cover" className="text-xs text-slate-700 dark:text-slate-300">
              Auto-generate cover letters
            </label>
          </div>
        </div>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Screen 7: Question Bank
// ---------------------------------------------------------------------------

export function QuestionBankScreen() {
  const { firebaseUser, questionBank, profile, activeMasterResume, notify } = useApp();
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('All');
  const [statusFilter, setStatusFilter] = useState<string>('All');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [suggestingId, setSuggestingId] = useState<string | null>(null);

  // Add custom question form
  const [newQuestion, setNewQuestion] = useState('');
  const [newAnswer, setNewAnswer] = useState('');
  const [newCategory, setNewCategory] = useState<string>('Custom');
  const [newContext, setNewContext] = useState('General');
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    const map: Record<string, string> = {};
    for (const q of questionBank) {
      map[q.id] = q.answer || '';
    }
    setDrafts((prev) => ({ ...map, ...prev }));
  }, [questionBank]);

  const filtered = useMemo(() => {
    return questionBank.filter((q) => {
      if (categoryFilter !== 'All' && q.category !== categoryFilter) return false;
      if (statusFilter !== 'All' && q.status !== statusFilter) return false;
      if (search.trim()) {
        const s = search.toLowerCase();
        return (
          q.question.toLowerCase().includes(s) ||
          (q.answer || '').toLowerCase().includes(s) ||
          q.contextTag.toLowerCase().includes(s)
        );
      }
      return true;
    });
  }, [categoryFilter, questionBank, search, statusFilter]);

  const handleAddCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !newQuestion.trim()) return;
    setAdding(true);
    try {
      const trimmedQuestion = newQuestion.trim();
      const trimmedAnswer = newAnswer.trim();
      const autoNoMatch = !trimmedAnswer ? matchAutoNoDisclosureQuestion(trimmedQuestion) : null;
      const resolvedAnswer = trimmedAnswer || autoNoMatch?.defaultAnswer || '';
      const hasAnswer = resolvedAnswer.length > 0;
      await addQuestionBankItem(firebaseUser.uid, {
        question: trimmedQuestion,
        answer: resolvedAnswer,
        category: autoNoMatch && newCategory === 'Custom' ? 'Disclosures & Declarations' : newCategory,
        contextTag: newContext.trim() || autoNoMatch?.label || 'General',
        status: hasAnswer ? 'approved' : 'needs_user_input',
        aiGenerated: false,
      });
      setNewQuestion('');
      setNewAnswer('');
      notify(
        'success',
        autoNoMatch
          ? `Saved with automatic "No" answer (${autoNoMatch.label}). You can edit it anytime.`
          : 'Custom question saved to your Question Bank.'
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to add question.');
    } finally {
      setAdding(false);
    }
  };

  const handleSuggest = async (id: string, question: string, contextTag: string) => {
    if (!firebaseUser) return;
    setSuggestingId(id);
    try {
      const res = await apiJson<{ answer: string; needsUserInput: boolean; rationale: string }>(
        '/api/questions/suggest',
        {
          method: 'POST',
          body: {
            question,
            contextTag,
            profile: profile || {},
            resumeData: activeMasterResume?.extractedData,
          },
        }
      );
      setDrafts((prev) => ({ ...prev, [id]: res.answer }));
      await updateQuestionBankItem(firebaseUser.uid, id, {
        answer: res.answer,
        status: res.needsUserInput ? 'needs_user_input' : 'suggested',
        aiGenerated: true,
      });
      if (res.needsUserInput) {
        notify('warning', `Marked NEEDS USER INPUT: ${res.rationale}`);
      } else {
        notify('info', 'Suggested answer generated from your verified profile. Review and approve.');
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'AI suggestion failed.');
    } finally {
      setSuggestingId(null);
    }
  };

  const handleApprove = async (id: string) => {
    if (!firebaseUser) return;
    const ans = (drafts[id] || '').trim();
    if (!ans) {
      notify('warning', 'Enter an answer before approving.');
      return;
    }
    try {
      await updateQuestionBankItem(firebaseUser.uid, id, {
        answer: ans,
        status: 'approved',
      });
      notify('success', 'Answer approved and ready for application packs.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to approve answer.');
    }
  };

  const approvedCount = questionBank.filter((q) => q.status === 'approved').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold">Question Bank</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
            Approved, truthful answers reused across job applications. Relatives in company, parents in government, and disability disclosures default automatically to &ldquo;No&rdquo; (editable below); other unknown questions remain marked Needs User Input.
          </p>
        </div>
        <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
          {approvedCount} / {questionBank.length} approved
        </div>
      </div>

      {/* Add Custom Question */}
      <form
        onSubmit={handleAddCustom}
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4"
      >
        <h2 className="font-display text-sm font-semibold">Add Custom Application Question & Answer</h2>
        <div className="grid md:grid-cols-12 gap-3">
          <input
            type="text"
            required
            value={newQuestion}
            onChange={(e) => setNewQuestion(e.target.value)}
            placeholder="e.g. What is your experience with Playwright & GraphQL API testing?"
            className="md:col-span-6 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
          />
          <select
            value={newCategory}
            onChange={(e) => setNewCategory(e.target.value)}
            className="md:col-span-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
          >
            {QUESTION_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={newContext}
            onChange={(e) => setNewContext(e.target.value)}
            placeholder="Context tag (e.g. Product, FinTech)"
            className="md:col-span-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
          />
        </div>
        <div className="flex flex-col sm:flex-row gap-3">
          <input
            type="text"
            value={newAnswer}
            onChange={(e) => setNewAnswer(e.target.value)}
            placeholder="Your verified approved answer (leave blank to draft later with Gemini)…"
            className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
          />
          <button
            type="submit"
            disabled={adding}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Save Question
          </button>
        </div>
      </form>

      {/* Search & Filters */}
      <div className="flex flex-col md:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search saved questions, answers, or context tags…"
            className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
          />
        </div>
        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
        >
          <option value="All">All Categories</option>
          {QUESTION_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
          {[
            { id: 'All', label: 'All' },
            { id: 'approved', label: 'Approved' },
            { id: 'needs_user_input', label: 'Needs Input' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                statusFilter === tab.id
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Questions List */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-200 dark:divide-slate-800">
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">No matching questions found.</div>
        ) : (
          filtered.map((q) => (
            <div key={q.id} className="p-5 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{q.question}</h3>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-1.5">
                    <span>{q.category}</span>
                    <span aria-hidden="true">·</span>
                    <span>{q.contextTag}</span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={
                        q.status === 'approved'
                          ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                          : q.status === 'suggested'
                            ? 'text-blue-600 dark:text-blue-400 font-medium'
                            : 'text-amber-700 dark:text-amber-400 font-medium'
                      }
                    >
                      {q.status === 'approved'
                        ? 'Approved'
                        : q.status === 'suggested'
                          ? 'AI Suggested (Unapproved)'
                          : 'Needs User Input'}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleSuggest(q.id, q.question, q.contextTag)}
                    disabled={suggestingId === q.id}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-600 dark:text-blue-400 border border-blue-200 dark:border-blue-900 hover:bg-blue-50 dark:hover:bg-blue-950/40 rounded-lg cursor-pointer"
                  >
                    {suggestingId === q.id ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    Suggest with AI
                  </button>
                  {!q.isDefault && (
                    <button
                      type="button"
                      onClick={() => firebaseUser && deleteQuestionBankItem(firebaseUser.uid, q.id)}
                      aria-label="Delete question"
                      className="p-1.5 text-slate-400 hover:text-red-600 rounded-lg cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <textarea
                  rows={2}
                  value={drafts[q.id] ?? ''}
                  onChange={(e) => setDrafts({ ...drafts, [q.id]: e.target.value })}
                  placeholder="Enter your truthful answer or click Suggest with AI…"
                  className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
                <button
                  type="button"
                  onClick={() => handleApprove(q.id)}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 rounded-lg self-end sm:self-stretch whitespace-nowrap cursor-pointer"
                >
                  <Check className="w-4 h-4" />
                  Save & Approve
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
