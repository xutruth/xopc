# 开发计划 - Mock 优先策略

> 核心思路：利用 MessageBus 作为 mock 切入点，先实现和测试代理核心逻辑，最后再接入真实 Lark 通道。

## 架构分层（从 mock 友好到需要真实连接）

```
┌─────────────────────────────────────────────────┐
│  Layer 4: Lark WebSocket (最后接入)              │  ← 需要真实 Bot Token
├─────────────────────────────────────────────────┤
│  Layer 3: 提及检测 (monitor.ts 改造)            │  ← 可用模拟事件测试
├─────────────────────────────────────────────────┤
│  Layer 2: 代理管道 (ProxyPipeline)              │  ← 纯逻辑，完全可 mock
├─────────────────────────────────────────────────┤
│  Layer 1: MessageBus + cross_channel_send       │  ← 核心基础设施
└─────────────────────────────────────────────────┘
```

## 为什么可以 mock

### MessageBus 是进程内单例

```typescript
// src/infra/bus/queue.ts
export const bus = new MessageBus(); // 全局单例，EventEmitter 基础
```

所有 channel（Feishu/WeChat/Telegram/WebChat）都通过同一个 bus：
- **入站：** `bus.publishInbound(msg)` → Agent 处理
- **出站：** Agent → `bus.publishOutbound(msg)` → Channel 适配器消费

### 现有的 WebChat 就是 "内置 mock"

Gateway 的 `/api/agent` 接口：
1. 构造 `InboundMessage { channel: 'webchat', sender_id, chat_id, content }`
2. `bus.publishInbound(msg)`
3. 等待出站结果

我们的代理工具也走同样的路径 — `bus.publishOutbound({ channel: 'feishu', chat_id: targetGroupId, content })`

## 开发阶段（Mock 优先）

### Phase 1: cross_channel_send 工具 (Day 1)

**完全不需要 Lark 连接**

创建新的 Agent Tool，允许 agent 向指定 channel + chat_id 发送消息：

```typescript
// 核心逻辑就一行：
await bus.publishOutbound({
  channel: params.targetChannel,  // 'feishu'
  chat_id: params.targetPeerId,   // 'oc_xxx'
  content: params.content,
  type: 'message',
});
```

**测试方式：**
1. 通过 Web UI 或 `/api/agent` 和 main agent 对话
2. 让 agent 调用 `cross_channel_send` 工具
3. 监听 bus 的 `outbound` 事件，验证消息正确发出
4. 如果 Feishu 通道已连接，消息会真实发送到群；如果未连接，消息被 bus 缓冲（不报错）

**关键文件：**
- 新建 `src/agent/tools/cross-channel-send.ts`
- 修改 `src/agent/tools/factory.ts` 注册工具

### Phase 2: 代理管道核心逻辑 (Day 2-3)

**完全不需要 Lark 连接**

这是纯业务逻辑层：

```typescript
// src/agent/proxy/proxy-pipeline.ts
export class ProxyPipeline {
  async evaluate(request: ProxyRequest): Promise<ProxyDecision> {
    // 调用 LLM 评估是否应该自动回复
    // 输入：原始消息 + master 偏好 + 记忆
    // 输出：{ action, suggestedReply, confidence }
  }
}
```

**测试方式：**
- 单元测试：直接构造 `ProxyRequest` 对象，调用 `evaluate()`
- 集成测试：模拟完整 InboundMessage → 代理决策 → 通知/自动回复

### Phase 3: 通知 + 确认流程 (Day 3-4)

**通过 WebChat (Web UI) 模拟 master 私聊**

流程模拟：
1. 用脚本向 bus 注入一条 "群消息 @master"（假装来自 Feishu 群）
2. 代理管道处理 → 在 WebChat 的 master 私聊会话中显示通知
3. 在 Web UI 中回复 "ok" 或自定义文本
4. 代理将回复发送到 bus 出站（目标：原始 Feishu 群）

**为什么可以 mock：**
- master 私聊可以用 WebChat (Web UI) 代替真实 Lark DM
- 只要消息能到 master 的 session，不在乎物理通道
- 出站消息到 bus 就算成功（有无真实 Feishu 连接不影响核心逻辑）

### Phase 4: 接入真实 Lark (Day 5+)

**这时才需要 Lark Bot Token**

修改 `monitor.ts`：
- 检测 @master 提及
- 路由到 ProxyPipeline（而非正常 agent 处理）

配置 Lark Bot → 拉入测试群 → 端到端验证

## 具体测试方案

### 方案 A：Gateway API 测试（推荐起步）

```bash
# 模拟 "有人在飞书群 @了 master"
curl http://127.0.0.1:18790/api/agent \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "agentId": "main",
    "message": "[proxy-test] 张三在「开发群」@了你：接口什么时候上线？",
    "metadata": {
      "proxyTest": true,
      "originalGroup": "oc_test_group_123",
      "originalSender": "张三"
    }
  }'
```

### 方案 B：单元测试（开发中持续验证）

```typescript
// src/agent/proxy/__tests__/proxy-pipeline.test.ts
import { ProxyPipeline } from '../proxy-pipeline.js';

describe('ProxyPipeline', () => {
  it('should suggest auto-reply for simple question', async () => {
    const pipeline = new ProxyPipeline({ /* mock deps */ });
    const decision = await pipeline.evaluate({
      originalText: '@hamburger 今天有空吗',
      originalSenderName: '张三',
      originalGroupName: '开发群',
    });
    expect(decision.action).toBe('auto_reply');
    expect(decision.confidence).toBeGreaterThan(0.7);
  });
});
```

### 方案 C：Bus 级集成测试

```typescript
// 直接操作 bus，测试完整链路
import { bus } from '../infra/bus/index.js';

test('cross_channel_send publishes to correct target', async () => {
  const received: OutboundMessage[] = [];
  bus.on('outbound', (msg) => received.push(msg));

  // 模拟 agent 调用 cross_channel_send
  await crossChannelSendTool.execute('call-1', {
    targetChannel: 'feishu',
    targetPeerId: 'oc_group_123',
    content: '预计下周上线',
  });

  expect(received[0]).toMatchObject({
    channel: 'feishu',
    chat_id: 'oc_group_123',
    content: '预计下周上线',
  });
});
```

## 开发顺序

| 步骤 | 内容 | 需要 Lark? | 测试方式 |
|------|------|-----------|---------|
| 1 | `cross_channel_send` 工具 | ❌ | API + 单元测试 |
| 2 | ProxyPipeline 核心逻辑 | ❌ | 单元测试 |
| 3 | 置信度评估器 | ❌ | 单元测试 |
| 4 | 通知格式化 | ❌ | 单元测试 |
| 5 | Master 响应处理 | ❌ | WebChat 模拟 |
| 6 | 完整链路集成 | ❌ | Bus 级测试 + WebChat |
| 7 | Feishu monitor 改造 | ✅ | 需要 Lark Bot |
| 8 | 端到端验证 | ✅ | 真实群测试 |

## 结论

**Phase 1-3（约 4 天）不需要任何 Lark 配置**，通过：
- Gateway API (`/api/agent`) 模拟用户输入
- Web UI 模拟 master 私聊确认
- MessageBus 事件监听验证出站消息
- 标准 vitest 单元测试覆盖核心逻辑

只有 Phase 4（monitor.ts 改造 + 端到端）才需要真实 Lark Bot Token。
