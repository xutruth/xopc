import type { MessageBus } from '../../infra/bus/index.js';
import { createLogger } from '../../utils/logger.js';
import type { ProxyConfig, ProxyDecision, ProxyRequest } from './types.js';
import { DEFAULT_PROXY_CONFIG } from './types.js';
import { ProxyStore } from './proxy-store.js';
import { formatProxyNotification } from './notification-formatter.js';

const log = createLogger('ProxyPipeline');

export interface ProxyPipelineDeps {
  bus: MessageBus;
  config: Partial<ProxyConfig>;
  masterPrivateChatId: string;
  masterChannel: string;
  evaluateConfidence: (request: ProxyRequest) => Promise<ProxyDecision>;
}

export class ProxyPipeline {
  private readonly store: ProxyStore;
  private readonly bus: MessageBus;
  private readonly config: ProxyConfig;
  private readonly masterPrivateChatId: string;
  private readonly masterChannel: string;
  private readonly evaluateConfidence: (request: ProxyRequest) => Promise<ProxyDecision>;

  constructor(deps: ProxyPipelineDeps) {
    this.bus = deps.bus;
    this.config = { ...DEFAULT_PROXY_CONFIG, ...deps.config };
    this.store = new ProxyStore(this.config);
    this.masterPrivateChatId = deps.masterPrivateChatId;
    this.masterChannel = deps.masterChannel;
    this.evaluateConfidence = deps.evaluateConfidence;
  }

  getStore(): ProxyStore {
    return this.store;
  }

  async handleMentionDetected(params: {
    originalGroupId: string;
    originalGroupName?: string;
    originalSenderId: string;
    originalSenderName?: string;
    originalText: string;
    originalMessageId: string;
    channel: string;
    accountId: string;
  }): Promise<{ action: 'auto_replied' | 'notified_master' | 'ignored'; requestId: string }> {
    if (this.shouldIgnore(params.originalText)) {
      return { action: 'ignored', requestId: '' };
    }

    const request = this.store.createRequest(params);

    const decision = await this.evaluateConfidence(request);
    this.store.updateDecision(request.id, decision);

    log.info({
      requestId: request.id,
      action: decision.action,
      confidence: decision.confidence,
      group: params.originalGroupName || params.originalGroupId,
    }, `Proxy decision: ${decision.action} (confidence=${decision.confidence.toFixed(2)})`);

    if (decision.action === 'ignore') {
      this.store.updateStatus(request.id, 'dismissed');
      return { action: 'ignored', requestId: request.id };
    }

    if (decision.action === 'auto_reply' && this.config.mode !== 'confirm') {
      return await this.executeAutoReply(request, decision);
    }

    return await this.notifyMaster(request, decision);
  }

  async handleMasterResponse(masterMessage: string): Promise<{
    handled: boolean;
    requestId?: string;
    action?: 'confirmed' | 'dismissed' | 'custom_reply';
  }> {
    const pendingRequest = this.store.getLatestAwaitingConfirm();
    if (!pendingRequest) {
      return { handled: false };
    }

    const normalized = masterMessage.trim().toLowerCase();

    if (normalized === '忽略' || normalized === 'skip' || normalized === 'no' || normalized === '不回') {
      this.store.updateStatus(pendingRequest.id, 'dismissed');
      pendingRequest.resolvedBy = 'master';
      log.info({ requestId: pendingRequest.id }, 'Proxy request dismissed by master');
      return { handled: true, requestId: pendingRequest.id, action: 'dismissed' };
    }

    let replyContent: string;
    if (normalized === 'ok' || normalized === '好' || normalized === '发' || normalized === 'y') {
      replyContent = pendingRequest.suggestedReply || masterMessage;
    } else {
      replyContent = masterMessage;
    }

    const prefixedContent = this.config.replyPrefix
      ? `${this.config.replyPrefix} ${replyContent}`
      : replyContent;

    await this.bus.publishOutbound({
      channel: pendingRequest.channel,
      chat_id: pendingRequest.originalGroupId,
      content: prefixedContent,
      type: 'message',
      replyToMessageId: pendingRequest.originalMessageId,
      metadata: {
        accountId: pendingRequest.accountId,
        crossChannelSend: true,
        proxyRequestId: pendingRequest.id,
        proxyAction: 'master_confirmed',
      },
    });

    this.store.updateStatus(pendingRequest.id, 'confirmed');
    pendingRequest.resolvedBy = 'master';

    log.info({
      requestId: pendingRequest.id,
      replyLength: prefixedContent.length,
      usedSuggestion: normalized === 'ok' || normalized === '好' || normalized === '发',
    }, 'Proxy reply sent (master confirmed)');

    return {
      handled: true,
      requestId: pendingRequest.id,
      action: normalized === 'ok' || normalized === '好' || normalized === '发' ? 'confirmed' : 'custom_reply',
    };
  }

  private async executeAutoReply(
    request: ProxyRequest,
    decision: ProxyDecision,
  ): Promise<{ action: 'auto_replied'; requestId: string }> {
    const content = decision.suggestedReply || '';
    const prefixedContent = this.config.replyPrefix
      ? `${this.config.replyPrefix} ${content}`
      : content;

    await this.bus.publishOutbound({
      channel: request.channel,
      chat_id: request.originalGroupId,
      content: prefixedContent,
      type: 'message',
      replyToMessageId: request.originalMessageId,
      metadata: {
        accountId: request.accountId,
        crossChannelSend: true,
        proxyRequestId: request.id,
        proxyAction: 'auto_reply',
      },
    });

    this.store.updateStatus(request.id, 'auto_replied');
    request.resolvedBy = 'auto';

    log.info({
      requestId: request.id,
      confidence: decision.confidence,
    }, 'Auto-reply sent');

    return { action: 'auto_replied', requestId: request.id };
  }

  private async notifyMaster(
    request: ProxyRequest,
    decision: ProxyDecision,
  ): Promise<{ action: 'notified_master'; requestId: string }> {
    const notification = formatProxyNotification({
      requestId: request.id,
      groupName: request.originalGroupName || request.originalGroupId,
      senderName: request.originalSenderName || request.originalSenderId,
      originalText: request.originalText,
      suggestedReply: decision.suggestedReply,
      timestamp: request.receivedAt,
    });

    await this.bus.publishOutbound({
      channel: this.masterChannel,
      chat_id: this.masterPrivateChatId,
      content: notification,
      type: 'message',
      metadata: {
        proxyNotification: true,
        proxyRequestId: request.id,
      },
    });

    this.store.updateStatus(request.id, 'awaiting_confirm');

    log.info({
      requestId: request.id,
      masterChat: this.masterPrivateChatId,
    }, 'Master notified for proxy confirmation');

    return { action: 'notified_master', requestId: request.id };
  }

  private shouldIgnore(text: string): boolean {
    return this.config.ignoredPatterns.some((pattern) => {
      try {
        return new RegExp(pattern).test(text);
      } catch {
        return false;
      }
    });
  }
}
