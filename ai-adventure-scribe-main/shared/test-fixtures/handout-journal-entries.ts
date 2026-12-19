/**
 * Two authored handouts of one campaign, one with an image object in storage and one without, and
 * the Journal entries `GET /v1/sessions/:id/journal` answers for them (#2069).
 *
 * Shared on purpose: the server test reads the stored rows and the storage listing and asserts the
 * route answers exactly `HANDOUT_JOURNAL_WIRE`; the client test renders a `HandoutCard` from those
 * same wire entries. If the answer's shape changes, both sides fail together.
 *
 * `entry-slip` is one of the 145 authored handouts with no image (Hetzner's read on #2069,
 * 2026-12-18). `chalk-bout-mark` stands for one that has an object: the name is illustrative, the
 * folder rule (`shared/handout-asset-path.ts`) is the real one.
 */
import { handoutAssetPath } from '../handout-asset-path';

export const HANDOUT_FIXTURE_CAMPAIGN = 'the-last-bout';
export const HANDOUT_FIXTURE_FOLDER = `campaigns/${HANDOUT_FIXTURE_CAMPAIGN}/handouts`;

/** What storage lists in the folder: the one object that exists. */
export const HANDOUT_FIXTURE_FOLDER_LISTING = ['chalk-bout-mark.png'];

export const HANDOUT_WITH_IMAGE_PATH = handoutAssetPath(
  HANDOUT_FIXTURE_CAMPAIGN,
  'chalk-bout-mark',
);
export const HANDOUT_WITHOUT_IMAGE_PATH = handoutAssetPath(HANDOUT_FIXTURE_CAMPAIGN, 'entry-slip');

const base = {
  sessionId: '5b8b7f37-8d34-4f7d-8a54-3f1f1f3f0001',
  sessionNumber: 1,
  recipient: 'Mara Vell',
  mode: 'authored' as const,
  giver: 'The Floor Steward',
};

/** The `campaign_journal_entries` rows (as the route reads them) behind the two entries. */
export const HANDOUT_JOURNAL_ROWS = [
  {
    id: '0d9d1a52-0000-4000-8000-000000000001',
    campaignId: '9c6f6b1e-0000-4000-8000-000000000001',
    sessionId: base.sessionId,
    entryType: 'handout',
    handoutMode: 'authored',
    handoutKey: 'chalk-bout-mark',
    title: 'The Chalk Bout Mark',
    body: 'Three strokes of chalk, the third crossed out.',
    giver: base.giver,
    assetPath: HANDOUT_WITH_IMAGE_PATH,
    createdAt: new Date('2026-12-18T10:02:00.000Z'),
  },
  {
    id: '0d9d1a52-0000-4000-8000-000000000002',
    campaignId: '9c6f6b1e-0000-4000-8000-000000000001',
    sessionId: base.sessionId,
    entryType: 'handout',
    handoutMode: 'authored',
    handoutKey: 'entry-slip',
    title: 'Entry Slip',
    body: 'Bout 7, bell-clock side. Weigh in before the second toll.',
    giver: base.giver,
    assetPath: HANDOUT_WITHOUT_IMAGE_PATH,
    createdAt: new Date('2026-12-18T10:01:00.000Z'),
  },
];

/** The Journal entries the route answers for those rows, newest first. */
export const HANDOUT_JOURNAL_WIRE = [
  {
    id: '0d9d1a52-0000-4000-8000-000000000001',
    sessionId: base.sessionId,
    sessionNumber: base.sessionNumber,
    recipient: base.recipient,
    mode: 'authored',
    key: 'chalk-bout-mark',
    title: 'The Chalk Bout Mark',
    body: 'Three strokes of chalk, the third crossed out.',
    giver: base.giver,
    assetPath: HANDOUT_WITH_IMAGE_PATH,
    imageAvailable: true,
    createdAt: '2026-12-18T10:02:00.000Z',
  },
  {
    id: '0d9d1a52-0000-4000-8000-000000000002',
    sessionId: base.sessionId,
    sessionNumber: base.sessionNumber,
    recipient: base.recipient,
    mode: 'authored',
    key: 'entry-slip',
    title: 'Entry Slip',
    body: 'Bout 7, bell-clock side. Weigh in before the second toll.',
    giver: base.giver,
    assetPath: HANDOUT_WITHOUT_IMAGE_PATH,
    imageAvailable: false,
    createdAt: '2026-12-18T10:01:00.000Z',
  },
] as const;
