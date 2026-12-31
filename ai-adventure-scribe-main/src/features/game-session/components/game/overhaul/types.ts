/**
 * View-model types for the navy+gold game-session overhaul UI.
 *
 * These describe the *presentation* shape consumed by the overhaul panels.
 * A separate mapper (see useOverhaulViewModel) adapts the live game contexts
 * (campaign / character / combat / session) into this shape, so the panels
 * stay pure and previewable with mock data.
 */

import type { CharacterResources } from '@/types/combat';

export interface AbilityScoreVM {
  label: string; // STR, DEX, ...
  score: number; // 16
  modifier: string; // "+3"
}

export interface NamedModVM {
  label: string; // "Athletics" / "STR"
  modifier: string; // "+5"
}

export interface PartyMemberVM {
  id: string;
  name: string;
  subtitle: string; // "Level 5 Cleric"
  currentHp: number | null;
  maxHp: number | null;
  avatarUrl?: string;
}

export interface CombatantVM {
  id: string;
  initiative: number; // 18
  name: string;
  isEnemy?: boolean;
  healthCondition?: 'unharmed' | 'wounded' | 'bloodied' | 'near death';
  isActive?: boolean;
  /** Authoritative vital state for this combatant; drives the Unconscious chip. */
  vitalState?: 'standing' | 'dying' | 'stable' | 'dead';
  /** Where the actor stands in this round's pass through the order. */
  state?: 'acted' | 'now' | 'waiting' | 'down';
}

export interface AttackVM {
  id: string;
  name: string; // "Longsword"
  bonus: string; // "+6"
  damage: string; // "1d8+3"
}

export interface ConditionVM {
  id: string;
  name: string; // "Bless"
  duration?: string; // "1m"
  iconUrl?: string;
}

export interface EquipmentVM {
  id: string;
  name: string; // "Longsword"
  detail: string; // "+6 to hit, 1d8+3 slashing"
}

export interface InventoryItemVM {
  id: string;
  name: string; // "Potion of Healing"
  quantity?: number; // 3
  properties?: Record<string, unknown>;
  /** Weapons and armor can be readied from the in-session sheet (#1059). */
  equippable?: boolean;
}

export interface SpellVM {
  id: string;
  name: string;
  level: number | null;
  school?: string;
  castingTime?: string;
  range?: string;
  components?: string;
  description?: string;
  ritual?: boolean;
  concentration?: boolean;
  isPrepared: boolean;
  canPrepare: boolean;
  alwaysPrepared?: boolean;
}

export interface SpellSlotVM {
  level: number;
  current: number;
  max: number;
}

export interface SpellcastingVM {
  ability: string;
  spellAttackBonus: number | null;
  spellSaveDC: number | null;
  canPrepare: boolean;
  hasSpellbook: boolean;
  slots: SpellSlotVM[];
}

export interface SpellsVM {
  cantrips: SpellVM[];
  known: SpellVM[];
  prepared: SpellVM[];
  /**
   * #2327: for a class that prepares from the whole class list, the rest of that list and how many
   * spells the hero can prepare. Not in `known`: the action bar offers what is there.
   */
  classList?: { className: string; limit: number; spells: SpellVM[] };
}

export interface CharacterSheetVM {
  name: string; // "Aldric Vale"
  subtitle: string; // "Human · Fighter (Champion)"
  /** Granted class-feature names (#1019). Absent when that read did not run. */
  features?: string[];
  /** Class resource pools shown in the in-session sheet (#1061). */
  resources?: CharacterResources;
  level: number;
  xpCurrent: number;
  xpMax: number;
  /** #2213: set when one level-up is waiting; the sheet then offers the button. */
  levelUpCharacterId?: string;
  /** The waiting level owes a choice the button does not make. */
  levelUpOwesChoice?: boolean;
  /** #2232: the hero whose level choices the sheet offers. Absent for a hero with two classes. */
  levelChoicesCharacterId?: string;
  avatarUrl?: string;
  hpCurrent: number | null;
  hpMax: number | null;
  ac: number | null;
  initiative: string; // "+3"
  speed: number; // 30
  abilityScores: AbilityScoreVM[];
  savingThrows: NamedModVM[];
  skills: NamedModVM[];
  attacks: AttackVM[];
  conditions: ConditionVM[];
  /** #709: the spell the sheet's owner is concentrating on, from the server. */
  concentratingOn?: string | null;
  equipment: EquipmentVM[];
  inventory: InventoryItemVM[];
  /** True when the character's equipment did not load; the gear sections say so. */
  gearUnavailable?: boolean;
  spells: SpellsVM;
  spellcasting: SpellcastingVM | null;
  gold?: number;
  carriedWeight?: number;
  maxWeight?: number;
}

export interface ObjectiveTaskVM {
  id: string;
  label: string;
  done?: boolean;
}

export interface CampaignSummaryVM {
  name: string; // "Shadows of Eryndor"
  chapter: string; // "Chapter 2: Whispers in the Fog"
  thumbnailUrl?: string;
  objective: string;
  objectiveTasks: ObjectiveTaskVM[];
  regionMapUrl?: string;
  regionLabel?: string; // "Mistwood"
}

/** Everything the overhaul side-rails need. */
export interface GameOverhaulViewModel {
  /** #2373: false in a fight and in a milestone campaign, where the server refuses the button. */
  canLevelUp?: boolean;
  campaign: CampaignSummaryVM;
  party: PartyMemberVM[];
  partyMax: number;
  combat: {
    active: boolean;
    round: number;
    /** How many of the combatants have acted this round. */
    actedCount?: number;
    combatants: CombatantVM[];
  };
  character: CharacterSheetVM;
  scene: {
    title: string; // "THE OLD WATCHTOWER"
    blurb: string; // "A mist-cloaked ruin stirs with ancient presence."
  };
}
