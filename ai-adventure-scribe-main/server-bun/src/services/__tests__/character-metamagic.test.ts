/**
 * #1233: the stored Metamagic list is read fail closed and checked against the 2014 cap. The cap
 * is 2 at Sorcerer 3, 3 at 10, 4 at 17; an unknown id, a duplicate, or no envelope reads as no
 * options. A list over the cap reads as what the level allows (#2261).
 */
import { describe, expect, test } from 'bun:test';

import { metamagicOptionCap } from '../../../../shared/metamagic-options';
import {
  checkEnvelopeMetamagic,
  checkMetamagicRepick,
  metamagicOptionsFromEnvelope,
} from '../character-metamagic';

const envelope = (options: unknown) => JSON.stringify({ traits: [], metamagicOptions: options });

describe('metamagic cap and reads (#1233)', () => {
  test('the 2014 cap by Sorcerer level', () => {
    expect([2, 3, 9, 10, 16, 17, 20].map(metamagicOptionCap)).toEqual([0, 2, 2, 3, 3, 4, 4]);
  });

  test('a list within the cap is read in stored order', () => {
    expect(metamagicOptionsFromEnvelope(envelope(['quickened', 'careful']), 3)).toEqual([
      'quickened',
      'careful',
    ]);
  });

  test('three options at level 3 read as two, those of the game first, and fail the write check', () => {
    const three = envelope(['careful', 'distant', 'quickened']);
    expect(metamagicOptionsFromEnvelope(three, 3)).toEqual(['distant', 'quickened']);
    expect(metamagicOptionsFromEnvelope(three, 2)).toEqual([]);
    expect(checkEnvelopeMetamagic(three, 3).ok).toBe(false);
    expect(metamagicOptionsFromEnvelope(envelope(['quickened', 'careful', 'subtle']), 10)).toEqual([
      'quickened',
      'careful',
      'subtle',
    ]);
  });

  test('an unknown id, a duplicate, or a non-list reads as none', () => {
    expect(metamagicOptionsFromEnvelope(envelope(['haste']), 3)).toEqual([]);
    expect(metamagicOptionsFromEnvelope(envelope(['quickened', 'quickened']), 3)).toEqual([]);
    expect(metamagicOptionsFromEnvelope(envelope('quickened'), 3)).toEqual([]);
  });

  test('no envelope, legacy text, or a level below 3 reads as none', () => {
    expect(metamagicOptionsFromEnvelope(null, 3)).toEqual([]);
    expect(metamagicOptionsFromEnvelope('plain notes', 3)).toEqual([]);
    expect(metamagicOptionsFromEnvelope(envelope(['quickened']), 2)).toEqual([]);
  });

  test('an envelope with no metamagic key always passes the write check', () => {
    expect(checkEnvelopeMetamagic(JSON.stringify({ traits: ['x'] }), 1).ok).toBe(true);
  });

  test('a first pick is accepted when no list is stored', () => {
    expect(checkMetamagicRepick(null, envelope(['quickened', 'careful']), 3).ok).toBe(true);
    expect(
      checkMetamagicRepick(JSON.stringify({ traits: [] }), envelope(['quickened']), 3).ok,
    ).toBe(true);
  });

  test('the same list is accepted, in any order', () => {
    const stored = envelope(['quickened', 'careful']);
    expect(checkMetamagicRepick(stored, envelope(['quickened', 'careful']), 3).ok).toBe(true);
    expect(checkMetamagicRepick(stored, envelope(['careful', 'quickened']), 3).ok).toBe(true);
  });

  test('a swap is refused', () => {
    const verdict = checkMetamagicRepick(
      envelope(['quickened', 'careful']),
      envelope(['quickened', 'subtle']),
      3,
    );
    expect(verdict.ok).toBe(false);
  });

  test('a shrink and a removal are refused', () => {
    const stored = envelope(['quickened', 'careful']);
    expect(checkMetamagicRepick(stored, envelope(['quickened']), 10).ok).toBe(false);
    expect(checkMetamagicRepick(stored, JSON.stringify({ traits: [] }), 10).ok).toBe(false);
  });

  test('a grow is accepted only when the cap allows more: level 10 yes, level 3 no', () => {
    const stored = envelope(['quickened', 'careful']);
    expect(checkMetamagicRepick(stored, envelope(['quickened', 'careful', 'subtle']), 10).ok).toBe(
      true,
    );
    expect(checkMetamagicRepick(stored, envelope(['quickened', 'careful', 'subtle']), 3).ok).toBe(
      false,
    );
  });

  test('a grow that keeps every stored option and adds one at 17th level is accepted', () => {
    const stored = envelope(['quickened', 'careful', 'subtle']);
    expect(
      checkMetamagicRepick(stored, envelope(['quickened', 'careful', 'subtle', 'twinned']), 17).ok,
    ).toBe(true);
  });

  // #2261: an option that is not in the game may go, one time, for one that is.
  test.each<[string, string[], string[], number, boolean]>([
    ['one out, one in', ['quickened', 'careful'], ['quickened', 'empowered'], 3, true],
    ['two out, two in', ['subtle', 'careful'], ['distant', 'empowered'], 3, true],
    [
      'a second swap of the same place',
      ['quickened', 'empowered'],
      ['quickened', 'distant'],
      3,
      false,
    ],
    [
      'for another option not in the game',
      ['quickened', 'careful'],
      ['quickened', 'subtle'],
      3,
      false,
    ],
    ['two out, one good and one bad in', ['subtle', 'careful'], ['distant', 'twinned'], 3, false],
    [
      'an option of the game given away',
      ['quickened', 'careful'],
      ['careful', 'distant'],
      3,
      false,
    ],
    ['out with nothing in', ['quickened', 'careful'], ['quickened'], 3, false],
    [
      'a swap and a new option at 10th level',
      ['quickened', 'careful'],
      ['quickened', 'distant', 'empowered'],
      10,
      true,
    ],
    [
      'a swap and one too many at 3rd level',
      ['quickened', 'careful'],
      ['quickened', 'distant', 'empowered'],
      3,
      false,
    ],
    ['the same option two times', ['subtle', 'careful'], ['distant', 'distant'], 3, false],
  ])('swap, %s', (_name, stored, next, level, ok) => {
    const verdict = checkMetamagicRepick(envelope(stored), envelope(next), level);
    expect(verdict.ok && checkEnvelopeMetamagic(envelope(next), level).ok).toBe(ok);
  });
});
