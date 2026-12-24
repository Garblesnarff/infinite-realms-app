import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { CampaignHubTabsList } from '../CampaignHubTabsList';

import { Tabs } from '@/components/ui/tabs';

describe('campaign hub tabs on a phone (#2083)', () => {
  it('sets three columns under 640 px and rows 44 px high', () => {
    render(
      <Tabs defaultValue="overview">
        <CampaignHubTabsList />
      </Tabs>,
    );

    expect(screen.getByRole('tablist')).toHaveClass(
      'grid',
      'grid-cols-3',
      'sm:grid-cols-5',
      'h-auto',
    );
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(5);
    for (const tab of tabs) expect(tab).toHaveClass('min-h-11', 'sm:min-h-0');
  });
});
