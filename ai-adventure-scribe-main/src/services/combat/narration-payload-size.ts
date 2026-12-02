import logger from '@/lib/logger';
import { AIService } from '@/services/ai-service';

/**
 * #905: the byte budget for one combat narration request (the `message` narrate() sends).
 * The 3-hero, 4-foe round fixture (shared/test-fixtures/combat-narration-round.ts) is about
 * 8.8 KB after #905's trim and 51.8 KB before it. 12,000 leaves about a third of headroom for
 * a bigger round, and is far below the untrimmed size, so the copies #905 removed cannot come
 * back unnoticed. combat-narration-byte-budget.test.ts holds the fixtures to it; the log line
 * below flags a live request over it.
 */
export const COMBAT_NARRATION_BYTE_BUDGET = 12_000;

/** UTF-8 bytes, the size the request body carries. */
export function narrationPayloadBytes(message: string): number {
  return new TextEncoder().encode(message).byteLength;
}

/**
 * Sends the combat narration request and logs its size first: one structured line per request,
 * COMBAT_NARRATION_PAYLOAD_BYTES, at warn when over the budget. Only the size is logged, never
 * the content. `params` goes to chatWithDM as the same object, so the request is unchanged.
 */
export function chatWithDMLoggingPayloadSize(
  params: Parameters<typeof AIService.chatWithDM>[0],
): ReturnType<typeof AIService.chatWithDM> {
  try {
    const requestBytes = narrationPayloadBytes(params.message);
    const overBudget = requestBytes > COMBAT_NARRATION_BYTE_BUDGET;
    const metadata = {
      sessionId: params.context?.sessionId ?? null,
      requestBytes,
      budgetBytes: COMBAT_NARRATION_BYTE_BUDGET,
      overBudget,
      gateRetry: Boolean(params.narrationViolation),
    };
    if (overBudget) {
      logger.warn('COMBAT_NARRATION_PAYLOAD_BYTES', metadata);
    } else {
      logger.info('COMBAT_NARRATION_PAYLOAD_BYTES', metadata);
    }
  } catch {
    // Measuring must never throw into the request.
  }
  return AIService.chatWithDM(params);
}
