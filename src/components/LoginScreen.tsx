import React, { useState } from 'react';
import {
  ShieldCheck,
  OctagonAlert,
  FileCheck2,
  Compass,
  ArrowRight,
  Loader2,
  Copy,
  Check,
  ExternalLink,
} from 'lucide-react';
import {
  FIREBASE_PROJECT_ID,
  signInWithGooglePopup,
  signInWithGoogleRedirect,
} from '../lib/firebase.ts';
import { formatFirebaseAuthError, type AuthErrorDiagnosis } from '../lib/authDiagnostics.ts';
import { useApp } from '../context/AppContext.tsx';

const LOGIN_VISUAL_PATH = '/src/assets/images/login_workspace_architecture_1795861257307.jpg';

export function LoginScreen() {
  const { authError, clearAuthError } = useApp();
  const [signingIn, setSigningIn] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [localDiagnosis, setLocalDiagnosis] = useState<AuthErrorDiagnosis | null>(null);
  const [copiedHost, setCopiedHost] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);

  const activeDiagnosis = localDiagnosis || authError;

  const handleGoogleLogin = async () => {
    setSigningIn(true);
    setLocalDiagnosis(null);
    clearAuthError();
    try {
      await signInWithGooglePopup();
    } catch (err) {
      setLocalDiagnosis(formatFirebaseAuthError(err, undefined, FIREBASE_PROJECT_ID));
    } finally {
      setSigningIn(false);
    }
  };

  const handleRedirectLogin = async () => {
    setRedirecting(true);
    setLocalDiagnosis(null);
    clearAuthError();
    try {
      await signInWithGoogleRedirect();
    } catch (err) {
      setLocalDiagnosis(formatFirebaseAuthError(err, undefined, FIREBASE_PROJECT_ID));
      setRedirecting(false);
    }
  };

  const handleCopyHostname = async (hostname: string) => {
    try {
      await navigator.clipboard.writeText(hostname);
      setCopiedHost(true);
      setTimeout(() => setCopiedHost(false), 2000);
    } catch {
      // Fallback: user can select text directly
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 grid lg:grid-cols-12">
      {/* Left: Auth & Brand Panel */}
      <div className="lg:col-span-6 xl:col-span-5 flex flex-col justify-between p-8 sm:p-12 lg:p-16 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center font-display font-bold text-sm">
              AP
            </div>
            <span className="font-display font-bold text-lg tracking-tight whitespace-nowrap">
              ApplyPilot AI
            </span>
          </div>
          <span className="text-xs text-slate-500 dark:text-slate-400">India Career Operations</span>
        </div>

        <div className="my-12 max-w-md space-y-8">
          <div className="space-y-3">
            <p className="text-xs font-medium text-blue-600 dark:text-blue-400">
              Truthful AI Job Assistant
            </p>
            <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white leading-tight">
              Discover matching roles and prepare verified applications.
            </h1>
            <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed">
              Sign in with your Google account to parse your resume without fabrication, score Indian job openings, tailor resumes, and retain instant kill-switch control.
            </p>
          </div>

          <div className="space-y-3">
            <button
              type="button"
              onClick={handleGoogleLogin}
              disabled={signingIn || redirecting}
              className="w-full min-h-[48px] flex items-center justify-center gap-3 px-5 py-3 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 cursor-pointer"
            >
              {signingIn || redirecting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{redirecting ? 'Redirecting to Google…' : 'Signing in with Google…'}</span>
                </>
              ) : (
                <>
                  <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="currentColor"
                      d="M21.35 11.1h-9.18v2.92h5.27c-.23 1.48-1.74 4.35-5.27 4.35-3.17 0-5.76-2.63-5.76-5.87s2.59-5.87 5.76-5.87c1.81 0 3.02.77 3.71 1.43l2.53-2.44C16.78 4.1 14.68 3.2 12.17 3.2 7.12 3.2 3.02 7.3 3.02 12.5s4.1 9.3 9.15 9.3c5.28 0 8.78-3.71 8.78-8.94 0-.6-.06-1.06-.15-1.76z"
                    />
                  </svg>
                  <span>Sign in with Google</span>
                  <ArrowRight className="w-4 h-4 ml-1" />
                </>
              )}
            </button>

            {activeDiagnosis && (
              <div
                role="alert"
                className="p-4 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/50 text-xs text-red-800 dark:text-red-200 space-y-2.5"
              >
                <div className="font-semibold text-red-900 dark:text-red-100">
                  {activeDiagnosis.title}
                </div>
                <p className="leading-relaxed">{activeDiagnosis.message}</p>

                {activeDiagnosis.isUnauthorizedDomain && (
                  <div className="pt-2 border-t border-red-200/80 dark:border-red-900/80 space-y-2">
                    <div className="flex items-center justify-between gap-2 bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900 rounded-md px-2.5 py-1.5">
                      <code className="font-mono text-[11px] text-slate-900 dark:text-slate-100 truncate select-all">
                        {activeDiagnosis.currentHostname}
                      </code>
                      <button
                        type="button"
                        onClick={() => handleCopyHostname(activeDiagnosis.currentHostname)}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline shrink-0 cursor-pointer"
                      >
                        {copiedHost ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                        {copiedHost ? 'Copied' : 'Copy domain'}
                      </button>
                    </div>
                    <a
                      href={activeDiagnosis.firebaseConsoleUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 font-semibold text-blue-700 dark:text-blue-400 hover:underline"
                    >
                      Open Firebase Authorized Domains Settings
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>
                )}

                {activeDiagnosis.suggestRedirectFallback && (
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={handleRedirectLogin}
                      disabled={redirecting}
                      className="w-full py-2 px-3 rounded-md bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      Continue with Redirect Sign-In
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="pt-6 border-t border-slate-200 dark:border-slate-800 space-y-4">
            <div className="flex items-start gap-3">
              <FileCheck2 className="w-4 h-4 mt-0.5 text-slate-500 dark:text-slate-400 shrink-0" />
              <div className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                <span className="font-semibold text-slate-900 dark:text-slate-100">Zero fabrication policy</span>
                {' · '}Never invents skills, companies, employment dates, CTC, or screening answers.
              </div>
            </div>
            <div className="flex items-start gap-3">
              <ShieldCheck className="w-4 h-4 mt-0.5 text-slate-500 dark:text-slate-400 shrink-0" />
              <div className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                <span className="font-semibold text-slate-900 dark:text-slate-100">Platform-compliant execution</span>
                {' · '}Manual handoff packs for LinkedIn, Naukri, and Indeed; auto-submit only on explicitly authorized connectors.
              </div>
            </div>
            <div className="flex items-start gap-3">
              <OctagonAlert className="w-4 h-4 mt-0.5 text-slate-500 dark:text-slate-400 shrink-0" />
              <div className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                <span className="font-semibold text-slate-900 dark:text-slate-100">Instant STOP APPLYING kill switch</span>
                {' · '}Persisted in Firestore and verified by cloud workers before every submission.
              </div>
            </div>
          </div>
        </div>

        <p className="text-xs text-slate-500 dark:text-slate-400">
          Private multi-user workspace · Isolated Firestore rules per authenticated account · Never collects Aadhaar, PAN, or banking credentials.
        </p>
      </div>

      {/* Right: Architectural Visual Showcase */}
      <div className="hidden lg:block lg:col-span-6 xl:col-span-7 relative overflow-hidden bg-slate-900">
        {!imgFailed ? (
          <img
            src={LOGIN_VISUAL_PATH}
            alt="Sunlit Bengaluru software engineering studio workspace"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-slate-800 via-slate-900 to-blue-950 flex items-center justify-center">
            <Compass className="w-20 h-20 text-slate-600" />
          </div>
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/85 via-slate-950/35 to-transparent" />
        <div className="absolute bottom-12 left-12 right-12 max-w-xl text-white space-y-4">
          <p className="text-xs font-medium text-slate-300">
            Bengaluru · Hyderabad · Pune · Mumbai · Chennai · Delhi NCR · Remote India
          </p>
          <h2 className="font-display text-2xl xl:text-3xl font-semibold leading-snug">
            Every application verified against your real resume, with transparent match scoring and cloud-ready control.
          </h2>
          <div className="grid grid-cols-3 gap-6 pt-4 border-t border-white/15">
            <div>
              <div className="font-mono text-xl font-semibold tabular-nums">75%+</div>
              <div className="text-xs text-slate-300 mt-0.5">Default match floor</div>
            </div>
            <div>
              <div className="font-mono text-xl font-semibold tabular-nums">20+</div>
              <div className="text-xs text-slate-300 mt-0.5">India FAQ templates</div>
            </div>
            <div>
              <div className="font-mono text-xl font-semibold tabular-nums">100%</div>
              <div className="text-xs text-slate-300 mt-0.5">Owner-isolated data</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
