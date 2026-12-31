/**
 * #841: quota + binding gate for corrective model calls.
 *
 * The handout-actions and tactical-map/dm-actions routes fire at most one
 * corrective LLM reprompt per batch (both services use a single shared
 * retried flag per POST; a second refusal is logged/dropped, never looped).
 * Those calls bypassed quota, usage accounting and rate limits, and could be
 * summoned at will with fabricated action batches. Every corrective call now
 * passes this gate:
 *
 * 1. Binding — the request must name the DM reply (message id) whose actions
 *    are being corrected. The reply must be one the server generated for this
 *    session (see dm-turn-action-registry.ts), and when the refusal names a
 *    handout key, that key must be one the DM actually used. This denies
 *    unknown keys and unbound replies. It does not stop a caller replaying a
 *    key the DM did emit — such a call is still charged to the caller's own
 *    llm_system quota and rate-limited, so the remaining exposure is the
 *    caller's own budget.
 * 2. Once — one correction for each DM reply and kind. A batch asks for one at most, so a second
 *    request for the same reply is a repeat.
 * 3. Charge — one 'llm_system' unit (background-task quota, like memory extraction), taken BEFORE
 *    the call: a correction that cannot be used costs the same as one that can. No unit, or no
 *    reachable store, no call. recordUsage then writes the provider row with the real spend.
 */

import { dmTurnActions } from './dm-turn-action-registry.js';
import { logger } from '../../lib/logger.js';
import { AIUsageService } from '../ai-usage-service.js';

export type CorrectiveCallKind = 'handout' | 'tactical_map';

/** The AIUsageService surface a corrective call needs; mirrored from tts.ts. */
export type CorrectiveUsageService = Pick<
  typeof AIUsageService,
  'checkQuotaAndConsume' | 'recordProviderUsage'
>;

export interface PrepareCorrectiveCallParams {
  userId: string;
  plan?: string;
  sessionId: string;
  kind: CorrectiveCallKind;
  /**
   * The DM reply the corrected action came from. Required: without a reply the
   * server generated for this session, the call is refused.
   */
  dmReplyId?: string | null;
  /** The refused action's handout key, when it has one. */
  refusedHandoutKey?: string | null;
  /** Injected by tests; production uses AIUsageService. */
  usageService?: CorrectiveUsageService;
}

export interface CorrectiveCallDenied {
  ok: false;
  reason:
    | 'no_dm_reply'
    | 'handout_key_not_in_dm_reply'
    | 'already_corrected'
    | 'quota_exceeded'
    | 'usage_store_unavailable';
}

export interface CorrectiveCallAllowed {
  ok: true;
  /** Record what the provider reports for the call. Never throws. */
  recordUsage: (result: {
    provider?: string;
    model?: string;
    inputTokens?: number;
    outputTokens?: number;
    cachedInputTokens?: number;
    cacheWriteTokens?: number;
  }) => Promise<void>;
}

export async function prepareCorrectiveCall(
  params: PrepareCorrectiveCallParams,
): Promise<CorrectiveCallDenied | CorrectiveCallAllowed> {
  const usageService = params.usageService ?? AIUsageService;
  const plan = params.plan || 'free';
  const logBase = { msg: 'CORRECTIVE_CALL_DENIED', sessionId: params.sessionId, kind: params.kind };

  // Binding: the corrected action must come from a DM reply this session owns.
  const entry = params.dmReplyId ? dmTurnActions(params.sessionId, params.dmReplyId) : null;
  if (!entry) {
    logger.info({ ...logBase, reason: 'no_dm_reply' });
    return { ok: false, reason: 'no_dm_reply' };
  }
  if (params.kind === 'handout') {
    if (params.refusedHandoutKey != null && params.refusedHandoutKey.length > 0) {
      // #841 F02: a fabricated unknown key may not summon a paid call.
      if (!entry.handoutKeys.has(params.refusedHandoutKey)) {
        logger.info({ ...logBase, reason: 'handout_key_not_in_dm_reply' });
        return { ok: false, reason: 'handout_key_not_in_dm_reply' };
      }
    } else if (!entry.hasHandoutActions) {
      logger.info({ ...logBase, reason: 'no_dm_reply' });
      return { ok: false, reason: 'no_dm_reply' };
    }
  } else if (!entry.hasMapActions) {
    logger.info({ ...logBase, reason: 'no_dm_reply' });
    return { ok: false, reason: 'no_dm_reply' };
  }

  if (entry.corrected.has(params.kind)) {
    logger.info({ ...logBase, reason: 'already_corrected' });
    return { ok: false, reason: 'already_corrected' };
  }
  entry.corrected.add(params.kind);

  try {
    const { allowed } = await usageService.checkQuotaAndConsume({
      userId: params.userId,
      plan,
      type: 'llm_system',
      units: 1,
    });
    if (!allowed) {
      logger.info({ ...logBase, reason: 'quota_exceeded' });
      return { ok: false, reason: 'quota_exceeded' };
    }
  } catch {
    logger.warn({ ...logBase, reason: 'usage_store_unavailable' });
    return { ok: false, reason: 'usage_store_unavailable' };
  }

  const recordUsage = async (result: {
    provider?: string;
    model?: string;
    inputTokens?: number;
    outputTokens?: number;
    cachedInputTokens?: number;
    cacheWriteTokens?: number;
  }): Promise<void> => {
    try {
      await usageService.recordProviderUsage({
        userId: params.userId,
        plan,
        type: 'llm_system',
        provider: result.provider || 'unknown',
        model: result.model,
        inputTokens: result.inputTokens ?? 0,
        outputTokens: result.outputTokens ?? 0,
        cachedInputTokens: result.cachedInputTokens,
        cacheWriteTokens: result.cacheWriteTokens,
        sessionId: params.sessionId,
      });
    } catch (error) {
      logger.warn({
        msg: 'CORRECTIVE_CALL_USAGE_FAILED',
        sessionId: params.sessionId,
        kind: params.kind,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return { ok: true, recordUsage };
}
