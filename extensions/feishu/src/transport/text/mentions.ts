const FEISHU_AT_RE = /<at\s+user_id="[^"]*">([^<]*)<\/at>/g;
const FEISHU_AT_ID_RE = /<at\s+user_id="([^"]*)">([^<]*)<\/at>/g;

export function stripFeishuMentions(text: string): string {
  const raw = String(text ?? '');
  return raw.replaceAll(FEISHU_AT_RE, '$1');
}

export function extractMentionedUserIds(text: string): string[] {
  const raw = String(text ?? '');
  const ids: string[] = [];
  let match: RegExpExecArray | null;
  const re = new RegExp(FEISHU_AT_ID_RE.source, 'g');
  while ((match = re.exec(raw)) !== null) {
    if (match[1]) ids.push(match[1]);
  }
  return ids;
}

export function hasMentionForUser(text: string, userId: string): boolean {
  return extractMentionedUserIds(text).includes(userId);
}

