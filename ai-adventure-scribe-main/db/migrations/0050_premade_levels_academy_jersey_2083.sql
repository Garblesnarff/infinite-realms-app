-- #2083: the pregenerated heroes of the Academy of Arcane Gastronomy start at level 3 and those of
-- Curse of the Jersey Devil at level 5 (Rob's decision, 12-24).
--
-- Data only, templates only. Characters already made from the old templates are copies and are
-- not touched. Absolute values, so a second run writes the same rows. A no-op where both campaigns
-- are absent (fresh replay). ability_scores and equipment do not change: level 3 has no Ability
-- Score Improvement, and the Jersey heroes already hold their level 4 one (0049). The column is
-- not written because five Academy rows were seeded outside this repository.
--
-- Changes production rows: applied only on Rob's typed line, ledger on #1703.
-- One DO block, so it applies completely or not at all.
DO $migration$
BEGIN
  UPDATE public.starter_character_templates
  SET level = 3,
      subclass = 'School of Evocation',
      spells = '{"cantrips": ["fire-bolt", "light", "mage-hand"], "knownSpells": ["magic-missile", "shield", "mage-armor", "sleep", "detect-magic", "identify", "find-familiar", "comprehend-languages", "misty-step", "scorching-ray"], "preparedSpells": ["magic-missile", "shield", "mage-armor", "sleep", "misty-step", "scorching-ray"]}'::jsonb
  WHERE starter_campaign_id = 'academy-of-arcane-gastronomy'
    AND template_key = 'the-apprentice'
    AND class = 'Wizard';

  UPDATE public.starter_character_templates
  SET level = 3,
      subclass = 'Champion'
  WHERE starter_campaign_id = 'academy-of-arcane-gastronomy'
    AND template_key = 'the-gourmand'
    AND class = 'Fighter';

  UPDATE public.starter_character_templates
  SET level = 3,
      subclass = 'Circle of the Land',
      spells = '{"cantrips": ["produce-flame", "guidance", "druidcraft"], "knownSpells": [], "preparedSpells": ["healing-word", "entangle", "faerie-fire", "thunderwave", "flaming-sphere", "lesser-restoration"]}'::jsonb
  WHERE starter_campaign_id = 'academy-of-arcane-gastronomy'
    AND template_key = 'the-herbalist'
    AND class = 'Druid';

  UPDATE public.starter_character_templates
  SET level = 3,
      subclass = 'Thief'
  WHERE starter_campaign_id = 'academy-of-arcane-gastronomy'
    AND template_key = 'the-kitchen-hand'
    AND class = 'Rogue';

  UPDATE public.starter_character_templates
  SET level = 3,
      subclass = 'Oath of Devotion',
      spells = '{"cantrips": [], "knownSpells": [], "preparedSpells": ["bless", "cure-wounds", "divine-favor"]}'::jsonb
  WHERE starter_campaign_id = 'academy-of-arcane-gastronomy'
    AND template_key = 'the-oathbound'
    AND class = 'Paladin';

  UPDATE public.starter_character_templates
  SET level = 3,
      subclass = 'Draconic Bloodline',
      spells = '{"cantrips": ["fire-bolt", "light", "mage-hand", "prestidigitation"], "knownSpells": ["burning-hands", "magic-missile", "shield", "scorching-ray"], "preparedSpells": []}'::jsonb
  WHERE starter_campaign_id = 'academy-of-arcane-gastronomy'
    AND template_key = 'the-sous-chef'
    AND class = 'Sorcerer';

  UPDATE public.starter_character_templates
  SET level = 5,
      spells = '{"cantrips": [], "knownSpells": ["hunters-mark", "goodberry", "speak-with-animals", "pass-without-trace"], "preparedSpells": []}'::jsonb
  WHERE starter_campaign_id = 'curse-of-the-jersey-devil'
    AND template_key = 'the-tracker'
    AND class = 'Ranger';

  UPDATE public.starter_character_templates
  SET level = 5,
      spells = '{"cantrips": ["sacred-flame", "guidance", "spare-the-dying", "light"], "knownSpells": [], "preparedSpells": ["guiding-bolt", "healing-word", "protection-from-evil-and-good", "detect-magic", "aid", "hold-person", "prayer-of-healing", "zone-of-truth", "spirit-guardians"]}'::jsonb
  WHERE starter_campaign_id = 'curse-of-the-jersey-devil'
    AND template_key = 'the-circuit-preacher'
    AND class = 'Cleric';

  UPDATE public.starter_character_templates
  SET level = 5,
      spells = '{"cantrips": ["fire-bolt", "light", "mage-hand", "prestidigitation"], "knownSpells": ["magic-missile", "shield", "mage-armor", "sleep", "detect-magic", "identify", "find-familiar", "comprehend-languages", "misty-step", "scorching-ray", "invisibility", "detect-thoughts", "fireball", "counterspell"], "preparedSpells": ["magic-missile", "shield", "mage-armor", "sleep", "misty-step", "scorching-ray", "invisibility", "fireball", "counterspell"]}'::jsonb
  WHERE starter_campaign_id = 'curse-of-the-jersey-devil'
    AND template_key = 'the-almanac-keeper'
    AND class = 'Wizard';

  UPDATE public.starter_character_templates
  SET level = 5
  WHERE starter_campaign_id = 'curse-of-the-jersey-devil'
    AND template_key = 'the-moonshiner'
    AND class = 'Rogue';

  UPDATE public.starter_character_templates
  SET level = 5
  WHERE starter_campaign_id = 'curse-of-the-jersey-devil'
    AND template_key = 'the-furnace-born'
    AND class = 'Fighter';

  -- A row that is missing, or holds another class, was skipped above with no error. So count the
  -- rows that took their new level and roll the whole block back unless all eleven did. A database
  -- with neither campaign (fresh replay: the seeds are no-ops there) has nothing to check.
  IF EXISTS (
    SELECT 1 FROM public.starter_campaigns
    WHERE id IN ('academy-of-arcane-gastronomy', 'curse-of-the-jersey-devil')
  ) AND (
    SELECT count(*)
    FROM public.starter_character_templates AS t
    JOIN (VALUES
      ('academy-of-arcane-gastronomy', 'the-apprentice', 'Wizard', 3),
      ('academy-of-arcane-gastronomy', 'the-gourmand', 'Fighter', 3),
      ('academy-of-arcane-gastronomy', 'the-herbalist', 'Druid', 3),
      ('academy-of-arcane-gastronomy', 'the-kitchen-hand', 'Rogue', 3),
      ('academy-of-arcane-gastronomy', 'the-oathbound', 'Paladin', 3),
      ('academy-of-arcane-gastronomy', 'the-sous-chef', 'Sorcerer', 3),
      ('curse-of-the-jersey-devil', 'the-tracker', 'Ranger', 5),
      ('curse-of-the-jersey-devil', 'the-circuit-preacher', 'Cleric', 5),
      ('curse-of-the-jersey-devil', 'the-almanac-keeper', 'Wizard', 5),
      ('curse-of-the-jersey-devil', 'the-moonshiner', 'Rogue', 5),
      ('curse-of-the-jersey-devil', 'the-furnace-born', 'Fighter', 5)
    ) AS want (campaign, key, class, level)
      ON t.starter_campaign_id = want.campaign AND t.template_key = want.key
        AND t.class = want.class AND t.level = want.level
  ) <> 11 THEN
    RAISE EXCEPTION '#2083: not all eleven premade rows took their new level (missing row or unexpected class)';
  END IF;
END
$migration$;
