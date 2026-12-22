-- #2083: the pregenerated heroes of Curse of the Jersey Devil start at level 4 and those of
-- Abyssal Descent at level 7, the first level of each bible's range (Rob's decision, 12-22).
--
-- Data only, templates only. Characters already made from the old templates are copies and are
-- not touched. Absolute values, so a second run writes the same rows. A no-op where both campaigns
-- are absent (fresh replay). ability_scores are final scores and include the Ability Score
-- Improvements (level 4; the level 7 Fighter also level 6), because no create path adds them.
--
-- Changes production rows: applied only on Rob's typed line, ledger on #1703.
-- One DO block, so it applies completely or not at all.
DO $migration$
BEGIN
  UPDATE public.starter_character_templates
  SET level = 4,
      subclass = 'Hunter',
      ability_scores = '{"strength": 12, "dexterity": 18, "constitution": 14, "intelligence": 10, "wisdom": 15, "charisma": 9}'::jsonb,
      equipment = '["studded leather", "longbow", "quiver with 20 arrows", "shortsword", "shortsword", "explorer''s pack", "hunting trap", "potion of healing"]'::jsonb,
      spells = '{"cantrips": [], "knownSpells": ["hunters-mark", "goodberry", "speak-with-animals"], "preparedSpells": []}'::jsonb
  WHERE starter_campaign_id = 'curse-of-the-jersey-devil'
    AND template_key = 'the-tracker'
    AND class = 'Ranger';

  UPDATE public.starter_character_templates
  SET level = 4,
      subclass = 'Life Domain',
      ability_scores = '{"strength": 14, "dexterity": 10, "constitution": 15, "intelligence": 11, "wisdom": 18, "charisma": 12}'::jsonb,
      equipment = '["chain mail", "mace", "shield", "holy symbol", "priest''s pack", "hand bell", "potion of healing"]'::jsonb,
      spells = '{"cantrips": ["sacred-flame", "guidance", "spare-the-dying", "light"], "knownSpells": [], "preparedSpells": ["guiding-bolt", "healing-word", "protection-from-evil-and-good", "detect-magic", "aid", "hold-person", "prayer-of-healing", "zone-of-truth"]}'::jsonb
  WHERE starter_campaign_id = 'curse-of-the-jersey-devil'
    AND template_key = 'the-circuit-preacher'
    AND class = 'Cleric';

  UPDATE public.starter_character_templates
  SET level = 4,
      subclass = 'School of Evocation',
      ability_scores = '{"strength": 8, "dexterity": 14, "constitution": 14, "intelligence": 18, "wisdom": 13, "charisma": 11}'::jsonb,
      equipment = '["quarterstaff", "component pouch", "spellbook", "scholar''s pack", "ink and quill", "brass pocket telescope", "potion of healing"]'::jsonb,
      spells = '{"cantrips": ["fire-bolt", "light", "mage-hand", "prestidigitation"], "knownSpells": ["magic-missile", "shield", "mage-armor", "sleep", "detect-magic", "identify", "find-familiar", "comprehend-languages", "misty-step", "scorching-ray", "invisibility", "detect-thoughts"], "preparedSpells": ["magic-missile", "shield", "mage-armor", "sleep", "detect-magic", "misty-step", "scorching-ray", "invisibility"]}'::jsonb
  WHERE starter_campaign_id = 'curse-of-the-jersey-devil'
    AND template_key = 'the-almanac-keeper'
    AND class = 'Wizard';

  UPDATE public.starter_character_templates
  SET level = 4,
      subclass = 'Thief',
      ability_scores = '{"strength": 10, "dexterity": 19, "constitution": 15, "intelligence": 12, "wisdom": 10, "charisma": 13}'::jsonb,
      equipment = '["studded leather", "shortsword", "hand crossbow", "case with 20 crossbow bolts", "thieves'' tools", "burglar''s pack", "copper still coil", "potion of healing"]'::jsonb,
      spells = NULL
  WHERE starter_campaign_id = 'curse-of-the-jersey-devil'
    AND template_key = 'the-moonshiner'
    AND class = 'Rogue';

  UPDATE public.starter_character_templates
  SET level = 4,
      subclass = 'Champion',
      ability_scores = '{"strength": 19, "dexterity": 12, "constitution": 16, "intelligence": 9, "wisdom": 12, "charisma": 10}'::jsonb,
      equipment = '["chain mail", "battleaxe", "shield", "light crossbow", "case with 20 crossbow bolts", "dungeoneer''s pack", "iron slag talisman", "potion of healing"]'::jsonb,
      spells = NULL
  WHERE starter_campaign_id = 'curse-of-the-jersey-devil'
    AND template_key = 'the-furnace-born'
    AND class = 'Fighter';

  UPDATE public.starter_character_templates
  SET level = 7,
      subclass = 'Champion',
      ability_scores = '{"strength": 20, "dexterity": 12, "constitution": 14, "intelligence": 10, "wisdom": 13, "charisma": 10}'::jsonb,
      equipment = '["longsword", "shield", "splint armor", "light crossbow", "case with 20 crossbow bolts", "dungeoneer''s pack", "trophy from fallen enemy", "potion of healing", "potion of healing"]'::jsonb,
      spells = NULL
  WHERE starter_campaign_id = 'abyssal-descent'
    AND template_key = 'the-veteran'
    AND class = 'Fighter';

  UPDATE public.starter_character_templates
  SET level = 7,
      subclass = 'School of Evocation',
      ability_scores = '{"strength": 8, "dexterity": 12, "constitution": 12, "intelligence": 20, "wisdom": 14, "charisma": 10}'::jsonb,
      equipment = '["quarterstaff", "spellbook", "component pouch", "scholar''s pack", "ink and quill", "research notes on the Abyss", "potion of healing", "potion of healing"]'::jsonb,
      spells = '{"cantrips": ["fire-bolt", "light", "mage-hand", "message"], "knownSpells": ["magic-missile", "shield", "mage-armor", "detect-magic", "identify", "comprehend-languages", "feather-fall", "misty-step", "invisibility", "detect-thoughts", "see-invisibility", "counterspell", "dispel-magic", "fireball", "magic-circle", "tongues", "banishment", "dimension-door"], "preparedSpells": ["magic-missile", "shield", "mage-armor", "detect-magic", "feather-fall", "misty-step", "see-invisibility", "counterspell", "dispel-magic", "fireball", "banishment", "dimension-door"]}'::jsonb
  WHERE starter_campaign_id = 'abyssal-descent'
    AND template_key = 'the-scholar'
    AND class = 'Wizard';

  UPDATE public.starter_character_templates
  SET level = 7,
      subclass = 'Hunter',
      ability_scores = '{"strength": 14, "dexterity": 18, "constitution": 14, "intelligence": 12, "wisdom": 14, "charisma": 8}'::jsonb,
      equipment = '["longbow", "quiver with 20 arrows", "shortsword", "shortsword", "studded leather", "explorer''s pack", "hunting trap", "trophy from dangerous quarry", "potion of healing", "potion of healing"]'::jsonb,
      spells = '{"cantrips": [], "knownSpells": ["hunters-mark", "cure-wounds", "goodberry", "pass-without-trace", "silence"], "preparedSpells": []}'::jsonb
  WHERE starter_campaign_id = 'abyssal-descent'
    AND template_key = 'the-hunter'
    AND class = 'Ranger';

  UPDATE public.starter_character_templates
  SET level = 7,
      subclass = 'The Fiend',
      ability_scores = '{"strength": 8, "dexterity": 14, "constitution": 14, "intelligence": 12, "wisdom": 10, "charisma": 20}'::jsonb,
      equipment = '["eldritch focus", "studded leather", "light crossbow", "case with 20 crossbow bolts", "scholar''s pack", "dark ritual components", "patron''s gift", "potion of healing", "potion of healing"]'::jsonb,
      spells = '{"cantrips": ["eldritch-blast", "mage-hand", "minor-illusion"], "knownSpells": ["hellish-rebuke", "charm-person", "misty-step", "hold-person", "counterspell", "fly", "dimension-door", "banishment"], "preparedSpells": []}'::jsonb
  WHERE starter_campaign_id = 'abyssal-descent'
    AND template_key = 'the-pact-bound'
    AND class = 'Warlock';

  UPDATE public.starter_character_templates
  SET level = 7,
      subclass = 'Hunter',
      ability_scores = '{"strength": 10, "dexterity": 20, "constitution": 12, "intelligence": 12, "wisdom": 14, "charisma": 10}'::jsonb,
      equipment = '["hand crossbow", "case with 20 crossbow bolts", "rapier", "studded leather", "dark cloak", "underground survival kit", "Underdark navigation tools", "potion of healing", "potion of healing"]'::jsonb,
      spells = '{"cantrips": [], "knownSpells": ["hunters-mark", "cure-wounds", "fog-cloud", "pass-without-trace", "spike-growth"], "preparedSpells": []}'::jsonb
  WHERE starter_campaign_id = 'abyssal-descent'
    AND template_key = 'the-exile'
    AND class = 'Ranger';

  -- A row that is missing, or holds another class, was skipped above with no error. So count the
  -- rows that took their new level and roll the whole block back unless all ten did. A database
  -- with neither campaign (fresh replay: the seeds are no-ops there) has nothing to check.
  IF EXISTS (
    SELECT 1 FROM public.starter_campaigns
    WHERE id IN ('curse-of-the-jersey-devil', 'abyssal-descent')
  ) AND (
    SELECT count(*)
    FROM public.starter_character_templates AS t
    JOIN (VALUES
      ('curse-of-the-jersey-devil', 'the-tracker', 'Ranger', 4),
      ('curse-of-the-jersey-devil', 'the-circuit-preacher', 'Cleric', 4),
      ('curse-of-the-jersey-devil', 'the-almanac-keeper', 'Wizard', 4),
      ('curse-of-the-jersey-devil', 'the-moonshiner', 'Rogue', 4),
      ('curse-of-the-jersey-devil', 'the-furnace-born', 'Fighter', 4),
      ('abyssal-descent', 'the-veteran', 'Fighter', 7),
      ('abyssal-descent', 'the-scholar', 'Wizard', 7),
      ('abyssal-descent', 'the-hunter', 'Ranger', 7),
      ('abyssal-descent', 'the-pact-bound', 'Warlock', 7),
      ('abyssal-descent', 'the-exile', 'Ranger', 7)
    ) AS want (campaign, key, class, level)
      ON t.starter_campaign_id = want.campaign AND t.template_key = want.key
        AND t.class = want.class AND t.level = want.level
  ) <> 10 THEN
    RAISE EXCEPTION '#2083: not all ten premade rows took their new level (missing row or unexpected class)';
  END IF;
END
$migration$;
