/** #2137: the gold button's words are 14 px on a phone. The e2e layout case measures it. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

describe('gold button on a phone (#2137)', () => {
  it('is 14 px under 700 px', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/ir-overhaul.css'), 'utf8');
    expect(css).toMatch(
      /@media \(max-width: 699px\) \{\s*\.ir-app \.ir-btn-gold,\s*\.ir-app \.ir-gold-button \{\s*font-size: 14px;/,
    );
  });
});
