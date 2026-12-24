/**
 * The body of GET /v1/memories/journal with visited map places (#2079). The server real-DB test
 * asserts the real route answers exactly this; the client test renders it.
 *
 * The hero walked Boundary Stones, the manor, then the Boundary Stones again. No memory row
 * stores the Boundary Stones as a place. The manor's row writes its name without the map's "The".
 */
export const JOURNAL_PLACES_WIRE = {
  facts: [
    {
      id: '20790000-0000-4000-8000-000000000002',
      type: 'location' as const,
      content: 'Pine Barrens',
      createdAt: '2026-12-21T03:50:00.000Z',
    },
    {
      id: '20790000-0000-4000-8000-000000000001',
      type: 'location' as const,
      content: 'Old Leeds Manor, a collapsed shell of a house at the end of the lane.',
      createdAt: '2026-12-21T03:47:15.000Z',
      // Filed under the map's name, "The" or not.
      entry: { key: 'the-old-leeds-manor', name: 'The Old Leeds Manor' },
    },
  ],
  places: [
    {
      key: 'the-boundary-stones',
      name: 'The Boundary Stones',
      visitedAt: '2026-12-21T04:04:00.000Z',
    },
    {
      key: 'the-old-leeds-manor',
      name: 'The Old Leeds Manor',
      visitedAt: '2026-12-21T03:55:00.000Z',
    },
  ],
  people: [] as Array<{ key: string; name: string }>,
};
