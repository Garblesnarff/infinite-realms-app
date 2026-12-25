import { ChevronDown } from 'lucide-react';
import React from 'react';

import { DivineSmiteChoice } from './DivineSmiteChoice';
import { facingName, rosterEntryForParticipant } from '../../../../../shared/engine-display-name';
import { slotOrdinal } from '../../../../../shared/slot-ordinal';
import { useMoveModeArmed } from '../tactical/map-move-mode';
import { useTacticalMapContext } from '../tactical/TacticalMapProvider';
import { nearestEnemyDistanceFeet, summarizeCombatTurn } from './overhaul/combat-turn-order';
import { useOverhaulViewModel } from './overhaul/useOverhaulViewModel';

import type { ChatMessage } from '@/types/game';

import { Badge } from '@/components/ui/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useCombat, useOptionalCombat } from '@/contexts/CombatContext';
import { resolveEquipmentById, resolveEquipmentByName } from '@/data/equipment/resolver';
import {
  fleeProvokerOf,
  useCombatLegalActions,
  type LegalAction,
} from '@/features/game-session/hooks/use-combat-legal-actions';
import { useEngineDeciding } from '@/features/game-session/hooks/use-engine-deciding';
import { cn } from '@/lib/utils';
import { SESSION_ENDED_MESSAGE } from '@/services/auth/TokenService';

/** The chat box's placeholder in combat (#90): the chat box stays available. */
export const COMBAT_CHAT_PLACEHOLDER =
  'Or describe what you do… e.g. “I feint high and cut at its legs”';

export interface ActionBarSpellInfo {
  range?: string;
  timing: 'action' | 'bonus action';
}

export interface CombatActionBarProps {
  /** The engine's legal actions for the player's turn (GET /v1/combat/:id/legal-actions). */
  actions: LegalAction[];
  /** False on an enemy's turn, while the engine decides a turn, or while the menu refreshes. */
  enabled: boolean;
  /** The character has spells: Cast shows. */
  hasSpells: boolean;
  raging?: boolean;
  /** Name for a participant id (targets). */
  nameOf: (participantId: string) => string;
  /** "{Weapon} · +{bonus}" for the default attack. */
  attackSub?: string;
  /** Why Attack is off on the player's own turn (#2133): the engine offers no attack now. */
  attackOffReason?: string;
  /** "{feet} ft" of movement left. */
  moveSub?: string;
  /** The map can show move mode (a map exists and movement remains). */
  canMove: boolean;
  /** Move mode is armed on the map (#1797): the button reads as pressed. */
  moveArmed?: boolean;
  /** The list is being re-read: its small attack arrow waits for the fresh list (#1797). */
  listRefreshing?: boolean;
  spellInfo: (action: LegalAction) => ActionBarSpellInfo | null;
  onAction: (action: LegalAction) => void;
  onMove: () => void;
}

/**
 * #1143: where each legal-action type the engine can return (getLegalCombatActions,
 * combat-intent-service.ts; attack from buildCombatWeaponOptions) shows on the bar. A type the
 * server adds must be placed here, or the coverage test fails — so no legal action drops
 * silently again.
 * - `button` / `cast`: its own control. `more`: the More menu (Flee and Yield are the way out
 *   of a fight the end guard holds open).
 * - `move`: the Move button opens the map in move mode instead of the planned approach step.
 * - `hidden`: owned elsewhere — the dying slot runs the death save (the hook filters it out).
 * Use item (#1147) rides the More menu: the engine resolves a healing consumable, so the
 * chip is back on the bar through `runAction`.
 */
export const LEGAL_ACTION_PLACEMENT = {
  attack: 'button',
  // #1362: a Smite is an attack chip with its slot level and dice.
  divine_smite: 'button',
  spell: 'cast',
  move: 'move',
  dodge: 'button',
  end_turn: 'button',
  dash: 'more',
  disengage: 'more',
  second_wind: 'more',
  /** #1635: Cunning Action, a Rogue's bonus action (Dash, Disengage or Hide); it rides More. */
  cunning_action: 'more',
  action_surge: 'more',
  divine_sense: 'more',
  /** #1638: Rage, a Barbarian's bonus action, sits with the other Fighter-style features. */
  rage: 'more',
  /** #1639: the off-hand attack, a bonus action; it rides More with the other bonus-action chips. */
  off_hand_attack: 'more',
  reckless_attack: 'more',
  // #1554: Lay on Hands is an Action, but its chips name a target and an amount, so they ride More.
  lay_on_hands: 'more',
  // #1414: Inspiration arms advantage on the next roll; it spends no Action, so it rides More
  // with the other non-action options.
  inspiration: 'more',
  use_item: 'more',
  // #1233: Flexible Casting is a bonus action with no Action cost, so it rides More.
  flexible_casting: 'more',
  // #1233: a Metamagic option is armed from More; the next spell cast carries it.
  metamagic: 'more',
  flee: 'more',
  yield: 'more',
  death_save: 'hidden',
  /** #1635: Grapple, Shove and Hide chips ride More. */
  check: 'more',
} as const satisfies Partial<
  Record<LegalAction['type'], 'button' | 'cast' | 'move' | 'more' | 'hidden'>
>;

/** Why a sheet spell is greyed in the Cast menu (#1171). */
export const NARRATED_CAST_REASON = 'Not in this menu yet. Describe it in chat.';
export const ENGINE_ONLY_ACTION_REASON = 'Reload to use this';

const isMoreAction = (action: LegalAction): boolean => {
  const placement = (LEGAL_ACTION_PLACEMENT as Partial<Record<LegalAction['type'], string>>)[
    action.type
  ];
  // Unknown types are retained in More so an old tab can explain how to recover without
  // accidentally sending an engine-only action label as chat text.
  return placement === 'more' || placement === undefined;
};

const isEngineOnlyAction = (action: LegalAction): boolean =>
  !Object.prototype.hasOwnProperty.call(LEGAL_ACTION_PLACEMENT, action.type);

const buttonBase =
  'ir-action-card inline-flex min-h-11 items-center gap-2 rounded-lg border border-[color:var(--ir-control-border)] bg-white/[0.03] px-3.5 text-sm font-semibold max-[699px]:flex-1 max-[699px]:basis-[calc(33%-8px)] max-[699px]:justify-center';
const primary = 'border-infinite-gold text-infinite-gold bg-infinite-gold/10';
const disabledClass = 'opacity-45';
const subClass = 'text-xs text-muted-foreground max-[699px]:hidden';

/** One choice per action × target, so a fight with two targets lists both. */
function choicesFor(actions: LegalAction[]): LegalAction[] {
  return actions.flatMap((action) =>
    action.targetIds && action.targetIds.length > 1
      ? action.targetIds.map((targetId) => ({ ...action, targetIds: [targetId] }))
      : [action],
  );
}

type BarButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  isPrimary?: boolean;
  sub?: string;
  /** Why the button is off (#2133). Unlike `sub` it shows on a phone too, and is not dimmed. */
  offReason?: string;
};

const BarButton: React.FC<BarButtonProps> = React.forwardRef<HTMLButtonElement, BarButtonProps>(
  ({ isPrimary, sub, offReason, className, disabled, children, ...rest }, ref) => (
    <button
      ref={ref}
      type="button"
      disabled={disabled}
      className={cn(
        buttonBase,
        isPrimary && primary,
        disabled && !offReason && disabledClass,
        offReason && 'max-[699px]:flex-col max-[699px]:gap-0.5 max-[699px]:leading-none',
        className,
      )}
      {...rest}
    >
      <span className={offReason && disabledClass}>{children}</span>
      {offReason ? (
        <span className="text-xs text-foreground max-[699px]:text-[11px] max-[699px]:leading-none min-[700px]:whitespace-nowrap">
          {offReason}
        </span>
      ) : (
        sub && <span className={subClass}>{sub}</span>
      )}
    </button>
  ),
);
BarButton.displayName = 'BarButton';

/**
 * #90: the one place to act in combat. Every button sends an existing authoritative intent
 * through the same legal-action pipeline the DM option buttons used; nothing here adds a rule.
 */
/** #1670: a Lay on Hands heal the engine offered with a cap (`maxAmount`), not a cure. */
function isLayOnHandsHeal(action: LegalAction): boolean {
  return (
    action.type === 'lay_on_hands' &&
    action.cure === undefined &&
    action.maxAmount !== undefined &&
    action.targetId !== undefined
  );
}

/**
 * #1670: Lay on Hands heal with a chosen amount. It opens at the engine's default (the smaller of
 * "to full" and the pool) and moves between 1 and the engine's cap. The - and + items keep the menu
 * open; Heal sends the chosen amount, and the engine checks it against the pool and the missing HP.
 */
const LayOnHandsStepper: React.FC<{
  action: LegalAction;
  onHeal: (action: LegalAction) => void;
}> = ({ action, onHeal }) => {
  const max = Math.max(1, action.maxAmount ?? 1);
  const [amount, setAmount] = React.useState(() =>
    Math.min(max, Math.max(1, action.amount ?? max)),
  );
  const who = action.label.replace(/^Lay on Hands — heal /, '').replace(/ \d+ HP$/, '');
  return (
    <>
      <DropdownMenuLabel>{`Points to spend: ${amount} of up to ${max}`}</DropdownMenuLabel>
      <DropdownMenuItem
        disabled={amount <= 1}
        onSelect={(event) => {
          event.preventDefault();
          setAmount((current) => Math.max(1, current - 1));
        }}
      >
        Fewer points (-1)
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={amount >= max}
        onSelect={(event) => {
          event.preventDefault();
          setAmount((current) => Math.min(max, current + 1));
        }}
      >
        More points (+1)
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => onHeal({ ...action, amount })}>
        {`Lay on Hands — heal ${who} ${amount} HP`}
      </DropdownMenuItem>
    </>
  );
};

export const CombatActionBar: React.FC<CombatActionBarProps> = ({
  actions,
  enabled,
  hasSpells,
  raging,
  nameOf,
  attackSub,
  attackOffReason,
  moveSub,
  canMove,
  moveArmed = false,
  listRefreshing = false,
  spellInfo,
  onAction,
  onMove,
}) => {
  // The primary Attack is the first attack in server order, so a Smite chip (listed after the
  // plain attack for the same weapon) never becomes the default.
  const attacks = choicesFor(
    actions.filter((action) => action.type === 'attack' || action.type === 'divine_smite'),
  );
  const spells = choicesFor(
    actions.filter((action) => action.type === 'spell' && !action.narrated),
  );
  const narratedCasts = actions.filter((action) => action.type === 'spell' && action.narrated);
  const dodge = actions.find((action) => action.type === 'dodge');
  const endTurn = actions.find((action) => action.type === 'end_turn');
  // Server order: dash, disengage, second wind, action surge, flee, yield.
  const more = actions.filter(isMoreAction);
  const withTarget = (action: LegalAction): string =>
    action.targetIds?.[0] ? `${action.label} → ${nameOf(action.targetIds[0])}` : action.label;
  const attackOn = enabled && attacks.length > 0;
  const castOn = enabled && (spells.length > 0 || narratedCasts.length > 0);

  const [pendingFlee, setPendingFlee] = React.useState<LegalAction | null>(null);
  React.useEffect(() => {
    if (!enabled) setPendingFlee(null);
  }, [enabled]);

  return (
    <div
      role="toolbar"
      aria-label="Your actions"
      data-testid="combat-action-bar"
      className="flex flex-wrap items-center gap-2 px-3 pt-2 max-[699px]:gap-1.5 max-[699px]:pb-1 max-[699px]:pt-1 min-[700px]:[body.ir-table-look_&]:flex-nowrap min-[700px]:[body.ir-table-look_&]:overflow-x-auto"
    >
      {raging && <Badge variant="outline">Raging</Badge>}
      <BarButton
        isPrimary
        sub={attackSub}
        offReason={attackOn ? undefined : attackOffReason}
        disabled={!attackOn}
        onClick={() => attacks[0] && onAction(attacks[0])}
      >
        Attack
      </BarButton>
      {attacks.length > 1 && !listRefreshing && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild disabled={!attackOn}>
            <BarButton
              aria-label="Other weapons and targets"
              disabled={!attackOn}
              className="max-[699px]:basis-auto max-[699px]:flex-none"
            >
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            </BarButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {attacks.map((action, index) => (
              <DropdownMenuItem key={`${action.label}-${index}`} onSelect={() => onAction(action)}>
                {withTarget(action)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {hasSpells && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild disabled={!castOn}>
            <BarButton disabled={!castOn}>Cast</BarButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {spells.map((action, index) => {
              const info = spellInfo(action);
              return (
                <DropdownMenuItem
                  key={`${action.label}-${index}`}
                  onSelect={() => onAction(action)}
                  className="flex flex-col items-start"
                >
                  <span>{withTarget(action)}</span>
                  {(info || action.slotLevel) && (
                    <span className="text-xs text-muted-foreground">
                      {[
                        info?.range,
                        info?.timing,
                        action.slotLevel ? `${slotOrdinal(action.slotLevel)}-level slot` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  )}
                </DropdownMenuItem>
              );
            })}
            {narratedCasts.map((action, index) => (
              <DropdownMenuItem
                key={`narrated-${index}-${action.spellId ?? action.label}`}
                disabled
                className="flex flex-col items-start opacity-45"
              >
                <span>{action.label}</span>
                <span className="text-xs text-muted-foreground">
                  {action.refusal ?? NARRATED_CAST_REASON}
                </span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <BarButton
        sub={moveSub}
        disabled={!enabled || !canMove}
        onClick={onMove}
        aria-pressed={moveArmed}
        className={cn(moveArmed && 'border-infinite-gold text-infinite-gold')}
      >
        Move
      </BarButton>
      <BarButton disabled={!enabled || !dodge} onClick={() => dodge && onAction(dodge)}>
        Dodge
      </BarButton>
      {more.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild disabled={!enabled}>
            <BarButton disabled={!enabled}>More</BarButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {more.map((action, index) =>
              isLayOnHandsHeal(action) ? (
                <LayOnHandsStepper
                  key={`${action.type}-${index}`}
                  action={action}
                  onHeal={onAction}
                />
              ) : (
                <DropdownMenuItem
                  key={`${action.type}-${index}`}
                  disabled={isEngineOnlyAction(action)}
                  onSelect={() => {
                    if (isEngineOnlyAction(action)) return;
                    if (action.type === 'flee' && fleeProvokerOf(action.label)) {
                      setPendingFlee(action);
                    } else {
                      onAction(action);
                    }
                  }}
                >
                  {isEngineOnlyAction(action) ? ENGINE_ONLY_ACTION_REASON : action.label}
                </DropdownMenuItem>
              ),
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <BarButton
        disabled={!enabled || !endTurn}
        onClick={() => endTurn && onAction(endTurn)}
        className="min-[700px]:ml-auto"
      >
        End turn
      </BarButton>
      {pendingFlee && (
        <div
          role="group"
          aria-label="Confirm flee"
          data-testid="combat-flee-confirm"
          className="flex w-full flex-wrap items-center gap-2 text-sm"
        >
          <span>Flee? {fleeProvokerOf(pendingFlee.label)} gets one attack as you turn.</span>
          <BarButton
            disabled={!enabled}
            onClick={() => {
              const a = pendingFlee;
              setPendingFlee(null);
              onAction(a);
            }}
          >
            Flee anyway
          </BarButton>
          <BarButton onClick={() => setPendingFlee(null)}>Stay</BarButton>
        </div>
      )}
    </div>
  );
};

/** The name of whoever holds the turn when it is not the player's, else null. */
export function useEnemyTurnName(): string | null {
  const state = useOptionalCombat()?.state;
  const encounter = state?.isInCombat ? state.activeEncounter : null;
  const summary = React.useMemo(() => summarizeCombatTurn(encounter), [encounter]);
  const now = summary?.actors.find((actor) => actor.state === 'now');
  return now && !now.isPlayer ? now.name : null;
}

/** The chat box placeholder while an encounter is active (#90). */
export function useCombatChatPlaceholder(): string | undefined {
  // Optional: the game column renders without the combat provider in some harnesses (#2517).
  const inCombat = useOptionalCombat()?.state.isInCombat === true;
  const enemy = useEnemyTurnName();
  if (!inCombat) return undefined;
  return enemy ? `Wait — it is ${enemy}'s turn` : COMBAT_CHAT_PLACEHOLDER;
}

const normalizeName = (value: string): string => value.trim().toLowerCase();

/** The weapon the server's "Attack with {weapon}" label names (combat-weapon-options.ts). */
const weaponNameFromLabel = (label: string): string =>
  label.replace(/^(Equip and attack|Attack) with /, '').replace(/ \(move closer first\)$/, '');

/** The sheet lists six weapons at most (useOverhaulViewModel), so a full list can hide a bow. */
const SHEET_WEAPON_LIMIT = 6;

/** True when every weapon the hero carries is known to strike at 5 ft only (#2133). */
function hasOnlyCloseWeapons(attacks: ReadonlyArray<{ id: string }>): boolean {
  return (
    attacks.length > 0 &&
    attacks.length < SHEET_WEAPON_LIMIT &&
    attacks.every(({ id }) => {
      const weapon = resolveEquipmentById(id) ?? resolveEquipmentByName(id);
      return weapon?.range?.normal === 5 && !weapon.range.long && !weapon.weaponProperties?.reach;
    })
  );
}

/**
 * The live bar: legal actions from the engine, the sheet's attacks / spells / pack for the sub
 * labels and menus, the map for movement.
 */
type CombatActionBarLiveProps = {
  /** The message handler's `isProcessing`: the turn is being answered, engine and DM included. */
  turnInFlight: boolean;
  onSendMessage: (message: ChatMessage) => Promise<void>;
  onSendText: (text: string) => Promise<void>;
  /** #2133: an action here ended the fight; the DM tells the end. */
  onFightEnded?: (endLine: string) => void;
  /** The player pressed an action. It adds no line of theirs, so the story is told here (#2132). */
  onAct?: () => void;
  onMove: () => void;
};

export const CombatActionBarLive: React.FC<CombatActionBarLiveProps> = (props) => {
  // Out of combat (or with no combat provider mounted) there is no bar and no legal-action fetch.
  if (useOptionalCombat()?.state.isInCombat !== true) return null;
  return <CombatActionBarInCombat {...props} />;
};

const CombatActionBarInCombat: React.FC<CombatActionBarLiveProps> = ({
  turnInFlight,
  onSendMessage,
  onSendText,
  onFightEnded,
  onAct,
  onMove,
}) => {
  const { state } = useCombat();
  const encounter = state.isInCombat ? state.activeEncounter : null;
  const engineDeciding = useEngineDeciding(turnInFlight);
  const {
    actions,
    isPlayerTurn,
    isRefreshing,
    error,
    loadFailed,
    sessionEnded,
    retryLoad,
    runAction,
    smiteChoice,
    chooseSmite,
  } = useCombatLegalActions({
    enabled: Boolean(encounter),
    onSendMessage,
    onSendText,
    onFightEnded,
    turnInFlight,
  });
  const vm = useOverhaulViewModel();
  const map = useTacticalMapContext()?.map ?? null;
  const [running, setRunning] = React.useState(false);

  const roster = React.useMemo(
    () => (encounter?.participants ?? []).map(rosterEntryForParticipant),
    [encounter?.participants],
  );
  const moveArmed = useMoveModeArmed();
  const nameOf = React.useCallback(
    (participantId: string) => facingName(undefined, participantId, roster),
    [roster],
  );
  if (!encounter) return null;

  const character = vm.character;
  const allSpells = [...character.spells.cantrips, ...character.spells.known];
  const hasSpells = Boolean(character.spellcasting) && allSpells.length > 0;
  const defaultAttack = actions.find((action) => action.type === 'attack');
  const attackVm = defaultAttack
    ? character.attacks.find(
        (attack) =>
          attack.id === defaultAttack.weaponId ||
          normalizeName(attack.name) === normalizeName(weaponNameFromLabel(defaultAttack.label)),
      )
    : undefined;
  const attackSub = attackVm ? `${attackVm.name} · ${attackVm.bonus}` : undefined;
  const mapActor = map?.entities.find(
    (entity) => entity.id === encounter.currentTurnParticipantId && entity.type === 'pc',
  );
  // #153: the Move hint is the distance to the nearest foe, not the movement budget (the Move
  // button and canMove still read movementRemaining).
  const nearest = mapActor ? nearestEnemyDistanceFeet(encounter, map?.entities ?? []) : null;
  const moveSub = nearest ? `${nearest.feet} ft to ${nearest.name}` : undefined;
  // #2133: the engine leaves Attack out of the list without a reason, so the bar names it: the
  // spent Action from the combat state, else distance, but only where distance must be the cause.
  // With a bow or a thrown axe it can be a wall or total cover, so the line stays general.
  const actionSpent = encounter.participants.some(
    (participant) =>
      participant.id === encounter.currentTurnParticipantId &&
      participant.actionTaken === true &&
      // #2236: with an attack left (Extra Attack), the action is not the reason.
      !participant.attackSwingsRemaining,
  );
  const listReady = actions.length > 0 && !isRefreshing;
  const attackOffReason =
    !isPlayerTurn || engineDeciding || smiteChoice || defaultAttack || !listReady
      ? undefined
      : actionSpent
        ? 'Action used'
        : nearest && nearest.feet > 5 && hasOnlyCloseWeapons(character.attacks)
          ? 'No foe in reach'
          : 'No target now';
  const spellInfo = (action: LegalAction): ActionBarSpellInfo | null => {
    const spell = allSpells.find(
      (candidate) => candidate.id === action.spellId || `Cast ${candidate.name}` === action.label,
    );
    if (!spell) return null;
    return {
      range: spell.range,
      timing: spell.castingTime?.toLowerCase().includes('bonus action') ? 'bonus action' : 'action',
    };
  };
  const run = (work: () => Promise<void>): void => {
    if (running) return;
    setRunning(true);
    onAct?.();
    void work().finally(() => setRunning(false));
  };

  return (
    <>
      {error && (
        <p role="alert" className="px-3 pt-2 text-sm text-destructive">
          {error}
        </p>
      )}
      {sessionEnded && (
        <p role="alert" className="px-3 pt-2 text-sm text-destructive">
          {SESSION_ENDED_MESSAGE}
        </p>
      )}
      {loadFailed && !sessionEnded && (
        <p role="alert" className="px-3 pt-2 text-sm text-destructive">
          Could not load actions —{' '}
          <button
            type="button"
            className="underline underline-offset-2"
            onClick={() => void retryLoad()}
          >
            retry
          </button>
        </p>
      )}
      {smiteChoice && (
        <DivineSmiteChoice
          slotLevels={smiteChoice.slotLevels}
          disabled={!isPlayerTurn || engineDeciding || running}
          onChoose={(slotLevel) => run(() => chooseSmite(slotLevel))}
        />
      )}
      <CombatActionBar
        actions={smiteChoice ? actions.filter((action) => action.type === 'end_turn') : actions}
        enabled={isPlayerTurn && !engineDeciding && !isRefreshing && !running}
        hasSpells={hasSpells}
        raging={encounter.participants.some(
          (participant) => participant.participantType === 'player' && participant.raging,
        )}
        nameOf={nameOf}
        attackSub={attackSub}
        attackOffReason={attackOffReason}
        moveSub={moveSub}
        canMove={!smiteChoice && Boolean(mapActor && mapActor.movementRemaining > 0)}
        moveArmed={moveArmed}
        listRefreshing={isRefreshing}
        spellInfo={spellInfo}
        onAction={(action) => run(() => runAction(action, { exitConfirmed: true }))}
        onMove={onMove}
      />
    </>
  );
};
