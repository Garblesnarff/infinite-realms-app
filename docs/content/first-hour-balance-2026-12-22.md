# First-hour balance audit of the published campaigns

Date: 2026-12-22. Read-only. No bible, seed or engine file changed. Refs #2083, #2062, #572.
App code and seeds: measured at `b29176048f71e0b470216381627b6deef7ac3c75`; the branch starts at `a75b7b3e60df`, and the commits between do not change combat, ingest or seed files. Bibles: `infinite-realms-clean` at `fbea810a`.

**Bottom line:** With one creature of each named kind, 13 of 63 opening fights are UNFAIR for at least one pregenerated hero, in 7 of 21 campaigns. In 3 of them the sturdiest hero also wins less than half of the time. If the DM seats the bible's pack size, 36 more fights become UNFAIR, and only 1 of 21 campaigns has no UNFAIR opening fight.

The pack size is the largest risk. 44 opening fights have a pack note above 1 (Abyssal Descent excluded). The engine does not set that count in a medium campaign: the DM does.

### A. UNFAIR with one creature of each named kind, worst first

| # | Campaign, fight | Creatures seated | Pregens UNFAIR | Sturdiest wins | Frailest wins | Smallest tested change |
|---|---|---|---|---|---|---|
| 1 | Abyssal Descent, fight 2 | 3 x The Chiropteran Hulk | 5 of 5 | 2% (The Veteran, L1) | 0% (The Scholar, L1) | Set difficulty to medium (1 creature) AND raise the heroes to level 5 (weakest wins 81%), or set medium AND The Chiropteran Hulk authored HP 80 to 32 (weakest wins 56%). |
| 2 | The Eternal Feast, fight 3 | 1 x Freezer Burn Elemental | 5 of 5 | 9% (The Faithful, L1) | 9% (The Storyteller, L1) | Freezer Burn Elemental authored HP 110 to 33 (weakest wins 61%); or first meeting at hero level 5 or later (weakest wins 51%). |
| 3 | Curse of the Jersey Devil, fight 3 | 1 x Young Jersey Devil | 5 of 5 | 30% (The Furnace-Born, L1) | 0% (The Almanac-Keeper, L1) | first meeting at hero level 9 or later (weakest wins 53%). |
| 4 | Academy of Arcane Gastronomy, fight 3 | 1 x Sour Knight, 1 x The Bitter End Mercenary | 5 of 6 | 50% (The Gourmand, L1) | 0% (The Apprentice, L1) | seat one Sour Knight only AND Sour Knight authored HP 60 to 30 (weakest wins 54%); or first meeting at hero level 5 or later (weakest wins 60%). |
| 5 | Academy of Arcane Gastronomy, fight 2 | 1 x Sugar-Golem | 4 of 6 | 63% (The Gourmand, L1) | 1% (The Apprentice, L1) | Sugar-Golem authored HP 100 to 25 (weakest wins 64%); or first meeting at hero level 5 or later (weakest wins 74%). |
| 6 | Abyssal Descent, fight 3 | 3 x The Light-Eater | 2 of 5 | 72% (The Veteran, L1) | 4% (The Scholar, L1) | Set the campaign difficulty from hard to medium (the engine then seats 1 creature). Weakest hero wins 84%. |
| 7 | Curse of the Jersey Devil, fight 2 | 1 x Devil's Blood Hound | 4 of 5 | 84% (The Furnace-Born, L1) | 2% (The Almanac-Keeper, L1) | Devil's Blood Hound authored HP 90 to 22 (weakest wins 56%); or first meeting at hero level 5 or later (weakest wins 88%). |
| 8 | Academy of Arcane Gastronomy, fight 1 | 1 x Flavor-Elemental (Corrupted) | 2 of 6 | 84% (The Gourmand, L1) | 5% (The Apprentice, L1) | Flavor-Elemental (Corrupted) authored HP 80 to 32 (weakest wins 52%); or first meeting at hero level 5 or later (weakest wins 83%). |
| 9 | Curse of the Jersey Devil, fight 1 | 1 x Feral Bog Hound | 1 of 5 | 93% (The Furnace-Born, L1) | 12% (The Almanac-Keeper, L1) | Feral Bog Hound authored HP 60 to 24 (weakest wins 56%); or first meeting at hero level 5 or later (weakest wins 92%). |
| 10 | The Sown Field, fight 2 | 1 x Spring Serpent | 1 of 5 | 98% (Antheia Hipponakis, L3) | 65% (Eunike Bronzescale, L3) | Spring Serpent authored HP 45 to 27 (weakest wins 55%); or first meeting at hero level 5 or later (weakest wins 64%). |
| 11 | The Sown Sea, fight 3 | 1 x Thoas the Bosun, 1 x Furrow Deckhand | 1 of 5 | 100% (Antheia Hipponakis, L4) | 66% (Eunike Bronzescale, L4) | Seat one Thoas the Bosun only. Weakest hero wins 53%. |
| 12 | The Sown Sea, fight 2 | 1 x Sown Oarsman, 1 x Furrow Deckhand | 1 of 5 | 100% (Antheia Hipponakis, L4) | 78% (Eunike Bronzescale, L4) | Seat one Sown Oarsman only. Weakest hero wins 73%. |
| 13 | Noon Tithe, fight 3 | 1 x Dust Wraith | 1 of 5 | 100% (Nacha Ferro, L3) | 26% (Isadora Wren, L3) | Dust Wraith authored HP 32 to 19 (weakest wins 59%); or first meeting at hero level 4 or later (weakest wins 85%). |

### B. UNFAIR if the DM seats the bible pack size, worst first

Smallest change for a row marked "no": change the bible's `pack (N)` note and fight text to one creature. The engine does not cut a count that the DM declares, so the text the DM reads must say one.

| Campaign, fight | Creatures at bible pack size | Pregens UNFAIR | Best hero wins: pack / one creature | Already UNFAIR with one? |
|---|---|---|---|---|
| Academy of Arcane Gastronomy, fight 3 | 3 x Sour Knight, 3 x The Bitter End Mercenary | 6 of 6 | 0% / 50% | yes |
| Academy of Arcane Gastronomy, fight 2 | 3 x Sugar-Golem | 6 of 6 | 0% / 63% | yes |
| Curse of the Jersey Devil, fight 2 | 3 x Devil's Blood Hound | 5 of 5 | 1% / 84% | yes |
| The Sown Sea, fight 2 | 4 x Sown Oarsman, 2 x Furrow Deckhand | 5 of 5 | 22% / 100% | yes |
| The Sown Field, fight 2 | 3 x Spring Serpent | 5 of 5 | 26% / 98% | yes |
| Twelve Bells, fight 1 | 3 x Hollow Warden | 5 of 5 | 46% / 99% | no |
| Happily Ever After, fight 1 | 3 x Static Knight | 5 of 5 | 47% / 99% | no |
| Weeping Mortar, fight 1 | 3 x Rubble Sentinel | 5 of 5 | 48% / 99% | no |
| The Sown Sea, fight 1 | 4 x Sown Oarsman | 5 of 5 | 50% / 100% | no |
| The Low Dark, fight 3 | 3 x Choir Wraith | 5 of 5 | 53% / 100% | no |
| The Thirteenth Note, fight 2 | 3 x Folio Warden | 5 of 5 | 54% / 100% | no |
| The Low Dark, fight 2 | 3 x Harbor Marine | 5 of 5 | 57% / 100% | no |
| The Last Bout, fight 3 | 3 x Sparring Dummy | 4 of 5 | 59% / 100% | no |
| The Last Toll, fight 1 | 3 x Sorrow-Wisp | 4 of 5 | 60% / 100% | no |
| The Last Toll, fight 2 | 3 x Memory-Thief | 4 of 5 | 65% / 100% | no |
| The Sown Field, fight 1 | 3 x Sown Sprout | 4 of 5 | 66% / 100% | no |
| The Thirteenth Note, fight 1 | 3 x Static Leech | 4 of 5 | 70% / 100% | no |
| The Counterpoise, fight 2 | 3 x Cog-Guard | 4 of 5 | 70% / 100% | no |
| The Last Toll, fight 3 | 3 x Wall-Servant | 3 of 5 | 70% / 100% | no |
| The Counterpoise, fight 1 | 3 x Cog-Guard | 4 of 5 | 70% / 100% | no |
| The Thirteenth Note, fight 3 | 3 x Glass Sentinel | 4 of 5 | 71% / 100% | no |
| The Last True Blue, fight 1 | 3 x Pall-Walker | 3 of 5 | 75% / 100% | no |
| The Last True Blue, fight 3 | 3 x Living Mural | 3 of 5 | 75% / 100% | no |
| The Low Dark, fight 1 | 3 x Gilded Husk | 4 of 5 | 76% / 100% | no |
| Noon Tithe, fight 3 | 3 x Dust Wraith | 4 of 5 | 76% / 100% | yes |
| The Held Rest, fight 3 | 3 x Folio Warden | 3 of 5 | 76% / 100% | no |
| The Held Rest, fight 2 | 3 x Hush-Moth | 3 of 5 | 80% / 100% | no |
| The Sown Field, fight 3 | 3 x Spear-Sworn | 4 of 5 | 80% / 100% | no |
| The Counterpoise, fight 3 | 3 x Perfect Pupil | 4 of 5 | 81% / 100% | no |
| The Last Bout, fight 1 | 3 x Glory Hound | 3 of 5 | 84% / 100% | no |
| Tales of the Fine Print, fight 1 | 3 x Gingerbread Guard | 4 of 5 | 84% / 100% | no |
| The Long Lullaby, fight 1 | 3 x Porcelain Nurse | 3 of 5 | 84% / 100% | no |
| The Held Rest, fight 1 | 3 x Notation Constable | 3 of 5 | 87% / 100% | no |
| The Last True Blue, fight 2 | 3 x Gilt Chorister | 3 of 5 | 87% / 100% | no |
| The Last Bout, fight 2 | 3 x Ledger Brute | 3 of 5 | 87% / 100% | no |
| The Singing Seal, fight 2 | 3 x Rift Hand | 2 of 5 | 89% / 100% | no |
| The Singing Seal, fight 3 | 3 x Rift Hand | 2 of 5 | 89% / 100% | no |
| Twelve Bells, fight 2 | 3 x Chrono-Hound | 2 of 5 | 91% / 100% | no |
| Weeping Mortar, fight 2 | 3 x Dust Jackal | 2 of 5 | 91% / 100% | no |
| Tales of the Fine Print, fight 2 | 3 x Petty Consequence | 3 of 5 | 92% / 100% | no |
| Happily Ever After, fight 2 | 3 x Gladling | 2 of 5 | 94% / 100% | no |
| The Singing Seal, fight 1 | 3 x Echo-Bat | 2 of 5 | 98% / 100% | no |
| The Sown Sea, fight 3 | 1 x Thoas the Bosun, 2 x Furrow Deckhand | 2 of 5 | 98% / 100% | yes |

### Extra checks (not one of the first three fights)

| # | Campaign, fight | Creatures seated | Pregens UNFAIR | Sturdiest wins | Frailest wins | Smallest tested change |
|---|---|---|---|---|---|---|
| 1 | The Eternal Feast, extra | 1 x Dragon Goldscale | 5 of 5 | 1% (The Lucky One, L1) | 3% (The Reveler, L1) | Dragon Goldscale authored HP 140 to 21 (weakest wins 54%). |
| 2 | Curse of the Jersey Devil, extra | 1 x The Jersey Devil | 5 of 5 | 8% (The Furnace-Born, L1) | 0% (The Almanac-Keeper, L1) | No tested change passes (levels up to 10, HP down to 15%). Do not let this creature attack in the first hour. |
| 3 | Noon Tithe, extra | 1 x The Schoolmaster | 2 of 5 | 98% (Nacha Ferro, L3) | 28% (Isadora Wren, L3) | The Schoolmaster authored HP 78 to 58 (weakest wins 52%); or first meeting at hero level 5 or later (weakest wins 76%). |

No UNFAIR fight at one creature: Happily Ever After, Tales of the Fine Print, The Counterpoise, The Gardeners Heir, The Held Rest, The Last Bout, The Last Toll, The Last True Blue, The Long Lullaby, The Low Dark, The Singing Seal, The Thirteenth Note, Twelve Bells, Weeping Mortar.
No UNFAIR fight at either count: The Gardeners Heir.

## Method

A scratch script (not committed) imported the engine's own functions: the ingest parser and chunker, `buildCampaignMonsterIndex`, `expandParticipantInputs`, `resolveCombatantStats`, `scaleMonsterForParty` (party size 1), the starter-character seed and starting package, `computeMaxHitPointsForLevel`, `computeServerArmorClass`, `resolveAttackRules`, `checkHit`, `calculateDamage`, `HPMechanics.calculateDamageResult`, `InitiativeMechanics` and Relentless Endurance. Each hero and fight pair ran 20,000 simulated fights; the change tests ran 6,000 each.

Column meanings:

- **Hit by**: chance that one creature attack hits the hero (critical included).
- **Falls in**: mean rounds until the hero is at 0 HP if the hero never kills a creature.
- **Kills in**: mean hero turns to drop every creature if the hero never falls.
- **Wins**: share of simulated fights the hero wins, initiative included.
- **Massive dmg**: share of fights that end in instant death by the massive-damage rule.
- **Crit after 1 hit**: whether a maximum critical can kill outright after one maximum normal hit.
- **Verdict**: UNFAIR if "Kills in" is 2 or more above "Falls in". Otherwise FAIR if the hero wins more than 55%, else HARD.

**Critical at full HP.** The engine never kills a hero from full HP with one critical. `HPMechanics` clamps that hit (reason `critical_overkill_from_full_hp`). So the "one critical at full HP" UNFAIR rule fired for no fight.

## Assumptions

1. Heroes use their best at-will attack only. No healing, levelled spells, rage, smite, sneak attack, potions, flight, escape or talk. Real players do better than these numbers, most for spellcasters and Rogues.
2. Contact range is 5 feet. Ranged attacks take the engine's disadvantage.
3. Each creature makes one attack per turn, as the engine does. Authored special abilities do not run.
4. Hero sheets come from the repo seed files, not from the live database.
5. Campaign difficulty is medium, except Abyssal Descent (hard), from the table on #2083. Difficulty sets how many creatures the engine seats.
6. "First three fights" means story order from the bible, optional fights included. The per-campaign tables declare one creature of each named kind, then apply engine sizing. List B declares the bible's `pack (N)` size instead. In play the DM declares the count. Abyssal Descent pack notes are dice (1d4, 2d4), and its hard difficulty already seats 3.
7. A creature with no stat block fights as the engine seats it: 11 HP, AC 12, attack from the NPC fallback, not party-scaled.
8. The engine reads each creature's main stat block. It does not read a bible's separate solo-hero variant.
9. "Sturdiest" and "frailest" are the pregens with the most and fewest "Falls in" rounds for that fight. The tables also show every other pregen who is UNFAIR (marked "other").
10. Raised levels for Abyssal Descent (7) and Jersey Devil (4) are a projection: the same sheet at the higher level. Real raised sheets do not exist yet.
11. A level test changes only the hero level on the same sheet.
12. The Abyssal Descent session guide says "First Combat (Bats)". The audit reads this as The Chiropteran Hulk. That reading is an inference.

## Per campaign

### Abyssal Descent

Pregens: The Veteran (Human Fighter 1, HP 12, AC 18); The Scholar (Human Wizard 1, HP 7, AC 11); The Hunter (Human Ranger 1, HP 12, AC 14); The Pact-Bound (Tiefling Warlock 1, HP 10, AC 13); The Exile (Elf Ranger 1, HP 11, AC 15).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Cave Fishers | no stat block | no stat block | 11 / 12 / +3 / 1d6 (3.5) |
| 2 | 3 x The Chiropteran Hulk | bible | HP 80, +3 2d10+0 | 20 / 14 / +3 / 1d10 (5.5) |
| 3 | 3 x The Light-Eater | bible | HP 15, +3 1d6+0 | 4 / 12 / +3 / 1d6 (3.5) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The Veteran (sturdiest) | Longsword +5, avg 5.5 | 30% | 11.5 | 2.7 | 97% | 0% | no | FAIR |
| 1 | The Scholar (frailest) | Chill Touch (disadvantage) +6, avg 2.5 | 65% | 4.6 | 5.3 | 45% | 2% | yes | HARD |
| 2 | The Veteran (sturdiest) | Longsword +5, avg 4.7 | 30% | 3.3 | 15.2 | 2% | 3% | yes | UNFAIR |
| 2 | The Scholar (frailest) | Acid Splash (DC 14), avg 2.3 | 65% | 1.8 | 28.5 | 0% | 9% | yes | UNFAIR |
| 2 | The Hunter (other) | Shortsword +5, avg 4.1 | 50% | 2.2 | 17.1 | 0% | 2% | yes | UNFAIR |
| 2 | The Pact-Bound (other) | Eldritch Blast (disadvantage) +6, avg 2.3 | 55% | 1.9 | 29.6 | 0% | 4% | yes | UNFAIR |
| 2 | The Exile (other) | Rapier +6, avg 5.7 | 45% | 2.5 | 12.7 | 0% | 4% | yes | UNFAIR |
| 3 | The Veteran (sturdiest) | Longsword +5, avg 5.5 | 30% | 4.2 | 4.3 | 72% | 0% | no | FAIR |
| 3 | The Scholar (frailest) | Acid Splash (DC 14), avg 2.3 | 65% | 1.9 | 7.4 | 4% | 3% | yes | UNFAIR |
| 3 | The Pact-Bound (other) | Eldritch Blast (disadvantage) +6, avg 3.1 | 55% | 2.3 | 7.1 | 13% | 0% | no | UNFAIR |

Fights: **1**: Base Camp perimeter: clear the Cave Fishers. **2**: Session 1 first combat, after the descent (bats). **3**: Quest 4 Light-Eater swarm attack.

Projection at level 7 (win share per hero):

| Fight | The Veteran | The Scholar | The Hunter | The Pact-Bound | The Exile |
|---|---|---|---|---|---|
| 1 | 100% | 100% | 100% | 100% | 100% |
| 2 | 97% | 2% | 77% | 7% | 91% |
| 3 | 100% | 92% | 100% | 96% | 100% |

### Academy of Arcane Gastronomy

Pregens: The Oathbound (Human Paladin 1, HP 12, AC 18); The Apprentice (Human Wizard 1, HP 7, AC 11); The Kitchen Hand (Halfling Rogue 1, HP 9, AC 14); The Gourmand (Dwarf Fighter 1, HP 14, AC 18); The Herbalist (Half-Elf Druid 1, HP 9, AC 14); The Sous Chef (Tiefling Sorcerer 1, HP 9, AC 14).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Flavor-Elemental (Corrupted) | bible | HP 80, +3 2d8+2 | 20 / 14 / +3 / 1d8 (4.5) |
| 2 | 1 x Sugar-Golem | bible | HP 100, +3 4d8+0 | 25 / 16 / +3 / 1d8+1 (5.5) |
| 3 | 1 x Sour Knight | bible | HP 60, +3 2d6+0 | 15 / 17 / +3 / 1d6 (3.5) |
| 3 | 1 x The Bitter End Mercenary | bible | HP 45, +3 1d6+1 | 11 / 14 / +3 / 1d6 (3.5) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The Gourmand (sturdiest) | Longsword +5, avg 4.7 | 30% | 10.9 | 5.1 | 84% | 0% | no | FAIR |
| 1 | The Apprentice (frailest) | Acid Splash (DC 13), avg 2.1 | 65% | 4.5 | 10.3 | 5% | 6% | yes | UNFAIR |
| 1 | The Sous Chef (other) | Acid Splash (DC 13), avg 2.1 | 50% | 6.0 | 10.3 | 15% | 3% | yes | UNFAIR |
| 2 | The Gourmand (sturdiest) | Longsword +5, avg 4.0 | 30% | 9.6 | 7.3 | 63% | 0% | no | FAIR |
| 2 | The Apprentice (frailest) | Acid Splash (DC 13), avg 2.1 | 65% | 4.3 | 12.7 | 1% | 8% | yes | UNFAIR |
| 2 | The Kitchen Hand (other) | Dagger +5, avg 2.9 | 50% | 5.6 | 9.6 | 17% | 5% | yes | UNFAIR |
| 2 | The Herbalist (other) | Dagger + off-hand Scimitar +3, avg 3.1 | 50% | 5.6 | 8.9 | 20% | 5% | yes | UNFAIR |
| 2 | The Sous Chef (other) | Fire Bolt (disadvantage) +5, avg 2.8 | 50% | 5.6 | 11.6 | 20% | 5% | yes | UNFAIR |
| 3 | The Gourmand (sturdiest) | Longsword +5, avg 3.6 | 30% | 6.9 | 8.4 | 50% | 0% | no | HARD |
| 3 | The Apprentice (frailest) | Acid Splash (DC 13), avg 2.1 | 65% | 2.6 | 14.0 | 0% | 3% | yes | UNFAIR |
| 3 | The Oathbound (other) | Longsword +5, avg 3.6 | 30% | 6.0 | 8.4 | 42% | 0% | no | UNFAIR |
| 3 | The Kitchen Hand (other) | Dagger +5, avg 2.6 | 50% | 3.4 | 10.6 | 5% | 1% | no | UNFAIR |
| 3 | The Herbalist (other) | Dagger + off-hand Scimitar +3, avg 2.8 | 50% | 3.4 | 10.1 | 5% | 1% | no | UNFAIR |
| 3 | The Sous Chef (other) | Acid Splash (DC 13), avg 2.1 | 50% | 3.4 | 14.0 | 1% | 1% | no | UNFAIR |

Fights: **1**: Session 3: rescue an enslaved Flavor-Elemental from the Spice Market arena. **2**: Session 7: Sweet Tooth Syndicate attack on the bakery. **3**: Session 8: Bitter End Brigade attacks the Academy.

### Curse of the Jersey Devil

Pregens: The Tracker (Human Ranger 1, HP 12, AC 14); The Circuit Preacher (Human Cleric 1, HP 10, AC 16); The Almanac-Keeper (Human Wizard 1, HP 8, AC 12); The Moonshiner (Halfling Rogue 1, HP 10, AC 14); The Furnace-Born (Half-Orc Fighter 1, HP 13, AC 18).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Feral Bog Hound | bible | HP 60, +3 1d12+1 | 15 / 15 / +3 / 1d12 (6.5) |
| 2 | 1 x Devil's Blood Hound | bible | HP 90, +3 4d8+0 | 23 / 16 / +3 / 1d8+1 (5.5) |
| 3 | 1 x Young Jersey Devil | bible | HP 140, +6 8d8+0 | 35 / 17 / +6 / 2d8 (9) |
| Extra | 1 x The Jersey Devil | bible | HP 180, +7 10d10+0 | 45 / 18 / +7 / 2d10+3 (14) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The Furnace-Born (sturdiest) | Battleaxe +5, avg 4.3 | 30% | 12.6 | 4.3 | 93% | 1% | yes | FAIR |
| 1 | The Almanac-Keeper (frailest) | Acid Splash (DC 13), avg 2.1 | 60% | 3.9 | 7.9 | 12% | 6% | yes | UNFAIR |
| 2 | The Furnace-Born (sturdiest) | Battleaxe +5, avg 4.0 | 30% | 12.9 | 6.8 | 84% | 1% | no | FAIR |
| 2 | The Almanac-Keeper (frailest) | Acid Splash (DC 13), avg 2.1 | 60% | 3.9 | 11.8 | 2% | 4% | yes | UNFAIR |
| 2 | The Tracker (other) | Shortsword +5, avg 3.4 | 50% | 5.5 | 7.7 | 29% | 1% | no | UNFAIR |
| 2 | The Circuit Preacher (other) | Mace +4, avg 2.7 | 40% | 6.1 | 9.8 | 23% | 2% | yes | UNFAIR |
| 2 | The Moonshiner (other) | Shortsword +5, avg 3.4 | 50% | 5.0 | 7.7 | 25% | 2% | yes | UNFAIR |
| 3 | The Furnace-Born (sturdiest) | Battleaxe +5, avg 3.6 | 45% | 8.0 | 10.8 | 30% | 15% | yes | UNFAIR |
| 3 | The Almanac-Keeper (frailest) | Acid Splash (DC 13), avg 2.1 | 75% | 2.7 | 17.4 | 0% | 6% | yes | UNFAIR |
| 3 | The Tracker (other) | Shortsword +5, avg 3.1 | 65% | 3.3 | 12.3 | 1% | 5% | yes | UNFAIR |
| 3 | The Circuit Preacher (other) | Mace +4, avg 2.4 | 55% | 3.7 | 15.9 | 1% | 8% | yes | UNFAIR |
| 3 | The Moonshiner (other) | Shortsword +5, avg 3.1 | 65% | 3.2 | 12.3 | 1% | 7% | yes | UNFAIR |
| Extra | The Furnace-Born (sturdiest) | Battleaxe +5, avg 3.2 | 50% | 7.1 | 15.2 | 8% | 23% | yes | UNFAIR |
| Extra | The Almanac-Keeper (frailest) | Acid Splash (DC 13), avg 2.1 | 80% | 2.4 | 22.3 | 0% | 6% | yes | UNFAIR |
| Extra | The Tracker (other) | Shortsword +5, avg 2.8 | 70% | 2.8 | 17.4 | 0% | 6% | yes | UNFAIR |
| Extra | The Circuit Preacher (other) | Mace +4, avg 2.1 | 60% | 3.2 | 22.7 | 0% | 7% | yes | UNFAIR |
| Extra | The Moonshiner (other) | Shortsword +5, avg 2.8 | 70% | 2.8 | 17.4 | 0% | 6% | yes | UNFAIR |

Fights: **1**: Session 1: skirmish with a Feral Bog Hound drawn by blood. **2**: Session 2: running fight through the Pine Barrens with a pack of Devil's Blood Hounds. **3**: Session 3: hit-and-run engagement with the Young Jersey Devil. **Extra**: Extra (#2062): The Jersey Devil.

Projection at level 4 (win share per hero):

| Fight | The Tracker | The Circuit Preacher | The Almanac-Keeper | The Moonshiner | The Furnace-Born |
|---|---|---|---|---|---|
| 1 | 93% | 86% | 43% | 88% | 100% |
| 2 | 87% | 75% | 22% | 79% | 99% |
| 3 | 10% | 5% | 0% | 7% | 61% |
| Extra | 0% | 0% | 0% | 0% | 12% |

### Happily Ever After

Pregens: Tamsin Thackery (Human Fighter 3, HP 28, AC 18); Wick Fenn (Halfling Rogue 3, HP 24, AC 14); Odile Marchbanks (Gnome Wizard 3, HP 20, AC 12); Brannoc Cobb (Dwarf Cleric 3, HP 27, AC 18); Saffi Reed (Tiefling Bard 3, HP 21, AC 13).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Static Knight | bible | HP 30, +5 1d8+3 | 8 / 16 / +5 / 1d8 (4.5) |
| 2 | 1 x Gladling | bible | HP 18, +4 1d6+2 | 5 / 13 / +4 / 1d6 (3.5) |
| 3 | 1 x Fine Print Swarm | bible | HP 13, +4 2d4+0 | 3 / 12 / +4 / 1d4 (2.5) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Tamsin Thackery (sturdiest) | Longsword +5, avg 4.0 | 40% | 15.2 | 2.9 | 99% | 0% | no | FAIR |
| 1 | Odile Marchbanks (frailest) | Acid Splash (DC 13), avg 2.1 | 70% | 6.7 | 4.6 | 77% | 0% | no | FAIR |
| 2 | Tamsin Thackery (sturdiest) | Longsword +5, avg 5.1 | 35% | 21.6 | 1.7 | 100% | 0% | no | FAIR |
| 2 | Odile Marchbanks (frailest) | Acid Splash (DC 13), avg 2.1 | 65% | 9.0 | 3.1 | 96% | 0% | no | FAIR |
| 3 | Tamsin Thackery (sturdiest) | Longsword +5, avg 2.6 | 35% | 29.2 | 1.8 | 100% | 0% | no | FAIR |
| 3 | Odile Marchbanks (frailest) | Chill Touch (disadvantage) +5, avg 2.2 | 65% | 12.1 | 2.6 | 99% | 0% | no | FAIR |

Fights: **1**: Node 0, Weeping Fair: Static Knight repossesses Nell's laugh. **2**: Node 2, River of a Single Moment: Gladling hunt once the Sunset Clock is 2 or higher. **3**: Node 3, Palace of the Contented King: unrolling the wish contract releases the Fine Print Swarm (optional).

### Noon Tithe

Pregens: Nacha Ferro (Half-Orc Fighter 3, HP 28, AC 18); Ofelia Marsh (Halfling Rogue 3, HP 24, AC 14); Isadora Wren (Elf Wizard 3, HP 20, AC 12); Brother Amadeo Rook (Dwarf Cleric 3, HP 27, AC 16); Saro Delgado (Tiefling Bard 3, HP 21, AC 13).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Red Hand Rider | bible | HP 16, +4 1d6+2 | 4 / 13 / +4 / 1d6 (3.5) |
| 2 | 1 x Red Hand Bruiser | bible | HP 30, +5 1d4+3 | 8 / 12 / +5 / 1d4 (2.5) |
| 3 | 1 x Dust Wraith | bible | HP 32, +5 1d8+3 | 8 / 13 / +5 / 1d8 (4.5) |
| Extra | 1 x The Schoolmaster | bible | HP 78, +6 2d6+4 | 20 / 17 / +6 / 1d6 (3.5) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Nacha Ferro (sturdiest) | Longsword +5, avg 5.1 | 35% | 24.4 | 1.5 | 100% | 0% | no | FAIR |
| 1 | Isadora Wren (frailest) | Acid Splash (DC 13), avg 2.1 | 65% | 9.0 | 2.7 | 98% | 0% | no | FAIR |
| 2 | Nacha Ferro (sturdiest) | Longsword +5, avg 5.5 | 40% | 28.5 | 2.1 | 100% | 0% | no | FAIR |
| 2 | Isadora Wren (frailest) | Chill Touch (disadvantage) +5, avg 2.2 | 70% | 11.3 | 4.6 | 95% | 0% | no | FAIR |
| 3 | Nacha Ferro (sturdiest) | Longsword +5, avg 5.1 | 40% | 17.8 | 2.3 | 100% | 0% | no | FAIR |
| 3 | Isadora Wren (frailest) | Acid Splash (DC 13), avg 0.9 | 70% | 6.7 | 9.5 | 26% | 0% | no | UNFAIR |
| Extra | Nacha Ferro (sturdiest) | Longsword +5, avg 3.6 | 45% | 19.5 | 6.6 | 98% | 0% | no | FAIR |
| Extra | Isadora Wren (frailest) | Acid Splash (DC 13), avg 2.1 | 75% | 7.8 | 10.3 | 28% | 0% | no | UNFAIR |
| Extra | Saro Delgado (other) | Dagger +4, avg 1.9 | 70% | 8.7 | 11.5 | 31% | 0% | no | UNFAIR |

Fights: **1**: Node 0, Riding In: Red Hand riders circle the plaza at noon. **2**: Node 2, Cantina: Brass Benito the Red Hand Bruiser if Tobias shouts (optional). **3**: Node 3, Ghost Mine: Dust Wraith wakes when silver or dynamite is taken (optional). **Extra**: Extra: The Schoolmaster (climax).

### Tales of the Fine Print

Pregens: Tamsin Thackery (Human Fighter 4, HP 40, AC 18); Wick Fenn (Halfling Rogue 4, HP 31, AC 15); Odile Marchbanks (Gnome Wizard 4, HP 26, AC 12); Brannoc Cobb (Dwarf Cleric 4, HP 35, AC 18); Saffi Reed (Tiefling Bard 4, HP 31, AC 13).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Gingerbread Guard | bible | HP 36, +4 1d10+2 | 9 / 13 / +4 / 1d10 (5.5) |
| 2 | 1 x Petty Consequence | bible | HP 33, +5 1d8+2 | 8 / 13 / +5 / 1d8 (4.5) |
| 3 | 1 x Sweet Tooth | bible | HP 52, +5 2d4+2 | 13 / 12 / +5 / 1d4 (2.5) |
| 3 | 1 x Receipt | bible | HP 5, +3 1d4+1 | 1 / 12 / +3 / 1d4 (2.5) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Tamsin Thackery (sturdiest) | Longsword +6, avg 6.2 | 35% | 19.9 | 2.1 | 100% | 0% | no | FAIR |
| 1 | Odile Marchbanks (frailest) | Fire Bolt (disadvantage) +6, avg 2.7 | 65% | 7.6 | 4.4 | 83% | 0% | no | FAIR |
| 2 | Tamsin Thackery (sturdiest) | Longsword +6, avg 6.2 | 40% | 21.2 | 1.9 | 100% | 0% | no | FAIR |
| 2 | Odile Marchbanks (frailest) | Fire Bolt (disadvantage) +6, avg 2.7 | 70% | 8.5 | 3.9 | 90% | 0% | no | FAIR |
| 3 | Tamsin Thackery (sturdiest) | Longsword +6, avg 6.6 | 40% | 21.0 | 4.1 | 100% | 0% | no | FAIR |
| 3 | Odile Marchbanks (frailest) | Fire Bolt (disadvantage) +6, avg 3.1 | 70% | 8.0 | 6.9 | 76% | 0% | no | FAIR |

Fights: **1**: Chapter 1, Treacleby: Gingerbread Gate guards the valley road. **2**: Chapter 1, Mill on the Hill: Petty Consequences hunt Joss Hobday (optional). **3**: Chapter 1 climax, the Town Hall feast at the sixth bell: the Sweet Tooth comes with a Receipt.

### The Counterpoise

Pregens: Dagny Fenwick (Stone Giant Fighter 3, HP 28, AC 18); Ivo Larch (Halfling Rogue 3, HP 24, AC 14); Perpetua Sloane (Human Wizard 3, HP 20, AC 12); Hanne Marlowe (Dwarf Cleric 3, HP 27, AC 18); Sorrel Imbry (Tiefling Bard 3, HP 21, AC 13).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Cog-Guard | bible | HP 30, +4 2d6+2 | 8 / 16 / +4 / 1d6 (3.5) |
| 2 | 1 x Cog-Guard | bible | HP 30, +4 2d6+2 | 8 / 16 / +4 / 1d6 (3.5) |
| 3 | 1 x Perfect Pupil | bible | HP 32, +4 2d6+2 | 8 / 14 / +4 / 1d6 (3.5) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Dagny Fenwick (sturdiest) | Longsword +5, avg 4.0 | 35% | 21.5 | 2.9 | 100% | 0% | no | FAIR |
| 1 | Perpetua Sloane (frailest) | Acid Splash (DC 13), avg 2.1 | 65% | 8.9 | 4.6 | 90% | 0% | no | FAIR |
| 2 | Dagny Fenwick (sturdiest) | Longsword +5, avg 4.0 | 35% | 21.5 | 2.9 | 100% | 0% | no | FAIR |
| 2 | Perpetua Sloane (frailest) | Acid Splash (DC 13), avg 2.1 | 65% | 9.0 | 4.6 | 89% | 0% | no | FAIR |
| 3 | Dagny Fenwick (sturdiest) | Longsword +5, avg 4.7 | 35% | 21.5 | 2.4 | 100% | 0% | no | FAIR |
| 3 | Perpetua Sloane (frailest) | Acid Splash (DC 13), avg 2.1 | 65% | 9.0 | 4.6 | 90% | 0% | no | FAIR |

Fights: **1**: Node 0, Gatehouse: a Cog-Guard measures the hero (fight if the hero is loud). **2**: Tilt Clock 2: Cog-Guard patrol on the terraces (run at the next node if none is written) (optional). **3**: Node 1, Gymnasium: Perfect Pupil steps in if the Level Bowl spills (optional).

### The Eternal Feast

Pregens: The Storyteller (Half-Elf Bard 1, HP 9, AC 13); The Faithful (Human Cleric 1, HP 10, AC 16); The Lucky One (Halfling Rogue 1, HP 9, AC 14); The Reveler (Satyr Barbarian 1, HP 14, AC 14); The Seeker (Catfolk Ranger 1, HP 11, AC 14).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Swarm of Rats | SRD | HP 24, +2 2d6+0 | 6 / 10 / +2 / 1d6 (3.5) |
| 2 | 1 x Magmin | SRD | HP 9, +4 2d6+0 | 2 / 14 / +4 / 1d6 (3.5) |
| 3 | 1 x Freezer Burn Elemental | bible | HP 110, +4 5d8+0 | 28 / 16 / +4 / 1d8+2 (6.5) |
| Extra | 1 x Dragon Goldscale | bible | HP 140, +6 8d6+6 | 35 / 18 / +6 / 2d6+2 (9) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The Reveler (sturdiest) | Greataxe +4, avg 3.2 | 45% | 9.1 | 2.5 | 97% | 0% | no | FAIR |
| 1 | The Storyteller (frailest) | Rapier +4, avg 2.4 | 50% | 6.3 | 3.1 | 87% | 0% | no | FAIR |
| 2 | The Reveler (sturdiest) | Greataxe +4, avg 5.0 | 55% | 7.6 | 1.8 | 98% | 0% | no | FAIR |
| 2 | The Storyteller (frailest) | Rapier +4, avg 3.8 | 60% | 5.4 | 1.8 | 93% | 0% | no | FAIR |
| 3 | The Faithful (sturdiest) | Mace +4, avg 2.7 | 45% | 5.1 | 11.6 | 9% | 3% | yes | UNFAIR |
| 3 | The Storyteller (frailest) | Rapier +4, avg 3.1 | 60% | 4.6 | 10.0 | 9% | 6% | yes | UNFAIR |
| 3 | The Lucky One (other) | Shortsword +5, avg 3.4 | 55% | 5.0 | 9.2 | 15% | 6% | yes | UNFAIR |
| 3 | The Reveler (other) | Greataxe +4, avg 4.2 | 55% | 4.9 | 7.9 | 25% | 0% | no | UNFAIR |
| 3 | The Seeker (other) | Shortsword +5, avg 3.4 | 55% | 5.1 | 9.1 | 15% | 2% | yes | UNFAIR |
| Extra | The Lucky One (sturdiest) | Shortsword +5, avg 2.8 | 65% | 4.3 | 13.8 | 1% | 12% | yes | UNFAIR |
| Extra | The Reveler (frailest) | Greataxe +4, avg 3.3 | 65% | 3.4 | 12.2 | 3% | 2% | yes | UNFAIR |
| Extra | The Storyteller (other) | Rapier +4, avg 2.5 | 70% | 4.0 | 15.5 | 1% | 11% | yes | UNFAIR |
| Extra | The Faithful (other) | Mace +4, avg 2.1 | 55% | 3.6 | 18.0 | 0% | 6% | yes | UNFAIR |
| Extra | The Seeker (other) | Shortsword +5, avg 2.8 | 65% | 4.3 | 13.7 | 2% | 9% | yes | UNFAIR |

Fights: **1**: Cellar rats (Session 1, The First Shift). **2**: Magmin for peppers at Infernus (Session 2, The Fire & The Fryer). **3**: Freezer Burn Elemental in the freezer breakdown (Session 3, Cold Cuts). **Extra**: Extra (#572): Dragon Goldscale.

### The Gardeners Heir

Pregens: Dulce Penedo (Stone Giant Barbarian 3, HP 32, AC 13); Rainmoss (Elf Druid 3, HP 24, AC 14); Tavo Brejo (Half-Orc Ranger 3, HP 28, AC 15); Clarice Faro (Dragonborn Sorcerer 3, HP 23, AC 14); Iolanda of the Coil (Human Paladin 3, HP 28, AC 18).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Glass-Hide Ape | bible | HP 30, +5 1d4+3 | 8 / 13 / +5 / 1d4 (2.5) |
| 2 | 1 x Breaks-Branches | bible | HP 51, +6 1d4+4 | 13 / 12 / +6 / 1d4 (2.5) |
| 3 | 1 x Glass Prowler | bible | HP 22, +4 1d8+2 | 6 / 13 / +4 / 1d8 (4.5) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Iolanda of the Coil (sturdiest) | Longsword +5, avg 5.1 | 40% | 26.0 | 2.3 | 100% | 0% | no | FAIR |
| 1 | Clarice Faro (frailest) | Fire Bolt (disadvantage) +5, avg 2.3 | 60% | 14.9 | 4.6 | 98% | 0% | no | FAIR |
| 2 | Iolanda of the Coil (sturdiest) | Longsword +5, avg 5.5 | 45% | 23.4 | 3.1 | 100% | 0% | no | FAIR |
| 2 | Clarice Faro (frailest) | Fire Bolt (disadvantage) +5, avg 2.7 | 65% | 13.8 | 6.0 | 95% | 0% | no | FAIR |
| 3 | Iolanda of the Coil (sturdiest) | Longsword +5, avg 5.1 | 35% | 17.2 | 1.9 | 100% | 0% | no | FAIR |
| 3 | Clarice Faro (frailest) | Fire Bolt (disadvantage) +5, avg 2.3 | 55% | 9.5 | 3.8 | 91% | 0% | no | FAIR |

Fights: **1**: Glass-Hide Ape drops on the Sweet Mud (Node 0, The Silent Minute). **2**: Breaks-Branches Trial of Strength (Node 1, The Hanging Archive; player's choice of landing, so the order of nodes 1-4 is not fixed) (optional). **3**: Glass Prowler on the Archive trunk (Node 1, only at Breath Clock 2+) (optional).

### The Held Rest

Pregens: Baldric Thrum (Dwarf Fighter 3, HP 31, AC 18); Ottoline Marlowe (Human Bard 3, HP 21, AC 14); Tansy Pennyfeather (Halfling Rogue 3, HP 24, AC 14); Ghesh Taraxan (Dragonborn Sorcerer 3, HP 23, AC 14); Hruna Dray (Half-Orc Paladin 3, HP 28, AC 18).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Notation Constable | bible | HP 30, +4 1d6+3 | 8 / 14 / +4 / 1d6 (3.5) |
| 2 | 1 x Hush-Moth | bible | HP 27, +5 2d8+0 | 7 / 13 / +5 / 1d8 (4.5) |
| 3 | 1 x Folio Warden | bible | HP 30, +4 2d8+0 | 8 / 14 / +4 / 1d8 (4.5) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Hruna Dray (sturdiest) | Longsword +5, avg 4.7 | 35% | 24.4 | 2.4 | 100% | 0% | no | FAIR |
| 1 | Ottoline Marlowe (frailest) | Rapier +4, avg 3.8 | 55% | 10.9 | 2.9 | 98% | 0% | no | FAIR |
| 2 | Hruna Dray (sturdiest) | Longsword +5, avg 5.1 | 40% | 17.7 | 2.1 | 100% | 0% | no | FAIR |
| 2 | Ottoline Marlowe (frailest) | Rapier +4, avg 4.1 | 60% | 8.1 | 2.5 | 97% | 0% | no | FAIR |
| 3 | Hruna Dray (sturdiest) | Longsword +5, avg 4.7 | 35% | 20.1 | 2.4 | 100% | 0% | no | FAIR |
| 3 | Ottoline Marlowe (frailest) | Rapier +4, avg 3.8 | 55% | 8.8 | 2.9 | 95% | 0% | no | FAIR |

Fights: **1**: Notation Constable harmonizes a baker at the Tuning Gate (Node 0, Registry Hall, dusk) (optional). **2**: Hush-Moth finds the hero in the Echo-Market (Node 1; Clock 2+ or after buying Null-Dust) (optional). **3**: Folio Wardens if the Library vault attempt fails (Node 2, The Great Library of Scores) (optional).

### The Last Bout

Pregens: Brisa Tolland (Human Fighter 3, HP 28, AC 16); Corbin Tavish (Halfling Rogue 3, HP 24, AC 14); Esme Aldgate (Human Paladin 3, HP 28, AC 18); Teodor Lisk (Elf Monk 3, HP 21, AC 15); Mabel Quartermain (Human Bard 3, HP 21, AC 14).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Glory Hound | bible | HP 32, +4 2d6+2 | 8 / 14 / +4 / 1d6 (3.5) |
| 2 | 1 x Ledger Brute | bible | HP 30, +4 2d6+2 | 8 / 13 / +4 / 1d6 (3.5) |
| 3 | 1 x Sparring Dummy | bible | HP 34, +4 2d8+0 | 9 / 15 / +4 / 1d8 (4.5) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Esme Aldgate (sturdiest) | Longsword +5, avg 4.7 | 35% | 21.6 | 2.5 | 100% | 0% | no | FAIR |
| 1 | Mabel Quartermain (frailest) | Rapier +4, avg 3.8 | 55% | 10.9 | 2.9 | 98% | 0% | no | FAIR |
| 2 | Esme Aldgate (sturdiest) | Longsword +5, avg 5.1 | 35% | 21.5 | 2.3 | 100% | 0% | no | FAIR |
| 2 | Mabel Quartermain (frailest) | Rapier +4, avg 4.1 | 55% | 10.9 | 2.7 | 99% | 0% | no | FAIR |
| 3 | Esme Aldgate (sturdiest) | Longsword +5, avg 4.3 | 35% | 17.2 | 2.9 | 100% | 0% | no | FAIR |
| 3 | Mabel Quartermain (frailest) | Rapier +4, avg 3.5 | 55% | 8.8 | 3.5 | 92% | 0% | no | FAIR |

Fights: **1**: Dutch Pellam's challenge at the Sand Gate (Node 0, The Empty Line, Clock 0) (optional). **2**: Ledger Brute in the Wager Hall (Node 1, Kill-Book; only at Clock 2+ or if the page is taken openly) (optional). **3**: Sparring Dummies in Ketteridge's Forge (Node 2, The Rubbing Box; only if an Ask or lock check fails) (optional).

### The Last Toll

Pregens: Tove Harkenfell (Stone Giant Barbarian 3, HP 32, AC 13); Sunniva Alder (Elf Monk 3, HP 24, AC 14); Ulla Skarn (Half-Orc Ranger 3, HP 28, AC 15); Wenna Tallowby (Gnome Wizard 3, HP 20, AC 12); Halvard Brask (Human Cleric 3, HP 24, AC 18).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Sorrow-Wisp | bible | HP 27, +5 2d8+0 | 7 / 13 / +5 / 1d8 (4.5) |
| 2 | 1 x Memory-Thief | bible | HP 31, +5 2d6+0 | 8 / 14 / +5 / 1d6 (3.5) |
| 3 | 1 x Wall-Servant | bible | HP 30, +4 1d6+3 | 8 / 14 / +4 / 1d6 (3.5) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Ulla Skarn (sturdiest) | Shortsword +5, avg 4.4 | 55% | 13.2 | 2.2 | 100% | 0% | no | FAIR |
| 1 | Wenna Tallowby (frailest) | Acid Splash (DC 13), avg 2.1 | 70% | 6.7 | 4.2 | 81% | 0% | no | FAIR |
| 2 | Halvard Brask (sturdiest) | Mace +3, avg 2.4 | 40% | 16.5 | 4.4 | 98% | 0% | no | FAIR |
| 2 | Wenna Tallowby (frailest) | Acid Splash (DC 13), avg 2.1 | 70% | 8.3 | 4.6 | 88% | 0% | no | FAIR |
| 3 | Halvard Brask (sturdiest) | Mace +3, avg 2.4 | 35% | 18.7 | 4.4 | 99% | 0% | no | FAIR |
| 3 | Wenna Tallowby (frailest) | Acid Splash (DC 13), avg 2.1 | 65% | 8.9 | 4.6 | 90% | 0% | no | FAIR |

Fights: **1**: Sorrow-Wisp pours out of Fenn's jar at the First Gate (Node 0, dawn). **2**: Memory-Thief in the Weeping Canyon (Node 2; only at Wall Clock 2+, or if the hero is nearby) (optional). **3**: Wall-Servants guard the Half-Built Wall camp if the strongbox fails (Node 3) (optional).

### The Last True Blue

Pregens: Wren Ashdown (Human Fighter 3, HP 28, AC 16); Rook Marren (Elf Monk 3, HP 21, AC 15); Oriel Tansfield (Gnome Wizard 3, HP 20, AC 12); Dorrit Hallam (Halfling Cleric 3, HP 24, AC 18); Brogan Tull (Stone Giant Barbarian 3, HP 32, AC 13).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Pall-Walker | bible | HP 34, +4 2d8+0 | 9 / 12 / +4 / 1d8 (4.5) |
| 2 | 1 x Gilt Chorister | bible | HP 30, +4 2d6+2 | 8 / 13 / +4 / 1d6 (3.5) |
| 3 | 1 x Living Mural | bible | HP 32, +4 2d8+0 | 8 / 13 / +4 / 1d8 (4.5) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Dorrit Hallam (sturdiest) | Mace +3, avg 2.9 | 35% | 15.0 | 4.0 | 98% | 0% | no | FAIR |
| 1 | Oriel Tansfield (frailest) | Dagger +4, avg 3.0 | 65% | 7.2 | 3.6 | 90% | 0% | no | FAIR |
| 2 | Dorrit Hallam (sturdiest) | Mace +3, avg 2.6 | 35% | 18.7 | 4.0 | 99% | 0% | no | FAIR |
| 2 | Oriel Tansfield (frailest) | Dagger +4, avg 2.8 | 65% | 9.0 | 3.6 | 96% | 0% | no | FAIR |
| 3 | Dorrit Hallam (sturdiest) | Mace +3, avg 2.6 | 35% | 14.9 | 4.0 | 98% | 0% | no | FAIR |
| 3 | Oriel Tansfield (frailest) | Dagger +4, avg 2.8 | 65% | 7.2 | 3.6 | 89% | 0% | no | FAIR |

Fights: **1**: Pall-Walker wanders into the Lantern Guild Hall (Node 0; Fade Clock 0) (optional). **2**: Gilt Choristers close in at the Dye Market (Node 1; only at Fade Clock 2+ or if the dye order is taken openly) (optional). **3**: Living Mural in Ysolde's studio (Node 2; only if the Ask or lock fails) (optional).

### The Long Lullaby

Pregens: Marta Ondrová (Human Fighter 4, HP 40, AC 18); Lída Kovářová (Halfling Rogue 4, HP 31, AC 15); Hedvika Tichá (Elf Wizard 4, HP 26, AC 12); Vojtěch Zvonař (Dwarf Cleric 4, HP 35, AC 18); Rozálie Černá (Tiefling Bard 4, HP 31, AC 13).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Porcelain Nurse | bible | HP 33, +4 1d10+2 | 8 / 14 / +4 / 1d10 (5.5) |
| 2 | 1 x Lullaby Moth Swarm | bible | HP 39, +6 2d4+0 | 10 / 12 / +6 / 1d4 (2.5) |
| 3 | 1 x The Wax Mother | bible | HP 60, +5 2d6+3 | 15 / 13 / +5 / 1d6 (3.5) |
| 3 | 1 x Wax Effigy | bible | HP 9, +3 1d4+1 | 2 / 10 / +3 / 1d4 (2.5) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Marta Ondrová (sturdiest) | Longsword +6, avg 5.7 | 35% | 19.9 | 2.1 | 100% | 0% | no | FAIR |
| 1 | Hedvika Tichá (frailest) | Quarterstaff +1, avg 2.3 | 65% | 7.6 | 4.8 | 78% | 0% | no | FAIR |
| 2 | Marta Ondrová (sturdiest) | Longsword +6, avg 6.6 | 45% | 33.0 | 2.1 | 100% | 0% | no | FAIR |
| 2 | Hedvika Tichá (frailest) | Fire Bolt (disadvantage) +6, avg 3.1 | 75% | 13.6 | 4.2 | 99% | 0% | no | FAIR |
| 3 | Marta Ondrová (sturdiest) | Longsword +6, avg 6.2 | 40% | 17.3 | 4.3 | 100% | 0% | no | FAIR |
| 3 | Hedvika Tichá (frailest) | Fire Bolt (disadvantage) +6, avg 5.4 | 70% | 6.7 | 5.3 | 80% | 0% | no | FAIR |

Fights: **1**: Porcelain Nurse pours sleep-wax at the Candle Market (Svíčkov, Chapter 1, Session 1 village; default order) (optional). **2**: Lullaby Moth Swarm in the Svíčkov dream (only if a hero goes under; from Cradle Clock 3) (optional). **3**: The Wax Mother steps down at Cradle Clock 6 (Svíčkov climax, with one Wax Effigy) (optional).

### The Low Dark

Pregens: Ketil Barrow (Stone Giant Barbarian 3, HP 32, AC 13); Nell Tarbucket (Gnome Rogue 3, HP 24, AC 14); Corisande Ashby (Tiefling Warlock 3, HP 24, AC 11); Bronwen Skerry (Dwarf Cleric 3, HP 27, AC 18); Jory Palliser (Human Bard 3, HP 21, AC 14).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Gilded Husk | bible | HP 30, +4 2d6+2 | 8 / 13 / +4 / 1d6 (3.5) |
| 2 | 1 x Harbor Marine | bible | HP 30, +4 2d6+2 | 8 / 16 / +4 / 1d6 (3.5) |
| 3 | 1 x Choir Wraith | bible | HP 28, +5 2d8+0 | 7 / 14 / +5 / 1d8 (4.5) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Bronwen Skerry (sturdiest) | Mace +3, avg 2.6 | 35% | 20.8 | 4.0 | 100% | 0% | no | FAIR |
| 1 | Corisande Ashby (frailest) | Eldritch Blast (disadvantage) +5, avg 2.3 | 70% | 9.9 | 4.6 | 90% | 0% | no | FAIR |
| 2 | Bronwen Skerry (sturdiest) | Mace +3, avg 2.0 | 35% | 20.7 | 5.4 | 98% | 0% | no | FAIR |
| 2 | Corisande Ashby (frailest) | Dagger +3, avg 1.5 | 70% | 9.9 | 6.4 | 81% | 0% | no | FAIR |
| 3 | Bronwen Skerry (sturdiest) | Mace +3, avg 2.4 | 40% | 14.7 | 3.8 | 98% | 0% | no | FAIR |
| 3 | Corisande Ashby (frailest) | Eldritch Blast (disadvantage) +5, avg 2.0 | 75% | 7.4 | 4.9 | 77% | 0% | no | FAIR |

Fights: **1**: The Warm Coin, Dry Quay (Node 0). **2**: Captain's Bargain failure, Brass Gull (Node 1) (optional). **3**: Trial of the Verse failure, Singing Hulk (Node 2) (optional).

### The Singing Seal

Pregens: Idris Mawr (Stone Giant Barbarian 3, HP 32, AC 13); Mared Pugh (Human Ranger 3, HP 28, AC 15); Emrys Tudur (Dwarf Paladin 3, HP 28, AC 18); Heledd Wyn (Elf Druid 3, HP 24, AC 14); Siân Morgan (Tiefling Warlock 3, HP 24, AC 11).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Echo-Bat | bible | HP 14, +4 1d4+2 | 4 / 13 / +4 / 1d4 (2.5) |
| 2 | 1 x Rift Hand | bible | HP 16, +3 1d8+1 | 4 / 12 / +3 / 1d8 (4.5) |
| 3 | 1 x Rift Hand | bible | HP 16, +3 1d8+1 | 4 / 12 / +3 / 1d8 (4.5) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Emrys Tudur (sturdiest) | Longsword +4, avg 4.1 | 35% | 29.3 | 1.9 | 100% | 0% | no | FAIR |
| 1 | Siân Morgan (frailest) | Eldritch Blast (disadvantage) +5, avg 2.3 | 70% | 13.4 | 3.2 | 99% | 0% | no | FAIR |
| 2 | Emrys Tudur (sturdiest) | Longsword +4, avg 4.4 | 30% | 19.7 | 1.7 | 100% | 0% | no | FAIR |
| 2 | Siân Morgan (frailest) | Eldritch Blast (disadvantage) +5, avg 2.7 | 65% | 8.4 | 2.7 | 95% | 0% | no | FAIR |
| 3 | Emrys Tudur (sturdiest) | Longsword +4, avg 4.4 | 30% | 19.6 | 1.7 | 100% | 0% | no | FAIR |
| 3 | Siân Morgan (frailest) | Eldritch Blast (disadvantage) +5, avg 2.7 | 65% | 8.5 | 2.7 | 95% | 0% | no | FAIR |

Fights: **1**: The Falling Cage (Node 0). **2**: The Terminus, Prys's men (Node 1) (optional). **3**: The Seal-Keepers' Ledge, Ceridwen's kegs (Node 2) (optional).

### The Sown Field

Pregens: Antheia Hipponakis (Human Paladin 3, HP 28, AC 18); Brison of the High Pastures (Stone Giant Ranger 3, HP 28, AC 15); Charis of the Spring (Elf Druid 3, HP 24, AC 14); Doros the Pin (Halfling Monk 3, HP 24, AC 15); Eunike Bronzescale (Dragonborn Sorcerer 3, HP 23, AC 14).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Sown Sprout | bible | HP 32, +4 1d8+2 | 8 / 14 / +4 / 1d8 (4.5) |
| 2 | 1 x Spring Serpent | bible | HP 45, +5 1d10+3 | 11 / 14 / +5 / 1d10 (5.5) |
| 3 | 1 x Spear-Sworn | bible | HP 22, +4 1d6+2 | 6 / 16 / +4 / 1d6 (3.5) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Antheia Hipponakis (sturdiest) | Longsword +5, avg 4.7 | 35% | 17.1 | 2.4 | 100% | 0% | no | FAIR |
| 1 | Eunike Bronzescale (frailest) | Acid Splash (DC 13), avg 2.1 | 55% | 9.5 | 4.6 | 90% | 0% | no | FAIR |
| 2 | Antheia Hipponakis (sturdiest) | Longsword +5, avg 4.7 | 40% | 12.9 | 3.2 | 98% | 0% | no | FAIR |
| 2 | Eunike Bronzescale (frailest) | Acid Splash (DC 13), avg 2.1 | 60% | 7.4 | 6.0 | 65% | 0% | no | FAIR |
| 2 | Charis of the Spring (other) | Quarterstaff +1, avg 1.2 | 60% | 7.7 | 10.9 | 33% | 0% | no | UNFAIR |
| 3 | Antheia Hipponakis (sturdiest) | Longsword +5, avg 4.0 | 35% | 21.4 | 2.5 | 100% | 0% | no | FAIR |
| 3 | Eunike Bronzescale (frailest) | Acid Splash (DC 13), avg 2.1 | 55% | 11.9 | 3.6 | 98% | 0% | no | FAIR |

Fights: **1**: The Truce Feast, the ground cracks (Node 0). **2**: The Drakon's Spring, Spring Serpents (Node 2) (optional). **3**: The Bronze Shrine door, Spear-Sworn (Node 3) (optional).

### The Sown Sea

Pregens: Antheia Hipponakis (Human Paladin 4, HP 36, AC 18); Brison of the High Pastures (Stone Giant Ranger 4, HP 36, AC 16); Charis of the Spring (Elf Druid 4, HP 31, AC 14); Doros the Pin (Halfling Monk 4, HP 31, AC 16); Eunike Bronzescale (Dragonborn Sorcerer 4, HP 30, AC 14).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Sown Oarsman | bible | HP 30, +5 1d8+3 | 8 / 14 / +5 / 1d8 (4.5) |
| 2 | 1 x Sown Oarsman | bible | HP 30, +5 1d8+3 | 8 / 14 / +5 / 1d8 (4.5) |
| 2 | 1 x Furrow Deckhand | bible | HP 9, +3 1d4+1 | 2 / 11 / +3 / 1d4 (2.5) |
| 3 | 1 x Thoas the Bosun | bible | HP 58, +4 1d6+2 | 15 / 15 / +4 / 1d6 (3.5) |
| 3 | 1 x Furrow Deckhand | bible | HP 9, +3 1d4+1 | 2 / 11 / +3 / 1d4 (2.5) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Antheia Hipponakis (sturdiest) | Longsword +6, avg 5.7 | 40% | 19.1 | 2.1 | 100% | 0% | no | FAIR |
| 1 | Eunike Bronzescale (frailest) | Fire Bolt (disadvantage) +6, avg 2.3 | 60% | 11.2 | 4.6 | 92% | 0% | no | FAIR |
| 2 | Antheia Hipponakis (sturdiest) | Longsword +6, avg 5.7 | 40% | 13.4 | 3.3 | 100% | 0% | no | FAIR |
| 2 | Eunike Bronzescale (frailest) | Fire Bolt (disadvantage) +6, avg 2.3 | 60% | 7.7 | 6.3 | 78% | 0% | no | FAIR |
| 2 | Charis of the Spring (other) | Quarterstaff +1, avg 1.2 | 60% | 7.9 | 10.8 | 47% | 0% | no | UNFAIR |
| 3 | Antheia Hipponakis (sturdiest) | Longsword +6, avg 5.3 | 35% | 16.8 | 4.9 | 100% | 0% | no | FAIR |
| 3 | Eunike Bronzescale (frailest) | Acid Splash (DC 14), avg 2.3 | 55% | 9.4 | 9.0 | 66% | 0% | no | FAIR |
| 3 | Charis of the Spring (other) | Quarterstaff +1, avg 1.0 | 55% | 9.6 | 18.6 | 17% | 0% | no | UNFAIR |

Fights: **1**: The Truce Games, oarsmen climb the quay (Chapter 1, Node 0). **2**: The Ropewalk, pit guard and deckhands (Chapter 1, Node 3) (optional). **3**: The Breakwater, Thoas and his boarders (Chapter 1, Node 4) (optional).

### The Thirteenth Note

Pregens: Ysmay Ardent (Human Paladin 3, HP 28, AC 18); Tam Dovetail (Halfling Rogue 3, HP 24, AC 14); Aurelia Brask (Human Bard 3, HP 21, AC 14); Verity Ostrander (Elf Wizard 3, HP 20, AC 12); Odalys Shellcombe (Halfling Cleric 3, HP 24, AC 18).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Static Leech | bible | HP 27, +5 2d8+0 | 7 / 13 / +5 / 1d8 (4.5) |
| 2 | 1 x Folio Warden | bible | HP 34, +4 2d8+0 | 9 / 15 / +4 / 1d8 (4.5) |
| 3 | 1 x Glass Sentinel | bible | HP 32, +4 2d8+0 | 8 / 13 / +4 / 1d8 (4.5) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Ysmay Ardent (sturdiest) | Longsword +5, avg 5.1 | 40% | 15.2 | 2.1 | 100% | 0% | no | FAIR |
| 1 | Verity Ostrander (frailest) | Acid Splash (DC 13), avg 2.1 | 70% | 6.7 | 4.2 | 81% | 0% | no | FAIR |
| 2 | Ysmay Ardent (sturdiest) | Longsword +5, avg 4.3 | 35% | 17.2 | 2.9 | 100% | 0% | no | FAIR |
| 2 | Verity Ostrander (frailest) | Acid Splash (DC 13), avg 2.1 | 65% | 7.2 | 5.1 | 75% | 0% | no | FAIR |
| 3 | Ysmay Ardent (sturdiest) | Longsword +5, avg 5.1 | 35% | 17.2 | 2.3 | 100% | 0% | no | FAIR |
| 3 | Verity Ostrander (frailest) | Acid Splash (DC 13), avg 2.1 | 65% | 7.2 | 4.6 | 79% | 0% | no | FAIR |

Fights: **1**: The Cradle, Static Leech from the thirteenth vat (Node 0). **2**: The Chart Library, closed stacks (Node 1) (optional). **3**: The Quiet Hall, the Glass Sentinel (Node 2) (optional).

### Twelve Bells

Pregens: Marta Ondrová (Human Fighter 3, HP 28, AC 18); Lída Kovářová (Halfling Rogue 3, HP 24, AC 14); Hedvika Tichá (Elf Wizard 3, HP 20, AC 12); Vojtěch Zvonař (Dwarf Cleric 3, HP 27, AC 18); Rozálie Černá (Tiefling Bard 3, HP 21, AC 13).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Hollow Warden | bible | HP 30, +5 1d8+3 | 8 / 16 / +5 / 1d8 (4.5) |
| 2 | 1 x Chrono-Hound | bible | HP 22, +4 1d6+2 | 6 / 13 / +4 / 1d6 (3.5) |
| 3 | 1 x Time-Tick Swarm | bible | HP 13, +4 2d4+0 | 3 / 12 / +4 / 1d4 (2.5) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Marta Ondrová (sturdiest) | Longsword +5, avg 4.0 | 40% | 15.2 | 2.9 | 99% | 0% | no | FAIR |
| 1 | Hedvika Tichá (frailest) | Acid Splash (DC 13), avg 2.1 | 70% | 6.7 | 4.6 | 77% | 0% | no | FAIR |
| 2 | Marta Ondrová (sturdiest) | Longsword +5, avg 5.1 | 35% | 21.5 | 1.9 | 100% | 0% | no | FAIR |
| 2 | Hedvika Tichá (frailest) | Acid Splash (DC 13), avg 2.1 | 65% | 9.0 | 3.6 | 94% | 0% | no | FAIR |
| 3 | Marta Ondrová (sturdiest) | Longsword +5, avg 2.6 | 35% | 29.2 | 1.7 | 100% | 0% | no | FAIR |
| 3 | Hedvika Tichá (frailest) | Chill Touch (disadvantage) +5, avg 2.2 | 65% | 12.1 | 2.6 | 99% | 0% | no | FAIR |

Fights: **1**: The Noon Dream, the Hollow Warden walks at Tomik (Node 0). **2**: The Graveyard of the Not-Yet-Dead, Chrono-Hounds (Node 2) (optional). **3**: The Registry of Fixed Hours, the Ledger's swarm (Node 3) (optional).

### Weeping Mortar

Pregens: Torva (Stone Giant Fighter 3, HP 28, AC 18); Zibbet Nim (Gnome Rogue 3, HP 24, AC 14); Adda Sennu (Human Wizard 3, HP 20, AC 12); Kettu (Dwarf Cleric 3, HP 27, AC 18); Sefa (Tiefling Bard 3, HP 21, AC 13).

| Fight | Creature (seated) | Source | Authored | After scaling: HP / AC / to hit / damage (avg) |
|---|---|---|---|---|
| 1 | 1 x Rubble Sentinel | bible | HP 30, +5 1d8+3 | 8 / 16 / +5 / 1d8 (4.5) |
| 2 | 1 x Dust Jackal | bible | HP 22, +4 1d6+2 | 6 / 13 / +4 / 1d6 (3.5) |
| 3 | 1 x Rust Mite Swarm | bible | HP 13, +4 2d4+0 | 3 / 12 / +4 / 1d4 (2.5) |

| Fight | Hero | Best at-will | Hit by | Falls in | Kills in | Wins | Massive dmg | Crit after 1 hit | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Torva (sturdiest) | Longsword +5, avg 4.0 | 40% | 15.2 | 2.9 | 99% | 0% | no | FAIR |
| 1 | Adda Sennu (frailest) | Acid Splash (DC 13), avg 2.1 | 70% | 6.7 | 4.6 | 77% | 0% | no | FAIR |
| 2 | Torva (sturdiest) | Longsword +5, avg 5.1 | 35% | 21.6 | 1.9 | 100% | 0% | no | FAIR |
| 2 | Adda Sennu (frailest) | Acid Splash (DC 13), avg 2.1 | 65% | 8.9 | 3.6 | 95% | 0% | no | FAIR |
| 3 | Torva (sturdiest) | Longsword +5, avg 2.6 | 35% | 29.3 | 1.8 | 100% | 0% | no | FAIR |
| 3 | Adda Sennu (frailest) | Chill Touch (disadvantage) +5, avg 2.2 | 65% | 12.1 | 2.6 | 99% | 0% | no | FAIR |

Fights: **1**: The First Course, the scaffold (Node 0). **2**: The Pioneers' Quarry, Dust Jackals (Node 2) (optional). **3**: The Old Cistern, the Rust Mite Swarm (Node 3) (optional).

## Friction / simplification

- The level raise on #2083 alone does not fix Jersey Devil: see its projection table. Abyssal Descent at level 7 still leaves the Scholar and the Pact-Bound far behind in the Chiropteran Hulk fight.
- Several bibles give solo-hero stat variants that the engine does not read (assumption 8).
- Some creatures named in opening fights have no stat block (assumption 7).
- A bible pack note does not set the creature count in a medium campaign. The DM does (list B).

Task text: "can die to one critical at full HP" can never happen in this engine.
