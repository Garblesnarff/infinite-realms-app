# Handout art list (#2069)

**Result: 176 authored handouts in 25 campaigns. 22 have an image. 154 have no image.** The full list and the art briefs are in [handout-art-list.csv](handout-art-list.csv).

## Read this before any art is made or uploaded

1. **An image hides the handout text.** In `HandoutCard.tsx`, the text shows only when there is no image (`!showImage && entry.body` on the card; the dialog shows the image instead of the text). We opened the Drive original of the uploaded art for `handout-jubals-card` (Drive name `handout-business-card.png`). It is a blank card. So the player reads nothing on it. Before upload, either the card must show the text with the image, or each image must carry the full text. The briefs below ask only for the short key words, so they assume the card will show the text.
2. **Art may already exist for 50 of the missing handouts.** Google Drive holds book art with matching file names. The match is by **similar file name only**, and each campaign has its own Drive folder. Nobody has compared them with the handout text. Check them before you make new art. See the last table.
3. **The count is higher than the issue says.** The rows of the 2026-12-18 table on #2069 add up to 176 keys and 154 missing, not 167 and 145. The bibles give the same per-campaign numbers.

## Counts, in work order

The first three are the most-played campaigns (task order). The others are in slug order.

| Campaign | Handouts | Have image | Missing | Possible Drive art | Still to make if Drive art passes |
|---|---|---|---|---|---|
| curse-of-the-jersey-devil | 6 | 0 | 6 | 0 | 6 |
| the-gardeners-heir | 6 | 6 | 0 | 0 | 0 |
| abyssal-descent | 6 | 0 | 6 | 0 | 6 |
| a-midsummer-nights-chaos | 6 | 0 | 6 | 0 | 6 |
| academy-of-arcane-gastronomy | 5 | 0 | 5 | 0 | 5 |
| happily-ever-after | 8 | 4 | 4 | 0 | 4 |
| journey-to-the-inner-world | 6 | 0 | 6 | 0 | 6 |
| noon-tithe | 6 | 0 | 6 | 3 | 3 |
| tales-of-the-fine-print | 10 | 0 | 10 | 4 | 6 |
| the-counterpoise | 8 | 0 | 8 | 4 | 4 |
| the-eternal-feast | 6 | 0 | 6 | 0 | 6 |
| the-held-rest | 8 | 0 | 8 | 4 | 4 |
| the-impossible-vault | 6 | 0 | 6 | 0 | 6 |
| the-last-bout | 8 | 4 | 4 | 0 | 4 |
| the-last-toll | 8 | 4 | 4 | 0 | 4 |
| the-last-true-blue | 8 | 4 | 4 | 0 | 4 |
| the-long-lullaby | 9 | 0 | 9 | 5 | 4 |
| the-low-dark | 8 | 0 | 8 | 4 | 4 |
| the-singing-seal | 6 | 0 | 6 | 6 | 0 |
| the-sown-field | 4 | 0 | 4 | 4 | 0 |
| the-sown-sea | 8 | 0 | 8 | 5 | 3 |
| the-thirteenth-note | 8 | 0 | 8 | 4 | 4 |
| twelve-bells | 8 | 0 | 8 | 3 | 5 |
| weeping-mortar | 7 | 0 | 7 | 4 | 3 |
| wings-of-the-void | 7 | 0 | 7 | 0 | 7 |
| **Total** | **176** | **22** | **154** | **50** | **104** |

## File name and size

- Bucket: `campaign-images`.
- Folder: `campaigns/<campaign_slug>/handouts/`.
- File name: `<handout_key>.png`. Use the key exactly as written (same letters, same dashes), lower-case `.png`. The `storage_path` column is the full path.
- The rule is `handoutAssetPath` in `ai-adventure-scribe-main/shared/handout-asset-path.ts`. The server lists the folder and shows the image when the name is there. It keeps each listing for one minute (`handout-image-index.ts`).
- Size: **the code sets no size.** Recommended: 1920 x 1280 PNG (landscape 3:2), the size of one uploaded file we measured (another file is 960 x 1280, so sizes differ today). The small card crops the image to a 128 px high strip from the centre (`object-cover`), so keep the object in the middle. The large view shows the whole image (`object-contain`).

## Sources and limits

- Keys, titles and text: parsed from the campaign bibles with the ingest parser (`tools/lore-keeper-ingest/src/chunker.ts`). Paths: built with `handoutAssetPath`.
- `has_image`: the 2026-10-28 intake and the 2026-11-05 upload report on #1192 name the 22 uploaded files; the 2026-12-18 read on #2069 found those 22 objects and no others. Storage was not read again for this list.
- `delivered_at`: filled only where the bible says it. It is a short summary, not a quote.
- Art style lines: from each creative brief or the campaign art briefs in the content repository. `the-impossible-vault` and `wings-of-the-void` have no locked style; lock one before you make their art.
- Some handout texts contain game-master notes (for example `(GM note: ...)`). The briefs keep these out of the art. **The player can read these notes today** in the handout text: fix `handout-makers-mark` and `handout-steering-oars-blade` (the-sown-sea) in the bible.
- Bibles with handouts that are not in the 25 live campaigns are not listed.

## Possible existing art in Drive (matched by similar file name, not checked)

| Campaign | Drive file name | Handout key |
|---|---|---|
| noon-tithe | `handout-letter.png` | `church-door-letter` |
| noon-tithe | `handout-blasting-ledger.png` | `blasting-ledger` |
| noon-tithe | `handout-attendance.png` | `attendance-sheet` |
| tales-of-the-fine-print | `handout-poster.png` | `handout-no-returns-poster` |
| tales-of-the-fine-print | `handout-ledger-page.png` | `handout-cut-ledger-page` |
| tales-of-the-fine-print | `handout-feast-invitation.png` | `handout-feast-invitation` |
| tales-of-the-fine-print | `handout-balance.png` | `handout-balance-card` |
| the-counterpoise | `handout-wend-bottles.png` | `wend-bottle-labels` |
| the-counterpoise | `handout-weighing-notice.png` | `weighing-notice` |
| the-counterpoise | `handout-scale-ledger.png` | `scale-ledger` |
| the-counterpoise | `handout-journal-page.png` | `arions-last-page` |
| the-held-rest | `handout-three-pitches.png` | `three-pitches` |
| the-held-rest | `handout-programme.png` | `programme` |
| the-held-rest | `handout-last-page.png` | `last-page` |
| the-held-rest | `handout-attendance-order.png` | `attendance-order` |
| the-long-lullaby | `handout-order-book.png` | `chandlery-order-book` |
| the-long-lullaby | `handout-invitation.png` | `grandmothers-invitation` |
| the-long-lullaby | `handout-cradle-book.png` | `cradle-book` |
| the-long-lullaby | `handout-bohdanka-slate.png` | `bohdankas-slate` |
| the-long-lullaby | `handout-audit-sheet.png` | `vlceks-audit-sheet` |
| the-low-dark | `handout-tide-table.png` | `handout-tide-table` |
| the-low-dark | `handout-tally-slip.png` | `handout-tally-slip` |
| the-low-dark | `handout-orozco-map.png` | `handout-orozco-map` |
| the-low-dark | `handout-dirge-sheet.png` | `handout-choir-dirge` |
| the-singing-seal | `handout-llewellyn-letter.png` | `llewellyn-letter` |
| the-singing-seal | `handout-company-notice.png` | `company-notice` |
| the-singing-seal | `handout-warden-charge.png` | `wardens-charge` |
| the-singing-seal | `handout-rhodri-journal.png` | `rhodri-venns-journal` |
| the-singing-seal | `handout-hymnbook.png` | `ceridwens-hymnbook` |
| the-singing-seal | `handout-ledger.png` | `prys-ledger` |
| the-sown-field | `handout-curse-tablets.png` | `handout-curse-tablets` |
| the-sown-field | `handout-spy-tablet.png` | `handout-spy-tablet` |
| the-sown-field | `handout-oath-scroll.png` | `handout-truce-oath` |
| the-sown-field | `handout-epitaph.png` | `handout-founders-epitaph` |
| the-sown-sea | `handout-oar-rubbing.png` | `handout-steering-oars-blade` |
| the-sown-sea | `handout-makers-mark.png` | `handout-makers-mark` |
| the-sown-sea | `handout-founders-carving.png` | `handout-founders-carving` |
| the-sown-sea | `handout-cage-words.png` | `handout-cages-words` |
| the-sown-sea | `handout-agelaos-chart.png` | `handout-agelaos-chart` |
| the-thirteenth-note | `handout-receipt.png` | `curators-receipt` |
| the-thirteenth-note | `handout-pinning-order.png` | `pinning-order` |
| the-thirteenth-note | `handout-engine-printout.png` | `engines-printout` |
| the-thirteenth-note | `handout-chart-page.png` | `star-chart-last-page` |
| twelve-bells | `handout-tomik-drawing.png` | `tomiks-drawing` |
| twelve-bells | `handout-ledger-page.png` | `the-ledger-page` |
| twelve-bells | `handout-headstone.png` | `your-headstone` |
| weeping-mortar | `handout-chalked-vein.png` | `handout-chalked-vein` |
| weeping-mortar | `handout-work-order.png` | `handout-work-order` |
| weeping-mortar | `handout-stamped-brick.png` | `handout-stamped-brick` |
| weeping-mortar | `handout-founding-tablet.png` | `handout-founding-words` |

Known doubts: the `twelve-bells` art brief in the content repository says `handout-tomik-drawing.png` does not match the handout text, and that the book headstone has no claw marks (so it can only fit `your-headstone`). `noon-tithe` has one `handout-letter.png` and two letter handouts.
