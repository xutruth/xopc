# 私人代理 Agent - 设计方案

> **目标：** 构建一个"数字分身（Digital Co-pilot）"，在飞书/微信工作群中作为你的隐形代理 —— 理解上下文、代表你回复、需要时征求确认。

## 1. 问题定义

作为 AI 开发者，你参与多个飞书工作群。当同事 @你 提问时，你希望 AI Agent 能够：

1. **检测** 有人在群里 @了你（而非 @bot）
2. **评估** 结合你的记忆、偏好和工作上下文判断如何回复
3. **自动回复** 简单/明确的问题（高置信度时）
4. **或私聊确认** 敏感/模糊问题先通知你确认后再回复
5. **转发指令** 在私聊中命令 bot 向指定群发送消息

## 2. 架构概览

```
┌─────────────────────────────────────────────────────────────┐
│                     飞书工作群                                │
│                                                              │
│  [同事] @hamburger "接口什么时候上线？"                        │
│                                                              │
└────────────────────────────┬────────────────────────────────┘
                             │
                    ┌────────▼────────┐
                    │  提及检测层       │  (monitor.ts 改造)
                    │  @bot? → 正常流程 │
                    │  @master? → 代理  │
                    └────────┬────────┘
                             │
              ┌──────────────┼──────────────┐
              │              │              │
    ┌─────────▼──────┐      │     ┌────────▼────────┐
    │ 自动回复模式    │      │     │ 确认模式         │
    │ (置信度≥0.8)   │      │     │ (置信度<0.8)     │
    └─────────┬──────┘      │     └────────┬────────┘
              │              │              │
              │              │     ┌────────▼────────┐
              │              │     │  私聊通知        │
              │              │     │  + 建议回复      │
              │              │     └────────┬────────┘
              │              │              │
              │              │     ┌────────▼────────┐
              │              │     │  Master 确认     │
              │              │     │  / 修改 / 忽略   │
              │              │     └────────┬────────┘
              │              │              │
              ▼              ▼              ▼
    ┌─────────────────────────────────────────────────┐
    │           cross_channel_send 工具                 │
    │  → 以 bot 身份在原群回复，带上线程上下文          │
    └─────────────────────────────────────────────────┘
```

## 3. 核心组件

### 3.1 提及检测层

**位置：** `extensions/feishu/src/transport/socket-mode/monitor.ts`

**当前行为：**
```typescript
if (isGroup && account.requireMention) {
  if (!rawText.includes('<at ') && !rawText.includes('@')) {
    return; // 丢弃消息
  }
}
```

**新增行为：**
```typescript
if (isGroup) {
  const mentionsBotSelf = detectBotMention(rawText, botOpenId);
  const mentionsMaster = detectMasterMention(rawText, proxyConfig.masterIds);

  if (mentionsBotSelf) {
    // 正常流程：作为 bot 交互处理
    await pushInbound('text', { ... });
  } else if (mentionsMaster && proxyConfig.enabled) {
    // 代理流程：进入 proxy pipeline
    await pushProxyInbound({
      originalGroup: chatId,
      originalSender: senderId,
      originalText: rawText,
      mentionedMasterIds: extractMentionedMasters(rawText, proxyConfig.masterIds),
    });
  } else if (!account.requireMention) {
    // 开放群：处理所有消息
    await pushInbound('text', { ... });
  }
  // 否则：静默丢弃
}
```

### 3.2 代理管道

**新模块：** `src/agent/proxy/proxy-pipeline.ts`

```typescript
interface ProxyRequest {
  id: string;                    // 唯一请求 ID
  originalGroupId: string;       // 飞书 chat_id
  originalGroupName?: string;    // 群名称
  originalSenderId: string;      // 发送者
  originalSenderName?: string;   // 发送者显示名
  originalText: string;          // 完整消息文本
  originalMessageId: string;     // 用于回复串联
  channel: string;               // "feishu" | "weixin"
  accountId: string;             // Bot 账号
  receivedAt: number;            // 时间戳
  status: 'pending' | 'auto_replied' | 'awaiting_confirm' | 'confirmed' | 'dismissed';
}

interface ProxyDecision {
  action: 'auto_reply' | 'ask_master' | 'ignore';
  suggestedReply?: string;
  confidence: number;            // 0.0 - 1.0
  reasoning: string;
}
```

**流程：**
1. 提及检测层创建 `ProxyRequest`
2. Agent 根据记忆 + 上下文评估 → 生成 `ProxyDecision`
3. 根据置信度阈值：
   - `≥ 0.8` → 自动回复群消息（带 `[AI 代回]` 前缀）
   - `< 0.8` → 私聊通知 master
   - 特殊情况 → 忽略（如随意提及、表情反应）

### 3.3 跨频道发送工具

**新工具：** `src/agent/tools/cross-channel-send.ts`

```typescript
const CrossChannelSendSchema = Type.Object({
  targetChannel: Type.String({
    description: '目标通道: "feishu" | "weixin" | "telegram"',
  }),
  targetPeerId: Type.String({
    description: '目标群/聊天 ID (如飞书 chat_id "oc_xxx")',
  }),
  content: Type.String({
    description: '要发送的消息内容',
  }),
  replyToMessageId: Type.Optional(Type.String({
    description: '要回复的消息 ID（线程化响应）',
  })),
  accountId: Type.Optional(Type.String({
    description: 'Bot 账号 ID（默认: "default"）',
  })),
});
```

**安全限制：**
- 仅在 master 的私聊会话中可用
- 目标必须是 bot 已加入的群
- 限流：每分钟最多 5 次跨频道发送

### 3.4 私聊通知

当代理决策为 `ask_master` 时：

```typescript
async function notifyMasterForConfirmation(
  request: ProxyRequest,
  suggestion: ProxyDecision,
): Promise<void> {
  const notificationText = formatProxyNotification(request, suggestion);
  await bus.publish({
    type: 'outbound',
    channel: request.channel,
    accountId: request.accountId,
    peerId: masterPeerId,
    peerKind: 'direct',
    content: notificationText,
    metadata: {
      proxyRequestId: request.id,
      originalGroupId: request.originalGroupId,
    },
  });
}
```

**通知格式：**
```
💡 有人在「开发群」@了你：

张三：@hamburger 这个接口什么时候上线？

💬 建议回复：
"预计下周三上线，目前在做联调测试。"

回复方式：
• 直接回复我 → 我把你的话转发到群里
• 回复 "ok" → 我用上面的建议回复
• 回复 "忽略" → 不回复
```

### 3.5 Master 响应处理器

**位置：** `src/agent/proxy/master-response-handler.ts`

```typescript
async function handleMasterResponse(
  masterMessage: string,
  pendingRequest: ProxyRequest,
): Promise<void> {
  const normalized = masterMessage.trim().toLowerCase();

  if (normalized === 'ok' || normalized === '好' || normalized === '发') {
    // 使用建议回复
    await crossChannelSend(pendingRequest, suggestion.suggestedReply);
    pendingRequest.status = 'confirmed';
  } else if (normalized === '忽略' || normalized === 'skip' || normalized === 'no') {
    pendingRequest.status = 'dismissed';
  } else {
    // Master 提供了自定义回复内容
    await crossChannelSend(pendingRequest, masterMessage);
    pendingRequest.status = 'confirmed';
  }
}
```

## 4. 配置 Schema

### 4.1 xopc.json 扩展

```json
{
  "channels": {
    "feishu": {
      "accounts": {
        "default": {
          "appId": "...",
          "appSecret": "...",
          "groupPolicy": "open",
          "requireMention": true,
          "proxy": {
            "enabled": true,
            "masterIds": ["ou_your_feishu_open_id"],
            "mode": "confirm",
            "autoReplyThreshold": 0.8,
            "replyPrefix": "[AI]",
            "ignoredPatterns": ["^/", "^!"],
            "maxPendingRequests": 20,
            "pendingTimeoutMs": 300000
          }
        }
      }
    }
  }
}
```

### 4.2 代理模式选项

| 模式 | 行为 |
|------|------|
| `"confirm"` | 始终私聊征求 master 确认后才回复 |
| `"auto"` | 高置信度自动回复；低置信度征求确认 |
| `"silent"` | 只通知 master（从不自动回复）；master 必须显式命令 |

## 5. Agent 上下文注入

处理代理请求时，注入系统提示上下文：

```markdown
## 代理模式已激活

有人在群聊中提到了你的 master（hamburger）。
你现在代表 hamburger 回复。

上下文：
- 群：{{groupName}}
- 发送者：{{senderName}}
- 消息："{{originalText}}"
- 时间：{{timestamp}}

指令：
- 以 hamburger 的身份回复（第一人称，符合其沟通风格）
- 利用你对 hamburger 工作、项目和偏好的了解
- 简洁专业
- 如果不确定 hamburger 会如何回复，将置信度设低
```

## 6. 实施阶段

### Phase 1：基础设施（1-2 天）

| 文件 | 操作 | 估计行数 |
|------|------|---------|
| `src/agent/tools/cross-channel-send.ts` | 新建 | ~150 |
| `src/agent/proxy/types.ts` | 新建 | ~60 |
| `src/agent/proxy/proxy-store.ts` | 新建 | ~80 |
| `src/agent/tools/factory.ts` | 修改 | +20 |
| `extensions/feishu/src/schema/config-schema.ts` | 修改 | +30 |

**交付物：** `cross_channel_send` 工具可用 — master 可在私聊中命令 bot 向任意群发消息。

### Phase 2：提及检测（1-2 天）

| 文件 | 操作 | 估计行数 |
|------|------|---------|
| `extensions/feishu/src/transport/socket-mode/monitor.ts` | 修改 | +60 |
| `extensions/feishu/src/transport/text/mentions.ts` | 修改 | +40 |
| `src/agent/proxy/proxy-pipeline.ts` | 新建 | ~200 |

**交付物：** Bot 检测到群内 @master，触发代理管道。

### Phase 3：确认流程（2-3 天）

| 文件 | 操作 | 估计行数 |
|------|------|---------|
| `src/agent/proxy/master-response-handler.ts` | 新建 | ~150 |
| `src/agent/proxy/notification-formatter.ts` | 新建 | ~80 |
| `src/agent/proxy/confidence-evaluator.ts` | 新建 | ~100 |
| `src/agent/inbound/inbound-loop.ts` | 修改 | +30 |

**交付物：** 完整流程 — @master → 私聊通知 → master 确认 → bot 群内回复。

### Phase 4：自动回复 + 完善（1-2 天）

| 文件 | 操作 | 估计行数 |
|------|------|---------|
| `src/agent/proxy/auto-reply.ts` | 新建 | ~100 |
| `extensions/feishu/src/outbound/outbound-adapter.ts` | 修改 | +20 |
| 测试文件 | 新建 | ~200 |

**交付物：** 基于置信度的自动回复、超时处理、边界情况。

## 7. 详细数据流

```
                    ┌─────────────────────┐
                    │  飞书 WebSocket      │
                    │  事件: im.message    │
                    └──────────┬──────────┘
                               │
                    ┌──────────▼──────────┐
                    │  monitor.ts          │
                    │  parseEvent()        │
                    └──────────┬──────────┘
                               │
                    ┌──────────▼──────────┐
                    │  提及分析            │
                    │  ┌────────────────┐ │
                    │  │ @bot?   → 正常入站      │
                    │  │ @master? → 代理管道     │
                    │  │ 都不是?  → 查 groupPolicy │
                    │  └────────────────┘ │
                    └──────────┬──────────┘
                               │ (代理路径)
                    ┌──────────▼──────────┐
                    │  ProxyPipeline       │
                    │  1. 创建请求         │
                    │  2. 存入队列         │
                    │  3. 评估置信度       │
                    └──────────┬──────────┘
                               │
              ┌────────────────┼────────────────┐
              │                │                │
   ┌──────────▼──────┐        │     ┌──────────▼──────┐
   │  置信度 >= 0.8   │        │     │  置信度 < 0.8    │
   │  自动回复        │        │     │  征求 Master    │
   └──────────┬──────┘        │     └──────────┬──────┘
              │                │                │
              │                │     ┌──────────▼──────────┐
              │                │     │  私聊通知 master     │
              │                │     │  (含建议回复)        │
              │                │     └──────────┬──────────┘
              │                │                │
              │                │     ┌──────────▼──────────┐
              │                │     │  Master 回复         │
              │                │     │  "ok" / 自定义内容   │
              │                │     └──────────┬──────────┘
              │                │                │
              ▼                ▼                ▼
   ┌──────────────────────────────────────────────────┐
   │  cross_channel_send()                             │
   │  → MessageBus.publish(outbound)                   │
   │  → FeishuOutboundAdapter.send()                   │
   │  → Feishu API: im.v1.message.create               │
   └──────────────────────────────────────────────────┘
```

## 8. 安全考虑

1. **Master 身份验证**
   - Master ID 存于配置（飞书 open_id）
   - cross_channel_send 仅在 master 的私聊会话中可用
   - 其他人无法触发跨频道发送

2. **限流**
   - 每群每分钟最多 5 次自动回复
   - 最多 20 个待处理代理请求（超出则丢弃最旧的）
   - 超时：master 确认等待 5 分钟（超时则通知过期）

3. **内容安全**
   - 未经确认不会将 master 私聊中的敏感信息转发到群
   - `replyPrefix` 始终可见，让同事知道这是 AI 生成的回复
   - 屏蔽模式：凭证、内部 URL、文件路径

4. **审计追踪**
   - 所有代理操作记录（谁、何时、哪个群、自动 vs 确认）
   - 存于 agent workspace: `memory/proxy-log-{date}.jsonl`

## 9. 测试策略

```
单元测试：
├── mention-detection.test.ts    (解析飞书 XML 中的 @提及)
├── proxy-pipeline.test.ts       (决策逻辑、置信度阈值)
├── cross-channel-send.test.ts   (消息路由、权限检查)
└── master-response.test.ts      (解析 "ok" / 自定义内容 / "忽略")

集成测试：
├── full-proxy-flow.test.ts      (端到端 mock bus 测试)
└── timeout-handling.test.ts     (待处理请求超时)
```

## 10. 未来扩展

- **多 Master 支持** — 不同群对应不同 master
- **学习纠正** — master 修改建议回复后，反馈优化未来建议
- **群上下文感知** — Agent 读取群近期历史，提供更好的建议
- **定时代理** — 特定时段自动启用代理（如开会、专注时间）
- **优先级路由** — 紧急 @提及 走推送通知，普通的走批量通知
