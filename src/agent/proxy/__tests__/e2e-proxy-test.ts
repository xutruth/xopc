/**
 * End-to-end test script for ProxyService using the live Gateway API.
 *
 * Run: XOPC_STATE_DIR=.xopc-state npx tsx src/agent/proxy/__tests__/e2e-proxy-test.ts
 *
 * Prerequisites: Gateway must be running on localhost:18790
 */

import { ProxyService } from '../proxy-service.js';
import { bus } from '../../../infra/bus/queue.js';
import type { OutboundMessage } from '../../../channels/transport-types.js';

const GATEWAY_URL = 'http://127.0.0.1:18790';
const TOKEN = '2112a4516a214aa4a65a34ae8dcede099bc67ab07f9c5754';

async function callDeepSeek(systemPrompt: string, userMessage: string): Promise<string> {
  const response = await fetch('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer sk-9f937e7a53864eb99424bfbda3376f8e',
    },
    body: JSON.stringify({
      model: 'deepseek-v4-flash',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userMessage },
      ],
      temperature: 0.3,
      max_tokens: 500,
    }),
  });

  const data = await response.json() as any;
  return data.choices?.[0]?.message?.content ?? '';
}

async function main() {
  console.log('🚀 Starting E2E Proxy Test\n');

  // Capture outbound messages
  const outboundMessages: OutboundMessage[] = [];
  bus.on('outbound', (msg) => outboundMessages.push(msg));

  // Initialize ProxyService with real DeepSeek
  const service = new ProxyService({
    bus,
    proxyConfig: {
      enabled: true,
      masterIds: ['ou_hamburger_001'],
      mode: 'auto',
      autoReplyThreshold: 0.8,
      replyPrefix: '[AI]',
    },
    masterPrivateChatId: 'webchat:master_session',
    masterChannel: 'webchat',
    callLLM: callDeepSeek,
  });

  service.initialize();
  console.log('✅ ProxyService initialized\n');

  // Test 1: Simple question (should ask master)
  console.log('--- Test 1: Complex question (should ask master) ---');
  const result1 = await service.handleGroupMention({
    originalGroupId: 'oc_dev_group_001',
    originalGroupName: '后端开发群',
    originalSenderId: 'ou_zhangsan',
    originalSenderName: '张三',
    originalText: '@hamburger 新接口的认证方案用 JWT 还是 Session？需要支持多端登录吗？',
    originalMessageId: 'msg_test_001',
    channel: 'feishu',
    accountId: 'default',
  });
  console.log(`  Action: ${result1.action}`);
  console.log(`  RequestId: ${result1.requestId}`);
  if (outboundMessages.length > 0) {
    const lastMsg = outboundMessages[outboundMessages.length - 1]!;
    console.log(`  Outbound to: ${lastMsg.channel}/${lastMsg.chat_id}`);
    console.log(`  Content preview: ${lastMsg.content?.slice(0, 100)}...`);
  }
  console.log('');

  // Test 2: Simple greeting (might auto-reply)
  console.log('--- Test 2: Simple greeting (might auto-reply) ---');
  outboundMessages.length = 0;
  const result2 = await service.handleGroupMention({
    originalGroupId: 'oc_dev_group_001',
    originalGroupName: '后端开发群',
    originalSenderId: 'ou_lisi',
    originalSenderName: '李四',
    originalText: '@hamburger 收到，辛苦了！',
    originalMessageId: 'msg_test_002',
    channel: 'feishu',
    accountId: 'default',
  });
  console.log(`  Action: ${result2.action}`);
  if (outboundMessages.length > 0) {
    const lastMsg = outboundMessages[outboundMessages.length - 1]!;
    console.log(`  Outbound to: ${lastMsg.channel}/${lastMsg.chat_id}`);
    console.log(`  Content: ${lastMsg.content}`);
  }
  console.log('');

  // Test 3: Master confirms pending request
  console.log('--- Test 3: Master confirms with "ok" ---');
  outboundMessages.length = 0;
  const confirmResult = await service.handleMasterResponse('ok');
  console.log(`  Handled: ${confirmResult.handled}`);
  console.log(`  Action: ${confirmResult.action}`);
  if (outboundMessages.length > 0) {
    const lastMsg = outboundMessages[outboundMessages.length - 1]!;
    console.log(`  Reply sent to: ${lastMsg.channel}/${lastMsg.chat_id}`);
    console.log(`  Content: ${lastMsg.content}`);
  }
  console.log('');

  // Status
  console.log('--- Final Status ---');
  console.log(JSON.stringify(service.getStatus(), null, 2));
  console.log('\n✅ E2E test complete!');
}

main().catch(console.error);
