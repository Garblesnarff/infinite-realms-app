import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { SheetRestControls } from '../SheetRestControls';

import type { RestApiResult } from '@/services/rest-api';
import type { Character, CharacterSheetUpdateFn } from '@/types/character';

import { InCombatFlagContext } from '@/contexts/in-combat-flag';
import { restApi } from '@/services/rest-api';

const { mockToast } = vi.hoisted(() => ({ mockToast: vi.fn() }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('@/lib/logger', () => ({ default: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));
vi.mock('@/services/rest-api', async (importOriginal) => {
  const mod = await importOriginal<{ restApi: typeof restApi }>();
  return {
    ...mod,
    restApi: {
      ...mod.restApi,
      shortRest: vi.fn(),
      longRest: vi.fn(),
    },
  };
});

const serverShortRest = {
  characterId: 'char-1',
  restType: 'short',
  hpRestored: 7,
  hitDiceSpent: 2,
  hitDiceRemaining: [
    {
      id: 'hd-1',
      characterId: 'char-1',
      className: 'Fighter',
      dieType: 'd8',
      totalDice: 5,
      usedDice: 4,
    },
  ],
  resourcesRestored: [],
  spellSlots: {},
  pactSlots: null,
  classFeatures: {},
  restEventId: 'rest-1',
} as RestApiResult;

const characterWithDice = {
  id: 'char-1',
  name: 'Mira',
  hitDice: { total: 5, remaining: 3, type: 'd8' },
  hitPoints: { maximum: 30, current: 10, temporary: 0 },
} as Character;

describe('SheetRestControls (#264)', () => {
  const onUpdate = vi.fn(async (_character: Character) => true);
  const onUpdateProp = onUpdate as unknown as CharacterSheetUpdateFn;

  beforeEach(() => {
    vi.clearAllMocks();
    onUpdate.mockResolvedValue(true);
    vi.mocked(restApi.shortRest).mockResolvedValue(serverShortRest);
    vi.mocked(restApi.longRest).mockResolvedValue({ ...serverShortRest, restType: 'long' });
  });

  it('opens the hit-dice prompt on Short Rest when dice are available', () => {
    render(<SheetRestControls character={characterWithDice} onUpdate={onUpdateProp} />);

    fireEvent.click(screen.getByRole('button', { name: /short rest/i }));

    expect(screen.getByRole('group', { name: /spend hit dice/i })).toBeInTheDocument();
    expect(screen.getByText(/3 of 5 hit dice/)).toBeInTheDocument();
    expect(screen.getByLabelText(/hit dice to spend/i)).toBeInTheDocument();
  });

  it('sends the chosen dice count and persists the rest-applied character', async () => {
    render(<SheetRestControls character={characterWithDice} onUpdate={onUpdateProp} />);

    fireEvent.click(screen.getByRole('button', { name: /short rest/i }));
    fireEvent.change(screen.getByLabelText(/hit dice to spend/i), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: /take short rest/i }));

    await waitFor(() => {
      expect(restApi.shortRest).toHaveBeenCalledWith('char-1', 2);
    });
    await waitFor(() => {
      expect(onUpdate).toHaveBeenCalled();
    });
    const firstCall = onUpdate.mock.calls[0];
    expect(firstCall).toBeDefined();
    const persisted = firstCall![0] as Character;
    expect(persisted.hitDice).toEqual({ total: 5, remaining: 1, type: 'd8' });
    expect(persisted.hitPoints?.current).toBe(17);
  });

  it('clamps the spend to the dice available', async () => {
    render(<SheetRestControls character={characterWithDice} onUpdate={onUpdateProp} />);

    fireEvent.click(screen.getByRole('button', { name: /short rest/i }));
    fireEvent.change(screen.getByLabelText(/hit dice to spend/i), { target: { value: '99' } });
    fireEvent.click(screen.getByRole('button', { name: /take short rest/i }));

    await waitFor(() => {
      expect(restApi.shortRest).toHaveBeenCalledWith('char-1', 3);
    });
  });

  it('applies a short rest directly when no dice are available', async () => {
    const noDice = {
      ...characterWithDice,
      hitDice: { total: 5, remaining: 0, type: 'd8' },
    } as Character;
    render(<SheetRestControls character={noDice} onUpdate={onUpdateProp} />);

    fireEvent.click(screen.getByRole('button', { name: /short rest/i }));

    expect(screen.queryByRole('group', { name: /spend hit dice/i })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(restApi.shortRest).toHaveBeenCalledWith('char-1', 0);
    });
  });

  // #1872: Hark's level-1 Wizard rested at 6 / 6 HP and spent their only die for nothing.
  it('says before the spend that a hit die heals nothing at full HP', () => {
    const fullHp = {
      ...characterWithDice,
      hitDice: { total: 1, remaining: 1, type: 'd6' },
      character_stats: { max_hit_points: 6, current_hit_points: 6 },
    } as Character;
    render(<SheetRestControls character={fullHp} onUpdate={onUpdateProp} />);

    fireEvent.click(screen.getByRole('button', { name: /short rest/i }));

    expect(screen.getByText(/you are at full hit points \(6 \/ 6\)/i)).toBeInTheDocument();
    expect(screen.getByText(/a hit die spent now heals nothing/i)).toBeInTheDocument();
  });

  it('reads full HP from hitPoints when the sheet has no stored row', () => {
    const fullHp = {
      ...characterWithDice,
      hitPoints: { maximum: 30, current: 30, temporary: 0 },
    } as Character;
    render(<SheetRestControls character={fullHp} onUpdate={onUpdateProp} />);

    fireEvent.click(screen.getByRole('button', { name: /short rest/i }));

    expect(screen.getByText(/you are at full hit points \(30 \/ 30\)/i)).toBeInTheDocument();
  });

  it('says nothing about full HP when the stored row says the character is hurt', () => {
    // hitPoints says full; the stored row is authoritative and says 3 / 6.
    const hurt = {
      ...characterWithDice,
      hitPoints: { maximum: 6, current: 6, temporary: 0 },
      character_stats: { max_hit_points: 6, current_hit_points: 3 },
    } as Character;
    render(<SheetRestControls character={hurt} onUpdate={onUpdateProp} />);

    fireEvent.click(screen.getByRole('button', { name: /short rest/i }));

    expect(screen.queryByText(/you are at full hit points/i)).not.toBeInTheDocument();
  });

  it('reports a spent die that healed nothing in the toast (#1872)', async () => {
    vi.mocked(restApi.shortRest).mockResolvedValue({
      ...serverShortRest,
      hpRestored: 0,
      hitDiceSpent: 1,
    });
    render(<SheetRestControls character={characterWithDice} onUpdate={onUpdateProp} />);

    fireEvent.click(screen.getByRole('button', { name: /short rest/i }));
    fireEvent.change(screen.getByLabelText(/hit dice to spend/i), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: /take short rest/i }));

    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Short rest complete',
          description: 'Restored 0 HP (1 hit die spent).',
        }),
      );
    });
  });

  it('#2261: in a fight both rests are off, and the reason is on the sheet', () => {
    render(
      <InCombatFlagContext.Provider value={true}>
        <SheetRestControls character={characterWithDice} onUpdate={onUpdateProp} />
      </InCombatFlagContext.Provider>,
    );
    expect(screen.getByRole('button', { name: 'Short Rest' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Long Rest' })).toBeDisabled();
    expect(screen.getByText('You cannot rest in a fight.')).toBeInTheDocument();
  });
});
