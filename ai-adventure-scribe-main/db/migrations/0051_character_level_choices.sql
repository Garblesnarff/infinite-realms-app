-- #2232: which ability score improvements a hero has taken. The sheet cannot show it: +2 leaves
-- only a higher score. One row = done; a level the class owes with no row is still owed.
--
-- Additive: one new table, and rows in that table only. No existing row changes. Apply BEFORE the
-- code that reads it deploys (hero creation writes to it). The last statement can run again
-- safely after the deploy, for heroes made between the two.
CREATE TABLE "character_level_choices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"character_id" uuid NOT NULL,
	"class_name" text NOT NULL,
	"class_level" integer NOT NULL,
	"kind" text NOT NULL,
	"choice" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "character_level_choices" ADD CONSTRAINT "character_level_choices_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "character_level_choices_one_per_level" ON "character_level_choices" USING btree ("character_id","class_name","class_level","kind");--> statement-breakpoint
-- Server-only, like combat_intent_idempotency (0041).
ALTER TABLE "character_level_choices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON "character_level_choices" FROM anon, authenticated;--> statement-breakpoint
-- Heroes that exist now. A hero CREATED at or above an ability level has that increase in its
-- starting scores. Two ways to know it:
--   1. creation grants the features of every level in the same request, so a feature of that level
--      (or higher) made within a minute of the hero proves the starting level;
--   2. a premade, imported or pre-origin hero with no feature from creation at all (older code, or
--      an import) counts as created at its level, except for a level whose "Ability Score
--      Improvement" feature came later: only a level-up gives that one. Other late features prove
--      nothing: opening a paladin's sheet and a late subclass pick write rows too.
-- Everything else stays owed: a wizard hero starts at level 1.
INSERT INTO "character_level_choices" ("character_id", "class_name", "class_level", "kind")
SELECT c."id", cls."name", asi."lvl", 'ability-score'
FROM "characters" AS c
JOIN (VALUES
  ('Barbarian', ARRAY[4,8,12,16,19]), ('Bard', ARRAY[4,8,12,16,19]),
  ('Cleric', ARRAY[4,8,12,16,19]), ('Druid', ARRAY[4,8,12,16,19]),
  ('Fighter', ARRAY[4,6,8,12,14,16,19]), ('Monk', ARRAY[4,8,12,16,19]),
  ('Paladin', ARRAY[4,8,12,16,19]), ('Ranger', ARRAY[4,8,12,16,19]),
  ('Rogue', ARRAY[4,8,10,12,16,19]), ('Sorcerer', ARRAY[4,8,12,16,19]),
  ('Warlock', ARRAY[4,8,12,16,19]), ('Wizard', ARRAY[4,8,12,16,19])
) AS cls("name", "levels") 
  -- The same match as findSrdClass in shared/srd-class-data.ts.
  ON regexp_replace(lower(c."class"), '[^a-z0-9]', '', 'g') = lower(cls."name")
CROSS JOIN LATERAL unnest(cls."levels") AS asi("lvl")
WHERE c."level" >= asi."lvl"
  AND (
    EXISTS (
      SELECT 1 FROM "character_features" AS f
      WHERE f."character_id" = c."id"
        AND f."acquired_at_level" >= asi."lvl"
        AND f."created_at" <= c."created_at" + interval '1 minute'
    )
    OR (
      c."origin" <> 'custom'
      AND NOT EXISTS (
        SELECT 1 FROM "character_features" AS f
        JOIN "class_features_library" AS lib ON lib."id" = f."feature_id"
        WHERE f."character_id" = c."id"
          AND (
            f."created_at" <= c."created_at" + interval '1 minute'
            OR (f."acquired_at_level" = asi."lvl" AND lib."feature_name" = 'Ability Score Improvement')
          )
      )
    )
  )
ON CONFLICT DO NOTHING;
