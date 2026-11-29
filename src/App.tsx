import React, { useState } from 'react';
import {
  LayoutDashboard,
  Bell,
  Search,
  Sparkles,
  FileCheck2,
  ClipboardList,
  Calendar,
  User,
  FileText,
  History,
  Sliders,
  HelpCircle,
  Cpu,
  Plug,
  Settings,
  OctagonAlert,
  Sun,
  Moon,
  Menu,
  X,
  Loader2,
  Send,
} from 'lucide-react';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { AppProvider, useApp } from './context/AppContext.tsx';
import { signOutUser } from './lib/firebase.ts';
import { LoginScreen } from './components/LoginScreen.tsx';
import { OnboardingWizard } from './components/OnboardingWizard.tsx';
import { DashboardScreen } from './components/DashboardScreen.tsx';
import { DirectJobLinksScreen } from './components/DirectJobLinksScreen.tsx';
import {
  MyProfileScreen,
  MyResumeScreen,
  ResumeVersionHistoryScreen,
} from './components/ProfileResumeScreens.tsx';
import {
  JobPreferencesScreen,
  QuestionBankScreen,
} from './components/PreferencesQuestionsScreens.tsx';
import {
  JobDetailsScreen,
  JobDiscoveryScreen,
  RecommendedJobsScreen,
} from './components/JobDiscoveryScreens.tsx';
import {
  ApplicationReviewScreen,
  ApplicationTrackerScreen,
  InterviewTrackerScreen,
} from './components/ApplicationWorkflowScreens.tsx';
import {
  AccountSettingsScreen,
  AutomationSettingsScreen,
  IntegrationsScreen,
  NotificationsScreen,
} from './components/ControlSettingsScreens.tsx';
import type { ScreenId } from '../shared/types.ts';

interface NavGroup {
  heading: string;
  items: Array<{ id: ScreenId; label: string; icon: React.ComponentType<{ className?: string }> }>;
}

const NAV_GROUPS: NavGroup[] = [
  {
    heading: 'Overview',
    items: [
      { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
      { id: 'direct-jobs', label: 'Direct Job Links', icon: Send },
      { id: 'notifications', label: 'Notifications', icon: Bell },
    ],
  },
  {
    heading: 'Jobs & Applications',
    items: [
      { id: 'job-discovery', label: 'Job Discovery', icon: Search },
      { id: 'recommended-jobs', label: 'Recommended Jobs', icon: Sparkles },
      { id: 'application-review', label: 'Application Review', icon: FileCheck2 },
      { id: 'application-tracker', label: 'Application Tracker', icon: ClipboardList },
      { id: 'interview-tracker', label: 'Interview Tracker', icon: Calendar },
    ],
  },
  {
    heading: 'Candidate Profile',
    items: [
      { id: 'profile', label: 'My Profile', icon: User },
      { id: 'resume', label: 'My Resume', icon: FileText },
      { id: 'resume-history', label: 'Resume History', icon: History },
      { id: 'preferences', label: 'Job Preferences', icon: Sliders },
      { id: 'question-bank', label: 'Question Bank', icon: HelpCircle },
    ],
  },
  {
    heading: 'Automation & Control',
    items: [
      { id: 'automation-settings', label: 'Automation Settings', icon: Cpu },
      { id: 'integrations', label: 'Integrations', icon: Plug },
      { id: 'account-settings', label: 'Account Settings', icon: Settings },
    ],
  },
];

const SCREEN_TITLES: Record<ScreenId, string> = {
  dashboard: 'Dashboard',
  'direct-jobs': 'Direct Job Links with Ready Content',
  notifications: 'Notifications',
  'job-discovery': 'Job Discovery',
  'recommended-jobs': 'Recommended Jobs',
  'job-details': 'Job Details',
  'application-review': 'Application Review',
  'application-tracker': 'Application Tracker',
  'interview-tracker': 'Interview Tracker',
  profile: 'My Profile',
  resume: 'My Resume',
  'resume-history': 'Resume Version History',
  preferences: 'Job Preferences',
  'question-bank': 'Question Bank',
  'automation-settings': 'Automation Settings',
  integrations: 'Integrations',
  'account-settings': 'Account Settings',
};

function WorkspaceShell() {
  const {
    firebaseUser,
    authLoading,
    dataLoading,
    initError,
    retryWorkspaceInit,
    account,
    activeScreen,
    setActiveScreen,
    notifications,
    workerSettings,
    theme,
    toggleTheme,
    toasts,
    dismissToast,
    isStopping,
    isRunningWorker,
    handleStopApplying,
  } = useApp();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  if (authLoading || (firebaseUser && dataLoading && !account)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300">
        <div className="flex items-center gap-3 text-sm font-medium">
          <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
          <span>Loading ApplyPilot AI workspace…</span>
        </div>
      </div>
    );
  }

  if (!firebaseUser) {
    return <LoginScreen />;
  }

  if (initError && !account) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6">
        <div className="max-w-md w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <h1 className="font-display text-lg font-bold text-slate-900 dark:text-white">
            Could not load your workspace
          </h1>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            Your Google session succeeded, but Firestore initialization returned an error. Check your internet connection and retry.
          </p>
          <p className="text-[11px] font-mono text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-lg px-3 py-2 break-words">
            {initError.length > 260 ? `${initError.slice(0, 260)}…` : initError}
          </p>
          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={retryWorkspaceInit}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg cursor-pointer"
            >
              Retry Workspace Load
            </button>
            <button
              type="button"
              onClick={() => void signOutUser()}
              className="px-4 py-2 text-xs font-semibold border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-lg cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (account && !account.onboardingCompleted) {
    return (
      <>
        <OnboardingWizard />
        <ToastStack toasts={toasts} dismiss={dismissToast} />
      </>
    );
  }

  const unreadCount = notifications.filter((n) => !n.read).length;
  const isAutomationActive = Boolean(workerSettings?.autoApplyEnabled) || isRunningWorker;

  const navigate = (screen: ScreenId) => {
    setActiveScreen(screen);
    setMobileMenuOpen(false);
  };

  const renderScreen = () => {
    switch (activeScreen) {
      case 'dashboard':
        return <DashboardScreen />;
      case 'direct-jobs':
        return <DirectJobLinksScreen />;
      case 'profile':
        return <MyProfileScreen />;
      case 'resume':
        return <MyResumeScreen />;
      case 'resume-history':
        return <ResumeVersionHistoryScreen />;
      case 'preferences':
        return <JobPreferencesScreen />;
      case 'question-bank':
        return <QuestionBankScreen />;
      case 'job-discovery':
        return <JobDiscoveryScreen />;
      case 'recommended-jobs':
        return <RecommendedJobsScreen />;
      case 'job-details':
        return <JobDetailsScreen />;
      case 'application-review':
        return <ApplicationReviewScreen />;
      case 'application-tracker':
        return <ApplicationTrackerScreen />;
      case 'interview-tracker':
        return <InterviewTrackerScreen />;
      case 'notifications':
        return <NotificationsScreen />;
      case 'automation-settings':
        return <AutomationSettingsScreen />;
      case 'integrations':
        return <IntegrationsScreen />;
      case 'account-settings':
        return <AccountSettingsScreen />;
      default:
        return <DashboardScreen />;
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800">
        <div className="h-16 px-5 flex items-center gap-2.5 border-b border-slate-200 dark:border-slate-800 shrink-0">
          <div className="w-7 h-7 rounded-lg bg-blue-600 text-white flex items-center justify-center font-display font-bold text-xs">
            AP
          </div>
          <span className="font-display font-bold text-base tracking-tight whitespace-nowrap">
            ApplyPilot AI
          </span>
        </div>

        <nav className="flex-1 overflow-y-auto py-4 px-3 space-y-5">
          {NAV_GROUPS.map((group) => (
            <div key={group.heading} className="space-y-1">
              <div className="px-3 text-[11px] font-medium text-slate-400 dark:text-slate-500">
                {group.heading}
              </div>
              {group.items.map((item) => {
                const Icon = item.icon;
                const active =
                  activeScreen === item.id ||
                  (item.id === 'job-discovery' && activeScreen === 'job-details');
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => navigate(item.id)}
                    className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-400'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 truncate">
                      <Icon className="w-4 h-4 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.id === 'notifications' && unreadCount > 0 && (
                      <span className="font-mono text-xs font-semibold tabular-nums text-blue-600 dark:text-blue-400">
                        {unreadCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 text-xs">
          <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
            {account?.displayName || firebaseUser.displayName}
          </div>
          <div className="text-slate-500 dark:text-slate-400 truncate mt-0.5">
            {firebaseUser.email}
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/50"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-72 max-w-[85vw] bg-white dark:bg-slate-900 h-full flex flex-col border-r border-slate-200 dark:border-slate-800">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
              <span className="font-display font-bold text-base">ApplyPilot AI</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="p-2 text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto py-4 px-3 space-y-5">
              {NAV_GROUPS.map((group) => (
                <div key={group.heading} className="space-y-1">
                  <div className="px-3 text-[11px] font-medium text-slate-400">{group.heading}</div>
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const active = activeScreen === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => navigate(item.id)}
                        className={`w-full min-h-[44px] flex items-center justify-between gap-2.5 px-3 py-2 rounded-lg text-sm font-medium ${
                          active
                            ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-400'
                            : 'text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        <span className="flex items-center gap-2.5">
                          <Icon className="w-4 h-4 shrink-0" />
                          <span>{item.label}</span>
                        </span>
                        {item.id === 'notifications' && unreadCount > 0 && (
                          <span className="font-mono text-xs font-semibold tabular-nums text-blue-600">
                            {unreadCount}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content Viewport */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Top Bar Contract (Contextual Breadcrumb + Primary Safety/Theme Action) */}
        <header className="sticky top-0 z-30 h-14 sm:h-16 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden p-2 -ml-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 truncate">
              <span className="hidden sm:inline">ApplyPilot AI / </span>
              <span className="font-semibold text-slate-900 dark:text-white">
                {SCREEN_TITLES[activeScreen]}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {isAutomationActive && (
              <button
                type="button"
                onClick={handleStopApplying}
                disabled={isStopping}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-red-600 hover:bg-red-700 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
              >
                <OctagonAlert className="w-3.5 h-3.5" />
                <span>STOP APPLYING</span>
              </button>
            )}
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle theme"
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 pb-24 sm:p-6 sm:pb-24 lg:p-8 lg:pb-8 max-w-[1320px] w-full mx-auto">
          {renderScreen()}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar (4 Thumb-Zone Tabs, <=15% total sticky chrome with header) */}
      <nav
        aria-label="Mobile quick navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-30 h-16 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-t border-slate-200 dark:border-slate-800 grid grid-cols-4"
      >
        {[
          { id: 'dashboard' as ScreenId, label: 'Home', icon: LayoutDashboard },
          { id: 'direct-jobs' as ScreenId, label: 'Direct Jobs', icon: Send },
          { id: 'application-tracker' as ScreenId, label: 'Applied', icon: ClipboardList },
          { id: 'resume' as ScreenId, label: 'Resume', icon: FileText },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeScreen === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => navigate(tab.id)}
              className={`flex flex-col items-center justify-center gap-1 text-[11px] font-medium cursor-pointer ${
                active
                  ? 'text-blue-600 dark:text-blue-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
      </nav>

      <ToastStack toasts={toasts} dismiss={dismissToast} />
    </div>
  );
}

function ToastStack({
  toasts,
  dismiss,
}: {
  toasts: Array<{ id: string; tone: 'success' | 'error' | 'info' | 'warning'; message: string }>;
  dismiss: (id: string) => void;
}) {
  if (toasts.length === 0) return null;
  return (
    <div className="fixed bottom-20 lg:bottom-4 right-4 z-50 flex flex-col gap-2 max-w-md w-[calc(100vw-2rem)]">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className={`flex items-start justify-between gap-3 px-4 py-3 rounded-xl border text-xs font-medium shadow-md ${
            t.tone === 'error'
              ? 'bg-red-50 dark:bg-red-950 border-red-200 dark:border-red-900 text-red-800 dark:text-red-200'
              : t.tone === 'warning'
                ? 'bg-amber-50 dark:bg-amber-950 border-amber-200 dark:border-amber-900 text-amber-900 dark:text-amber-200'
                : t.tone === 'success'
                  ? 'bg-emerald-50 dark:bg-emerald-950 border-emerald-200 dark:border-emerald-900 text-emerald-900 dark:text-emerald-200'
                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200'
          }`}
        >
          <span className="leading-relaxed">{t.message}</span>
          <button
            type="button"
            onClick={() => dismiss(t.id)}
            aria-label="Dismiss notification"
            className="opacity-70 hover:opacity-100 shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppProvider>
        <WorkspaceShell />
      </AppProvider>
    </ErrorBoundary>
  );
}
