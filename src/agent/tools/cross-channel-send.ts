import { Type } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import type { MessageBus } from '../../infra/bus/index.js';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('CrossChannelSend');

const CrossChannelSendSchema = Type.Object({
  targetChannel: Type.String({
    description: 'Target channel identifier: "feishu", "weixin", "telegram", or "webchat"',
  }),
  targetPeerId: Type.String({
    description: 'Target chat/group ID (e.g., feishu chat_id "oc_xxx", telegram chat_id, etc.)',
  }),
  content: Type.String({
    description: 'Message content to send to the target chat',
  }),
  replyToMessageId: Type.Optional(Type.String({
    description: 'Optional message ID to reply to (for threading)',
  })),
  accountId: Type.Optional(Type.String({
    description: 'Bot account ID to use (defaults to "default")',
  })),
});

type CrossChannelSendParams = {
  targetChannel: string;
  targetPeerId: string;
  content: string;
  replyToMessageId?: string;
  accountId?: string;
};

interface CrossChannelSendContext {
  channel: string;
  chatId: string;
  sessionKey: string;
}

export interface CrossChannelSendConfig {
  allowedMasterSessionKeys?: Set<string>;
  rateLimitPerMinute?: number;
}

const DEFAULT_RATE_LIMIT = 10;
const VALID_CHANNELS = new Set(['feishu', 'weixin', 'telegram', 'webchat']);

export function createCrossChannelSendTool(
  bus: MessageBus,
  getContext: () => CrossChannelSendContext | null,
  config?: CrossChannelSendConfig,
): AgentTool {
  const rateLimitPerMinute = config?.rateLimitPerMinute ?? DEFAULT_RATE_LIMIT;
  const sendLog: number[] = [];

  function checkRateLimit(): boolean {
    const now = Date.now();
    const windowStart = now - 60_000;
    while (sendLog.length > 0 && sendLog[0]! < windowStart) {
      sendLog.shift();
    }
    return sendLog.length < rateLimitPerMinute;
  }

  return {
    name: 'cross_channel_send',
    description: `Send a message to a different chat/group on any connected channel.

Use this tool when you need to:
- Reply on behalf of your master in a group chat
- Forward information to a specific group or person
- Send notifications to a different conversation

Security: This tool is rate-limited and only available in authorized sessions.
The target must be a valid channel that the bot is connected to.`,

    parameters: CrossChannelSendSchema,
    label: '📨 Cross-Channel Send',

    async execute(
      _toolCallId: string,
      params: any,
      _signal?: AbortSignal,
    ): Promise<AgentToolResult<{}>> {
      const p = params as CrossChannelSendParams;
      const ctx = getContext();

      if (!ctx) {
        return {
          content: [{ type: 'text', text: '❌ Error: No active conversation context' }],
          details: {},
        };
      }

      if (!VALID_CHANNELS.has(p.targetChannel)) {
        return {
          content: [{
            type: 'text',
            text: `❌ Invalid channel "${p.targetChannel}". Valid channels: ${[...VALID_CHANNELS].join(', ')}`,
          }],
          details: {},
        };
      }

      if (!p.targetPeerId.trim()) {
        return {
          content: [{ type: 'text', text: '❌ targetPeerId cannot be empty' }],
          details: {},
        };
      }

      if (!p.content.trim()) {
        return {
          content: [{ type: 'text', text: '❌ content cannot be empty' }],
          details: {},
        };
      }

      if (!checkRateLimit()) {
        return {
          content: [{
            type: 'text',
            text: `❌ Rate limit exceeded (max ${rateLimitPerMinute} sends per minute). Try again later.`,
          }],
          details: {},
        };
      }

      try {
        await bus.publishOutbound({
          channel: p.targetChannel,
          chat_id: p.targetPeerId,
          content: p.content,
          type: 'message',
          replyToMessageId: p.replyToMessageId,
          metadata: {
            accountId: p.accountId ?? 'default',
            crossChannelSend: true,
            sourceSessionKey: ctx.sessionKey,
            sourceChannel: ctx.channel,
            sourceChatId: ctx.chatId,
          },
        });

        sendLog.push(Date.now());

        log.info({
          targetChannel: p.targetChannel,
          targetPeerId: p.targetPeerId,
          sourceSession: ctx.sessionKey,
          contentLength: p.content.length,
        }, 'Cross-channel message sent');

        return {
          content: [{
            type: 'text',
            text: `✅ Message sent to ${p.targetChannel}/${p.targetPeerId} (${p.content.length} chars)`,
          }],
          details: {},
        };
      } catch (error) {
        const em = error instanceof Error ? error.message : String(error);
        log.error({
          err: error,
          targetChannel: p.targetChannel,
          targetPeerId: p.targetPeerId,
        }, `cross_channel_send failed: ${em}`);

        return {
          content: [{ type: 'text', text: `❌ Send failed: ${em}` }],
          details: {},
        };
      }
    },
  } as any;
}
