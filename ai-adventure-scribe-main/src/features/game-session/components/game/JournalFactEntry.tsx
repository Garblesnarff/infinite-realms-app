import React, { useState } from 'react';

import { journalFactLine } from '../../../../../shared/journal-fact-group';

export interface JournalFactEntryProps {
  /** The entry's facts, newest first: one fact, or every fact about one person. */
  contents: string[];
}

/**
 * One Journal bullet (#1974). A long fact shows a line cut on a whole word; a
 * person with more than one fact shows the newest and how many there are. Such
 * an entry is a button that opens in place to show every fact in full, and
 * closes again. A short single fact is plain text.
 */
export const JournalFactEntry: React.FC<JournalFactEntryProps> = ({ contents }) => {
  const [open, setOpen] = useState(false);
  const newest = contents[0]?.trim() ?? '';
  const line = journalFactLine(newest);
  const more = contents.length - 1;
  if (more === 0 && line === newest) return <li className="break-words">{line}</li>;

  return (
    <li className="break-words">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="w-full rounded-sm text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-infinite-teal/60"
      >
        {open ? (
          contents.map((content, index) => (
            <span key={index} className={index > 0 ? 'mt-1 block' : 'block'}>
              {content.trim()}
            </span>
          ))
        ) : (
          <>
            {line}
            {more > 0 && (
              <span className="ml-1 text-xs text-muted-foreground [body.ir-table-look_&]:!text-[#aab3cc]">
                ({more === 1 ? '1 more note' : `${more} more notes`})
              </span>
            )}
          </>
        )}
      </button>
    </li>
  );
};
