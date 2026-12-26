import React from 'react';

import type { CombatantVM, PartyMemberVM } from './types';

import { tableImageUrl } from '@/features/campaigns/table/image-url';
import { TableImage } from '@/features/campaigns/table/TableImage';

/** Scene header and the Table-look plaque use the same live view model. */
export const SceneHeader: React.FC<{
  title: string;
  blurb?: string;
  onSceneInfo?: () => void;
  right?: React.ReactNode;
  tableExtra?: React.ReactNode;
  chapter?: string;
  location?: string;
  party?: PartyMemberVM[];
  combat?: { active: boolean; round: number; combatants: CombatantVM[] };
  /** #1754: starter campaigns only. The plaque opens the region map; gets the plaque back for focus. */
  onOpenMap?: (plaque: HTMLElement) => void;
  /** #1754: in a fight the same plaque opens the fight board. */
  onOpenFightBoard?: () => void;
}> = ({
  title,
  blurb,
  onSceneInfo,
  right,
  tableExtra,
  chapter,
  location,
  party = [],
  combat,
  onOpenMap,
  onOpenFightBoard,
}) => (
  <>
    <div className="relative flex items-start justify-between gap-3 px-4 py-3 [body.ir-table-look_&]:hidden">
      <button
        onClick={onSceneInfo}
        className="ir-hit ir-text-min shrink-0 rounded-md border border-white/10 bg-white/[0.03] px-3 py-1.5 font-medium text-foreground/70 transition-colors hover:border-infinite-gold/40 hover:text-infinite-gold"
      >
        Scene Info
      </button>
      <div className="min-w-0 flex-1 text-center">
        <h1 className="ir-display truncate text-xl font-bold tracking-wide text-foreground">
          {title}
        </h1>
        {blurb && <p className="ir-narr mt-0.5 truncate text-sm text-foreground/70">{blurb}</p>}
      </div>
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/[0.03]">
        {right}
      </div>
    </div>
    {/* Explore board: three DM-screen panels over the felt. From 1280 px they fold (ir-table-screen.css). */}
    <div className="ir-ts-screen relative mx-auto hidden w-full min-w-0 gap-1 p-2 max-[699px]:gap-0 max-[699px]:p-1 [body.ir-table-look_&]:grid [body.ir-table-look_&]:grid-cols-2 min-[700px]:[body.ir-table-look_&]:grid-cols-3 xl:[body.ir-table-look_&]:flex xl:[body.ir-table-look_&]:max-w-[min(940px,calc(100%-380px))] xl:[body.ir-table-look_&]:justify-center xl:[body.ir-table-look_&]:gap-0 xl:[body.ir-table-look_&]:p-0">
      <section className="ir-ts-panel ir-ts-panel--left flex min-w-0 flex-col items-center justify-center gap-1.5 px-3 py-2 text-center max-[699px]:flex-row max-[699px]:justify-between max-[699px]:gap-2 max-[699px]:px-2 max-[699px]:py-1 xl:min-h-40 xl:w-[290px] xl:shrink xl:p-3.5">
        <svg
          className="hidden shrink-0 xl:block"
          width="46"
          height="46"
          viewBox="0 0 100 110"
          aria-hidden="true"
        >
          <polygon
            points="50,4 94,29 94,81 50,106 6,81 6,29"
            fill="none"
            stroke="#d5b070"
            strokeWidth="4"
          />
          <polygon points="50,26 78,72 22,72" fill="none" stroke="#d5b070" strokeWidth="3" />
        </svg>
        <h1 className="ir-display max-w-full truncate text-lg font-bold tracking-[0.06em] text-[#d5b070] max-[699px]:text-sm xl:whitespace-normal xl:text-xl xl:leading-tight xl:[display:-webkit-box] xl:[-webkit-line-clamp:2] xl:[-webkit-box-orient:vertical]">
          {title}
        </h1>
        {chapter && (
          <p className="[font-family:'EB_Garamond',Georgia,serif] text-[15px] italic text-[rgba(234,238,250,0.72)]">
            {chapter}
          </p>
        )}
      </section>
      <PlacePlaque
        location={location}
        blurb={blurb}
        combat={combat}
        onOpenMap={onOpenMap}
        onOpenFightBoard={onOpenFightBoard}
      />
      <section className="ir-ts-panel ir-ts-panel--right flex min-w-0 flex-col justify-center gap-2.5 px-3 py-2 text-[#eaeefa] max-[699px]:col-span-2 max-[699px]:max-h-[6.25rem] max-[699px]:flex-row max-[699px]:flex-wrap max-[699px]:items-center max-[699px]:justify-between max-[699px]:gap-x-2 max-[699px]:gap-y-0.5 max-[699px]:overflow-y-auto max-[699px]:px-2 max-[699px]:py-1 xl:min-h-40 xl:w-[290px] xl:shrink xl:px-6 xl:py-[18px]">
        <div className="flex items-center justify-between gap-2 max-[699px]:contents">
          <p className="ir-display text-[11px] tracking-[0.16em] text-[#d5b070] max-[699px]:hidden">
            THE TABLE
          </p>
          {tableExtra && <div className="ir-ts-coin-slot">{tableExtra}</div>}
        </div>
        {party.map((member) => {
          const hasHp = member.currentHp != null && member.maxHp != null;
          const pct =
            hasHp && member.maxHp! > 0
              ? Math.max(0, Math.min(100, (member.currentHp! / member.maxHp!) * 100))
              : 0;
          return (
            <div
              key={member.id}
              className="flex min-w-0 flex-1 flex-col gap-1.5 max-[699px]:min-w-[160px] xl:flex-none"
            >
              <p className="ir-ts-party-member flex items-center justify-between gap-2 [font-family:'EB_Garamond',Georgia,serif] text-[17px]">
                <span className="flex min-w-0 items-center gap-2">
                  <TableImage
                    src={tableImageUrl(member.avatarUrl ?? null, 72, 72)}
                    alt=""
                    width={24}
                    height={24}
                    className="h-6 w-6 shrink-0 rounded-full border-[1.5px] border-[#d5b070] object-cover"
                    fallback={
                      <span
                        aria-hidden="true"
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-[1.5px] border-[#d5b070] text-xs"
                      >
                        {member.name.slice(0, 1)}
                      </span>
                    }
                  />
                  <span className="break-words">{member.name}</span>
                </span>
                <span className="ir-ts-party-hp shrink-0 font-semibold tabular-nums text-[#6cc494]">
                  {hasHp ? `${member.currentHp} / ${member.maxHp}` : 'HP unavailable'}
                </span>
              </p>
              {hasHp && member.maxHp! > 0 && (
                <>
                  <progress
                    className="sr-only"
                    value={member.currentHp!}
                    max={member.maxHp!}
                    aria-label={`${member.name} hit points`}
                  />
                  <span
                    aria-hidden="true"
                    className="block h-1.5 overflow-hidden rounded-[3px] bg-white/10"
                  >
                    <span
                      className="block h-full bg-[linear-gradient(90deg,#4f9e73,#6cc494)]"
                      style={{ width: `${pct}%` }}
                    />
                  </span>
                </>
              )}
            </div>
          );
        })}
        {combat?.active &&
          combat.combatants
            .filter((actor) => actor.isEnemy)
            .map((foe) => (
              <p
                key={foe.id}
                className="[font-family:'EB_Garamond',Georgia,serif] text-[15px] italic text-[rgba(234,238,250,0.72)] max-[699px]:basis-full"
              >
                {foe.name} · {foe.healthCondition ?? 'condition unavailable'}
              </p>
            ))}
      </section>
    </div>
  </>
);

// #2137: on a phone the status sits over the place name. Side by side, the name had about 40 px
// ("Old Toll Bridge" read "O…"); in its own row it has the plaque's width and up to two lines.
const PLAQUE_CLASS =
  'ir-ts-panel ir-ts-panel--center relative z-[1] flex min-w-0 flex-col items-center justify-center gap-1 px-3 py-2 text-center text-[#f6e3b8] max-[699px]:gap-0 max-[699px]:px-2 max-[699px]:py-1 xl:min-h-[170px] xl:w-[340px] xl:shrink xl:p-4';

/**
 * The middle plaque: `EXPLORING · <place>` or the fight round. #1754: on a starter campaign it
 * is a button, the map outside a fight and the fight board in one (design §9).
 */
function PlacePlaque({
  location,
  blurb,
  combat,
  onOpenMap,
  onOpenFightBoard,
}: {
  location?: string;
  blurb?: string;
  combat?: { active: boolean; round: number; combatants: CombatantVM[] };
  onOpenMap?: (plaque: HTMLElement) => void;
  onOpenFightBoard?: () => void;
}): React.ReactElement {
  const inFight = Boolean(combat?.active);
  const status = inFight ? `Round ${combat?.round}` : 'EXPLORING';
  const place = inFight
    ? (combat?.combatants.find((actor) => actor.isActive)?.name ?? 'Combat')
    : location;
  const onOpen = inFight ? onOpenFightBoard : onOpenMap;
  if (!onOpen) {
    return (
      // #2357: the place name comes a moment after the page. Until then the plaque is as tall as
      // the map button that replaces it, so the story below does not jump down.
      <section className={`${PLAQUE_CLASS} ${place ? '' : 'max-[699px]:min-h-11'}`}>
        <p className="ir-ts-plaque shrink-0 uppercase max-[699px]:!py-px max-[699px]:!leading-none">
          {status}
        </p>
        {place && (
          <p className="ir-ts-place ir-display min-w-0 max-w-full truncate text-lg font-black text-[#f3deb0] max-[699px]:line-clamp-2 max-[699px]:whitespace-normal max-[699px]:[overflow-wrap:anywhere] max-[699px]:leading-tight [text-shadow:0_0_18px_rgba(213,176,112,0.55)] max-[699px]:text-sm xl:text-[34px] xl:leading-[1.1]">
            {place}
          </p>
        )}
        {blurb && (
          <p className="max-w-full truncate text-sm [font-family:'EB_Garamond',Georgia,serif] italic text-[rgba(234,238,250,0.72)] max-[699px]:hidden xl:text-base">
            {blurb}
          </p>
        )}
      </section>
    );
  }
  const label = inFight
    ? 'Open fight board'
    : location
      ? `Open map, you are at ${location}`
      : 'Open map';
  return (
    <button
      type="button"
      aria-label={label}
      data-testid="place-plaque"
      className={`${PLAQUE_CLASS} min-h-11 w-full cursor-pointer hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f6e3b8]`}
      onClick={(event) => (inFight ? onOpenFightBoard?.() : onOpenMap?.(event.currentTarget))}
    >
      <span className="ir-ts-plaque block shrink-0 uppercase max-[699px]:!py-px max-[699px]:!leading-none">
        {status}
      </span>
      {place && (
        <span className="ir-ts-place ir-display block min-w-0 max-w-full truncate text-lg font-black text-[#f3deb0] max-[699px]:line-clamp-2 max-[699px]:whitespace-normal max-[699px]:[overflow-wrap:anywhere] max-[699px]:leading-tight [text-shadow:0_0_18px_rgba(213,176,112,0.55)] max-[699px]:text-sm xl:text-[34px] xl:leading-[1.1]">
          {place}
        </span>
      )}
      {blurb && (
        <span className="block max-w-full truncate [font-family:'EB_Garamond',Georgia,serif] text-sm italic text-[rgba(234,238,250,0.72)] max-[699px]:hidden xl:text-base">
          {blurb}
        </span>
      )}
    </button>
  );
}
