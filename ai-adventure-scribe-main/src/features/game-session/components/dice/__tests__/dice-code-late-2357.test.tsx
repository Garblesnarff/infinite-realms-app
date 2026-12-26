/**
 * #2357: the 3D dice are their own chunk. A player on a slow line, or on a page from before a
 * deploy, rolls without them: the number comes at the usual time, and the roll is delivered once.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DiceRollEmbed as DiceRollEmbedType } from '../DiceRollEmbed';

vi.mock('howler', () => ({
  Howl: vi.fn().mockImplementation(() => ({ play: vi.fn(), unload: vi.fn() })),
}));
vi.mock('@/services/dice/DiceEngine', () => ({
  DiceEngine: {
    roll: () => ({
      expression: '1d20+4',
      total: 11,
      rolls: [{ dice: 20, value: 7 }],
      modifiers: 4,
      naturalRoll: 7,
      timestamp: 1,
    }),
  },
}));

type Section = { Dice3DSection: (props: { result: unknown; onSettled: () => void }) => unknown };
const chunk = vi.hoisted(() => ({ load: (): Promise<unknown> => Promise.reject(new Error()) }));
vi.mock('@/routes/chunk-reload', () => ({ loadChunkQuietly: () => chunk.load() }));

const section: Section = {
  Dice3DSection: ({ result, onSettled }) =>
    result ? <button onClick={onSettled}>Dice stopped</button> : <p>Tray</p>,
};

let DiceRollEmbed: typeof DiceRollEmbedType;
const flush = (): Promise<void> => act(async () => undefined);

beforeEach(async () => {
  // Each test starts as a new page: no dice in memory.
  vi.resetModules();
  ({ DiceRollEmbed } = await import('../DiceRollEmbed'));
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

const roll = (onRoll: () => void): ReturnType<typeof render> =>
  render(<DiceRollEmbed expression="1d20+4" autoRoll onRoll={onRoll} />);

describe('a roll without the 3D dice (#2357)', () => {
  it.each([
    ['do not load', () => Promise.reject(new Error('Failed to fetch'))],
    ['are still loading', () => new Promise(() => undefined)],
  ])('shows and delivers the number when the dice %s', async (_name, load) => {
    chunk.load = load;
    const onRoll = vi.fn();
    roll(onRoll);
    await flush();
    expect(screen.getByText('Rolling...')).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(1500));
    expect(screen.getByText('Total 11')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(2000));
    expect(onRoll).toHaveBeenCalledOnce();
    act(() => vi.advanceTimersByTime(20_000));
    expect(onRoll).toHaveBeenCalledOnce();
  });

  it('uses dice that arrive while the roll is still turning', async () => {
    let arrive: (value: unknown) => void = () => undefined;
    chunk.load = () => new Promise((resolve) => (arrive = resolve));
    const onRoll = vi.fn();
    roll(onRoll);
    act(() => vi.advanceTimersByTime(800));
    arrive(section);
    await flush();
    expect(screen.getByText('Tray')).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(700));
    expect(screen.queryByText('Total 11')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dice stopped' }));
    expect(screen.getByText('Total 11')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(2000));
    expect(onRoll).toHaveBeenCalledOnce();
  });

  it('does not start a tumble beside a number that is already shown', async () => {
    let arrive: (value: unknown) => void = () => undefined;
    chunk.load = () => new Promise((resolve) => (arrive = resolve));
    const onRoll = vi.fn();
    roll(onRoll);
    act(() => vi.advanceTimersByTime(1500));
    arrive(section);
    await flush();
    expect(screen.getByText('Total 11')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Dice stopped' })).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(2000));
    expect(onRoll).toHaveBeenCalledOnce();
  });

  it('asks for the dice again on the next roll card after a failure', async () => {
    chunk.load = () => Promise.reject(new Error('Failed to fetch'));
    const first = roll(vi.fn());
    await flush();
    first.unmount();
    chunk.load = () => Promise.resolve(section);
    roll(vi.fn());
    await flush();
    expect(screen.getByText('Tray')).toBeInTheDocument();
  });
});
