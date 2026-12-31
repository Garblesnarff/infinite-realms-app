import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef } from 'react';

import { FROZEN_CAMPAIGN_CHAPTER_LABEL } from './campaign-chapter';
import { actedCount, summarizeCombatTurn } from './combat-turn-order';
import { buildSpellsViewModel } from './spell-view-model';
import { abilityModifier } from '../../../../../../shared/ability-modifier';
import { MAX_SESSION_COMPANIONS } from '../../../../../../shared/companion-constants';
import { isCatalogWeaponName } from '../../../../../../shared/equipment-weapon-resolver';
import { levelUpOwesChoice } from '../../../../../../shared/level-up-choices';
import { isMilestoneCampaign } from '../../../../../../shared/leveling-mode';
import { levelUpReady, nextXpThreshold } from '../../../../../../shared/xp-tables';
import { useCombatHP } from '../use-combat-hp';

import type {
  AttackVM,
  CharacterSheetVM,
  CombatantVM,
  ConditionVM,
  EquipmentVM,
  GameOverhaulViewModel,
  InventoryItemVM,
  NamedModVM,
  PartyMemberVM,
  SpellsVM,
} from './types';
import type { CombatHP } from '../use-combat-hp';
import type { Character } from '@/types/character';
import type { CharacterResources } from '@/types/combat';
import type { CombatEncounter } from '@/types/combat-encounter';
import type { ChatMessage } from '@/types/game';

import { useCampaign } from '@/contexts/CampaignContext';
import { useCharacter } from '@/contexts/CharacterContext';
import { useCombat } from '@/contexts/CombatContext';
import { getExperienceForLevel } from '@/data/levelProgression';
import { isHostileParticipantType } from '@/services/combat/engine-result-card';
import { healthConditionForCombat } from '@/services/combat/health-condition';
import { participantVital } from '@/services/combat/participant-vital';
import { getCharacterSheetHitPoints } from '@/utils/character/character-sheet-hit-points';
import { formatClassWithSubclass } from '@/utils/character/class-with-subclass';
import { resolvePlayerHitPoints } from '@/utils/character/player-hit-points';
import { SERVER_COUNTS, withServerCounts } from '@/utils/character/server-counts';
import { getWeaponAttackBonus } from '@/utils/character/weapon-attack-bonus';
import { getWeaponDamageText } from '@/utils/character/weapon-damage-text';
import { calculateAllCharacterStats } from '@/utils/character-calculations';
import { getCharacterResources, getClassFeatures } from '@/utils/classFeatures';
import {
  getSessionCompanions,
  type SessionCompanion,
  type SessionCompanionsResponse,
} from '@/webmcp/companion-api';

const SESSION_COMPANION_POLL_INTERVAL_MS = 15_000;
const EMPTY_COMPANIONS: SessionCompanion[] = [];

const ABILITY_ORDER: { key: string; label: string }[] = [
  { key: 'strength', label: 'STR' },
  { key: 'dexterity', label: 'DEX' },
  { key: 'constitution', label: 'CON' },
  { key: 'intelligence', label: 'INT' },
  { key: 'wisdom', label: 'WIS' },
  { key: 'charisma', label: 'CHA' },
];

type CharacterInventoryRow = NonNullable<Character['inventory']>[number];

const isWeaponInventoryRow = (item: CharacterInventoryRow): boolean => {
  const customDamage = item.properties?.damage;
  return (
    item.itemType === 'weapon' ||
    isCatalogWeaponName(item.itemId) ||
    (item.itemType === 'custom' && Boolean(customDamage && typeof customDamage === 'object'))
  );
};

const ARMOR_HINTS = [
  'mail',
  'armor',
  'armour',
  'plate',
  'leather',
  'shield',
  'breastplate',
  'cuirass',
];

const fmt = (n: number): string => (n >= 0 ? `+${n}` : `${n}`);

/** Turn a slug/itemId like "potion-of-healing" into "Potion Of Healing". */
const prettify = (id: string): string =>
  (id || '')
    .replace(/[_-]+/g, ' ')
    .replace(/(^|\s)\w/g, (c) => c.toUpperCase())
    .trim() || 'Item';

const abilityMod = (score?: number): number => abilityModifier(score ?? 10);

const EMPTY_SPELLS: SpellsVM = {
  cantrips: [],
  known: [],
  prepared: [],
};

export interface PartyMemberSource {
  characterId: string;
  member: PartyMemberVM;
}

export interface EncounterPartyMember {
  id: string;
  characterId?: string;
  name: string;
  characterClass?: string;
  level?: number;
  currentHitPoints: number;
  maxHitPoints: number;
  portraitUrl?: string;
}

export function mergePartyMembers(
  protagonist: PartyMemberSource | null,
  companions: readonly SessionCompanion[],
  encounterPlayers: readonly EncounterPartyMember[],
): PartyMemberVM[] {
  const seenCharacterIds = new Set<string>();
  const party: PartyMemberVM[] = [];
  const encounterPlayersByCharacterId = new Map<string, EncounterPartyMember>();

  for (const participant of encounterPlayers) {
    if (participant.characterId && !encounterPlayersByCharacterId.has(participant.characterId)) {
      encounterPlayersByCharacterId.set(participant.characterId, participant);
    }
  }

  const addMember = (characterId: string, member: PartyMemberVM): void => {
    const dedupeKey = characterId || `party-member:${member.id}`;
    if (seenCharacterIds.has(dedupeKey)) return;
    seenCharacterIds.add(dedupeKey);
    party.push(member);
  };

  const liveMemberFields = (
    member: PartyMemberVM,
    participant: EncounterPartyMember,
  ): PartyMemberVM => ({
    ...member,
    name: participant.name,
    subtitle: [participant.level ? `Level ${participant.level}` : null, participant.characterClass]
      .filter(Boolean)
      .join(' '),
    currentHp: participant.currentHitPoints,
    maxHp: participant.maxHitPoints,
    avatarUrl: participant.portraitUrl ?? member.avatarUrl,
  });

  if (protagonist) {
    const encounterPlayer = encounterPlayersByCharacterId.get(protagonist.characterId);
    // #1797: the hero's HP is the one the header shows (heroHitPoints), not the encounter row's.
    addMember(
      protagonist.characterId,
      encounterPlayer
        ? {
            ...liveMemberFields(protagonist.member, encounterPlayer),
            currentHp: protagonist.member.currentHp,
            maxHp: protagonist.member.maxHp,
          }
        : protagonist.member,
    );
  }

  for (const companion of companions) {
    const encounterPlayer = encounterPlayersByCharacterId.get(companion.characterId);
    const companionMember: PartyMemberVM = {
      id: companion.id,
      name: companion.name,
      subtitle: [`Level ${companion.level}`, companion.class].filter(Boolean).join(' '),
      currentHp: null,
      maxHp: null,
      avatarUrl: companion.portraitUrl ?? undefined,
    };
    addMember(
      companion.characterId,
      encounterPlayer ? liveMemberFields(companionMember, encounterPlayer) : companionMember,
    );
  }

  for (const participant of encounterPlayers) {
    addMember(participant.characterId ?? participant.id, {
      id: participant.id,
      name: participant.name,
      subtitle: [
        participant.level ? `Level ${participant.level}` : null,
        participant.characterClass,
      ]
        .filter(Boolean)
        .join(' '),
      currentHp: participant.currentHitPoints,
      maxHp: participant.maxHitPoints,
      avatarUrl: participant.portraitUrl,
    });
  }

  return party;
}

/**
 * Vital states the sheet's Conditions panel renders, in the engine's vocabulary
 * (`character_stats.vital_state`).
 */
export type SheetVitalState = 'standing' | 'dying' | 'stabilized' | 'dead';

function trackedUses(
  classFeatures: Character['classFeatures'],
  name: string,
): { currentUses?: number; maxUses?: number } | undefined {
  if (!classFeatures) return undefined;
  const tracked =
    classFeatures[name] ??
    classFeatures[name.replace(/_/g, '-')] ??
    classFeatures[name.replace(/_/g, ' ')];
  if (!tracked || typeof tracked !== 'object') return undefined;
  return tracked as { currentUses?: number; maxUses?: number };
}

/** Level-table pools, then the class_features overlay the standalone sheet reads. */
function sheetClassResources(character: Character, level: number): CharacterResources | undefined {
  if (!character.class?.name) return undefined;
  const resources = getCharacterResources(character.class.name, level);
  // #2261: with the server's counts, a count is the server's or it is not shown.
  if (trackedUses(character.classFeatures, SERVER_COUNTS)) {
    return withServerCounts(resources, (key) => trackedUses(character.classFeatures, key));
  }
  const lay = trackedUses(character.classFeatures, 'lay_on_hands');
  if (lay?.currentUses !== undefined) {
    resources.layOnHands = {
      current: lay.currentUses,
      max: lay.maxUses ?? resources.layOnHands?.max ?? 0,
    };
  }
  const sense = trackedUses(character.classFeatures, 'divine_sense');
  if (sense?.currentUses !== undefined && sense.maxUses !== undefined) {
    resources.divineSense = { current: sense.currentUses, max: sense.maxUses };
  }
  const wind = trackedUses(character.classFeatures, 'second_wind');
  const defined = getClassFeatures(character.class.name, level).find(
    (feature) => feature.name === 'second_wind',
  );
  const current = wind?.currentUses ?? defined?.currentUses;
  const max = wind?.maxUses ?? defined?.maxUses;
  if (current !== undefined && max !== undefined) {
    resources.secondWind = { current, max };
  }
  const surge = trackedUses(character.classFeatures, 'action_surge');
  if (surge?.currentUses !== undefined && resources.actionSurge) {
    resources.actionSurge = {
      current: surge.currentUses,
      max: resources.actionSurge.max,
    };
  }
  return resources;
}

function sheetClassIdentity(character: Character): Pick<CharacterSheetVM, 'subtitle' | 'features'> {
  const classLabel = formatClassWithSubclass(character.class?.name, character.subclassName);
  // #824: the fighting-style feature row is named just "Fighting Style". Name the style
  // on the line from the character's styles, so the sheet says "Fighting Style: Archery".
  const styles = character.fightingStyles ?? [];
  const features = character.grantedFeatureNames?.map((name) =>
    name === 'Fighting Style' && styles.length > 0
      ? `Fighting Style: ${styles.map(prettify).join(', ')}`
      : name,
  );
  return {
    subtitle: [character.race?.name, classLabel || null].filter(Boolean).join(' · '),
    ...(features ? { features } : {}),
  };
}

export function buildCharacterSheet(
  character: Character | null,
  liveVitalState?: SheetVitalState | null,
  encounter?: CombatEncounter | null,
): CharacterSheetVM {
  const empty: CharacterSheetVM = {
    name: 'No Character',
    subtitle: '',
    level: 1,
    xpCurrent: 0,
    xpMax: 300,
    hpCurrent: null,
    hpMax: null,
    ac: null,
    initiative: '+0',
    speed: 30,
    abilityScores: ABILITY_ORDER.map((a) => ({ label: a.label, score: 10, modifier: '+0' })),
    savingThrows: [],
    skills: [],
    attacks: [],
    conditions: [],
    concentratingOn: null,
    equipment: [],
    inventory: [],
    spells: EMPTY_SPELLS,
    spellcasting: null,
  };
  if (!character) return empty;

  let stats: ReturnType<typeof calculateAllCharacterStats>;
  try {
    stats = calculateAllCharacterStats(character);
  } catch {
    // Never let a malformed character crash the game page — show identity only.
    return {
      ...empty,
      name: character.name ?? 'Adventurer',
      ...sheetClassIdentity(character),
      level: character.level ?? 1,
    };
  }
  const level = character.level ?? 1;
  const resources = sheetClassResources(character, level);
  const xpCurrent = character.experience ?? getExperienceForLevel(level);
  const xpMax = nextXpThreshold(xpCurrent);
  // A multiclass hero levels each class on the Advancement tab.
  const levelChoicesCharacterId =
    (character.classLevels?.length ?? 0) <= 1 ? character.id : undefined;
  const levelUpCharacterId = levelUpReady(level, xpCurrent) ? levelChoicesCharacterId : undefined;
  const { current: hpCurrent, maximum: hpMax } = encounter
    ? resolvePlayerHitPoints(encounter, character)
    : getCharacterSheetHitPoints(character);
  const { spells, spellcasting } = buildSpellsViewModel(character, stats);

  const abilityScores = ABILITY_ORDER.map((a) => {
    const score =
      character.abilityScores?.[a.key as keyof typeof character.abilityScores]?.score ?? 10;
    return { label: a.label, score, modifier: fmt(abilityMod(score)) };
  });

  const savingThrows: NamedModVM[] = ABILITY_ORDER.map((a) => {
    // Last-resort guard (#2343 C7): calculateSavingThrowModifiers now derives a
    // finite modifier from the score when the ability entry lacks one, so this
    // fallback should not fire. If it does, rebuild the value from the score
    // and add the proficiency bonus for proficient saves.
    const entry = stats.savingThrowModifiers?.[a.key];
    const fromStats = entry?.modifier;
    const fallback =
      abilityMod(character.abilityScores?.[a.key as keyof typeof character.abilityScores]?.score) +
      (entry?.proficient ? (stats.proficiencyBonus ?? 0) : 0);
    const modifier =
      typeof fromStats === 'number' && Number.isFinite(fromStats) ? fromStats : fallback;
    return { label: a.label, modifier: fmt(modifier) };
  });

  // Prefer proficient skills; fall back to a representative set so the panel isn't empty.
  const skillEntries = Object.entries(stats.skillModifiers ?? {});
  const proficient = skillEntries.filter(([, v]) => v.proficient);
  const chosen = (proficient.length ? proficient : skillEntries).slice(0, 8);
  const skills: NamedModVM[] = chosen.map(([name, v]) => ({
    label: name,
    modifier: fmt(v.modifier),
  }));

  const inv = character.inventory ?? [];
  const profBonus = stats.proficiencyBonus;
  const strMod = abilityMod(character.abilityScores?.strength?.score);
  const dexMod = abilityMod(character.abilityScores?.dexterity?.score);

  const attacks: AttackVM[] = inv
    // Use the same catalog/name resolver as combat grounding. Generic custom rows only count when
    // their stored properties contain a damage shape; a lantern or map case is never an attack.
    .filter(isWeaponInventoryRow)
    .slice(0, 6)
    .map((it) => {
      // Proficiency only when the character is proficient with this weapon — the
      // engine's rule, and the number the attack dialog shows (#2519). A weapon the
      // catalog does not know gets no proficiency, matching the engine's fallback.
      const attack = getWeaponAttackBonus(character, it.itemId, profBonus, it.magicBonus ?? 0);
      const ranged = /bow|crossbow|sling|dart|javelin/.test(it.itemId?.toLowerCase() ?? '');
      const mod = attack ? attack.bonus : (ranged ? dexMod : strMod) + (it.magicBonus ?? 0);
      return {
        id: it.itemId,
        name: prettify(it.itemId),
        bonus: fmt(mod),
        damage:
          getWeaponDamageText(character, it.itemId, it.magicBonus ?? 0) ??
          (it.isMagic && it.magicBonus ? `+${it.magicBonus}` : ''),
      };
    });

  const equipment: EquipmentVM[] = inv
    .filter((it) => it.equipped)
    .slice(0, 8)
    .map((it) => ({
      id: it.itemId,
      name: prettify(it.itemId),
      detail: ARMOR_HINTS.some((a) => it.itemId?.toLowerCase().includes(a))
        ? 'Armor'
        : isCatalogWeaponName(it.itemId)
          ? 'Weapon'
          : it.isMagic
            ? 'Magic item'
            : 'Equipped',
    }));

  const inventory: InventoryItemVM[] = inv
    .filter((it) => !it.equipped)
    .slice(0, 12)
    .map((it) => ({
      id: it.itemId,
      name: prettify(it.itemId),
      quantity: it.quantity,
      // #1059: a weapon or a piece of armor can be readied from the
      // in-session sheet; the rest of the pack stays inert text.
      equippable:
        isWeaponInventoryRow(it) || ARMOR_HINTS.some((a) => it.itemId?.toLowerCase().includes(a)),
    }));

  // The engine mirrors combat vitals onto character_stats (write-through), so the sheet's
  // Conditions panel reads the engine state: a hero on the floor shows Unconscious (dying)
  // instead of "None" (#261 CB-026). `character_stats` is also how the HP line above reads.
  const storedStats = Array.isArray(character.character_stats)
    ? character.character_stats[0]
    : character.character_stats;
  // #261 remainder: the sheet's character is loaded once per session, so the mirror can still
  // say "dying" after the killing blow. The encounter participant carries the server-stamped
  // vital state with every combat sync — when the caller passes it, it wins.
  const vitalState = liveVitalState ?? storedStats?.vital_state;
  // RG-018: if the mirror has not written vital_state yet (or the client has not refreshed
  // it), a hero at 0 HP is still unconscious per the 5e rules — derive it from the HP line
  // rather than showing "None".
  const effectiveVitalState =
    vitalState ?? (hpCurrent === 0 && hpMax !== null && hpMax > 0 ? 'dying' : undefined);
  // #261 remainder: a hero below max HP but on their feet is wounded — the panel said "None"
  // through every hit until 0 HP (Hark N2-025/N2-037).
  const isWounded =
    (effectiveVitalState === 'standing' || effectiveVitalState === undefined) &&
    hpCurrent !== null &&
    hpMax !== null &&
    hpCurrent > 0 &&
    hpCurrent < hpMax;
  const vitalCondition: ConditionVM | null =
    effectiveVitalState === 'dying'
      ? { id: 'vital-dying', name: 'Unconscious (dying)' }
      : effectiveVitalState === 'stabilized'
        ? { id: 'vital-stabilized', name: 'Unconscious (stable)' }
        : effectiveVitalState === 'dead'
          ? { id: 'vital-dead', name: 'Dead' }
          : isWounded
            ? { id: 'vital-wounded', name: 'Wounded' }
            : null;
  const conditions: ConditionVM[] = [
    ...(vitalCondition ? [vitalCondition] : []),
    ...(character.conditions ?? []).map((c, i) => ({
      id: `${c.name}-${i}`,
      name: prettify(c.name),
      duration: c.duration === -1 ? '∞' : c.duration ? `${c.duration}r` : undefined,
    })),
  ];

  return {
    name: character.name ?? 'Adventurer',
    ...sheetClassIdentity(character),
    resources,
    level,
    xpCurrent,
    xpMax,
    ...(levelUpCharacterId
      ? {
          levelUpCharacterId,
          levelUpOwesChoice: levelUpOwesChoice(
            character.class?.name ?? '',
            level + 1,
            character.subclassName,
          ),
        }
      : {}),
    levelChoicesCharacterId,
    avatarUrl: character.avatar_url,
    hpCurrent,
    hpMax,
    ac: stats.armorClass,
    initiative: fmt(stats.initiative),
    speed: stats.speed,
    abilityScores,
    savingThrows,
    skills,
    attacks,
    conditions,
    // #709: server-side concentration -- the spell a CON save would end.
    concentratingOn: character.concentration?.spellName ?? null,
    equipment,
    inventory,
    gold: character.currency?.gp,
    // Equipment never loaded (its request failed): say so, rather than "No weapons".
    gearUnavailable: character.inventory === undefined,
    spells,
    spellcasting,
  };
}

function enemyConditionFromHitPoints(participant: {
  participantType: string;
  healthCondition?: CombatantVM['healthCondition'];
  currentHitPoints: number;
  maxHitPoints: number;
  isUnconscious?: boolean;
  isDead?: boolean;
}): CombatantVM['healthCondition'] {
  if (
    !isHostileParticipantType(participant.participantType) ||
    !Number.isFinite(participant.currentHitPoints) ||
    !Number.isFinite(participant.maxHitPoints) ||
    participant.maxHitPoints <= 0
  ) {
    return participant.healthCondition;
  }
  return healthConditionForCombat(
    participant.currentHitPoints,
    participant.maxHitPoints,
    participant.isUnconscious !== true,
    participant.isDead === true,
  );
}

export function buildEncounterCombatants(
  encounter: CombatEncounter | null,
  turn: ReturnType<typeof summarizeCombatTurn>,
): CombatantVM[] {
  return (encounter?.participants ?? [])
    .filter((p) => p.isActive !== false)
    .slice()
    .sort((a, b) => (b.initiative ?? 0) - (a.initiative ?? 0))
    .map((p) => ({
      id: p.id,
      initiative: p.initiative ?? 0,
      // #876: the tracker shows the same facing name as the feed and turn bar.
      name: p.displayName ?? p.name,
      isEnemy: isHostileParticipantType(p.participantType),
      healthCondition: enemyConditionFromHitPoints(p),
      isActive: encounter?.currentTurnParticipantId === p.id,
      vitalState: participantVital(p),
      state: turn?.actors.find((actor) => actor.id === p.id)?.state,
    }));
}

/**
 * The hero's HP as the table panel shows it. The header reads the server's combat status when
 * there is one (`useCombatHP`), so the panel does the same. Two sources showed 19/28 in the panel
 * and 14/28 in the header in one fight (#1797). The sheet's HP is the fallback, as in the header.
 */
export function heroHitPoints(
  combatHP: CombatHP | null,
  sheet: { hpCurrent: number | null; hpMax: number | null },
): { currentHp: number | null; maxHp: number | null } {
  if (combatHP) return { currentHp: combatHP.current_hp, maxHp: combatHP.max_hp };
  return { currentHp: sheet.hpCurrent, maxHp: sheet.hpMax };
}

/**
 * Adapts the live game contexts (campaign / character / combat) into the
 * presentational GameOverhaulViewModel consumed by the navy+gold side rails.
 */
export function useOverhaulViewModel(opts?: {
  chapterLabel?: string;
  sceneBlurb?: string;
  sessionId?: string;
  messages?: ChatMessage[];
}): GameOverhaulViewModel {
  const { state: campaignState } = useCampaign();
  const { state: characterState } = useCharacter();
  const { state: combatState } = useCombat();

  const campaign = campaignState?.campaign ?? null;
  const character = (characterState?.character ?? null) as Character | null;
  const encounter = combatState?.activeEncounter ?? null;
  const combatHP = useCombatHP(character?.id, encounter?.id ?? null);
  const sessionId = opts?.sessionId;
  const messageRevision = opts?.messages
    ? JSON.stringify(
        opts.messages.map((message) => [
          message.id ?? null,
          message.sequenceNumber ?? null,
          message.timestamp ?? null,
          message.text,
        ]),
      )
    : undefined;
  const { data: companionData, refetch: refetchCompanions } = useQuery<SessionCompanionsResponse>({
    queryKey: ['session-companions', sessionId ?? null],
    queryFn: ({ signal }) =>
      sessionId ? getSessionCompanions(sessionId, signal) : Promise.resolve({ companions: [] }),
    enabled: Boolean(sessionId),
    retry: false,
    staleTime: 5_000,
    refetchInterval: sessionId ? SESSION_COMPANION_POLL_INTERVAL_MS : false,
    refetchOnWindowFocus: false,
  });
  const previousMessageRevision = useRef<string | null>(null);

  useEffect(() => {
    if (!sessionId || messageRevision === undefined) return;

    const currentRevision = `${sessionId}:${messageRevision}`;
    if (previousMessageRevision.current === null) {
      previousMessageRevision.current = currentRevision;
      return;
    }
    if (previousMessageRevision.current === currentRevision) return;

    previousMessageRevision.current = currentRevision;
    void refetchCompanions();
  }, [messageRevision, refetchCompanions, sessionId]);

  const activeCompanions = companionData?.companions ?? EMPTY_COMPANIONS;

  return useMemo<GameOverhaulViewModel>(() => {
    // #261 remainder: the protagonist's live vital state. The server stamps vitalStateOf on
    // every encounter participant with each combat sync (socket + poll), while the sheet's
    // character — and its character_stats mirror — is loaded once per session. Without this
    // the Conditions panel keeps a stale "Unconscious (dying)" after death (Hark N2-037).
    // Read the way the server's vitalStateOf does — hit points plus the death-save counters,
    // never the isUnconscious flag: local optimistic HP updates don't maintain it, so a hero
    // dropped to 0 HP by one would briefly read "standing".
    const protagonistParticipant = character?.id
      ? (encounter?.participants ?? []).find(
          (p) => p.participantType === 'player' && p.characterId === character.id,
        )
      : undefined;
    const liveVitalState: SheetVitalState | undefined = !protagonistParticipant
      ? undefined
      : protagonistParticipant.isDead ||
          (protagonistParticipant.currentHitPoints <= 0 &&
            protagonistParticipant.deathSaves.failures >= 3)
        ? 'dead'
        : protagonistParticipant.isStable ||
            (protagonistParticipant.currentHitPoints <= 0 &&
              protagonistParticipant.deathSaves.successes >= 3)
          ? 'stabilized'
          : protagonistParticipant.currentHitPoints <= 0
            ? 'dying'
            : 'standing';
    const sheet = buildCharacterSheet(character, liveVitalState, encounter);

    const turn = summarizeCombatTurn(encounter);
    const combatants: CombatantVM[] = buildEncounterCombatants(encounter, turn);

    const heroHp = heroHitPoints(combatHP, sheet);
    const protagonist = character
      ? {
          characterId: character.id ?? 'self',
          member: {
            id: character.id ?? 'self',
            name: sheet.name,
            subtitle: [`Level ${sheet.level}`, character.class?.name].filter(Boolean).join(' '),
            currentHp: heroHp.currentHp,
            maxHp: heroHp.maxHp,
            avatarUrl: character.image_url ?? character.avatar_url,
          },
        }
      : null;
    const encounterPlayers = (encounter?.participants ?? []).filter(
      (participant): participant is typeof participant & { participantType: 'player' } =>
        participant.participantType === 'player',
    );
    const party = mergePartyMembers(protagonist, activeCompanions, encounterPlayers);

    return {
      scene: {
        title: (campaign?.name ?? 'Adventure').toUpperCase(),
        blurb: opts?.sceneBlurb ?? '',
      },
      campaign: {
        name: campaign?.name ?? 'Adventure',
        chapter: opts?.chapterLabel ?? FROZEN_CAMPAIGN_CHAPTER_LABEL,
        thumbnailUrl:
          (campaign as unknown as { background_image?: string })?.background_image ?? undefined,
        objective: campaign?.description ?? 'Your adventure awaits.',
        objectiveTasks: [],
        regionLabel: (campaign as unknown as { location?: string })?.location ?? undefined,
      },
      party,
      partyMax: 1 + MAX_SESSION_COMPANIONS,
      combat: {
        active: !!encounter,
        round: encounter?.currentRound ?? 1,
        actedCount: turn ? actedCount(turn) : undefined,
        combatants,
      },
      character: sheet,
      canLevelUp: !encounter && !isMilestoneCampaign(campaign?.rules_config),
    };
  }, [
    activeCompanions,
    campaign,
    character,
    combatHP,
    encounter,
    opts?.chapterLabel,
    opts?.sceneBlurb,
  ]);
}
