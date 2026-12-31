import React, { useEffect, useId, useMemo } from 'react';

import { nameTakesNoArticle } from '../../../shared/creature-name-kind';

import type { PendingCombatEntryConfirmation } from '@/hooks/combat/use-combat-entry-confirmation-host';
import type { CombatEntryConfirmationSpec } from '@/services/combat/combat-entry-confirmation-bridge';
import type { RollRequest } from '@/types/roll-request';

import { DiceRollRequest } from '@/components/game/DiceRollRequest';
import { Button } from '@/components/ui/button';
import { RollTray } from '@/features/game-session/components/game/game-content/roll-tray-slot';
import logger from '@/lib/logger';
import { cn } from '@/lib/utils';

/** Brown ink on the Table look's parchment, as in the roll prompt. */
const INK = '[body.ir-table-look_&]:!text-[#2a1a0c]';

interface CombatEntryConfirmationProps {
  confirmation: PendingCombatEntryConfirmation | null;
}

/**
 * The entry card's title names the declared action (#86), not a generic
 * "Strike": a named spell casts, a weapon/unarmed declaration attacks,
 * anything else fights. The target is the declared target (or the first
 * roster name when none was declared) plus "and N more" for the rest;
 * with no names at all the card falls back to "the opposing side" (#2532).
 * Display names only — no slugs. A proper name (person) takes no article
 * ("Attack Odile Vantrell?"); a creature kind keeps it ("Attack the goblin?"
 * / "Attack the Owlbear?"). The rule is in shared/creature-name-kind.ts and
 * reads the roster's monster id when the server sent one.
 */
function entryTitle(spec: CombatEntryConfirmationSpec): string {
  const declaredTargets = spec.declaredTargets ?? [];
  const primary = declaredTargets.length ? declaredTargets[0] : spec.combatantLabels[0];
  const extra = declaredTargets.length
    ? (spec.otherCombatants ?? []).length
    : Math.max(0, spec.combatantLabels.length - 1);
  const monsterId = primary ? spec.combatantMonsterIds?.[primary] : undefined;
  const needsArticle =
    primary && !/^the /i.test(primary) && !nameTakesNoArticle(primary, monsterId);
  const targetPhrase = primary
    ? `${needsArticle ? 'the ' : ''}${primary}${extra > 0 ? ` and ${extra} more` : ''}`
    : 'the opposing side';
  if (spec.attackSource === 'spell') {
    // A spell without a name has no ticket form ("Cast {Spell} at the …?");
    // "Cast a spell" keeps the verb and stays grammatical. No current
    // builder produces a nameless spell; this is a defensive fallback.
    return spec.spellName
      ? `Cast ${spec.spellName} at ${targetPhrase}?`
      : `Cast a spell at ${targetPhrase}?`;
  }
  if (spec.attackSource === 'weapon' || spec.attackSource === 'unarmed') {
    return `Attack ${targetPhrase}?`;
  }
  return `Fight ${targetPhrase}?`;
}

const requestKeys = new WeakMap<CombatEntryConfirmationSpec, number>();
let lastRequestKey = 0;
function requestKey(spec: CombatEntryConfirmationSpec): number {
  const key = requestKeys.get(spec) ?? (lastRequestKey += 1);
  requestKeys.set(spec, key);
  return key;
}

/** Confirms or declines entry before the explicit seating endpoint is called. */
export const CombatEntryConfirmation: React.FC<CombatEntryConfirmationProps> = ({
  confirmation,
}) => {
  const pendingSpec = confirmation?.spec;
  const titleId = useId();

  useEffect(() => {
    if (!pendingSpec) return;
    logger.info('[CombatEntry] confirmation popup mounted', {
      actorLabel: pendingSpec.actorLabel,
      // Copies: the picker passes one array as both labels and choices, and the logger prints a
      // value it has already seen as "[Circular]" (#2445).
      combatantLabels: [...pendingSpec.combatantLabels],
      declaredTargets: [...(pendingSpec.declaredTargets ?? [])],
      otherCombatants: [...(pendingSpec.otherCombatants ?? [])],
      targetChoices: [...(pendingSpec.targetChoices ?? [])],
    });
  }, [pendingSpec]);

  // #160: the initiative die is thrown on this card, so the yes and the roll are one step. The
  // roll prompt puts the focus on its Roll button once for each card (#86).
  const initiativeRequest = useMemo<RollRequest | null>(() => {
    if (!pendingSpec) return null;
    const { actorLabel, initiativeModifier } = pendingSpec;
    const bonus = initiativeModifier
      ? `${initiativeModifier > 0 ? '+' : '-'}${Math.abs(initiativeModifier)}`
      : '';
    return {
      type: 'initiative',
      formula: `1d20${bonus}`,
      purpose: `Initiative for ${actorLabel}`,
      engineOwned: true,
    };
  }, [pendingSpec]);

  // Escape declines (#86). Skipped when another handler already consumed
  // the key (e.g. ChatInput closing dice suggestions with preventDefault
  // while the composer stays live under #400) so one press is not two
  // actions at once.
  useEffect(() => {
    if (!confirmation) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      // A die in the air has answered the card. A held key that closed the number entry says no
      // more than that.
      if (event.defaultPrevented || event.repeat || confirmation.rolling) return;
      if (event.key === 'Escape') confirmation.decline();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [confirmation]);

  if (!confirmation) return null;

  if (typeof document === 'undefined') return null;

  const { spec } = confirmation;
  const targetChoices = spec.targetChoices ?? [];
  const isChoice = targetChoices.length > 0;
  const otherCombatants = spec.otherCombatants ?? [];
  // The title names only the first target plus "and N more", so the rest
  // must be named somewhere: declared entries list them in otherCombatants,
  // but a fallback roster names nobody — there the rest of the roster is
  // the "more" (#86). Choice cards never show this line (enforced here,
  // not just builder-dependent): their labels are the choices, not a roster.
  const displayOthers = isChoice
    ? []
    : !(spec.declaredTargets ?? []).length
      ? spec.combatantLabels.slice(1)
      : otherCombatants;

  const resolve = (event: React.MouseEvent<HTMLButtonElement>): void => {
    const { action, target } = event.currentTarget.dataset;
    const confirmed = action === 'confirm';
    logger.info('[CombatEntry] confirmation popup resolved', {
      actorLabel: spec.actorLabel,
      confirmed,
      action,
    });
    if (confirmed) confirmation.confirm(target);
    else confirmation.decline();
  };

  // The engine adds the bonus, so it gets the face of the die. A typed number is the face.
  const handleInitiative = (total: number, details?: { naturalRoll?: number }): boolean => {
    if (!confirmation.rolling) confirmation.throwInitiative();
    confirmation.landInitiative(details?.naturalRoll ?? total);
    return true;
  };

  return (
    <RollTray>
      <div
        className={cn('w-full py-2', isChoice ? 'px-4' : 'px-2')}
        data-testid="combat-entry-confirmation-overlay"
      >
        <section
          className={cn(
            'w-full rounded-xl border-2 border-infinite-gold bg-card shadow-2xl',
            // The roll prompt writes in ink on the Table look, so its card is parchment there.
            isChoice ? 'p-4' : 'ir-parchment p-3',
          )}
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
        >
          {isChoice ? (
            <p id={titleId} className="font-semibold text-card-foreground">
              {spec.activeCombat ? 'Choose a spell target' : 'Combat is about to begin'}
            </p>
          ) : (
            <>
              <p
                className={cn(
                  'ir-text-min font-semibold uppercase tracking-[.12em] text-infinite-gold',
                  INK,
                )}
              >
                A fight is starting
              </p>
              <p id={titleId} className={cn('text-[17px] font-semibold text-card-foreground', INK)}>
                {entryTitle(spec)}
              </p>
            </>
          )}
          {/* Once the die is thrown, its height goes to the dice. */}
          {spec.playerMessage && !targetChoices.length && !confirmation.rolling ? (
            // #877: quote the player's own words — weapon included — so what they confirm
            // is the action they wrote, not the card's reconstruction from target names.
            <p className={cn('mt-1 text-sm text-card-foreground', INK)}>
              You wrote: &ldquo;{spec.playerMessage}&rdquo;
            </p>
          ) : null}
          {!confirmation.rolling && (
            <p className={cn('mt-1 text-sm text-muted-foreground', !isChoice && INK)}>
              {isChoice
                ? `Who is ${spec.spellLabel ?? 'your attack'} for?${spec.activeCombat ? '' : ' Your initiative is rolled after you choose.'}`
                : 'Your roll starts the fight. Then turns go in order. You can also talk or do something else.'}
            </p>
          )}
          {displayOthers.length > 0 && !confirmation.rolling && (
            <p className={cn('mt-1 text-sm text-muted-foreground', INK)}>
              Also joining the fight: {displayOthers.join(', ')}.
            </p>
          )}
          {isChoice || !initiativeRequest ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {targetChoices.map((choice) => (
                <Button
                  key={choice}
                  type="button"
                  variant="fantasy"
                  data-action="confirm"
                  data-target={choice}
                  onClick={resolve}
                >
                  {`${spec.activeCombat ? 'Cast at' : 'Strike'} ${choice}`}
                </Button>
              ))}
              <Button type="button" variant="outline" data-action="decline" onClick={resolve}>
                Do something else
              </Button>
            </div>
          ) : (
            <DiceRollRequest
              // Each request has its own prompt and die, also when two cards read the same.
              key={requestKey(spec)}
              className="mt-2"
              request={initiativeRequest}
              embedded={{ rollLabel: 'Roll initiative', cancelLabel: 'Do something else' }}
              onRollCommit={confirmation.throwInitiative}
              onResult={handleInitiative}
              onCancel={confirmation.decline}
            />
          )}
        </section>
      </div>
    </RollTray>
  );
};
