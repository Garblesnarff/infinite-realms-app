import { useEffect, useRef } from 'react';

/** The mark on the history entry that stands for "a panel is open". */
const PANEL_ENTRY = 'irPanelOpen';

const onPanelEntry = (): boolean =>
  (window.history.state as Record<string, unknown> | null)?.[PANEL_ENTRY] === true;

interface PanelHolder {
  readonly isOpen: () => boolean;
  readonly close: () => void;
}

/** The game page and the end page inside it both use the hook. There is one history entry for all. */
const holders = new Set<PanelHolder>();
const openHolders = (): PanelHolder[] => [...holders].filter((holder) => holder.isOpen());
/** `history.back()` answers later, with a popstate. Until then the entry is not settled. */
let isSteppingBack = false;

function settle(): void {
  const isOpen = openHolders().length > 0;
  if (isSteppingBack || holders.size === 0 || isOpen === onPanelEntry()) return;
  if (isOpen) {
    // The router's own fields stay on the entry, so it reads the same place.
    window.history.pushState({ ...window.history.state, [PANEL_ENTRY]: true }, '');
  } else {
    isSteppingBack = true;
    window.history.back();
  }
}

function onPop(): void {
  if (isSteppingBack) {
    isSteppingBack = false;
  } else if (!onPanelEntry() && openHolders().length > 0) {
    for (const holder of openHolders()) holder.close();
    return;
  }
  settle();
}

/**
 * The phone's Back button closes an open panel and stays in the story (#2402). An open panel has
 * one history entry of its own, with the same address. Back leaves that entry, and the panels
 * close. A panel closed in another way takes its entry with it, so the next Back leaves the story as
 * it always did. With no panel open the entry is never the current one: after Forward or a reload
 * the hook steps back from it, so no press of Back does nothing.
 *
 * @param open a panel lies over the story, on a screen where Back should close it
 * @param closeAll closes every panel that `open` counts
 */
export function useBackClosesPanel(open: boolean, closeAll: () => void): void {
  const latest = useRef({ open, closeAll });
  latest.current = { open, closeAll };

  useEffect(() => {
    const holder: PanelHolder = {
      isOpen: () => latest.current.open,
      close: () => latest.current.closeAll(),
    };
    holders.add(holder);
    // The same function again adds no second listener, so one Back is answered once.
    window.addEventListener('popstate', onPop);
    return () => {
      holders.delete(holder);
      if (holders.size > 0) return;
      window.removeEventListener('popstate', onPop);
      isSteppingBack = false;
    };
  }, []);

  useEffect(settle, [open]);
}
