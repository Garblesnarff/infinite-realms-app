import type { Campaign } from './campaign';
import type { Memory } from './memory';
import type { RollRequest } from './roll-request';
import type { NarrationSegment as ServiceNarrationSegment } from '@/services/ai/shared/types';
import type { EngineResultCard } from '@/services/combat/engine-result-card';
import type { JournalHandoutEntry } from '@/services/user-data-api';
import type { CombatEngineBlock } from '@/utils/combat-engine-blocks';
import type { ActionOption } from '@/utils/parseMessageOptions';

export type SpeakerType = 'player' | 'dm' | 'system' | 'companion';

/**
 * Interface defining the structure of message context data
 * Must be compatible with Supabase's Json type
 */
export interface MessageContext {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
  location?: string | null;
  emotion?: string | null;
  intent?: string | null;
  combat_transition?: 'none' | 'start' | 'end' | null;
  combatEngineBlocks?: CombatEngineBlock[];
  /** Cards that stand for a system row's text, e.g. the seating card (#2417). */
  engineCards?: EngineResultCard[];
  combatEnded?: boolean;
  /** #2234: the last row that this story tells; it stands directly after it. */
  tellsThroughRowId?: string;
  /** The reply that an engine line belongs to, such as a paid price (#2234). Set by the server. */
  storyReplyId?: string;
  /** That row's number. Only the server writes it. */
  tellsThroughSequence?: number;
  /** Structured DM roll requests retained so a pending popup can be restored after reload. */
  rollRequests?: RollRequest[];
  /** Choices are separate from narration so reload does not depend on inline formatting. */
  actionOptions?: string[];
  /**
   * DM voice segments persisted with the dialogue_history row, in the vocabulary the DM
   * schema emits (`dm` / `character` / `transition`, #458). Null when the message carries
   * none, matching what the message queue writes.
   */
  narration_segments?: ServiceNarrationSegment[] | null;
  scene_spec?: boolean | null;
  previouslyOn?: boolean;
  handouts?: JournalHandoutEntry[];
  diceRoll?: {
    formula: string;
    count: number;
    dieType: number;
    modifier: number;
    advantage: boolean;
    disadvantage: boolean;
    results?: number[];
    keptResults?: number[];
    total: number;
    naturalRoll?: number;
    critical?: boolean;
    label?: string;
    requestType?: string;
    description?: string;
    dc?: number;
    ac?: number;
    success?: boolean;
    timestamp: string;
  };
  combatData?: {
    type: string;
    actor?: string;
    target?: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    roll?: any;
    dc?: number;
    success?: boolean;
    critical?: boolean;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    action?: any;
    description?: string;
    participants?: Array<{
      name: string;
      initiative: number;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      roll: any;
    }>;
    summary?: {
      rounds: number;
      totalDamage: number;
      hits?: Array<{
        round: number;
        side: 'player' | 'npc';
        damage: number;
        label: string;
        toOwnSide?: true;
      }>;
      participants: Array<{
        name: string;
        damageDealt: number;
        damageTaken: number;
        status: string;
      }>;
      outcome: string;
    };
  };
}

/**
 * Interface for chat messages in the game
 */
export interface ChatMessage {
  text: string;
  sender: SpeakerType;
  id?: string;
  timestamp?: string;
  /** Client-only hint for display-only messages whose server row already exists. */
  persist?: boolean;
  // Server-assigned monotonic sequence number (Phase 0.2 / #1678). Preferred over
  // `timestamp` for chronological ordering when merging paginated history, since it
  // is immune to clock skew and same-millisecond ties.
  sequenceNumber?: number;
  context?: MessageContext;
  /** Structured requests are also present on live AI responses before persistence. */
  rollRequests?: RollRequest[];
  narrationSegments?: Array<{
    type: 'narration' | 'dialogue' | 'action' | 'thought' | 'dm' | 'character' | 'transition';
    text: string;
    character?: string;
    voice_category?: string;
  }>;
  options?: ActionOption[];
  characterName?: string;
  /** Display name supplied by the message speaker, including companions. */
  speakerName?: string;
  characterAvatar?: string;
  // Optional inline images associated with this message (not persisted server-side yet)
  images?: Array<{
    url: string;
    prompt?: string;
    model?: string;
    quality?: 'low' | 'medium' | 'high';
    createdAt?: string;
  }>;
  // Optional DM-provided visual prompts to suggest generating an image for this scene
  imageRequests?: Array<{
    prompt: string;
    style?: string;
    quality?: 'low' | 'medium' | 'high';
  }>;
}

/**
 * Interface for game session data
 */
export interface GameSession {
  id: string;
  session_number: number;
  start_time: string;
  end_time?: string;
  summary?: string;
  status: 'active' | 'completed' | 'expired';
  starter_campaign_id?: string | null;
}

/**
 * Interface for complete game context
 */
export interface GameContext {
  campaign: {
    basic: {
      name: string;
      description?: string;
      genre?: string;
      status: string;
    };
    setting: {
      era: string;
      location: string;
      atmosphere: string;
    };
    thematicElements: {
      mainThemes: string[];
      recurringMotifs: string[];
      keyLocations: string[];
      importantNPCs: string[];
    };
  };
  character?: {
    basic: {
      name: string;
      race: string;
      class: string;
      level: number;
    };
    stats: {
      health: {
        current: number;
        max: number;
        temporary: number;
      };
      armorClass: number;
      abilities: Record<string, number>;
    };
    equipment: Array<{
      name: string;
      type: string;
      equipped: boolean;
    }>;
  };
  memories: {
    recent: Memory[];
    locations: Memory[];
    characters: Memory[];
    plot: Memory[];
    currentLocation?: {
      name: string;
      description?: string;
      type?: string;
    };
    activeNPCs?: Array<{
      name: string;
      type?: string;
      status: string;
    }>;
  };
}

export type { Campaign };
