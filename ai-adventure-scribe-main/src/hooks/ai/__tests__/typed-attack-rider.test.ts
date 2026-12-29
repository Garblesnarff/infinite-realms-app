import { beforeEach, describe, expect, it, vi } from 'vitest';

import { carryTypedMetamagic } from '../carry-typed-metamagic';

import type { StructuredCombatAction } from '@/services/combat/combat-action-executor';

import { fetchWithAuth } from '@/infrastructure/api/rest-client';
import { executeStructuredCombatActionWithBoundary } from '@/services/combat/combat-action-executor';
import { askPlayerForAttackDie } from '@/services/combat/player-attack-roll';
import { requestPlayerAttackRoll } from '@/services/combat/player-roll-bridge';

vi.mock('@/infrastructure/api/rest-client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchWithAuth: vi.fn(),
}));
vi.mock('@/services/combat/player-roll-bridge', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestPlayerAttackRoll: vi.fn(),
}));

const attack = (weapon: string | null = null): StructuredCombatAction => ({
  actor_id: 'hero',
  action_type: 'attack',
  target_ids: ['foe-1'],
  weapon_id: weapon,
  spell_id: null,
  slot_level: null,
  movement_feet: 0,
});
const RECKLESS = {
  type: 'reckless_attack',
  label: 'Reckless Attack with Greataxe',
  weaponId: 'axe-1',
};
const smite = (slotLevel: number) => ({
  type: 'divine_smite',
  label: `Attack with Longsword and Divine Smite ${slotLevel + 1}d8 (level ${slotLevel} slot)`,
  weaponId: 'sword-1',
  slotLevel,
});

/** The words, the storyteller's plain attack, the die and the commit: the body that is posted. */
async function commit(message: string, menu: object[], action = attack()) {
  vi.mocked(fetchWithAuth).mockImplementation(async (url, init) => {
    if (String(url).includes('/legal-actions')) {
      return new Response(JSON.stringify({ actorId: 'hero-1', actions: menu }));
    }
    const { phase } = JSON.parse(String(init?.body ?? '{}')) as { phase?: string };
    return new Response(
      JSON.stringify(
        phase === 'propose'
          ? { proposal: { movementOnly: false, legal: true, attackBonus: 5, targetAc: 12 } }
          : { result: {} },
      ),
    );
  });
  const [carried] = carryTypedMetamagic([action], {
    message,
    known: undefined,
    heroCharacterId: 'char-1',
    participants: [
      { id: 'hero-1', name: 'Hero', characterId: 'char-1' },
      { id: 'foe-1', name: 'Goblin' },
    ],
  });
  const die = await askPlayerForAttackDie({
    encounterId: 'enc-1',
    action: carried,
    actorLabel: 'Hero',
  });
  await executeStructuredCombatActionWithBoundary('enc-1', carried, die.d20, undefined, 'typed');
  const posts = vi
    .mocked(fetchWithAuth)
    .mock.calls.filter(([url]) => String(url).endsWith('/intent'))
    .map(([, init]) => JSON.parse(String(init?.body)));
  return {
    proposed: posts.find((body) => body.phase === 'propose').intent,
    committed: posts.find((body) => body.phase !== 'propose').intent,
  };
}

describe('Reckless Attack and Divine Smite in typed words (#2261)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requestPlayerAttackRoll).mockResolvedValue({ d20: 15 });
  });

  it('"I recklessly attack the goblin." proposes and commits the button\'s attack', async () => {
    const { proposed, committed } = await commit('I recklessly attack the goblin.', [RECKLESS]);
    expect(proposed).toMatchObject({ weaponId: 'axe-1', reckless: true });
    expect(committed).toMatchObject({ weaponId: 'axe-1', reckless: true, d20: 15 });
  });

  it.each([
    'I rage and recklessly attack the goblin',
    'I attack the goblin recklessly with my greataxe.',
    'I use Reckless Attack on it',
    'I attack the goblin, recklessly',
    'Recklessly, I attack the goblin.',
  ])('"%s" is reckless', async (message) => {
    const { committed } = await commit(message, [RECKLESS]);
    expect(committed).toMatchObject({ reckless: true });
  });

  it.each([
    ['I smite the goblin with my sword.', 1],
    ['I attack and use a second level slot to smite it', 2],
    ['I smite the goblin with a level 2 slot.', 2],
    ['I smite the goblin with a 2nd-level slot.', 2],
    ['I attack the goblin with a divine smite!', 1],
    ['I swing at it, then smite', 1],
    ['I use my highest slot to smite the goblin', 2],
    ['I smite the level 2 goblin', 1],
    ['I smite the goblin at 2nd level.', 2],
    ['I attack the goblin with my longsword, using divine smite', 1],
    ['I swing my sword to smite the goblin', 1],
    ['Smite the goblin!', 1],
  ])('"%s" sends the slot of level %i', async (message, level) => {
    const { committed } = await commit(message, [smite(2), smite(1)]);
    expect(committed).toMatchObject({ weaponId: 'sword-1', divineSmiteSlotLevel: level });
  });

  it.each([
    ['a hero without the feature', 'I recklessly attack the goblin.', [], null],
    ['a weapon that the menu does not offer', 'I recklessly shoot it', [RECKLESS], 'longbow'],
    ['a slot that is spent', 'I smite it with a third level slot', [smite(1)], null],
    ['words that say no', 'I attack, but I do not smite', [smite(1)], null],
    ['ordinary words', 'I attack the smith', [smite(1), RECKLESS], null],
    ['a Smite for later', 'I attack it and save my smite for the boss.', [smite(1)], null],
    ['the smite of a foe', 'I attack the goblin before he can smite me.', [smite(1)], null],
    ['the smite of a friend', 'I attack it and tell Mira to smite the orc.', [smite(1)], null],
    ['a Smite for a critical hit', 'I attack the goblin, smite on crit', [smite(1)], null],
    ['only a critical hit', 'I attack it and smite only on a critical', [smite(1)], null],
    ['a natural 20', 'I attack the goblin and smite on a nat 20', [smite(1)], null],
    ['the second hit', 'I attack twice, smite on the second hit', [smite(1)], null],
    ['an order', 'I attack the goblin. Mira, smite the orc!', [smite(1)], null],
    ['a Smite of the next turn', 'I attack it now and smite him next turn', [smite(1)], null],
    ['a foe who did it', 'I attack the one who hit me with divine smite', [smite(1)], null],
    ['a foe who tries it', 'I hit the goblin trying to smite me', [smite(1)], null],
    ['a foe who charges', 'I attack the goblin charging recklessly', [RECKLESS], null],
    ['a cry', 'I attack it and shout "Torm will smite you!"', [smite(1)], null],
    ['another spell', 'I cast branding smite and attack the goblin.', [smite(1)], null],
    ['a reckless foe', 'I attack it as he recklessly charges me.', [RECKLESS], null],
  ])('%s attacks as before', async (_case, message, menu, weapon) => {
    const { committed } = await commit(message, menu, attack(weapon));
    expect(committed.reckless).toBeUndefined();
    expect(committed.divineSmiteSlotLevel).toBeUndefined();
  });
});
