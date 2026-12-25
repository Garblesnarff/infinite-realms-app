import type {
  DMCombatAction,
  DMHandoutAction,
  DMMapAction,
} from '../../../../server-bun/src/services/dm/dm-response-schema';

/**
 * Shared TypeScript types and interfaces for AI service modules
 * Extracted from ai-service.ts for reusability across modules
 */

/**
 * Chat message structure for conversation history
 */
export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
  narrationSegments?: NarrationSegment[];
  speakerType?: 'player' | 'dm' | 'system' | 'companion';
  speakerName?: string;
}

/**
 * Narration segment for multi-voice text-to-speech
 */
export type NarrationSegment = {
  type: 'dm' | 'character' | 'transition';
  text: string;
  character?: string;
  voice_category?: string;
  npc_id?: string;
};

/**
 * Game context for AI interactions
 */
export interface ContinuedStory {
  /** The short text of the last scene. */
  scene?: string;
  /** The last player and DM lines, when there is no recap. */
  lastLines?: string;
}

export interface GameContext {
  campaignId: string;
  characterId: string;
  sessionId?: string;
  userId?: string;
  starterCampaignId?: string;
  isStarterPlaythrough?: boolean;
  campaignDetails?: Record<string, unknown>;
  characterDetails?: Record<string, unknown>;
  gameState?: Record<string, unknown>;
  /**
   * "Previously On" recap text for continuation sessions (session_number > 1).
   * When present, the opening prompt renders it as a <previous_session_recap>
   * block so the DM opens with continuity instead of starting blind.
   */
  previousSessionRecap?: string;
  /**
   * #2336: set for the opening of a later session of the same story. The opening then goes on from
   * the end of the last session, in place of the campaign's first location.
   */
  continuedStory?: ContinuedStory;
  /**
   * #2450: the session's current scene description (game_sessions.current_scene_description).
   * Rendered as a short <current_scene> block in the DM prompt so the model
   * knows where the party is even when canon is capped and history is short.
   */
  currentSceneDescription?: string;
}

/**
 * Campaign generation parameters
 */
export interface CampaignParams {
  genre: string;
  difficulty: string;
  length: string;
  tone: string;
}

/**
 * AI response structure with optional features
 */
export interface AIResponse {
  text: string;
  combatUtilityLine?: string;
  dmMessageId?: string;
  /**
   * #2456: the server reported a handled terminal game state instead of a DM
   * reply (e.g. `party_defeated` after the encounter concluded with the party
   * defeated). Callers must render the end screen, not ordinary message flow.
   */
  terminalState?: 'party_defeated';
  /** Encounter that produced the terminal state, when the server provided one. */
  terminalEncounterId?: string | null;
  /**
   * #2373: memory, world-update and voice work parked by `holdSideEffects`, to run only for the
   * reply a caller keeps. Runs once however often it is called; see `releaseHeldSideEffects`.
   */
  heldSideEffects?: () => Promise<void>;
  options?: unknown[];
  narrationSegments?: NarrationSegment[];
  roll_requests?: unknown[];
  dice_rolls?: unknown[];
  combat_transition?: 'none' | 'start' | 'end';
  scene_spec?: unknown | null;
  /**
   * #1907 PR1/PR2: an explicit combat-entry response seated an encounter.
   * The client reacts to this server result; it never decides entry from model text.
   */
  combat_entry?: {
    entered: true;
    encounterId: string;
    trigger: 'combat_transition' | 'tactical_action' | 'attack_roll_request' | 'player_intent';
    detail: string;
    sceneSpecSynthesized: boolean;
  };
  /** #1907 PR1: detected combat awaiting the player's explicit seating confirmation. */
  combat_entry_pending?: {
    trigger: 'combat_transition' | 'tactical_action' | 'attack_roll_request' | 'player_intent';
    detail: string;
    combatants: Array<{ name: string; monsterId?: string; count: number }>;
    sceneSpec: unknown;
    sceneSpecSynthesized: boolean;
    declaredAttack?: {
      verb: string;
      actorName: string;
      actorSlug?: string;
      monsterId?: string;
      attackSource?: 'unarmed' | 'weapon' | 'spell';
      // #877: detectDeclaredAttack always sets this on a weapon declaration and the
      // /enter body declares it; the client type names it so a typed reconstruction
      // cannot silently drop the stated weapon again.
      weaponStated?: boolean;
      weaponName?: string;
      spellId?: string;
      spellName?: string;
    };
  };
  map_actions?: DMMapAction[];
  handout_actions?: DMHandoutAction[];
  combat_actions?: DMCombatAction[];
  /** #2563: DM-declared non-lethal combat exits, forwarded to the tactical-map end route. */
  combat_exits?: Array<{ participant_id: string; exit: 'fled' | 'surrendered' | 'withdrew' }>;
  /**
   * #1062, server-attached: the session's stored story trackers after this
   * turn's tracker step, for the client to render the tracker line from.
   * Present only on turns the server's tracker step ran; absent otherwise.
   */
  story_trackers?: Array<{ name: string; value: number; limit: number }>;
  /**
   * #1085, server-applied: the story effects this turn's reply declared.
   * Only damage is nulled server-side when not applied; the other fields may
   * stay populated on turns the appliers skipped (combat, roll-requested,
   * closed session). The client treats a populated field as "refresh the
   * sheet" — a skipped turn refetches unchanged state. Slot and feature
   * spends have no envelope field (gate-driven, not reply-declared).
   */
  xp_award?: { amount: number; reason: string } | null;
  damage?: { amount: number; source: string } | null;
  /** #1084: the one-shot ending the server applied this turn (its stored summary); null when a declared ending did not apply. */
  campaign_ending?: { summary: string } | null;
  items?: Array<{ name: string; quantity: number; change: 'gain' | 'lose' }> | null;
  conditions?: Array<{
    name: string;
    change: 'apply' | 'remove';
    duration_minutes?: number | null;
  }> | null;
  rest?: { type: 'short' | 'long' } | null;
  combatants?: unknown[];
  combatDetection?: {
    isCombat: boolean;
    confidence: number;
    combatType: string;
    shouldStartCombat: boolean;
    shouldEndCombat: boolean;
    enemies: unknown[];
    combatActions: unknown[];
  };
}
