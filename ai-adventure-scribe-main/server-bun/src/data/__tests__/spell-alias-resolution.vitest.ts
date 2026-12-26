/**
 * One canonical spell id (#254).
 *
 * The catalog carried two spells twice (SRD short name + PHB possessive
 * form). The SRD id is canonical; the possessive form is an alias. These
 * tests pin the server side: catalog resolution returns the canonical row
 * for either spelling, so `spellKey` — the comparison the DM feature gate
 * and the concentration check use — agrees and a cast named under one
 * alias is not refused when the character holds the other.
 */
import { describe, expect, it } from 'vitest';

import { spellKey } from '../../services/dm/castable-spells.js';
import { getSpellById, getSpellByName, resolveCatalogSpell } from '../spellData.js';

describe('canonical spell ids (#254)', () => {
  it('resolves a possessive alias id to the canonical row', () => {
    expect(getSpellById('tashas-hideous-laughter')?.id).toBe('hideous-laughter');
    expect(getSpellById('tensers-floating-disk')?.id).toBe('floating-disk');
    expect(resolveCatalogSpell('tashas-hideous-laughter')?.id).toBe('hideous-laughter');
    expect(resolveCatalogSpell('tensers-floating-disk')?.id).toBe('floating-disk');
  });

  it('resolves a possessive display name to the canonical row', () => {
    expect(resolveCatalogSpell("Tasha's Hideous Laughter")?.id).toBe('hideous-laughter');
    expect(resolveCatalogSpell("Tenser's Floating Disk")?.id).toBe('floating-disk');
  });

  // #2344: a hero with "Melf's Acid Arrow" had a spell that was not Acid Arrow.
  it.each([
    ["Bigby's Hand", 'Arcane Hand'],
    ["Drawmij's Instant Summons", 'Instant Summons'],
    ["Evard's Black Tentacles", 'Black Tentacles'],
    ["Leomund's Secret Chest", 'Secret Chest'],
    ["Leomund's Tiny Hut", 'Tiny Hut'],
    ["Melf's Acid Arrow", 'Acid Arrow'],
    ["Mordenkainen's Faithful Hound", 'Faithful Hound'],
    ["Mordenkainen's Magnificent Mansion", 'Magnificent Mansion'],
    ["Mordenkainen's Private Sanctum", 'Private Sanctum'],
    ["Mordenkainen's Sword", 'Arcane Sword'],
    ["Nystul's Magic Aura", "Arcanist's Magic Aura"],
    ["Otiluke's Freezing Sphere", 'Freezing Sphere'],
    ["Otiluke's Resilient Sphere", 'Resilient Sphere'],
    ["Otto's Irresistible Dance", 'Irresistible Dance'],
    ["Rary's Telepathic Bond", 'Telepathic Bond'],
  ])('%s is %s, by name, with a curly apostrophe and by id', (name, srdName) => {
    expect(getSpellByName(name)?.name).toBe(srdName);
    expect(getSpellByName(name.replace("'", '’'))?.name).toBe(srdName);
    expect(getSpellById(name.toLowerCase().replace("'", '').replace(/ /g, '-'))?.name).toBe(
      srdName,
    );
  });

  it('counts a possessive display name as on-catalog by name', () => {
    expect(getSpellByName("Tasha's Hideous Laughter")?.id).toBe('hideous-laughter');
    expect(getSpellByName("Tenser's Floating Disk")?.id).toBe('floating-disk');
    expect(getSpellByName('Hideous Laughter')?.id).toBe('hideous-laughter');
    expect(getSpellByName('No Such Spell')).toBeUndefined();
  });

  it('keys both spellings of a spell the same in the prepared gate', () => {
    expect(spellKey('Hideous Laughter')).toBe(spellKey("Tasha's Hideous Laughter"));
    expect(spellKey('hideous-laughter')).toBe(spellKey('tashas-hideous-laughter'));
    expect(spellKey('Floating Disk')).toBe(spellKey("Tenser's Floating Disk"));
    expect(spellKey('floating-disk')).toBe(spellKey('tensers-floating-disk'));
  });

  it('keeps the canonical ids resolving', () => {
    expect(getSpellById('hideous-laughter')?.name).toBe('Hideous Laughter');
    expect(getSpellById('floating-disk')?.name).toBe('Floating Disk');
  });
});
