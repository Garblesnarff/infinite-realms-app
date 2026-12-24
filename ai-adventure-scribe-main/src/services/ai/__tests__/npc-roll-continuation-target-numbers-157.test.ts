/**
 * #157: the NPC-roll continuation told the DM "vs AC 15" with target numbers hidden, and the DM
 * repeats the numbers it is told. Real here: the prompt builder and the session setting store.
 * Stubbed: the DM call.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { continueNarrativeWithNPCRolls } from '../npc-roll-handler';

import type { AutoRollResult } from '@/services/combat/npc-auto-roller';

import { setSessionShowTargetNumbers } from '@/services/combat/session-target-numbers-store';

const { chatWithDM } = vi.hoisted(() => ({ chatWithDM: vi.fn() }));
vi.mock('@/services/ai-service', () => ({ AIService: { chatWithDM } }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const roll = (request: Record<string, unknown>, total: number): AutoRollResult =>
  ({
    request: { actorName: 'Goblin', purpose: 'Scimitar', formula: '1d20+4', ...request },
    result: { total, naturalRoll: 12, critical: false, rolls: [{ dice: 20, value: 12 }] },
  }) as unknown as AutoRollResult;

const rolls = [roll({ type: 'attack', ac: 15 }, 16), roll({ type: 'save', dc: 13 }, 9)];

const sent = async () => {
  await continueNarrativeWithNPCRolls(rolls, {}, 'session-157');
  return chatWithDM.mock.calls[0][0] as { message: string; context: { npcRollResults: unknown } };
};

beforeEach(() => {
  chatWithDM.mockReset().mockResolvedValue({ text: 'The blade lands.' });
});

describe('#157 NPC roll continuation and target numbers', () => {
  it('gives the DM the verdicts and no AC or DC when the numbers are hidden', async () => {
    setSessionShowTargetNumbers('session-157', false);
    const { message, context } = await sent();

    expect(message).not.toMatch(/\b(AC|DC) \d/);
    expect(message).toContain('Attack: **HIT**');
    expect(message).toContain('Result: **FAIL**');
    expect(JSON.stringify(context.npcRollResults)).not.toMatch(/targetAC|targetDC/);
  });

  it('takes the number out of a purpose the DM wrote', async () => {
    setSessionShowTargetNumbers('session-157', false);
    const purposes = [
      'Dex save (DC 13)',
      'Bite vs AC 15',
      'DC 12 to resist the howl',
      'Acid spray',
    ];
    await continueNarrativeWithNPCRolls(
      purposes.map((purpose) => roll({ type: 'save', purpose, dc: 13 }, 9)),
      {},
      'session-157',
    );
    const { message } = chatWithDM.mock.calls[0][0] as { message: string };

    expect(message).not.toMatch(/\b(AC|DC) ?\d/);
    expect(message).toContain('Dex save:');
    expect(message).toContain('Bite:');
    expect(message).toContain('to resist the howl:');
    expect(message).toContain('Acid spray:');
  });

  it('takes out the other ways a purpose writes the number', async () => {
    setSessionShowTargetNumbers('session-157', false);
    const purposes = [
      'Passive Perception vs 14',
      'Stealth (dc 13)',
      'Dex save DC: 13',
      'Charge vs 2 goblins',
    ];
    await continueNarrativeWithNPCRolls(
      purposes.map((purpose) => roll({ type: 'save', purpose, dc: 13 }, 9)),
      {},
      'session-157',
    );
    const { message } = chatWithDM.mock.calls[0][0] as { message: string };

    expect(message).toContain('Passive Perception:');
    expect(message).toContain('Stealth:');
    expect(message).toContain('Dex save:');
    expect(message).toContain('Charge vs 2 goblins:');
    expect(message).not.toMatch(/1[34]/);
  });

  it('still calls the DM for a roll with no purpose', async () => {
    setSessionShowTargetNumbers('session-157', false);
    await continueNarrativeWithNPCRolls(
      [roll({ type: 'save', purpose: undefined, dc: 13 }, 9)],
      {},
      'session-157',
    );
    expect(chatWithDM).toHaveBeenCalledTimes(1);
  });

  it('keeps the AC and DC when the numbers are shown', async () => {
    setSessionShowTargetNumbers('session-157', true);
    const { message } = await sent();

    expect(message).toContain('vs AC 15: **HIT**');
    expect(message).toContain('vs DC 13: **FAIL**');
  });
});
