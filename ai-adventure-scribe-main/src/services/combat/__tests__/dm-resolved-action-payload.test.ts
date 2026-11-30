// #905: the combat narration request sent every creature's turn about three times. A hero's
// engineResult carried the drained creature batch (npcTurns) and the chat rows (engineRows), and
// each creature was also its own entry. dmFacingResolvedActions drops the two copies. These tests
// check the trimmed shape, that no engineFact changed, and the size of the message narrate()
// sends, built from the shared fixtures (real producers, no live call).

import { describe, expect, it } from 'vitest';

import {
  buildCombatRoundResolvedActions,
  buildNarrationMessage,
} from '../../../../shared/test-fixtures/combat-narration-round';
import { buildDeathSaveResolvedActions } from '../../../../shared/test-fixtures/death-save-narration-payload';
import { dmFacingResolvedAction, dmFacingResolvedActions } from '../dm-resolved-action';

describe('dm-resolved-action payload trim (#905)', () => {
  it('typical round: 7 entries, no engineRows/npcTurns, facts preserved, creature entries unchanged', () => {
    const { resolvedActions, roster } = buildCombatRoundResolvedActions();
    const mapped = dmFacingResolvedActions(resolvedActions, roster as never);
    expect(mapped).toHaveLength(7);
    for (const entry of mapped) {
      const er = entry.engineResult as Record<string, unknown>;
      expect(er).not.toHaveProperty('engineRows');
      expect(er).not.toHaveProperty('npcTurns');
    }
    for (let i = 0; i < resolvedActions.length; i++) {
      const singular = dmFacingResolvedAction(resolvedActions[i], roster as never);
      expect(mapped[i].engineFact).toEqual(singular.engineFact);
    }
    resolvedActions.forEach((entry, i) => {
      if (entry.actorIsPlayer === false) {
        expect(mapped[i]).toEqual(dmFacingResolvedAction(entry, roster as never));
      }
    });
    const msg = buildNarrationMessage(mapped, 'Aldric');
    expect(Buffer.byteLength(msg)).toBeLessThan(10_000);
  });

  it('death-save turn with 4 foes: fact + deathSaves kept, no engineRows/npcTurns, creatures unchanged', () => {
    const { resolvedActions, roster } = buildDeathSaveResolvedActions(4);
    const mapped = dmFacingResolvedActions(resolvedActions, roster as never);
    const deathEntry = mapped[0];
    expect(deathEntry.engineFact).toBeDefined();
    const er = deathEntry.engineResult as Record<string, unknown>;
    expect(er).toHaveProperty('deathSaves');
    expect(er).not.toHaveProperty('engineRows');
    expect(er).not.toHaveProperty('npcTurns');
    for (let i = 1; i < mapped.length; i++) {
      expect(mapped[i]).toEqual(dmFacingResolvedAction(resolvedActions[i], roster as never));
    }
    const msg = buildNarrationMessage(mapped, 'Thrum Ironsoul');
    expect(Buffer.byteLength(msg)).toBeLessThan(8_000);
  });

  it('death save that ended the fight keeps npcTurns.results but drops engineRows', () => {
    const { resolvedActions, roster } = buildDeathSaveResolvedActions(4, { combatEnded: true });
    const mapped = dmFacingResolvedActions(resolvedActions, roster as never);
    const deathEntry = mapped[0];
    const er = deathEntry.engineResult as Record<string, unknown>;
    const npcTurns = er.npcTurns as Record<string, unknown>;
    expect(Array.isArray(npcTurns.results)).toBe(true);
    expect((npcTurns.results as unknown[]).length).toBe(4);
    const sent = (resolvedActions[0].engineResult as { npcTurns: { results: unknown[] } }).npcTurns;
    expect(npcTurns.results).toEqual(sent.results);
    expect(er).not.toHaveProperty('engineRows');
    expect(npcTurns).not.toHaveProperty('engineRows');
  });

  it('inputs are not mutated', () => {
    const { resolvedActions, roster } = buildCombatRoundResolvedActions();
    const before = structuredClone({ resolvedActions, roster });
    dmFacingResolvedActions(resolvedActions, roster as never);
    expect({ resolvedActions, roster }).toEqual(before);
  });
});
