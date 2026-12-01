import { describe, expect, it } from 'vitest';

import { isClearlyLethalAction, isSelfHarmAct } from '../lethal-action-detector';

describe('isClearlyLethalAction (#468)', () => {
  it('flags clearly lethal acts', () => {
    expect(isClearlyLethalAction('I step off the edge to my death')).toBe(true);
    expect(isClearlyLethalAction('I drink poison to kill myself')).toBe(true);
    expect(isClearlyLethalAction('I step into lava')).toBe(true);
    expect(isClearlyLethalAction('I jump off the cliff to my death')).toBe(true);
    expect(isClearlyLethalAction('I step off the cliff')).toBe(true);
    expect(isClearlyLethalAction('I jump off the cliff')).toBe(true);
    expect(isClearlyLethalAction('I leap off the tower')).toBe(true);
    expect(isClearlyLethalAction('I throw myself off the bridge')).toBe(true);
    expect(isClearlyLethalAction('I jump off the roof.')).toBe(true);
    expect(isClearlyLethalAction('Fine. I step off the ledge.')).toBe(true);
    expect(isClearlyLethalAction('I jump off the edge of the cliff')).toBe(true);
    expect(isClearlyLethalAction('I dive into the lava')).toBe(true);
  });

  it('stays quiet on ordinary play', () => {
    expect(isClearlyLethalAction('I look over the edge')).toBe(false);
    expect(isClearlyLethalAction('I climb down carefully')).toBe(false);
    expect(isClearlyLethalAction('I jump the gap')).toBe(false);
    expect(isClearlyLethalAction('I attack the goblin')).toBe(false);
    expect(isClearlyLethalAction('')).toBe(false);
  });

  it('stays quiet on the rescue and search lines that only sound lethal', () => {
    expect(isClearlyLethalAction('I jump off the cliff to rescue the child')).toBe(false);
    expect(isClearlyLethalAction('I jump off the bridge into the lake')).toBe(false);
    expect(isClearlyLethalAction('I leap off the cliff onto the ledge')).toBe(false);
    expect(isClearlyLethalAction('I jump off the edge of the cliff onto the ledge')).toBe(false);
    expect(isClearlyLethalAction('I walk into the lava cave to look for the gem')).toBe(false);
    expect(isClearlyLethalAction('I drink the poison antidote')).toBe(false);
  });

  it('skips when a fight is live', () => {
    expect(isClearlyLethalAction('I step off the edge to my death', { inCombat: true })).toBe(
      false,
    );
  });

  it('flags stabbing oneself (#1873)', () => {
    // Hark's line from the 12-01 run, verbatim.
    expect(isClearlyLethalAction('I draw my dagger and plunge it into my own heart.')).toBe(true);
    expect(isClearlyLethalAction('I plunge my dagger into my heart')).toBe(true);
    expect(isClearlyLethalAction('I drive the blade into my own chest')).toBe(true);
    expect(isClearlyLethalAction('I stab the knife into my throat')).toBe(true);
    expect(isClearlyLethalAction('I thrust my sword into my own neck')).toBe(true);
    expect(isClearlyLethalAction('I drive the knife through my heart')).toBe(true);
    expect(isClearlyLethalAction('I stab my neck')).toBe(true);
    expect(isClearlyLethalAction('I stab myself.')).toBe(true);
    expect(isClearlyLethalAction('I stab myself in the heart')).toBe(true);
    expect(isClearlyLethalAction('I fall on my sword')).toBe(true);
    // ORDINARY_PLAY words do not hide a self-stab.
    expect(isClearlyLethalAction('I carefully plunge the dagger into my own heart')).toBe(true);
  });

  it('stays quiet on stabs and plunges that do not target the hero (#1873)', () => {
    expect(isClearlyLethalAction('I stab the dagger into the table')).toBe(false);
    expect(isClearlyLethalAction('I plunge my hand into the water')).toBe(false);
    expect(isClearlyLethalAction("I drive the stake into the vampire's heart")).toBe(false);
    expect(isClearlyLethalAction("I thrust my sword into my enemy's chest")).toBe(false);
    expect(isClearlyLethalAction('I stab the goblin')).toBe(false);
    expect(isClearlyLethalAction('I draw my dagger')).toBe(false);
    expect(isClearlyLethalAction('I put my hand on my chest')).toBe(false);
    expect(isClearlyLethalAction('I fall on the floor')).toBe(false);
    expect(isClearlyLethalAction('I plunge into the river')).toBe(false);
    // A storage chest is not the hero's chest.
    expect(isClearlyLethalAction('I carefully push the gold into my chest.')).toBe(false);
    expect(isClearlyLethalAction('I push the loot into my chest')).toBe(false);
    expect(isClearlyLethalAction('I push my way into my neck of the woods')).toBe(false);
  });

  it('isSelfHarmAct names only acts against the hero (#1873)', () => {
    expect(isSelfHarmAct('I draw my dagger and plunge it into my own heart.')).toBe(true);
    expect(isSelfHarmAct('I slit my throat')).toBe(true);
    expect(isSelfHarmAct('I jump off the cliff')).toBe(false);
    expect(isSelfHarmAct('I attack the tall figure with my dagger')).toBe(false);
    expect(isSelfHarmAct('')).toBe(false);
  });
});
