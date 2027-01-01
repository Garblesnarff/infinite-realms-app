import React, { useState } from 'react';

import { shareChronicle } from './chronicleShareApi';

/** The link to a full chronicle, for a Legend: in the chronicle dialog and on the end screen. */
export const ShareChronicle: React.FC<{ chronicleId: string; onShared?: () => void }> = ({
  chronicleId,
  onShared,
}) => {
  const [status, setStatus] = useState('');
  const [sharing, setSharing] = useState(false);

  const handleShare = async (): Promise<void> => {
    if (sharing) return;
    setSharing(true);
    setStatus('');
    try {
      const token = await shareChronicle(chronicleId);
      const url = `${window.location.origin}/chronicle/${token}`;
      try {
        await navigator.clipboard.writeText(url);
        setStatus('Link copied!');
      } catch {
        setStatus(`Copy this link: ${url}`);
      }
      onShared?.();
    } catch (error) {
      if ((error as { status?: number } | undefined)?.status === 409) {
        setStatus('Write the full chronicle before sharing.');
      } else {
        setStatus('Could not share. Try again.');
      }
    } finally {
      setSharing(false);
    }
  };

  return (
    <>
      <div className="ir-chronicle-share-row mt-5 flex flex-wrap items-center gap-4">
        <button
          type="button"
          onClick={handleShare}
          disabled={sharing}
          className="ir-chronicle-share inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
        >
          Share this chronicle
        </button>
        <span
          role="status"
          aria-live="polite"
          className="ir-chronicle-status min-w-0 break-words text-sm font-semibold [overflow-wrap:anywhere]"
        >
          {status}
        </span>
      </div>
      <div className="ir-chronicle-privacy mt-3 rounded-md border border-border bg-muted p-3 text-sm text-muted-foreground">
        Anyone with the link can read this chronicle. They see the story and the art. They do not
        see your notes or your sheet. You can turn the link off in your campaign, under Sessions.
      </div>
    </>
  );
};
