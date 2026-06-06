import { randomUUID } from 'crypto';
import { createLogger } from '../../utils/logger.js';
import type { ProxyRequest, ProxyRequestStatus, ProxyConfig } from './types.js';
import { DEFAULT_PROXY_CONFIG } from './types.js';

const log = createLogger('ProxyStore');

export class ProxyStore {
  private requests = new Map<string, ProxyRequest>();
  private readonly config: ProxyConfig;
  private sequenceCounter = 0;
  private requestSequence = new Map<string, number>();

  constructor(config?: Partial<ProxyConfig>) {
    this.config = { ...DEFAULT_PROXY_CONFIG, ...config };
  }

  createRequest(params: {
    originalGroupId: string;
    originalGroupName?: string;
    originalSenderId: string;
    originalSenderName?: string;
    originalText: string;
    originalMessageId: string;
    channel: string;
    accountId: string;
  }): ProxyRequest {
    this.evictExpired();

    if (this.requests.size >= this.config.maxPendingRequests) {
      const oldest = this.getOldestPending();
      if (oldest) {
        this.updateStatus(oldest.id, 'expired');
        log.warn({ requestId: oldest.id }, 'Evicted oldest pending proxy request');
      }
    }

    const request: ProxyRequest = {
      id: randomUUID(),
      ...params,
      receivedAt: Date.now(),
      status: 'pending',
    };

    this.requests.set(request.id, request);
    this.requestSequence.set(request.id, ++this.sequenceCounter);
    log.debug({ requestId: request.id, group: params.originalGroupId }, 'Proxy request created');
    return request;
  }

  getRequest(id: string): ProxyRequest | undefined {
    return this.requests.get(id);
  }

  getPendingForGroup(groupId: string): ProxyRequest[] {
    return [...this.requests.values()].filter(
      (r) => r.originalGroupId === groupId && (r.status === 'pending' || r.status === 'awaiting_confirm'),
    );
  }

  getLatestAwaitingConfirm(): ProxyRequest | undefined {
    const awaiting = [...this.requests.values()]
      .filter((r) => r.status === 'awaiting_confirm');
    if (awaiting.length === 0) return undefined;
    let latest = awaiting[0]!;
    for (let i = 1; i < awaiting.length; i++) {
      const r = awaiting[i]!;
      const rSeq = this.requestSequence.get(r.id) ?? 0;
      const latestSeq = this.requestSequence.get(latest.id) ?? 0;
      if (rSeq > latestSeq) {
        latest = r;
      }
    }
    return latest;
  }

  updateStatus(id: string, status: ProxyRequestStatus): void {
    const req = this.requests.get(id);
    if (req) {
      req.status = status;
      if (status === 'confirmed' || status === 'dismissed' || status === 'auto_replied' || status === 'expired') {
        req.resolvedAt = Date.now();
      }
      if (status === 'awaiting_confirm') {
        req.masterNotifiedAt = Date.now();
      }
    }
  }

  updateDecision(id: string, decision: { suggestedReply?: string; confidence?: number; reasoning?: string }): void {
    const req = this.requests.get(id);
    if (req) {
      if (decision.suggestedReply !== undefined) req.suggestedReply = decision.suggestedReply;
      if (decision.confidence !== undefined) req.confidence = decision.confidence;
      if (decision.reasoning !== undefined) req.reasoning = decision.reasoning;
    }
  }

  getAllPending(): ProxyRequest[] {
    return [...this.requests.values()].filter(
      (r) => r.status === 'pending' || r.status === 'awaiting_confirm',
    );
  }

  getStats(): { total: number; pending: number; confirmed: number; expired: number } {
    const all = [...this.requests.values()];
    return {
      total: all.length,
      pending: all.filter((r) => r.status === 'pending' || r.status === 'awaiting_confirm').length,
      confirmed: all.filter((r) => r.status === 'confirmed' || r.status === 'auto_replied').length,
      expired: all.filter((r) => r.status === 'expired').length,
    };
  }

  private getOldestPending(): ProxyRequest | undefined {
    const pending = this.getAllPending().sort((a, b) => a.receivedAt - b.receivedAt);
    return pending[0];
  }

  private evictExpired(): void {
    const now = Date.now();
    for (const [id, req] of this.requests) {
      if (
        (req.status === 'pending' || req.status === 'awaiting_confirm') &&
        now - req.receivedAt > this.config.pendingTimeoutMs
      ) {
        req.status = 'expired';
        req.resolvedAt = now;
        req.resolvedBy = 'timeout';
        log.debug({ requestId: id }, 'Proxy request expired');
      }
      if (req.resolvedAt && now - req.resolvedAt > 3600_000) {
        this.requests.delete(id);
      }
    }
  }
}
