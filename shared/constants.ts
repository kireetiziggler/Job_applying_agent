import type { JobConnectorDefinition, NotificationPreferences } from './types.ts';

export const DEFAULT_INDIAN_LOCATIONS = [
  'Bengaluru',
  'Hyderabad',
  'Pune',
  'Mumbai',
  'Chennai',
  'Gurugram',
  'Noida',
  'Delhi NCR',
  'Kolkata',
  'Remote (India)',
];

export const DEFAULT_NOTIFICATION_PREFS: NotificationPreferences = {
  newMatch: true,
  appPrepared: true,
  appSubmitted: true,
  needsAction: true,
  submissionFailed: true,
  interview: true,
  automationStopped: true,
  integrationError: true,
};

export const QUESTION_CATEGORIES = [
  'Introduction & Motivation',
  'Compensation & Notice',
  'Technical & Automation',
  'Work Preferences & Eligibility',
  'Disclosures & Declarations',
  'Custom',
] as const;

export const DEFAULT_FAQ_QUESTIONS: Array<{
  id: string;
  question: string;
  category: string;
  contextTag: string;
  defaultAnswer?: string;
  defaultStatus?: 'approved' | 'needs_user_input';
}> = [
  { id: 'faq-01', question: 'Tell me about yourself.', category: 'Introduction & Motivation', contextTag: 'General' },
  { id: 'faq-02', question: 'Why are you looking for a job change?', category: 'Introduction & Motivation', contextTag: 'General' },
  { id: 'faq-03', question: 'Why do you want to join our company?', category: 'Introduction & Motivation', contextTag: 'Company-Specific' },
  { id: 'faq-04', question: 'What is your current CTC?', category: 'Compensation & Notice', contextTag: 'Compensation' },
  { id: 'faq-05', question: 'What is your expected CTC?', category: 'Compensation & Notice', contextTag: 'Compensation' },
  { id: 'faq-06', question: 'What is your notice period?', category: 'Compensation & Notice', contextTag: 'Availability' },
  { id: 'faq-07', question: 'What is your last working date?', category: 'Compensation & Notice', contextTag: 'Availability' },
  { id: 'faq-08', question: 'When can you join?', category: 'Compensation & Notice', contextTag: 'Availability' },
  { id: 'faq-09', question: 'How many years of experience do you have?', category: 'Technical & Automation', contextTag: 'Experience' },
  { id: 'faq-10', question: 'What are your technical skills?', category: 'Technical & Automation', contextTag: 'Skills' },
  { id: 'faq-11', question: 'What is your experience with Selenium?', category: 'Technical & Automation', contextTag: 'Automation' },
  { id: 'faq-12', question: 'What is your experience with Java?', category: 'Technical & Automation', contextTag: 'Programming' },
  { id: 'faq-13', question: 'Have you worked with Playwright?', category: 'Technical & Automation', contextTag: 'Automation' },
  { id: 'faq-14', question: 'Have you worked with API testing?', category: 'Technical & Automation', contextTag: 'Testing' },
  { id: 'faq-15', question: 'Have you worked with CI/CD?', category: 'Technical & Automation', contextTag: 'DevOps' },
  { id: 'faq-16', question: 'Do you have experience working in Agile?', category: 'Technical & Automation', contextTag: 'Process' },
  { id: 'faq-17', question: 'Are you willing to relocate?', category: 'Work Preferences & Eligibility', contextTag: 'Location' },
  { id: 'faq-18', question: 'Are you comfortable working from the office?', category: 'Work Preferences & Eligibility', contextTag: 'Work Mode' },
  { id: 'faq-19', question: 'Are you legally authorised to work in India?', category: 'Work Preferences & Eligibility', contextTag: 'Eligibility' },
  { id: 'faq-20', question: 'Do you have any other offers?', category: 'Compensation & Notice', contextTag: 'Negotiation' },
  {
    id: 'faq-21',
    question: 'Do you have any relatives or family members currently working in this company?',
    category: 'Disclosures & Declarations',
    contextTag: 'Conflict of Interest',
    defaultAnswer: 'No',
    defaultStatus: 'approved',
  },
  {
    id: 'faq-22',
    question: 'Are your parents or any immediate family members working in the government?',
    category: 'Disclosures & Declarations',
    contextTag: 'Government Disclosure',
    defaultAnswer: 'No',
    defaultStatus: 'approved',
  },
  {
    id: 'faq-23',
    question: 'Do you have any disability?',
    category: 'Disclosures & Declarations',
    contextTag: 'Equal Opportunity',
    defaultAnswer: 'No',
    defaultStatus: 'approved',
  },
];

export const JOB_SOURCE_CONNECTORS: JobConnectorDefinition[] = [
  {
    id: 'applypilot_sandbox_ats',
    name: 'ApplyPilot Authorized Sandbox ATS',
    region: 'India',
    capability: 'authorized_partner',
    supportsDiscovery: true,
    supportsAuthorizedAutoSubmit: true,
    requiresCredentials: false,
    credentialsConfigured: true,
    complianceNote:
      'Explicitly authorized partner test ATS endpoint with idempotency keys and confirmed receipt responses for safe end-to-end automated submission verification.',
    baseUrl: '/api/integrations/sandbox-ats',
  },
  {
    id: 'greenhouse_public',
    name: 'Company Career Pages (Greenhouse Public API)',
    region: 'India & Remote',
    capability: 'permitted_public_feed',
    supportsDiscovery: true,
    supportsAuthorizedAutoSubmit: false,
    requiresCredentials: false,
    credentialsConfigured: true,
    complianceNote:
      'Uses Greenhouse official public Job Board API (boards-api.greenhouse.io) pre-configured with verified India-hiring boards (Stripe, Databricks, Rubrik, Zscaler, Twilio, MongoDB) — zero API keys required.',
    baseUrl: 'https://boards-api.greenhouse.io',
  },
  {
    id: 'lever_public',
    name: 'Company Career Pages (Lever Public API)',
    region: 'India & Remote',
    capability: 'permitted_public_feed',
    supportsDiscovery: true,
    supportsAuthorizedAutoSubmit: false,
    requiresCredentials: false,
    credentialsConfigured: true,
    complianceNote:
      'Uses Lever official public Postings API pre-configured with verified Indian tech boards (Paytm, CRED, FamPay, Hevo) — zero API keys required.',
    baseUrl: 'https://api.lever.co',
  },
  {
    id: 'remotive_public',
    name: 'Remotive Public Feed (India / Worldwide Remote)',
    region: 'India Remote',
    capability: 'permitted_public_feed',
    supportsDiscovery: true,
    supportsAuthorizedAutoSubmit: false,
    requiresCredentials: false,
    credentialsConfigured: true,
    complianceNote:
      'Permitted public job feed API for remote technology openings open to India candidates. Prepares manual application pack with direct employer link.',
    baseUrl: 'https://remotive.com/api/remote-jobs',
  },
  {
    id: 'jobicy_apac',
    name: 'Jobicy APAC & India Public Feed',
    region: 'India & APAC Remote',
    capability: 'permitted_public_feed',
    supportsDiscovery: true,
    supportsAuthorizedAutoSubmit: false,
    requiresCredentials: false,
    credentialsConfigured: true,
    complianceNote:
      'Official public REST feed for APAC and India-eligible remote technology roles — zero API keys required. Prepares manual application pack with direct employer link.',
    baseUrl: 'https://jobicy.com/api/v2/remote-jobs',
  },
  {
    id: 'linkedin',
    name: 'LinkedIn India',
    region: 'India',
    capability: 'manual_handoff',
    supportsDiscovery: false,
    supportsAuthorizedAutoSubmit: false,
    requiresCredentials: false,
    credentialsConfigured: true,
    complianceNote:
      'Platform Terms prohibit unauthorized scraping and third-party auto-apply. Strictly Manual Handoff: paste a LinkedIn job URL to score, tailor resume, prepare answers, and open LinkedIn to submit yourself.',
    baseUrl: 'https://www.linkedin.com/jobs',
  },
  {
    id: 'naukri',
    name: 'Naukri.com',
    region: 'India',
    capability: 'manual_handoff',
    supportsDiscovery: false,
    supportsAuthorizedAutoSubmit: false,
    requiresCredentials: false,
    credentialsConfigured: true,
    complianceNote:
      'Manual handoff ready with zero credentials: paste any Naukri.com job URL to score fit, tailor your resume, prepare answers, and submit directly on Naukri.',
    baseUrl: 'https://www.naukri.com',
  },
  {
    id: 'indeed_in',
    name: 'Indeed India',
    region: 'India',
    capability: 'manual_handoff',
    supportsDiscovery: false,
    supportsAuthorizedAutoSubmit: false,
    requiresCredentials: false,
    credentialsConfigured: true,
    complianceNote:
      'Platform Terms prohibit third-party scraping and form automation. Strictly Manual Handoff with complete tailored resume and answer pack.',
    baseUrl: 'https://in.indeed.com',
  },
  {
    id: 'foundit',
    name: 'Foundit (Monster India)',
    region: 'India',
    capability: 'manual_handoff',
    supportsDiscovery: false,
    supportsAuthorizedAutoSubmit: false,
    requiresCredentials: false,
    credentialsConfigured: true,
    complianceNote:
      'Manual handoff ready via URL import with zero credentials. Prepares complete tailored resume, cover letter, and verified answers.',
    baseUrl: 'https://www.foundit.in',
  },
  {
    id: 'instahyre',
    name: 'Instahyre',
    region: 'India',
    capability: 'manual_handoff',
    supportsDiscovery: false,
    supportsAuthorizedAutoSubmit: false,
    requiresCredentials: false,
    credentialsConfigured: true,
    complianceNote:
      'Manual handoff via URL import. Generates tailored resume and verified answers without automated portal interaction.',
    baseUrl: 'https://www.instahyre.com',
  },
  {
    id: 'wellfound',
    name: 'Wellfound (AngelList Talent)',
    region: 'India Startups',
    capability: 'manual_handoff',
    supportsDiscovery: false,
    supportsAuthorizedAutoSubmit: false,
    requiresCredentials: false,
    credentialsConfigured: true,
    complianceNote:
      'Manual handoff via URL import for Indian startup roles. Never bypasses bot checks or login walls.',
    baseUrl: 'https://wellfound.com',
  },
  {
    id: 'cutshort',
    name: 'Cutshort',
    region: 'India',
    capability: 'manual_handoff',
    supportsDiscovery: false,
    supportsAuthorizedAutoSubmit: false,
    requiresCredentials: false,
    credentialsConfigured: true,
    complianceNote:
      'Manual handoff via URL import. Prepares complete tailored resume and Q&A pack.',
    baseUrl: 'https://cutshort.io',
  },
  {
    id: 'timesjobs',
    name: 'TimesJobs',
    region: 'India',
    capability: 'manual_handoff',
    supportsDiscovery: false,
    supportsAuthorizedAutoSubmit: false,
    requiresCredentials: false,
    credentialsConfigured: true,
    complianceNote:
      'Manual handoff ready via URL import with zero credentials. No automated scraping or form submission.',
    baseUrl: 'https://www.timesjobs.com',
  },
  {
    id: 'iimjobs',
    name: 'iimjobs',
    region: 'India',
    capability: 'manual_handoff',
    supportsDiscovery: false,
    supportsAuthorizedAutoSubmit: false,
    requiresCredentials: false,
    credentialsConfigured: true,
    complianceNote:
      'Manual handoff ready via URL import with zero credentials for management and leadership roles in India.',
    baseUrl: 'https://www.iimjobs.com',
  },
];

export const ESTIMATED_COST_PER_GEMINI_CALL_USD = 0.0015;
