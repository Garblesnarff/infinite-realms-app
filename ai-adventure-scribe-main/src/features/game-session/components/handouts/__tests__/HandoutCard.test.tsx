import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import {
  HANDOUT_JOURNAL_WIRE,
  HANDOUT_WITH_IMAGE_PATH,
} from '../../../../../../shared/test-fixtures/handout-journal-entries';
import { HandoutCard } from '../HandoutCard';

import type { JournalHandoutEntry } from '@/services/user-data-api';

// #2357: the card asks for a small copy first. The picture cannot be had when the original fails too.
const failPicture = (name: string): void => {
  fireEvent.error(screen.getByRole('img', { name }));
  fireEvent.error(screen.getByRole('img', { name }));
};

describe('HandoutCard attribution', () => {
  it('identifies the receiving character instead of calling them the giver', () => {
    render(
      <HandoutCard
        entry={{
          id: 'handout-1',
          sessionId: 'session-1',
          sessionNumber: 2,
          recipient: 'The Reveler',
          mode: 'improvised',
          key: null,
          title: 'Contained Temporal Soufflé',
          body: 'A souffle held in a pocket of time.',
          giver: 'The Reveler',
          assetPath: null,
          createdAt: '2026-08-12T00:00:00.000Z',
        }}
      />,
    );

    expect(screen.getByText('Given to The Reveler')).toBeInTheDocument();
    expect(screen.queryByText('Given by The Reveler')).not.toBeInTheDocument();
  });
});

describe('HandoutCard missing image (#1192)', () => {
  const authoredEntry = {
    id: 'handout-2',
    sessionId: 'session-1',
    sessionNumber: 2,
    recipient: 'The Reveler',
    mode: 'authored' as const,
    key: null,
    title: 'Toll Receipt',
    body: 'A receipt stamped by the toll-keeper.',
    giver: 'The Toll-Keeper',
    assetPath: 'the-last-toll/handouts/handout-toll-receipt.png',
    // #2069: the server found the object; without this the card never asks for the image.
    imageAvailable: true,
    createdAt: '2026-08-12T00:00:00.000Z',
  };

  it('shows the image while it loads', () => {
    render(<HandoutCard entry={authoredEntry} />);

    const img = screen.getByRole('img', { name: 'Toll Receipt' });
    expect(img.getAttribute('src')).toContain('the-last-toll/handouts/handout-toll-receipt.png');
  });

  it('hides the thumbnail when the image fails to load', () => {
    render(<HandoutCard entry={authoredEntry} />);

    failPicture('Toll Receipt');

    expect(screen.queryByRole('img', { name: 'Toll Receipt' })).not.toBeInTheDocument();
    expect(screen.getByText('Handout')).toBeInTheDocument();
  });

  it('shows the text fallback in the dialog after the thumbnail image fails', () => {
    render(<HandoutCard entry={authoredEntry} />);

    failPicture('Toll Receipt');
    fireEvent.click(screen.getByRole('button'));

    expect(screen.queryByRole('img', { name: 'Toll Receipt' })).not.toBeInTheDocument();
    // The card now carries an excerpt too (#2069), so the text is read in the dialog it opened.
    expect(
      within(screen.getByRole('dialog')).getByText('A receipt stamped by the toll-keeper.'),
    ).toBeInTheDocument();
  });

  it('hides the dialog image when the dialog image itself fails to load', () => {
    render(<HandoutCard entry={authoredEntry} />);

    // Open the dialog first: the thumbnail and dialog <img> elements share
    // one accessible name, so scope the query to the dialog to error the
    // dialog image itself rather than the thumbnail.
    fireEvent.click(screen.getByRole('button'));
    const dialogImg = within(screen.getByRole('dialog')).getByRole('img', {
      name: 'Toll Receipt',
    });
    fireEvent.error(dialogImg);

    expect(screen.queryByRole('img', { name: 'Toll Receipt' })).not.toBeInTheDocument();
    // The card now carries an excerpt too (#2069), so the text is read in the dialog it opened.
    expect(
      within(screen.getByRole('dialog')).getByText('A receipt stamped by the toll-keeper.'),
    ).toBeInTheDocument();
  });
});

describe('HandoutCard image existence (#2069)', () => {
  // The entries `GET /v1/sessions/:id/journal` answers for one handout with an image object and one
  // without (shared with the server test, which asserts the route answers exactly these).
  const withImage = HANDOUT_JOURNAL_WIRE[0] as unknown as JournalHandoutEntry & { body: string };
  const withoutImage = HANDOUT_JOURNAL_WIRE[1] as unknown as JournalHandoutEntry & { body: string };

  it('shows the image of a handout whose object exists, in the card and in the open dialog', () => {
    render(<HandoutCard entry={withImage} />);

    const card = screen.getByRole('img', { name: withImage.title });
    expect(card.getAttribute('src')).toContain(HANDOUT_WITH_IMAGE_PATH);

    fireEvent.click(screen.getByRole('button'));
    const dialogImg = within(screen.getByRole('dialog')).getByRole('img', {
      name: withImage.title,
    });
    expect(dialogImg.getAttribute('src')).toContain(HANDOUT_WITH_IMAGE_PATH);
  });

  it('keeps the text readable under an image, in the card and in the open dialog', () => {
    render(<HandoutCard entry={withImage} />);

    expect(screen.getByText(withImage.body)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button'));
    const dialog = screen.getByRole('dialog');
    const image = within(dialog).getByRole('img', { name: withImage.title });
    expect(
      image.compareDocumentPosition(within(dialog).getByText(withImage.body)) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('shows a handout with no image object as its title and text, and asks for no file', () => {
    const { container } = render(<HandoutCard entry={withoutImage} />);

    // No <img> at all: an element is what asks the browser for the PNG.
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText(withoutImage.title)).toBeInTheDocument();
    expect(screen.getByText(withoutImage.body)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button'));
    const dialog = screen.getByRole('dialog');
    expect(document.querySelector('img')).toBeNull();
    expect(within(dialog).getByText(withoutImage.body)).toBeInTheDocument();
    // The title and the recipient are written once, not once for the page and once for a caption.
    expect(within(dialog).getAllByText(withoutImage.title, { selector: 'h3' })).toHaveLength(1);
    expect(within(dialog).getAllByText(`Given to ${withoutImage.recipient}`)).toHaveLength(1);
  });

  it('asks for no file when the entry carries no answer (a handout saved before the flag existed)', () => {
    const { imageAvailable: _answer, ...legacy } = withImage;
    const { container } = render(<HandoutCard entry={legacy} />);

    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText(withImage.body)).toBeInTheDocument();
  });

  it('falls back to text when an image that exists fails to load, and does not ask again', () => {
    const { container, rerender } = render(<HandoutCard entry={withImage} />);

    failPicture(withImage.title);
    rerender(<HandoutCard entry={{ ...withImage }} />);
    fireEvent.click(screen.getByRole('button'));

    expect(container.querySelector('img')).toBeNull();
    expect(document.querySelector('img')).toBeNull();
    expect(within(screen.getByRole('dialog')).getByText(withImage.body)).toBeInTheDocument();
    expect(
      within(screen.getByRole('dialog')).getAllByText(withImage.title, { selector: 'h3' }),
    ).toHaveLength(1);
  });

  it('tries the image again when the card is given another handout', () => {
    const { rerender } = render(<HandoutCard entry={withImage} />);
    failPicture(withImage.title);
    expect(screen.queryByRole('img', { name: withImage.title })).not.toBeInTheDocument();

    rerender(<HandoutCard entry={{ ...withImage, id: 'another-handout', title: 'Another' }} />);

    expect(screen.getByRole('img', { name: 'Another' })).toBeInTheDocument();
  });
});
