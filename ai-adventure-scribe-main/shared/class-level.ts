/** Levels in one class: `class_levels` entries win; else the single class and level. */
export function classLevelOf(
  character: { class: string | null; level: number | null; classLevels: unknown },
  className: string,
): number {
  const wanted = className.toLowerCase();
  const entries = Array.isArray(character.classLevels) ? character.classLevels : [];
  let multiclass = 0;
  for (const entry of entries) {
    const name = (entry as { className?: unknown })?.className;
    const level = (entry as { level?: unknown })?.level;
    if (typeof name === 'string' && name.toLowerCase() === wanted) {
      multiclass += typeof level === 'number' && level > 0 ? Math.trunc(level) : 0;
    }
  }
  if (multiclass > 0) return multiclass;
  return (character.class ?? '').toLowerCase() === wanted ? (character.level ?? 0) : 0;
}
