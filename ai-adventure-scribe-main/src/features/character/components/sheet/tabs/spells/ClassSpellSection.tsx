import React, { useState } from 'react';

import type { ClassSpellList } from '@/utils/character/class-spell-list';
import type { CharacterSpellDisplay } from '@/utils/spell-lookup';

import { FightMarkLine } from '@/components/spells/FightMark';
import { Button } from '@/components/ui/button';
import { ClassSpellLists } from '@/features/character/components/ClassSpellLists';
import { FullSpellRule, SpellSummary } from '@/features/character/components/SpellPicker';
import { useHeroChanged } from '@/features/character/hooks/use-hero-changed';
import { characterSpellService } from '@/services/characterSpellApi';

/** #2327: the Spells tab of a cleric, druid or paladin, who prepares from the whole class list. */
export const ClassSpellSection: React.FC<{
  characterId: string;
  classList: ClassSpellList;
  held: CharacterSpellDisplay[];
  alwaysPrepared: string[];
}> = ({ characterId, classList, held, alwaysPrepared }) => {
  const [savingId, setSavingId] = useState<string>();
  const [refusal, setRefusal] = useState<string>();
  const refreshHero = useHeroChanged(characterId);
  const heldIds = new Set(held.map((spell) => spell.id));
  const spells = [...held, ...classList.spells.filter((spell) => !heldIds.has(spell.id))].map(
    (spell: CharacterSpellDisplay) => ({
      ...spell,
      isPrepared: spell.is_prepared === true,
      alwaysPrepared: spell.alwaysPrepared === true || alwaysPrepared.includes(spell.name),
    }),
  );

  const toggle = async (spellId: string, prepare: boolean): Promise<void> => {
    setSavingId(spellId);
    setRefusal(undefined);
    try {
      await characterSpellService.updateSpellPreparation(characterId, spellId, prepare);
      refreshHero();
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : 'The change was not saved. Try again.');
    } finally {
      setSavingId(undefined);
    }
  };

  return (
    <div className="space-y-4">
      {refusal && (
        <p role="alert" className="text-sm text-destructive">
          {refusal}
        </p>
      )}
      <FightMarkLine />
      <ClassSpellLists
        className={classList.className}
        limit={classList.limit}
        spells={spells}
        renderSpell={(spell) => (
          <div className="rounded-lg border border-border/60 px-3 pt-2">
            <div className="flex items-start justify-between gap-3">
              <SpellSummary name={spell.name} />
              {spell.alwaysPrepared ? (
                <span className="shrink-0 text-xs text-infinite-gold/80">Always prepared</span>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 shrink-0 px-3"
                  disabled={savingId !== undefined}
                  aria-label={`${spell.isPrepared ? 'Take off' : 'Prepare'} ${spell.name}`}
                  onClick={() => void toggle(spell.id, !spell.isPrepared)}
                >
                  {savingId === spell.id ? 'Saving…' : spell.isPrepared ? 'Take off' : 'Prepare'}
                </Button>
              )}
            </div>
            <FullSpellRule name={spell.name} />
          </div>
        )}
      />
    </div>
  );
};
