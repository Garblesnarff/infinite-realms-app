import type { CharacterStats } from '@/integrations/supabase/types/character';
import type { Character } from '@/types/character';

type StatsRow = Partial<CharacterStats>;

/** Columns that name the row or its times. The hero on the page does not need them. */
type RowColumns = 'id' | 'character_id' | 'created_at' | 'updated_at';

/**
 * Every other column must have a line in the copy. A new column in the table's type is a type
 * error here: `vital_state` was lost without one, and a dying hero was not noticed (#1811).
 */
type CopiedColumns = Record<Exclude<keyof CharacterStats, RowColumns>, unknown>;

/** Copy the stored stats row onto the character the sheet and stat bar read. */
export function hydrateCharacterStats(
  stats: StatsRow | null | undefined,
): Character['character_stats'] {
  if (!stats) return undefined;
  return {
    strength: stats.strength,
    dexterity: stats.dexterity,
    constitution: stats.constitution,
    intelligence: stats.intelligence,
    wisdom: stats.wisdom,
    charisma: stats.charisma,
    armor_class: stats.armor_class ?? undefined,
    speed: stats.speed ?? undefined,
    max_hit_points: stats.max_hit_points ?? undefined,
    current_hit_points: stats.current_hit_points ?? undefined,
    temporary_hit_points: stats.temporary_hit_points ?? undefined,
    initiative_bonus: stats.initiative_bonus ?? undefined,
    vital_state: stats.vital_state,
    died_at: stats.died_at,
    // GET /v1/characters/:id does not send these three today.
    is_conscious: stats.is_conscious,
    death_saves_successes: stats.death_saves_successes,
    death_saves_failures: stats.death_saves_failures,
  } satisfies CopiedColumns;
}
