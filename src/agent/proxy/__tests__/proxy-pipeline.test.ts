import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ProxyPipeline } from '../proxy-pipeline.js';
import { MessageBus } from '../../../infra/bus/queue.js';
import type { ProxyDecision, ProxyRequest } from '../types.js';

describe('ProxyPipeline', () => {
  let bus: MessageBus;
  let pipeline: ProxyPipeline;
  let mockEvaluate: (request: ProxyRequest) => Promise<ProxyDecision>;
  let outboundMessages: any[];

  beforeEach(() => {
    bus = new MessageBus();
    outboundMessages = [];
    bus.on('outbound', (msg) => outboundMessages.push(msg));

    mockEvaluate = vi.fn().mockResolvedValue({
      action: 'ask_master',
      suggestedReply: '预计下周上线',
      confidence: 0.6,
      reasoning: 'Not enough context for auto-reply',
    } satisfies ProxyDecision);

    pipeline = new ProxyPipeline({
      bus,
      config: {
        enabled: true,
        masterIds: ['ou_master_123'],
        mode: 'auto',
        autoReplyThreshold: 0.8,
        replyPrefix: '[AI]',
      },
      masterPrivateChatId: 'master_dm_chat_id',
      masterChannel: 'feishu',
      evaluateConfidence: mockEvaluate,
    });
  });

  describe('handleMentionDetected', () => {
    const baseMention = {
      originalGroupId: 'oc_group_123',
      originalGroupName: '开发群',
      originalSenderId: 'ou_sender_456',
      originalSenderName: '张三',
      originalText: '接口什么时候上线？',
      originalMessageId: 'msg_789',
      channel: 'feishu',
      accountId: 'default',
    };

    it('should notify master when confidence is below threshold', async () => {
      const result = await pipeline.handleMentionDetected(baseMention);

      expect(result.action).toBe('notified_master');
      expect(result.requestId).toBeTruthy();
      expect(outboundMessages).toHaveLength(1);
      expect(outboundMessages[0]).toMatchObject({
        channel: 'feishu',
        chat_id: 'master_dm_chat_id',
        type: 'message',
      });
      expect(outboundMessages[0].content).toContain('开发群');
      expect(outboundMessages[0].content).toContain('张三');
      expect(outboundMessages[0].content).toContain('接口什么时候上线？');
    });

    it('should auto-reply when confidence is high', async () => {
      (mockEvaluate as any).mockResolvedValue({
        action: 'auto_reply',
        suggestedReply: '预计下周三上线',
        confidence: 0.9,
        reasoning: 'Clear timeline question',
      } satisfies ProxyDecision);

      const result = await pipeline.handleMentionDetected(baseMention);

      expect(result.action).toBe('auto_replied');
      expect(outboundMessages).toHaveLength(1);
      expect(outboundMessages[0]).toMatchObject({
        channel: 'feishu',
        chat_id: 'oc_group_123',
        content: '[AI] 预计下周三上线',
        type: 'message',
        replyToMessageId: 'msg_789',
      });
    });

    it('should ignore messages matching ignored patterns', async () => {
      const result = await pipeline.handleMentionDetected({
        ...baseMention,
        originalText: '/deploy staging',
      });

      expect(result.action).toBe('ignored');
      expect(outboundMessages).toHaveLength(0);
      expect(mockEvaluate).not.toHaveBeenCalled();
    });

    it('should force confirm mode regardless of confidence when mode=confirm', async () => {
      const confirmPipeline = new ProxyPipeline({
        bus,
        config: {
          enabled: true,
          masterIds: ['ou_master_123'],
          mode: 'confirm',
          autoReplyThreshold: 0.8,
          replyPrefix: '[AI]',
        },
        masterPrivateChatId: 'master_dm_chat_id',
        masterChannel: 'feishu',
        evaluateConfidence: vi.fn().mockResolvedValue({
          action: 'auto_reply',
          suggestedReply: '好的',
          confidence: 0.95,
          reasoning: 'Simple acknowledgment',
        }),
      });

      const result = await confirmPipeline.handleMentionDetected(baseMention);
      expect(result.action).toBe('notified_master');
    });
  });

  describe('handleMasterResponse', () => {
    it('should send custom reply when master provides text', async () => {
      await pipeline.handleMentionDetected({
        originalGroupId: 'oc_group_123',
        originalGroupName: '开发群',
        originalSenderId: 'ou_sender_456',
        originalSenderName: '张三',
        originalText: '接口什么时候上线？',
        originalMessageId: 'msg_789',
        channel: 'feishu',
        accountId: 'default',
      });

      outboundMessages.length = 0;

      const result = await pipeline.handleMasterResponse('下周五上线，正在联调');

      expect(result.handled).toBe(true);
      expect(result.action).toBe('custom_reply');
      expect(outboundMessages).toHaveLength(1);
      expect(outboundMessages[0]).toMatchObject({
        channel: 'feishu',
        chat_id: 'oc_group_123',
        content: '[AI] 下周五上线，正在联调',
        replyToMessageId: 'msg_789',
      });
    });

    it('should use suggested reply when master says "ok"', async () => {
      await pipeline.handleMentionDetected({
        originalGroupId: 'oc_group_123',
        originalGroupName: '开发群',
        originalSenderId: 'ou_sender_456',
        originalSenderName: '张三',
        originalText: '接口什么时候上线？',
        originalMessageId: 'msg_789',
        channel: 'feishu',
        accountId: 'default',
      });

      outboundMessages.length = 0;

      const result = await pipeline.handleMasterResponse('ok');

      expect(result.handled).toBe(true);
      expect(result.action).toBe('confirmed');
      expect(outboundMessages[0].content).toBe('[AI] 预计下周上线');
    });

    it('should dismiss when master says "忽略"', async () => {
      await pipeline.handleMentionDetected({
        originalGroupId: 'oc_group_123',
        originalGroupName: '开发群',
        originalSenderId: 'ou_sender_456',
        originalSenderName: '张三',
        originalText: '接口什么时候上线？',
        originalMessageId: 'msg_789',
        channel: 'feishu',
        accountId: 'default',
      });

      outboundMessages.length = 0;

      const result = await pipeline.handleMasterResponse('忽略');

      expect(result.handled).toBe(true);
      expect(result.action).toBe('dismissed');
      expect(outboundMessages).toHaveLength(0);
    });

    it('should return handled=false when no pending request', async () => {
      const result = await pipeline.handleMasterResponse('hello');
      expect(result.handled).toBe(false);
    });
  });
});
