import { describe, expect, it } from 'vitest';

import {
  RETEST_Z_CLASSIFIER_ROWS,
  RETEST_Z_NARRATION,
} from '../../../../shared/test-fixtures/journal-retest-z';

import { processContent } from '@/utils/memoryClassification';

/**
 * #2079: the server's Journal test builds its browser-classifier rows from this fixture. This
 * test keeps the fixture equal to what the real classifier makes of the narration, so the rows
 * in the server test are the producer's own output.
 */
describe('Retest Z classifier rows (#2079)', () => {
  it('are exactly what processContent makes of the narration', () => {
    expect(processContent(RETEST_Z_NARRATION)).toEqual(
      RETEST_Z_CLASSIFIER_ROWS.map((row) => ({ ...row })),
    );
  });

  it('types a person-led narration sentence and a road sentence as locations', () => {
    const typed = new Map(processContent(RETEST_Z_NARRATION).map((r) => [r.content, r.type]));
    expect(typed.get('Orville Bracken sets down the rag and nods toward the cellar door.')).toBe(
      'location',
    );
    expect(typed.get('The road bends west into the Barrens.')).toBe('location');
  });
});
