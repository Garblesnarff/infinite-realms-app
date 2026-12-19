/**
 * #2057 review: `isPlayerMessageNewest` at 0, 1, 50 and 51 rows. The page edge is at 50 rows
 * (NEWEST_CHECK_PAGE_SIZE), so 50 fits one read and 51 needs a second one.
 */
import { describe, expect, it } from 'vitest';

import {
  isPlayerMessageNewest,
  NEWEST_CHECK_PAGE_SIZE,
  type SessionMessageRow,
} from '../../../../../../../shared/newest-session-message';
import { routePage } from '../../../../../../../shared/test-fixtures/newest-message-2057';

const player = (n: number): SessionMessageRow => ({ id: `player-${n}`, speaker_type: 'player' });
const dm = (n: number): SessionMessageRow => ({ id: `dm-${n}`, speaker_type: 'dm' });
const errorRow = (n: number): SessionMessageRow => ({
  id: `error-${n}`,
  speaker_type: 'system',
  context: { intent: 'error_recovery' },
});

/** The check against `rows` (oldest first), paged the way the route pages them. */
function run(rows: SessionMessageRow[], messageId: string) {
  const reads: Array<[number, number]> = [];
  const result = isPlayerMessageNewest(async (offset, limit) => {
    reads.push([offset, limit]);
    return routePage(rows, offset, limit);
  }, messageId);
  return result.then((answer) => ({ answer, reads }));
}

/** `count` rows, oldest first: alternating player and DM, ending on a player row. */
function endingOnPlayer(count: number): SessionMessageRow[] {
  const rows: SessionMessageRow[] = [];
  for (let index = 0; index < count; index += 1) {
    const fromEnd = count - 1 - index;
    rows.push(fromEnd % 2 === 0 ? player(index) : dm(index));
  }
  return rows;
}

describe('isPlayerMessageNewest page edge (#2057)', () => {
  it('page size is 50', () => {
    expect(NEWEST_CHECK_PAGE_SIZE).toBe(50);
  });

  it('0 rows: false after one read', async () => {
    const { answer, reads } = await run([], 'player-0');
    expect(answer).toBe(false);
    expect(reads).toEqual([[0, 50]]);
  });

  it('1 row: true for that player row, false for another id', async () => {
    const rows = endingOnPlayer(1);
    expect((await run(rows, 'player-0')).answer).toBe(true);
    expect((await run(rows, 'player-9')).answer).toBe(false);
    expect((await run(rows, 'player-0')).reads).toEqual([[0, 50]]);
  });

  it('1 row that is a DM reply: false', async () => {
    expect((await run([dm(0)], 'dm-0')).answer).toBe(false);
  });

  it('50 rows: one read; true for the newest player row, false for an older one', async () => {
    const rows = endingOnPlayer(50);
    const newest = run(rows, 'player-49');
    expect((await newest).answer).toBe(true);
    expect((await newest).reads).toEqual([[0, 50]]);
    expect((await run(rows, 'player-47')).answer).toBe(false);
  });

  it('50 rows that are all error notices: false after one read, no second page', async () => {
    const rows = Array.from({ length: 50 }, (_, index) => errorRow(index));
    const { answer, reads } = await run(rows, 'player-0');
    expect(answer).toBe(false);
    expect(reads).toEqual([[0, 50]]);
  });

  it('51 rows: the newest player row is on the first page, one read', async () => {
    const rows = endingOnPlayer(51);
    const { answer, reads } = await run(rows, 'player-50');
    expect(answer).toBe(true);
    expect(reads).toEqual([[0, 50]]);
  });

  it('51 rows: an older player row is not the newest, and the answer needs no second read', async () => {
    const rows = endingOnPlayer(51);
    // endingOnPlayer(51) puts a player row at index 0 too; it sits on the second page.
    expect(rows[0]).toEqual(player(0));
    const { answer, reads } = await run(rows, 'player-0');
    expect(answer).toBe(false);
    expect(reads).toEqual([[0, 50]]);
  });

  it('51 rows: 50 error notices on the first page, the player row on the second, so true after two reads', async () => {
    const rows = [player(0), ...Array.from({ length: 50 }, (_, index) => errorRow(index))];
    const { answer, reads } = await run(rows, 'player-0');
    expect(answer).toBe(true);
    expect(reads).toEqual([
      [0, 50],
      [50, 50],
    ]);
  });

  it('51 rows: 50 error notices on top of a DM reply on the second page: false after two reads', async () => {
    const rows = [dm(0), ...Array.from({ length: 50 }, (_, index) => errorRow(index))];
    const { answer, reads } = await run(rows, 'dm-0');
    expect(answer).toBe(false);
    expect(reads).toEqual([
      [0, 50],
      [50, 50],
    ]);
    // The same rows with a player id that is not there also answer false.
    expect((await run(rows, 'player-0')).answer).toBe(false);
  });
});
