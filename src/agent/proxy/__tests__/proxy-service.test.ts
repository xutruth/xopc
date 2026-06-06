import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ProxyService } from '../proxy-service.js';
import { MessageBus } from '../../../infra/bus/queue.js';
import type { OutboundMessage } from '../../../channels/transport-types.js';

describe('ProxyService integration', () => {
  let bus: MessageBus;
  let service: ProxyService;
  let outbound: OutboundMessage[];
  let mockLLM: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    bus = new MessageBus();
    outbound = [];
    bus.on('outbound', (msg) => outbound.push(msg));

    mockLLM = vi.fn().mockResolvedValue(JSON.stringify({
      action: 'ask_master',
      suggestedReply: '预计下周三上线，目前在联调测试阶段',
      confidence: 0.65,
      reasoning: 'Timeline question requires specific knowledge',
    }));

    service = new ProxyService({
      bus,
      proxyConfig: {
        enabled: true,
        masterIds: ['ou_master_001'],
        mode: 'auto',
        autoReplyThreshold: 0.8,
        replyPrefix: '[AI]',
      },
      masterPrivateChatId: 'master_private_dm',
      masterChannel: 'webchat',
      callLLM: mockLLM,
    });

    service.initialize();
  });

  it('full flow: mention → notify master → master confirms → reply in group', async () => {
    // Step 1: Someone @mentions master in a group
    const result = await service.handleGroupMention({
      originalGroupId: 'oc_dev_group',
      originalGroupName: '开发群',
      originalSenderId: 'ou_zhangsan',
      originalSenderName: '张三',
      originalText: '接口什么时候上线？',
      originalMessageId: 'feishu_msg_001',
      channel: 'feishu',
      accountId: 'default',
    });

    expect(result.action).toBe('notified_master');
    expect(outbound).toHaveLength(1);

    // Verify notification was sent to master's private chat
    const notification = outbound[0]!;
    expect(notification.channel).toBe('webchat');
    expect(notification.chat_id).toBe('master_private_dm');
    expect(notification.content).toContain('开发群');
    expect(notification.content).toContain('张三');
    expect(notification.content).toContain('接口什么时候上线？');
    expect(notification.content).toContain('预计下周三上线');

    // Step 2: Master responds with custom text
    outbound.length = 0;
    const response = await service.handleMasterResponse('下周五上线，正在做最后的性能测试');

    expect(response.handled).toBe(true);
    expect(response.action).toBe('custom_reply');

    // Verify reply was sent to the original group
    expect(outbound).toHaveLength(1);
    const reply = outbound[0]!;
    expect(reply.channel).toBe('feishu');
    expect(reply.chat_id).toBe('oc_dev_group');
    expect(reply.content).toBe('[AI] 下周五上线，正在做最后的性能测试');
    expect(reply.replyToMessageId).toBe('feishu_msg_001');
  });

  it('full flow: mention → auto-reply for high confidence', async () => {
    mockLLM.mockResolvedValueOnce(JSON.stringify({
      action: 'auto_reply',
      suggestedReply: '好的，收到',
      confidence: 0.92,
      reasoning: 'Simple acknowledgment',
    }));

    const result = await service.handleGroupMention({
      originalGroupId: 'oc_dev_group',
      originalGroupName: '开发群',
      originalSenderId: 'ou_lisi',
      originalSenderName: '李四',
      originalText: '收到，辛苦了',
      originalMessageId: 'feishu_msg_002',
      channel: 'feishu',
      accountId: 'default',
    });

    expect(result.action).toBe('auto_replied');
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({
      channel: 'feishu',
      chat_id: 'oc_dev_group',
      content: '[AI] 好的，收到',
      replyToMessageId: 'feishu_msg_002',
    });
  });

  it('full flow: mention → master says "ok" → uses suggested reply', async () => {
    await service.handleGroupMention({
      originalGroupId: 'oc_dev_group',
      originalGroupName: '开发群',
      originalSenderId: 'ou_zhangsan',
      originalSenderName: '张三',
      originalText: '接口什么时候上线？',
      originalMessageId: 'feishu_msg_003',
      channel: 'feishu',
      accountId: 'default',
    });

    outbound.length = 0;
    const response = await service.handleMasterResponse('ok');

    expect(response.handled).toBe(true);
    expect(response.action).toBe('confirmed');
    expect(outbound[0]!.content).toBe('[AI] 预计下周三上线，目前在联调测试阶段');
  });

  it('status reports correctly', async () => {
    expect(service.isEnabled()).toBe(true);

    await service.handleGroupMention({
      originalGroupId: 'oc_1', originalSenderId: 'ou_1',
      originalText: 'test', originalMessageId: 'msg_1',
      channel: 'feishu', accountId: 'default',
    });

    const status = service.getStatus();
    expect(status.enabled).toBe(true);
    expect(status.stats!.pending).toBe(1);
  });

  it('handles LLM failure gracefully (fallback to ask_master)', async () => {
    mockLLM.mockRejectedValueOnce(new Error('API timeout'));

    const result = await service.handleGroupMention({
      originalGroupId: 'oc_dev_group',
      originalGroupName: '开发群',
      originalSenderId: 'ou_zhangsan',
      originalSenderName: '张三',
      originalText: '明天的会议几点开始？',
      originalMessageId: 'feishu_msg_004',
      channel: 'feishu',
      accountId: 'default',
    });

    // Should fallback to notifying master since LLM failed
    expect(result.action).toBe('notified_master');
  });
});
