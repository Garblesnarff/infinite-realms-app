/** #2327: the wizard writes these lines on the sheet and in the bag as they are, with no choice after. */
import { expect, test } from 'vitest';

import { backgrounds } from '../backgroundOptions';
import { classes } from '../classOptions';
import { multiclassProficiencies } from '../progression-data';

test('no item or tool of a new hero reads "of your choice"', () => {
  const lines = [
    ...backgrounds.flatMap((entry) => [...entry.equipment, ...entry.toolProficiencies]),
    ...classes.flatMap((entry) => entry.toolProficiencies ?? []),
    ...Object.values(multiclassProficiencies).flatMap((entry) => entry.tools ?? []),
  ];
  expect(lines).toContain('Musical instrument');
  expect(lines.filter((line) => /your choice/i.test(line))).toEqual([]);
});
