-- #1906: story map progress belongs to one playthrough, which is one character in one player
-- campaign. Before this, both tables were keyed by campaign only, so a second hero of the same
-- campaign started with the first hero's places.
--
-- Existing rows take the character of the session that wrote them (first_session_id /
-- session_id). Rows whose session is gone (set null on delete) or has no character cannot be
-- given a playthrough, so they are deleted.
ALTER TABLE "story_map_progress" ADD COLUMN "character_id" uuid;--> statement-breakpoint
ALTER TABLE "story_map_revealed_edges" ADD COLUMN "character_id" uuid;--> statement-breakpoint
UPDATE "story_map_progress" AS p SET "character_id" = s."character_id"
  FROM "game_sessions" AS s
  WHERE s."id" = p."first_session_id" AND s."campaign_id" = p."campaign_id";--> statement-breakpoint
UPDATE "story_map_revealed_edges" AS r SET "character_id" = s."character_id"
  FROM "game_sessions" AS s
  WHERE s."id" = r."session_id" AND s."campaign_id" = r."campaign_id";--> statement-breakpoint
DELETE FROM "story_map_progress" WHERE "character_id" IS NULL;--> statement-breakpoint
DELETE FROM "story_map_revealed_edges" WHERE "character_id" IS NULL;--> statement-breakpoint
ALTER TABLE "story_map_progress" ALTER COLUMN "character_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "story_map_revealed_edges" ALTER COLUMN "character_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "story_map_progress" ADD CONSTRAINT "story_map_progress_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_map_revealed_edges" ADD CONSTRAINT "story_map_revealed_edges_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
DROP INDEX "story_map_progress_campaign_place_key";--> statement-breakpoint
DROP INDEX "story_map_revealed_edges_campaign_from_to";--> statement-breakpoint
CREATE UNIQUE INDEX "story_map_progress_campaign_character_place_key" ON "story_map_progress" USING btree ("campaign_id","character_id","place_key");--> statement-breakpoint
CREATE UNIQUE INDEX "story_map_revealed_edges_campaign_character_from_to" ON "story_map_revealed_edges" USING btree ("campaign_id","character_id","from_key","to_key");
