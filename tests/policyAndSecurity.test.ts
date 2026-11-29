import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  evaluateSubmissionEligibility,
  isDuplicateJobMatch,
} from '../services/applicationPolicy.ts';
import {
  computeIdempotencyKey,
  validateExternalJobUrl,
} from '../backend/urlGuard.ts';
import { stopRegistry } from '../backend/stopRegistry.ts';
import {
  detectConnectorFromUrl,
  getConnectorById,
} from '../integrations/jobConnectors.ts';

describe('ApplyPilot AI — Compliance, STOP APPLYING & Idempotency Tests', () => {
  it('TEST 8: Restricted sources (LinkedIn, Indeed, Naukri) are strictly blocked from automated submission and route to manual_handoff', () => {
    const linkedin = detectConnectorFromUrl('https://www.linkedin.com/jobs/view/1234567890');
    const indeed = detectConnectorFromUrl('https://in.indeed.com/viewjob?jk=abc123');
    const naukri = detectConnectorFromUrl('https://www.naukri.com/job-listings-sdet-bengaluru-123');

    expect(linkedin.sourceCapability).toBe('manual_handoff');
    expect(indeed.sourceCapability).toBe('manual_handoff');
    expect(naukri.sourceCapability).toBe('manual_handoff');

    const decision = evaluateSubmissionEligibility({
      sourceId: linkedin.sourceId,
      sourceCapability: linkedin.sourceCapability,
      connectorSupportsAutoSubmit: false,
      userAutoApplyEnabled: true,
      userAllowAuthorizedAutoSubmit: true,
      stopSignalActive: false,
      matchScore: 95,
      minMatchScore: 75,
      missingFields: [],
      generatedAnswers: [{ question: 'Notice period?', answer: '30 days', status: 'verified' }],
      dailyAppliedCount: 0,
      maxDailyApplications: 10,
      alreadySubmitted: false,
    });

    expect(decision.canAutoSubmit).toBe(false);
    expect(decision.submissionMode).toBe('manual_handoff');
    expect(decision.resultingStatus).toBe('ready_for_review');
  });

  it('TEST 9 & TEST 13: Authorized Sandbox ATS completes submission and prevents duplicate submissions on retry via idempotency keys', async () => {
    const connector = getConnectorById('applypilot_sandbox_ats');
    expect(connector?.definition.supportsAuthorizedAutoSubmit).toBe(true);

    const idemKey = computeIdempotencyKey(
      'user_test_1',
      'applypilot_sandbox_ats',
      'https://sandbox-ats.applypilot.local/jobs/veridian-sdet-playwright-java-blr'
    );

    const first = await connector!.submitAuthorized!({
      uid: 'user_test_1',
      jobId: 'sbx-sdet-blr-101',
      sourceId: 'applypilot_sandbox_ats',
      sourceJobId: 'sbx-sdet-blr-101',
      idempotencyKey: idemKey,
      candidateName: 'Aarav Sharma',
      candidateEmail: 'aarav@example.com',
      candidatePhone: '+91 9876543210',
      tailoredResumeMarkdown: '# Aarav Sharma\nSenior SDET with 5 years experience.',
      coverLetter: 'Dear Hiring Team...',
      answers: [{ question: 'Notice period?', answer: '30 days' }],
    });

    expect(first.success).toBe(true);
    expect(first.confirmationId).toMatch(/^SBX-CONF-/);
    expect(first.duplicatePrevented).toBe(false);

    // Retry with identical idempotency key must NOT create a duplicate submission
    const retry = await connector!.submitAuthorized!({
      uid: 'user_test_1',
      jobId: 'sbx-sdet-blr-101',
      sourceId: 'applypilot_sandbox_ats',
      sourceJobId: 'sbx-sdet-blr-101',
      idempotencyKey: idemKey,
      candidateName: 'Aarav Sharma',
      candidateEmail: 'aarav@example.com',
      candidatePhone: '+91 9876543210',
      tailoredResumeMarkdown: '# Aarav Sharma\nSenior SDET with 5 years experience.',
      coverLetter: 'Dear Hiring Team...',
      answers: [{ question: 'Notice period?', answer: '30 days' }],
    });

    expect(retry.success).toBe(true);
    expect(retry.duplicatePrevented).toBe(true);
    expect(retry.confirmationId).toBe(first.confirmationId);
  });

  it('TEST 12: Clicking STOP APPLYING immediately prevents all subsequent automated submissions for that user', () => {
    const uid = 'user_stop_test';
    stopRegistry.clearStop(uid);
    expect(stopRegistry.isStopped(uid)).toBe(false);

    const stopRec = stopRegistry.triggerStop(uid);
    expect(stopRec.stopped).toBe(true);
    expect(stopRegistry.isStopped(uid)).toBe(true);

    const decision = evaluateSubmissionEligibility({
      sourceId: 'applypilot_sandbox_ats',
      sourceCapability: 'authorized_partner',
      connectorSupportsAutoSubmit: true,
      userAutoApplyEnabled: true,
      userAllowAuthorizedAutoSubmit: true,
      stopSignalActive: stopRegistry.isStopped(uid),
      matchScore: 92,
      minMatchScore: 75,
      missingFields: [],
      generatedAnswers: [{ question: 'Expected CTC?', answer: '24 LPA', status: 'verified' }],
      dailyAppliedCount: 0,
      maxDailyApplications: 10,
      alreadySubmitted: false,
    });

    expect(decision.canAutoSubmit).toBe(false);
    expect(decision.blockReasons.some((r) => r.includes('STOP APPLYING'))).toBe(true);
  });

  it('Blocks automatic submission when any question is marked needs_user_input', () => {
    const decision = evaluateSubmissionEligibility({
      sourceId: 'applypilot_sandbox_ats',
      sourceCapability: 'authorized_partner',
      connectorSupportsAutoSubmit: true,
      userAutoApplyEnabled: true,
      userAllowAuthorizedAutoSubmit: true,
      stopSignalActive: false,
      matchScore: 88,
      minMatchScore: 75,
      missingFields: [],
      generatedAnswers: [
        { question: 'Do you have security clearance?', answer: '', status: 'needs_user_input' },
      ],
      dailyAppliedCount: 0,
      maxDailyApplications: 10,
      alreadySubmitted: false,
    });

    expect(decision.canAutoSubmit).toBe(false);
    expect(decision.resultingStatus).toBe('needs_user_input');
  });

  it('Prevents duplicate jobs by canonical URL, sourceJobId, or company+title', () => {
    const existing = [
      {
        sourceId: 'greenhouse_public',
        sourceJobId: 'gh-razorpay-99',
        canonicalUrl: 'https://boards.greenhouse.io/razorpay/jobs/99',
        title: 'Senior SDET',
        company: 'Razorpay',
      },
    ];

    expect(
      isDuplicateJobMatch(
        {
          sourceId: 'linkedin',
          canonicalUrl: 'https://www.linkedin.com/jobs/view/555',
          title: 'senior sdet',
          company: 'razorpay',
        },
        existing
      )
    ).toBe(true);
  });

  it('Blocks SSRF private/loopback/metadata URLs and javascript: schemes', () => {
    expect(validateExternalJobUrl('http://169.254.169.254/latest/meta-data').valid).toBe(false);
    expect(validateExternalJobUrl('http://127.0.0.1:3000/api/health').valid).toBe(false);
    expect(validateExternalJobUrl('javascript:alert(1)').valid).toBe(false);
    expect(validateExternalJobUrl('https://www.linkedin.com/jobs/view/123?utm_source=abc').normalizedUrl).toBe(
      'https://www.linkedin.com/jobs/view/123'
    );
  });

  it('TEST 14: Firestore security rules enforce strict multi-user isolation, default-deny, email_verified, and terminal locking', () => {
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');

    // Global default deny
    expect(rules).toContain('match /{document=**}');
    expect(rules).toContain('allow read, write: if false;');

    // Verified email + strict owner isolation
    expect(rules).toContain('request.auth.token.email_verified == true');
    expect(rules).toContain('request.auth.uid == uid');
    expect(rules).toContain('allow list: if false;'); // root /users list blocked

    // All 9 subcollections under users/{uid} must exist and enforce resource.data.uid == request.auth.uid on list
    const subcollections = [
      'profile',
      'preferences',
      'resumes',
      'questionBank',
      'savedJobs',
      'applications',
      'workerSettings',
      'notifications',
      'workerLogs',
    ];
    for (const sub of subcollections) {
      expect(rules).toContain(`match /${sub}/`);
    }

    // Terminal state lock & idempotency immutability
    expect(rules).toContain("existing().status != 'archived'");
    expect(rules).toContain('incoming().idempotencyKey == existing().idempotencyKey');
  });

  it('Built-in server background scheduler arms users with zero manual secrets, executes due cycles, queues results for reconnect sync, and halts immediately on STOP APPLYING', async () => {
    const { serverScheduler } = await import('../backend/serverScheduler.ts');
    serverScheduler.resetForTests();

    const uid = 'user_scheduler_test';
    const armed = serverScheduler.armUser(
      uid,
      {
        profile: { fullName: 'Test Candidate', email: 'test@example.com' },
        preferences: { primaryRole: 'SDET', minMatchScore: 75, maxDailyApplications: 10 },
        activeResumeId: 'master',
        activeResumeLabel: 'Master Resume',
        questionBank: [],
        existingJobs: [],
        existingApplicationKeys: [],
        workerSettings: {
          uid,
          autoApplyEnabled: true,
          allowAuthorizedAutoSubmit: false,
          automationState: 'searching',
          intervalMinutes: 60,
          dailyAppliedCount: 0,
          dailyAppliedDate: '2026-11-28',
          enabledConnectors: ['applypilot_sandbox_ats'],
          monthlyBudgetUsd: 15,
          estimatedMonthSpendUsd: 0,
          estimatedApiCalls: 0,
          notificationPrefs: {
            newMatch: true,
            appPrepared: true,
            appSubmitted: true,
            needsAction: true,
            submissionFailed: true,
            interview: true,
            automationStopped: true,
            integrationError: true,
          },
        },
      },
      { delayMs: 0 }
    );

    expect(armed.armed).toBe(true);
    expect(armed.nextScheduledRunAt).toBeTruthy();

    // Simulate due unattended server-side run with deterministic mock runner
    const runSummary = await serverScheduler.executeDueUsers({
      forceUid: uid,
      runner: async () => ({
        status: 'completed',
        stopTriggered: false,
        jobsDiscovered: 2,
        jobsMatched: 1,
        appsPrepared: 1,
        appsSubmitted: 0,
        appsSkipped: 1,
        geminiCallsUsed: 2,
        discoveredResults: [],
        preparedApplications: [],
        connectorReports: [],
        summary: 'Discovered 2 jobs, prepared 1 pack.',
      }),
    });

    expect(runSummary.usersProcessed).toBe(1);
    expect(runSummary.runsCompleted).toBe(1);

    const pending = serverScheduler.getPendingResults(uid);
    expect(pending.length).toBe(1);
    expect(pending[0].output.summary).toContain('[Scheduled Server Worker]');

    // Acknowledge synced results
    const acked = serverScheduler.ackPendingResults(uid, [pending[0].runId]);
    expect(acked).toBe(1);
    expect(serverScheduler.getPendingResults(uid).length).toBe(0);

    // STOP APPLYING immediately disarms the server scheduler and prevents subsequent runs
    serverScheduler.stopUser(uid);
    expect(serverScheduler.getUserStatus(uid).armed).toBe(false);
    expect(stopRegistry.isStopped(uid)).toBe(true);

    const afterStop = await serverScheduler.executeDueUsers({
      forceUid: uid,
      runner: async () => {
        throw new Error('Should never execute after STOP APPLYING');
      },
    });
    expect(afterStop.usersProcessed).toBe(0);
    serverScheduler.resetForTests();
  });

  it('All live discovery connectors (Sandbox ATS, Greenhouse, Lever, Remotive, Jobicy APAC) and manual handoff portals require zero manual secrets', async () => {
    const { listConnectorsWithRuntimeStatus } = await import('../integrations/jobConnectors.ts');
    const liveIds = [
      'applypilot_sandbox_ats',
      'greenhouse_public',
      'lever_public',
      'remotive_public',
      'jobicy_apac',
    ];
    for (const id of liveIds) {
      expect(getConnectorById(id)?.discover).toBeTypeOf('function');
    }

    const statuses = listConnectorsWithRuntimeStatus();
    expect(statuses.length).toBeGreaterThanOrEqual(14);
    expect(statuses.every((c) => c.requiresCredentials === false && c.credentialsConfigured === true)).toBe(true);
    expect(detectConnectorFromUrl('https://jobs.lever.co/cred/abc-123').sourceId).toBe('lever_public');
  });

  it('Computes application success rate, daily submission trends, status distribution, and mode filters accurately', async () => {
    const { computeApplicationAnalytics } = await import('../src/lib/analyticsMetrics.ts');
    const nowMs = Date.parse('2026-11-28T10:00:00.000Z');
    const dayAgo = new Date(nowMs - 86_400_000).toISOString();
    const today = new Date(nowMs).toISOString();

    const makeApp = (
      id: string,
      status: import('../shared/types.ts').ApplicationStatus,
      submissionMode: 'authorized_auto' | 'manual_handoff',
      matchScore: number,
      submittedAt: string
    ): import('../shared/types.ts').ApplicationRecord => ({
      id,
      uid: 'u1',
      jobId: `job_${id}`,
      jobTitle: 'Senior SDET',
      company: 'Acme India',
      location: 'Bengaluru',
      sourceId: 'applypilot_sandbox_ats',
      sourceName: 'Sandbox ATS',
      sourceCapability: 'authorized_partner',
      jobUrl: `https://example.com/${id}`,
      idempotencyKey: `key_${id}`,
      matchScore,
      resumeId: 'master',
      resumeVersionLabel: 'Master',
      tailoredResumeMarkdown: '# Resume',
      coverLetter: 'Cover letter',
      generatedAnswers: [],
      missingFields: [],
      checklist: [],
      status,
      submissionMode,
      submittedAt,
    });

    const sample = [
      makeApp('1', 'submitted', 'authorized_auto', 90, dayAgo),
      makeApp('2', 'interview_scheduled', 'authorized_auto', 86, today),
      makeApp('3', 'submission_failed', 'authorized_auto', 80, today),
      makeApp('4', 'ready_for_review', 'manual_handoff', 84, today),
      makeApp('5', 'needs_user_input', 'manual_handoff', 78, dayAgo),
      makeApp('6', 'rejected', 'manual_handoff', 72, dayAgo),
    ];

    const summary = computeApplicationAnalytics(sample, { rangeDays: 7, nowMs });
    expect(summary.totalApplications).toBe(6);
    expect(summary.submittedCount).toBe(2);
    expect(summary.pendingCount).toBe(2);
    expect(summary.failedCount).toBe(1);
    expect(summary.closedCount).toBe(1);
    // 2 submitted out of (2 submitted + 1 failed) = 67%
    expect(summary.submissionSuccessRate).toBe(67);
    // 1 interview out of 2 submitted = 50%
    expect(summary.interviewConversionRate).toBe(50);
    expect(summary.dailySeries.length).toBe(7);

    // Filter to authorized_auto only
    const autoOnly = computeApplicationAnalytics(sample, {
      rangeDays: 7,
      modeFilter: 'authorized_auto',
      nowMs,
    });
    expect(autoOnly.totalApplications).toBe(3);
    expect(autoOnly.pendingCount).toBe(0);
    expect(autoOnly.submissionSuccessRate).toBe(67);
  });

  it('Diagnoses Cloudflare auth/unauthorized-domain and popup-blocked errors with actionable Firebase links and redirect fallback', async () => {
    const { formatFirebaseAuthError } = await import('../src/lib/authDiagnostics.ts');

    const unauth = formatFirebaseAuthError(
      { code: 'auth/unauthorized-domain', message: 'Firebase: Error (auth/unauthorized-domain).' },
      'applypilot-ai.pages.dev',
      'double-bedrock-zbpf3'
    );
    expect(unauth.isUnauthorizedDomain).toBe(true);
    expect(unauth.currentHostname).toBe('applypilot-ai.pages.dev');
    expect(unauth.firebaseConsoleUrl).toContain('double-bedrock-zbpf3/authentication/settings');

    const blocked = formatFirebaseAuthError(
      { code: 'auth/popup-blocked' },
      'applypilot-ai.pages.dev',
      'double-bedrock-zbpf3'
    );
    expect(blocked.isUnauthorizedDomain).toBe(false);
    expect(blocked.suggestRedirectFallback).toBe(true);
  });

  it('Resolves VITE_API_BASE_URL cleanly and rejects static HTML responses on /api routes with actionable guidance', async () => {
    const { resolveApiUrl, parseJsonApiResponse } = await import('../src/lib/apiHelpers.ts');

    expect(resolveApiUrl('/api/system/status', '')).toBe('/api/system/status');
    expect(resolveApiUrl('/api/system/status', 'https://backend.run.app/')).toBe(
      'https://backend.run.app/api/system/status'
    );

    const htmlResp = {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : null) },
      json: async () => {
        throw new Error('Unexpected token <');
      },
    };

    await expect(
      parseJsonApiResponse(htmlResp, '/api/resume/parse', 'Resume parsing failed')
    ).rejects.toThrow(/VITE_API_BASE_URL/);
  });

  it('Prevents NaN/undefined/Infinity values from reaching Firestore via clampNum and ships valid Cloudflare _headers without looping _redirects', async () => {
    const { clampNum } = await import('../shared/sanitize.ts');

    expect(clampNum(undefined, 75, 0, 100)).toBe(75);
    expect(clampNum(Number.NaN, 75, 0, 100)).toBe(75);
    expect(clampNum('', 75, 0, 100)).toBe(75);
    expect(clampNum(Number.POSITIVE_INFINITY, 10, 1, 100)).toBe(10);
    expect(clampNum(0, 75, 0, 100)).toBe(0);
    expect(clampNum(140, 75, 0, 100)).toBe(100);

    const headers = fs.readFileSync(path.resolve(process.cwd(), 'public/_headers'), 'utf-8');
    expect(headers).toContain('Cross-Origin-Opener-Policy: same-origin-allow-popups');
    expect(fs.existsSync(path.resolve(process.cwd(), 'public/_redirects'))).toBe(false);
  });

  it('Automatically selects "No" for relatives in company, parents in government, and disability disclosures while respecting user overrides', async () => {
    const {
      matchAutoNoDisclosureQuestion,
      applyAutoNoDisclosureDefaultsToPackage,
    } = await import('../shared/defaultDisclosures.ts');
    const { DEFAULT_FAQ_QUESTIONS } = await import('../shared/constants.ts');
    const { suggestQuestionAnswerWithGemini } = await import('../services/geminiService.ts');

    // Default FAQ bank includes all three pre-approved as "No"
    const faq21 = DEFAULT_FAQ_QUESTIONS.find((q) => q.id === 'faq-21');
    const faq22 = DEFAULT_FAQ_QUESTIONS.find((q) => q.id === 'faq-22');
    const faq23 = DEFAULT_FAQ_QUESTIONS.find((q) => q.id === 'faq-23');
    expect(faq21?.defaultAnswer).toBe('No');
    expect(faq21?.defaultStatus).toBe('approved');
    expect(faq22?.defaultAnswer).toBe('No');
    expect(faq22?.defaultStatus).toBe('approved');
    expect(faq23?.defaultAnswer).toBe('No');
    expect(faq23?.defaultStatus).toBe('approved');

    // Phrasing variations match cleanly
    expect(matchAutoNoDisclosureQuestion('Are any of your relatives currently working in our company?')?.ruleId).toBe(
      'relatives_in_company'
    );
    expect(matchAutoNoDisclosureQuestion('Do you have parents working in government or PSU?')?.ruleId).toBe(
      'parents_in_government'
    );
    expect(matchAutoNoDisclosureQuestion('Do you have any disability (PwD)?')?.ruleId).toBe('disability_status');

    // Unrelated technical questions must NOT false-match
    expect(matchAutoNoDisclosureQuestion('Have you worked with disabling flaky Selenium tests?')).toBeNull();
    expect(matchAutoNoDisclosureQuestion('What is your expected CTC?')).toBeNull();

    // Suggest with AI returns deterministic "No" without needing external API call
    const suggested = await suggestQuestionAnswerWithGemini({
      question: 'Are any relatives employed at this company?',
      profile: {},
    });
    expect(suggested.answer).toBe('No');
    expect(suggested.needsUserInput).toBe(false);

    // Application package post-processing auto-fills "No" and removes from missingFields
    const resolved = applyAutoNoDisclosureDefaultsToPackage(
      [
        { question: 'Are any of your parents working in the government?', answer: '', status: 'needs_user_input' },
        { question: 'Do you have any disability?', answer: '', status: 'needs_user_input' },
        { question: 'Do you have competing offers?', answer: '', status: 'needs_user_input' },
      ],
      ['Do you have relatives working in this company?', 'Competing offer details'],
      []
    );
    expect(resolved.screeningAnswers.find((a) => a.question.includes('government'))).toMatchObject({
      answer: 'No',
      status: 'verified',
    });
    expect(resolved.screeningAnswers.find((a) => a.question.includes('disability'))).toMatchObject({
      answer: 'No',
      status: 'verified',
    });
    expect(resolved.screeningAnswers.find((a) => a.question.includes('relatives'))).toMatchObject({
      answer: 'No',
      status: 'verified',
    });
    expect(resolved.missingFields).toEqual(['Competing offer details']);

    // Respects explicit user override in approved Question Bank
    const overridden = applyAutoNoDisclosureDefaultsToPackage(
      [{ question: 'Do you have any relatives working in this company?', answer: '', status: 'needs_user_input' }],
      [],
      [{ id: 'faq-21', question: 'Do you have any relatives working in this company?', answer: 'Yes - cousin in QA', status: 'approved' }]
    );
    expect(overridden.screeningAnswers[0].answer).toBe('Yes - cousin in QA');
    expect(overridden.screeningAnswers[0].status).toBe('verified');
  });

  it('Routes /api/* through Cloudflare Worker (wrangler.jsonc + cloudflare/worker.ts) without HTTP 405 static-host errors', async () => {
    const wranglerRaw = fs.readFileSync(path.resolve(process.cwd(), 'wrangler.jsonc'), 'utf-8');
    const wrangler = JSON.parse(wranglerRaw) as {
      name: string;
      main: string;
      compatibility_flags: string[];
      assets: { directory: string; binding: string; not_found_handling: string; run_worker_first: string[] };
    };
    expect(wrangler.name).toBe('job-applying-agent');
    expect(wrangler.main).toBe('cloudflare/worker.ts');
    expect(wrangler.compatibility_flags).toContain('nodejs_compat');
    expect(wrangler.assets.directory).toBe('./dist');
    expect(wrangler.assets.not_found_handling).toBe('single-page-application');
    expect(wrangler.assets.run_worker_first).toContain('/api/*');

    const { default: cfWorker } = await import('../cloudflare/worker.ts');

    // GET /api/health returns JSON 200
    const healthResp = await cfWorker.fetch(new Request('https://job-applying-agent.workers.dev/api/health'), {});
    expect(healthResp.status).toBe(200);
    const healthBody = (await healthResp.json()) as { ok: boolean; runtime: string };
    expect(healthBody.ok).toBe(true);
    expect(healthBody.runtime).toBe('cloudflare-workers');

    // POST /api/resume/parse & /api/questions/suggest return JSON 401 (never static HTTP 405) when unauthenticated
    const parseResp = await cfWorker.fetch(
      new Request('https://job-applying-agent.workers.dev/api/resume/parse', { method: 'POST' }),
      {}
    );
    expect(parseResp.status).toBe(401);
    expect(parseResp.headers.get('content-type')).toContain('application/json');

    const suggestResp = await cfWorker.fetch(
      new Request('https://job-applying-agent.workers.dev/api/questions/suggest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: 'Do you have any disability?' }),
      }),
      {}
    );
    expect(suggestResp.status).toBe(401);
    expect(suggestResp.headers.get('content-type')).toContain('application/json');

    // Non-API paths delegate cleanly to ASSETS binding
    let assetFetchedUrl = '';
    const spaResp = await cfWorker.fetch(
      new Request('https://job-applying-agent.workers.dev/question-bank'),
      {
        ASSETS: {
          fetch: async (req: Request) => {
            assetFetchedUrl = req.url;
            return new Response('<html>SPA</html>', { headers: { 'Content-Type': 'text/html' } });
          },
        },
      }
    );
    expect(spaResp.status).toBe(200);
    expect(assetFetchedUrl).toContain('/question-bank');
  });
});


