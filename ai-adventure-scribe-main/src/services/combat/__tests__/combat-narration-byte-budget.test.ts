// #905: the narration message for a 3-hero, 4-foe round, built from the shared fixtures with the
// real dmFacingResolvedActions, stays within COMBAT_NARRATION_BYTE_BUDGET. Before #905's trim
// the same round was about 51.8 KB, so this fails if the duplicated creature turns come back.
import { describe, expect, it } from 'vitest';

import {
  buildCombatRoundResolvedActions,
  buildNarrationMessage,
} from '../../../../shared/test-fixtures/combat-narration-round';
import { buildDeathSaveResolvedActions } from '../../../../shared/test-fixtures/death-save-narration-payload';
import { dmFacingResolvedActions } from '../dm-resolved-action';
import { COMBAT_NARRATION_BYTE_BUDGET, narrationPayloadBytes } from '../narration-payload-size';

describe('combat narration byte budget (#905)', () => {
  it('3-hero, 4-foe round stays within budget', () => {
    const { resolvedActions, roster } = buildCombatRoundResolvedActions();
    const mapped = dmFacingResolvedActions(resolvedActions, roster as never);
    const message = buildNarrationMessage(mapped, 'Aldric');
    expect(narrationPayloadBytes(message)).toBeLessThanOrEqual(COMBAT_NARRATION_BYTE_BUDGET);
  });

  it('capReached variant stays within budget', () => {
    const { resolvedActions, roster } = buildCombatRoundResolvedActions({ capReached: true });
    const mapped = dmFacingResolvedActions(resolvedActions, roster as never);
    const message = buildNarrationMessage(mapped, 'Aldric');
    expect(narrationPayloadBytes(message)).toBeLessThanOrEqual(COMBAT_NARRATION_BYTE_BUDGET);
  });

  it('death-save 4-foe turn stays within budget', () => {
    const { resolvedActions, roster } = buildDeathSaveResolvedActions(4);
    const mapped = dmFacingResolvedActions(resolvedActions, roster as never);
    const message = buildNarrationMessage(mapped, 'Thrum Ironsoul');
    expect(narrationPayloadBytes(message)).toBeLessThanOrEqual(COMBAT_NARRATION_BYTE_BUDGET);
  });
});
