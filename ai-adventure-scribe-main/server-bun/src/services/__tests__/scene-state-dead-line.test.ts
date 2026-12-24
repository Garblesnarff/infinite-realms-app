/** #2177: the DM request says the dead stay dead, and says nothing new when nobody died. */
import { describe, expect, test } from 'bun:test';

import { renderSceneStateFromFacts, type FactLike } from '../narrative/narrative-ledger-core.js';

const LINE =
  '<authority>An entity with status state "dead" is dead now. Do not narrate it alive, acting, speaking or returning, unless the fight state or an engine line in this turn shows it alive. Its body, its belongings and memories of it may appear.</authority>';

const fact = (over: Partial<FactLike> = {}): FactLike => ({
  subjectType: 'npc',
  subjectName: 'the jersey devil',
  predicate: 'status',
  value: { state: 'dead', encounterId: 'e1' },
  source: 'engine',
  knownBy: ['dm'],
  isBelief: false,
  needsReview: false,
  turnIndex: null,
  ...over,
});

const before = (value: string, source = 'engine', belief = '') =>
  [
    '<scene_state>',
    '<authority>These facts are TRUE. Never contradict them. They override memories and history.</authority>',
    '  <entity type="npc" name="the jersey devil">',
    `    ${belief}status = ${value}  (${source})`,
    '  </entity>',
    '</scene_state>',
  ].join('\n');

const DEAD = '{"encounterId":"e1","state":"dead"}';

describe('scene state: the dead stay dead (#2177)', () => {
  test('a killed creature adds exactly one line', () => {
    const lines = before(DEAD).split('\n');
    lines.splice(2, 0, LINE);
    expect(renderSceneStateFromFacts([fact()])).toBe(lines.join('\n'));
  });

  test('the line appears once when several are dead', () => {
    const out = renderSceneStateFromFacts([fact(), fact({ subjectName: 'dutch pellam' })]);
    expect(out.split(LINE)).toHaveLength(2);
  });

  test.each([
    ['unconscious', fact({ value: { state: 'unconscious', encounterId: 'e1' } })],
    ['only believed dead', fact({ isBelief: true })],
    ['said by prose', fact({ source: 'dm_delta' })],
  ])('adds nothing when %s', (_name, input) => {
    expect(renderSceneStateFromFacts([input])).not.toContain(LINE);
  });

  test('adds nothing for a death the audience does not know, or one still in review', () => {
    for (const hidden of [fact({ knownBy: ['someone'] }), fact({ needsReview: true })]) {
      expect(renderSceneStateFromFacts([hidden])).not.toContain(LINE);
    }
  });

  test('a block with no death is unchanged', () => {
    const alive = fact({ value: 'wary' });
    expect(renderSceneStateFromFacts([alive])).toBe(before('wary'));
  });
});
