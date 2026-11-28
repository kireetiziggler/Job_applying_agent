import React, { useEffect, useRef, useState } from 'react';
import {
  Upload,
  FileText,
  CheckCircle2,
  AlertCircle,
  Sparkles,
  ArrowRight,
  ArrowLeft,
  Loader2,
  Check,
} from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { apiJson, apiUploadResume } from '../lib/apiClient.ts';
import {
  createResumeVersion,
  saveJobPreferences,
  saveUserProfile,
  updateQuestionBankItem,
  updateResumeRecord,
  updateUserAccount,
} from '../lib/firestoreRepo.ts';
import { DEFAULT_INDIAN_LOCATIONS } from '../../shared/constants.ts';
import type { ExtractedResumeData, JobPreferences, UserProfile } from '../../shared/types.ts';

function splitCsv(text: string): string[] {
  return text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function OnboardingWizard() {
  const { firebaseUser, profile, preferences, activeMasterResume, questionBank, notify } = useApp();
  const [step, setStep] = useState<number>(1);
  const [saving, setSaving] = useState(false);

  // Step 1: Resume upload + editable extracted JSON
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [pastedResumeText, setPastedResumeText] = useState('');
  const [parsing, setParsing] = useState(false);
  const [parsedMeta, setParsedMeta] = useState<{
    fileName: string;
    fileType: string;
    fileSizeBytes: number;
    rawText: string;
  } | null>(null);
  const [extracted, setExtracted] = useState<ExtractedResumeData | null>(
    activeMasterResume?.extractedData || null
  );

  // Step 2: Profile
  const [profileForm, setProfileForm] = useState<Partial<UserProfile>>({});

  // Step 3: Preferences
  const [prefForm, setPrefForm] = useState<Partial<JobPreferences>>({});
  const [titlesInput, setTitlesInput] = useState('');
  const [reqSkillsInput, setReqSkillsInput] = useState('');
  const [optSkillsInput, setOptSkillsInput] = useState('');
  const [exclusionsInput, setExclusionsInput] = useState('');

  // Step 4: FAQ generation
  const [generatingQId, setGeneratingQId] = useState<string | null>(null);
  const [draftAnswers, setDraftAnswers] = useState<Record<string, string>>({});

  const profileHydratedRef = useRef(false);
  const prefsHydratedRef = useRef(false);

  useEffect(() => {
    if (profile && !profileHydratedRef.current) {
      profileHydratedRef.current = true;
      setProfileForm(profile);
    }
  }, [profile]);

  useEffect(() => {
    if (preferences && !prefsHydratedRef.current) {
      prefsHydratedRef.current = true;
      setPrefForm(preferences);
      setTitlesInput((preferences.targetJobTitles || []).join(', '));
      setReqSkillsInput((preferences.requiredSkills || []).join(', '));
      setOptSkillsInput((preferences.optionalSkills || []).join(', '));
      setExclusionsInput((preferences.companyExclusions || []).join(', '));
    }
  }, [preferences]);

  useEffect(() => {
    const map: Record<string, string> = {};
    for (const q of questionBank) {
      map[q.id] = q.answer || '';
    }
    setDraftAnswers((prev) => ({ ...map, ...prev }));
  }, [questionBank]);

  const handleParseResume = async () => {
    if (!selectedFile && !pastedResumeText.trim()) {
      notify('warning', 'Select a PDF/DOC/DOCX file or paste your resume text to extract.');
      return;
    }
    setParsing(true);
    try {
      const resp = await apiUploadResume<{
        fileName: string;
        fileType: string;
        fileSizeBytes: number;
        rawText: string;
        extractedData: ExtractedResumeData;
      }>(selectedFile || undefined, pastedResumeText.trim() || undefined);

      setParsedMeta({
        fileName: resp.fileName,
        fileType: resp.fileType,
        fileSizeBytes: resp.fileSizeBytes,
        rawText: resp.rawText,
      });
      setExtracted(resp.extractedData);

      // Pre-fill Step 2 profile ONLY with non-empty verified values extracted from the resume
      setProfileForm((prev) => ({
        ...prev,
        fullName: resp.extractedData.fullName || prev.fullName || '',
        email: resp.extractedData.email || prev.email || firebaseUser?.email || '',
        mobile: resp.extractedData.phone || prev.mobile || '',
        currentCity: resp.extractedData.currentLocation || prev.currentCity || '',
        totalExperienceYears:
          resp.extractedData.totalYearsOfExperience ?? prev.totalExperienceYears ?? 0,
        currentCompany: resp.extractedData.employmentHistory?.[0]?.company || prev.currentCompany || '',
        currentDesignation:
          resp.extractedData.employmentHistory?.[0]?.jobTitle || prev.currentDesignation || '',
        summary: resp.extractedData.professionalSummary || prev.summary || '',
      }));

      // Suggest required skills from extracted skills
      const combinedSkills = Array.from(
        new Set([
          ...(resp.extractedData.technicalSkills || []),
          ...(resp.extractedData.automationTestingSkills || []),
          ...(resp.extractedData.programmingLanguages || []),
          ...(resp.extractedData.frameworks || []),
        ])
      ).slice(0, 15);
      if (combinedSkills.length > 0) {
        setReqSkillsInput(combinedSkills.join(', '));
      }

      notify('success', 'Resume parsed with Gemini. Review and verify every field before continuing.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to parse resume.');
    } finally {
      setParsing(false);
    }
  };

  const handleSaveStep1 = async () => {
    if (!firebaseUser) return;
    setSaving(true);
    try {
      if (extracted) {
        if (activeMasterResume?.isActive) {
          await updateResumeRecord(firebaseUser.uid, activeMasterResume.id, { isActive: false });
        }
        await createResumeVersion(firebaseUser.uid, {
          file: selectedFile || undefined,
          fileName: parsedMeta?.fileName || activeMasterResume?.fileName || 'master-resume.pdf',
          fileType: parsedMeta?.fileType || 'application/pdf',
          fileSizeBytes: parsedMeta?.fileSizeBytes || 0,
          versionNumber: (activeMasterResume?.versionNumber || 0) + 1,
          label: `Master Resume v${(activeMasterResume?.versionNumber || 0) + 1}`,
          isMaster: true,
          isActive: true,
          rawText: parsedMeta?.rawText || pastedResumeText,
          extractedData: extracted,
          userVerified: true,
        });
      }
      await updateUserAccount(firebaseUser.uid, { onboardingStep: 2 });
      setStep(2);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not save resume.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveStep2 = async () => {
    if (!firebaseUser) return;
    if (!profileForm.fullName?.trim() || !profileForm.email?.trim()) {
      notify('warning', 'Full name and email are required.');
      return;
    }
    setSaving(true);
    try {
      await saveUserProfile(firebaseUser.uid, profileForm);
      await updateUserAccount(firebaseUser.uid, { onboardingStep: 3 });
      setStep(3);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not save profile.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveStep3 = async () => {
    if (!firebaseUser) return;
    setSaving(true);
    try {
      await saveJobPreferences(firebaseUser.uid, {
        ...prefForm,
        targetJobTitles: splitCsv(titlesInput),
        requiredSkills: splitCsv(reqSkillsInput),
        optionalSkills: splitCsv(optSkillsInput),
        companyExclusions: splitCsv(exclusionsInput),
      });
      await updateUserAccount(firebaseUser.uid, { onboardingStep: 4 });
      setStep(4);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not save job preferences.');
    } finally {
      setSaving(false);
    }
  };

  const handleSuggestAnswer = async (questionId: string, questionText: string, contextTag: string) => {
    if (!firebaseUser) return;
    setGeneratingQId(questionId);
    try {
      const resp = await apiJson<{ answer: string; needsUserInput: boolean; rationale: string }>(
        '/api/questions/suggest',
        {
          method: 'POST',
          body: {
            question: questionText,
            contextTag,
            profile: profileForm,
            resumeData: extracted || activeMasterResume?.extractedData,
          },
        }
      );

      setDraftAnswers((prev) => ({ ...prev, [questionId]: resp.answer }));
      await updateQuestionBankItem(firebaseUser.uid, questionId, {
        answer: resp.answer,
        status: resp.needsUserInput ? 'needs_user_input' : 'suggested',
        aiGenerated: true,
      });

      if (resp.needsUserInput) {
        notify('warning', `Marked NEEDS USER INPUT: ${resp.rationale}`);
      } else {
        notify('info', 'Suggested answer drafted from your verified profile. Review and click Approve.');
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to draft suggested answer.');
    } finally {
      setGeneratingQId(null);
    }
  };

  const handleApproveAnswer = async (questionId: string) => {
    if (!firebaseUser) return;
    const answer = (draftAnswers[questionId] || '').trim();
    if (!answer) {
      notify('warning', 'Enter an answer before approving.');
      return;
    }
    try {
      await updateQuestionBankItem(firebaseUser.uid, questionId, {
        answer,
        status: 'approved',
      });
      notify('success', 'Answer saved and approved for application packs.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to approve answer.');
    }
  };

  const handleFinishOnboarding = async () => {
    if (!firebaseUser) return;
    setSaving(true);
    try {
      await updateUserAccount(firebaseUser.uid, {
        onboardingCompleted: true,
        onboardingStep: 4,
      });
      notify('success', 'Onboarding complete. Welcome to ApplyPilot AI.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not complete onboarding.');
    } finally {
      setSaving(false);
    }
  };

  const toggleLocation = (loc: string) => {
    const current = prefForm.preferredLocations || [];
    const next = current.includes(loc) ? current.filter((l) => l !== loc) : [...current, loc];
    setPrefForm({ ...prefForm, preferredLocations: next });
  };

  const toggleWorkMode = (mode: string) => {
    const current = prefForm.workModes || [];
    const next = current.includes(mode) ? current.filter((m) => m !== mode) : [...current, mode];
    setPrefForm({ ...prefForm, workModes: next });
  };

  const stepsMeta = [
    { num: 1, title: 'Upload Resume' },
    { num: 2, title: 'Personal & Professional' },
    { num: 3, title: 'Job Preferences' },
    { num: 4, title: 'Question Bank' },
  ];

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 py-8 px-4 sm:px-6 lg:px-8">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-blue-600 dark:text-blue-400">
              ApplyPilot AI Guided Setup
            </p>
            <h1 className="font-display text-2xl sm:text-3xl font-bold mt-1">
              Configure your verified career profile
            </h1>
          </div>
          <button
            type="button"
            onClick={handleFinishOnboarding}
            className="text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white underline underline-offset-4 self-start sm:self-auto cursor-pointer"
          >
            Skip to dashboard for now
          </button>
        </div>

        {/* Step Indicator */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-2">
          {stepsMeta.map((s) => {
            const active = step === s.num;
            const done = step > s.num;
            return (
              <button
                key={s.num}
                type="button"
                onClick={() => setStep(s.num)}
                className={`flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-left text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-blue-600 text-white'
                    : done
                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                      : 'text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                }`}
              >
                <span className="font-mono tabular-nums font-semibold">0{s.num}</span>
                <span className="truncate">{s.title}</span>
              </button>
            );
          })}
        </div>

        {/* Step Body */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 sm:p-8 space-y-6">
          {step === 1 && (
            <>
              <div className="space-y-1">
                <h2 className="font-display text-xl font-semibold">Step 1: Upload & Verify Resume</h2>
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  Upload a PDF, DOC, or DOCX resume (up to 10 MB). Gemini extracts structured fields without fabricating experience. Verify or correct any missing field below.
                </p>
              </div>

              <div className="grid md:grid-cols-2 gap-6">
                <label className="flex flex-col items-center justify-center border border-dashed border-slate-300 dark:border-slate-700 rounded-xl p-6 text-center cursor-pointer hover:border-blue-500 transition-colors bg-slate-50/70 dark:bg-slate-950/40">
                  <Upload className="w-7 h-7 text-blue-600 dark:text-blue-400 mb-3" />
                  <span className="text-sm font-medium">
                    {selectedFile ? selectedFile.name : 'Choose PDF, DOC, or DOCX file'}
                  </span>
                  <span className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Stored privately under your user account only
                  </span>
                  <input
                    type="file"
                    accept=".pdf,.doc,.docx"
                    className="hidden"
                    onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                  />
                </label>

                <div className="space-y-2">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Or paste plain resume text (optional alternative)
                  </label>
                  <textarea
                    rows={5}
                    value={pastedResumeText}
                    onChange={(e) => setPastedResumeText(e.target.value)}
                    placeholder="Paste your resume text here if you prefer not to upload a file right now…"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleParseResume}
                  disabled={parsing}
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                >
                  {parsing ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />}
                  {parsing ? 'Extracting with Gemini…' : 'Extract Resume Structure'}
                </button>
                {extracted && (
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="w-4 h-4" />
                    Structured JSON extracted — edit below to verify accuracy
                  </span>
                )}
              </div>

              {extracted && (
                <div className="pt-6 border-t border-slate-200 dark:border-slate-800 space-y-5">
                  {extracted.missingOrUncertainFields.length > 0 && (
                    <div className="p-3.5 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2.5">
                      <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                      <div>
                        <span className="font-semibold">Missing or unverified fields detected:</span>{' '}
                        {extracted.missingOrUncertainFields.join(', ')}. Please fill them in below or in Step 2.
                      </div>
                    </div>
                  )}

                  <div className="grid sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Full Name
                      </label>
                      <input
                        type="text"
                        value={extracted.fullName}
                        onChange={(e) => setExtracted({ ...extracted, fullName: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Email
                      </label>
                      <input
                        type="email"
                        value={extracted.email}
                        onChange={(e) => setExtracted({ ...extracted, email: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Phone Number
                      </label>
                      <input
                        type="text"
                        value={extracted.phone}
                        onChange={(e) => setExtracted({ ...extracted, phone: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Total Years of Experience
                      </label>
                      <input
                        type="number"
                        step="0.5"
                        value={extracted.totalYearsOfExperience ?? ''}
                        onChange={(e) =>
                          setExtracted({
                            ...extracted,
                            totalYearsOfExperience: e.target.value ? Number(e.target.value) : null,
                          })
                        }
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Technical & Automation Testing Skills (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={[...extracted.technicalSkills, ...extracted.automationTestingSkills].join(', ')}
                      onChange={(e) =>
                        setExtracted({
                          ...extracted,
                          technicalSkills: splitCsv(e.target.value),
                          automationTestingSkills: [],
                        })
                      }
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Professional Summary
                    </label>
                    <textarea
                      rows={3}
                      value={extracted.professionalSummary}
                      onChange={(e) => setExtracted({ ...extracted, professionalSummary: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                    />
                  </div>

                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Extracted {extracted.employmentHistory.length} employment role(s) · {extracted.education.length} education record(s) · {extracted.projects.length} project(s) · {extracted.certifications.length} certification(s)
                  </div>
                </div>
              )}

              <div className="flex justify-end pt-4 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={handleSaveStep1}
                  disabled={saving}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  <span>{extracted ? 'Save Verified Resume & Continue' : 'Continue Without Uploading'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <div className="space-y-1">
                <h2 className="font-display text-xl font-semibold">Step 2: Personal & Professional Information</h2>
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  Used to populate verified application profiles and CTC/notice period screening answers. We never ask for Aadhaar, PAN, or bank details.
                </p>
              </div>

              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {[
                  { label: 'Full Name *', key: 'fullName', type: 'text' },
                  { label: 'Email Address *', key: 'email', type: 'email' },
                  { label: 'Mobile Number', key: 'mobile', type: 'text', placeholder: '+91 98XXXXXXXX' },
                  { label: 'Current City', key: 'currentCity', type: 'text', placeholder: 'Bengaluru' },
                  { label: 'State', key: 'state', type: 'text', placeholder: 'Karnataka' },
                  { label: 'Country', key: 'country', type: 'text', placeholder: 'India' },
                  { label: 'Current Company', key: 'currentCompany', type: 'text' },
                  { label: 'Current Designation', key: 'currentDesignation', type: 'text' },
                  { label: 'Total Experience (Years)', key: 'totalExperienceYears', type: 'number' },
                  { label: 'Current CTC (INR LPA)', key: 'currentCtcLpa', type: 'number' },
                  { label: 'Expected CTC (INR LPA)', key: 'expectedCtcLpa', type: 'number' },
                  { label: 'Notice Period (Days)', key: 'noticePeriodDays', type: 'number' },
                  { label: 'Last Working Date', key: 'lastWorkingDate', type: 'date' },
                  { label: 'Earliest Joining Date', key: 'earliestJoiningDate', type: 'date' },
                  { label: 'Work Authorization', key: 'workAuthorization', type: 'text' },
                ].map((field) => (
                  <div key={field.key}>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                      {field.label}
                    </label>
                    <input
                      type={field.type}
                      placeholder={field.placeholder}
                      value={(profileForm[field.key as keyof UserProfile] as string | number | undefined) ?? ''}
                      onChange={(e) =>
                        setProfileForm({
                          ...profileForm,
                          [field.key]:
                            field.type === 'number'
                              ? e.target.value === ''
                                ? 0
                                : Number(e.target.value)
                              : e.target.value,
                        })
                      }
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                    />
                  </div>
                ))}

                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Preferred Work Mode
                  </label>
                  <select
                    value={profileForm.preferredWorkMode || 'Hybrid'}
                    onChange={(e) =>
                      setProfileForm({
                        ...profileForm,
                        preferredWorkMode: e.target.value as UserProfile['preferredWorkMode'],
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  >
                    <option value="Remote">Remote</option>
                    <option value="Hybrid">Hybrid</option>
                    <option value="Office">Office</option>
                    <option value="Flexible">Flexible</option>
                  </select>
                </div>

                <div className="flex items-center gap-2.5 pt-5">
                  <input
                    id="onb-relocate"
                    type="checkbox"
                    checked={Boolean(profileForm.willingToRelocate)}
                    onChange={(e) => setProfileForm({ ...profileForm, willingToRelocate: e.target.checked })}
                    className="w-4 h-4 rounded border-slate-300 text-blue-600"
                  />
                  <label htmlFor="onb-relocate" className="text-sm text-slate-700 dark:text-slate-300">
                    Willing to relocate within India
                  </label>
                </div>
              </div>

              <div className="flex items-center justify-between pt-4 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  Back
                </button>
                <button
                  type="button"
                  onClick={handleSaveStep2}
                  disabled={saving}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  Save Profile & Continue
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </>
          )}

          {step === 3 && (
            <>
              <div className="space-y-1">
                <h2 className="font-display text-xl font-semibold">Step 3: Job Preferences & Matching Threshold</h2>
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  Define target titles, Indian locations, compensation range, exclusions, and the minimum AI match score (default 75%).
                </p>
              </div>

              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Primary Target Role
                  </label>
                  <input
                    type="text"
                    value={prefForm.primaryRole || ''}
                    onChange={(e) => setPrefForm({ ...prefForm, primaryRole: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Target Job Titles (comma-separated)
                  </label>
                  <input
                    type="text"
                    value={titlesInput}
                    onChange={(e) => setTitlesInput(e.target.value)}
                    placeholder="Senior SDET, QA Automation Lead, Backend Engineer"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Required Skills (comma-separated)
                  </label>
                  <input
                    type="text"
                    value={reqSkillsInput}
                    onChange={(e) => setReqSkillsInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Optional Skills (comma-separated)
                  </label>
                  <input
                    type="text"
                    value={optSkillsInput}
                    onChange={(e) => setOptSkillsInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Minimum Salary (INR LPA)
                  </label>
                  <input
                    type="number"
                    value={prefForm.minSalaryLpa ?? 12}
                    onChange={(e) => setPrefForm({ ...prefForm, minSalaryLpa: Number(e.target.value) || 0 })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Maximum Salary (INR LPA)
                  </label>
                  <input
                    type="number"
                    value={prefForm.maxSalaryLpa ?? 35}
                    onChange={(e) => setPrefForm({ ...prefForm, maxSalaryLpa: Number(e.target.value) || 0 })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Minimum AI Matching Score ({prefForm.minMatchScore ?? 75}%)
                  </label>
                  <input
                    type="range"
                    min={50}
                    max={95}
                    value={prefForm.minMatchScore ?? 75}
                    onChange={(e) => setPrefForm({ ...prefForm, minMatchScore: Number(e.target.value) })}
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
                    max={50}
                    value={prefForm.maxDailyApplications ?? 10}
                    onChange={(e) =>
                      setPrefForm({ ...prefForm, maxDailyApplications: Math.max(1, Number(e.target.value) || 1) })
                    }
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                  Preferred Locations in India
                </label>
                <div className="flex flex-wrap gap-2">
                  {DEFAULT_INDIAN_LOCATIONS.map((loc) => {
                    const selected = (prefForm.preferredLocations || []).includes(loc);
                    return (
                      <button
                        key={loc}
                        type="button"
                        onClick={() => toggleLocation(loc)}
                        className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                          selected
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-blue-500'
                        }`}
                      >
                        {loc}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                    Preferred Work Modes
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {['Remote', 'Hybrid', 'Office'].map((mode) => {
                      const selected = (prefForm.workModes || []).includes(mode);
                      return (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => toggleWorkMode(mode)}
                          className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                            selected
                              ? 'bg-blue-600 border-blue-600 text-white'
                              : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {mode}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Company Exclusions (comma-separated)
                  </label>
                  <input
                    type="text"
                    value={exclusionsInput}
                    onChange={(e) => setExclusionsInput(e.target.value)}
                    placeholder="Current employer or excluded companies"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between pt-4 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  Back
                </button>
                <button
                  type="button"
                  onClick={handleSaveStep3}
                  disabled={saving}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  Save Preferences & Continue
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </>
          )}

          {step === 4 && (
            <>
              <div className="space-y-1">
                <h2 className="font-display text-xl font-semibold">Step 4: Approve Core Application Answers</h2>
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  Preview and approve answers for frequently asked Indian screening questions. Use Gemini to draft truthful answers from your profile — unknown facts stay flagged as Needs User Input.
                </p>
              </div>

              <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-[440px] overflow-y-auto pr-1">
                {questionBank.slice(0, 8).map((q) => (
                  <div key={q.id} className="py-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                        {q.question}
                      </div>
                      <div className="flex items-center gap-2 text-xs">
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
                              ? 'AI Suggested'
                              : 'Needs User Input'}
                        </span>
                        <span aria-hidden="true" className="text-slate-400">·</span>
                        <button
                          type="button"
                          onClick={() => handleSuggestAnswer(q.id, q.question, q.contextTag)}
                          disabled={generatingQId === q.id}
                          className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline font-medium cursor-pointer disabled:opacity-50"
                        >
                          {generatingQId === q.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Sparkles className="w-3.5 h-3.5" />
                          )}
                          Suggest with AI
                        </button>
                      </div>
                    </div>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={draftAnswers[q.id] ?? ''}
                        onChange={(e) => setDraftAnswers({ ...draftAnswers, [q.id]: e.target.value })}
                        placeholder="Write or generate a truthful answer…"
                        className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => handleApproveAnswer(q.id)}
                        className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                        Approve
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between pt-4 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setStep(3)}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  Back
                </button>
                <button
                  type="button"
                  onClick={handleFinishOnboarding}
                  disabled={saving}
                  className="inline-flex items-center gap-2 px-6 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                  Launch ApplyPilot Dashboard
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
