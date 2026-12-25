/**
 * Shared types for AI response hook modules
 *
 * Centralizes type definitions used across roll-processor, session-logger,
 * and game-phase-updater to avoid circular dependencies.
 */

import type { EngineResultCard } from '@/services/combat/engine-result-card';
import type { AutoRollResult } from '@/services/combat/npc-auto-roller';
import type { RollRequest } from '@/types/roll-request';
import type { CombatEngineBlock } from '@/utils/combat-engine-blocks';

export interface ImageRequest {
  prompt: string;
  style?: string;
  quality?: 'low' | 'medium' | 'high';
}

/**
 * Engine-authored system notices that are displayed by the client.
 *
 * Some notices describe a server mutation that has already been persisted (for
 * example, the combat seating transcript), so they must not be written again
 * by the client message queue.
 */
export interface LocalNotice {
  text: string;
  persist: boolean;
  /** Cards that stand for `text` on screen (the seating card); `text` stays the screen reader line. */
  cards?: EngineResultCard[];
  /** The turn's own engine blocks, when `text` is their lines (#144). Never saved. */
  engineBlocks?: CombatEngineBlock[];
  /** The last row of the turn that the notice belongs to, as on its story (#2234). */
  tellsThroughRowId?: string;
}

/**
 * Result of processing roll requests through deduplication,
 * suppression, and NPC auto-execution.
 */
export interface ProcessedRolls {
  /** Player-facing roll requests (for UI prompts) */
  playerRollRequests: RollRequest[];
  /** Auto-executed NPC roll results */
  npcRollResults: AutoRollResult[];
  /** AI narrative continuation text from NPC rolls */
  npcRollContinuationText: string;
}

/**
 * Parameters for dice roll result logging
 */
export interface DiceRollContext {
  formula?: string;
  total?: number;
  naturalRoll?: number;
  advantage?: boolean;
  disadvantage?: boolean;
  keptResults?: number[];
  results?: number[];
  requestType?: string;
  description?: string;
  dc?: number;
  ac?: number;
  success?: boolean;
}
