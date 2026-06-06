import { describe, it, expect } from 'vitest';
import { ProxyStore } from '../proxy-store.js';

describe('ProxyStore', () => {
  it('should create and retrieve a request', () => {
    const store = new ProxyStore();
    const req = store.createRequest({
      originalGroupId: 'oc_123',
      originalGroupName: '开发群',
      originalSenderId: 'ou_456',
      originalSenderName: '张三',
      originalText: '接口什么时候上线？',
      originalMessageId: 'msg_789',
      channel: 'feishu',
      accountId: 'default',
    });

    expect(req.id).toBeTruthy();
    expect(req.status).toBe('pending');
    expect(store.getRequest(req.id)).toBe(req);
  });

  it('should update status', () => {
    const store = new ProxyStore();
    const req = store.createRequest({
      originalGroupId: 'oc_123',
      originalSenderId: 'ou_456',
      originalText: 'test',
      originalMessageId: 'msg_1',
      channel: 'feishu',
      accountId: 'default',
    });

    store.updateStatus(req.id, 'awaiting_confirm');
    expect(store.getRequest(req.id)?.status).toBe('awaiting_confirm');
    expect(store.getRequest(req.id)?.masterNotifiedAt).toBeGreaterThan(0);
  });

  it('should evict oldest pending when max reached', () => {
    const store = new ProxyStore({ maxPendingRequests: 2 });

    const req1 = store.createRequest({
      originalGroupId: 'oc_1', originalSenderId: 'ou_1',
      originalText: 'first', originalMessageId: 'msg_1',
      channel: 'feishu', accountId: 'default',
    });

    store.createRequest({
      originalGroupId: 'oc_2', originalSenderId: 'ou_2',
      originalText: 'second', originalMessageId: 'msg_2',
      channel: 'feishu', accountId: 'default',
    });

    store.createRequest({
      originalGroupId: 'oc_3', originalSenderId: 'ou_3',
      originalText: 'third', originalMessageId: 'msg_3',
      channel: 'feishu', accountId: 'default',
    });

    expect(store.getRequest(req1.id)?.status).toBe('expired');
  });

  it('should get latest awaiting confirm', () => {
    const store = new ProxyStore();

    const req1 = store.createRequest({
      originalGroupId: 'oc_1', originalSenderId: 'ou_1',
      originalText: 'first', originalMessageId: 'msg_1',
      channel: 'feishu', accountId: 'default',
    });
    store.updateStatus(req1.id, 'awaiting_confirm');

    const req2 = store.createRequest({
      originalGroupId: 'oc_2', originalSenderId: 'ou_2',
      originalText: 'second', originalMessageId: 'msg_2',
      channel: 'feishu', accountId: 'default',
    });
    store.updateStatus(req2.id, 'awaiting_confirm');

    const latest = store.getLatestAwaitingConfirm();
    expect(latest?.id).toBe(req2.id);
  });

  it('should report correct stats', () => {
    const store = new ProxyStore();

    store.createRequest({
      originalGroupId: 'oc_1', originalSenderId: 'ou_1',
      originalText: 'a', originalMessageId: 'msg_1',
      channel: 'feishu', accountId: 'default',
    });

    const req2 = store.createRequest({
      originalGroupId: 'oc_2', originalSenderId: 'ou_2',
      originalText: 'b', originalMessageId: 'msg_2',
      channel: 'feishu', accountId: 'default',
    });
    store.updateStatus(req2.id, 'confirmed');

    const stats = store.getStats();
    expect(stats.total).toBe(2);
    expect(stats.pending).toBe(1);
    expect(stats.confirmed).toBe(1);
  });
});
