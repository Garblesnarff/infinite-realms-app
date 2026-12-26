import { armor } from './armor';
import { allEquipment, resolveEquipmentById } from './resolver';
import { weapons } from './weapons';

export { normalizeEquipmentLookupKey } from './resolver';

import type { Equipment } from './types';

import magicItemData from '@/data/srd/magic-items.json';
import startingEquipmentData from '@/data/srd/starting-equipment.json';
import logger from '@/lib/logger';

export const magicItems = magicItemData as Equipment[];

export function getEquipmentByCategory(category: Equipment['category']): Equipment[] {
  return allEquipment.filter((item) => item.category === category);
}

export function getWeaponsByType(weaponType: 'simple' | 'martial'): Equipment[] {
  return weapons.filter((weapon) => weapon.weaponType === weaponType);
}

export function getArmorByType(armorType: 'light' | 'medium' | 'heavy'): Equipment[] {
  return armor.filter((a) => a.armorType === armorType);
}

export function convertCurrency(
  amount: number,
  fromCurrency: Equipment['cost']['currency'],
  toCurrency: Equipment['cost']['currency'],
): number {
  const rates: Record<Equipment['cost']['currency'], number> = {
    cp: 1,
    sp: 10,
    ep: 50,
    gp: 100,
    pp: 1000,
  };
  const valueInCopper = amount * rates[fromCurrency];
  return valueInCopper / rates[toCurrency];
}

export function formatCurrency(cost: Equipment['cost']): string {
  const { amount, currency } = cost;
  return `${amount} ${currency}`;
}

const times = (count: number, id: string): string[] => Array<string>(count).fill(id);

export function getStartingEquipment(className: string): Equipment[] {
  const classId = className.toLowerCase();
  // The SRD 5.1 lists (starting-equipment.json has every choice), one choice of each kind. The first
  // weapon is the one in hand (`withStartingPackageEquipped`). Fighter and Wizard also keep the second
  // of two choices, which they had before (#2373).
  const packages: Record<string, string[]> = {
    barbarian: ['greataxe', 'handaxe', 'handaxe', ...times(4, 'javelin'), 'explorers-pack'],
    bard: ['leather-armor', 'rapier', 'dagger', 'lute', 'entertainers-pack'],
    cleric: [
      'scale-mail',
      'shield',
      'mace',
      'light-crossbow',
      'bolts-20',
      'holy-symbol-amulet',
      'priests-pack',
    ],
    druid: ['leather-armor', 'shield', 'scimitar', 'druidic-focus-mistletoe', 'explorers-pack'],
    fighter: [
      'chain-mail',
      'shield',
      'longsword',
      'handaxe',
      'handaxe',
      'light-crossbow',
      'bolts-20',
      'dungeoneers-pack',
    ],
    monk: ['shortsword', ...times(10, 'dart'), 'explorers-pack'],
    paladin: [
      'chain-mail',
      'shield',
      'longsword',
      ...times(5, 'javelin'),
      'holy-symbol-amulet',
      'priests-pack',
    ],
    ranger: ['leather-armor', 'shortsword', 'shortsword', 'longbow', 'arrows-20', 'explorers-pack'],
    rogue: [
      'leather-armor',
      'rapier',
      'dagger',
      'dagger',
      'thieves-tools',
      'shortbow',
      'arrows-20',
      'burglars-pack',
    ],
    sorcerer: [
      'dagger',
      'dagger',
      'light-crossbow',
      'bolts-20',
      'component-pouch',
      'dungeoneers-pack',
    ],
    warlock: [
      'leather-armor',
      'dagger',
      'dagger',
      'quarterstaff',
      'light-crossbow',
      'bolts-20',
      'component-pouch',
      'scholars-pack',
    ],
    wizard: ['quarterstaff', 'dagger', 'spellbook', 'component-pouch', 'scholars-pack'],
  };
  const equipmentIds = packages[classId] || [];

  // ⚡ Bolt: Using pre-calculated Map to avoid O(N) allocation on every call.
  return equipmentIds.map(
    (id) =>
      resolveEquipmentById(id) || {
        id,
        name: id.replace('-', ' ').replace(/\b\w/g, (l) => l.toUpperCase()),
        category: 'gear' as const,
        cost: { amount: 0, currency: 'gp' as const },
        description: `Starting ${className} equipment`,
      },
  );
}

export interface StartingEquipmentAlternative {
  label: string;
  items: Array<{ equipment: Equipment; quantity: number }>;
}

export interface StartingEquipmentChoice {
  description: string;
  alternatives: StartingEquipmentAlternative[];
}

type SrdOption = {
  option_type: 'counted_reference' | 'choice' | 'multiple';
  count?: number;
  of?: { index: string; name: string };
  items?: SrdOption[];
  choice?: {
    desc: string;
    from: { equipment_category?: { index: string }; options?: SrdOption[] };
  };
};

type SrdStartingClass = {
  id: string;
  fixed: Array<{ id: string; name: string; quantity: number }>;
  choices: Array<{ desc: string; from: { options: SrdOption[] } }>;
};

const startingClasses = startingEquipmentData as SrdStartingClass[];

function equipmentOrPlaceholder(id: string, name: string): Equipment {
  const equipment = resolveEquipmentById(id);
  if (equipment) return equipment;

  logger.error('Unknown starting equipment id from SRD data', { id, name });
  return {
    id,
    name,
    category: 'gear',
    cost: { amount: 0, currency: 'gp' },
    description: 'SRD starting equipment',
  };
}

function expandOption(option: SrdOption): StartingEquipmentAlternative[] {
  if (option.option_type === 'counted_reference' && option.of) {
    return [
      {
        label: `${option.count ?? 1}× ${option.of.name}`,
        items: [
          {
            equipment: equipmentOrPlaceholder(option.of.index, option.of.name),
            quantity: option.count ?? 1,
          },
        ],
      },
    ];
  }
  if (option.option_type === 'multiple') {
    const expanded = (option.items ?? []).flatMap(expandOption);
    return [
      {
        label: expanded.map((item) => item.label).join(' + '),
        items: expanded.flatMap((item) => item.items),
      },
    ];
  }
  const nested = option.choice?.from;
  if (nested?.options) return nested.options.flatMap(expandOption);
  const category = nested?.equipment_category?.index ?? '';
  const candidates = category.includes('martial')
    ? weapons.filter((item) => item.weaponType === 'martial')
    : category.includes('simple')
      ? weapons.filter((item) => item.weaponType === 'simple')
      : category.includes('weapon')
        ? weapons
        : allEquipment;
  return candidates.map((equipment) => ({
    label: equipment.name,
    items: [{ equipment, quantity: 1 }],
  }));
}

export function getStartingEquipmentChoices(className: string): {
  fixed: Array<{ equipment: Equipment; quantity: number }>;
  choices: StartingEquipmentChoice[];
} {
  const entry = startingClasses.find((item) => item.id === className.toLowerCase());
  if (!entry) return { fixed: [], choices: [] };
  return {
    fixed: entry.fixed.map((item) => ({
      equipment: equipmentOrPlaceholder(item.id, item.name),
      quantity: item.quantity,
    })),
    choices: entry.choices.map((choice) => ({
      description: choice.desc,
      alternatives: choice.from.options.flatMap(expandOption),
    })),
  };
}
