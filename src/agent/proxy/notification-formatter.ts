import type { ProxyNotification } from './types.js';

export function formatProxyNotification(notification: ProxyNotification): string {
  const { groupName, senderName, originalText, suggestedReply, timestamp } = notification;

  const time = new Date(timestamp).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
  });

  let msg = `💡 有人在「${groupName}」@了你 (${time})：\n\n`;
  msg += `${senderName}：${originalText}\n`;

  if (suggestedReply) {
    msg += `\n💬 建议回复：\n"${suggestedReply}"\n`;
  }

  msg += '\n回复方式：';
  msg += '\n• 直接回复 → 转发你的话到群里';
  msg += '\n• 回复 "ok" → 使用上面的建议回复';
  msg += '\n• 回复 "忽略" → 不回复';

  return msg;
}

export function formatProxyAutoReplyNotice(params: {
  groupName: string;
  senderName: string;
  originalText: string;
  repliedContent: string;
  confidence: number;
}): string {
  const { groupName, senderName, originalText, repliedContent, confidence } = params;

  let msg = `🤖 已在「${groupName}」自动代回 (置信度=${(confidence * 100).toFixed(0)}%)：\n\n`;
  msg += `原消息 (${senderName})：${originalText}\n`;
  msg += `\n已回复：${repliedContent}`;

  return msg;
}

export function formatProxyExpiredNotice(params: {
  groupName: string;
  senderName: string;
  originalText: string;
}): string {
  const { groupName, senderName, originalText } = params;
  return `⏰ 代理请求已过期（未回复）：\n${senderName} 在「${groupName}」：${originalText}`;
}
