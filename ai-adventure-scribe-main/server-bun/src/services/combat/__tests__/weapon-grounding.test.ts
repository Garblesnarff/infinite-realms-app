import { describe, expect, test } from 'bun:test';

import { groundRequestedWeapon, nameLooseWeapon } from '../weapon-grounding.js';

import type { WeaponRuleProfile } from '../combat-rules.js';

/**
 * The rule this file pins: a weapon name read out of narration is a guess, and a guess must
 * never be able to refuse an attack. It may only choose badly, loudly.
 */
const weapon = (over: Partial<WeaponRuleProfile>): WeaponRuleProfile => ({
  id: 'id',
  name: 'Weapon',
  damageDice: '1d6',
  damageType: 'slashing',
  normalRange: 5,
  magicBonus: 0,
  finesse: false,
  ranged: false,
  proficient: true,
  ...over,
});

const LONGBOW = weapon({
  id: 'inv-longbow',
  name: 'Longbow',
  normalRange: 150,
  longRange: 600,
  ranged: true,
  damageDice: '1d8',
});
const SHORTSWORD = weapon({ id: 'inv-shortsword', name: 'Shortsword', finesse: true });
const SHEET = [LONGBOW, SHORTSWORD];

describe('grounding a narrated weapon name against the sheet', () => {
  test('an unclaimed weapon takes the sheet default and is not reported as ungrounded', () => {
    const result = groundRequestedWeapon(null, SHEET);
    expect(result).toMatchObject({ weaponId: 'inv-longbow', grounded: true, requested: null });
  });

  test('a name the sheet backs resolves to that exact row', () => {
    expect(groundRequestedWeapon('shortsword', SHEET)).toMatchObject({
      weaponId: 'inv-shortsword',
      grounded: true,
    });
    // Row ids and display names are both accepted, so every producer of a weapon id agrees.
    expect(groundRequestedWeapon('inv-longbow', SHEET).weaponId).toBe('inv-longbow');
    expect(groundRequestedWeapon('Longbow', SHEET).weaponId).toBe('inv-longbow');
  });

  test('an invented weapon substitutes one of the same attack type, and says so', () => {
    // "Elven greatbow" is not in the SRD, but "greatbow" is not what is matched — the whole
    // slug misses, so there is no type to match and the sheet default stands in.
    const invented = groundRequestedWeapon('elven-greatbow', SHEET);
    expect(invented.grounded).toBe(false);
    expect(invented.requested).toBe('elven-greatbow');

    // A real SRD weapon she does not carry does have a type, and it is honoured: a shortbow
    // claim resolves to her bow, not to the first row that happens to be a sword.
    const swordsFirst = [SHORTSWORD, LONGBOW];
    const shortbow = groundRequestedWeapon('shortbow', swordsFirst);
    expect(shortbow).toMatchObject({ weaponId: 'inv-longbow', grounded: false });
    expect(shortbow.weapon.ranged).toBe(true);

    const rapier = groundRequestedWeapon('rapier', SHEET);
    expect(rapier).toMatchObject({ weaponId: 'inv-shortsword', grounded: false });
    expect(rapier.weapon.ranged).toBe(false);
  });

  test('a character carrying nothing falls back to unarmed strike, never to an error', () => {
    const barehanded = groundRequestedWeapon('greataxe', []);
    expect(barehanded.weapon.name).toBe('Unarmed Strike');
    // Undefined on purpose: unarmed is a rules default, not an equipped row, and passing it on
    // as a weapon id would make resolution reject the very attack this fallback rescued.
    expect(barehanded.weaponId).toBeUndefined();
    expect(barehanded.grounded).toBe(false);
  });

  test('an empty or whitespace claim counts as no claim', () => {
    expect(groundRequestedWeapon('', SHEET).grounded).toBe(true);
    expect(groundRequestedWeapon('   ', SHEET)).toMatchObject({
      weaponId: 'inv-longbow',
      grounded: true,
    });
  });

  test('a punch or unarmed claim is Unarmed Strike even when a rapier is equipped', () => {
    const rapier = weapon({ id: 'inv-rapier', name: 'Rapier', finesse: true });
    const sheet = [rapier];
    for (const claim of [
      'unarmed-strike',
      'unarmed',
      'punch',
      'hit',
      'strike',
      'fist',
      'kick',
      'headbutt',
    ]) {
      const result = groundRequestedWeapon(claim, sheet);
      expect(result.weapon.name).toBe('Unarmed Strike');
      expect(result.weaponId).toBeUndefined();
      expect(result.grounded).toBe(true);
      expect(result.weapon.id).not.toBe('inv-rapier');
    }
  });
});

describe('notEquipped flag (#260)', () => {
  test('marks a requested weapon that is carried but not equipped', () => {
    const handaxe = weapon({ id: 'inv-handaxe', name: 'Handaxe' });
    const crossbow = weapon({ id: 'inv-crossbow', name: 'Light Crossbow', ranged: true });
    const result = groundRequestedWeapon('light-crossbow', [handaxe], [handaxe, crossbow]);
    expect(result.notEquipped).toBe(true);
    expect(result.grounded).toBe(false);
    expect(result.requested).toBe('light-crossbow');
  });

  test('does not mark notEquipped for a weapon the character does not own at all', () => {
    const handaxe = weapon({ id: 'inv-handaxe', name: 'Handaxe' });
    const result = groundRequestedWeapon('elven-greatbow', [handaxe], [handaxe]);
    expect(result.notEquipped).toBe(false);
    expect(result.grounded).toBe(false);
    expect(result.requested).toBe('elven-greatbow');
  });

  test('does not mark notEquipped when the weapon is equipped', () => {
    const crossbow = weapon({ id: 'inv-crossbow', name: 'Light Crossbow', ranged: true });
    const sheet = [crossbow];
    const result = groundRequestedWeapon('light-crossbow', sheet);
    expect(result.notEquipped).toBe(false);
    expect(result.grounded).toBe(true);
  });

  test('does not mark notEquipped when nothing is requested', () => {
    const handaxe = weapon({ id: 'inv-handaxe', name: 'Handaxe' });
    const result = groundRequestedWeapon(null, [handaxe]);
    expect(result.notEquipped).toBe(false);
  });
});

describe('suffix-first sheet names (#260)', () => {
  // Production sheet rows store the SRD's name, "Crossbow, light"; producers claim the
  // same weapon display-first ("light-crossbow", slugified from the roll-request
  // purpose). The matcher compares RESOLVED catalog ids, so the two orders meet — the
  // #260 cases above used a display-order row name and could not see the miss.
  const crossbowRow = weapon({ id: 'inv-crossbow', name: 'Crossbow, light', ranged: true });
  const handaxe = weapon({ id: 'inv-handaxe', name: 'Handaxe' });

  test('grounds a display-order claim against the suffix-first row name', () => {
    for (const claim of ['light-crossbow', 'light crossbow', 'Light Crossbow']) {
      const result = groundRequestedWeapon(claim, [crossbowRow, handaxe]);
      expect(result.grounded).toBe(true);
      expect(result.weaponId).toBe('inv-crossbow');
      expect(result.notEquipped).toBe(false);
    }
  });

  test('marks notEquipped for the same claim when the row is only carried', () => {
    const result = groundRequestedWeapon('light-crossbow', [handaxe], [handaxe, crossbowRow]);
    expect(result.notEquipped).toBe(true);
    expect(result.grounded).toBe(false);
  });

  test('does not ground a different crossbow against the row', () => {
    const result = groundRequestedWeapon('heavy-crossbow', [crossbowRow], [crossbowRow]);
    expect(result.grounded).toBe(false);
    expect(result.notEquipped).toBe(false);
  });

  test('grounds the hand crossbow the same way', () => {
    const handRow = weapon({ id: 'inv-hand-crossbow', name: 'Crossbow, hand', ranged: true });
    const result = groundRequestedWeapon('hand-crossbow', [handRow], [handRow]);
    expect(result.grounded).toBe(true);
    expect(result.weaponId).toBe('inv-hand-crossbow');
  });
});

describe('thrown-range grounding (#1642)', () => {
  test('an unequipped dagger substitutes the melee weapon, not the bow', () => {
    const longsword = weapon({ id: 'inv-longsword', name: 'Longsword' });
    const shortbow = weapon({
      id: 'inv-shortbow',
      name: 'Shortbow',
      normalRange: 80,
      longRange: 320,
      ranged: true,
    });
    const dagger = weapon({
      id: 'inv-dagger',
      name: 'Dagger',
      normalRange: 20,
      longRange: 60,
      ranged: true,
      meleeWeapon: true,
    });
    const result = groundRequestedWeapon(
      'dagger',
      [longsword, shortbow],
      [longsword, shortbow, dagger],
    );
    expect(result.weapon.id).toBe('inv-longsword');
    expect(result.weapon.ranged).toBe(false);
    expect(result.notEquipped).toBe(true);
  });
});

describe('a loose weapon word finds the equipped weapon of that sort (#2236)', () => {
  const javelin = weapon({ id: 'inv-javelin', name: 'Javelin', normalRange: 30 });
  const longsword = weapon({ id: 'inv-longsword', name: 'Longsword' });
  const crossbow = weapon({ id: 'inv-crossbow', name: 'Crossbow, light', ranged: true });
  const longbow = weapon({ id: 'inv-longbow', name: 'Longbow', ranged: true });

  test.each([
    ['sword', 'inv-longsword'],
    ['blade', 'inv-longsword'],
    ['long sword', 'inv-longsword'],
    ['bow', 'inv-longbow'],
    ['arrow', 'inv-longbow'],
    ['light crossbow', 'inv-crossbow'],
    ['bolt', 'inv-crossbow'],
  ])('%s', (word, id) => {
    const equipped = [javelin, crossbow, longbow, longsword];
    expect(groundRequestedWeapon(nameLooseWeapon(word, equipped), equipped)).toMatchObject({
      weaponId: id,
      grounded: true,
    });
  });

  test('a word with no equipped weapon of that sort, and no word, come back unchanged', () => {
    expect(nameLooseWeapon('axe', [javelin, longsword])).toBe('axe');
    expect(nameLooseWeapon('sword', [])).toBe('sword');
    expect(nameLooseWeapon(undefined, [longsword])).toBeUndefined();
  });
});

describe('the weapon of an attack that names none (#2236)', () => {
  // As `candidateToProfile` builds them: a thrown weapon and a bow have a long range.
  const longsword = weapon({ id: 'longsword', name: 'Longsword', normalRange: 5 });
  const glaive = weapon({ id: 'glaive', name: 'Glaive', normalRange: 10, ranged: true });
  const javelin = weapon({
    id: 'javelin',
    name: 'Javelin',
    normalRange: 30,
    longRange: 120,
    ranged: true,
    meleeWeapon: true,
  });
  const dagger = weapon({
    id: 'dagger',
    name: 'Dagger',
    normalRange: 20,
    longRange: 60,
    ranged: true,
    meleeWeapon: true,
  });
  const longbow = weapon({
    id: 'longbow',
    name: 'Longbow',
    normalRange: 150,
    longRange: 600,
    ranged: true,
    rangedWeapon: true,
  });

  test.each([
    // Beside the target: the first that is no bow. The list has the hero's best weapon first (#2396).
    [5, [longsword, javelin], 'longsword'],
    [5, [dagger, longsword], 'dagger'],
    [5, [longbow, dagger, longsword], 'dagger'],
    [5, [longbow, longsword], 'longsword'],
    [10, [javelin, glaive], 'glaive'],
    // Not in reach: a weapon that can reach.
    [30, [longsword, javelin], 'javelin'],
    [10, [longsword, longbow], 'longbow'],
    // Normal range goes before long range.
    [60, [javelin, longbow], 'longbow'],
    [60, [longsword, dagger], 'dagger'],
    // Nothing fits the rule: the first equipped weapon, as before.
    [5, [dagger, longbow], 'dagger'],
    [200, [longsword, javelin], 'longsword'],
    [30, [longsword], 'longsword'],
    [undefined, [javelin, longsword], 'javelin'],
  ] as const)('target at %p ft', (distance, equipped, expected) => {
    expect(groundRequestedWeapon(undefined, [...equipped], [], distance)).toMatchObject({
      weaponId: expected,
      grounded: true,
      requested: null,
    });
  });

  test('a bow with no arrows is not chosen', () => {
    const empty = { ...longbow, missingAmmunition: 'arrows' as const };
    const result = groundRequestedWeapon(null, [longbow, longsword, javelin], [empty], 30);
    expect(result.weaponId).toBe('javelin');
  });

  test.each([
    ['next to the target, a thrown weapon', [longbow, dagger], 5, 'dagger'],
    ['farther away, a weapon to walk up with', [longbow, longsword], 30, 'longsword'],
    ['no other weapon', [longbow], 30, 'longbow'],
  ] as const)('a first bow with no arrows: %s', (_name, equipped, distance, expected) => {
    const empty = { ...longbow, missingAmmunition: 'arrows' as const };
    const result = groundRequestedWeapon(null, [...equipped], [empty], distance);
    expect(result.weaponId).toBe(expected);
  });

  // The best weapon is first on the list. The Attack button walks up with it (#2396).
  test.each([
    ['walks up, no long throw', [longsword, dagger], 30, true, 'longsword'],
    ['throws when he cannot get there', [longsword, dagger], 30, false, 'dagger'],
    ['throws at normal range', [longsword, javelin], 30, true, 'javelin'],
    ['throws his best weapon, which is a thrown one', [dagger, longsword], 30, true, 'dagger'],
    ['shoots a bow at normal range', [longsword, longbow], 30, true, 'longbow'],
  ] as const)('%s', (_name, equipped, distance, canWalk, expected) => {
    const result = groundRequestedWeapon(null, [...equipped], [], distance, () => canWalk);
    expect(result.weaponId).toBe(expected);
  });

  test('a named weapon is never changed by the distance', () => {
    const result = groundRequestedWeapon('javelin', [javelin, longsword], [], 5);
    expect(result.weaponId).toBe('javelin');
  });

  test('bare hands stay bare hands', () => {
    expect(groundRequestedWeapon(undefined, [], [], 30).weapon.name).toBe('Unarmed Strike');
  });
});
