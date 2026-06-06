import type { ProxyDecision, ProxyRequest } from './types.js';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('ConfidenceEvaluator');

export interface ConfidenceEvaluatorDeps {
  callLLM: (systemPrompt: string, userMessage: string) => Promise<string>;
}

const EVALUATION_SYSTEM_PROMPT = `You are a proxy decision engine. Your master (the user) was @mentioned in a group chat.
Analyze the message and decide how to respond.

Output JSON with this exact structure:
{
  "action": "auto_reply" | "ask_master" | "ignore",
  "suggestedReply": "your suggested reply text (in the same language as the original message)",
  "confidence": 0.0 to 1.0,
  "reasoning": "brief explanation of your decision"
}

Decision criteria:
- "auto_reply" (confidence >= 0.8): Simple greetings, status updates the master would obviously confirm, scheduling acknowledgments
- "ask_master" (confidence < 0.8): Questions requiring specific knowledge, decisions, commitments, or sensitive topics
- "ignore": Casual mentions without a real question, reactions, bot commands

Always reply in the same language as the original message.
Keep suggested replies concise and professional.`;

export function createConfidenceEvaluator(deps: ConfidenceEvaluatorDeps) {
  return async function evaluate(request: ProxyRequest): Promise<ProxyDecision> {
    const userMessage = `Group: ${request.originalGroupName || request.originalGroupId}
From: ${request.originalSenderName || request.originalSenderId}
Message: "${request.originalText}"
Time: ${new Date(request.receivedAt).toISOString()}`;

    try {
      const response = await deps.callLLM(EVALUATION_SYSTEM_PROMPT, userMessage);

      const jsonMatch = response.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        log.warn({ requestId: request.id, response: response.slice(0, 200) }, 'LLM response not valid JSON');
        return fallbackDecision(request);
      }

      const parsed = JSON.parse(jsonMatch[0]);

      const action = ['auto_reply', 'ask_master', 'ignore'].includes(parsed.action)
        ? parsed.action
        : 'ask_master';

      const confidence = typeof parsed.confidence === 'number'
        ? Math.max(0, Math.min(1, parsed.confidence))
        : 0.5;

      return {
        action,
        suggestedReply: typeof parsed.suggestedReply === 'string' ? parsed.suggestedReply : undefined,
        confidence,
        reasoning: typeof parsed.reasoning === 'string' ? parsed.reasoning : 'LLM evaluation',
      };
    } catch (error) {
      const em = error instanceof Error ? error.message : String(error);
      log.error({ err: error, requestId: request.id }, `Confidence evaluation failed: ${em}`);
      return fallbackDecision(request);
    }
  };
}

function fallbackDecision(request: ProxyRequest): ProxyDecision {
  const text = request.originalText.toLowerCase();
  const hasQuestion = text.includes('？') || text.includes('?');

  if (!hasQuestion && text.length < 10) {
    return {
      action: 'ignore',
      confidence: 0.3,
      reasoning: 'Short non-question text, likely casual mention',
    };
  }

  return {
    action: 'ask_master',
    suggestedReply: undefined,
    confidence: 0.4,
    reasoning: 'Fallback: LLM evaluation failed, defaulting to ask master',
  };
}
