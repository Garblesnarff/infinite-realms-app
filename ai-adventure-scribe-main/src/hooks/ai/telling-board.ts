import logger from '@/lib/logger';
import { userDataApi } from '@/services/user-data-api';

/**
 * The game state for the telling of a resolved turn (#2236). The declaration was asked with the
 * board of before the turn; the telling must not state those distances as true. The server puts the
 * one-shot facts in this answer only when no request has told them yet. With no board left (the
 * fight is over, 404) the old one goes too. When the read itself fails, the old board stays,
 * because the rules of the fight are in the same text.
 */
export async function withBoardAfterTurn<T extends Record<string, unknown> | undefined>(
  gameState: T,
  sessionId: string | undefined,
  entityId: string | undefined,
  signal?: AbortSignal,
): Promise<T> {
  if (!sessionId || !entityId || typeof gameState?.tacticalContext !== 'string') return gameState;
  try {
    const response = await userDataApi.getTacticalMapForTelling(sessionId, entityId, signal);
    if (!response.ok && response.status !== 404) {
      logger.warn('Unable to read the board after the turn', { status: response.status });
      return gameState;
    }
    const { tacticalContext: _before, tacticalDeliveryToken: _told, ...rest } = gameState;
    if (response.status === 404) return rest as T;
    const { tacticalContext, deliveryToken } = (await response.json()) as {
      tacticalContext?: string;
      deliveryToken?: string | null;
    };
    return {
      ...rest,
      ...(tacticalContext ? { tacticalContext } : {}),
      ...(deliveryToken ? { tacticalDeliveryToken: deliveryToken } : {}),
    } as T;
  } catch (error) {
    if (!signal?.aborted) logger.warn('Unable to read the board after the turn', error);
    return gameState;
  }
}
