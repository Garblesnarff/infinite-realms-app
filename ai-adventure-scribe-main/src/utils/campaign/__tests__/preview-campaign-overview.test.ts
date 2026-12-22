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

  it.each([
    ['campaign', '*The campaign begins at dusk, when the bell rings once.*'],
    ['session', "*Tonight's session opens with the abbey bell, and nobody answers it.*"],
    ['campaign and one dash', '*The campaign began with a single lie — and nobody noticed.*'],
  ])(
    'keeps an italic story sentence that holds the word %s: it has no byline shape (#2083)',
    (_word, sentence) => {
      const overview = ['# Dusk', '', sentence, '', '## Part One', '', 'Later.'].join('\n');

      expect(previewCampaignOverview(overview)).toBe(sentence.replace(/^\*|\*$/g, ''));
    },
  );

  it.each([
    ['a slash and no dash', '*A Horror / Survival campaign for 4 players*'],
    ['one dash', '*A Dark Fantasy Campaign — Levels 1-8*'],
    ['a difficulty phrase', '*A Gothic Horror campaign — Hard difficulty*'],
    ['no key word at all', '*Dread under the mountain*'],
  ])(
    'drops the italic line under the title when a **Label:** line follows: %s (#2083)',
    (_shape, byline) => {
      const overview = [
        '# Abyssal Descent',
        '',
        byline,
        '',
        '**Difficulty:** Hard',
        '**Player Level Range:** Start **1** → Finish **8**',
        '',
        '## Campaign Overview',
        '',
        'Story.',
      ].join('\n');

      expect(previewCampaignOverview(overview)).toBe('Story.');
    },
  );

  it.each([
    ['a difficulty phrase', '*A Gothic Horror campaign — Hard difficulty*'],
    [
      'two dash-joined parts that end in the difficulty',
      '*A Horror / Survival campaign — Short Campaign (10–15 sessions) — Deadly*',
    ],
  ])(
    'drops an italic line that ends in a difficulty even with no label line after it: %s (#2083)',
    (_shape, byline) => {
      const overview = [
        '# Abyssal Descent',
        '',
        byline,
        '',
        '## Campaign Overview',
        '',
        'Story.',
      ].join('\n');

      expect(previewCampaignOverview(overview)).toBe('Story.');
    },
  );

  it('counts any short **Label:** line under the title as header, known label or not (#2083)', () => {
    const overview = [
      '# Abyssal Descent',
      '*A Horror / Survival campaign for 4 players*',
      '**Difficulty:** Hard',
      '**Levels:** 1-5',
      '',
      'Prose here.',
    ].join('\n');
    expect(previewCampaignOverview(overview)).toBe('Prose here.');

    const ownBlock = [
      '# Abyssal Descent',
      '',
      '*A Horror / Survival campaign for 4 players*',
      '',
      '**Difficulty:** Hard',
      '**Levels:** 1-5',
      '**Setting:** The drowned abbey',
      '',
      'Prose here.',
    ].join('\n');
    expect(previewCampaignOverview(ownBlock)).toBe('Prose here.');
  });

  it('keeps a long **Warning:** prose line, and a short unknown label in a block with no known label (#2083)', () => {
    const warning = `**Warning:** ${'The abbey is not safe after dark. '.repeat(4)}`.trim();
    expect(
      previewCampaignOverview(
        ['# Abyssal Descent', '', '**Difficulty:** Hard', '', warning, '', 'Prose here.'].join(
          '\n',
        ),
      ),
    ).toBe(`${warning.replace(/\*\*/g, '')}\n\nProse here.`);

    const later = ['# T', '', 'Opening prose.', '', '**Levels:** 1-5', '', 'More prose.'].join(
      '\n',
    );
    expect(previewCampaignOverview(later)).toBe(
      'Opening prose.\n\n**Levels:** 1-5\n\nMore prose.'.replace(/\*\*/g, ''),
    );
  });

  it('drops the italic line under the title when the "---" rule that closes the header follows', () => {
    const overview = [
      '# Abyssal Descent',
      '',
      '*A Horror / Survival campaign — Short Campaign (10–15 sessions) — Very Hard difficulty*',
      '',
      '---',
      '',
      '## Campaign Overview',
      '',
      'Story.',
    ].join('\n');

    expect(previewCampaignOverview(overview)).toBe('Story.');
  });

  it('keeps an italic epigraph followed by a scene-break rule and prose; drops a byline whose Tone value is long (#2083)', () => {
    const epigraph = ['# T', '', '*The bell rings once.*', '', '---', '', 'The road is long.'].join(
      '\n',
    );
    expect(previewCampaignOverview(epigraph)).toBe('The bell rings once.\n\nThe road is long.');

    const longTone = `# T\n\n*Dread under the mountain*\n\n**Tone:** ${'dark, '.repeat(30)}end\n\n## C\n\nStory.`;
    expect(previewCampaignOverview(longTone)).not.toContain('Dread under the mountain');
  });

  it('keeps an italic story line with two dashes when prose or a heading follows (#2083)', () => {
    const line = '*The bell — it rings once — and the town wakes*';
    expect(previewCampaignOverview(['# Dusk', '', line, '', 'The road is long.'].join('\n'))).toBe(
      'The bell — it rings once — and the town wakes\n\nThe road is long.',
    );
    expect(
      previewCampaignOverview(['# Dusk', '', line, '', '## One', '', 'Later.'].join('\n')),
    ).toBe('The bell — it rings once — and the town wakes');
  });

  it('keeps a sentence that only has a difficulty phrase or two dashes inside it (#2083)', () => {
    const a = '*It is no easy difficulty to face the sea.*';
    const b = '*She ran — fast — and the bell rang over the harbour.*';
    expect(previewCampaignOverview(['# Dusk', '', a, '', '## P', '', 'Later.'].join('\n'))).toBe(
      'It is no easy difficulty to face the sea.',
    );
    expect(previewCampaignOverview(['# Dusk', '', b, '', '## P', '', 'Later.'].join('\n'))).toBe(
      'She ran — fast — and the bell rang over the harbour.',
    );
  });

  it('reads a byline and a premise that share a block with the title, and a premise next to another label (#2083)', () => {
    const joined =
      '# T\n*A Horror campaign — Hard difficulty*\n**Core Premise:** X is wrong.\n\n## S\n\nText.';
    expect(previewCampaignOverview(joined, 800, { keepCorePremise: true })).toBe('X is wrong.');
    expect(previewCampaignOverview(joined)).toBe('Text.');
    const adjacent =
      '# T\n\n**Difficulty:** Hard\n**Core Premise:** A drowned line.\n\n## S\n\nText.';
    expect(previewCampaignOverview(adjacent, 800, { keepCorePremise: true })).toBe(
      'A drowned line.',
    );
  });

  it('falls back to the Core Premise paragraph, without its label, when the premise is empty (#2083)', () => {
    const overview = [
      '# The Sunken Meridian',
      '',
      '**Difficulty:** Hard',
      '**Player Level Range:** Start **1** → Finish **8**',
      '',
      '**Core Premise:** A drowned meridian line of ley power has resurfaced.',
      '',
      '## The Story',
      '',
      'The campaign opens in a harbour tavern.',
    ].join('\n');

    expect(previewCampaignOverview(overview, 800, { keepCorePremise: true })).toBe(
      'A drowned meridian line of ley power has resurfaced.',
    );
    // With a premise on the page, the Core Premise line stays out and the story section shows.
    expect(previewCampaignOverview(overview)).toBe('The campaign opens in a harbour tavern.');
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

  // #2083: a bible repeats its header inside a later section. Same structure as the real
  // overviews, invented words.
  const labelledSection = (premise: string[]): string[] => [
    '## Campaign Overview',
    '',
    '**Title:** Lantern Deep',
    '**Campaign Type / Genre:** Mystery / Cave Survival',
    '**Estimated Length:** Short Campaign — 10 sessions',
    '**Player Level Range:** Start **7** → Finish **11**',
    `**Tone (keywords):** ${'quiet, cold, patient, '.repeat(7)}deep`,
    ...premise,
    '',
    '---',
  ];
  const premiseBelow = [
    '**Core Premise (2–4 sentences):**',
    'A party climbs down to find a lost lamp.',
  ];
  const forTheDm = ['', '## Story Arc', '', '* **Act I:** The lamp was never lost.'];
  const byline = ['*A mystery campaign — Short Campaign — Very Hard difficulty*', '', '---', ''];

  it('shows no overview text when the later section is only the header and premise (#2083)', () => {
    const overview = [
      '# Lantern Deep',
      '',
      ...byline,
      ...labelledSection(premiseBelow),
      ...forTheDm,
    ];

    expect(previewCampaignOverview(overview.join('\n'))).toBe('');
  });

  it('keeps the story under a header block in a later section (#2083)', () => {
    const overview = [
      '# The Salt Kitchen',
      '## "Where Salt and Craft Meet"',
      '',
      '### Campaign Overview',
      '',
      '**Campaign Type / Genre:** Fantasy / School',
      '**Player Level Range:** Start **1** → Finish **4**',
      '**Difficulty:** Medium',
      '**Core Premise (2–4 sentences):** The party enrols at a cooking school.',
      '',
      '---',
      '',
      'The school stands on a white cliff.',
      '',
      'One night the ovens go cold.',
      '',
      '### Core Themes',
      '',
      '- Craft',
    ];

    expect(previewCampaignOverview(overview.join('\n'))).toBe(
      'The school stands on a white cliff.\n\nOne night the ovens go cold.',
    );
  });

  it('shows the premise once from a later section when the premise field is empty (#2083)', () => {
    const overview = [
      '# Lantern Deep',
      '',
      ...byline,
      ...labelledSection(premiseBelow),
      ...forTheDm,
    ];

    expect(previewCampaignOverview(overview.join('\n'), 800, { keepCorePremise: true })).toBe(
      'A party climbs down to find a lost lamp.',
    );
  });

  it('keeps the opening scene out when a one-shot section is only its header (#2083)', () => {
    const overview = [
      '# The Glass Orchard',
      '',
      '*A solo mystery of one night — one hero, six scenes*',
      '',
      '---',
      '',
      ...labelledSection(premiseBelow),
      '',
      '## Opening Scene',
      '',
      '*The game starts here.*',
    ];

    expect(previewCampaignOverview(overview.join('\n'))).toBe('');
  });

  it('leaves a plain overview with a colon unchanged (#2083)', () => {
    const overview = '# The Long Road\n\nThe rule is simple: run.\n\nNobody waits.';

    expect(previewCampaignOverview(overview)).toBe('The rule is simple: run.\n\nNobody waits.');
    expect(previewCampaignOverview(`# A\n\n## Overview\n\nThe rule is simple: run.`)).toBe(
      'The rule is simple: run.',
    );
  });

  it('keeps a story line under the Core Premise line (#2083)', () => {
    const block = '**Core Premise:** A mine collapses.\nThe miners never came up.';

    expect(previewCampaignOverview(`# Deep\n\n## Campaign Overview\n\n${block}`)).toBe(
      'The miners never came up.',
    );
  });

  it('never shows the section after a later header-only section (#2083)', () => {
    const overview =
      '# Deep\n\n## Campaign Overview\n\n**Difficulty:** Hard\n\n## Secrets\n\nThe guide is the thief.';

    expect(previewCampaignOverview(overview)).toBe('');
  });
});
