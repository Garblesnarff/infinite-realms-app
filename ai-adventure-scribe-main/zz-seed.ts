// Puts the real campaigns (from the content repo) and the premades into the private database.
// The real parser and chunker, but plain SQL in place of the Supabase client. No embeddings.
const A = process.env.A!;
const C = '/home/claude/infinite-realms-clean/campaign-ideas/Completed/';
const T = A + '/tools/lore-keeper-ingest/src/';
const { chunkCampaignFiles } = await import(T + 'chunker.ts');
const { extractTagline, parseOverview, readCampaignFiles } = await import(T + 'parser.ts');
const { buildStoryMapWithProblems } = await import(T + 'story-map.ts');
const { dedupeCampaignChunks } = await import(T + 'reingest.ts');
const postgres = (await import(A + '/node_modules/postgres/src/index.js')).default;
const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
const list = {
  'twelve-bells': 'Horror',
  'the-gardeners-heir': 'Adventure',
  'academy-of-arcane-gastronomy': 'Fantasy',
  'a-midsummer-nights-chaos': 'Fantasy',
  'abyssal-descent': 'Horror',
  'the-eternal-feast': 'Intrigue',
} as Record<string, string>;
for (const [id, g] of Object.entries(list)) {
  const files = readCampaignFiles(C + g + '/' + id);
  const c = parseOverview(files.overview, id);
  c.tagline = extractTagline(files.creativeBrief, files.overview);
  await sql`insert into starter_campaigns ${sql({ id, slug: c.slug, title: c.title, tagline: c.tagline ?? null, genre: c.genre, sub_genre: c.subGenre ?? [], tone: c.tone, difficulty: c.difficulty, level_range: c.levelRange ?? null, estimated_sessions: c.estimatedSessions ?? null, premise: c.premise, creative_brief: files.creativeBrief ?? null, overview: files.overview, is_complete: true, is_published: true, is_featured: true } as any)} on conflict (id) do nothing`;
  const { chunks, rules, routes } = chunkCampaignFiles(id, files);
  let n = 0;
  for (const k of dedupeCampaignChunks(chunks)) {
    await sql`insert into campaign_chunks ${sql({ campaign_id: id, chunk_type: k.chunkType, entity_name: k.entityName ?? null, parent_entity: k.parentEntity ?? null, content: k.content, summary: k.summary ?? null, metadata: sql.json(k.metadata ?? {}), source_file: k.sourceFile, source_section: k.sourceSection ?? null, sequence_order: k.sequenceOrder ?? null } as any)} on conflict do nothing`;
    n++;
  }
  for (const r of rules)
    await sql`insert into campaign_rules ${sql({ campaign_id: id, rule_type: r.ruleType, condition: r.condition, effect: r.effect, reversible: r.reversible, priority: r.priority, metadata: sql.json(r.metadata ?? {}) } as any)}`;
  const { map, routeProblems } = buildStoryMapWithProblems(id, chunks, routes, null);
  for (const p of map.places)
    await sql`insert into story_map_places ${sql({ campaign_id: id, place_key: p.placeKey, name: p.name, zone_key: p.zoneKey, x: p.x, y: p.y, fight_env: p.fightEnv, fight_size: p.fightSize, fight_seed: p.fightSeed } as any)} on conflict do nothing`;
  for (const e of map.edges)
    await sql`insert into story_map_edges ${sql({ campaign_id: id, from_key: e.fromKey, to_key: e.toKey, label: e.label ?? null, hidden: e.hidden } as any)} on conflict do nothing`;
  console.log(
    id,
    '|',
    c.title,
    '|',
    c.levelRange,
    c.estimatedSessions,
    '| chunks',
    n,
    'rules',
    rules.length,
    'places',
    map.places.length,
    'edges',
    map.edges.length,
    routeProblems.length ? 'routes?' + routeProblems.length : '',
  );
}
await sql.end();
