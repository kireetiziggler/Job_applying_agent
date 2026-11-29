import { z } from 'zod';

// ---------------------------------------------------------------------------
// Connector & Compliance Taxonomy
// ---------------------------------------------------------------------------

export type ConnectorCapability =
  | 'official_api'
  | 'authorized_partner'
  | 'permitted_public_feed'
  | 'manual_handoff'
  | 'disabled';

export interface JobConnectorDefinition {
  id: string;
  name: string;
  region: string;
  capability: ConnectorCapability;
  supportsDiscovery: boolean;
  supportsAuthorizedAutoSubmit: boolean;
  requiresCredentials: boolean;
  credentialsConfigured?: boolean;
  complianceNote: string;
  baseUrl: string;
}

// ---------------------------------------------------------------------------
// Resume Extracted Structured Data (Strict No-Fabrication Schema)
// ---------------------------------------------------------------------------

export const EmploymentEntrySchema = z.object({
  company: z.string(),
  jobTitle: z.string(),
  location: z.string().default(''),
  startDate: z.string().default(''),
  endDate: z.string().default(''),
  isCurrent: z.boolean().default(false),
  highlights: z.array(z.string()).default([]),
});

export const EducationEntrySchema = z.object({
  institution: z.string(),
  degree: z.string(),
  fieldOfStudy: z.string().default(''),
  graduationYear: z.string().default(''),
  grade: z.string().default(''),
});

export const ProjectEntrySchema = z.object({
  name: z.string(),
  description: z.string().default(''),
  technologies: z.array(z.string()).default([]),
  url: z.string().default(''),
});

export const ExtractedResumeSchema = z.object({
  fullName: z.string().default(''),
  email: z.string().default(''),
  phone: z.string().default(''),
  currentLocation: z.string().default(''),
  professionalSummary: z.string().default(''),
  totalYearsOfExperience: z.number().min(0).max(60).nullable().default(null),
  noticePeriod: z.string().default(''),
  employmentHistory: z.array(EmploymentEntrySchema).default([]),
  technicalSkills: z.array(z.string()).default([]),
  automationTestingSkills: z.array(z.string()).default([]),
  programmingLanguages: z.array(z.string()).default([]),
  frameworks: z.array(z.string()).default([]),
  toolsAndTechnologies: z.array(z.string()).default([]),
  certifications: z.array(z.string()).default([]),
  education: z.array(EducationEntrySchema).default([]),
  projects: z.array(ProjectEntrySchema).default([]),
  achievements: z.array(z.string()).default([]),
  missingOrUncertainFields: z.array(z.string()).default([]),
});

export type ExtractedResumeData = z.infer<typeof ExtractedResumeSchema>;

// ---------------------------------------------------------------------------
// Core Multi-User Entities
// ---------------------------------------------------------------------------

export interface UserAccount {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  onboardingCompleted: boolean;
  onboardingStep?: number;
  themePreference?: 'light' | 'dark' | 'system';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface UserProfile {
  uid: string;
  fullName: string;
  email: string;
  mobile: string;
  currentCity: string;
  state: string;
  country: string;
  currentCompany: string;
  currentDesignation: string;
  totalExperienceYears: number;
  currentCtcLpa: number;
  expectedCtcLpa: number;
  noticePeriodDays: number;
  lastWorkingDate: string;
  earliestJoiningDate: string;
  preferredEmploymentTypes: string[];
  willingToRelocate: boolean;
  workAuthorization: string;
  preferredWorkMode: 'Remote' | 'Hybrid' | 'Office' | 'Flexible';
  linkedinUrl: string;
  githubUrl: string;
  portfolioUrl: string;
  summary: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface JobPreferences {
  uid: string;
  targetJobTitles: string[];
  primaryRole: string;
  secondaryRoles: string[];
  requiredSkills: string[];
  optionalSkills: string[];
  minExperienceYears: number;
  maxExperienceYears: number;
  minSalaryLpa: number;
  maxSalaryLpa: number;
  preferredLocations: string[];
  workModes: string[];
  companyType: 'Product-based' | 'Service-based' | 'Both';
  preferredIndustries: string[];
  companyExclusions: string[];
  employmentTypes: string[];
  willingToRelocate: boolean;
  maxDailyApplications: number;
  minMatchScore: number;
  resumeTailoringMode: 'conservative' | 'balanced' | 'keyword_focused';
  autoPrepareCoverLetter: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ResumeRecord {
  id: string;
  uid: string;
  fileName: string;
  fileType: string;
  fileSizeBytes: number;
  versionNumber: number;
  label: string;
  isMaster: boolean;
  isActive: boolean;
  targetJobId?: string;
  storagePath?: string;
  rawText?: string;
  tailoredMarkdown?: string;
  extractedData?: ExtractedResumeData;
  userVerified: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type QuestionStatus = 'approved' | 'suggested' | 'needs_user_input';

export interface QuestionBankItem {
  id: string;
  uid: string;
  question: string;
  answer: string;
  category: string;
  contextTag: string;
  status: QuestionStatus;
  aiGenerated: boolean;
  isDefault?: boolean;
  usageCount: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export const MatchReportSchema = z.object({
  overallScore: z.number().min(0).max(100),
  breakdown: z.object({
    skillsScore: z.number().min(0).max(100),
    experienceScore: z.number().min(0).max(100),
    titleScore: z.number().min(0).max(100),
    responsibilitiesScore: z.number().min(0).max(100),
    locationScore: z.number().min(0).max(100),
    salaryScore: z.number().min(0).max(100),
  }),
  matchedSkills: z.array(z.string()),
  missingSkills: z.array(z.string()),
  relevantExperience: z.string(),
  experienceGap: z.string(),
  salaryCompatibility: z.string(),
  locationCompatibility: z.string(),
  recommendation: z.enum(['strong_match', 'good_match', 'borderline', 'reject']),
  reasonsToRecommend: z.array(z.string()),
  reasonsToReject: z.array(z.string()),
});

export type MatchReport = z.infer<typeof MatchReportSchema>;

export type SavedJobStatus =
  | 'new'
  | 'matched'
  | 'below_threshold'
  | 'preparing'
  | 'applied'
  | 'skipped'
  | 'expired';

export interface SavedJob {
  id: string;
  uid: string;
  title: string;
  company: string;
  location: string;
  workMode: string;
  employmentType: string;
  salaryRange: string;
  experienceRange: string;
  sourceId: string;
  sourceName: string;
  sourceCapability: ConnectorCapability;
  sourceJobId: string;
  canonicalUrl: string;
  description: string;
  descriptionHash: string;
  postedAt: string;
  isExpired: boolean;
  matchScore?: number;
  matchReport?: MatchReport;
  status: SavedJobStatus;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type ApplicationStatus =
  | 'new'
  | 'matched'
  | 'preparing'
  | 'ready_for_review'
  | 'needs_user_input'
  | 'submitted'
  | 'submission_failed'
  | 'skipped'
  | 'rejected'
  | 'interview_scheduled'
  | 'offer_received'
  | 'archived';

export interface GeneratedAnswerItem {
  question: string;
  answer: string;
  status: 'verified' | 'needs_user_input';
  sourceQuestionId?: string;
}

export interface ChecklistItem {
  id: string;
  label: string;
  completed: boolean;
  required: boolean;
}

export interface ApplicationRecord {
  id: string;
  uid: string;
  jobId: string;
  jobTitle: string;
  company: string;
  location: string;
  sourceId: string;
  sourceName: string;
  sourceCapability: ConnectorCapability;
  jobUrl: string;
  idempotencyKey: string;
  matchScore: number;
  resumeId: string;
  resumeVersionLabel: string;
  tailoredResumeMarkdown: string;
  coverLetter: string;
  generatedAnswers: GeneratedAnswerItem[];
  missingFields: string[];
  checklist: ChecklistItem[];
  status: ApplicationStatus;
  submissionMode: 'authorized_auto' | 'manual_handoff';
  confirmationId?: string;
  submissionError?: string;
  interviewDate?: string;
  interviewRound?: string;
  interviewNotes?: string;
  offerDetails?: string;
  submittedAt?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type AutomationState =
  | 'stopped'
  | 'searching'
  | 'analyzing'
  | 'preparing'
  | 'submitting'
  | 'waiting_review'
  | 'paused'
  | 'error';

export interface NotificationPreferences {
  newMatch: boolean;
  appPrepared: boolean;
  appSubmitted: boolean;
  needsAction: boolean;
  submissionFailed: boolean;
  interview: boolean;
  automationStopped: boolean;
  integrationError: boolean;
}

export interface WorkerSettings {
  uid: string;
  autoApplyEnabled: boolean;
  allowAuthorizedAutoSubmit: boolean;
  automationState: AutomationState;
  stopRequestedAt?: string;
  cancellationToken?: string;
  intervalMinutes: number;
  lastRunAt?: string;
  nextScheduledRunAt?: string;
  dailyAppliedCount: number;
  dailyAppliedDate: string;
  enabledConnectors: string[];
  monthlyBudgetUsd: number;
  estimatedMonthSpendUsd: number;
  estimatedApiCalls: number;
  notificationPrefs: NotificationPreferences;
  lastError?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type NotificationType =
  | 'new_match'
  | 'app_prepared'
  | 'app_submitted'
  | 'needs_action'
  | 'submission_failed'
  | 'interview'
  | 'automation_stopped'
  | 'integration_error';

export interface NotificationItem {
  id: string;
  uid: string;
  eventKey: string;
  type: NotificationType;
  title: string;
  message: string;
  read: boolean;
  actionScreen?: string;
  relatedId?: string;
  createdAt?: unknown;
}

export interface WorkerLog {
  id: string;
  uid: string;
  trigger: 'manual_run_now' | 'cloud_scheduler' | 'stop_signal';
  status: 'running' | 'completed' | 'stopped' | 'failed';
  jobsDiscovered: number;
  jobsMatched: number;
  appsPrepared: number;
  appsSubmitted: number;
  appsSkipped: number;
  stopTriggered: boolean;
  summary: string;
  createdAt?: unknown;
}

export type DirectJobFreshnessStatus = 'verified_24h' | 'older_than_24h' | 'unverified_date';

export interface DirectJobConnectorReport {
  connectorId: string;
  sourceName: string;
  status: 'ok' | 'skipped' | 'error';
  totalFetched: number;
  verified24hCount: number;
  unverifiedDateCount: number;
  note: string;
}

export interface DirectJobResult {
  id: string;
  uid: string;
  searchId: string;
  title: string;
  company: string;
  location: string;
  workMode: string;
  employmentType: string;
  salaryRange: string;
  experienceRange: string;
  sourceId: string;
  sourceName: string;
  sourceCapability: ConnectorCapability;
  sourceJobId: string;
  originalJobUrl: string;
  directApplicationUrl: string;
  description: string;
  descriptionHash: string;
  originalPostedAt: string;
  postedAtIst: string;
  lastUpdatedAt: string;
  freshnessStatus: DirectJobFreshnessStatus;
  isExpired: boolean;
  hrEmail: string;
  hrEmailVerified: boolean;
  hrEmailSource: string;
  matchScore: number;
  matchedSkills: string[];
  missingSkills: string[];
  matchExplanation: string;
  matchReport?: MatchReport;
  saved?: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface DirectJobSearchSession {
  id: string;
  uid: string;
  resumeId: string;
  resumeFileName: string;
  primaryRole: string;
  secondaryRoles: string[];
  derivedSearchQueries: string[];
  skills: string[];
  preferredLocations: string[];
  windowStartIso: string;
  windowEndIso: string;
  windowStartIst: string;
  windowEndIst: string;
  timezone: string;
  totalDiscovered: number;
  verified24hCount: number;
  unverifiedDateCount: number;
  olderCount: number;
  sourcesSearched: string[];
  status: 'completed' | 'failed';
  createdAt?: unknown;
}

export interface EmailHistoryRecord {
  id: string;
  uid: string;
  jobId: string;
  company: string;
  jobTitle: string;
  recipientEmail: string;
  senderEmail: string;
  subject: string;
  bodyPreview: string;
  attachmentFileName: string;
  attachmentIncluded: boolean;
  status: 'sent' | 'failed';
  gmailMessageId: string;
  gmailThreadId: string;
  errorMessage: string;
  sentAt: string;
  createdAt?: unknown;
}

export interface GmailConnectionMetadata {
  uid: string;
  connected: boolean;
  gmailAddress: string;
  scopeGranted: string;
  status: 'connected' | 'disconnected' | 'needs_reconnect';
  connectedAt: string;
  lastVerifiedAt: string;
  lastSendAt: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface SavedDirectJobRecord {
  id: string;
  uid: string;
  jobId: string;
  title: string;
  company: string;
  location: string;
  workMode: string;
  salaryRange: string;
  experienceRange: string;
  directApplicationUrl: string;
  originalJobUrl: string;
  sourceName: string;
  hrEmail: string;
  matchScore: number;
  matchedSkills: string[];
  freshnessStatus: DirectJobFreshnessStatus;
  postedAtIst: string;
  createdAt?: unknown;
}

export type ScreenId =
  | 'dashboard'
  | 'direct-jobs'
  | 'profile'
  | 'resume'
  | 'resume-history'
  | 'preferences'
  | 'question-bank'
  | 'job-discovery'
  | 'recommended-jobs'
  | 'job-details'
  | 'application-review'
  | 'application-tracker'
  | 'interview-tracker'
  | 'notifications'
  | 'automation-settings'
  | 'integrations'
  | 'account-settings';
