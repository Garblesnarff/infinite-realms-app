/**
 * Makes the first-fight balance table (#2083).
 *
 *   DATABASE_URL=<local scratch database with the premade templates> \
 *     bun scripts/first-fight-balance/run.ts --bibles <content repo>/campaign-ideas/Completed
 *
 * Creature numbers come from the campaign bibles (names and numbers only are printed). Each
 * premade hero is built by the app's own seed builder and `CharacterService.create`, read back
 * through the combat data access, and deleted again. It refuses any database that is not on
 * this machine.
 *
 * `--bosses` prints another table (#2281): the boss of each campaign, meaning the creature with the
 * most hit points in its bible, alone against each premade; with bare d20 saves and with the hero's
 * own save bonus.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { eq, sql } from 'drizzle-orm';

import { simulateMany, buildFoes, heroOptions } from './simulate.js';
import { db } from '../../db/client.js';
import { characters, characterStats } from '../../db/schema/index.js';
import { resolveCatalogSpell } from '../../server-bun/src/data/spellData.js';
import { CharacterService } from '../../server-bun/src/services/character-service.js';
import { BOSS_MOVE_ABILITIES } from '../../server-bun/src/services/combat/boss-moves.js';
import { buildCampaignMonsterIndex } from '../../server-bun/src/services/combat/campaign-monster-index.js';
import { STAT_BEARING_CHUNK_TYPES } from '../../server-bun/src/services/combat/campaign-monster-resolution.js';
import {
  getParticipantAbilityProfile,
  listEquippedWeaponProfiles,
} from '../../server-bun/src/services/combat/data-access.js';
import { attackActionSwings } from '../../server-bun/src/services/combat/extra-attack.js';
import { UNARMED_STRIKE } from '../../server-bun/src/services/combat/weapon-catalog.js';
import { abilityModifier } from '../../shared/ability-modifier';
import { racialTraitsOf } from '../../shared/racial-traits';
import { saveBonusOf } from '../../shared/save-bonus';
import { buildStarterCharacterSeed } from '../../src/services/character/starter-character-seeding';
import { chunkCampaignFiles } from '../../tools/lore-keeper-ingest/src/chunker.js';
import { readCampaignFiles } from '../../tools/lore-keeper-ingest/src/parser.js';

import type { Cantrip, DeclaredCreature, Geometry, HeroSheet } from './simulate.js';
import type { CampaignMonsterIndex } from '../../server-bun/src/services/combat/campaign-monster-index.js';
import type { EncounterDifficulty } from '../../server-bun/src/services/combat/encounter-sizing.js';

const RUNS = 1000;
const SEED = 2083;
const BAR = 0.6;

/** Bibles with authored Boss Moves and no premades of their own: whose heroes stand in (#2281). */
const BOSS_MOVE_BIBLES: Record<string, string> = {
  'the-porcelain-court': 'curse-of-the-jersey-devil',
  'winds-of-fortune': 'curse-of-the-jersey-devil',
  'baba-yagas-bargain': 'curse-of-the-jersey-devil',
};

const FIGHTS = JSON.parse(readFileSync(join(import.meta.dir, 'fights.json'), 'utf8')) as Record<
  string,
  { difficulty: EncounterDifficulty; fights: string[][] }
>;

const biblesRoot = process.argv[process.argv.indexOf('--bibles') + 1];
if (!process.argv.includes('--bibles') || !biblesRoot || !existsSync(biblesRoot)) {
  throw new Error('Pass --bibles <content repo>/campaign-ideas/Completed');
}
const host = new URL(process.env.DATABASE_URL ?? 'postgres://unset').hostname;
if (!['localhost', '127.0.0.1'].includes(host)) {
  throw new Error('DATABASE_URL must be a scratch database on this machine');
}

function loadIndex(slug: string): { index: CampaignMonsterIndex; chunks: Array<any> } {
  const directory = readdirSync(biblesRoot!)
    .map((genre) => join(biblesRoot!, genre, slug))
    .find((path) => existsSync(path));
  if (!directory) throw new Error(`No bible for ${slug}`);
  const { chunks } = chunkCampaignFiles(directory, readCampaignFiles(directory));
  const rows = chunks.filter(
    (chunk: any) =>
      chunk.entityName && (STAT_BEARING_CHUNK_TYPES as readonly string[]).includes(chunk.chunkType),
  );
  return { index: buildCampaignMonsterIndex(slug, rows as any), chunks: rows };
}

/** How many of this creature the bible says arrive: what the DM is likely to declare. */
function bibleCount(chunks: Array<any>, name: string): number {
  const chunk = chunks.find((c) => String(c.entityName).toLowerCase() === name.toLowerCase());
  const note = /encounters?\s*\**\s*[:—-]([^\n]*)/i.exec(String(chunk?.content ?? ''))?.[1] ?? '';
  const stated = /\b(?:pack|group|swarm|brood|gang|mob)\s*\((\d+)/i.exec(note)?.[1];
  if (stated) return Number(stated);
  return /\bpair\b/i.test(note) ? 2 : 1;
}

async function buildHero(template: any): Promise<HeroSheet> {
  const userId = 'first-fight-balance';
  const body = buildStarterCharacterSeed(template, template.starter_campaign_id) as any;
  const created = await CharacterService.create(
    userId,
    {
      name: body.name,
      race: body.race,
      subrace: body.subrace,
      class: body.class,
      level: body.level,
      background: body.background,
      skillProficiencies: body.skill_proficiencies,
      languages: body.languages,
      cantrips: body.cantrips,
      knownSpells: body.known_spells,
      preparedSpells: body.prepared_spells,
      totalLevel: body.total_level,
    },
    body.stats,
    body.equipment,
    // The repo's migrations refuse the seed builder's 'trinket' type (The Exile's dark cloak).
    // The type has no part in a fight, so it is filed as plain equipment here.
    body.inventory_items?.map((item: any) =>
      item.item_type === 'trinket' ? { ...item, item_type: 'equipment' } : item,
    ),
    body.subclass,
  );
  try {
    const participant = { characterId: created.id };
    const [profile, weapons, [stats]] = await Promise.all([
      getParticipantAbilityProfile(participant),
      listEquippedWeaponProfiles(participant),
      db.select().from(characterStats).where(eq(characterStats.characterId, created.id)),
    ]);
    const spellAbility = /^(bard|paladin|sorcerer|warlock)$/i.test(body.class)
      ? profile.scores.cha
      : /^(cleric|druid|ranger)$/i.test(body.class)
        ? profile.scores.wis
        : profile.scores.int;
    const cantrips: Cantrip[] = String(body.cantrips ?? '')
      .split(',')
      .map((id) => resolveCatalogSpell(id.trim(), id.trim()))
      .flatMap((spell) => {
        const damageByLevel = spell?.damageByLevel;
        if (!spell || !damageByLevel || !(spell.attackType || spell.saveAbility)) return [];
        const tier = Object.keys(damageByLevel)
          .map(Number)
          .filter((key) => key <= body.level)
          .sort((a, b) => b - a)[0];
        const damageDice =
          damageByLevel[String(tier ?? Math.min(...Object.keys(damageByLevel).map(Number)))];
        if (!damageDice) return [];
        return [
          {
            name: spell.name,
            damageDice,
            damageType: spell.damageType ?? 'force',
            rangeFeet: Number(/\d+/.exec(spell.range ?? '')?.[0] ?? 5),
            ...(spell.saveAbility
              ? { saveAbility: spell.saveAbility.slice(0, 3).toLowerCase() }
              : { attackType: spell.attackType }),
            halfOnSave: spell.saveSuccess === 'half',
          },
        ];
      });
    return {
      name: body.name,
      race: body.race,
      level: body.level,
      maxHp: stats!.maxHitPoints,
      armorClass: stats!.armorClass,
      strength: profile.scores.str!,
      dexterity: profile.scores.dex!,
      spellModifier: abilityModifier(spellAbility ?? 10),
      // As in combat: a hero with nothing equipped strikes unarmed.
      weapons: weapons.length > 0 ? weapons : [{ ...UNARMED_STRIKE }],
      cantrips,
      fightingStyles: profile.fightingStyles,
      swings: attackActionSwings({ class: body.class, level: body.level, classLevels: null }),
      // As in combat: a hero resists what his race resists (#2327).
      resistances: racialTraitsOf(body.race, body.subrace).resistances.map(
        (defense) => defense.damageType,
      ),
      saves: Object.fromEntries(
        BOSS_MOVE_ABILITIES.map((ability) => [ability, saveBonusOf(profile, ability)]),
      ),
    };
  } finally {
    await db.delete(characters).where(eq(characters.id, created.id));
  }
}

async function premades(slug: string): Promise<HeroSheet[]> {
  const found: any = await db.execute(
    sql`SELECT * FROM starter_character_templates WHERE starter_campaign_id = ${slug} ORDER BY name`,
  );
  const templates: any[] = found.rows ?? [...found];
  if (templates.length === 0) throw new Error(`No premade templates for ${slug}`);
  const heroes: HeroSheet[] = [];
  for (const template of templates) heroes.push(await buildHero(template));
  return heroes;
}

const percent = (share: number): string => `${Math.round(share * 100)}%`;

if (process.argv.includes('--bosses')) {
  console.log(`# Boss fights, solo hero (${RUNS} fights each, seed ${SEED})\n`);
  console.log(
    '| Campaign | Boss (alone, scaled for one hero) | Boss Moves | Heroes | Win, bare saves | Win, whole save bonus | Change |',
  );
  console.log('|---|---|---|---|---|---|---|');
  for (const slug of [...Object.keys(FIGHTS), ...Object.keys(BOSS_MOVE_BIBLES)]) {
    const { index } = loadIndex(slug);
    const monsters = [...new Set(index.byKey.values())];
    const names = BOSS_MOVE_BIBLES[slug]
      ? monsters
          .filter((monster) => monster.parsed.bossMoves?.length)
          .map((monster) => monster.entityName)
      : [monsters.sort((a, b) => (b.parsed.maxHp ?? 0) - (a.parsed.maxHp ?? 0))[0]!.entityName];
    const heroes = await premades(BOSS_MOVE_BIBLES[slug] ?? slug);
    for (const name of names) {
      const foes = buildFoes({ index, declared: [{ name, count: 1 }], difficulty: 'medium' });
      const wins = (sheets: HeroSheet[]) =>
        sheets.map((hero) => simulateMany(hero, foes, RUNS, SEED).winShare);
      const mean = (shares: number[]) => shares.reduce((sum, n) => sum + n, 0) / shares.length;
      const before = mean(wins(heroes.map((hero) => ({ ...hero, saves: {} }))));
      const after = mean(wins(heroes));
      const foe = foes[0]!;
      const moves = foe.bossMoves?.map(({ effect }) =>
        'ability' in effect ? `${effect.kind} ${effect.ability}` : effect.kind,
      );
      console.log(
        `| ${slug} | ${foe.name}: AC ${foe.armorClass}, HP ${foe.maxHp}, +${foe.attack.attackBonus}, ${foe.attack.damageDice}+${foe.attack.damageBonus} | ${moves?.join(', ') ?? 'none'} | ${heroes.length}, L${heroes[0]!.level}${BOSS_MOVE_BIBLES[slug] ? ' (stand-ins)' : ''} | ${percent(before)} | ${percent(after)} | ${((after - before) * 100).toFixed(1)} |`,
      );
    }
  }
  process.exit(0);
}

const rows: string[] = [];
const heroRows: string[] = [];
const fightsUnder = { before: 0, after: 0, noMap: 0, anyHero: 0 };

for (const [slug, campaign] of Object.entries(FIGHTS)) {
  const { index, chunks } = loadIndex(slug);
  const heroes = await premades(slug);

  for (const [fightAt, names] of campaign.fights.entries()) {
    const declared: DeclaredCreature[] = names.map((name) => ({
      name,
      count: bibleCount(chunks, name),
    }));
    const run = (soloCap: boolean, geometry: Geometry = 'contact') => {
      const foes = buildFoes({ index, declared, difficulty: campaign.difficulty, soloCap });
      const results = heroes.map((hero) => ({
        hero,
        result: simulateMany(hero, foes, RUNS, SEED, geometry),
      }));
      results.sort((a, b) => a.result.winShare - b.result.winShare);
      return { foes, results, middle: results[Math.floor(results.length / 2)]! };
    };
    const before = run(false);
    const after = run(true);
    const noMap = run(true, 'no-map');
    const { middle } = after;
    const under = after.results.filter((r) => r.result.winShare < BAR);
    if (before.middle.result.winShare < BAR) fightsUnder.before += 1;
    if (middle.result.winShare < BAR) fightsUnder.after += 1;
    if (noMap.middle.result.winShare < BAR) fightsUnder.noMap += 1;
    if (under.length > 0) fightsUnder.anyHero += 1;

    // Numbered seats of one kind share their numbers: print them once, with the count.
    const kinds = new Map<string, number>();
    for (const f of after.foes) {
      const line = `${f.name.replace(/\s+\d+$/, '')}: AC ${f.armorClass}, HP ${f.maxHp}, +${f.attack.attackBonus}, ${f.attack.damageDice}+${f.attack.damageBonus}${f.source === 'generic' ? ' (no stat block)' : ''}`;
      kinds.set(line, (kinds.get(line) ?? 0) + 1);
    }
    const foe = [...kinds].map(([line, n]) => (n > 1 ? `${n}× ${line}` : line)).join('; ');
    const h = middle.hero;
    const weapon = h.weapons[0]!;
    const toHit = Math.max(...after.foes.map((f) => heroOptions(h, f)[0]!.attackBonus));
    const flag = middle.result.winShare < BAR ? ' **UNDER**' : '';
    rows.push(
      `| ${slug} | ${campaign.difficulty} | ${fightAt + 1} | ${before.foes.length} → ${after.foes.length} | ${foe} | ${h.name} L${h.level}, HP ${h.maxHp}, AC ${h.armorClass}, +${toHit}, ${weapon.damageDice} ${weapon.name} | ${percent(before.middle.result.winShare)} → ${percent(middle.result.winShare)}${flag} | ${percent(noMap.middle.result.winShare)} | ${under.length}/${after.results.length} | ${middle.result.medianRounds} | ${percent(middle.result.dropShare)} |`,
    );
    for (const { hero, result } of after.results) {
      heroRows.push(
        `| ${slug} | ${fightAt + 1} | ${hero.name} | ${hero.level} | ${hero.maxHp} | ${hero.armorClass} | ${percent(result.winShare)} | ${result.medianRounds} | ${percent(result.dropShare)} |`,
      );
    }
  }
}

console.log(`# First fights, solo hero (${RUNS} fights each, seed ${SEED})\n`);
console.log(
  `Fights under ${percent(BAR)} for the middle premade: ${fightsUnder.before} before the solo cap, ${fightsUnder.after} after (${fightsUnder.noMap} after with no map). Fights where at least one premade is under ${percent(BAR)} after: ${fightsUnder.anyHero}. Total fights: ${rows.length}.\n`,
);
console.log(
  '| Campaign | Difficulty | Fight | Foes before → after | Foe (after the cap) | Middle premade | Win before → after | Win, no map | Premades under 60% | Rounds | Hero drops |',
);
console.log('|---|---|---|---|---|---|---|---|---|---|---|');
console.log(rows.join('\n'));
console.log('\n## Every premade, after the cap\n');
console.log('| Campaign | Fight | Hero | Level | HP | AC | Win | Rounds | Drops |');
console.log('|---|---|---|---|---|---|---|---|---|');
console.log(heroRows.join('\n'));
process.exit(0);
