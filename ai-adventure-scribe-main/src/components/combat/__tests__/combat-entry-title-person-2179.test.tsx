import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { CombatEntryConfirmation } from '../CombatEntryConfirmation';

import { confirmCombatEntry, type PendingCombatEntry } from '@/hooks/ai/combat-entry-hold';
import {
  clearCombatEntryConfirmationHost,
  setCombatEntryConfirmationHost,
  settlePendingCombatEntryConfirmation,
  type CombatEntryConfirmationSpec,
} from '@/services/combat/combat-entry-confirmation-bridge';

// The roll prompt on the card reads the hero; these cards need none.
vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character: null }, dispatch: vi.fn() }),
  useOptionalCharacter: () => undefined,
}));
const NO_ROLL = { throwInitiative: vi.fn(), landInitiative: vi.fn(), rolling: false };

/**
 * #2179: "Fight the Aldous?". The DM gives a person in the story an SRD stat block, and the card
 * read every srd: id as a kind of creature. The spec comes from the real client mapper of the
 * server's pending entry.
 */
async function titleFor(name: string, monsterId: string): Promise<string> {
  let spec: CombatEntryConfirmationSpec | undefined;
  const host = {
    present: (value: CombatEntryConfirmationSpec) => {
      spec = value;
      return () => {};
    },
  };
  setCombatEntryConfirmationHost(host);
  const answered = confirmCombatEntry(
    { combatants: [{ name, monsterId, count: 1 }] } as unknown as PendingCombatEntry,
    { name: 'Rook', initiativeModifier: 2 },
  );
  settlePendingCombatEntryConfirmation(false);
  await answered;
  clearCombatEntryConfirmationHost(host);
  const view = render(
    <CombatEntryConfirmation
      confirmation={{ spec: spec!, confirm: vi.fn(), decline: vi.fn(), ...NO_ROLL }}
    />,
  );
  const title = screen.getByRole('dialog').querySelector('p[id]')!.textContent!;
  view.unmount();
  return title;
}

describe('the fight card puts no article before a person (#2179)', () => {
  it.each([
    ['Aldous', 'srd:commoner', 'Fight Aldous?'],
    ['Brother Aldous', 'srd:acolyte', 'Fight Brother Aldous?'],
    ['Sergeant Brask', 'srd:veteran', 'Fight Sergeant Brask?'],
    // A kind stays a kind: the name says its stat block, or is a common noun.
    ['Owlbear', 'srd:owlbear', 'Fight the Owlbear?'],
    ['Town Guard', 'srd:guard', 'Fight the Town Guard?'],
    ['Bandits', 'srd:bandit', 'Fight the Bandits?'],
    ['Thug 2', 'srd:thug', 'Fight the Thug 2?'],
    ['old fisherman', 'srd:commoner', 'Fight the old fisherman?'],
    ['Chrono-Hound', 'srd:mastiff', 'Fight the Chrono-Hound?'],
  ])('%s with %s', async (name, monsterId, title) => {
    expect(await titleFor(name, monsterId)).toBe(title);
  });
});
