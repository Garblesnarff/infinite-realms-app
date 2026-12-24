// #905: the combat narration request sent every creature's turn about three times. A hero's
// engineResult carried the drained creature batch (npcTurns) and the chat rows with their cards
// (engineRows), and each creature was also its own entry. dmFacingResolvedActions drops the
// copies and keeps the facts that exist only in a row (a Boss Move, the safety-cap line) once,
// as text. These tests check the trimmed shape, that no engineFact changed, and the size of the
// message narrate() sends, built from the shared fixtures (real producers, no live call).

import { describe, expect, it } from 'vitest';

import {
  buildCombatRoundResolvedActions,
  buildNarrationMessage,
  ROUND_BOSS_MOVE_LINE,
  ROUND_CAP_LINE,
} from '../../../../shared/test-fixtures/combat-narration-round';
import { buildDeathSaveResolvedActions } from '../../../../shared/test-fixtures/death-save-narration-payload';
import { dmFacingResolvedAction, dmFacingResolvedActions } from '../dm-resolved-action';

type Json = Record<string, unknown>;

const occurrences = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

/** The texts of every engine row the input carries, by row id. */
const rowTexts = (resolvedActions: Json[]): Map<string, string> => {
  const texts = new Map<string, string>();
  JSON.stringify(resolvedActions, (key, value) => {
    if (key === 'engineRows' && Array.isArray(value)) {
      for (const row of value as Json[]) texts.set(row.id as string, row.text as string);
    }
    return value;
  });
  return texts;
};

/** The singular mapping without the creature's own rows: what a kept creature entry becomes. */
const withoutOwnRows = (entry: Json): Json => {
  const { engineRows: _rows, ...engineResult } = entry.engineResult as Json;
  return { ...entry, engineResult };
};

describe('dmFacingResolvedActions trims the narration payload (#905)', () => {
  it('a 3-hero, 4-foe round: every fact once, no rows, no creature twice', () => {
    const { resolvedActions, roster } = buildCombatRoundResolvedActions();
    const mapped = dmFacingResolvedActions(resolvedActions, roster as never);
    const json = JSON.stringify(mapped);

    expect(mapped).toHaveLength(7);
    expect(json).not.toContain('"engineRows"');
    resolvedActions.forEach((entry, index) => {
      const singular = dmFacingResolvedAction(entry, roster as never);
      expect(mapped[index].engineFact).toEqual(singular.engineFact);
      const npcTurns = (mapped[index].engineResult as Json).npcTurns as Json | undefined;
      if (npcTurns) expect(npcTurns).not.toHaveProperty('results');
      if (entry.actorIsPlayer === false) expect(mapped[index]).toEqual(withoutOwnRows(singular));
    });
    // The Boss Move is only in a row; it reaches the DM once, as text.
    expect(occurrences(json, ROUND_BOSS_MOVE_LINE)).toBe(1);
    // Each creature's attack row is stated by that creature's engineFact, so its text is not sent.
    for (const [id, text] of rowTexts(resolvedActions)) {
      if (id.startsWith('npc-row-')) expect(json).not.toContain(JSON.stringify(text));
    }
    expect(Buffer.byteLength(buildNarrationMessage(mapped, 'Aldric'))).toBeLessThan(10_000);
  });

  it.each([true, false])(
    'the damage dice on the card change no byte of the DM request, target numbers %s (#2134)',
    (showTargetNumbers) => {
      const { resolvedActions, roster } = buildCombatRoundResolvedActions();
      const send = (entries: Json[]): string =>
        buildNarrationMessage(
          dmFacingResolvedActions(entries, roster as never, showTargetNumbers),
          'Aldric',
        );
      const before = send(resolvedActions);
      // Every engine result gets dice, in place, so an object two entries share stays shared. The
      // list inside is where a spell reports each target.
      let results = 0;
      const seen = new Set<unknown>();
      const addDice = (value: unknown): void => {
        if (!value || typeof value !== 'object' || seen.has(value)) return;
        seen.add(value);
        Object.values(value).forEach(addDice);
        if (Array.isArray(value) || !('finalDamage' in value)) return;
        results += 1;
        const dice = {
          damageRolls: [{ dice: '1d8', faces: [5], modifier: 3 }],
          damageRollsNote: 'Whole hit limited to 7',
        };
        Object.assign(value, dice);
      };
      addDice(resolvedActions);
      const spell = {
        action: { actor_id: 'hero-a', action_type: 'cast_spell', target_ids: ['foe-1'] },
        engineResult: { results: [{ hit: true, finalDamage: 4, damageType: 'fire' }] },
      };
      const spellBefore = send([structuredClone(spell)]);
      addDice(spell);

      expect(results).toBeGreaterThan(7);
      expect(send(resolvedActions)).toBe(before);
      expect(send([spell])).toBe(spellBefore);
    },
  );

  it('a batch stopped by the safety cap keeps the cap line and capReached', () => {
    const { resolvedActions, roster } = buildCombatRoundResolvedActions({ capReached: true });
    const mapped = dmFacingResolvedActions(resolvedActions, roster as never);
    const companionB = mapped[5].engineResult as Json;
    const npcTurns = companionB.npcTurns as Json;

    expect(npcTurns.capReached).toBe(true);
    expect(npcTurns.transcriptLines).toEqual([ROUND_CAP_LINE]);
    expect(npcTurns.engineLines).toEqual([ROUND_CAP_LINE]);
  });

  it('a death-save turn with 4 foes keeps the save and sends each creature once', () => {
    const { resolvedActions, roster } = buildDeathSaveResolvedActions(4);
    const mapped = dmFacingResolvedActions(resolvedActions, roster as never);
    const save = mapped[0];
    const engineResult = save.engineResult as Json;

    expect(save.engineFact).toBe(
      dmFacingResolvedAction(resolvedActions[0], roster as never).engineFact,
    );
    expect(engineResult.deathSaves).toEqual((resolvedActions[0].engineResult as Json).deathSaves);
    expect(engineResult.npcTurns).not.toHaveProperty('results');
    expect(JSON.stringify(mapped)).not.toContain('"engineRows"');
    for (let index = 1; index < mapped.length; index += 1) {
      expect(mapped[index]).toEqual(
        withoutOwnRows(dmFacingResolvedAction(resolvedActions[index], roster as never)),
      );
    }
    expect(Buffer.byteLength(buildNarrationMessage(mapped, 'Thrum Ironsoul'))).toBeLessThan(8_000);
  });

  it('a death save that ended the fight keeps the creature turns, which exist nowhere else', () => {
    const { resolvedActions, roster } = buildDeathSaveResolvedActions(4, { combatEnded: true });
    const mapped = dmFacingResolvedActions(resolvedActions, roster as never);
    const npcTurns = (mapped[0].engineResult as Json).npcTurns as Json;
    const sent = (resolvedActions[0].engineResult as { npcTurns: { results: unknown[] } }).npcTurns;
    const json = JSON.stringify(mapped);

    expect(mapped).toHaveLength(1);
    // Each turn stays; its own row becomes the line it printed.
    expect(npcTurns.results).toEqual(
      sent.results.map((turn) => {
        const rows = (turn as { engineResult: { engineRows: Json[] } }).engineResult.engineRows;
        const trimmed = withoutOwnRows(turn as Json);
        const engineLines = rows.map((row) => row.text);
        return { ...trimmed, engineResult: { ...(trimmed.engineResult as Json), engineLines } };
      }),
    );
    expect(json).not.toContain('"engineRows"');
    // No creature here has an entry of its own, so each row's text is sent exactly once.
    for (const text of rowTexts(resolvedActions).values()) {
      expect(occurrences(json, JSON.stringify(text))).toBe(1);
    }
  });

  it('does not mutate its input', () => {
    for (const { resolvedActions, roster } of [
      buildCombatRoundResolvedActions({ capReached: true }),
      buildDeathSaveResolvedActions(4),
      buildDeathSaveResolvedActions(4, { combatEnded: true }),
    ]) {
      const before = structuredClone(resolvedActions);
      dmFacingResolvedActions(resolvedActions, roster as never);
      expect(resolvedActions).toEqual(before);
    }
  });
});
