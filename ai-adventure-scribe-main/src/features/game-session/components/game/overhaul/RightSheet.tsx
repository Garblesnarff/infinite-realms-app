import React from 'react';

import { CastingDock } from './CastingDock';
import { isMilestoneCampaign } from '../../../../../../shared/leveling-mode';

import type { CharacterSheetVM, InventoryItemVM, SpellVM } from './types';

import { FightMark, FightMarkLine } from '@/components/spells/FightMark';
import { Button } from '@/components/ui/button';
import {
  IRBar,
  IRModRow,
  IRPanel,
  IRPanelHeader,
  IRStatTile,
  IRThumb,
} from '@/components/ui/ir-primitives';
import { useCampaign } from '@/contexts/CampaignContext';
import { ClassSpellLists } from '@/features/character/components/ClassSpellLists';
import { LevelChoices } from '@/features/character/components/LevelChoices';
import { LevelUpButton } from '@/features/character/components/LevelUpButton';
import { ResourceSection } from '@/features/character/components/sheet/sections/class-feature-tracker/ResourceSection';
import { INSPIRATION_HELP } from '@/features/game-session/components/game/InspirationCoin';
import { MISSING_ARMOR_CLASS_LABEL } from '@/utils/character/character-sheet-armor-class';
import { formatCharacterSheetHitPoints } from '@/utils/character/character-sheet-hit-points';
import { fightRuleNote } from '@/utils/character/fight-rule-notes';
import { CompanionPartyStrip } from '@/webmcp/CompanionPartyStrip';

const SheetHeader: React.FC<{ c: CharacterSheetVM; isInCombat: boolean }> = ({ c, isInCombat }) => {
  const { state } = useCampaign();
  const isMilestone = isMilestoneCampaign(state.campaign?.rules_config);
  return (
    <IRPanel>
      <IRPanelHeader title="Character Sheet" />
      <div className="p-3">
        <div className="flex items-start gap-3">
          <IRThumb src={c.avatarUrl} size={48} />
          <div className="min-w-0 flex-1">
            {/* #1216: wrap, never cut: "Stone Giant · Barbarian (Path of the Berserker)" read as
                "… (Path of the B…" at 1280 px. break-words breaks inside a word only when it
                cannot fit on a line by itself. */}
            <p className="ir-display break-words text-sm font-semibold text-foreground">{c.name}</p>
            <p className="break-words ir-text-min text-muted-foreground">{c.subtitle}</p>
            <p className="mt-1 ir-text-min font-semibold text-infinite-gold">Level {c.level}</p>
          </div>
        </div>
        {!isMilestone && (
          <div className="mt-2">
            <IRBar value={c.xpCurrent} max={c.xpMax} barClassName="bg-infinite-gold/80" />
            <p className="mt-1 text-right ir-text-min text-muted-foreground">
              {c.xpCurrent.toLocaleString()} / {c.xpMax.toLocaleString()} XP
            </p>
            {c.levelUpCharacterId && !isInCombat && (
              <>
                <p className="mt-2 ir-text-min text-foreground/90">
                  You have the XP for level {c.level + 1}.
                </p>
                <LevelUpButton
                  characterId={c.levelUpCharacterId}
                  newLevel={c.level + 1}
                  choicesLater={Boolean(c.levelUpOwesChoice)}
                />
              </>
            )}
          </div>
        )}
        {c.levelChoicesCharacterId && !isInCombat && (
          <LevelChoices key={c.levelChoicesCharacterId} characterId={c.levelChoicesCharacterId} />
        )}
      </div>
    </IRPanel>
  );
};

const CoreStats: React.FC<{ c: CharacterSheetVM }> = ({ c }) => (
  <div className="grid grid-cols-4 gap-2">
    <IRStatTile
      label="HP"
      title="Hit points"
      value={formatCharacterSheetHitPoints({ current: c.hpCurrent, maximum: c.hpMax })}
    />
    <IRStatTile label="AC" title="Armor Class" value={c.ac ?? MISSING_ARMOR_CLASS_LABEL} />
    <IRStatTile label="INIT" title="Initiative" value={c.initiative} />
    <IRStatTile label="Speed" value={`${c.speed} ft`} />
  </div>
);

const AbilityScores: React.FC<{ c: CharacterSheetVM }> = ({ c }) => (
  <div className="grid grid-cols-6 gap-1.5">
    {c.abilityScores.map((a) => (
      <IRStatTile key={a.label} label={a.label} value={a.score} sub={a.modifier} />
    ))}
  </div>
);

const TwoCol: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="grid grid-cols-2 gap-3">{children}</div>
);

const EmptyNote: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="ir-text-min italic text-muted-foreground">{children}</p>
);

const spellLevelLabel = (level: number | null): string => {
  if (level === 0) return 'Cantrip';
  return level == null ? 'Level unknown' : `Level ${level}`;
};

const SpellEntry: React.FC<{
  spell: SpellVM;
  /** In combat the Cast button is hidden: the action bar is the one place to act (#90). */
  isInCombat: boolean;
  showActions: boolean;
  pendingSpellId?: string;
  /** A cast in flight; every Cast button waits for it (#2305). */
  castingSpellId?: string;
  onCastSpell?: (spell: SpellVM) => void | Promise<void>;
  onTogglePrepared?: (spellId: string, isPrepared: boolean) => void | Promise<void>;
}> = ({
  spell,
  isInCombat,
  showActions,
  pendingSpellId,
  castingSpellId,
  onCastSpell,
  onTogglePrepared,
}) => (
  <div className="rounded border border-white/5 bg-white/[0.02] p-2">
    <div className="flex items-start gap-2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="truncate ir-text-min font-medium text-foreground/90">{spell.name}</p>
          <FightMark spell={spell} />
        </div>
        <p className="ir-text-min text-muted-foreground">
          {spellLevelLabel(spell.level)}
          {spell.school ? ` · ${spell.school}` : ''}
        </p>
        {spell.alwaysPrepared && (
          <p className="ir-text-min text-infinite-gold/80">Always prepared</p>
        )}
      </div>
      {showActions && (
        <div className="flex shrink-0 items-center gap-1">
          {spell.canPrepare && onTogglePrepared && (
            <Button
              type="button"
              size="sm"
              variant={spell.isPrepared ? 'secondary' : 'outline'}
              className="h-6 px-1.5 ir-text-min ir-hit"
              disabled={pendingSpellId === spell.id}
              aria-pressed={spell.isPrepared}
              aria-label={`${spell.isPrepared ? 'Unprepare' : 'Prepare'} ${spell.name}`}
              onClick={() => void onTogglePrepared(spell.id, !spell.isPrepared)}
            >
              {pendingSpellId === spell.id ? 'Saving…' : spell.isPrepared ? 'Prepared' : 'Prepare'}
            </Button>
          )}
          {!isInCombat && onCastSpell && (
            // aria-disabled, not disabled (#2418): the button stays in the tab order and a screen
            // reader says why nothing happens. The click is ignored while a cast is in flight.
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="min-h-11 min-w-16 border-infinite-gold/30 px-3 text-sm text-infinite-gold aria-disabled:opacity-50"
              aria-label={`Cast ${spell.name}`}
              aria-disabled={castingSpellId !== undefined ? true : undefined}
              onClick={() => {
                if (castingSpellId === undefined) void onCastSpell(spell);
              }}
            >
              {castingSpellId === spell.id ? 'Casting…' : 'Cast'}
            </Button>
          )}
        </div>
      )}
    </div>
    {spell.description && (
      <p className="mt-1 line-clamp-2 ir-text-min leading-relaxed text-muted-foreground">
        {spell.description}
      </p>
    )}
  </div>
);

const SpellGroup: React.FC<{
  title: string;
  spells: SpellVM[];
  isInCombat: boolean;
  showActions?: boolean;
  pendingSpellId?: string;
  /** A cast in flight; every Cast button waits for it (#2305). */
  castingSpellId?: string;
  onCastSpell?: (spell: SpellVM) => void | Promise<void>;
  onTogglePrepared?: (spellId: string, isPrepared: boolean) => void | Promise<void>;
}> = ({
  title,
  spells,
  isInCombat,
  showActions = true,
  pendingSpellId,
  castingSpellId,
  onCastSpell,
  onTogglePrepared,
}) => (
  <section aria-label={title} className="space-y-1.5">
    <h3 className="ir-text-min font-semibold uppercase tracking-wider text-infinite-gold/80">
      {title}
    </h3>
    {spells.length > 0 ? (
      <div className="space-y-1.5">
        {spells.map((spell) => (
          <SpellEntry
            key={spell.id}
            spell={spell}
            isInCombat={isInCombat}
            showActions={showActions}
            pendingSpellId={pendingSpellId}
            castingSpellId={castingSpellId}
            onCastSpell={onCastSpell}
            onTogglePrepared={onTogglePrepared}
          />
        ))}
      </div>
    ) : (
      <p className="ir-text-min text-muted-foreground">None recorded.</p>
    )}
  </section>
);

const SpellsSection: React.FC<{
  c: CharacterSheetVM;
  isInCombat: boolean;
  pendingSpellId?: string;
  /** A cast in flight; every Cast button waits for it (#2305). */
  castingSpellId?: string;
  spellActionError?: string;
  onCastSpell?: (spell: SpellVM) => void | Promise<void>;
  onTogglePrepared?: (spellId: string, isPrepared: boolean) => void | Promise<void>;
}> = ({
  c,
  isInCombat,
  pendingSpellId,
  castingSpellId,
  spellActionError,
  onCastSpell,
  onTogglePrepared,
}) => (
  <IRPanel>
    <IRPanelHeader title="Spells" />
    <div className="space-y-3 p-2.5">
      {c.spellcasting ? (
        <div className="grid grid-cols-3 gap-1.5 rounded border border-white/5 bg-white/[0.02] p-2 text-center">
          <div>
            <p className="ir-text-min uppercase text-muted-foreground">Ability</p>
            <p className="ir-text-min font-semibold text-foreground">{c.spellcasting.ability}</p>
          </div>
          <div>
            <p className="ir-text-min uppercase text-muted-foreground">Attack</p>
            <p className="ir-text-min font-semibold text-foreground">
              {c.spellcasting.spellAttackBonus == null
                ? '—'
                : c.spellcasting.spellAttackBonus >= 0
                  ? `+${c.spellcasting.spellAttackBonus}`
                  : c.spellcasting.spellAttackBonus}
            </p>
          </div>
          <div>
            <p
              className="ir-text-min uppercase text-muted-foreground"
              title="Spell save difficulty class"
            >
              Save DC
            </p>
            <p className="ir-text-min font-semibold text-foreground">
              {c.spellcasting.spellSaveDC ?? '—'}
            </p>
          </div>
        </div>
      ) : (
        <p className="ir-text-min text-muted-foreground">No spellcasting data recorded.</p>
      )}

      {spellActionError && (
        <p role="alert" className="ir-text-min text-destructive">
          {spellActionError}
        </p>
      )}

      {isInCombat && c.spellcasting && onCastSpell && (
        <p className="text-xs text-muted-foreground">To cast, use Cast in the action bar.</p>
      )}
      {c.spells.cantrips.length + c.spells.known.length > 0 && (
        <FightMarkLine className="ir-text-min" />
      )}
      <SpellGroup
        title="Cantrips"
        spells={c.spells.cantrips}
        isInCombat={isInCombat}
        pendingSpellId={pendingSpellId}
        castingSpellId={castingSpellId}
        onCastSpell={c.spellcasting ? onCastSpell : undefined}
        onTogglePrepared={onTogglePrepared}
      />
      {c.spells.classList ? (
        <ClassSpellLists
          {...c.spells.classList}
          spells={[...c.spells.known, ...c.spells.classList.spells]}
          renderSpell={(spell) => (
            <SpellEntry
              spell={spell}
              isInCombat={isInCombat}
              showActions
              pendingSpellId={pendingSpellId}
              castingSpellId={castingSpellId}
              onCastSpell={
                c.spellcasting && (spell.isPrepared || spell.alwaysPrepared)
                  ? onCastSpell
                  : undefined
              }
              onTogglePrepared={onTogglePrepared}
            />
          )}
        />
      ) : (
        <SpellGroup
          title={
            c.spellcasting?.canPrepare
              ? c.spellcasting?.hasSpellbook
                ? 'Spellbook'
                : 'Available Spells'
              : 'Known Spells'
          }
          spells={c.spells.known}
          isInCombat={isInCombat}
          pendingSpellId={pendingSpellId}
          castingSpellId={castingSpellId}
          onCastSpell={c.spellcasting ? onCastSpell : undefined}
          onTogglePrepared={onTogglePrepared}
        />
      )}
      {c.spellcasting?.canPrepare && c.spellcasting?.hasSpellbook && (
        <SpellGroup
          title="Prepared"
          spells={c.spells.prepared}
          isInCombat={isInCombat}
          showActions={false}
        />
      )}

      {c.spellcasting && (
        <section aria-label="Spell Slots" className="space-y-1.5">
          <h3 className="ir-text-min font-semibold uppercase tracking-wider text-infinite-gold/80">
            Spell Slots
          </h3>
          {c.spellcasting.slots.length > 0 ? (
            <div className="grid grid-cols-2 gap-1.5">
              {c.spellcasting.slots.map((slot) => (
                <div
                  key={slot.level}
                  className="flex items-center justify-between rounded border border-white/5 px-2 py-1 ir-text-min"
                >
                  <span className="text-muted-foreground">Level {slot.level}</span>
                  <span className="font-semibold text-foreground">
                    {slot.current}/{slot.max}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="ir-text-min text-muted-foreground">No spell slots recorded.</p>
          )}
        </section>
      )}
    </div>
  </IRPanel>
);

export const RightSheet: React.FC<{
  c: CharacterSheetVM;
  sessionId?: string;
  isInCombat?: boolean;
  pendingSpellId?: string;
  /** A cast in flight; every Cast button waits for it (#2305). */
  castingSpellId?: string;
  spellActionError?: string;
  onCastSpell?: (spell: SpellVM) => void | Promise<void>;
  onTogglePrepared?: (spellId: string, isPrepared: boolean) => void | Promise<void>;
  /** An equip in flight; that row's Equip button waits for it (#1059). */
  equippingItemId?: string;
  equipActionError?: string;
  onEquipItem?: (item: InventoryItemVM) => void | Promise<void>;
}> = ({
  c,
  sessionId,
  isInCombat = false,
  pendingSpellId,
  castingSpellId,
  spellActionError,
  onCastSpell,
  onTogglePrepared,
  equippingItemId,
  equipActionError,
  onEquipItem,
}) => (
  <div tabIndex={-1} className="flex h-full flex-col gap-3 overflow-y-auto pr-1 outline-none">
    <CastingDock />
    <SheetHeader c={c} isInCombat={isInCombat} />
    {sessionId ? <CompanionPartyStrip sessionId={sessionId} /> : null}
    <CoreStats c={c} />
    {/* #2136: the header coin says this only in a tooltip. */}
    <p className="shrink-0 px-1 ir-text-min text-muted-foreground">{INSPIRATION_HELP}</p>
    <AbilityScores c={c} />
    {c.features && c.features.length > 0 && (
      <IRPanel>
        <IRPanelHeader title="Features" />
        <div className="space-y-1.5 p-2.5">
          {c.features.map((name, index) => (
            <div key={`${name}-${index}`}>
              <p className="ir-text-min text-foreground/90">{name}</p>
              {fightRuleNote(name) && (
                <p className="ir-text-min text-muted-foreground">{fightRuleNote(name)}</p>
              )}
            </div>
          ))}
        </div>
      </IRPanel>
    )}

    {c.resources && <ResourceSection characterResources={c.resources} />}

    {(c.spellcasting ||
      c.spells.cantrips.length > 0 ||
      c.spells.known.length > 0 ||
      c.spells.prepared.length > 0) && (
      <SpellsSection
        c={c}
        isInCombat={isInCombat}
        pendingSpellId={pendingSpellId}
        castingSpellId={castingSpellId}
        spellActionError={spellActionError}
        onCastSpell={onCastSpell}
        onTogglePrepared={onTogglePrepared}
      />
    )}

    <TwoCol>
      <IRPanel>
        <IRPanelHeader title="Saving Throws" />
        <div className="px-3 py-1.5">
          {c.savingThrows.map((s) => (
            <IRModRow key={s.label} label={s.label} modifier={s.modifier} />
          ))}
        </div>
      </IRPanel>
      <IRPanel>
        <IRPanelHeader title="Skills" />
        <div className="px-3 py-1.5">
          {c.skills.map((s) => (
            <IRModRow key={s.label} label={s.label} modifier={s.modifier} />
          ))}
        </div>
      </IRPanel>
    </TwoCol>

    <TwoCol>
      <IRPanel>
        <IRPanelHeader title="Attacks" />
        <div className="space-y-1.5 p-2.5">
          {c.attacks.length === 0 && (
            <EmptyNote>{c.gearUnavailable ? 'Equipment unavailable' : 'No weapons'}</EmptyNote>
          )}
          {c.attacks.map((a) => (
            <div key={a.id} className="flex items-center gap-2">
              <IRThumb size={26} />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-1">
                  <span className="truncate ir-text-min font-medium text-foreground/90">
                    {a.name}
                  </span>
                  <span className="ir-text-min text-muted-foreground">{a.damage}</span>
                </div>
                <span className="ir-text-min font-semibold text-infinite-gold">{a.bonus}</span>
              </div>
            </div>
          ))}
        </div>
      </IRPanel>
      <IRPanel>
        <IRPanelHeader title="Conditions" />
        <div className="space-y-1.5 p-2.5">
          {c.conditions.length === 0 && <EmptyNote>None</EmptyNote>}
          {c.conditions.map((cd) => (
            <div key={cd.id} className="flex items-center gap-2">
              <IRThumb src={cd.iconUrl} size={26} />
              <span className="flex-1 truncate ir-text-min text-foreground/90">{cd.name}</span>
              {cd.duration && (
                <span className="ir-text-min text-muted-foreground">{cd.duration}</span>
              )}
            </div>
          ))}
        </div>
      </IRPanel>
    </TwoCol>

    {/* #709: server-side concentration -- the spell a CON save would end. */}
    {c.concentratingOn && (
      <IRPanel>
        <IRPanelHeader title="Concentrating" />
        <div className="p-2.5">
          <span className="ir-text-min font-medium text-foreground/90">{c.concentratingOn}</span>
        </div>
      </IRPanel>
    )}

    <TwoCol>
      <IRPanel>
        <IRPanelHeader title="Equipment" />
        <div className="space-y-1.5 p-2.5">
          {c.equipment.length === 0 && (
            <EmptyNote>
              {c.gearUnavailable ? 'Equipment unavailable' : 'Nothing equipped'}
            </EmptyNote>
          )}
          {c.equipment.map((e) => (
            <div key={e.id} className="flex items-center gap-2">
              <IRThumb size={26} />
              <div className="min-w-0 flex-1">
                <p className="truncate ir-text-min font-medium text-foreground/90">{e.name}</p>
                <p className="truncate ir-text-min text-muted-foreground">{e.detail}</p>
              </div>
            </div>
          ))}
        </div>
      </IRPanel>
      <IRPanel>
        <IRPanelHeader title="Inventory" />
        <div className="p-2.5">
          {(c.gold != null || c.carriedWeight != null) && (
            <div className="mb-1.5 flex items-center justify-between border-b border-white/5 pb-1.5 ir-text-min">
              {c.gold != null && (
                <span className="font-semibold text-infinite-gold">
                  {/* #2136: one text node, so a reader never gets "Gold0gp". */}
                  {`Gold ${c.gold.toLocaleString()} gp`}
                </span>
              )}
              {c.carriedWeight != null && (
                <span className="text-muted-foreground">
                  {c.carriedWeight} / {c.maxWeight} lb
                </span>
              )}
            </div>
          )}
          {equipActionError && (
            <p role="alert" className="mb-1.5 ir-text-min text-destructive">
              {equipActionError}
            </p>
          )}
          <div className="space-y-1.5">
            {c.inventory.length === 0 && (
              <EmptyNote>
                {c.gearUnavailable ? 'Equipment unavailable' : 'Nothing carried'}
              </EmptyNote>
            )}
            {c.inventory.map((it) => (
              <div key={it.id} className="flex items-center gap-2">
                <IRThumb size={26} />
                <span className="flex-1 truncate ir-text-min text-foreground/90">{it.name}</span>
                {it.quantity != null && it.quantity !== 1 && (
                  <span className="ir-text-min text-muted-foreground">x{it.quantity}</span>
                )}
                {it.equippable && onEquipItem && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-6 shrink-0 px-1.5 ir-text-min ir-hit"
                    disabled={equippingItemId === it.id}
                    aria-label={`Equip ${it.name}`}
                    onClick={() => void onEquipItem(it)}
                  >
                    {equippingItemId === it.id ? 'Equipping…' : 'Equip'}
                  </Button>
                )}
              </div>
            ))}
          </div>
        </div>
      </IRPanel>
    </TwoCol>
  </div>
);
