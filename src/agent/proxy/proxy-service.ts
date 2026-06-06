import type { MessageBus } from '../../infra/bus/index.js';
import { createLogger } from '../../utils/logger.js';
import { ProxyPipeline, type ProxyPipelineDeps } from './proxy-pipeline.js';
import { createConfidenceEvaluator } from './confidence-evaluator.js';
import type { ProxyConfig } from './types.js';

const log = createLogger('ProxyService');

export interface ProxyServiceConfig {
  bus: MessageBus;
  proxyConfig: Partial<ProxyConfig>;
  masterPrivateChatId: string;
  masterChannel: string;
  callLLM: (systemPrompt: string, userMessage: string) => Promise<string>;
}

export class ProxyService {
  private pipeline: ProxyPipeline | null = null;
  private readonly config: ProxyServiceConfig;

  constructor(config: ProxyServiceConfig) {
    this.config = config;
  }

  initialize(): void {
    const evaluator = createConfidenceEvaluator({
      callLLM: this.config.callLLM,
    });

    const deps: ProxyPipelineDeps = {
      bus: this.config.bus,
      config: this.config.proxyConfig,
      masterPrivateChatId: this.config.masterPrivateChatId,
      masterChannel: this.config.masterChannel,
      evaluateConfidence: evaluator,
    };

    this.pipeline = new ProxyPipeline(deps);
    log.info({
      masterChannel: this.config.masterChannel,
      masterChat: this.config.masterPrivateChatId,
    }, 'ProxyService initialized');
  }

  getPipeline(): ProxyPipeline | null {
    return this.pipeline;
  }

  isEnabled(): boolean {
    return this.pipeline !== null;
  }

  async handleGroupMention(params: {
    originalGroupId: string;
    originalGroupName?: string;
    originalSenderId: string;
    originalSenderName?: string;
    originalText: string;
    originalMessageId: string;
    channel: string;
    accountId: string;
  }) {
    if (!this.pipeline) {
      log.warn('ProxyService not initialized, ignoring mention');
      return { action: 'ignored' as const, requestId: '' };
    }
    return this.pipeline.handleMentionDetected(params);
  }

  async handleMasterResponse(message: string) {
    if (!this.pipeline) {
      return { handled: false };
    }
    return this.pipeline.handleMasterResponse(message);
  }

  getStatus() {
    if (!this.pipeline) {
      return { enabled: false, stats: null };
    }
    return {
      enabled: true,
      stats: this.pipeline.getStore().getStats(),
    };
  }
}
