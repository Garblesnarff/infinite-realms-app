import type { ReactElement, ReactNode } from 'react';

import { useOptionalCharacter } from '@/contexts/CharacterContext';
import { CoinFace } from '@/features/game-session/components/game/table/TableMaterials';
import { useInspirationArmed } from '@/features/game-session/contexts/inspiration-armed-context';

/**
 * #1414: the Table's Inspiration coin. Hidden until the flag is known (the character has not
 * loaded, or the envelope carries no inspiration value); gold while the character has
 * inspiration, grey once spent. Tapping a gold coin arms advantage on the next roll — the
 * flag itself is spent server-side only when that roll is submitted, so disarming costs
 * nothing. Colours are the Table tokens (ir-table.css): brass on ink for gold, slate on
 * parchment for grey.
 */

/** #2136: the one line that says what Inspiration is (2014 rules). */
export const INSPIRATION_HELP =
  'Inspiration: the DM gives it for good roleplay. Spend it to roll two d20 and keep the higher one.';

export interface InspirationCoinFaceProps {
  hasInspiration: boolean;
  armed?: boolean;
  readOnly?: boolean;
  ariaLabel?: string;
  onClick?: () => void;
  children?: ReactNode;
  /** Explore board: the gold coin with a star and a hint line under the label (Table look). */
  hint?: string;
}

/**
 * Shared presentational face for the Inspiration coin. Renders as a <button> for the Table
 * (arm/disarm on click) and as a non-button <div> for read-only surfaces such as the
 * character sheet, which may not have InspirationArmedProvider.
 */
export function InspirationCoinFace({
  hasInspiration,
  armed = false,
  readOnly = false,
  ariaLabel,
  onClick,
  children,
  hint,
}: InspirationCoinFaceProps): ReactElement {
  const className = hasInspiration
    ? `inline-flex min-h-11 min-w-11 items-center gap-1.5 rounded-full border border-[color:var(--ir-brass-3)] bg-[linear-gradient(var(--ir-brass-1),var(--ir-brass-2))] px-3 text-sm font-semibold text-[color:var(--ir-brass-ink)] ${
        armed && !readOnly
          ? 'ring-2 ring-[color:var(--ir-brass-1)] ring-offset-2 ring-offset-[color:var(--ir-felt-2)]'
          : ''
      }`
    : 'inline-flex min-h-11 min-w-11 cursor-not-allowed items-center gap-1.5 rounded-full border border-[color:var(--ir-wax-slate)] bg-[color:var(--ir-wax-slate)] px-3 text-sm font-semibold text-[color:var(--ir-parchment-1)] opacity-70';

  const content =
    hint === undefined ? (
      <>
        <span aria-hidden="true">✦</span>
        {children}
      </>
    ) : (
      <>
        <span aria-hidden="true" className="ir-ts-coin-star">
          ✦
        </span>
        <span aria-hidden="true" className="ir-ts-coin-face">
          <CoinFace />
        </span>
        <span className="ir-ts-coin-label">{children}</span>
        <span className="ir-ts-coin-hint">{hint}</span>
      </>
    );
  const tableClass =
    hint === undefined ? '' : ` ir-ts-coin${armed && !readOnly ? ' ir-ts-coin--armed' : ''}`;

  if (readOnly) {
    return (
      <div className={`${className}${tableClass}`} title={INSPIRATION_HELP} aria-label={ariaLabel}>
        {content}
      </div>
    );
  }

  return (
    <button
      type="button"
      className={`${className}${tableClass}`}
      title={INSPIRATION_HELP}
      aria-pressed={armed}
      aria-label={ariaLabel}
      disabled={!hasInspiration}
      onClick={onClick}
    >
      {content}
    </button>
  );
}

export function InspirationCoin(): ReactElement | null {
  const characterContext = useOptionalCharacter();
  const { armed, arm, disarm } = useInspirationArmed();
  const inspiration = characterContext?.state.character?.inspiration;
  if (inspiration === undefined) return null;
  const hasInspiration = inspiration === true;
  return (
    <InspirationCoinFace
      hasInspiration={hasInspiration}
      armed={armed}
      ariaLabel={
        hasInspiration
          ? armed
            ? 'Inspiration armed — advantage on your next roll. Activate to disarm.'
            : 'Spend Inspiration — advantage on your next roll'
          : 'No Inspiration'
      }
      onClick={() => (armed ? disarm() : arm())}
      hint={
        hasInspiration
          ? armed
            ? 'Ready for this roll'
            : 'Spend it on one attack, save or check'
          : 'The DM can award it again.'
      }
    >
      Inspiration{armed ? ' · armed' : ''}
    </InspirationCoinFace>
  );
}
