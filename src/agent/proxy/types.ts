export interface ProxyConfig {
  enabled: boolean;
  masterIds: string[];
  mode: 'confirm' | 'auto' | 'silent';
  autoReplyThreshold: number;
  replyPrefix: string;
  ignoredPatterns: string[];
  maxPendingRequests: number;
  pendingTimeoutMs: number;
}

export const DEFAULT_PROXY_CONFIG: ProxyConfig = {
  enabled: false,
  masterIds: [],
  mode: 'confirm',
  autoReplyThreshold: 0.8,
  replyPrefix: '[AI]',
  ignoredPatterns: ['^/', '^!'],
  maxPendingRequests: 20,
  pendingTimeoutMs: 300_000,
};

export type ProxyRequestStatus =
  | 'pending'
  | 'auto_replied'
  | 'awaiting_confirm'
  | 'confirmed'
  | 'dismissed'
  | 'expired';

export interface ProxyRequest {
  id: string;
  originalGroupId: string;
  originalGroupName?: string;
  originalSenderId: string;
  originalSenderName?: string;
  originalText: string;
  originalMessageId: string;
  channel: string;
  accountId: string;
  receivedAt: number;
  status: ProxyRequestStatus;
  suggestedReply?: string;
  confidence?: number;
  reasoning?: string;
  masterNotifiedAt?: number;
  resolvedAt?: number;
  resolvedBy?: 'auto' | 'master' | 'timeout';
}

export interface ProxyDecision {
  action: 'auto_reply' | 'ask_master' | 'ignore';
  suggestedReply?: string;
  confidence: number;
  reasoning: string;
}

export interface ProxyNotification {
  requestId: string;
  groupName: string;
  senderName: string;
  originalText: string;
  suggestedReply?: string;
  timestamp: number;
}
