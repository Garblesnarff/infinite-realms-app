# Phone walk, 2026-12-22 (beta gate #1103, section G; results on #1973)

- Build: production client build of main `b2917604`. All API replies are stubs, so no real account or player data is in the pictures.
- Sizes: 390x844 and 360x740. Also 390x500, the room that an open keyboard leaves.
- Theme: the client has only the dark Table theme. There is no light theme to test.
- Browser: Chromium in a phone-size window. No real phone was used.
- The `after/` folder shows the three fixes on the e2e fixture pages.

Open a size to see its picture. **Bold** = fixed in one of the three fix PRs.

| Screen | Size | Result |
|---|---|---|
| /explore, logged out | [390x844](explore-390x844.jpg) | PASS, but the genre chips are 12 px text |
| /explore, logged out | [360x740](explore-360x740.jpg) | PASS, but the genre chips are 12 px text |
| Campaign page | [390x844](campaign-390x844.jpg) | PASS, but the chips are 12 px and the step line is 13 px text |
| Campaign page | [360x740](campaign-360x740.jpg) | PASS, but the chips are 12 px and the step line is 13 px text |
| Campaign page, hero cards | [390x844](campaign-heroes-390x844.jpg) | Hero card lines (class, quote, HP, AC) are 12 px text |
| Campaign page, hero cards | [360x740](campaign-heroes-360x740.jpg) | Hero card lines are 12 px text |
| Campaign page, hero cards | [390x500](campaign-heroes-390x500.jpg) | Hero card lines are 12 px text; the page scrolls normally |
| Campaign page, Play button (logged out) | [390x844](campaign-play-390x844.jpg) | PASS (the button text wraps to two lines and is whole) |
| Campaign page, Play button (logged out) | [360x740](campaign-play-360x740.jpg) | PASS (the button text wraps to two lines and is whole) |
| Sign-in entry | [390x844](signin-390x844.jpg) | PASS, but one line is 12 px text |
| Sign-in entry | [360x740](signin-360x740.jpg) | PASS, but one line is 12 px text |
| Game screen, story turn | [390x844](game-390x844.jpg) | Place name cut to "Old…"; voice speed buttons 44x32; timeline dots cover the date line; 12 px labels |
| Game screen, story turn | [360x740](game-360x740.jpg) | Place name cut to "O…"; timeline dots cover "Illustrate this scene" and the date; voice speed buttons 44x32 |
| Game screen, story turn | [390x500](game-390x500.jpg) | **Send is cut: it ends at 522 px of 500** |
| Game screen, first visit | [390x844](game-first-time-390x844.jpg) | Same as the story turn; the AI-voice note fits |
| Game screen, first visit | [360x740](game-first-time-360x740.jpg) | Same as the story turn; the AI-voice note fits |
| Table controls menu | [390x844](menu-390x844.jpg) | **Buttons start 3 px outside the left edge** |
| Table controls menu | [360x740](menu-360x740.jpg) | **Left side cut: "de Campaign", "ow Character", "ronicle"** |
| Pending d20 roll | [390x844](roll-d20-390x844.jpg) | PASS (whole roll in view, no scroll) |
| Pending d20 roll | [360x740](roll-d20-360x740.jpg) | PASS (whole roll in view, no scroll) |
| Pending d20 roll | [390x500](roll-d20-390x500.jpg) | PASS (165 to 492 px of 500) |
| Pending d100 roll | [390x844](roll-d100-390x844.jpg) | In view with no scroll; the Roll button text is cut |
| Pending d100 roll | [360x740](roll-d100-360x740.jpg) | In view with no scroll; the Roll button reads "ROLL D10" |
| Open tray, d20 | [390x844](roll-d20-open-390x844.jpg) | Tray is taller than its box: the button row is below the edge until you scroll |
| Open tray, d20 | [360x740](roll-d20-open-360x740.jpg) | Tray is taller than its box: the total and the button row are below the edge until you scroll |
| Open tray, d100 pair | [390x844](roll-d100-open-390x844.jpg) | PASS for the pair (both dice whole, apart and readable); button text cut |
| Open tray, d100 pair | [360x740](roll-d100-open-360x740.jpg) | PASS for the pair (both dice whole, apart and readable); button text cut |
| Journal | [390x844](journal-390x844.jpg) | Opens and scrolls, but the panel is about 245 px high; 12 px headings |
| Journal | [360x740](journal-360x740.jpg) | Panel is about 165 px high: only the title is in view before you scroll |
| Region map | [390x844](region-map-390x844.jpg) | Place names are about 10 px on the map |
| Region map | [360x740](region-map-360x740.jpg) | The lower part of the map is under the chat box until you scroll; small place names |
| Character sheet page | [390x844](sheet-390x844.jpg) | **Tab names lie on top of each other**; top bar controls are under 44 px |
| Character sheet page | [360x740](sheet-360x740.jpg) | **Tab names lie on top of each other**; the Healing field and button are cut on the right (373 px of 360) |
| Character card in the game | [390x844](sheet-in-game-390x844.jpg) | PASS, but the open card leaves the story about 120 px |
| Character card in the game | [360x740](sheet-in-game-360x740.jpg) | PASS, but the open card leaves the story its minimum of 96 px |
| Fight | [390x844](fight-390x844.jpg) | **No DM text in view (story is 96 px)**; the second enemy line is cut in half; "Attack" is wider than its button |
| Fight | [360x740](fight-360x740.jpg) | **Send is off the screen, End turn is cut on the right (371 px of 360)** |
| Fight | [390x500](fight-390x500.jpg) | **The actions, the chat box and Send are all off the screen** |
| Fight, "Open full map" | [390x844](fight-map-390x844.jpg) | The board opens in a strip of about 150 px; almost no squares are in view |
| Fight, "Open full map" | [360x740](fight-map-360x740.jpg) | The board opens in a strip of about 150 px; almost no squares are in view |
| End session dialog | [390x844](end-session-390x844.jpg) | PASS (fits, closes) |
| End session dialog | [360x740](end-session-360x740.jpg) | PASS (fits, closes) |
| Fallen | [390x844](fallen-390x844.jpg) | PASS, but the campaign name is 12 px text |
| Fallen | [360x740](fallen-360x740.jpg) | PASS, but the campaign name is 12 px text |
| End of story | [390x844](ending-390x844.jpg) | PASS, but the campaign name is 12 px text |
| End of story | [360x740](ending-360x740.jpg) | PASS; "Read the full story" starts under the pinned button and scrolls into view |
| My games | [390x844](my-games-390x844.jpg) | Intro text lies on the "Infinite Realms" art lettering; top bar controls are under 44 px (settings 16x16) |
| My games | [360x740](my-games-360x740.jpg) | Same as 390 |
| My games, a campaign card | [390x844](my-games-list-390x844.jpg) | Play and Enter cover the card's bottom line; "Campaign" label is 10 px |
| My games, a campaign card | [360x740](my-games-list-360x740.jpg) | Same as 390 |
| Account | [390x844](account-390x844.jpg) | Top bar controls are under 44 px (settings 16x16, Upgrade 104x32) |
| Account | [360x740](account-360x740.jpg) | "Upgrade to Legend" is wider than the screen (-9 to 369 px of 360); top bar as at 390 |
| Pricing | [390x844](pricing-390x844.jpg) | PASS |
| Pricing | [360x740](pricing-360x740.jpg) | PASS |
