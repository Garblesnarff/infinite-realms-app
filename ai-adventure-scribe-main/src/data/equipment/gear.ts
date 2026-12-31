import type { Equipment } from './types';

export const adventuringGear: Equipment[] = [
  {
    id: 'arrows-20',
    name: 'Arrows (20)',
    category: 'gear',
    cost: { amount: 1, currency: 'gp' },
    weight: 1,
    description: 'A bundle of 20 arrows for use with a bow.',
  },
  {
    id: 'bolts-20',
    name: 'Crossbow Bolts (20)',
    category: 'gear',
    cost: { amount: 1, currency: 'gp' },
    weight: 1.5,
    description: 'A bundle of 20 crossbow bolts for use with a crossbow.',
  },
  {
    id: 'backpack',
    name: 'Backpack',
    category: 'gear',
    cost: { amount: 2, currency: 'gp' },
    weight: 5,
    description: 'A leather pack with shoulder straps. Can hold 1 cubic foot or 30 pounds of gear.',
  },
  {
    id: 'bedroll',
    name: 'Bedroll',
    category: 'gear',
    cost: { amount: 1, currency: 'gp' },
    weight: 7,
    description: 'A sleeping bag and blanket for rest during travel.',
  },
  {
    id: 'rope-hemp',
    name: 'Rope, Hemp (50 feet)',
    category: 'gear',
    cost: { amount: 2, currency: 'gp' },
    weight: 10,
    description: 'Hemp rope has 2 hit points and can be burst with a DC 17 Strength check.',
  },
  {
    id: 'torch',
    name: 'Torch',
    category: 'gear',
    cost: { amount: 1, currency: 'cp' },
    weight: 1,
    description:
      'A torch burns for 1 hour, providing bright light in a 20-foot radius and dim light for an additional 20 feet.',
  },
  {
    id: 'rations',
    name: 'Rations (1 day)',
    category: 'consumable',
    cost: { amount: 2, currency: 'sp' },
    weight: 2,
    description: 'Rations consist of dry foods suitable for extended travel.',
  },
  {
    id: 'waterskin',
    name: 'Waterskin',
    category: 'gear',
    cost: { amount: 2, currency: 'gp' },
    weight: 5,
    description: 'A waterskin can hold 4 pints of liquid.',
  },
  {
    id: 'thieves-tools',
    name: "Thieves' Tools",
    category: 'tool',
    cost: { amount: 25, currency: 'gp' },
    weight: 1,
    description:
      'This set of tools includes a small file, a set of lock picks, a small mirror mounted on a metal handle, a set of narrow-bladed scissors, and a pair of pliers.',
  },
  {
    id: 'healers-kit',
    name: "Healer's Kit",
    category: 'tool',
    cost: { amount: 5, currency: 'gp' },
    weight: 3,
    description:
      'This kit has ten uses. As an action, you can expend one use of the kit to stabilize a creature that has 0 hit points.',
  },
  // SRD 5.1 starting gear. The weight of a pack is the sum of what is in it.
  {
    id: 'burglars-pack',
    name: "Burglar's Pack",
    category: 'gear',
    cost: { amount: 16, currency: 'gp' },
    weight: 47.5,
    description:
      'A backpack, 1,000 ball bearings, 10 feet of string, a bell, 5 candles, a crowbar, a hammer, 10 pitons, a hooded lantern, 2 flasks of oil, 5 days of rations, a tinderbox, a waterskin and 50 feet of rope.',
  },
  {
    id: 'diplomats-pack',
    name: "Diplomat's Pack",
    category: 'gear',
    cost: { amount: 39, currency: 'gp' },
    weight: 36,
    description:
      'A chest, 2 cases for maps and scrolls, fine clothes, a bottle of ink, an ink pen, a lamp, 2 flasks of oil, 5 sheets of paper, a vial of perfume, sealing wax and soap.',
  },
  {
    id: 'dungeoneers-pack',
    name: "Dungeoneer's Pack",
    category: 'gear',
    cost: { amount: 12, currency: 'gp' },
    weight: 61.5,
    description:
      'A backpack, a crowbar, a hammer, 10 pitons, 10 torches, a tinderbox, 10 days of rations, a waterskin and 50 feet of rope.',
  },
  {
    id: 'entertainers-pack',
    name: "Entertainer's Pack",
    category: 'gear',
    cost: { amount: 40, currency: 'gp' },
    weight: 38,
    description:
      'A backpack, a bedroll, 2 costumes, 5 candles, 5 days of rations, a waterskin and a disguise kit.',
  },
  {
    id: 'explorers-pack',
    name: "Explorer's Pack",
    category: 'gear',
    cost: { amount: 10, currency: 'gp' },
    weight: 59,
    description:
      'A backpack, a bedroll, a mess kit, a tinderbox, 10 torches, 10 days of rations, a waterskin and 50 feet of rope.',
  },
  {
    id: 'priests-pack',
    name: "Priest's Pack",
    category: 'gear',
    cost: { amount: 19, currency: 'gp' },
    weight: 18,
    description:
      'A backpack, a blanket, 10 candles, a tinderbox, an alms box, 2 blocks of incense, a censer, vestments, 2 days of rations and a waterskin.',
  },
  {
    id: 'scholars-pack',
    name: "Scholar's Pack",
    category: 'gear',
    cost: { amount: 40, currency: 'gp' },
    weight: 10,
    description:
      'A backpack, a book of lore, a bottle of ink, an ink pen, 10 sheets of parchment, a little bag of sand and a small knife.',
  },
  {
    id: 'component-pouch',
    name: 'Component pouch',
    category: 'gear',
    cost: { amount: 25, currency: 'gp' },
    weight: 2,
    description:
      'A small belt pouch with the material components of your spells, except those that have a cost.',
  },
  {
    id: 'spellbook',
    name: 'Spellbook',
    category: 'gear',
    cost: { amount: 50, currency: 'gp' },
    weight: 3,
    description: "A leather-bound book with 100 pages for a wizard's spells.",
  },
  {
    id: 'holy-symbol-amulet',
    name: 'Amulet (holy symbol)',
    category: 'gear',
    cost: { amount: 5, currency: 'gp' },
    weight: 1,
    description: 'A sign of your god. A cleric or a paladin can use it as a spellcasting focus.',
  },
  {
    id: 'druidic-focus-mistletoe',
    name: 'Sprig of mistletoe (druidic focus)',
    category: 'gear',
    cost: { amount: 1, currency: 'gp' },
    weight: 0,
    description: 'A druid can use it as a spellcasting focus.',
  },
  {
    id: 'lute',
    name: 'Lute',
    category: 'gear',
    cost: { amount: 35, currency: 'gp' },
    weight: 2,
    description: 'A stringed instrument. A bard can use it as a spellcasting focus.',
  },
];
