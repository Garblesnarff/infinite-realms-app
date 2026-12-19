import { describe, expect, it } from 'vitest';

import { previewCampaignOverview } from '../preview-campaign-overview';

describe('previewCampaignOverview', () => {
  it('strips the heading and the emphasis marks a new player was seeing raw', () => {
    const overview = [
      '# Abyssal Descent',
      '',
      'A *dark* tale of **dread** under the mountain.',
      '',
      '---',
      '',
      '## Campaign Overview',
      '',
      'The rest of the bible.',
    ].join('\n');

    const preview = previewCampaignOverview(overview);

    expect(preview).toBe('A dark tale of dread under the mountain.');
    expect(preview).not.toMatch(/[#*]/);
    expect(preview).not.toContain('The rest of the bible');
  });

  // #2083: the page shows the title, difficulty, level range, length and premise from their own
  // fields. The old test above this one expected the title and the byline "... Very Hard
  // difficulty" in the preview; that was the bug (the page showed the title twice, and "HARD" in the
  // chip beside "Very Hard" in the story, because the ingest stores "Very Hard" as `hard`).
  it('leaves out the title and the italic byline under it (#2083)', () => {
    const overview = [
      '# Abyssal Descent',
      '',
      '*A Horror / Survival campaign — Short Campaign (10–15 sessions) — Very Hard difficulty*',
      '',
      '---',
      '',
      '## Campaign Overview',
      '',
      'The rest of the bible.',
    ].join('\n');

    const preview = previewCampaignOverview(overview);

    expect(preview).toBe('The rest of the bible.');
    expect(preview).not.toContain('Abyssal Descent');
    expect(preview).not.toContain('Very Hard');
  });

  it('leaves out the labelled header block and the Core Premise line (#2083)', () => {
    // The shape of tools/lore-keeper-ingest/src/__fixtures__/full-campaign-overview.md.
    const overview = [
      '# The Sunken Meridian',
      '',
      '**Campaign Type / Genre:** Exploration / Seafaring Fantasy',
      '**Tone:** Wondrous, Perilous, Hopeful',
      '**Difficulty:** Hard',
      '**Player Level Range:** Start **1** → Finish **8**',
      '**Estimated Length:** 8-12 sessions',
      '',
      '**Core Premise:** A drowned meridian line of ley power has resurfaced off the coast.',
      '',
      '## The Story',
      '',
      'The campaign opens in a harbour tavern.',
    ].join('\n');

    const preview = previewCampaignOverview(overview);

    expect(preview).toBe('The campaign opens in a harbour tavern.');
    for (const text of ['Difficulty', 'Level Range', 'Estimated Length', 'Core Premise', 'Tone']) {
      expect(preview).not.toContain(text);
    }
  });

  it('reads Windows line endings and a title with no blank line after it the same way (#2083)', () => {
    const lines = [
      '# Abyssal Descent',
      '*A Horror / Survival campaign — Very Hard difficulty*',
      '',
      '---',
      '',
      '## Campaign Overview',
      '',
      'The rest of the bible.',
    ];

    expect(previewCampaignOverview(lines.join('\n'))).toBe('The rest of the bible.');
    expect(previewCampaignOverview(lines.join('\r\n'))).toBe('The rest of the bible.');
  });

  it('keeps an italic opening line that is story, and a Tone line that runs on as prose (#2083)', () => {
    const opener = [
      '# Mire',
      '',
      '*The rain never stopped.*',
      '',
      '## Part One',
      '',
      'Later.',
    ].join('\n');
    expect(previewCampaignOverview(opener)).toBe('The rain never stopped.');

    const longTone = [
      '# Mire',
      '',
      `**Tone:** Dark and claustrophobic. ${'The guests keep eating. '.repeat(8)}`,
    ].join('\n');
    expect(previewCampaignOverview(longTone)).toContain('The guests keep eating.');
  });

  it('keeps prose in the first section and bold text that is not a header label (#2083)', () => {
    const overview = [
      '# The Eternal Feast',
      '',
      '**Tone:** Dark',
      '',
      '**Warning:** this table plays for keeps.',
      '',
      'The guests have been eating for a century.',
    ].join('\n');

    expect(previewCampaignOverview(overview)).toBe(
      'Warning: this table plays for keeps.\n\nThe guests have been eating for a century.',
    );
  });

  it('skips a title-only opening to the first section with prose (#2281)', () => {
    const overview = [
      '# The Eternal Feast',
      '',
      '---',
      '',
      '## Campaign Overview',
      '',
      'A banquet that has lasted a hundred years, and **you** are the new server.',
      '',
      '## Act One',
      '',
      'Spoilers.',
    ].join('\n');

    expect(previewCampaignOverview(overview)).toBe(
      'A banquet that has lasted a hundred years, and you are the new server.',
    );
  });

  it('returns nothing when no section has prose', () => {
    expect(previewCampaignOverview('# The Eternal Feast\n\n---\n\n## Campaign Overview\n')).toBe(
      '',
    );
  });
  it.each(['---', '***', '___', '- - -', '* * *', '  ----'])(
    'treats a %j horizontal rule as markup, not prose (#2287 NIT)',
    (rule) => {
      const overview = ['# The Eternal Feast', rule, '## Overview', '', 'The feast begins.'].join(
        '\n',
      );

      expect(previewCampaignOverview(overview)).toBe('The feast begins.');
      expect(previewCampaignOverview(`# The Eternal Feast\n${rule}\n## Overview\n`)).toBe('');
    },
  );
});
