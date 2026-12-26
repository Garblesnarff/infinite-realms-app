import { AlertCircle } from 'lucide-react';
import React from 'react';

/** What Continue found missing on the open step (#2373). */
export interface WizardNeeds {
  /** The choice that is missing; the step puts a `StepNeeds` with this name beside it. */
  at?: string;
  message: string;
  /** Goes up with each press of Continue, so the same gap comes into view again. */
  press: number;
  /** The press that the page has moved for. */
  shownFor: React.MutableRefObject<number>;
}

const WizardNeedsContext = React.createContext<WizardNeeds | null>(null);

export const WizardNeedsProvider = WizardNeedsContext.Provider;

/**
 * Says what is missing at the choice itself and brings it into view. Continue is at the bottom of a
 * long page; on a phone the choice can be two screens above it.
 */
export const StepNeeds: React.FC<{ at: string; hint?: string }> = ({ at, hint }) => {
  const needs = React.useContext(WizardNeedsContext);
  const line = React.useRef<HTMLParagraphElement>(null);
  const press = needs?.at === at ? needs.press : null;
  // The line can move to the next gap as the player chooses; only a press moves the page.
  const shownFor = needs?.shownFor;
  React.useEffect(() => {
    if (press === null || !shownFor || shownFor.current === press) return;
    shownFor.current = press;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    line.current?.scrollIntoView?.({ block: 'center', behavior: still ? 'auto' : 'smooth' });
  }, [press, shownFor]);
  if (!needs || press === null) return null;
  return (
    <p
      ref={line}
      role="alert"
      className="my-2 flex items-start gap-2 rounded-lg border border-amber-500/60 bg-amber-500/10 px-3 py-2.5 text-left text-base font-semibold text-foreground"
    >
      <AlertCircle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
      <span>
        {needs.message.replace(/\.?$/, '.')}
        {hint ? ` ${hint}` : ''}
      </span>
    </p>
  );
};
