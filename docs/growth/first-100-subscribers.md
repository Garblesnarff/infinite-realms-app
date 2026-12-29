# First 100 paying subscribers: lifecycle audit, growth system and 30-day plan

Written 2026-12-08 for Rob and the strategist. Status: proposal. Nothing here changes the beta launch gate (#1103), a worker queue, or production.

## 1. Bottom line

1. **We cannot see the funnel today.** No code records where a player came from. No record shows when a player paid or cancelled, or why. Nothing records a return visit. GA4 is optional, and nobody has confirmed that it runs on production.
2. **Existing tables already answer most first questions.** `scripts/growth/founder-funnel.sql` (in this PR) is a read-only report. It shows signup → first turn → completed story → return → Legend from tables that exist now. It needs no deploy and no migration.
3. **The most important open question is the free cap.** Free is 15 story turns a day (`server-bun/src/services/ai-usage-service.ts:154-160`). If a one-shot needs more than 15 turns, every free player stops in the middle of the story. That is either the best upgrade moment or the main reason players leave. Section 3 of the report measures it.
4. **100 paying players in 30 days is not realistic without paid traffic.** If 3–5% of signups pay (an assumption, see §6), 100 payers need 2,000–3,300 signups. A realistic 30-day goal is **15–25 payers plus measured funnel rates**. With those rates, 100 is a day-60 to day-90 target.
5. **Five instrumentation proposals (P2–P6) are ready for review.** Each is small and can ship alone after launch. One (P5, cancel reasons) is a Stripe Dashboard setting with no code.

## 2. Evidence read

| Source | What it gave |
|---|---|
| Repo at `origin/main` `cd88671` (0.63.1) | All code facts below, with file:line |
| #1103 launch gate | Open items: F stranger test, Rob's phone check, visual check, #1954 voice (P1), #1930, #1908 |
| #1239 Free vs Legend | Free: premade heroes, every one-shot to its end, chronicle. Legend: custom hero, keep hero, higher limits, premium voice |
| #125 competitor research (10-02) | Competitor prices, community sizes, posting rules |
| Drive: "Infinite Realms GTM, First 10 players" (12-03, Brannoc) | First-cohort plan, hooks, Arcanum RPGs, The Weeping Mortar as the shared adventure |
| Notion research sweeps (10-19 to 10-28) | Competitor watch: Artifice, Auferet, Friends & Fables (dev on hold until 2027) |
| Web search 12-08 | Competitor prices (unverified, sites blocked), RevenueCat benchmarks, Stripe cancel-reason docs |

**Not found:** a document named "Foundry Venture". Drive, Notion and GitHub search gave no match. "Foundry" in Notion is the separate Mac-app project. If the research exists under another name, send the link and this plan will be checked against it.

**Blocked:** this session's network refused infiniterealms.app, fables.gg and revenuecat.com. So every claim about the live site comes from code, not from a live check. Competitor prices are marked unverified.

## 3. Lifecycle audit

Legend is the plan value `pro` in code (`shared/plan-features.ts`).

| Stage | What exists (evidence) | What we can measure now | Gap | Risk to the stranger |
|---|---|---|---|---|
| Discovery | SSR pages `/solo-tabletop-rpg`, `/ai-game-master` (`server-bun/src/routes/landing.tsx:131`, `seo.ts:19`); blog on blog.infiniterealms.app; Explore is SPA (`src/App.tsx:68,71`) | Nothing first-party | No UTM capture anywhere (no code reads `utm_`). `src/landing-client.ts` events reach GA only if `window.gtag` exists; the SSR pages load the `index.html` entry assets too (`landing.tsx:51,134`), so whether GA runs there is unverified | We cannot say which channel works |
| Landing | Pricing copy is honest and matches server limits (`src/data/launchPageContent.ts:86-113`). No struck-out price (the #65 concern is stale) | GA4 page views, only if `VITE_GA_MEASUREMENT_ID` is set in prod (unverified) | "D&D rules" in the Free card (`launchPageContent.ts:99`). #125 advises "5E compatible", not the trademark | Copy items are in #1926 |
| Registration | WorkOS; `users` row on first verified sign-in (`server-bun/src/routes/v1/auth.ts:362-385`); `returnTo` keeps the query string (`AuthPage.tsx:19`, `CallbackPage.tsx:39-46`) | Signups per day (`users.created_at`) | No source column. Unverified emails get no row and are invisible (`auth.ts:362`) | Unknown drop between "clicked sign in" and "row exists" |
| First play | Premade start, `game_sessions`, `dialogue_history` with server clock `created_at` | Started, first turn, time to first turn (report §1) | No explicit event, but derivable | — |
| Conversion | Checkout `billing.ts:232`; webhook `billing.ts:437` sets `users.plan`, `subscription_status`; Legend gate `LegendGateCard.tsx`; 402 on quota (`rest-client.ts:476`) | Who is Legend **now** | No `paid_at`; `checkout_completed` fires client-side on redirect, before the webhook (`use-account-billing.ts:83`); 402 and `LEGEND_REQUIRED` hits are not counted | We cannot see time-to-pay or which wall triggered it |
| Completion | One status, `game_sessions.status = 'completed'`, for story ending, manual end and death (`session-service.ts:355`); story endings also write an engine line (`story-ending.ts:20`) | Completed sessions, turns per completed session (report §3) | "Ended the story" and "died" are not separated in SQL | — |
| Chronicle / share | Public share page `server-bun/src/views/chronicle/share.tsx`; auto-chronicle only when `planHasPaidFeatures` (`server-bun/src/routes/v1/sessions.ts:507`) | Share rows (`share_enabled`) | Share CTA goes to the home page with no source tag and says "Create a character, choose your campaign" (`share.tsx:330-333`), against the premade-first path. Free players get no auto-chronicle, which differs from #1239 | The only built-in viral loop is off for free players and unmeasured |
| Return | Nothing | Play days per user from `dialogue_history` (report §1) | No `last_seen`; no lifecycle email (only the waitlist mail, `email-service.ts:15-31`, Resend) | Nothing brings a free player back |
| Cancellation | Stripe portal (`billing.ts:390-424`); `customer.subscription.deleted` sets plan free (`billing.ts:603-637`), logs `ANALYTICS_CHURN` | Count of `canceled` now | No `canceled_at`, no reason | We will not learn why people leave |
| Analytics | `analytics.track` → gtag/posthog (`src/services/analytics.ts:40-59`); 9 events, listed in §5.4; no PostHog is installed; `users.ab_variant` column exists and nothing writes it | — | Client-only, third-party only, unverified in prod | — |
| Privacy | Cookies page says GA4 "does not ask for your consent first" and sends the IP to Google (`src/pages/legal/CookiesPage.tsx:21-25`); Terms 18+ | — | No consent UI | Legal exposure for EU/UK visitors if GA4 is on. Rob's decision (§5.6) |

## 4. Market

### 4.1 Competitors

Prices from #125 (10-02) and a 12-08 web search. The live sites were blocked, so all prices are **unverified**.

| Product | Price | Free tier | Their strength | Their weakness (per reviews) |
|---|---|---|---|---|
| AI Dungeon | $9.99–$49.99 tiers | Yes | Biggest brand, freedom | No real dice, forgets characters |
| Friends & Fables | $19.95 / $29.95 / $39.95 | 25 turns/day | Real 5e combat, Discord roots (~10.7k Discord members) | Moving to a web tabletop; dev on hold until 2027 (Notion 10-28); combat costs extra credits |
| Everweave | $5.99–$54.99 for message packs | ~60 messages/month | 6.4k App Store ratings | Trustpilot 2.8: paywall, forgets context, double charges |
| AI Realm | Up to $14.99 | Refilling allowance | Claims 766k campaigns, 22k Discord | Competitor-written review only |
| Hidden Door | Invite beta | 5 worlds | Licensed worlds | Not 5e |
| Artifice, Rulemage, Lore & Legends Maker | Unknown | — | Pitch rules separate from narration (same claim as ours) | — |

**Position:** Legend at $15 is mid-field. Our claim that "dice are computed, not narrated" is no longer unique (Rulemage, Artifice). Show it, do not claim it: one real failed roll and what it changed, in a named adventure, with an ending. Memory loss is the top complaint across the field, so the chronicle and "characters who remember" are the proof to show.

### 4.2 Audiences, ranked by evidence

1. **Players already trying solo D&D with AI** (ChatGPT, Everweave, F&F). Evidence: r/DnDwithAI and r/dndai threads (Brannoc doc); competitor review complaints. Highest intent, smallest pool.
2. **Solo RPG players** (r/Solo_Roleplaying ~85k, r/solorpgplay ~25k per #125). They want real checks without long prep. Some are hostile to AI. Lead with the rules engine and disclose the AI.
3. **Adults whose group fell apart** ("D&D night fell through"). Large, but no data on size. Use as the wider hook later, not as the first filter.
4. **New players afraid of rules**, and **DMs who never get to play**. Hypotheses only. No evidence found.

Do not target minors. Terms are 18+.

## 5. Growth experimentation system

### 5.1 North star and funnel

- **North star:** active Legend subscribers (count, and `15 × count` as estimated MRR).
- **Leading metric:** players who reach a story ending within 7 days of signup.

| Step | Definition | Source today | Target to learn by day 30 |
|---|---|---|---|
| Visit | A landing or Explore page view with a source | none (P3) | — |
| Signup | `users` row | `users.created_at` | — |
| Activated | First player turn within 24 h | `dialogue_history` | ≥ 60% of signups |
| Story ending | Session completed within 7 days | `game_sessions.status` | ≥ 30% of activated |
| Return | Player turns on 2+ UTC days within 14 days | `dialogue_history` | ≥ 35% of activated |
| Legend | `plan='pro'` and `active` | `users` | 3–5% of signups (assumption) |
| Retained Legend | Still active after first renewal | none (P2) | ≥ 70% month 1 |

Targets are starting guesses for decisions, not forecasts. Ten players is a learning sample.

### 5.2 Event dictionary

Rule: derive from existing rows first. Add a new event only when no row can answer the question. Every event is first-party, written by the server, with the server clock.

| Event | Trigger | Source | Properties (allow-list) | Status |
|---|---|---|---|---|
| `landing_viewed` | First view of a public page in a browser | Client → server (P3) | path, utm_source/medium/campaign, referrer host | New |
| `signup_completed` | `users` insert | Derived | first-touch fields (P3) | Derivable + P3 |
| `session_started` | `game_sessions` insert | Derived | campaign slug, premade yes/no | Derivable |
| `first_turn` | First `speaker_type='player'` row | Derived | minutes since signup | Derivable |
| `story_completed` | status → completed | Derived | ending kind: story / fallen / manual | Derivable (kind needs the engine line) |
| `free_cap_reached` | Quota 402 for `llm` on free plan | Server | turns today, session id | New (P4) |
| `legend_gate_shown` | `LEGEND_REQUIRED` 403 | Server | entry point | New (P4) |
| `upgrade_clicked` | Upgrade button | Client (exists, `use-account-billing.ts:164`) | surface | Exists, unverified |
| `checkout_started` | `create-checkout-session` returns a URL | Server | surface | New (P4) |
| `subscription_started` | `checkout.session.completed` webhook | Server | price id | New row (P2) |
| `subscription_canceled` | `customer.subscription.deleted` / `updated` with cancel | Server | Stripe `cancellation_details.feedback`, `reason` | New row (P2 + P5) |
| `payment_failed` | `invoice.payment_failed` | Server | — | New row (P2) |
| `chronicle_shared` | `share_enabled` set true | Derived | — | Derivable |
| `chronicle_share_viewed` | GET `/chronicle/:token` | Server | referrer host | New (P6) |

### 5.3 Hypotheses for the first 30 days

Each one has a metric, a pass line and a decision.

| # | Hypothesis | Metric | Pass line | If it fails |
|---|---|---|---|---|
| H1 | Most free players reach a one-shot ending inside the 15-turn daily cap | Report §3: median and p90 turns per completed session; share over 15 | Median ≤ 15 | Rob decides: lift the cap for the first one-shot, or put the upgrade offer at the cap (it is a conversion moment) |
| H2 | A named adventure link (The Weeping Mortar) activates better than the home page | First turn within 24 h, by first-touch | +15 points vs home page, ≥ 20 signups per arm | Keep the home page; fix the Explore hand-off |
| H3 | AI-tabletop communities bring players who play; Rob's X audience brings builders | Activated and story-ending rate by source (Brannoc's 5 vs 5) | Community ≥ 2× X on ending rate | Keep X for the build story only |
| H4 | Players who reach an ending are the ones who pay | Legend rate: ending vs no ending | Ending group ≥ 3× | Look at the wall (cap, gate) instead of the story |
| H5 | A shared chronicle brings new signups | Signups with `utm_source=chronicle` | ≥ 1 signup per 10 shares | Drop the share loop from the plan |
| H6 | A day-2 "your story is waiting" email brings unfinished players back | Return within 14 days, email vs no email | +10 points | Stop the email |

### 5.4 Acceptance criteria for any experiment

1. Write the hypothesis, metric, pass line, sample size and end date before the change goes live.
2. Under about 200 users per arm, a result is **directional**. Decide on the pass line and on what players say, not on p-values.
3. When numbers allow a split, assign with the existing `users.ab_variant` column (written once at signup). Do not add a new assignment table.
4. Guardrails, checked every week. Stop the test if one breaks:
   - Model cost per activated player (report §1) rises more than 50%.
   - Refunds or disputes go above 1 in 20 payers.
   - Any playtest fail criterion (dead end, fabrication) is traced to the change.
5. Exclude team, QA and playtest accounts (`-v exclude_ids=` on the report).
6. One change per channel at a time. Same clip and copy across channels when the channel is the variable.

Existing client events today: `checkout_completed`, `checkout_canceled`, `checkout_error`, `checkout_redirected`, `upgrade_clicked`, `manage_subscription_clicked` (`use-account-billing.ts`), `campaign_hub_tab_viewed`, `campaign_character_creation_started/completed`, `ai_regenerate_clicked`, plus landing `landing_page_view`, `scroll_depth`, `cta_click`, `faq_expand` (`landing-client.ts`). `character_creation_flow` has no caller.

### 5.5 Founder report

- **When:** every Monday. The Hetzner ops session runs `scripts/growth/founder-funnel.sql` with the team ids excluded and posts the output where Rob reads daily summaries (Slack #last-24). Where it goes is Rob's choice.
- **What:** one screen. Report §1 (weekly funnel), §2 (Legend base, est. MRR), §3 (turns per completed session). Add three lines by hand: hours spent per channel, posts made, what players said.
- **Decision:** each report ends with one decision for the week (§7).

### 5.6 Privacy boundaries

1. Events hold ids, counts and allow-listed fields only. Never message text, character text, email or name.
2. First touch stores the UTM values, the referrer **host** (not the full URL) and the landing path. Nothing else.
3. The funnel runs on first-party server data. It must not depend on GA4.
4. Reports show totals by week. No per-player lists leave the database host.
5. Keep event rows 13 months, then delete.
6. No session replay or third-party pixels.
7. **Rob decides (needs-rob):** GA4 loads without consent today (`CookiesPage.tsx:21-25`). Options: (a) turn GA4 off and rely on first-party data, (b) load it only after consent, (c) keep it as is and accept the EU/UK risk. Recommendation: (a) for launch. The first-party report covers the funnel.
8. Any lifecycle email needs an unsubscribe link and a sending address (CAN-SPAM). Rob decides whether to send any (H6).

## 6. The 100-subscriber math

| Assumption | Low | High | Basis |
|---|---|---|---|
| Visit → signup | 10% | 20% | Assumption; measure with P3 |
| Signup → Legend within 30 days | 3% | 5% | Assumption. RevenueCat: AI apps convert about 2.4% download → paid on mobile (#125); trials of 17–32 days convert best |
| Monthly Legend churn | 10% | 20% | Assumption. RevenueCat 2026 (via ppc.land): AI apps keep 6.1% at 12 months vs 9.5% non-AI |

- 100 payers ≈ 2,000–3,300 signups ≈ 10,000–33,000 visits.
- Organic posts in small communities bring tens to low hundreds of signups each. So 30-day realistic: **15–25 payers**.
- The goal of days 1–30 is to measure the real rates, then fund the channel that wins.

## 7. First 30 days after launch

Day 0 is the day Rob calls launch under #1103. Nothing below starts before that call.

### Before day 0 (does not touch the gate)

Assets:

1. **Play link:** `/explore/weeping-mortar` with source tags per channel, e.g. `?utm_source=reddit&utm_medium=post&utm_campaign=launch_dndwithai`.
2. **30–45 s clip** of one real failed roll and its consequence in The Weeping Mortar (Muse). Captions on. No music with a licence risk.
3. **Three stills:** the fight board, the region map, the end screen. Plus one sample public chronicle page.
4. **Copy:** Brannoc's player hook and founder hook (Drive doc). Discloses "I built this; the Game Master is AI; dice are rolled by code".
5. **Updated starter guide** on the blog (Brannoc doc §3): premade first, no custom-hero steps, no old quota numbers.
6. **Arcanum RPGs submission text** (free editorial, `arcanumrpgs.com/developers/`).
7. **Directory listings:** There's An AI For That, Futurepedia, an itch.io page.
8. **Legend codes:** a Stripe 100%-off coupon for 1 month, for reviewers and creators only.

Engineering, in this order, after the gate is green: P1 (this PR) → P5 (Stripe setting) → P2 → P3 → P4 → P6.

### Week 1 (days 1–7): first cohort, learn activation

- Day 1: r/DnDwithAI post (one gameplay example, disclosure). r/dndai monthly thread. Rob's X founder post, same clip. Arcanum submission.
- Days 2–7: answer every comment within 24 h. Ask each player: "After the first roll, was it clear what changed? Where did you stop?"
- Cost: $0, about 4 h of Rob's time.
- **Day 7 decision:** if fewer than 40% of signups take a first turn within 24 h, stop new traffic and fix the path from link to first turn. Else go on.

### Week 2 (days 8–14): solo players, learn the cap

- r/Solo_Roleplaying and r/solorpgplay, only if the sidebar allows it, and after commenting there first (#125 rule). Lead with rules and the ending, disclose AI.
- Publish the refreshed starter guide. Submit the directories.
- **Day 14 decision (H1):** read report §3. If the median one-shot needs more than 15 turns, Rob decides between a higher cap for the first adventure and an upgrade offer at the cap.

### Week 3 (days 15–21): creators and the share loop

- Send 5–10 small AI-TTRPG or solo-RPG creators a Legend code and the clip. No paid placement, no script. The list must be checked by hand (channel About page, recent AI content). The 12-08 search found no verified candidates.
- itch.io page live.
- If P6 is merged: count chronicle shares and signups from them.
- **Day 21 decision:** rank channels by **players who reach an ending, per hour of effort**. Put the next 2 weeks into the top one. Drop any channel with no activated player.

### Week 4 (days 22–30): scale the winner, test paid

- r/SideProject or Show HN founder story (builder audience, for reach).
- Product Hunt only if day-21 activation is ≥ 50%. Else skip.
- Paid test, only with Rob's line and a cap: **$150** on Reddit ads aimed at solo-RPG and D&D interests, sending to the play link. Reported gaming CPC is $0.20–$0.90 (vendor blogs, unverified), so about 170–750 clicks. Pass line: cost per activated player under $5.
- **Day 30 review:** payers, rates per step, best channel, cost per payer. Set the day 31–90 plan to reach 100.

### Outreach candidates

| Candidate | Why | Status |
|---|---|---|
| Arcanum RPGs | Covers Everweave and Friends & Fables; free editorial submissions | Verified in Brannoc doc |
| r/DnDwithAI, r/dndai (monthly thread) | Active AI-play threads | Read rules before posting |
| r/Solo_Roleplaying (~85k), r/solorpgplay (~25k) | Solo players | Rules not yet read |
| r/SideProject (~857k) | Built for self-promotion | Builders, not players |
| r/AIDungeon | Competitor's home | Comment only, never post |
| There's An AI For That, Futurepedia, itch.io | Directories | Free listing; check paid tiers |
| r/rpg, r/DnD, r/DungeonsAndDragons | Large, hostile to AI or ban promotion | Skip |

## 8. Instrumentation proposals

Each is one PR, reviewable alone. None is needed for the launch gate.

| # | Change | Files | Migration | Test | Size |
|---|---|---|---|---|---|
| **P1** | Read-only founder report | `scripts/growth/founder-funnel.sql` (this PR) | No | Run on fixtures with known answers (PR body) | Done |
| **P2** | `subscription_events` table (user_id, stripe_event_id, type, occurred_at, price_id, cancel_feedback, cancel_reason). Write from the existing webhook branches | `db/schema/usage.ts`, `db/migrations/`, `server-bun/src/routes/v1/billing.ts` | Yes (manual prod apply, record per #1703) | Real-route webhook test with a signed fixture | S |
| **P3** | First touch: client saves UTM, referrer host and landing path on the first public page view (first-party storage, 30 days). After sign-in it posts them once; the server writes `users.first_touch` only when it is null | `src/` landing + Explore, `CallbackPage.tsx`, new route, `db/schema/users.ts` | Yes | AGENTS.md §4: one shared fixture for the wire body, client test and real-route server test | M |
| **P4** | Server events for walls: `free_cap_reached`, `legend_gate_shown`, `checkout_started` into a small `product_events` table (name, user_id, props jsonb allow-list, created_at) | `ai-usage-service.ts` quota denial, `characters.ts:258`, `billing.ts:232` | Yes | Unit tests at each call site | S |
| **P5** | Turn on cancellation reasons in the Stripe customer portal | Stripe Dashboard (Billing → Customer portal → Cancellations) | No | Cancel a test-mode subscription; read `cancellation_details` in the `customer.subscription.updated` event | XS, needs Rob |
| **P6** | Chronicle share CTA: link to that campaign's Explore page with `utm_source=chronicle&utm_medium=share`, and use premade-first copy | `server-bun/src/views/chronicle/share.tsx:288-333` | No | Render test for the href | XS |

Stripe docs for P5: [cancellation page](https://docs.stripe.com/customer-management/cancellation-page), [feedback options](https://docs.stripe.com/api/billing/feedback-option).

Notion already has a task "Instrument Stripe checkout/subscription analytics events in Infinite Realms billing flow". P2 + P4 cover it.

## 9. Product changes, only with a hypothesis

No new game features. Two product questions come from the data:

1. **Free chronicle (H5).** #1239 says Free includes the chronicle. The server makes one only for paid plans (`sessions.ts:507`). Free players therefore never get a page they can share. Rob decides which rule is right. If Free gets it, the share loop can work.
2. **The cap moment (H1).** Wait for report §3 before any change.

## 10. Decisions for Rob

1. GA4 posture for launch: off, consent-gated, or as is (§5.6). Recommendation: off.
2. Turn on Stripe cancel reasons (P5). Recommendation: yes. It is a Dashboard setting.
3. Free chronicle: follow #1239 or the code (§9).
4. Lifecycle email yes or no (H6). Recommendation: one day-2 email, with unsubscribe.
5. Paid test cap in week 4. Recommendation: $150, only if activation ≥ 50%.

## Friction / simplification

- `users` has no `paid_at`, `canceled_at` or source column, so the time-to-pay and source of a payer need P2 and P3 (`db/schema/users.ts:16-45`).
- One status `completed` covers story ending, manual end and death (`session-service.ts:355`). Telling them apart needs the engine line UUID from `story-ending.ts`.
- `game_sessions` has no `user_id`, so every per-user query joins through `characters` or `campaigns`.
- Two analytics modules do the same job: `src/services/analytics.ts` and `src/utils/analytics.ts`, plus a third copy of `trackEvent` in `src/landing-client.ts:106`.
- `users.ab_variant` exists in the schema with no writer.
- The plan rule (#1239) and the chronicle code disagree.
- AGENTS.md §10 names #1855 as the board, but #1855 in this repo is a closed PR.
