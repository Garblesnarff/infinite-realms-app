import type { StoryEnd } from './story-end.js';

/** The text and the picture take a minute or two. After this the server that wrote it is gone. */
export const CHRONICLE_WRITING_MS = 10 * 60_000;

export type ChronicleRow = {
  /** Null: the empty side of a left join. */
  id: string | null;
  status: string | null;
  chapterTitle: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
};

/** A chronicle that was being written when the server stopped reads as failed: "Try again" works. */
const withReadStatus = <Row extends ChronicleRow>(row: Row): Row =>
  row.status === 'generating' && (row.updatedAt?.getTime() ?? 0) < Date.now() - CHRONICLE_WRITING_MS
    ? { ...row, status: 'failed' }
    : row;

/**
 * The chronicles of this end (#2373). A session that was ended by hand, resumed and then finished
 * has an older chapter too; that one does not tell the end.
 */
export const chroniclesOfEnd = <Row extends ChronicleRow>(
  rows: Row[],
  end: StoryEnd | null,
): Row[] =>
  rows
    .filter((row) => row.id && (!end || (row.createdAt?.getTime() ?? 0) >= end.at.getTime()))
    .map(withReadStatus);

/**
 * The one chronicle to show when a session has more than one row: the one in work, then the full
 * one, then the short one; the newest of a kind.
 */
export function chosenChronicle<Row extends ChronicleRow>(rows: Row[]): Row | null {
  const rank = (row: Row): number =>
    row.status === 'generating' ? 0 : row.status === 'ready' ? (row.chapterTitle ? 1 : 2) : 3;
  const made = (row: Row): number => row.createdAt?.getTime() ?? 0;
  const [first] = [...rows].sort((a, b) => rank(a) - rank(b) || made(b) - made(a));
  return first ?? null;
}
