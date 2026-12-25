import { expect, it, vi } from 'vitest';

import { typedQuickenedFireBoltBody } from '../../../../shared/test-fixtures/metamagic-spell-intent';
import { carryTypedMetamagic } from '../carry-typed-metamagic';

import { fetchWithAuth } from '@/infrastructure/api/rest-client';
import { executeStructuredCombatActionWithBoundary } from '@/services/combat/combat-action-executor';

vi.mock('@/infrastructure/api/rest-client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchWithAuth: vi.fn(),
}));

/** The server suite posts the same body through the real intent route. */
it('#2261: a typed "I quicken my fire bolt" sends the option to the intent route', async () => {
  vi.mocked(fetchWithAuth).mockImplementation(
    async () => new Response(JSON.stringify({ result: { results: [] } }), { status: 200 }),
  );
  const [action] = carryTypedMetamagic(
    [
      {
        actor_id: 'hero-1',
        action_type: 'cast_spell',
        target_ids: ['foe-1'],
        weapon_id: null,
        spell_id: 'fire-bolt',
        slot_level: null,
        movement_feet: 0,
      },
    ],
    {
      message: 'I quicken my fire bolt',
      known: ['quickened'],
      heroCharacterId: 'char-1',
      participants: [{ id: 'hero-1', characterId: 'char-1' }],
    },
  );
  await executeStructuredCombatActionWithBoundary('encounter-1', action, 15, undefined, 'typed');
  const post = vi.mocked(fetchWithAuth).mock.calls.find(([url]) => url.endsWith('/intent'));
  expect(JSON.parse(post?.[1]?.body as string)).toMatchObject(
    typedQuickenedFireBoltBody('hero-1', 'foe-1'),
  );
});
