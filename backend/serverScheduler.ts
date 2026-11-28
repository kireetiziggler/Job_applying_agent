/**
 * ApplyPilot AI — Built-in Server-Side Background Scheduler
 *
 * Runs strictly on the Node.js Express backend (never inside the browser).
 * Processes armed users on their configured interval even after the user closes
 * the web application, while strictly honoring STOP APPLYING, worker lease locks,
 * idempotency keys, and compliant connector policies.
 *
 * Zero manual environment variables or secret values are required to operate.
 */

import crypto from 'crypto';
import { stopRegistry } from './stopRegistry.ts';
import {
  executeUserAutomationCycle,
  type PipelineRunInput,
  type PipelineRunOutput,
} from '../workers/backgroundWorker.ts';
import { computeTodayDateStr, getEffectiveDailyCount } from '../services/applicationPolicy.ts';

export type ServerUserSnapshot = Omit<PipelineRunInput, 'uid' | 'checkStopFlag'>;

export interface PendingBackgroundRun {
  runId: string;
  completedAt: string;
  output: PipelineRunOutput;
}

export interface UserScheduleStatus {
  armed: boolean;
  intervalMinutes: number;
  nextScheduledRunAt: string;
  lastBackgroundRunAt: string;
  pendingResultCount: number;
}

interface ArmedUserEntry {
  uid: string;
  snapshot: ServerUserSnapshot;
  intervalMinutes: number;
  nextScheduledRunAtMs: number;
  lastBackgroundRunAt: string;
  running: boolean;
}

const MAX_PENDING_RUNS_PER_USER = 20;
const TICK_INTERVAL_MS = 30_000;

class ServerBackgroundScheduler {
  private armedUsers = new Map<string, ArmedUserEntry>();
  private pendingRuns = new Map<string, PendingBackgroundRun[]>();
  private loopHandle: ReturnType<typeof setInterval> | null = null;
  private isTickRunning = false;

  start(): void {
    if (this.loopHandle) return;
    this.loopHandle = setInterval(() => {
      void this.executeDueUsers().catch((err) => {
        console.error(
          JSON.stringify({
            ts: new Date().toISOString(),
            service: 'applypilot-server-scheduler',
            level: 'error',
            event: 'scheduler_tick_error',
            error: err instanceof Error ? err.message : String(err),
          })
        );
      });
    }, TICK_INTERVAL_MS);
    if (typeof this.loopHandle.unref === 'function') {
      this.loopHandle.unref();
    }
    console.log(
      JSON.stringify({
        ts: new Date().toISOString(),
        service: 'applypilot-server-scheduler',
        level: 'info',
        event: 'scheduler_started',
        tickIntervalMs: TICK_INTERVAL_MS,
      })
    );
  }

  stopLoop(): void {
    if (this.loopHandle) {
      clearInterval(this.loopHandle);
      this.loopHandle = null;
    }
  }

  armUser(
    uid: string,
    snapshot: ServerUserSnapshot,
    options?: { delayMs?: number }
  ): {
    armed: boolean;
    cancellationToken: string;
    nextScheduledRunAt: string;
    intervalMinutes: number;
  } {
    const stopRec = stopRegistry.clearStop(uid);
    const intervalMinutes = Math.min(1440, Math.max(15, Number(snapshot.workerSettings?.intervalMinutes || 60)));
    const existing = this.armedUsers.get(uid);
    const delayMs = options?.delayMs ?? intervalMinutes * 60_000;
    const nextScheduledRunAtMs = Date.now() + delayMs;

    this.armedUsers.set(uid, {
      uid,
      snapshot: {
        ...snapshot,
        workerSettings: {
          ...snapshot.workerSettings,
          uid,
          autoApplyEnabled: true,
          intervalMinutes,
        },
      },
      intervalMinutes,
      nextScheduledRunAtMs,
      lastBackgroundRunAt: existing?.lastBackgroundRunAt || snapshot.workerSettings?.lastRunAt || '',
      running: false,
    });

    return {
      armed: true,
      cancellationToken: stopRec.cancellationToken,
      nextScheduledRunAt: new Date(nextScheduledRunAtMs).toISOString(),
      intervalMinutes,
    };
  }

  updateSnapshot(uid: string, snapshot: ServerUserSnapshot): void {
    const existing = this.armedUsers.get(uid);
    if (!existing) return;
    const intervalMinutes = Math.min(1440, Math.max(15, Number(snapshot.workerSettings?.intervalMinutes || existing.intervalMinutes)));
    existing.snapshot = {
      ...snapshot,
      workerSettings: {
        ...snapshot.workerSettings,
        uid,
        autoApplyEnabled: true,
        intervalMinutes,
      },
    };
    if (intervalMinutes !== existing.intervalMinutes) {
      existing.intervalMinutes = intervalMinutes;
      existing.nextScheduledRunAtMs = Date.now() + intervalMinutes * 60_000;
    }
  }

  pauseUser(uid: string): void {
    this.armedUsers.delete(uid);
  }

  stopUser(uid: string) {
    this.armedUsers.delete(uid);
    return stopRegistry.triggerStop(uid);
  }

  getUserStatus(uid: string): UserScheduleStatus {
    const entry = this.armedUsers.get(uid);
    const pending = this.pendingRuns.get(uid) || [];
    return {
      armed: Boolean(entry) && !stopRegistry.isStopped(uid),
      intervalMinutes: entry?.intervalMinutes || 60,
      nextScheduledRunAt: entry ? new Date(entry.nextScheduledRunAtMs).toISOString() : '',
      lastBackgroundRunAt: entry?.lastBackgroundRunAt || '',
      pendingResultCount: pending.length,
    };
  }

  getPendingResults(uid: string): PendingBackgroundRun[] {
    return [...(this.pendingRuns.get(uid) || [])];
  }

  ackPendingResults(uid: string, runIds: string[]): number {
    if (!runIds.length) return 0;
    const idSet = new Set(runIds);
    const current = this.pendingRuns.get(uid) || [];
    const remaining = current.filter((r) => !idSet.has(r.runId));
    const removed = current.length - remaining.length;
    if (remaining.length === 0) {
      this.pendingRuns.delete(uid);
    } else {
      this.pendingRuns.set(uid, remaining);
    }
    return removed;
  }

  async executeDueUsers(options?: {
    forceUid?: string;
    runner?: typeof executeUserAutomationCycle;
  }): Promise<{ usersProcessed: number; runsCompleted: number }> {
    if (this.isTickRunning && !options?.forceUid) {
      return { usersProcessed: 0, runsCompleted: 0 };
    }
    this.isTickRunning = true;
    let usersProcessed = 0;
    let runsCompleted = 0;
    const runCycle = options?.runner || executeUserAutomationCycle;

    try {
      const now = Date.now();
      for (const [uid, entry] of Array.from(this.armedUsers.entries())) {
        if (options?.forceUid && options.forceUid !== uid) continue;
        if (entry.running) continue;
        if (!options?.forceUid && entry.nextScheduledRunAtMs > now) continue;

        if (stopRegistry.isStopped(uid)) {
          this.armedUsers.delete(uid);
          continue;
        }

        entry.running = true;
        usersProcessed++;

        try {
          const output = await runCycle({
            uid,
            ...entry.snapshot,
            checkStopFlag: async () => stopRegistry.isStopped(uid) || !this.armedUsers.has(uid),
          });

          const completedAt = new Date().toISOString();
          entry.lastBackgroundRunAt = completedAt;

          // Keep in-memory dedupe lists updated so repeated unattended cycles never duplicate jobs or submissions
          for (const discovered of output.discoveredResults) {
            entry.snapshot.existingJobs.push({
              id: discovered.job.sourceJobId,
              sourceId: discovered.job.sourceId,
              sourceJobId: discovered.job.sourceJobId,
              canonicalUrl: discovered.job.canonicalUrl,
              title: discovered.job.title,
              company: discovered.job.company,
              descriptionHash: discovered.job.descriptionHash,
            });
          }
          for (const prep of output.preparedApplications) {
            if (!entry.snapshot.existingApplicationKeys.includes(prep.idempotencyKey)) {
              entry.snapshot.existingApplicationKeys.push(prep.idempotencyKey);
            }
          }
          const today = computeTodayDateStr();
          const prevDaily = getEffectiveDailyCount(entry.snapshot.workerSettings);
          entry.snapshot.workerSettings = {
            ...entry.snapshot.workerSettings,
            dailyAppliedDate: today,
            dailyAppliedCount: prevDaily + output.appsSubmitted,
            lastRunAt: completedAt,
          };

          const taggedOutput: PipelineRunOutput = {
            ...output,
            summary: `[Scheduled Server Worker] ${output.summary}`,
          };

          const existingQueue = this.pendingRuns.get(uid) || [];
          existingQueue.push({
            runId: `bgrun_${crypto.randomBytes(8).toString('hex')}`,
            completedAt,
            output: taggedOutput,
          });
          this.pendingRuns.set(uid, existingQueue.slice(-MAX_PENDING_RUNS_PER_USER));
          runsCompleted++;

          if (output.stopTriggered || stopRegistry.isStopped(uid)) {
            this.armedUsers.delete(uid);
          } else if (this.armedUsers.has(uid)) {
            entry.nextScheduledRunAtMs = Date.now() + entry.intervalMinutes * 60_000;
          }
        } catch (err) {
          console.error(
            JSON.stringify({
              ts: new Date().toISOString(),
              service: 'applypilot-server-scheduler',
              level: 'error',
              event: 'scheduled_user_cycle_failed',
              uidHash: uid.slice(0, 8),
              error: err instanceof Error ? err.message : String(err),
            })
          );
          if (this.armedUsers.has(uid)) {
            entry.nextScheduledRunAtMs = Date.now() + entry.intervalMinutes * 60_000;
          }
        } finally {
          entry.running = false;
        }
      }
    } finally {
      this.isTickRunning = false;
    }

    return { usersProcessed, runsCompleted };
  }

  /** Test helper to reset internal maps cleanly between test cases */
  resetForTests(): void {
    this.armedUsers.clear();
    this.pendingRuns.clear();
  }
}

export const serverScheduler = new ServerBackgroundScheduler();
