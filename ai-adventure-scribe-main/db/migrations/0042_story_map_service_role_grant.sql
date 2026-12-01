-- #1821: grant service_role on the four story map tables (+ schema reload).
--
-- 0038/0039 enable RLS and revoke from anon/authenticated but grant nothing to
-- service_role, so the ingest (Supabase client with the service-role key,
-- tools/lore-keeper-ingest/src/reingest-database.ts) fails on its first read:
-- "Could not find the table 'public.story_map_places' in the schema cache".
-- Hetzner's read-only dry run on 11-28 found the four tables carry the owner's
-- ACL only on prod.
--
-- The GRANTs below fix the schema-cache exposure. The four service_role
-- policies make the grant effective where service_role does not carry
-- BYPASSRLS (the #1784 lockdown pattern): with RLS enabled and no policy, a
-- service_role write errors 42501 and a read returns zero rows. On Supabase
-- prod, where service_role bypasses RLS, the policies are a no-op. Nothing is
-- granted to anon or authenticated.
-- The EXECUTE grant on replace_story_map_edges already exists
-- (db/migrations/20261126_replace_story_map_edges.sql, last line), so it is
-- not repeated here; the real-DB test verifies the call works as service_role.

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.story_map_places,
  public.story_map_edges,
  public.story_map_progress,
  public.story_map_revealed_edges
TO service_role;
--> statement-breakpoint
CREATE POLICY story_map_places_service_all
  ON public.story_map_places
  FOR ALL TO service_role USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY story_map_edges_service_all
  ON public.story_map_edges
  FOR ALL TO service_role USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY story_map_progress_service_all
  ON public.story_map_progress
  FOR ALL TO service_role USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY story_map_revealed_edges_service_all
  ON public.story_map_revealed_edges
  FOR ALL TO service_role USING (true) WITH CHECK (true);
--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
