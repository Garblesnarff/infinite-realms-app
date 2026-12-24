import { render } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import CampaignOverview from '../CampaignOverview';

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: [], isLoading: false }),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ userPlan: 'free' }) }));
vi.mock('@/services/user-data-api', () => ({ userDataApi: {} }));
vi.mock('@/components/gallery/CampaignGallery', () => ({ default: () => null }));

const shown = (description: string): string => {
  const { container } = render(
    <MemoryRouter initialEntries={['/app/campaigns/camp-1']}>
      <Routes>
        <Route
          path="/app/campaigns/:id"
          element={<CampaignOverview campaign={{ id: 'camp-1', description }} />}
        />
      </Routes>
    </MemoryRouter>,
  );
  return container.querySelector('.prose p')?.textContent ?? '';
};

const FIRST = 'The Eternal Feast is a legendary restaurant that exists between dimensions.';
const SECOND = 'The party quickly discovers they were not hired by chance.';

/** The shape of the-eternal-feast.md: title, subtitle heading, "Campaign Overview", prose. */
const FEAST = `# The Eternal Feast
## "A Restaurant at the Crossroads of All Realities"

### Campaign Overview

${FIRST}

${SECOND}

### Core Themes

- **Service and Hospitality**: The nobility of feeding others`;

describe('the own-campaign story (#2083)', () => {
  it("shows the Feast's story one time, without its headings", () => {
    expect(shown(FEAST)).toBe(`${FIRST}\n\n${SECOND}`);
  });

  it('drops the bible header lines', () => {
    const text = `**Difficulty:** Hard\n**Player Level Range:** 1-5\n\n${FIRST}`;
    expect(shown(text)).toBe(FIRST);
  });

  const HEADER = '**Difficulty:** Very Hard\n**Player Level Range:** 1-5';

  it.each([
    ['a title', `# The Eternal Feast\n\n${HEADER}\n---\n\n${FIRST}`],
    ['no title', `${HEADER}\n---\n\n${FIRST}`],
    ['no title and no blank line after the rule', `${HEADER}\n---\n${FIRST}`],
  ])('drops a header closed by a rule line, with %s', (_name, text) => {
    expect(shown(text)).toBe(FIRST);
  });

  it('shows a paragraph one time when its copy differs only in spaces', () => {
    const again = FIRST.replace(/ /g, '  ').replace('  that  ', '\nthat ');
    expect(shown(`# Feast\n\n${FIRST}\n\n${again}\n\n${SECOND}`)).toBe(`${FIRST}\n\n${SECOND}`);
  });

  it.each([
    ['a plain premise', FIRST],
    ['a typed story with a bold label of its own', `**Warning:** the doors bite.\n\n${FIRST}`],
    ['a number sign inside a line', 'Table #4 sends the soup back.'],
    ['typed text with a later heading', `${FIRST}\n\n## Act II\n\nThey run.`],
    ['a typed tone line', `**Tone:** dark\n\n${FIRST}`],
    ['a long typed story', `${FIRST} `.repeat(40).trim()],
  ])('leaves %s as typed', (_name, text) => {
    expect(shown(text)).toBe(text);
  });

  it('says there is no description when the text is only headings', () => {
    expect(shown('# The Eternal Feast\n\n## Campaign Overview')).toContain('No description');
  });
});
