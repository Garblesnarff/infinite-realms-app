import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import ProficienciesSelection from '../ProficienciesSelection';

import { backgrounds } from '@/data/backgroundOptions';
import { rogue } from '@/data/classes/rogue';
import { canonicalProficiencyKey } from '@/utils/character/parse-proficiency-list';

const criminal = backgrounds.find((background) => background.id === 'criminal');
if (!criminal) throw new Error('criminal background missing');

const state = vi.hoisted(() => ({
  dispatch: vi.fn(),
  tools: [] as string[],
}));

vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({
    state: {
      character: {
        class: rogue,
        level: 1,
        background: {
          id: 'criminal',
          skillProficiencies: ['Deception', 'Stealth'],
          languages: 0,
          toolProficiencies: state.tools,
        },
        race: { id: 'human', languages: ['Common'] },
      },
    },
    dispatch: state.dispatch,
  }),
}));
vi.mock('@/components/ui/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

function writtenTools(): string[] {
  const call = state.dispatch.mock.calls.at(-1)?.[0] as
    | { payload?: { toolProficiencies?: string[] } }
    | undefined;
  return call?.payload?.toolProficiencies ?? [];
}

describe('ProficienciesSelection tool grant (#1974)', () => {
  it('writes the class and background Thieves tools once when the spellings differ', () => {
    state.dispatch.mockClear();
    // Class file: "Thieves' tools". Screen and the gear list: "Thieves' Tools".
    state.tools = ["Thieves' Tools", 'One type of gaming set'];
    render(<ProficienciesSelection />);

    const tools = writtenTools();
    const thieves = tools.filter(
      (tool) => canonicalProficiencyKey(tool) === canonicalProficiencyKey("Thieves' tools"),
    );
    expect(thieves).toEqual(["Thieves' tools"]);
    expect(tools).toEqual(["Thieves' tools", 'One type of gaming set']);
    expect(criminal.toolProficiencies[0]).toBe("Thieves' tools");
  });

  it('writes the real Criminal grant once beside the rogue class grant', () => {
    state.dispatch.mockClear();
    state.tools = [...criminal.toolProficiencies];
    render(<ProficienciesSelection />);

    const tools = writtenTools();
    const thieves = tools.filter(
      (tool) => canonicalProficiencyKey(tool) === canonicalProficiencyKey("Thieves' tools"),
    );
    expect(thieves).toHaveLength(1);
    expect(tools).toContain('One type of gaming set');
  });
});
