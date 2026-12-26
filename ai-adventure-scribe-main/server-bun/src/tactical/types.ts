/** Server-authoritative tactical map primitives. One cell is always five feet. */
export type TerrainType =
  | 'floor'
  | 'wall'
  | 'door_closed'
  | 'door_open'
  | 'difficult'
  | 'water'
  | 'pit'
  | 'obscured';
export type EntitySize = 'tiny' | 'small' | 'medium' | 'large' | 'huge' | 'gargantuan';
export type TacticalEntityType = 'pc' | 'npc' | 'monster' | 'object';

export interface Cell {
  terrain: TerrainType;
  blocksMovement: boolean;
  blocksSight: boolean;
  cover: 0 | 1 | 2 | 3;
  elevation: number;
  decoration?: string;
}

/**
 * `id` deliberately remains a string: it is a CombatParticipant.id in CM-2, and it never
 * leaves the server. `slug` is the stable LLM-facing name assigned at placement; it is what
 * the ASCII map legend, the tactical digest, and every DM map action speak in.
 */
export interface MapEntity {
  id: string;
  slug?: string;
  x: number;
  y: number;
  size: EntitySize;
  type: TacticalEntityType;
  speedFeet: number;
  movementRemaining: number;
  name?: string;
  /** Player-facing name when it differs from `name` (bestiary heading, #2398); an alias for resolution. */
  displayName?: string;
  /**
   * False for a dead creature. `markDeadOnBoard` sets it from the participant row each time the
   * board is read, so the stored value of a combatant is never the answer (#2253).
   */
  isLiving?: boolean;
}

export interface TacticalMap {
  id: string;
  sessionId: string;
  width: number;
  height: number;
  cells: Cell[][];
  entities: MapEntity[];
  round: number;
  sceneDescription: string;
  /** Ground that a live spell changes (Entangle). The spell takes it away again (#2271). */
  spellGround?: Array<{ effectId: string; name: string; cells: Point[] }>;
  /**
   * Participants the generator could not fit anywhere on the board (#2016). The fight-entry
   * transcript names them, so the player is told rather than meeting a creature with no token.
   */
  unseatedEntityIds?: string[];
  /** One-shot correction fact consumed by the next DM tactical-context request. */
  pendingDmCorrection?: string;
  /**
   * Things the engine did on the DM's behalf that it must narrate accurately — an attacker
   * that walked but could not reach, most of all. Consumed by the next context request.
   */
  pendingDmFacts?: string[];
  /** Resolved player spells in the most recently recorded combat turn. */
  resolvedPlayerSpells?: Array<{
    actorId: string;
    spellId: string;
    targetIds: string[];
    round: number;
    turnOrder: number;
  }>;
  /**
   * Creatures whose action a won parley holds, and the round it holds it for (#2420). The NPC
   * runner reads it on the creature's turn; a hold from an earlier round no longer matches.
   */
  parleyHolds?: Array<{ participantId: string; round: number }>;
  /**
   * Melee approaches that already resolved as unreachable this turn (#1802). A second
   * proposal for the same actor and target reuses that resolution instead of moving
   * again and appending a second DM fact. The commit phase does not READ it: a
   * commit re-runs the normal approach, so a commit after a movement-only proposal
   * still moves with the remaining movement and records a second fact. The commit's
   * own resolution still RECORDS a marker, like any unreachable resolution — so a
   * propose after that commit reuses the commit's resolution instead of moving a
   * third time. That is the design (the commit is a resolution for the pair), not
   * a leak, and the commit test pins it. Markers carry no round:
   * the map's own `round` field is set once at generation and never advances, so it
   * cannot scope a turn, and the encounter's `currentRound` lives behind a lookup no
   * caller of this field owns. The turn boundary is the expiry instead: the actor's
   * markers are cleared when their next turn starts (`resetTacticalMovementForTurn`)
   * and when they gain fresh movement (`grantTacticalDash`), which is also what
   * restores their movement. `movedFeet` is what the first resolution spent: a
   * resolution that spent nothing (the engine refused the move, or there was nowhere
   * to go) does not block a re-plan once the board changes, because there is nothing
   * to double-spend. A move of either side voids a marker sooner (round 1): any
   * applied map move, forced move, removal or placement clears markers naming that
   * entity (`dispatchMapAction`) — a stale marker must never answer "could not
   * reach" after the board changed. The marker check itself runs only in the
   * propose phase; the commit re-runs the normal approach.
   */
  resolvedUnreachableApproaches?: Array<{ actorId: string; targetId: string; movedFeet: number }>;
  /**
   * Structured sibling of `pendingDmFacts`: the discrete actions the engine resolved this
   * turn (kind, actor, target, hit/miss), recorded alongside their narration sentence.
   * The narration contract is built from these, and the client post-check validates the
   * DM's prose against them. Recorded for #2236 after run M4's invented Dash and run 10's
   * "flurry of strikes" for a single attack roll: free-text facts cannot be validated
   * deterministically, so the contract needs a typed channel of its own.
   */
  pendingDmFactActions?: DmFactAction[];
  /**
   * How many consecutive DM contexts have been built with nothing for the engine to report.
   * Zero means something resolved last turn. It climbs only while combat is active and the
   * board is standing still, which is the measurable form of "the DM is narrating attacks that
   * never reach the engine" — the run 9 failure, counted rather than inferred.
   */
  dmSilentTurns?: number;
  /**
   * The one-shot batch currently out for delivery (#849, audit F19). The context GET used to
   * delete `pendingDmFacts`/`pendingDmFactActions`/`pendingDmCorrection` inside its read
   * transaction, so a response lost on the wire — or a narration that never happened — took
   * the facts with it. The GET now moves the batch here under a delivery token instead: a
   * retry inside the TTL returns the same batch under the same token, and the batch is
   * deleted only when a generate call echoes the token back (delivery confirmed) or when
   * the TTL lapses, at which point facts from an earlier round would corrupt the narration.
   */
  pendingDmDelivery?: TacticalDelivery;
}

/** One batch of one-shot DM facts out for delivery (#849). See `TacticalMap.pendingDmDelivery`. */
export interface TacticalDelivery {
  /** The token the client's next generate call echoes to confirm delivery. */
  token: string;
  facts: string[];
  actions: DmFactAction[];
  correction: string | null;
  /** Epoch ms the batch was first read. */
  issuedAt: number;
  /** Epoch ms at which an unconfirmed batch is dropped as stale. */
  expiresAt: number;
}

/**
 * One discrete engine-resolved action, recorded for the narration contract (#2236).
 * The narration may describe exactly these actions and no others; the client post-check
 * rejects prose that names an action type absent from this list, denies the player's turn
 * when the contract says it is theirs, or uses success language for a miss.
 */
export interface DmFactAction {
  kind:
    | 'attack'
    | 'spell'
    | 'move'
    | 'dash'
    | 'dodge'
    | 'disengage'
    | 'death_save'
    | 'second_wind'
    | 'action_surge'
    | 'divine_sense'
    | 'use_item'
    | 'flexible_casting'
    | 'lay_on_hands'
    | 'shove'
    | 'grapple'
    | 'escape'
    | 'hide'
    | 'search'
    | 'persuade'
    | 'intimidate';
  /** Engine slug of the actor (the tactical digest id). */
  actorSlug: string;
  actorIsPlayer: boolean;
  /** Engine slug of the target, when the action has one. */
  targetSlug?: string;
  /**
   * Whether the action succeeded, for actions the engine rolls or saves against.
   * Undefined for actions with no success/failure outcome (dash, dodge, disengage, move).
   */
  hit?: boolean;
  /** An ability check only: the outcome in words, e.g. "success, Goblin is prone" (#2236). */
  result?: string;
  timestamp: number;
}

export type Point = { x: number; y: number };
export type AoEShape = 'sphere' | 'cone' | 'line' | 'cube';
export interface AoEParams {
  radiusFeet?: number;
  lengthFeet?: number;
  widthFeet?: number;
  sizeFeet?: number;
  /** Compass/vector direction, e.g. {x: 1, y: -1}; required by cone and line. */
  direction?: Point;
  /** Determines the `friendly` result; normally the casting entity. */
  sourceEntityId?: string;
}
export interface AoETarget {
  id: string;
  friendly: boolean;
}
export interface PathResult {
  path: Point[];
  costFeet: number;
}
export type MoveRefusal = {
  success: false;
  reason: 'blocked' | 'insufficient_movement';
  needsFeet: number;
  hasFeet: number;
};
export type MoveResult = { success: true; path: Point[]; remainingFeet: number } | MoveRefusal;

export type SceneEnvironment =
  | 'dungeon_room'
  | 'cave'
  | 'tavern'
  | 'forest_clearing'
  | 'road'
  | 'ruins'
  | 'ship_deck'
  | 'open_field'
  | 'corridor';
export type SceneSize = 'small' | 'medium' | 'large';
export type EnemyPlacement = 'ambush' | 'guarding' | 'formation';
export interface SceneSpec {
  id?: string;
  sessionId?: string;
  environment: SceneEnvironment;
  size?: SceneSize;
  sceneDescription?: string;
  seed?: number;
  pcEntities?: MapEntity[];
  enemyEntities?: MapEntity[];
  enemyPlacement?: EnemyPlacement;
}
