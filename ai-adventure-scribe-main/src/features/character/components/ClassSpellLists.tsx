import React from 'react';

/** What the lists read of a spell. Each sheet has its own shape and draws its own row. */
interface ListedSpell {
  id: string;
  name: string;
  level: number | null;
  isPrepared: boolean;
  alwaysPrepared?: boolean;
}

interface ClassSpellListsProps<T extends ListedSpell> {
  className: string;
  /** What the hero can prepare now. */
  limit: number;
  /** The spells the hero has and the rest of the class list, each one time. */
  spells: readonly T[];
  renderSpell: (spell: T) => React.ReactNode;
}

const headingClass = 'text-xs font-semibold uppercase tracking-wider text-infinite-gold/80';

/** #2327: the prepared spells of a cleric, druid or paladin, then the class list, level by level. */
export function ClassSpellLists<T extends ListedSpell>({
  className,
  limit,
  spells,
  renderSpell,
}: ClassSpellListsProps<T>): React.ReactElement {
  const sorted = [...spells].sort(
    (a, b) => (a.level ?? 0) - (b.level ?? 0) || a.name.localeCompare(b.name),
  );
  const ready = sorted.filter((spell) => spell.isPrepared || spell.alwaysPrepared);
  const open = sorted.filter((spell) => !ready.includes(spell));
  const chosen = ready.filter((spell) => !spell.alwaysPrepared).length;
  const levels = [...new Set(open.map((spell) => spell.level ?? 0))];
  const rows = (group: readonly T[]): React.ReactNode => (
    <div className="space-y-1.5">
      {group.map((spell) => (
        <React.Fragment key={spell.id}>{renderSpell(spell)}</React.Fragment>
      ))}
    </div>
  );

  return (
    <>
      <section aria-label="Prepared spells" className="space-y-1.5">
        <h3 className={headingClass}>Prepared spells</h3>
        <p role="status" className="text-sm text-foreground/90">
          You prepared {chosen} of {limit}.
          {ready.length > chosen && ' The always prepared ones do not count.'}
        </p>
        {rows(ready)}
      </section>
      <section aria-label="Available Spells" className="space-y-1.5">
        <h3 className={headingClass}>Available Spells</h3>
        <p className="text-sm text-muted-foreground">
          {chosen < limit
            ? `A ${className} prepares from this list. Your hero can then cast the spell.`
            : `To prepare another spell, take ${chosen === limit ? 'a prepared one' : `${chosen - limit + 1} prepared ones`} off first.`}
        </p>
        {levels.map((level) => {
          const group = open.filter((spell) => (spell.level ?? 0) === level);
          return (
            <details
              key={level}
              open={levels.length === 1}
              className="rounded-lg border border-border/60 px-2"
            >
              <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
                Level {level} spells ({group.length})
              </summary>
              <div className="pb-2">{rows(group)}</div>
            </details>
          );
        })}
      </section>
    </>
  );
}
