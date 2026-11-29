import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Upload,
  FileText,
  ArrowRight,
  CheckCircle2,
  Circle,
  Loader2,
  AlertCircle,
  ExternalLink,
  Mail,
  Bookmark,
  BookmarkCheck,
  Search,
  SlidersHorizontal,
  Clock,
  MapPin,
  Briefcase,
  IndianRupee,
  RefreshCw,
  Trash2,
  ChevronLeft,
  ChevronRight,
  Info,
  Save,
  Eye,
  ShieldCheck,
} from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { apiJson, apiUploadResume } from '../lib/apiClient.ts';
import {
  createDirectJobSearchSession,
  createResumeVersion,
  persistDirectJobResultsBatch,
  removeSavedDirectJob,
  toggleSaveDirectJob,
  updateResumeRecord,
} from '../lib/firestoreRepo.ts';
import { DirectJobDetailDrawer } from './DirectJobDetailDrawer.tsx';
import { HrEmailComposerModal } from './HrEmailComposerModal.tsx';
import type {
  DirectJobConnectorReport,
  DirectJobFreshnessStatus,
  DirectJobResult,
  ExtractedResumeData,
  MatchReport,
  ResumeRecord,
} from '../../shared/types.ts';

type Stage = 'upload' | 'searching' | 'results';
type ResultsTab = 'latest' | 'saved' | 'emails';
type FreshnessFilter = 'verified_24h' | 'unverified_date' | 'all';
type SortKey = 'newest' | 'match' | 'salary' | 'experience';
type StepStatus = 'pending' | 'in_progress' | 'completed' | 'error';

interface DiscoveryStep {
  id: string;
  label: string;
  status: StepStatus;
  detail?: string;
}

interface RoleProfileResponse {
  roleProfile: {
    primaryRole: string;
    secondaryRoles: string[];
    searchQueries: string[];
    coreSkills: string[];
    experienceYears: number | null;
    preferredLocations: string[];
    summaryNote: string;
  };
  usedAi: boolean;
}

interface SearchPostingsResponse {
  window: {
    timezone: 'Asia/Kolkata';
    windowStartIso: string;
    windowEndIso: string;
    windowStartIst: string;
    windowEndIst: string;
  };
  jobs: Array<Omit<DirectJobResult, 'id' | 'uid' | 'searchId' | 'createdAt' | 'updatedAt'>>;
  connectorReports: DirectJobConnectorReport[];
  manualOnlyPortalsNote: string;
  stats: {
    totalDiscovered: number;
    verified24hCount: number;
    unverifiedDateCount: number;
    olderCount: number;
    withPublicHrEmailCount: number;
  };
}

interface ScoreMatchesResponse {
  scores: Record<
    string,
    {
      matchScore: number;
      matchedSkills: string[];
      missingSkills: string[];
      matchExplanation: string;
      matchReport: MatchReport;
      scoredBy: 'gemini' | 'cache' | 'fallback';
    }
  >;
  geminiCallsUsed: number;
}

const INITIAL_STEPS: DiscoveryStep[] = [
  { id: 'analyze', label: 'Analysing your resume.', status: 'pending' },
  { id: 'roles', label: 'Identifying suitable job roles.', status: 'pending' },
  { id: 'search', label: 'Searching recent job postings.', status: 'pending' },
  { id: 'dates', label: 'Verifying posting dates.', status: 'pending' },
  { id: 'links', label: 'Preparing direct application links.', status: 'pending' },
  { id: 'hr', label: 'Finding publicly listed HR contact information.', status: 'pending' },
  { id: 'score', label: 'Calculating skill match scores.', status: 'pending' },
];

const PAGE_SIZE = 10;

function extractNumericSalaryValue(salaryRange: string): number {
  if (!salaryRange || salaryRange.toLowerCase().includes('not disclosed')) return -1;
  const nums = salaryRange.match(/\d+(?:\.\d+)?/g)?.map(Number).filter((n) => !Number.isNaN(n)) || [];
  if (nums.length === 0) return -1;
  const maxVal = Math.max(...nums);
  // Normalize rough LPA vs USD/monthly so sorting stays sensible
  if (salaryRange.toLowerCase().includes('lpa') || salaryRange.includes('₹')) return maxVal;
  if (salaryRange.includes('$') && maxVal > 1000) return Math.round((maxVal * 84) / 100000);
  return maxVal;
}

function extractExperienceDelta(expRange: string, candidateYears: number | null): number {
  if (candidateYears === null || !expRange || expRange.toLowerCase().includes('not specified')) {
    return 99;
  }
  const nums = expRange.match(/\d+(?:\.\d+)?/g)?.map(Number).filter((n) => !Number.isNaN(n)) || [];
  if (nums.length === 0) return 99;
  const minY = nums[0];
  const maxY = nums.length > 1 ? nums[1] : minY + 3;
  if (candidateYears >= minY && candidateYears <= maxY) return 0;
  return Math.min(Math.abs(candidateYears - minY), Math.abs(candidateYears - maxY));
}

function buildEditableResumeState(
  resume: ResumeRecord | null,
  profile: {
    fullName?: string;
    email?: string;
    mobile?: string;
    currentCity?: string;
    currentDesignation?: string;
    totalExperienceYears?: number;
  } | null
): {
  fullName: string;
  email: string;
  phone: string;
  totalYearsOfExperience: string;
  currentDesignation: string;
  currentLocation: string;
  previousCompanies: string;
  technicalSkills: string;
  educationSummary: string;
  projectsSummary: string;
} {
  const ex = resume?.extractedData;
  const companies = (ex?.employmentHistory || []).map((e) => e.company).filter(Boolean);
  const currentTitle =
    ex?.employmentHistory?.find((e) => e.isCurrent)?.jobTitle ||
    ex?.employmentHistory?.[0]?.jobTitle ||
    profile?.currentDesignation ||
    '';
  const allSkills = Array.from(
    new Set([
      ...(ex?.technicalSkills || []),
      ...(ex?.automationTestingSkills || []),
      ...(ex?.programmingLanguages || []),
      ...(ex?.frameworks || []),
      ...(ex?.toolsAndTechnologies || []),
    ])
  );
  const educationLines = (ex?.education || [])
    .map((ed) => [ed.degree, ed.fieldOfStudy, ed.institution, ed.graduationYear].filter(Boolean).join(', '))
    .filter(Boolean);
  const projectLines = (ex?.projects || [])
    .map((p) => (p.name ? `${p.name}${p.description ? `: ${p.description}` : ''}` : ''))
    .filter(Boolean);

  return {
    fullName: ex?.fullName || profile?.fullName || '',
    email: ex?.email || profile?.email || '',
    phone: ex?.phone || profile?.mobile || '',
    totalYearsOfExperience:
      ex?.totalYearsOfExperience !== null && ex?.totalYearsOfExperience !== undefined
        ? String(ex.totalYearsOfExperience)
        : profile?.totalExperienceYears !== undefined && profile.totalExperienceYears > 0
          ? String(profile.totalExperienceYears)
          : '',
    currentDesignation: currentTitle,
    currentLocation: ex?.currentLocation || profile?.currentCity || '',
    previousCompanies: companies.join(', '),
    technicalSkills: allSkills.join(', '),
    educationSummary: educationLines.join(' | '),
    projectsSummary: projectLines.join(' | '),
  };
}

export function DirectJobLinksScreen() {
  const {
    firebaseUser,
    profile,
    preferences,
    resumes,
    activeMasterResume,
    directJobSearches,
    directJobResults,
    savedDirectJobs,
    emailHistory,
    notify,
  } = useApp();

  const [stage, setStage] = useState<Stage>(() => (directJobResults.length > 0 ? 'results' : 'upload'));
  const [activeTab, setActiveTab] = useState<ResultsTab>('latest');

  // Stage 1 — Resume selection, upload, and editable extracted details
  const [selectedResumeId, setSelectedResumeId] = useState<string>(activeMasterResume?.id || '');
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [uploadedExtracted, setUploadedExtracted] = useState<ExtractedResumeData | null>(null);
  const [isParsingUpload, setIsParsingUpload] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [isSavingEdits, setIsSavingEdits] = useState(false);
  const [showFiltersMobile, setShowFiltersMobile] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const selectedResume = useMemo(
    () => resumes.find((r) => r.id === selectedResumeId) || activeMasterResume || null,
    [activeMasterResume, resumes, selectedResumeId]
  );

  const [formFields, setFormFields] = useState(() =>
    buildEditableResumeState(selectedResume, profile)
  );

  // Sync default resume selection when resumes load asynchronously
  useEffect(() => {
    if (!selectedResumeId && activeMasterResume?.id) {
      setSelectedResumeId(activeMasterResume.id);
    }
  }, [activeMasterResume, selectedResumeId]);

  // Refresh editable preview whenever user picks a different existing resume (unless freshly uploaded)
  const syncFormFromResume = (targetResume: ResumeRecord | null) => {
    setFormFields(buildEditableResumeState(targetResume, profile));
  };

  // Stage 2 — Truthful discovery steps
  const [steps, setSteps] = useState<DiscoveryStep[]>(INITIAL_STEPS);
  const [searchError, setSearchError] = useState('');
  const [activeSearchSessionId, setActiveSearchSessionId] = useState<string>(
    directJobSearches[0]?.id || ''
  );
  const [connectorReports, setConnectorReports] = useState<DirectJobConnectorReport[]>([]);
  const [manualOnlyNote, setManualOnlyNote] = useState(
    'Searched only permitted public APIs and authorized ATS feeds (Greenhouse, Lever, Remotive, Jobicy APAC, Authorized Sandbox ATS). Closed portals like LinkedIn, Naukri, Indeed, Foundit, and Instahyre are not scraped to respect platform terms.'
  );
  const [sessionJobsLocal, setSessionJobsLocal] = useState<DirectJobResult[]>([]);

  // Stage 3 — Filters, Sorting, Pagination, Modals
  const [searchQuery, setSearchQuery] = useState('');
  const [freshnessFilter, setFreshnessFilter] = useState<FreshnessFilter>('verified_24h');
  const [minMatchFilter, setMinMatchFilter] = useState<number>(0);
  const [locationFilter, setLocationFilter] = useState<string>('all');
  const [workModeFilter, setWorkModeFilter] = useState<string>('all');
  const [salaryOnlyFilter, setSalaryOnlyFilter] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<SortKey>('newest');
  const [page, setPage] = useState(1);

  const [detailJob, setDetailJob] = useState<DirectJobResult | null>(null);
  const [emailComposerJob, setEmailComposerJob] = useState<DirectJobResult | null>(null);

  // Derive active search session metadata (latest from Firestore or local)
  const latestSearchSession = useMemo(() => {
    if (activeSearchSessionId) {
      return directJobSearches.find((s) => s.id === activeSearchSessionId) || directJobSearches[0] || null;
    }
    return directJobSearches[0] || null;
  }, [activeSearchSessionId, directJobSearches]);

  // Combine Firestore results for latest search session (or local immediate fallback right after search)
  const activeResults: DirectJobResult[] = useMemo(() => {
    if (sessionJobsLocal.length > 0) return sessionJobsLocal;
    if (!latestSearchSession) return directJobResults;
    const forSession = directJobResults.filter((j) => j.searchId === latestSearchSession.id);
    return forSession.length > 0 ? forSession : directJobResults;
  }, [directJobResults, latestSearchSession, sessionJobsLocal]);

  // Saved job lookup map by jobId / sourceJobId / originalJobUrl
  const savedMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of savedDirectJobs) {
      if (s.jobId) map.set(s.jobId, s.id);
      if (s.originalJobUrl) map.set(s.originalJobUrl.toLowerCase(), s.id);
    }
    return map;
  }, [savedDirectJobs]);

  const getSavedDocId = (job: DirectJobResult): string | undefined => {
    return savedMap.get(job.id) || savedMap.get(job.sourceJobId) || savedMap.get(job.originalJobUrl.toLowerCase());
  };

  // Build normalized Edited ExtractedResumeData object (never inventing missing contact info)
  const effectiveResumeData = useMemo((): Partial<ExtractedResumeData> => {
    const base: Partial<ExtractedResumeData> = uploadedExtracted || selectedResume?.extractedData || {};
    const parsedExp = formFields.totalYearsOfExperience.trim()
      ? Number(formFields.totalYearsOfExperience)
      : null;
    const skillsList = formFields.technicalSkills
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const companiesList = formFields.previousCompanies
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const employmentHistory =
      base.employmentHistory && base.employmentHistory.length > 0
        ? base.employmentHistory.map((item, idx) =>
            idx === 0 && formFields.currentDesignation.trim()
              ? { ...item, jobTitle: formFields.currentDesignation.trim() }
              : item
          )
        : companiesList.map((company, idx) => ({
            company,
            jobTitle: idx === 0 ? formFields.currentDesignation.trim() || 'Team Member' : 'Previous Role',
            location: formFields.currentLocation.trim(),
            startDate: '',
            endDate: idx === 0 ? 'Present' : '',
            isCurrent: idx === 0,
            highlights: [] as string[],
          }));

    return {
      ...base,
      fullName: formFields.fullName.trim(),
      email: formFields.email.trim(),
      phone: formFields.phone.trim(),
      currentLocation: formFields.currentLocation.trim(),
      totalYearsOfExperience: parsedExp !== null && !Number.isNaN(parsedExp) ? parsedExp : null,
      technicalSkills: skillsList,
      employmentHistory,
    };
  }, [formFields, selectedResume, uploadedExtracted]);

  // Handle PDF/DOC/DOCX upload & Gemini parsing
  const handleFileUpload = async (file: File) => {
    if (!firebaseUser) return;
    const lowerName = file.name.toLowerCase();
    const validExt = lowerName.endsWith('.pdf') || lowerName.endsWith('.doc') || lowerName.endsWith('.docx');
    if (!validExt) {
      setUploadError('Please upload a PDF, DOC, or DOCX resume file.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setUploadError('Resume file exceeds the 10 MB limit.');
      return;
    }

    setUploadError('');
    setIsParsingUpload(true);
    try {
      const resp = await apiUploadResume<{
        fileName: string;
        fileType: string;
        fileSizeBytes: number;
        rawText: string;
        extractedData: ExtractedResumeData;
      }>(file);

      const nextVersion = resumes.reduce((max, r) => Math.max(max, r.versionNumber || 0), 0) + 1;
      const newResumeId = await createResumeVersion(firebaseUser.uid, {
        file,
        fileName: resp.fileName || file.name,
        fileType: resp.fileType || file.type || 'application/pdf',
        fileSizeBytes: resp.fileSizeBytes || file.size,
        versionNumber: nextVersion,
        label: `Direct Jobs Upload v${nextVersion}`,
        isMaster: resumes.length === 0,
        isActive: resumes.length === 0,
        rawText: resp.rawText,
        extractedData: resp.extractedData,
        userVerified: false,
      });

      setUploadedFile(file);
      setUploadedExtracted(resp.extractedData);
      setSelectedResumeId(newResumeId);
      setFormFields(
        buildEditableResumeState(
          {
            id: newResumeId,
            uid: firebaseUser.uid,
            fileName: file.name,
            fileType: file.type,
            fileSizeBytes: file.size,
            versionNumber: nextVersion,
            label: `Direct Jobs Upload v${nextVersion}`,
            isMaster: resumes.length === 0,
            isActive: resumes.length === 0,
            extractedData: resp.extractedData,
            userVerified: false,
          },
          profile
        )
      );
      notify('success', `Resume "${file.name}" parsed. Review extracted details below before searching.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Resume parsing failed.';
      setUploadError(msg);
      notify('error', msg);
    } finally {
      setIsParsingUpload(false);
    }
  };

  const handleSaveExtractedEdits = async () => {
    if (!firebaseUser || !selectedResume) return;
    setIsSavingEdits(true);
    try {
      await updateResumeRecord(firebaseUser.uid, selectedResume.id, {
        extractedData: {
          fullName: effectiveResumeData.fullName || '',
          email: effectiveResumeData.email || '',
          phone: effectiveResumeData.phone || '',
          currentLocation: effectiveResumeData.currentLocation || '',
          professionalSummary: effectiveResumeData.professionalSummary || '',
          totalYearsOfExperience: effectiveResumeData.totalYearsOfExperience ?? null,
          noticePeriod: effectiveResumeData.noticePeriod || '',
          technicalSkills: effectiveResumeData.technicalSkills || [],
          automationTestingSkills: effectiveResumeData.automationTestingSkills || [],
          programmingLanguages: effectiveResumeData.programmingLanguages || [],
          frameworks: effectiveResumeData.frameworks || [],
          toolsAndTechnologies: effectiveResumeData.toolsAndTechnologies || [],
          employmentHistory: effectiveResumeData.employmentHistory || [],
          projects: effectiveResumeData.projects || [],
          education: effectiveResumeData.education || [],
          certifications: effectiveResumeData.certifications || [],
          achievements: effectiveResumeData.achievements || [],
          missingOrUncertainFields: effectiveResumeData.missingOrUncertainFields || [],
        },
        userVerified: true,
      });
      notify('success', 'Corrected resume details saved to your ApplyPilot AI profile.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not save resume edits.');
    } finally {
      setIsSavingEdits(false);
    }
  };

  const updateStep = (id: string, status: StepStatus, detail?: string) => {
    setSteps((prev) =>
      prev.map((s) => (s.id === id ? { ...s, status, detail: detail !== undefined ? detail : s.detail } : s))
    );
  };

  // Stage 2 — Real Sequential Backend Job Discovery Pipeline (No Fabricated Progress)
  const handleFindLatestJobs = async () => {
    if (!firebaseUser) return;

    const hasResumeContent =
      Boolean(formFields.fullName.trim()) ||
      Boolean(formFields.technicalSkills.trim()) ||
      Boolean(formFields.currentDesignation.trim()) ||
      Boolean(selectedResume?.extractedData);

    if (!hasResumeContent) {
      setUploadError('Please upload a resume or select an existing ApplyPilot AI profile resume first.');
      return;
    }

    setUploadError('');
    setSearchError('');
    setSteps(INITIAL_STEPS.map((s) => ({ ...s, status: 'pending', detail: undefined })));
    setStage('searching');

    try {
      // Step 1 & 2: Validate resume + analyze candidate roles via Gemini backend
      updateStep('analyze', 'in_progress');
      updateStep('roles', 'in_progress');

      const effectiveProfile = {
        ...(profile || {}),
        fullName: formFields.fullName.trim() || profile?.fullName || '',
        email: formFields.email.trim() || profile?.email || '',
        mobile: formFields.phone.trim() || profile?.mobile || '',
        currentCity: formFields.currentLocation.trim() || profile?.currentCity || '',
        currentDesignation: formFields.currentDesignation.trim() || profile?.currentDesignation || '',
        totalExperienceYears:
          effectiveResumeData.totalYearsOfExperience ?? profile?.totalExperienceYears ?? 0,
      };

      const roleResp = await apiJson<RoleProfileResponse>('/api/direct-jobs/analyze-profile', {
        method: 'POST',
        body: {
          resumeData: effectiveResumeData,
          profile: effectiveProfile,
          preferences: preferences || {},
        },
      });

      const rp = roleResp.roleProfile;
      updateStep('analyze', 'completed', `${rp.coreSkills.length} verified skills extracted`);
      updateStep(
        'roles',
        'completed',
        `${rp.primaryRole}${rp.secondaryRoles.length ? ` · ${rp.secondaryRoles.slice(0, 2).join(', ')}` : ''}`
      );

      // Step 3–6: Real backend discovery across permitted feeds + IST 24h verification + direct links + public HR email extraction
      updateStep('search', 'in_progress');
      const searchResp = await apiJson<SearchPostingsResponse>('/api/direct-jobs/search-postings', {
        method: 'POST',
        body: {
          primaryRole: rp.primaryRole,
          secondaryRoles: rp.secondaryRoles,
          searchQueries: rp.searchQueries,
          skills: rp.coreSkills,
          preferredLocations: rp.preferredLocations,
          includeSandbox: true,
        },
      });

      setConnectorReports(searchResp.connectorReports || []);
      if (searchResp.manualOnlyPortalsNote) {
        setManualOnlyNote(searchResp.manualOnlyPortalsNote);
      }

      updateStep('search', 'completed', `${searchResp.stats.totalDiscovered} postings fetched across permitted feeds`);
      updateStep(
        'dates',
        'completed',
        `${searchResp.stats.verified24hCount} verified in past 24h (IST) · ${searchResp.stats.unverifiedDateCount} unverified date`
      );
      updateStep('links', 'completed', `${searchResp.jobs.length} direct application URLs verified`);
      updateStep(
        'hr',
        'completed',
        `${searchResp.stats.withPublicHrEmailCount} publicly listed HR email(s) found`
      );

      // Step 7: Score job matches via Gemini + cached fallback
      updateStep('score', 'in_progress');
      let mergedJobs = searchResp.jobs;

      if (searchResp.jobs.length > 0) {
        const scoreResp = await apiJson<ScoreMatchesResponse>('/api/direct-jobs/score-matches', {
          method: 'POST',
          body: {
            jobs: searchResp.jobs.map((j) => ({
              sourceJobId: j.sourceJobId,
              title: j.title,
              company: j.company,
              location: j.location,
              workMode: j.workMode,
              salaryRange: j.salaryRange,
              experienceRange: j.experienceRange,
              description: j.description,
              descriptionHash: j.descriptionHash,
            })),
            profile: effectiveProfile,
            preferences: preferences || {},
            resumeData: effectiveResumeData,
            primaryRole: rp.primaryRole,
            secondaryRoles: rp.secondaryRoles,
          },
        });

        mergedJobs = searchResp.jobs.map((j) => {
          const scored = scoreResp.scores[j.sourceJobId];
          if (!scored) return j;
          return {
            ...j,
            matchScore: scored.matchScore,
            matchedSkills: scored.matchedSkills,
            missingSkills: scored.missingSkills,
            matchExplanation: scored.matchExplanation,
            matchReport: scored.matchReport,
          };
        });
      }

      // Persist search session & results to Firestore
      const searchId = await createDirectJobSearchSession(firebaseUser.uid, {
        resumeId: selectedResume?.id || 'uploaded',
        resumeFileName: uploadedFile?.name || selectedResume?.fileName || 'Verified Resume',
        primaryRole: rp.primaryRole,
        secondaryRoles: rp.secondaryRoles,
        derivedSearchQueries: rp.searchQueries,
        skills: rp.coreSkills,
        preferredLocations: rp.preferredLocations,
        windowStartIso: searchResp.window.windowStartIso,
        windowEndIso: searchResp.window.windowEndIso,
        windowStartIst: searchResp.window.windowStartIst,
        windowEndIst: searchResp.window.windowEndIst,
        timezone: searchResp.window.timezone,
        totalDiscovered: searchResp.stats.totalDiscovered,
        verified24hCount: searchResp.stats.verified24hCount,
        unverifiedDateCount: searchResp.stats.unverifiedDateCount,
        olderCount: searchResp.stats.olderCount,
        sourcesSearched: (searchResp.connectorReports || []).map((r) => r.sourceName),
        status: 'completed',
      });

      const createdIds = await persistDirectJobResultsBatch(firebaseUser.uid, searchId, mergedJobs);
      const localHydrated: DirectJobResult[] = mergedJobs.slice(0, createdIds.length).map((j, idx) => ({
        ...j,
        id: createdIds[idx],
        uid: firebaseUser.uid,
        searchId,
      }));

      setActiveSearchSessionId(searchId);
      setSessionJobsLocal(localHydrated);
      setPage(1);
      setFreshnessFilter(searchResp.stats.verified24hCount > 0 ? 'verified_24h' : 'all');
      updateStep('score', 'completed', `Scored ${localHydrated.length} opportunities`);

      setStage('results');
      setActiveTab('latest');
      notify(
        'success',
        `Found ${searchResp.stats.verified24hCount} verified past-24h job(s) matching your profile.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Job discovery failed. Please retry.';
      setSearchError(msg);
      setSteps((prev) =>
        prev.map((s) => (s.status === 'in_progress' ? { ...s, status: 'error', detail: msg } : s))
      );
      notify('error', msg);
    }
  };

  // Toggle save job in Firestore
  const handleToggleSave = async (job: DirectJobResult) => {
    if (!firebaseUser) return;
    const existingSavedId = getSavedDocId(job);
    try {
      const nowSaved = await toggleSaveDirectJob(firebaseUser.uid, job, existingSavedId);
      notify('info', nowSaved ? `Saved "${job.title}" to Saved Jobs.` : `Removed "${job.title}" from Saved Jobs.`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not update saved job.');
    }
  };

  // Unique filter options derived from active results
  const uniqueLocations = useMemo(() => {
    const locs = new Set<string>();
    for (const j of activeResults) {
      if (j.location) locs.add(j.location);
    }
    return Array.from(locs).sort();
  }, [activeResults]);

  const uniqueSources = useMemo(() => {
    const srcs = new Set<string>();
    for (const j of activeResults) {
      if (j.sourceName) srcs.add(j.sourceName);
    }
    return Array.from(srcs).sort();
  }, [activeResults]);

  // Filter & Sort active results
  const filteredJobs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const candidateYears = effectiveResumeData.totalYearsOfExperience ?? profile?.totalExperienceYears ?? null;

    const list = activeResults.filter((job) => {
      if (freshnessFilter === 'verified_24h' && job.freshnessStatus !== 'verified_24h') return false;
      if (freshnessFilter === 'unverified_date' && job.freshnessStatus !== 'unverified_date') return false;
      if (minMatchFilter > 0 && job.matchScore < minMatchFilter) return false;
      if (locationFilter !== 'all' && job.location !== locationFilter) return false;
      if (workModeFilter !== 'all' && job.workMode.toLowerCase() !== workModeFilter.toLowerCase()) return false;
      if (sourceFilter !== 'all' && job.sourceName !== sourceFilter) return false;
      if (
        salaryOnlyFilter &&
        (!job.salaryRange || job.salaryRange.toLowerCase().includes('not disclosed'))
      ) {
        return false;
      }
      if (q) {
        const hay = `${job.title} ${job.company} ${job.location} ${job.matchedSkills.join(' ')} ${job.sourceName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'match') {
        return b.matchScore - a.matchScore;
      }
      if (sortBy === 'salary') {
        return extractNumericSalaryValue(b.salaryRange) - extractNumericSalaryValue(a.salaryRange);
      }
      if (sortBy === 'experience') {
        return (
          extractExperienceDelta(a.experienceRange, candidateYears) -
          extractExperienceDelta(b.experienceRange, candidateYears)
        );
      }
      // newest first (verified_24h first, then timestamp desc)
      const rank: Record<DirectJobFreshnessStatus, number> = {
        verified_24h: 0,
        unverified_date: 1,
        older_than_24h: 2,
      };
      const rd = rank[a.freshnessStatus] - rank[b.freshnessStatus];
      if (rd !== 0) return rd;
      const tA = a.originalPostedAt ? Date.parse(a.originalPostedAt) : 0;
      const tB = b.originalPostedAt ? Date.parse(b.originalPostedAt) : 0;
      return tB - tA;
    });
  }, [
    activeResults,
    effectiveResumeData.totalYearsOfExperience,
    freshnessFilter,
    locationFilter,
    minMatchFilter,
    profile?.totalExperienceYears,
    salaryOnlyFilter,
    searchQuery,
    sortBy,
    sourceFilter,
    workModeFilter,
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredJobs.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const paginatedJobs = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredJobs.slice(start, start + PAGE_SIZE);
  }, [currentPage, filteredJobs]);

  const verified24hTotal = useMemo(
    () => activeResults.filter((j) => j.freshnessStatus === 'verified_24h').length,
    [activeResults]
  );
  const unverifiedTotal = useMemo(
    () => activeResults.filter((j) => j.freshnessStatus === 'unverified_date').length,
    [activeResults]
  );

  const openEmailForSavedJob = (saved: (typeof savedDirectJobs)[number]) => {
    const existing = activeResults.find(
      (j) => j.id === saved.jobId || j.originalJobUrl.toLowerCase() === saved.originalJobUrl.toLowerCase()
    );
    if (existing) {
      setEmailComposerJob(existing);
      return;
    }
    setEmailComposerJob({
      id: saved.jobId || saved.id,
      uid: saved.uid,
      searchId: 'saved',
      title: saved.title,
      company: saved.company,
      location: saved.location,
      workMode: saved.workMode,
      employmentType: 'Full-time',
      salaryRange: saved.salaryRange,
      experienceRange: saved.experienceRange,
      sourceId: 'saved',
      sourceName: saved.sourceName,
      sourceCapability: 'permitted_public_feed',
      sourceJobId: saved.jobId || saved.id,
      originalJobUrl: saved.originalJobUrl,
      directApplicationUrl: saved.directApplicationUrl,
      description: `${saved.title} at ${saved.company} (${saved.location}). Matched skills: ${saved.matchedSkills.join(', ')}.`,
      descriptionHash: saved.id,
      originalPostedAt: '',
      postedAtIst: saved.postedAtIst,
      lastUpdatedAt: '',
      freshnessStatus: saved.freshnessStatus,
      isExpired: false,
      hrEmail: saved.hrEmail,
      hrEmailVerified: Boolean(saved.hrEmail),
      hrEmailSource: saved.hrEmail ? saved.sourceName : '',
      matchScore: saved.matchScore,
      matchedSkills: saved.matchedSkills,
      missingSkills: [],
      matchExplanation: '',
      saved: true,
    });
  };

  return (
    <div className="space-y-6">
      {/* Feature Header & Stage Switcher */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            ApplyPilot AI · Past 24 Hours (Asia/Kolkata IST) · Ready-to-Send HR Outreach
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white mt-1">
            Direct Job Links with Ready Content
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {stage === 'results' && (
            <button
              type="button"
              onClick={() => setStage('upload')}
              className="min-h-[44px] px-4 py-2 inline-flex items-center gap-2 text-xs sm:text-sm font-semibold border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer whitespace-nowrap"
            >
              <Upload className="w-4 h-4" />
              <span>Upload / Change Resume</span>
            </button>
          )}
          {stage === 'upload' && activeResults.length > 0 && (
            <button
              type="button"
              onClick={() => setStage('results')}
              className="min-h-[44px] px-4 py-2 inline-flex items-center gap-2 text-xs sm:text-sm font-semibold border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer whitespace-nowrap"
            >
              <span>View Latest Results ({activeResults.length})</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* =====================================================================
          STAGE 1: Resume Upload & Compact Editable Preview
      ===================================================================== */}
      {stage === 'upload' && (
        <div className="space-y-6">
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6 space-y-6">
            <div className="space-y-1">
              <h2 className="font-display text-lg sm:text-xl font-bold text-slate-900 dark:text-white">
                Let's find jobs that match your profile.
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400">
                Upload a PDF, DOC, or DOCX resume or pick one already saved in ApplyPilot AI. We parse your exact details with Gemini and never invent missing contact info.
              </p>
            </div>

            <div className="grid lg:grid-cols-2 gap-5">
              {/* Upload New Resume Box */}
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const f = e.dataTransfer.files?.[0];
                  if (f) void handleFileUpload(f);
                }}
                className="border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-blue-500 dark:hover:border-blue-500 rounded-xl p-5 flex flex-col items-center justify-center text-center gap-3 transition-colors bg-slate-50/60 dark:bg-slate-950/40"
              >
                <div className="w-11 h-11 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                  {isParsingUpload ? <Loader2 className="w-5 h-5 animate-spin" /> : <Upload className="w-5 h-5" />}
                </div>
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-slate-900 dark:text-white">
                    {isParsingUpload ? 'Parsing your resume with Gemini…' : 'Upload Resume (PDF, DOC, DOCX)'}
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Drag & drop here or choose a file (max 10 MB). Uploaded PDFs attach directly to HR emails.
                  </p>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleFileUpload(f);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  disabled={isParsingUpload}
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[44px] px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {isParsingUpload ? 'Extracting details…' : 'Choose Resume File'}
                </button>
                {uploadedFile && (
                  <p className="text-xs text-emerald-700 dark:text-emerald-400 font-medium">
                    Ready: {uploadedFile.name} ({Math.max(1, Math.round(uploadedFile.size / 1024))} KB)
                  </p>
                )}
              </div>

              {/* Use Existing ApplyPilot AI Profile Resume */}
              <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col justify-between gap-4">
                <div className="space-y-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                    <FileText className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    <span>Or use an existing ApplyPilot AI resume</span>
                  </div>
                  {resumes.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                      No saved resumes in your profile yet. Upload a PDF, DOC, or DOCX file on the left to get started.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      <label htmlFor="existing-resume-select" className="text-xs text-slate-500 dark:text-slate-400">
                        Select saved resume version
                      </label>
                      <select
                        id="existing-resume-select"
                        value={selectedResumeId}
                        onChange={(e) => {
                          const id = e.target.value;
                          setSelectedResumeId(id);
                          setUploadedFile(null);
                          setUploadedExtracted(null);
                          const chosen = resumes.find((r) => r.id === id) || null;
                          syncFormFromResume(chosen);
                        }}
                        className="w-full min-h-[44px] px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                      >
                        {resumes.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.label || r.fileName} (v{r.versionNumber}){r.isMaster ? ' — Master' : ''}
                          </option>
                        ))}
                      </select>
                      {selectedResume && (
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          File: <span className="font-mono">{selectedResume.fileName}</span> ·{' '}
                          {selectedResume.userVerified ? 'Verified by you' : 'Parsed — review details below'}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 flex items-start gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <span>
                    Zero fabrication guarantee: missing phone numbers, emails, or skills stay blank until you enter them.
                  </span>
                </div>
              </div>
            </div>

            {uploadError && (
              <div className="p-3.5 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{uploadError}</span>
              </div>
            )}
          </section>

          {/* Compact Editable Extracted Details Preview */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                  Extracted Candidate Profile Preview
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Verify or correct your mobile number, email, experience, skills, and location before job discovery.
                </p>
              </div>
              {selectedResume && (
                <button
                  type="button"
                  disabled={isSavingEdits}
                  onClick={() => void handleSaveExtractedEdits()}
                  className="min-h-[44px] px-3.5 py-2 inline-flex items-center gap-1.5 text-xs font-semibold border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg cursor-pointer self-start sm:self-auto"
                >
                  {isSavingEdits ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  <span>Save Edits to Profile</span>
                </button>
              )}
            </div>

            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div className="space-y-1">
                <label htmlFor="dj-fullname" className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  Full Name
                </label>
                <input
                  id="dj-fullname"
                  type="text"
                  value={formFields.fullName}
                  onChange={(e) => setFormFields((f) => ({ ...f, fullName: e.target.value }))}
                  placeholder="Not extracted — enter full name"
                  className="w-full min-h-[44px] px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="dj-email" className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  Email Address
                </label>
                <input
                  id="dj-email"
                  type="email"
                  value={formFields.email}
                  onChange={(e) => setFormFields((f) => ({ ...f, email: e.target.value }))}
                  placeholder="Not extracted — enter email"
                  className="w-full min-h-[44px] px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="dj-phone" className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  Mobile Number
                </label>
                <input
                  id="dj-phone"
                  type="tel"
                  value={formFields.phone}
                  onChange={(e) => setFormFields((f) => ({ ...f, phone: e.target.value }))}
                  placeholder="Not extracted — add if you want it in HR emails"
                  className="w-full min-h-[44px] px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="dj-designation" className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  Current Designation / Target Role
                </label>
                <input
                  id="dj-designation"
                  type="text"
                  value={formFields.currentDesignation}
                  onChange={(e) => setFormFields((f) => ({ ...f, currentDesignation: e.target.value }))}
                  placeholder="e.g., Senior SDET, Full-Stack Engineer"
                  className="w-full min-h-[44px] px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="dj-experience" className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  Total Experience (Years)
                </label>
                <input
                  id="dj-experience"
                  type="number"
                  min={0}
                  max={60}
                  step="0.5"
                  value={formFields.totalYearsOfExperience}
                  onChange={(e) => setFormFields((f) => ({ ...f, totalYearsOfExperience: e.target.value }))}
                  placeholder="e.g., 4"
                  className="w-full min-h-[44px] px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="dj-location" className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  Current / Preferred Location
                </label>
                <input
                  id="dj-location"
                  type="text"
                  value={formFields.currentLocation}
                  onChange={(e) => setFormFields((f) => ({ ...f, currentLocation: e.target.value }))}
                  placeholder="e.g., Bengaluru, Hyderabad, Remote"
                  className="w-full min-h-[44px] px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label htmlFor="dj-skills" className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  Technical Skills (comma-separated)
                </label>
                <textarea
                  id="dj-skills"
                  rows={2}
                  value={formFields.technicalSkills}
                  onChange={(e) => setFormFields((f) => ({ ...f, technicalSkills: e.target.value }))}
                  placeholder="Playwright, Java, TypeScript, React, Node.js, SQL..."
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="dj-companies" className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  Previous / Current Companies
                </label>
                <textarea
                  id="dj-companies"
                  rows={2}
                  value={formFields.previousCompanies}
                  onChange={(e) => setFormFields((f) => ({ ...f, previousCompanies: e.target.value }))}
                  placeholder="Extracted automatically from employment history"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
            </div>

            {(formFields.educationSummary || formFields.projectsSummary) && (
              <div className="grid sm:grid-cols-2 gap-4 pt-2 border-t border-slate-200 dark:border-slate-800 text-xs">
                <div>
                  <span className="font-semibold text-slate-700 dark:text-slate-300">Education: </span>
                  <span className="text-slate-600 dark:text-slate-400">
                    {formFields.educationSummary || 'Not extracted'}
                  </span>
                </div>
                <div>
                  <span className="font-semibold text-slate-700 dark:text-slate-300">Relevant Projects: </span>
                  <span className="text-slate-600 dark:text-slate-400">
                    {formFields.projectsSummary || 'Not extracted'}
                  </span>
                </div>
              </div>
            )}

            {/* Stage 2 Prominent CTA */}
            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Searches permitted public ATS boards & feeds for openings posted in the past 24 hours (Asia/Kolkata IST).
              </p>
              <button
                type="button"
                disabled={isParsingUpload}
                onClick={() => void handleFindLatestJobs()}
                className="min-h-[48px] px-6 py-3 inline-flex items-center justify-center gap-2 text-sm font-bold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-xl transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <span>Find My Latest Jobs →</span>
              </button>
            </div>
          </section>
        </div>
      )}

      {/* =====================================================================
          STAGE 2: Honest Real-Time Progress Checklist (No Fabricated Percentages)
      ===================================================================== */}
      {stage === 'searching' && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 sm:p-8 max-w-2xl mx-auto space-y-6">
          <div className="space-y-1.5">
            <h2 className="font-display text-xl font-bold text-slate-900 dark:text-white">
              Discovering your latest job opportunities…
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400">
              Each step below updates strictly when its corresponding backend request finishes.
            </p>
          </div>

          <ol className="space-y-3">
            {steps.map((step) => (
              <li
                key={step.id}
                className="flex items-start gap-3 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40"
              >
                <div className="mt-0.5 shrink-0">
                  {step.status === 'completed' ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                  ) : step.status === 'in_progress' ? (
                    <Loader2 className="w-5 h-5 text-blue-600 dark:text-blue-400 animate-spin" />
                  ) : step.status === 'error' ? (
                    <AlertCircle className="w-5 h-5 text-red-600 dark:text-red-400" />
                  ) : (
                    <Circle className="w-5 h-5 text-slate-300 dark:text-slate-700" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div
                    className={`text-sm font-medium ${
                      step.status === 'completed'
                        ? 'text-slate-900 dark:text-white'
                        : step.status === 'in_progress'
                          ? 'text-blue-700 dark:text-blue-400 font-semibold'
                          : step.status === 'error'
                            ? 'text-red-700 dark:text-red-400'
                            : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {step.label}
                  </div>
                  {step.detail && (
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                      {step.detail}
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ol>

          {searchError && (
            <div className="p-4 rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 space-y-3 text-xs text-red-700 dark:text-red-300">
              <div className="font-semibold">Discovery interrupted: {searchError}</div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleFindLatestJobs()}
                  className="min-h-[44px] px-4 py-2 font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg cursor-pointer"
                >
                  Retry Discovery
                </button>
                <button
                  type="button"
                  onClick={() => setStage('upload')}
                  className="min-h-[44px] px-4 py-2 font-semibold border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-lg cursor-pointer"
                >
                  Back to Resume Preview
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* =====================================================================
          STAGE 3: Job Discovery Dashboard (Desktop 9-Col Table + Mobile Cards)
      ===================================================================== */}
      {stage === 'results' && (
        <div className="space-y-5">
          {/* IST 24-Hour Window Banner & KPI Summary */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <Clock className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                  <span className="font-semibold text-slate-900 dark:text-white">24-Hour Discovery Window (Asia/Kolkata IST)</span>
                  {latestSearchSession && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {latestSearchSession.windowStartIst} → {latestSearchSession.windowEndIst}
                      </span>
                    </>
                  )}
                </div>
                {latestSearchSession && (
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Matched for <strong className="text-slate-900 dark:text-slate-100">{latestSearchSession.primaryRole}</strong>
                    {latestSearchSession.secondaryRoles.length > 0 && (
                      <span> · {latestSearchSession.secondaryRoles.slice(0, 3).join(', ')}</span>
                    )}
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={() => void handleFindLatestJobs()}
                className="min-h-[44px] px-4 py-2 inline-flex items-center justify-center gap-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg cursor-pointer whitespace-nowrap self-start lg:self-auto"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Refresh Past-24h Jobs</span>
              </button>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-3 border-t border-slate-200 dark:border-slate-800">
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800">
                <div className="text-xs text-slate-500 dark:text-slate-400">Verified Past 24h</div>
                <div className="font-mono text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400 mt-1">
                  {verified24hTotal}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800">
                <div className="text-xs text-slate-500 dark:text-slate-400">Unverified Posting Dates</div>
                <div className="font-mono text-2xl font-bold tabular-nums text-amber-700 dark:text-amber-400 mt-1">
                  {unverifiedTotal}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800">
                <div className="text-xs text-slate-500 dark:text-slate-400">Saved Jobs</div>
                <div className="font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white mt-1">
                  {savedDirectJobs.length}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800">
                <div className="text-xs text-slate-500 dark:text-slate-400">Sent HR Emails</div>
                <div className="font-mono text-2xl font-bold tabular-nums text-blue-700 dark:text-blue-400 mt-1">
                  {emailHistory.filter((e) => e.status === 'sent').length}
                </div>
              </div>
            </div>

            {/* Honest Source Coverage Disclosure */}
            <div className="text-xs text-slate-500 dark:text-slate-400 flex items-start gap-2 leading-relaxed">
              <Info className="w-4 h-4 shrink-0 mt-0.5 text-slate-400" />
              <div>
                <span>{manualOnlyNote}</span>
                {connectorReports.length > 0 && (
                  <span className="ml-1 font-mono text-[11px]">
                    ({connectorReports.map((c) => `${c.sourceName}: ${c.totalFetched}`).join(' · ')})
                  </span>
                )}
              </div>
            </div>
          </section>

          {/* Primary Tabs: Latest Jobs | Saved Jobs | Sent HR Emails */}
          <div className="flex items-center gap-1 border-b border-slate-200 dark:border-slate-800 overflow-x-auto">
            {[
              { id: 'latest' as const, label: `Latest Jobs (${activeResults.length})` },
              { id: 'saved' as const, label: `Saved Jobs (${savedDirectJobs.length})` },
              { id: 'emails' as const, label: `Sent HR Emails (${emailHistory.length})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`min-h-[44px] px-4 py-2.5 text-xs sm:text-sm font-semibold border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                  activeTab === tab.id
                    ? 'border-blue-600 text-blue-700 dark:text-blue-400'
                    : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* ======================== TAB 1: LATEST JOBS ======================== */}
          {activeTab === 'latest' && (
            <div className="space-y-4">
              {/* Filter & Sort Controls */}
              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
                <div className="flex flex-col sm:flex-row gap-3">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => {
                        setSearchQuery(e.target.value);
                        setPage(1);
                      }}
                      placeholder="Search role, company, skill, or location…"
                      className="w-full min-h-[44px] pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                    />
                  </div>

                  <div className="flex items-center gap-2">
                    <select
                      aria-label="Freshness filter"
                      value={freshnessFilter}
                      onChange={(e) => {
                        setFreshnessFilter(e.target.value as FreshnessFilter);
                        setPage(1);
                      }}
                      className="min-h-[44px] px-3 py-2 text-xs sm:text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100"
                    >
                      <option value="verified_24h">Past 24 Hours (Verified)</option>
                      <option value="unverified_date">Unverified Posting Dates</option>
                      <option value="all">All Discovered</option>
                    </select>

                    <button
                      type="button"
                      onClick={() => setShowFiltersMobile((v) => !v)}
                      className="lg:hidden min-h-[44px] px-3 py-2 inline-flex items-center gap-1.5 text-xs font-semibold border border-slate-300 dark:border-slate-700 rounded-lg text-slate-700 dark:text-slate-200 cursor-pointer whitespace-nowrap"
                    >
                      <SlidersHorizontal className="w-4 h-4" />
                      <span>Filters</span>
                    </button>
                  </div>
                </div>

                {/* Secondary Filters Row (Always visible on desktop, toggleable on mobile) */}
                <div
                  className={`${
                    showFiltersMobile ? 'grid' : 'hidden lg:grid'
                  } grid-cols-2 lg:grid-cols-6 gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800`}
                >
                  <select
                    aria-label="Minimum match score"
                    value={minMatchFilter}
                    onChange={(e) => {
                      setMinMatchFilter(Number(e.target.value));
                      setPage(1);
                    }}
                    className="min-h-[40px] px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100"
                  >
                    <option value={0}>Match: Any Score</option>
                    <option value={60}>Match: 60%+</option>
                    <option value={70}>Match: 70%+</option>
                    <option value={80}>Match: 80%+</option>
                  </select>

                  <select
                    aria-label="Location filter"
                    value={locationFilter}
                    onChange={(e) => {
                      setLocationFilter(e.target.value);
                      setPage(1);
                    }}
                    className="min-h-[40px] px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100"
                  >
                    <option value="all">Location: All</option>
                    {uniqueLocations.map((loc) => (
                      <option key={loc} value={loc}>
                        {loc}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label="Work mode filter"
                    value={workModeFilter}
                    onChange={(e) => {
                      setWorkModeFilter(e.target.value);
                      setPage(1);
                    }}
                    className="min-h-[40px] px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100"
                  >
                    <option value="all">Work Mode: All</option>
                    <option value="Remote">Remote</option>
                    <option value="Hybrid">Hybrid</option>
                    <option value="Office">Office</option>
                  </select>

                  <select
                    aria-label="Job source filter"
                    value={sourceFilter}
                    onChange={(e) => {
                      setSourceFilter(e.target.value);
                      setPage(1);
                    }}
                    className="min-h-[40px] px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100"
                  >
                    <option value="all">Source: All Feeds</option>
                    {uniqueSources.map((src) => (
                      <option key={src} value={src}>
                        {src}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label="Sort jobs"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as SortKey)}
                    className="min-h-[40px] px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100"
                  >
                    <option value="newest">Sort: Newest First</option>
                    <option value="match">Sort: Highest Match Score</option>
                    <option value="salary">Sort: Published Salary</option>
                    <option value="experience">Sort: Experience Fit</option>
                  </select>

                  <label className="min-h-[40px] px-2.5 py-1.5 inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 rounded-lg cursor-pointer">
                    <input
                      type="checkbox"
                      checked={salaryOnlyFilter}
                      onChange={(e) => {
                        setSalaryOnlyFilter(e.target.checked);
                        setPage(1);
                      }}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                    />
                    <span className="truncate">Salary disclosed</span>
                  </label>
                </div>
              </section>

              {filteredJobs.length === 0 ? (
                <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center space-y-3">
                  <Search className="w-8 h-8 text-slate-400 mx-auto" />
                  <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                    No matching openings in this view
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
                    {freshnessFilter === 'verified_24h' && unverifiedTotal > 0
                      ? 'No postings with verified 24-hour timestamps matched your current filters. You can switch to "Unverified Posting Dates" or "All Discovered" to inspect postings without an original publish timestamp.'
                      : 'Try relaxing your match score, location, or salary filters, or run a fresh discovery search.'}
                  </p>
                  <div className="flex flex-wrap justify-center gap-2 pt-1">
                    {freshnessFilter !== 'all' && (
                      <button
                        type="button"
                        onClick={() => setFreshnessFilter('all')}
                        className="min-h-[44px] px-4 py-2 text-xs font-semibold border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        Show All Discovered ({activeResults.length})
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setMinMatchFilter(0);
                        setLocationFilter('all');
                        setWorkModeFilter('all');
                        setSourceFilter('all');
                        setSalaryOnlyFilter(false);
                      }}
                      className="min-h-[44px] px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg cursor-pointer"
                    >
                      Reset Filters
                    </button>
                  </div>
                </section>
              ) : (
                <>
                  {/* DESKTOP 9-COLUMN TABLE (lg+) */}
                  <section className="hidden lg:block bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                            <th className="py-3 px-4">Company</th>
                            <th className="py-3 px-4">Job Role</th>
                            <th className="py-3 px-4">Salary</th>
                            <th className="py-3 px-4">Experience</th>
                            <th className="py-3 px-4">Location</th>
                            <th className="py-3 px-4">Posted</th>
                            <th className="py-3 px-4 text-right">Match Score</th>
                            <th className="py-3 px-4">Matched Skills</th>
                            <th className="py-3 px-4 text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                          {paginatedJobs.map((job) => {
                            const isSaved = Boolean(getSavedDocId(job));
                            return (
                              <tr
                                key={job.id}
                                className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors align-top"
                              >
                                <td className="py-3.5 px-4 max-w-[160px]">
                                  <div className="font-semibold text-slate-900 dark:text-white leading-snug">
                                    {job.company}
                                  </div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                    {job.sourceName}
                                  </div>
                                </td>
                                <td className="py-3.5 px-4 max-w-[220px]">
                                  <button
                                    type="button"
                                    onClick={() => setDetailJob(job)}
                                    className="text-left font-semibold text-slate-900 dark:text-white hover:text-blue-600 dark:hover:text-blue-400 leading-snug cursor-pointer"
                                  >
                                    {job.title}
                                  </button>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                    {job.hrEmailVerified
                                      ? `Public HR: ${job.hrEmail}`
                                      : 'HR email not publicly listed'}
                                  </div>
                                </td>
                                <td className="py-3.5 px-4 font-mono tabular-nums whitespace-nowrap text-slate-700 dark:text-slate-300">
                                  {job.salaryRange || 'Not disclosed'}
                                </td>
                                <td className="py-3.5 px-4 font-mono tabular-nums whitespace-nowrap text-slate-700 dark:text-slate-300">
                                  {job.experienceRange || 'Not specified'}
                                </td>
                                <td className="py-3.5 px-4 max-w-[140px]">
                                  <div className="text-slate-800 dark:text-slate-200">{job.location}</div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{job.workMode}</div>
                                </td>
                                <td className="py-3.5 px-4 whitespace-nowrap">
                                  <div className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                                    {job.postedAtIst}
                                  </div>
                                  <div
                                    className={`text-[11px] mt-0.5 ${
                                      job.freshnessStatus === 'verified_24h'
                                        ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                        : 'text-amber-700 dark:text-amber-400'
                                    }`}
                                  >
                                    {job.freshnessStatus === 'verified_24h'
                                      ? 'Verified <24h'
                                      : job.freshnessStatus === 'unverified_date'
                                        ? 'Date unverified'
                                        : 'Older than 24h'}
                                  </div>
                                </td>
                                <td className="py-3.5 px-4 text-right whitespace-nowrap">
                                  <span
                                    className={`font-mono text-sm font-bold tabular-nums ${
                                      job.matchScore >= 80
                                        ? 'text-emerald-700 dark:text-emerald-400'
                                        : job.matchScore >= 65
                                          ? 'text-blue-700 dark:text-blue-400'
                                          : 'text-amber-700 dark:text-amber-400'
                                    }`}
                                  >
                                    {job.matchScore}%
                                  </span>
                                </td>
                                <td className="py-3.5 px-4 max-w-[200px]">
                                  <div className="text-slate-700 dark:text-slate-300 leading-relaxed">
                                    {job.matchedSkills.length > 0
                                      ? job.matchedSkills.slice(0, 5).join(' · ')
                                      : 'View details'}
                                  </div>
                                  {job.missingSkills.length > 0 && (
                                    <div className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
                                      Gap: {job.missingSkills.slice(0, 2).join(', ')}
                                    </div>
                                  )}
                                </td>
                                <td className="py-3.5 px-4 text-right whitespace-nowrap">
                                  <div className="inline-flex items-center gap-1.5">
                                    <a
                                      href={job.directApplicationUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="px-2.5 py-1.5 inline-flex items-center gap-1 font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
                                    >
                                      <span>Apply</span>
                                      <ExternalLink className="w-3 h-3" />
                                    </a>
                                    <button
                                      type="button"
                                      onClick={() => setEmailComposerJob(job)}
                                      className="px-2.5 py-1.5 inline-flex items-center gap-1 font-semibold text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg cursor-pointer"
                                    >
                                      <Mail className="w-3 h-3" />
                                      <span>Email HR</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setDetailJob(job)}
                                      aria-label={`View details for ${job.title}`}
                                      className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-white rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                                    >
                                      <Eye className="w-4 h-4" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleToggleSave(job)}
                                      aria-label={isSaved ? 'Remove saved job' : 'Save job'}
                                      className={`p-1.5 rounded-lg cursor-pointer ${
                                        isSaved
                                          ? 'text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/40'
                                          : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                                      }`}
                                    >
                                      {isSaved ? <BookmarkCheck className="w-4 h-4" /> : <Bookmark className="w-4 h-4" />}
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </section>

                  {/* MOBILE STACKED CARDS (<lg, Zero Horizontal Overflow, >=44px Hitboxes) */}
                  <div className="lg:hidden space-y-3">
                    {paginatedJobs.map((job) => {
                      const isSaved = Boolean(getSavedDocId(job));
                      return (
                        <article
                          key={job.id}
                          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3.5"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-slate-500 dark:text-slate-400 truncate">
                                {job.company} · {job.sourceName}
                              </div>
                              <button
                                type="button"
                                onClick={() => setDetailJob(job)}
                                className="text-left font-display text-base font-bold text-slate-900 dark:text-white leading-snug mt-0.5 cursor-pointer"
                              >
                                {job.title}
                              </button>
                            </div>
                            <div className="text-right shrink-0">
                              <div
                                className={`font-mono text-lg font-bold tabular-nums ${
                                  job.matchScore >= 80
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : job.matchScore >= 65
                                      ? 'text-blue-700 dark:text-blue-400'
                                      : 'text-amber-700 dark:text-amber-400'
                                }`}
                              >
                                {job.matchScore}%
                              </div>
                              <div className="text-[11px] text-slate-500">match</div>
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-2 text-xs text-slate-600 dark:text-slate-300">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <IndianRupee className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              <span className="font-mono tabular-nums truncate">{job.salaryRange || 'Not disclosed'}</span>
                            </div>
                            <div className="flex items-center gap-1.5 min-w-0">
                              <Briefcase className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              <span className="font-mono tabular-nums truncate">{job.experienceRange || 'Not specified'}</span>
                            </div>
                            <div className="flex items-center gap-1.5 min-w-0">
                              <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              <span className="truncate">{job.location} · {job.workMode}</span>
                            </div>
                            <div className="flex items-center gap-1.5 min-w-0">
                              <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              <span
                                className={`truncate ${
                                  job.freshnessStatus === 'verified_24h'
                                    ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                    : 'text-amber-700 dark:text-amber-400'
                                }`}
                              >
                                {job.postedAtIst}
                              </span>
                            </div>
                          </div>

                          {job.matchedSkills.length > 0 && (
                            <div className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                              <span className="font-semibold text-slate-800 dark:text-slate-200">Matched: </span>
                              {job.matchedSkills.slice(0, 5).join(' · ')}
                            </div>
                          )}

                          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                            <a
                              href={job.directApplicationUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex-1 min-h-[44px] px-3 py-2 inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg whitespace-nowrap"
                            >
                              <span>Apply Directly</span>
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                            <button
                              type="button"
                              onClick={() => setEmailComposerJob(job)}
                              className="flex-1 min-h-[44px] px-3 py-2 inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-white bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg cursor-pointer whitespace-nowrap"
                            >
                              <Mail className="w-3.5 h-3.5" />
                              <span>Email HR</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setDetailJob(job)}
                              aria-label={`View details for ${job.title}`}
                              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center border border-slate-300 dark:border-slate-700 rounded-lg text-slate-600 dark:text-slate-300 cursor-pointer"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleToggleSave(job)}
                              aria-label={isSaved ? 'Remove saved job' : 'Save job'}
                              className={`min-h-[44px] min-w-[44px] inline-flex items-center justify-center border rounded-lg cursor-pointer ${
                                isSaved
                                  ? 'border-blue-500 text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/40'
                                  : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              {isSaved ? <BookmarkCheck className="w-4 h-4" /> : <Bookmark className="w-4 h-4" />}
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>

                  {/* Pagination */}
                  {totalPages > 1 && (
                    <div className="flex items-center justify-between gap-4 pt-2 text-xs text-slate-600 dark:text-slate-400">
                      <span className="font-mono tabular-nums">
                        Showing {(currentPage - 1) * PAGE_SIZE + 1}–{Math.min(currentPage * PAGE_SIZE, filteredJobs.length)} of{' '}
                        {filteredJobs.length}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={currentPage <= 1}
                          onClick={() => setPage((p) => Math.max(1, p - 1))}
                          className="min-h-[40px] px-3 py-1.5 inline-flex items-center gap-1 border border-slate-300 dark:border-slate-700 rounded-lg disabled:opacity-40 cursor-pointer"
                        >
                          <ChevronLeft className="w-4 h-4" />
                          <span>Prev</span>
                        </button>
                        <span className="font-mono tabular-nums">
                          {currentPage} / {totalPages}
                        </span>
                        <button
                          type="button"
                          disabled={currentPage >= totalPages}
                          onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                          className="min-h-[40px] px-3 py-1.5 inline-flex items-center gap-1 border border-slate-300 dark:border-slate-700 rounded-lg disabled:opacity-40 cursor-pointer"
                        >
                          <span>Next</span>
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* ======================== TAB 2: SAVED JOBS ======================== */}
          {activeTab === 'saved' && (
            <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-200 dark:divide-slate-800">
              {savedDirectJobs.length === 0 ? (
                <div className="p-10 text-center space-y-2">
                  <Bookmark className="w-7 h-7 text-slate-400 mx-auto" />
                  <div className="text-sm font-semibold text-slate-900 dark:text-white">No saved jobs yet</div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Bookmark any discovered opening to revisit its direct application link or email HR later.
                  </p>
                </div>
              ) : (
                savedDirectJobs.map((saved) => (
                  <div
                    key={saved.id}
                    className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {saved.company} · {saved.location} · {saved.workMode} ·{' '}
                        <span className="font-mono tabular-nums font-semibold text-blue-700 dark:text-blue-400">
                          {saved.matchScore}% match
                        </span>
                      </div>
                      <div className="font-display text-base font-semibold text-slate-900 dark:text-white">
                        {saved.title}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                        {saved.salaryRange || 'Not disclosed'} · {saved.experienceRange || 'Not specified'} ·{' '}
                        {saved.postedAtIst}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <a
                        href={saved.directApplicationUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="min-h-[44px] px-3.5 py-2 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
                      >
                        <span>Apply Directly</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                      <button
                        type="button"
                        onClick={() => openEmailForSavedJob(saved)}
                        className="min-h-[44px] px-3.5 py-2 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-white bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg cursor-pointer"
                      >
                        <Mail className="w-3.5 h-3.5" />
                        <span>Email HR</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => firebaseUser && void removeSavedDirectJob(firebaseUser.uid, saved.id)}
                        aria-label={`Remove ${saved.title}`}
                        className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900/60 hover:bg-red-50 dark:hover:bg-red-950/30 rounded-lg cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </section>
          )}

          {/* ======================== TAB 3: SENT HR EMAILS ======================== */}
          {activeTab === 'emails' && (
            <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-200 dark:divide-slate-800">
              {emailHistory.length === 0 ? (
                <div className="p-10 text-center space-y-2">
                  <Mail className="w-7 h-7 text-slate-400 mx-auto" />
                  <div className="text-sm font-semibold text-slate-900 dark:text-white">No HR emails sent yet</div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Every email you send via Gmail appears here with its verified Gmail Message ID and resume attachment record.
                  </p>
                </div>
              ) : (
                emailHistory.map((item) => (
                  <div key={item.id} className="p-4 sm:p-5 space-y-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                        {item.jobTitle} · <span className="font-normal text-slate-600 dark:text-slate-300">{item.company}</span>
                      </div>
                      <span
                        className={`font-semibold ${
                          item.status === 'sent'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {item.status === 'sent' ? 'Sent via Gmail' : 'Send failed'}
                      </span>
                    </div>
                    <div className="text-slate-600 dark:text-slate-300 flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span>
                        To: <strong className="font-mono">{item.recipientEmail}</strong>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>Subject: {item.subject}</span>
                      {item.attachmentIncluded && item.attachmentFileName && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">PDF: {item.attachmentFileName}</span>
                        </>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span>{new Date(item.sentAt).toLocaleString('en-IN')}</span>
                      {item.gmailMessageId && <span>Gmail ID: {item.gmailMessageId}</span>}
                      {item.errorMessage && <span className="text-red-600 dark:text-red-400">{item.errorMessage}</span>}
                    </div>
                  </div>
                ))
              )}
            </section>
          )}
        </div>
      )}

      {/* Job Detail Drawer */}
      <DirectJobDetailDrawer
        job={detailJob}
        isSaved={detailJob ? Boolean(getSavedDocId(detailJob)) : false}
        onClose={() => setDetailJob(null)}
        onToggleSave={(j) => void handleToggleSave(j)}
        onOpenEmailComposer={(j) => {
          setDetailJob(null);
          setEmailComposerJob(j);
        }}
      />

      {/* Ready-to-Send HR Email Composer Modal */}
      <HrEmailComposerModal
        job={emailComposerJob}
        uploadedPdfFile={uploadedFile}
        selectedResume={selectedResume}
        editedResumeData={effectiveResumeData}
        onClose={() => setEmailComposerJob(null)}
      />
    </div>
  );
}
