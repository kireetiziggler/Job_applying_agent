import React, { useEffect, useState } from 'react';
import {
  Save,
  Upload,
  Trash2,
  CheckCircle2,
  FileText,
  Download,
  Loader2,
  Eye,
  AlertCircle,
} from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { apiUploadResume } from '../lib/apiClient.ts';
import {
  createResumeVersion,
  deleteResumeRecord,
  saveUserProfile,
  updateResumeRecord,
} from '../lib/firestoreRepo.ts';
import type { ExtractedResumeData, ResumeRecord, UserProfile } from '../../shared/types.ts';

function splitCsv(text: string): string[] {
  return text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// Screen 3: My Profile
// ---------------------------------------------------------------------------

export function MyProfileScreen() {
  const { firebaseUser, profile, notify } = useApp();
  const [form, setForm] = useState<Partial<UserProfile>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (profile) setForm(profile);
  }, [profile]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setSaving(true);
    try {
      await saveUserProfile(firebaseUser.uid, form);
      notify('success', 'Profile saved and persisted to Firestore.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save profile.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSave} className="max-w-5xl space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold">My Profile</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
            Source of truth for truthful application answers. Sensitive identity documents (Aadhaar, PAN, banking) are never collected.
          </p>
        </div>
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          Save Profile
        </button>
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-6">
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {[
            { label: 'Full Name *', key: 'fullName', type: 'text' },
            { label: 'Email Address *', key: 'email', type: 'email' },
            { label: 'Mobile Number', key: 'mobile', type: 'text' },
            { label: 'Current City', key: 'currentCity', type: 'text' },
            { label: 'State', key: 'state', type: 'text' },
            { label: 'Country', key: 'country', type: 'text' },
            { label: 'Current Company', key: 'currentCompany', type: 'text' },
            { label: 'Current Designation', key: 'currentDesignation', type: 'text' },
            { label: 'Total Experience (Years)', key: 'totalExperienceYears', type: 'number' },
            { label: 'Current CTC (INR LPA)', key: 'currentCtcLpa', type: 'number' },
            { label: 'Expected CTC (INR LPA)', key: 'expectedCtcLpa', type: 'number' },
            { label: 'Notice Period (Days)', key: 'noticePeriodDays', type: 'number' },
            { label: 'Last Working Date', key: 'lastWorkingDate', type: 'date' },
            { label: 'Earliest Joining Date', key: 'earliestJoiningDate', type: 'date' },
            { label: 'Work Authorization', key: 'workAuthorization', type: 'text' },
            { label: 'LinkedIn Profile URL', key: 'linkedinUrl', type: 'url' },
            { label: 'GitHub URL', key: 'githubUrl', type: 'url' },
            { label: 'Portfolio URL', key: 'portfolioUrl', type: 'url' },
          ].map((f) => (
            <div key={f.key}>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                {f.label}
              </label>
              <input
                type={f.type}
                step={f.type === 'number' ? '0.5' : undefined}
                value={(form[f.key as keyof UserProfile] as string | number | undefined) ?? ''}
                onChange={(e) =>
                  setForm({
                    ...form,
                    [f.key]:
                      f.type === 'number'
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
              value={form.preferredWorkMode || 'Hybrid'}
              onChange={(e) =>
                setForm({ ...form, preferredWorkMode: e.target.value as UserProfile['preferredWorkMode'] })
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
              id="profile-relocate"
              type="checkbox"
              checked={Boolean(form.willingToRelocate)}
              onChange={(e) => setForm({ ...form, willingToRelocate: e.target.checked })}
              className="w-4 h-4 rounded border-slate-300 text-blue-600"
            />
            <label htmlFor="profile-relocate" className="text-sm text-slate-700 dark:text-slate-300">
              Willing to relocate
            </label>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
            Professional Summary
          </label>
          <textarea
            rows={4}
            value={form.summary || ''}
            onChange={(e) => setForm({ ...form, summary: e.target.value })}
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
          />
        </div>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Screen 4: My Resume (Upload, Gemini Extract, Verify & Edit, Replace/Delete)
// ---------------------------------------------------------------------------

export function MyResumeScreen() {
  const { firebaseUser, activeMasterResume, resumes, notify } = useApp();
  const [file, setFile] = useState<File | null>(null);
  const [rawTextInput, setRawTextInput] = useState('');
  const [uploading, setUploading] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editData, setEditData] = useState<ExtractedResumeData | null>(null);

  useEffect(() => {
    setEditData(activeMasterResume?.extractedData || null);
  }, [activeMasterResume]);

  const handleUploadAndParse = async () => {
    if (!firebaseUser) return;
    if (!file && !rawTextInput.trim()) {
      notify('warning', 'Select a PDF/DOC/DOCX file or paste resume text first.');
      return;
    }
    setUploading(true);
    try {
      const resp = await apiUploadResume<{
        fileName: string;
        fileType: string;
        fileSizeBytes: number;
        rawText: string;
        extractedData: ExtractedResumeData;
      }>(file || undefined, rawTextInput.trim() || undefined);

      // Mark previous active master resumes inactive
      for (const r of resumes.filter((x) => x.isMaster && x.isActive)) {
        await updateResumeRecord(firebaseUser.uid, r.id, { isActive: false });
      }

      const nextVer = Math.max(0, ...resumes.map((r) => r.versionNumber || 0)) + 1;
      await createResumeVersion(firebaseUser.uid, {
        file: file || undefined,
        fileName: resp.fileName,
        fileType: resp.fileType,
        fileSizeBytes: resp.fileSizeBytes,
        versionNumber: nextVer,
        label: `Master Resume v${nextVer} (${resp.fileName})`,
        isMaster: true,
        isActive: true,
        rawText: resp.rawText,
        extractedData: resp.extractedData,
        userVerified: false,
      });

      setEditData(resp.extractedData);
      setFile(null);
      setRawTextInput('');
      notify('success', 'New master resume parsed by Gemini. Review fields below and click Verify & Save.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Resume upload/parsing failed.');
    } finally {
      setUploading(false);
    }
  };

  const handleSaveExtracted = async () => {
    if (!firebaseUser || !activeMasterResume || !editData) return;
    setSavingEdit(true);
    try {
      await updateResumeRecord(firebaseUser.uid, activeMasterResume.id, {
        extractedData: editData,
        userVerified: true,
      });
      notify('success', 'Verified resume structured data saved.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save changes.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteCurrent = async () => {
    if (!firebaseUser || !activeMasterResume) return;
    try {
      await deleteResumeRecord(firebaseUser.uid, activeMasterResume);
      notify('info', 'Resume deleted from your account.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not delete resume.');
    }
  };

  return (
    <div className="max-w-5xl space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold">My Resume</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
          Upload PDF, DOC, or DOCX resumes. Original files stay private, and Gemini extracts structured facts without fabricating experience.
        </p>
      </div>

      {/* Upload New Master Resume */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <h2 className="font-display text-base font-semibold">Upload or Replace Master Resume</h2>
        <div className="grid md:grid-cols-2 gap-4">
          <label className="flex flex-col items-center justify-center border border-dashed border-slate-300 dark:border-slate-700 rounded-xl p-6 text-center cursor-pointer hover:border-blue-500 bg-slate-50/70 dark:bg-slate-950/40">
            <Upload className="w-6 h-6 text-blue-600 dark:text-blue-400 mb-2" />
            <span className="text-sm font-medium">{file ? file.name : 'Select PDF, DOC, or DOCX (max 10 MB)'}</span>
            <span className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Preserves previous versions in Resume History
            </span>
            <input
              type="file"
              accept=".pdf,.doc,.docx"
              className="hidden"
              onChange={(e) => setFile(e.target.files?.[0] || null)}
            />
          </label>
          <textarea
            rows={4}
            value={rawTextInput}
            onChange={(e) => setRawTextInput(e.target.value)}
            placeholder="Or paste raw resume text here to parse with Gemini…"
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
          />
        </div>
        <button
          type="button"
          onClick={handleUploadAndParse}
          disabled={uploading}
          className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg cursor-pointer"
        >
          {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />}
          {uploading ? 'Parsing Resume with Gemini…' : 'Upload & Extract with Gemini'}
        </button>
      </section>

      {/* Active Master Resume Verification Form */}
      {activeMasterResume && editData ? (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
            <div>
              <h2 className="font-display text-base font-semibold">{activeMasterResume.label}</h2>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-2">
                <span>{activeMasterResume.fileName}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">v{activeMasterResume.versionNumber}</span>
                <span aria-hidden="true">·</span>
                <span className={activeMasterResume.userVerified ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-amber-700 dark:text-amber-400 font-medium'}>
                  {activeMasterResume.userVerified ? 'Verified by user' : 'Pending verification'}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleDeleteCurrent}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete
              </button>
              <button
                type="button"
                onClick={handleSaveExtracted}
                disabled={savingEdit}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg cursor-pointer"
              >
                {savingEdit ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                Verify & Save Changes
              </button>
            </div>
          </div>

          {editData.missingOrUncertainFields?.length > 0 && (
            <div className="p-3.5 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Please verify or complete missing fields: {editData.missingOrUncertainFields.join(', ')}.
              </span>
            </div>
          )}

          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Full Name</label>
              <input
                type="text"
                value={editData.fullName}
                onChange={(e) => setEditData({ ...editData, fullName: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Email</label>
              <input
                type="text"
                value={editData.email}
                onChange={(e) => setEditData({ ...editData, email: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Phone</label>
              <input
                type="text"
                value={editData.phone}
                onChange={(e) => setEditData({ ...editData, phone: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Location</label>
              <input
                type="text"
                value={editData.currentLocation}
                onChange={(e) => setEditData({ ...editData, currentLocation: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Total Experience (Yrs)</label>
              <input
                type="number"
                step="0.5"
                value={editData.totalYearsOfExperience ?? ''}
                onChange={(e) =>
                  setEditData({
                    ...editData,
                    totalYearsOfExperience: e.target.value ? Number(e.target.value) : null,
                  })
                }
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Notice Period</label>
              <input
                type="text"
                value={editData.noticePeriod}
                onChange={(e) => setEditData({ ...editData, noticePeriod: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-4">
            {[
              { label: 'Technical Skills', key: 'technicalSkills' },
              { label: 'Automation Testing Skills', key: 'automationTestingSkills' },
              { label: 'Programming Languages', key: 'programmingLanguages' },
              { label: 'Frameworks & Tools', key: 'frameworks' },
              { label: 'Tools & Technologies', key: 'toolsAndTechnologies' },
              { label: 'Certifications', key: 'certifications' },
            ].map((field) => (
              <div key={field.key}>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  {field.label}
                </label>
                <input
                  type="text"
                  value={(editData[field.key as keyof ExtractedResumeData] as string[] || []).join(', ')}
                  onChange={(e) =>
                    setEditData({
                      ...editData,
                      [field.key]: splitCsv(e.target.value),
                    })
                  }
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
            ))}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Professional Summary
            </label>
            <textarea
              rows={3}
              value={editData.professionalSummary}
              onChange={(e) => setEditData({ ...editData, professionalSummary: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>

          {/* Employment History List */}
          <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-800">
            <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Verified Employment History ({editData.employmentHistory.length})
            </h3>
            {editData.employmentHistory.length === 0 ? (
              <p className="text-xs text-slate-500">No employment entries extracted yet.</p>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {editData.employmentHistory.map((emp, idx) => (
                  <div key={`${emp.company}-${idx}`} className="py-3 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-semibold">
                        {emp.jobTitle} — {emp.company}
                      </span>
                      <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        {emp.startDate || '?'} – {emp.isCurrent ? 'Present' : emp.endDate || '?'}
                      </span>
                    </div>
                    {emp.highlights?.length > 0 && (
                      <ul className="list-disc pl-5 text-xs text-slate-600 dark:text-slate-300 space-y-0.5">
                        {emp.highlights.slice(0, 4).map((h, i) => (
                          <li key={i}>{h}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      ) : (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center text-sm text-slate-500 dark:text-slate-400">
          No master resume uploaded yet. Upload a PDF, DOC, or DOCX file above to extract your verified career profile.
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Screen 5: Resume Version History
// ---------------------------------------------------------------------------

export function ResumeVersionHistoryScreen() {
  const { firebaseUser, resumes, notify } = useApp();
  const [previewResume, setPreviewResume] = useState<ResumeRecord | null>(null);

  const handleSetActive = async (target: ResumeRecord) => {
    if (!firebaseUser) return;
    try {
      for (const r of resumes.filter((x) => x.isMaster && x.isActive)) {
        await updateResumeRecord(firebaseUser.uid, r.id, { isActive: false });
      }
      await updateResumeRecord(firebaseUser.uid, target.id, { isActive: true });
      notify('success', `${target.label} set as active master resume.`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to update active resume.');
    }
  };

  const handleDownloadMarkdown = (r: ResumeRecord) => {
    const content =
      r.tailoredMarkdown ||
      r.rawText ||
      JSON.stringify(r.extractedData || {}, null, 2);
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${r.fileName.replace(/\.[^.]+$/, '')}_v${r.versionNumber}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold">Resume Version History</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
          Every uploaded master resume and job-specific tailored version is stored separately so your original resume is always preserved.
        </p>
      </div>

      <div className="grid lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          {resumes.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
              No resume versions stored yet.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {resumes.map((r) => (
                <div key={r.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {r.label}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-1.5">
                      <span className="font-mono tabular-nums">v{r.versionNumber}</span>
                      <span aria-hidden="true">·</span>
                      <span>{r.isMaster ? 'Master Resume' : 'Job-Tailored Version'}</span>
                      {r.isActive && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-emerald-700 dark:text-emerald-400 font-medium">Active</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {r.isMaster && !r.isActive && (
                      <button
                        type="button"
                        onClick={() => handleSetActive(r)}
                        className="px-2.5 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        Set Active
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setPreviewResume(r)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      Preview
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadMarkdown(r)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <h2 className="font-display text-sm font-semibold mb-3">
            {previewResume ? previewResume.label : 'Version Preview'}
          </h2>
          {previewResume ? (
            <pre className="text-xs font-mono whitespace-pre-wrap text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-950 p-4 rounded-lg border border-slate-200 dark:border-slate-800 max-h-[520px] overflow-y-auto leading-relaxed">
              {previewResume.tailoredMarkdown ||
                previewResume.rawText ||
                JSON.stringify(previewResume.extractedData || {}, null, 2)}
            </pre>
          ) : (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Select Preview on any resume version to inspect its structured or tailored content.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
