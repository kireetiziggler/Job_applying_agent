import React, { useEffect, useState } from 'react';
import {
  Bell,
  Check,
  OctagonAlert,
  ShieldCheck,
  Download,
  Trash2,
  LogOut,
  Sun,
  Moon,
  DollarSign,
  Loader2,
} from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { apiJson } from '../lib/apiClient.ts';
import { signOutUser } from '../lib/firebase.ts';
import {
  deleteAllUserData,
  exportAllUserData,
  markNotificationRead,
  updateWorkerSettings,
} from '../lib/firestoreRepo.ts';
import { JOB_SOURCE_CONNECTORS } from '../../shared/constants.ts';
import type { NotificationPreferences, ScreenId } from '../../shared/types.ts';

// ---------------------------------------------------------------------------
// Screen 14: Notifications
// ---------------------------------------------------------------------------

export function NotificationsScreen() {
  const {
    firebaseUser,
    notifications,
    workerSettings,
    setActiveScreen,
    setSelectedJobId,
    setSelectedApplicationId,
    notify,
  } = useApp();

  const prefs = workerSettings?.notificationPrefs;

  const handleTogglePref = async (key: keyof NotificationPreferences) => {
    if (!firebaseUser || !prefs) return;
    try {
      await updateWorkerSettings(firebaseUser.uid, {
        notificationPrefs: { ...prefs, [key]: !prefs[key] },
      });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to update notification preferences.');
    }
  };

  const handleOpen = async (n: (typeof notifications)[number]) => {
    if (!firebaseUser) return;
    if (!n.read) {
      await markNotificationRead(firebaseUser.uid, n.id, true);
    }
    if (n.actionScreen === 'job-details' && n.relatedId) {
      setSelectedJobId(n.relatedId);
      setActiveScreen('job-details');
    } else if (n.actionScreen === 'application-review' && n.relatedId) {
      setSelectedApplicationId(n.relatedId);
      setActiveScreen('application-review');
    } else if (n.actionScreen) {
      setActiveScreen(n.actionScreen as ScreenId);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="font-display text-2xl font-bold">Notifications</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
            Deduplicated alerts for strong matches, prepared packs, confirmed submissions, interviews, and STOP APPLYING events.
          </p>
        </div>
        <button
          type="button"
          onClick={async () => {
            if (!firebaseUser) return;
            for (const n of notifications.filter((x) => !x.read)) {
              await markNotificationRead(firebaseUser.uid, n.id, true);
            }
            notify('info', 'All notifications marked read.');
          }}
          className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
        >
          Mark all read
        </button>
      </div>

      <div className="grid lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-200 dark:divide-slate-800">
          {notifications.length === 0 ? (
            <div className="p-10 text-center space-y-2 text-sm text-slate-500">
              <Bell className="w-7 h-7 mx-auto text-slate-400" />
              <p>No notifications yet.</p>
            </div>
          ) : (
            notifications.map((n) => (
              <div
                key={n.id}
                className={`p-4 flex items-start justify-between gap-4 ${
                  !n.read ? 'bg-blue-50/40 dark:bg-blue-950/20' : ''
                }`}
              >
                <button
                  type="button"
                  onClick={() => handleOpen(n)}
                  className="text-left flex-1 space-y-1 cursor-pointer"
                >
                  <div className="text-sm font-semibold text-slate-900 dark:text-white">
                    {n.title}
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400">{n.message}</p>
                </button>
                {!n.read && (
                  <button
                    type="button"
                    onClick={() => firebaseUser && markNotificationRead(firebaseUser.uid, n.id, true)}
                    className="p-1.5 text-slate-400 hover:text-emerald-600 cursor-pointer"
                    aria-label="Mark as read"
                  >
                    <Check className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))
          )}
        </div>

        <div className="lg:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3 self-start">
          <h2 className="font-display text-sm font-semibold">Notification Preferences</h2>
          {prefs &&
            (
              [
                ['newMatch', 'New matching jobs'],
                ['appPrepared', 'Applications prepared'],
                ['appSubmitted', 'Confirmed submissions'],
                ['needsAction', 'Applications needing user input'],
                ['submissionFailed', 'Submission failures'],
                ['interview', 'Interview invitations'],
                ['automationStopped', 'Automation STOP events'],
                ['integrationError', 'Integration & auth errors'],
              ] as Array<[keyof NotificationPreferences, string]>
            ).map(([key, label]) => (
              <label key={key} className="flex items-center justify-between gap-3 text-xs cursor-pointer py-1">
                <span className="text-slate-700 dark:text-slate-300">{label}</span>
                <input
                  type="checkbox"
                  checked={Boolean(prefs[key])}
                  onChange={() => handleTogglePref(key)}
                  className="w-4 h-4 rounded border-slate-300 text-blue-600"
                />
              </label>
            ))}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Screen 15: Automation Settings & Cost Control
// ---------------------------------------------------------------------------

export function AutomationSettingsScreen() {
  const {
    firebaseUser,
    workerSettings,
    workerLogs,
    systemStatus,
    handleStartApplying,
    handleStopApplying,
    isStopping,
    notify,
  } = useApp();

  const [saving, setSaving] = useState(false);
  const [budgetDraft, setBudgetDraft] = useState<string>(
    String(workerSettings?.monthlyBudgetUsd ?? 15)
  );

  useEffect(() => {
    if (workerSettings?.monthlyBudgetUsd !== undefined) {
      setBudgetDraft(String(workerSettings.monthlyBudgetUsd));
    }
  }, [workerSettings?.monthlyBudgetUsd]);

  if (!workerSettings) return null;

  const budgetPct = Math.min(
    100,
    Math.round(((workerSettings.estimatedMonthSpendUsd || 0) / (workerSettings.monthlyBudgetUsd || 15)) * 100)
  );

  const handlePatch = async (patch: Parameters<typeof updateWorkerSettings>[1]) => {
    if (!firebaseUser) return;
    setSaving(true);
    try {
      await updateWorkerSettings(firebaseUser.uid, patch);
      if (
        workerSettings.autoApplyEnabled &&
        (patch.intervalMinutes !== undefined || patch.allowAuthorizedAutoSubmit !== undefined)
      ) {
        void handleStartApplying();
      }
      notify('success', 'Automation setting saved.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save setting.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-5xl space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold">Automation Settings & Cost Control</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
            Configure cloud worker cadence, authorized auto-submission permissions, STOP APPLYING kill switch, and monthly AI budget alerts.
          </p>
        </div>
        <button
          type="button"
          onClick={handleStopApplying}
          disabled={isStopping}
          className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-bold text-white bg-red-600 hover:bg-red-700 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
        >
          <OctagonAlert className="w-4 h-4" />
          STOP APPLYING
        </button>
      </div>

      {/* Execution & Safety Settings */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
        <h2 className="font-display text-base font-semibold">Worker Execution Controls</h2>

        <div className="grid sm:grid-cols-2 gap-6">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Cloud Scheduler Interval (minutes)
            </label>
            <select
              value={workerSettings.intervalMinutes}
              disabled={saving}
              onChange={(e) => handlePatch({ intervalMinutes: Number(e.target.value) })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
            >
              <option value={30}>Every 30 minutes</option>
              <option value={60}>Every 60 minutes (Recommended)</option>
              <option value={120}>Every 2 hours</option>
              <option value={360}>Every 6 hours</option>
              <option value={1440}>Once daily (24 hours)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Monthly AI Budget Warning (USD)
            </label>
            <input
              type="number"
              min={1}
              max={1000}
              value={budgetDraft}
              onChange={(e) => setBudgetDraft(e.target.value)}
              onBlur={() => {
                const parsed = Math.max(1, Number(budgetDraft) || 15);
                setBudgetDraft(String(parsed));
                if (parsed !== workerSettings.monthlyBudgetUsd) {
                  void handlePatch({ monthlyBudgetUsd: parsed });
                }
              }}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums"
            />
          </div>
        </div>

        <label className="flex items-start gap-3 p-4 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(workerSettings.allowAuthorizedAutoSubmit)}
            onChange={(e) => handlePatch({ allowAuthorizedAutoSubmit: e.target.checked })}
            className="w-4 h-4 mt-0.5 rounded border-slate-300 text-blue-600"
          />
          <div className="text-xs space-y-1">
            <div className="font-semibold text-slate-900 dark:text-white">
              Permit automatic submission on explicitly authorized partner connectors only
            </div>
            <p className="text-slate-600 dark:text-slate-400">
              When enabled, ApplyPilot AI may automatically submit ONLY to connectors marked Authorized Partner / Official API when match score meets your floor, zero questions need input, daily cap is not reached, and STOP APPLYING is inactive. LinkedIn, Indeed, and Naukri ALWAYS stay manual handoff.
            </p>
          </div>
        </label>

        <div className="space-y-1.5 text-xs text-slate-600 dark:text-slate-400">
          <div>
            Built-in Server Background Worker:{' '}
            <strong className="text-emerald-700 dark:text-emerald-400">
              Active & Ready (Zero manual secrets required)
            </strong>
          </div>
          <div>
            Optional External Google Cloud Scheduler:{' '}
            <strong className={systemStatus?.cloudSchedulerConfigured ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-700 dark:text-slate-300'}>
              {systemStatus?.cloudSchedulerConfigured
                ? 'Verified & Active'
                : 'Optional for Cloud Run Jobs (auto-generated secret script in DEPLOYMENT.md)'}
            </strong>
          </div>
        </div>
      </section>

      {/* Transparent Cost Visibility */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <div className="flex items-center gap-2">
          <DollarSign className="w-4 h-4 text-blue-600 dark:text-blue-400" />
          <h2 className="font-display text-base font-semibold">Usage & Google Cloud Cost Transparency</h2>
        </div>

        <div className="grid sm:grid-cols-3 gap-4">
          <div className="p-4 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            <div className="text-xs text-slate-500">Gemini API Calls (Month)</div>
            <div className="font-mono text-2xl font-semibold tabular-nums mt-1">
              {workerSettings.estimatedApiCalls || 0}
            </div>
          </div>
          <div className="p-4 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            <div className="text-xs text-slate-500">Estimated AI Spend</div>
            <div className="font-mono text-2xl font-semibold tabular-nums mt-1">
              ${(workerSettings.estimatedMonthSpendUsd || 0).toFixed(4)}
            </div>
          </div>
          <div className="p-4 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            <div className="text-xs text-slate-500">Monthly Budget Usage</div>
            <div className="font-mono text-2xl font-semibold tabular-nums mt-1">
              {budgetPct}% of ${workerSettings.monthlyBudgetUsd}
            </div>
          </div>
        </div>

        <div className="text-xs text-slate-600 dark:text-slate-400 space-y-1.5 pt-2">
          <p className="font-semibold text-slate-800 dark:text-slate-200">
            Google Cloud services that may incur usage-based charges beyond free tiers:
          </p>
          <ul className="list-disc pl-5 space-y-1">
            <li><strong>Gemini API</strong>: Charged per input/output token. ApplyPilot AI uses Gemini 4 Hydrogen and description-hash caching to minimize calls.</li>
            <li><strong>Cloud Run & Cloud Run Jobs</strong>: Pay-per-second CPU/memory during scheduled worker execution (scheduled jobs avoid always-on idle charges).</li>
            <li><strong>Cloud Firestore & Cloud Storage</strong>: Charged per document read/write/delete and stored resume bytes beyond free tier quotas.</li>
            <li><strong>Google Cloud Scheduler</strong>: First 3 jobs per billing account are typically free; additional jobs incur a small monthly fee.</li>
          </ul>
        </div>
      </section>

      {/* Worker Audit Logs */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
        <h2 className="font-display text-base font-semibold">Worker Execution Logs ({workerLogs.length})</h2>
        {workerLogs.length === 0 ? (
          <p className="text-xs text-slate-500">No executions logged yet.</p>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {workerLogs.slice(0, 10).map((log) => (
              <div key={log.id} className="py-3 text-xs space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {log.trigger} · <span className="font-mono">{log.status}</span>
                  </span>
                  <span className="font-mono tabular-nums text-slate-500">
                    Discovered {log.jobsDiscovered} · Matched {log.jobsMatched} · Prepared {log.appsPrepared} · Submitted {log.appsSubmitted}
                  </span>
                </div>
                <p className="text-slate-600 dark:text-slate-400">{log.summary}</p>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Screen 16: Integrations (Compliant Capability Matrix)
// ---------------------------------------------------------------------------

export function IntegrationsScreen() {
  const { firebaseUser, workerSettings, systemStatus, notify } = useApp();
  const connectors = systemStatus?.connectors || JOB_SOURCE_CONNECTORS;
  const enabled = workerSettings?.enabledConnectors || [];

  const toggleConnector = async (id: string) => {
    if (!firebaseUser) return;
    const next = enabled.includes(id) ? enabled.filter((c) => c !== id) : [...enabled, id];
    try {
      await updateWorkerSettings(firebaseUser.uid, { enabledConnectors: next });
      notify('success', 'Discovery connector list updated.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to update connectors.');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold">Integrations & Platform Compliance</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
          Every Indian job source declares its exact permitted capabilities. ApplyPilot AI never scrapes protected portals, never bypasses CAPTCHAs/MFA, and never auto-submits where prohibited.
        </p>
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-200 dark:divide-slate-800">
        {connectors.map((c) => {
          const isEnabled = enabled.includes(c.id);
          return (
            <div key={c.id} className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="space-y-1 max-w-3xl">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">{c.name}</h2>
                  <span aria-hidden="true" className="text-slate-400">·</span>
                  <span className="text-xs font-mono text-blue-600 dark:text-blue-400">
                    {c.capability.replace(/_/g, ' ')}
                  </span>
                  <span aria-hidden="true" className="text-slate-400">·</span>
                  <span className="text-xs text-slate-500">{c.region}</span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  {c.complianceNote}
                </p>
                <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-3 pt-1">
                  <span>Discovery: <strong>{c.supportsDiscovery ? 'Permitted API/Feed' : 'Manual URL Import'}</strong></span>
                  <span>·</span>
                  <span>Auto-Submit: <strong>{c.supportsAuthorizedAutoSubmit ? 'Authorized' : 'Prohibited (Manual Handoff)'}</strong></span>
                  {c.requiresCredentials && (
                    <>
                      <span>·</span>
                      <span className={c.credentialsConfigured ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>
                        {c.credentialsConfigured ? 'Server credentials active' : 'Credentials not configured'}
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="shrink-0">
                {c.supportsDiscovery ? (
                  <button
                    type="button"
                    onClick={() => toggleConnector(c.id)}
                    className={`px-3.5 py-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
                      isEnabled
                        ? 'bg-blue-600 border-blue-600 text-white'
                        : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {isEnabled ? 'Enabled for Discovery' : 'Enable Discovery'}
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                    <ShieldCheck className="w-4 h-4" />
                    Manual Handoff Active
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Screen 17: Account Settings (Theme, Data Export, Account Deletion, Sign Out)
// ---------------------------------------------------------------------------

export function AccountSettingsScreen() {
  const { firebaseUser, account, theme, toggleTheme, notify } = useApp();
  const [exporting, setExporting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState('');
  const [deleting, setDeleting] = useState(false);

  const handleExport = async () => {
    if (!firebaseUser) return;
    setExporting(true);
    try {
      const data = await exportAllUserData(firebaseUser.uid);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `applypilot-data-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      notify('success', 'Full personal data export downloaded.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setExporting(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (!firebaseUser || confirmDelete !== 'DELETE') return;
    setDeleting(true);
    try {
      await apiJson('/api/worker/stop', { method: 'POST' }).catch(() => {});
      await deleteAllUserData(firebaseUser.uid);
      await signOutUser();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to delete workspace data.');
      setDeleting(false);
    }
  };

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold">Account Settings</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
          Manage your Google session, workspace theme, personal data export, and complete account deletion.
        </p>
      </div>

      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="text-sm font-semibold">{account?.displayName || firebaseUser?.displayName}</div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {firebaseUser?.email} · UID: <span className="font-mono">{firebaseUser?.uid.slice(0, 12)}…</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => signOutUser()}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            Sign Out
          </button>
        </div>

        <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <div className="text-sm font-medium">Appearance</div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Switch between light and dark workspace themes.
            </div>
          </div>
          <button
            type="button"
            onClick={toggleTheme}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold border border-slate-300 dark:border-slate-700 rounded-lg cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            {theme === 'dark' ? 'Switch to Light' : 'Switch to Dark'}
          </button>
        </div>
      </section>

      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <h2 className="font-display text-base font-semibold">Privacy & Data Portability</h2>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Download a complete JSON copy of your profile, resumes, preferences, question bank, saved jobs, applications, and logs.
          </p>
          <button
            type="button"
            onClick={handleExport}
            disabled={exporting}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
          >
            {exporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            Export Personal Data (JSON)
          </button>
        </div>
      </section>

      <section className="bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900 rounded-xl p-6 space-y-4">
        <h2 className="font-display text-base font-semibold text-red-700 dark:text-red-400">
          Delete Account & All Stored Data
        </h2>
        <p className="text-xs text-slate-600 dark:text-slate-400">
          Permanently erases your Firestore profile, resumes, question bank, saved jobs, applications, and automation logs, then signs you out. Type <strong className="font-mono">DELETE</strong> below to confirm.
        </p>
        <div className="flex flex-col sm:flex-row gap-3">
          <input
            type="text"
            value={confirmDelete}
            onChange={(e) => setConfirmDelete(e.target.value)}
            placeholder="Type DELETE to confirm"
            className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
          />
          <button
            type="button"
            onClick={handleDeleteAccount}
            disabled={confirmDelete !== 'DELETE' || deleting}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-40 rounded-lg whitespace-nowrap cursor-pointer"
          >
            {deleting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
            Delete All My Data
          </button>
        </div>
      </section>
    </div>
  );
}
