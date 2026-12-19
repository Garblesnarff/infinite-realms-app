import { describe, expect, mock, test } from 'bun:test';

mock.module('../../../lib/logger.js', () => ({
  logger: { debug() {}, info() {}, warn() {}, error() {} },
}));

const { createHandoutImageIndex } = await import('../handout-image-index.js');

const FOLDER = 'campaigns/the-last-bout/handouts';

describe('handout image index (#2069)', () => {
  test('answers per exact object name from one listing per folder', async () => {
    const list = mock(async (folder: string) => (folder === FOLDER ? ['chalk-bout-mark.png'] : []));
    const exists = createHandoutImageIndex(list);

    const present = await exists([
      `${FOLDER}/chalk-bout-mark.png`,
      `${FOLDER}/entry-slip.png`,
      `${FOLDER}/chalk-bout-mark.png`,
      `campaigns/other/handouts/chalk-bout-mark.png`,
      null,
    ]);

    expect([...present]).toEqual([`${FOLDER}/chalk-bout-mark.png`]);
    expect(list.mock.calls.map(([folder]) => folder).sort()).toEqual([
      'campaigns/other/handouts',
      FOLDER,
    ]);
  });

  test('asks storage again only after the minute is up', async () => {
    let clock = 0;
    const list = mock(async (_folder: string) => [] as string[]);
    const exists = createHandoutImageIndex(list, { ttlMs: 60_000, now: () => clock });

    await exists([`${FOLDER}/a.png`]);
    clock = 59_999;
    await exists([`${FOLDER}/a.png`]);
    expect(list).toHaveBeenCalledTimes(1);
    clock = 60_000;
    await exists([`${FOLDER}/a.png`]);
    expect(list).toHaveBeenCalledTimes(2);
  });

  test('a failed listing reads as no image, does not throw and is not kept', async () => {
    let failing = true;
    const list = mock(async (_folder: string) => {
      if (failing) throw new Error('storage unavailable');
      return ['a.png'];
    });
    const exists = createHandoutImageIndex(list);

    expect([...(await exists([`${FOLDER}/a.png`]))]).toEqual([]);
    failing = false;
    expect([...(await exists([`${FOLDER}/a.png`]))]).toEqual([`${FOLDER}/a.png`]);
    expect(list).toHaveBeenCalledTimes(2);
  });

  test('a listing that never answers reads as no image after the bound, and is not kept', async () => {
    const list = mock((_folder: string) => new Promise<string[]>(() => {}));
    const exists = createHandoutImageIndex(list, { timeoutMs: 20 });

    const started = Date.now();
    expect([...(await exists([`${FOLDER}/a.png`]))]).toEqual([]);
    expect(Date.now() - started).toBeLessThan(1000);
    expect([...(await exists([`${FOLDER}/a.png`]))]).toEqual([]);
    expect(list).toHaveBeenCalledTimes(2);
  });

  test('a path with no folder never reaches storage', async () => {
    const list = mock(async (_folder: string) => ['a.png']);
    const exists = createHandoutImageIndex(list);

    expect([...(await exists(['a.png', '', null]))]).toEqual([]);
    expect(list).not.toHaveBeenCalled();
  });
});
