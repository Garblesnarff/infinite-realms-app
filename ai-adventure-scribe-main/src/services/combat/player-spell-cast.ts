import type { StructuredCombatAction } from '@/services/combat/combat-action-executor';

import { SessionExpiredError } from '@/infrastructure/api/rest-client';
import logger from '@/lib/logger';
import { proposeAuthoritativeSpell } from '@/services/combat/combat-attack-proposal';
import { resolvePlayerCombatSpell } from '@/services/combat/player-combat-spell';
import {
  requestPlayerAttackRoll,
  type PlayerAttackRollSpec,
} from '@/services/combat/player-roll-bridge';
import { askTargetSave, withSheetCastRoll } from '@/services/combat/sheet-cast-progress';
import { consumeHeldSaveCard } from '@/services/combat/sheet-cast-save-hold';

export interface PlayerSpellCastParams {
  /** When present, the popup's spell, bonus, and AC come from the engine's proposal (#2233). */
  encounterId?: string;
  action: StructuredCombatAction;
  actorLabel: string;
  participants?: Array<{ id: string; name?: string }>;
  /** The cast was pressed on the sheet, so the casting dock follows it (#2418). */
  fromSheetCast?: boolean;
  /** #1414: the player armed Inspiration for this roll — advantage from the player, not the rules. */
  inspirationArmed?: boolean;
}

export interface PlayerSpellCastResult {
  d20?: number;
  rollId?: string;
  /** Both d20 faces `[kept, dropped]` when the spell popup rolled two (#263 CB-028). */
  d20Rolls?: [number, number];
  autoRolled: boolean;
  movementOnly: boolean;
  /** The player cancelled on the target-saves card: nothing is sent to the engine. */
  cancelled?: boolean;
  /**
   * The bridge's 45 s timer fired while the prompt showed "Rolls for you in N s", so the
   * game rolls for the player (#566). The action-bar caller commits with no player die;
   * a dismissed or refused popup reports plain `autoRolled: true` and stops there.
   */
  timedOut?: boolean;
  /**
   * #1143: the engine refused the proposal (e.g. "Spell refused: Chill Touch: the Goblin is out
   * of its 120-foot reach — move closer and cast it again"). The action bar shows it instead of
   * a bare "could not be cast".
   */
  refusal?: string;
}

const labelFor = (
  id: string,
  participants: Array<{ id: string; name?: string }> | undefined,
): string => participants?.find((participant) => participant.id === id)?.name ?? id;

const LOGGED_REASON_MAX = 120;

/** A refusal reason is engine text; a plain Error may carry a URL or a response body (#2442). */
const reasonForLog = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error))
    .replace(/[{[].*$/s, '')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S*/gi, '[url]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, LOGGED_REASON_MAX);

/**
 * Opens the player-facing spell UI, then lets the engine resolve.
 *
 * Attack-roll cantrips get the same dice popup as a weapon. Save spells get a "target
 * saves" card with no player die. Magic Missile and unknown spells skip both — the
 * engine line (or refusal) is the result. The popup never invents a hit, save, or wound.
 */
export async function askPlayerForSpellCast(
  params: PlayerSpellCastParams,
): Promise<PlayerSpellCastResult> {
  const { encounterId, action, actorLabel, participants, fromSheetCast = false } = params;
  const spell = resolvePlayerCombatSpell(action.spell_id, action.spell_id);
  const targetId = action.target_ids[0];
  let targetLabel = targetId ? labelFor(targetId, participants) : 'the target';

  // An area has its own card, which names everybody in it (#2271).
  if (!spell || spell.areaOfEffect || ['auto-hit', 'heal', 'help', 'self'].includes(spell.kind)) {
    return { autoRolled: true, movementOnly: false };
  }

  // Several creatures at once (Bane) have no card: the player chose the row that names them all.
  if (spell.kind === 'save' && action.target_ids.length > 1) {
    return { autoRolled: true, movementOnly: false };
  }

  if (spell.kind === 'save') {
    // The sheet's Cast already showed this card before the DM was called (#2392).
    if (!consumeHeldSaveCard(spell.name, targetLabel)) {
      try {
        const answer = await askTargetSave(
          {
            actorLabel,
            targetLabel,
            spellName: spell.name,
            saveAbility: spell.saveAbility ?? 'DEX',
          },
          fromSheetCast,
        );
        if (answer === 'cancel') return { autoRolled: false, movementOnly: false, cancelled: true };
      } catch (error) {
        logger.warn('[SpellSave] target-save card failed; submitting the spell anyway', error);
      }
    }
    return { autoRolled: true, movementOnly: false };
  }

  // The engine names the spell and its numbers. Without a proposal the popup would have to
  // guess them, and a guessed "+0" is how #2233 showed a +5 caster the wrong roll; a refused or
  // failed proposal therefore opens no popup and lets the commit resolve or refuse by itself.
  let rollSpec: Omit<PlayerAttackRollSpec, 'actorLabel' | 'targetLabel'> = {
    weaponName: spell.name,
    attackBonus: 0,
    targetAc: 0,
    advantage: false,
    disadvantage: false,
  };
  if (encounterId && !targetId) {
    // No creature to propose against: any popup would show the guessed +0 / AC 0 described above.
    return { autoRolled: true, movementOnly: false };
  }
  if (encounterId && targetId) {
    try {
      const proposal = await proposeAuthoritativeSpell(encounterId, {
        type: 'spell',
        actorId: action.actor_id,
        targetIds: action.target_ids,
        ...(action.spell_id ? { spellId: action.spell_id } : {}),
        spellName: spell.name,
        ...(action.metamagic ? { metamagic: action.metamagic } : {}),
        ...(action.spell_option ? { spellOption: action.spell_option } : {}),
        ...(typeof action.slot_level === 'number' && action.slot_level >= 1
          ? { slotLevel: action.slot_level }
          : {}),
      });
      // The engine names the target it resolved; the DM's ref may be a catalog key such as
      // `srd:vitruvian-spider` that no participant label matches (#2303).
      if (proposal.targetLabel) targetLabel = proposal.targetLabel;
      rollSpec = {
        weaponName: proposal.spellName,
        bless: proposal.bless,
        attackBonus: proposal.attackBonus,
        targetAc: proposal.targetAc,
        // #1414 round 2 (B1): same as the weapon dialog — the proposal's advantage is
        // the rules' alone. The armed advantage lives in the popup's context, not here:
        // a failed spend disarms there, and a baked-in proposal advantage would survive
        // the disarm and roll two dice for free. The sources record Inspiration on the
        // request, but the edge label only renders for proposal advantage.
        advantage: proposal.advantage,
        disadvantage: proposal.disadvantage,
        advantageSources: [
          ...(proposal.advantageSources ?? []),
          ...(params.inspirationArmed === true ? ['Inspiration'] : []),
        ],
        disadvantageSources: proposal.disadvantageSources,
      };
    } catch (error) {
      if (error instanceof SessionExpiredError) throw error;
      // A silent engine roll here would look like a popup that never opened, so say why (no
      // player text: ids and the refusal reason only).
      logger.warn('[SpellAttack] proposal refused or failed; the engine resolves the cast', {
        actorId: action.actor_id,
        spellId: action.spell_id,
        reason: reasonForLog(error),
      });
      return {
        autoRolled: true,
        movementOnly: false,
        // By name, not instanceof: many suites mock the executor module without its classes.
        ...(error instanceof Error && error.name === 'CombatIntentRefusedError'
          ? { refusal: error.message }
          : {}),
      };
    }
  }

  try {
    const outcome = await withSheetCastRoll(fromSheetCast, () =>
      requestPlayerAttackRoll({
        kind: 'spell-attack',
        actorLabel,
        targetLabel,
        ...rollSpec,
      }),
    );
    if (outcome.d20 === null) {
      // The bridge's 45 s timer is the one auto-roll the popup promised ("Rolls for you in
      // N s"), so it reports `timedOut` and the engine rolls (#566). Every other null die
      // keeps the old shape.
      return {
        autoRolled: true,
        movementOnly: false,
        ...(outcome.timedOut === true ? { timedOut: true } : {}),
      };
    }
    return {
      d20: outcome.d20,
      d20Rolls: outcome.d20Rolls,
      autoRolled: false,
      movementOnly: false,
      ...(outcome.rollId ? { rollId: outcome.rollId } : {}),
    };
  } catch (error) {
    if (error instanceof SessionExpiredError) throw error;
    logger.warn('[SpellAttack] popup failed; the engine rolls this spell', error);
    return { autoRolled: true, movementOnly: false };
  }
}
