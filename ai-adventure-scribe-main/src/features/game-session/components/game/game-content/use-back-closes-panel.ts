import { useEffect, useRef } from 'react';

/** The mark on the history entry that stands for "a panel is open". */
const PANEL_ENTRY = 'irPanelOpen';

const onPanelEntry = (): boolean =>
  (window.history.state as Record<string, unknown> | null)?.[PANEL_ENTRY] === true;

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
  /** `history.back()` answers later, with a popstate. Until then the entry is not settled. */
  const steppingBack = useRef(false);

  const settle = useRef((): void => {
    if (steppingBack.current || latest.current.open === onPanelEntry()) return;
    if (latest.current.open) {
      // The router's own fields stay on the entry, so it reads the same place.
      window.history.pushState({ ...window.history.state, [PANEL_ENTRY]: true }, '');
    } else {
      steppingBack.current = true;
      window.history.back();
    }
  });

  useEffect(() => {
    const onPop = (): void => {
      if (steppingBack.current) steppingBack.current = false;
      else if (latest.current.open && !onPanelEntry()) {
        latest.current.closeAll();
        return;
      }
      settle.current();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => settle.current(), [open]);
}
