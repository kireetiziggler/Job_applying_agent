import crypto from 'crypto';

export interface StopSignalRecord {
  uid: string;
  stopped: boolean;
  stopRequestedAt?: string;
  cancellationToken: string;
}

export interface SubmissionReceipt {
  idempotencyKey: string;
  uid: string;
  sourceId: string;
  jobId: string;
  confirmationId: string;
  submittedAt: string;
  status: 'submitted';
}

class StopAndIdempotencyRegistry {
  private stopSignals = new Map<string, StopSignalRecord>();
  private activeLeases = new Map<string, { leaseId: string; startedAt: number }>();
  private submissionReceipts = new Map<string, SubmissionReceipt>();

  /**
   * Immediately activates STOP APPLYING for a user, issuing a fresh cancellation token
   * so any running worker step or submission attempt aborts immediately.
   */
  public triggerStop(uid: string): StopSignalRecord {
    const record: StopSignalRecord = {
      uid,
      stopped: true,
      stopRequestedAt: new Date().toISOString(),
      cancellationToken: `stop_${crypto.randomBytes(12).toString('hex')}`,
    };
    this.stopSignals.set(uid, record);
    return record;
  }

  /**
   * Clears STOP state when the user explicitly clicks START APPLYING or RESUME.
   */
  public clearStop(uid: string): StopSignalRecord {
    const record: StopSignalRecord = {
      uid,
      stopped: false,
      cancellationToken: `run_${crypto.randomBytes(12).toString('hex')}`,
    };
    this.stopSignals.set(uid, record);
    return record;
  }

  public isStopped(uid: string, expectedToken?: string): boolean {
    const record = this.stopSignals.get(uid);
    if (!record) return false;
    if (record.stopped) return true;
    if (expectedToken && record.cancellationToken !== expectedToken) return true;
    return false;
  }

  public getStopState(uid: string): StopSignalRecord | undefined {
    return this.stopSignals.get(uid);
  }

  /**
   * Worker execution lease lock to prevent concurrent duplicate runs for the same user.
   */
  public acquireLease(uid: string, ttlMs = 120_000): string | null {
    const existing = this.activeLeases.get(uid);
    const now = Date.now();
    if (existing && now - existing.startedAt < ttlMs) {
      return null;
    }
    const leaseId = `lease_${crypto.randomBytes(8).toString('hex')}`;
    this.activeLeases.set(uid, { leaseId, startedAt: now });
    return leaseId;
  }

  public releaseLease(uid: string, leaseId: string): void {
    const existing = this.activeLeases.get(uid);
    if (existing && existing.leaseId === leaseId) {
      this.activeLeases.delete(uid);
    }
  }

  /**
   * Idempotency store ensuring retries never duplicate an external authorized submission.
   */
  public getReceipt(idempotencyKey: string): SubmissionReceipt | undefined {
    return this.submissionReceipts.get(idempotencyKey);
  }

  public recordReceipt(receipt: SubmissionReceipt): void {
    this.submissionReceipts.set(receipt.idempotencyKey, receipt);
  }
}

export const stopRegistry = new StopAndIdempotencyRegistry();
