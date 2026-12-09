# Changes

A running log of what changed in this project and why it mattered. Newest first.
Paired with [decisions.md](decisions.md), which records the reasoning behind the
choices rather than the edits themselves.

---

## 2026-09-02 — Auth settles when there is no backend

Found by checking the deployment rather than the tests: every page load of
production threw `Missing required environment variable VITE_SUPABASE_URL` as an
uncaught promise rejection. `AuthProvider` called `getSupabase()` on mount, the
env module throws in production builds when the variable is unset, and the
`.then()` chain had no `.catch()`.

The console noise was the symptom. `setLoading(false)` lived inside that same
chain, so `auth.loading` stayed `true` for the life of the page — invisible
today, because `/example` is the sandbox and `ProtectedRoute` is not wired to a
route yet, and a trap for the moment either of those changes.

- `env.supabaseReady` answers whether the configuration is there without
  throwing. The getters still throw when actually read, so a misconfigured
  deploy cannot quietly look healthy.
- `AuthProvider` starts settled when there is no backend, catches a failure when
  there is one, and carries `configured` and `error` so a screen can explain
  itself. `signIn`, `signUp` and `signOut` reject with what is actually wrong
  rather than an env error from three layers down.
- `DashboardPage` no longer falls through to the sandbox when a real workspace
  has no source. It says there is nothing to open and offers the demo, because
  showing seeded conversations on a screen meant to show a real inbox is a worse
  failure than an empty one.

Seven tests on the provider's failure paths, six of which fail against the code
that shipped, and three on the dashboard's branches.

---

## 2026-09-02 — Phase 3: the screens stop running on a seed

plan.md phase 3: `WorkspaceProvider`'s internals swapped for react-query over a
real data source, with the screens left as they were. The proof asked for was
that the phase 1 Playwright flows still pass, and they do — fifteen of fifteen,
with one spec's waiting changed and nothing about its behaviour.

**The seam** (`src/data/`)

`WorkspaceSource` is the interface the provider talks to, and there are two
implementations of it. `sandbox-source.ts` is the public demo behind `/example`:
in-memory, seeded per visitor from `src/data/seed/`, no account and no network.
`supabase-source.ts` is a real workspace: reads straight from Postgres as the
signed-in user, so row-level security does the scoping; writes that only move a
row go the same way; replies go through the service's one reply endpoint, which
is the only thing holding the channel credentials.

`map.ts` turns database rows into the view model the screens were built against.
Nothing in it decides an SLA target — it reads `awaiting_since`, `due_at`,
`satisfied_at` and `breached_at` and reports what they say. The one judgement is
cosmetic: a warning is the last quarter of the target, never less than the final
minute.

**The provider** (`src/state/WorkspaceProvider.tsx`)

Same exported surface, different machinery. Every action writes through the
source and patches the cache first, so the inbox still answers at keyboard speed
over a network, and rolls back with the server's own message when a write is
refused — which is what a viewer trying to assign actually gets from RLS.
`CURRENT_AGENT = 'Alex A.'` is gone: "assign to me" now means the signed-in
user, taken from their membership's `display_name`, and the sandbox keeps the
demo's own name. Realtime is wired where the source has it: `postgres_changes`
on conversations, messages and `sla_state`, filtered to the workspace, invalidating
the inbox query.

**Two schema additions**

- `conversations.awaiting_since` (`20260902000100_awaiting_since.sql`): when the
  customer started waiting, maintained by the message trigger — set by the oldest
  unanswered inbound, cleared by an agent's reply, untouched by a rule event. The
  queue's "longest wait first" is now an indexed `order by` rather than something
  the browser works out from a string.
- `conversation_overview` and `policy_overview` (`20260902000200_views.sql`): one
  query per screen instead of six stitched together in the browser, both declared
  `security_invoker` so the base tables' policies still apply as the caller.

**Loading, empty and error states**

`EmptyState` and `SkeletonLoader` existed and were never used, still styled for
the design this product had before the redesign. Both rewritten to the current
system and wired into the inbox list, the queue table, the thread and the policy
list, with the three states kept distinct: still loading, loaded and genuinely
empty, and failed — a reader can tell which is which. The sidebar now shows no
count at all while the inbox loads, rather than a zero that reads as "nothing is
waiting".

**Honest gaps**

- Reports still read demo figures from `src/content/workspace.ts`. No query
  computes those aggregates yet and plan.md leaves them to a later phase.
- A policy's conditions are edited as prose on the Settings screen, and nothing
  parses prose back into the jsonb the server matches on, so a real workspace
  saves names and targets and keeps its conditions. The targets are the part that
  matters today, and they round-trip through `parseTarget`.
- The customer record has no order detail against real data: there is no orders
  table, because order history belongs to whatever commerce system a workspace
  runs and nothing has connected one.
- `/example` resets on reload. It is a demo, and a shared mutable one would be
  worse.

**Tests** — 149 client (up from 68: the mapper, the provider's optimistic paths
and rollbacks, the Supabase source against a fake client, and the sandbox/real
source selection), 108 database (up from 97: the queue clock and the views'
tenancy), 82 server unchanged, 15 e2e. `src/data/**` carries its own coverage
floor at 90/85/90/90.

The client suite also had to be told that the screens are asynchronous now:
tests wait for the first row instead of asserting against the first paint, and
the runner is capped at two workers because four cores could not start more
without timing out.

---

## 2026-09-01 — Phase 2: the data model and the service behind it

The whole of plan.md phase 2 except the parts that need a hosted Supabase project
or Meta credentials. The screens are untouched — they still run on the in-memory
seed, which is phase 3's job to change.

**The schema** (`supabase/migrations/`)

- Twelve tables, every tenant-owned one carrying `workspace_id`: workspaces,
  memberships, channels, customers, policies, conversations, messages,
  rule_events, sla_state, business_hours, saved_replies, audit_log.
- Cross-workspace references are impossible by construction rather than by
  convention: children reference `(workspace_id, id)`, so a conversation cannot
  point at a customer in another tenant even when the service role asks. The one
  reference that cannot work that way — an assignee, which points at
  `auth.users` — is checked by trigger instead.
- Triggers maintain what a message means for a conversation: `first_inbound_at`,
  `first_response_at`, `last_message_at`, and stopping the first-response clock
  the moment an agent replies rather than at the worker's next sweep.

**Row-level security** (`20260901000300_rls.sql`)

anon reads nothing at all. A member reads only their own workspace. Roles are a
ladder — viewer, agent, admin, owner — and an admin can neither mint nor remove
an owner. `sla_state` and `rule_events` are readable and never writable from a
browser, which is what "the SLA clock is server-side" has to mean in practice. A
message may only be inserted with `direction = 'outbound'` and
`sender_id = auth.uid()`, and cannot be edited or deleted by anyone afterwards.

**97 database tests** run the migrations into PGlite — Postgres 18 compiled to
WebAssembly — and then attack them: every table asked "can workspace A see
workspace B?" in both directions, the role ladder exercised rule by rule, and a
guard that fails if any future table arrives without RLS or without a policy.
This is the phase's exit criterion from plan.md, met without Docker or a hosted
project, and it runs in CI on every pull request.

**The Node service** (`server/`)

- Meta webhook receiver: signature verified against the raw body, delivery
  deduped on `(workspace_id, provider_message_id)`, unknown numbers acknowledged
  and dropped, always 200 once the signature checks out.
- The SLA engine: working-time arithmetic in the workspace's own zone. A
  five-minute target on a message at 19:58 on Friday is due at 08:03 on Monday.
  Both daylight-saving changes are asserted, not assumed.
- The outbound path: the caller's Supabase session verified (HS256 only), then
  their role, then the message written in their name — and only then does it
  reach the provider. A conversation in another workspace answers 404. The
  example workspace refuses to send at all.
- A worker that sweeps every minute: resume woken clocks, pause snoozed ones,
  mark and escalate what is past due. A snooze moves `due_at` on by the working
  time slept, so it buys time without forgiving the target.

**82 service tests**, including plan.md's own verification for this phase: post a
synthetic Meta webhook, assert a conversation, a message and an `sla_state` row
appear with the right `due_at` across a business-hours boundary.

**Auth**

`ProtectedRoute` had `const isAuthenticated = true` in it. It now waits for the
session rather than deciding early (deciding early signs people out on every
refresh), redirects to onboarding when a signed-in user belongs to no workspace,
and gates on role through the same ladder the database enforces. It is not yet
wrapped around a route: the screens it will guard arrive with real data in phase
3, and wrapping `/example` would take the public demo behind a login.

**Bugs found by writing the tests**

- The dedupe index is partial, so `on conflict (workspace_id, provider_message_id)`
  could not infer it — every inbound webhook 500ed until the predicate was
  repeated in the conflict clause.
- One membership-check trigger served three tables by naming `new.assignee_id`;
  plpgsql resolves record fields per table, so it failed on the other two. It
  reads the column through `to_jsonb(new)` now.
- `isOpen` said a workspace with no configured hours was always closed, while
  the two functions beside it treated the same case as always open.
- The first-response clock could be satisfied by an agent-opened thread, where
  no customer had ever waited.

**Verified**
Format, lint, types, 68 client tests with coverage thresholds, 97 database
tests, 82 service tests, build and 15 end-to-end specs, all green.

**Still outstanding for this phase**
Supabase Realtime and the large-export endpoints. Realtime needs a hosted
project to subscribe to, and the exports are not worth building before phase 3
decides what the screens actually ask for.

## 2026-08-31 — Removed the fabricated claims (again)

The remote repository's last commit, from 17 August, was "Remove the fabricated
testimonials, metrics and speed claim" — it deleted `Stats.jsx` and
`Testimonials.jsx` outright. Rebuilding from the design mockups put that class of
content straight back, because the mockups carry invented figures. Stripped again
at the owner's direction.

**Removed**

- The landing page's numbers strip (`3m 41s` median first response, `2` channels,
  `4 min` to first message) and the named customer testimonial attributed to
  "Dami Aluko · Operations, Northfield Supply Co.".
- The About page's outcome grid (`8 min`, `96%`, `3x`, `< 2 wks payback`).
- A blog excerpt citing "1.2M conversations", and two quantified outcomes in the
  founding story that could not be evidenced either.

**Kept**
The demo workspace data behind `/example` — the Reports figures, the queue and the
SLA policies. Those are sample data inside a demo, not claims made to a visitor,
and the design depends on them to tell a coherent story.

The landing page is now hero, what-it-does and pricing.

## 2026-08-31 — Phase 1 closed, except the one step that needs a remote

**Added**

- Coverage is a gate, not a script. Thresholds are a ratchet: the global floor
  sits just under today's numbers so coverage cannot regress, while `src/lib`
  (75%+) and `src/state` (65%+) are held higher because that is where behaviour
  lives. Presentational pages sit below the global figure on purpose — Playwright
  walks those. CI runs `npm run coverage` in place of `npm run test`.
- `.nvmrc` pinning Node 22, with both CI jobs reading `node-version-file`, so the
  local and CI versions cannot drift. They had already drifted: this machine runs
  Node 24 while CI pinned 22.
- husky + lint-staged (earlier this session): eslint and prettier run over staged
  files on every commit.
- `env.test.ts`: the production throw and development fallback had never been run.

**Fixed**

- `main.tsx` imported `./App.jsx` after the migration. It resolved only because
  bundler resolution maps `.jsx` onto `.tsx`, so the build stayed green while the
  path named a file that does not exist. Found by a pre-flight sweep for
  Linux-only CI failures; the rest of that sweep was clean.

**Verified**
Format, lint, types, 52 unit tests with coverage thresholds, build, and 15
end-to-end specs all green. The coverage gate was itself tested: an impossible
threshold exits 1, the real ones exit 0.

**Still outstanding**
Phase 1's own exit criterion is "green in CI on a pull request". There is no git
remote, so `ci.yml` has never executed. No `gh` CLI, no token, no SSH key and no
browser session are available to create one, so this needs the repository owner.

## 2026-08-31 — Tests for the two untested pieces that had already hidden bugs

Coverage from the unit suite was 23%. Most of the gap is presentational pages that
the Playwright suite already walks, but three logic-bearing files had no unit tests at
all — including `useSeo`, where a silent `seoDescription`/`description` mismatch had
gone unnoticed until the TypeScript migration.

**Added**

- `src/lib/seo.test.ts` — title composition, creating meta tags versus updating
  existing ones, the description fallback, and a single canonical link across
  re-renders. `seo.ts` goes from 0% to 96%.
- `src/components/Field.test.tsx` — the accessibility contract: label-to-control
  association, `aria-invalid` and `aria-describedby` wiring, error taking precedence
  over hint, unique ids per instance, and the polymorphic input/textarea/select
  branches.

One assertion is worth noting: the required-field marker is verified through the
accessible name rather than the label's text content, which proves the `aria-hidden`
asterisk is excluded from what a screen reader announces.

47 unit tests now, all green, alongside the 15 end-to-end specs.

## 2026-08-31 — Phase 1: TypeScript, tests and CI

The whole of `plan.md` phase 1. Every gate — format, lint, types, unit, e2e, build —
now runs on a pull request.

**TypeScript**

- All 50 files under `src/` migrated; `allowJs` is off, so the compiler checks the
  whole tree. `src/types/index.ts` holds the domain models the Supabase schema will
  have to match. ESLint reads `.ts`/`.tsx` through typescript-eslint.
- Real defects found by strict mode: `WorkspaceProvider` indexed `seedConversations[0]`
  unguarded; `AuthContext` took implicitly-any credentials; `main.tsx` assumed `#root`
  exists; `OnboardingPage` passed `seoDescription` to `useSeo`, which takes
  `description` — that page's meta description had never been set.

**Tests** — 30 unit and component tests (Vitest, Testing Library) and 15 end-to-end
specs (Playwright), covering `waitingSeconds` ordering, `toCsv` escaping, queue
filtering and search, the Modal dialog contract, the settings dirty/save/discard cycle,
signup → onboarding → connect → inbox, Take next, replying, resolving, the reports
range toggle, and a real CSV download whose contents are asserted.

**Bugs the tests found**

- `Modal`'s focus trap filtered candidates on `offsetParent`, a layout property that is
  null without a layout box — the trap could silently do nothing. It now filters on
  `hidden` and `aria-hidden`.
- `InboxView` used `w-full` beside the fixed-width sidebar, pushing the customer record
  off the edge; now `flex-1`.
- The thread header could not fit its actions on one line at 1280px, so **Assign,
  Snooze and Resolve were unclickable** — the customer record sat over them. The header
  wraps now.
- `jsx-a11y` caught the mobile menu closing via a click handler on its `<ul>`, which
  keyboard users never trigger. Each link closes it now.

**Tooling** — Prettier (110 columns, 4-space, single quotes, matching the existing
style), `eslint-plugin-jsx-a11y`, `.github/workflows/ci.yml` (verify + e2e jobs) and
Dependabot. New scripts: `typecheck`, `test`, `test:watch`, `coverage`, `e2e`, `e2e:ui`,
`format`, `format:check`.

**Environment notes** — Vitest runs on the threads pool because the default forks pool
times out here; test setup sets `MotionGlobalConfig.skipAnimations` because
AnimatePresence exits never complete under jsdom. Playwright uses port 5174 so a dev
server on 5173 is untouched.

## 2026-08-31 — Phase 0 foundations, and a plan

Added [plan.md](plan.md): the route from demo to shippable SaaS, agreed as a real
product on Supabase plus a Node service, in TypeScript. Then executed its Phase 0.

**Added**

- `plan.md` — eight phases, verification per phase, sequencing and risks.
- **Version control.** The project was not a git repository at all. Initialised on
  `main` with one commit capturing the current state; `dist/` and `node_modules` are
  correctly ignored, and `.gitattributes` normalises line endings.
- `.env.example` and `src/lib/env.js` — production builds now throw on a missing
  variable instead of silently using `placeholder_key`; development warns once and
  carries on so the demo still runs without a backend.
- `LICENSE` (proprietary placeholder — the copyright holder still needs setting) and
  `CONTRIBUTING.md`.

**Changed**

- `README.md` rewritten from the Vite template: what the product is, how to run it,
  where things live, and an explicit note that the backend does not exist yet.
- `src/lib/supabase.js` and `src/hooks/useConversations.js` read through `env` rather
  than touching `import.meta.env` directly.

**Removed**

- `socket.io-client`, `date-fns`, `autoprefixer`, `postcss` — four dependencies with
  zero imports between them. Tailwind 4's Vite plugin needs no PostCSS config.

**Verified**
Lint and build clean after the dependency removal; the workspace still loads with all
seven conversations and no console errors after the env refactor.

## 2026-08-31 — The product screens actually work

Closed the "action buttons are inert" and "two copies of the queue" items from
[decisions.md](decisions.md).

**Added**

- `src/state/WorkspaceProvider.jsx` and `src/state/workspace-context.js` — one
  workspace state shared by the inbox, queue and sidebar: assign, take next, bulk
  assign, snooze, resolve, reopen, send reply, edit policies, toggle escalation.
- `src/content/conversations.js` — the single conversation list both the inbox and
  the queue read from, replacing `src/components/initialChats.js` and the separate
  `queueRows` copy.
- `src/lib/csv.js` — CSV builder and download used by the queue and reports exports.

**Changed**

- Queue: Take next claims the longest-waiting unassigned conversation and opens it,
  Bulk assign takes everything unassigned, Filter narrows to unassigned, Assign works
  per row, customer names open the thread, Export CSV downloads the visible rows.
  Header counts and load-per-agent bars are computed from live state.
- Inbox: Assign to me / Unassign, Snooze, Resolve and Reopen all work; sending a reply
  appends the message, resets the timer, claims the conversation and updates the queue.
- Sidebar: Inbox, Queue and the four view counts derive from live state instead of
  hardcoded numbers.
- Settings: policies are editable (name, condition, target), Add a policy inserts one,
  Save/Discard are gated on a real dirty check, escalation switches persist.
- Reports: the range toggle switches between 7-day, 30-day and quarter datasets and
  changes the caption; Export CSV downloads the current range.
- Onboarding: Connect marks a channel connected and updates the "1 of 2 connected"
  step note.

**Verified in the browser**
Take next claimed Tomas Berg (31:05, the longest wait) and opened him in the inbox; a
reply moved him to Alex A. at 00:00 / on time; Snooze moved him from "Assigned to me"
to "Snoozed" in the sidebar; a policy target edit showed "Unsaved changes", saved, and
cleared; all three report ranges swap their numbers and captions.

**Still open**

- Team screen has no artboard.
- Onboarding covers step 2 only.
- No mobile layout for the workspace; below 880px it scrolls.
- State is in memory — a reload restores the seed data.

---

## 2026-08-31 — Product screens built to the mockups (1c–1f)

Implemented the four remaining artboards from `OmniSync Mockups.dc.html`.

**Added**

- `src/pages/QueuePage.jsx` — 1c Queue & assignment: one table sorted by longest
  wait, four summary stats, per-row policy/assignee, load-per-agent bars.
- `src/pages/OnboardingPage.jsx` — 1e Onboarding, step 2 of 4: four-step rail and
  the three channel rows (WhatsApp connected, Instagram to connect, Messenger gated).
- `src/content/workspace.js` — all demo data for 1c–1f, copy and numbers taken
  verbatim from the design file.
- Routes `/example/queue` and `/setup`; sidebar Queue entry restored.

**Changed**

- `src/pages/AnalyticsPage.jsx` — replaced the interim version with 1d Reports:
  four metrics, the "Where does the time go?" hour chart, by-channel, agents and
  top subjects.
- `src/pages/SettingsPage.jsx` — replaced the interim version with 1f: three
  policies, "When a target is missed" switches, effect-on-last-30-days panel and
  recent changes.
- `src/pages/SignupPage.jsx` — successful signup now enters `/setup` instead of
  dropping straight into the workspace.
- `src/pages/DashboardPage.jsx` — workspace scrolls horizontally below 880px
  rather than crushing the three-pane layout.

**Fixed**

- Reports hour chart rendered empty: bars used percentage heights inside
  auto-height flex wrappers, so they resolved to zero. Wrappers are now `h-full`.

**Known gaps**

- Team screen has no artboard; it remains an interim design.
- Onboarding is a single screen because only step 2 was drawn.
- Settings tabs other than Targets state that they are not part of the demo.
- Action buttons (Assign, Take next, Export CSV, Edit, Add a policy, Connect) are
  presentation only.

---

## 2026-08-31 — Design import and redesign onto the Industry system

Read `OmniSync Mockups.dc.html`, the Industry stylesheet and `support.js` from the
Claude Design project, and rebuilt the site's visual language against them.

**Added**

- `design/industry-tokens.md` — extracted tokens, artboard inventory, landing copy
  and inbox detail, so the build no longer depends on browser access.
- `src/components/Logo.jsx` — the new mark (two channels resolving into one line)
  and wordmark lockup.
- `src/components/Numbers.jsx`, `WhatItDoes.jsx`, `CustomerQuote.jsx` — landing
  sections from artboard 1g.

**Changed**

- `src/index.css` — whole token system replaced: light ground `#f2f2f3`, ink
  `#1d1f20`, steel-blue accent, Barlow Condensed over Barlow, 2px radii, hairline
  rules. Added `.btn`, `.input`, `.tag`, `.panel`, `.label` and the `.sla` states.
- `index.html` — Barlow fonts, light `theme-color`, new title and description.
- `public/og-image.svg` — redrawn in the new system with the new headline.
- Landing, navbar, footer, auth shell, content pages and modals all migrated off
  the glass/gradient styling.
- Inbox rebuilt as the three-pane 1a layout: `Sidebar.jsx`, `ConversationList.jsx`,
  `ChatWindow.jsx`, `initialChats.js`.
- Product copy dropped its AI framing — "AI-prioritised" is now "Rule fired · VIP +
  delivery keyword", logged in the thread and configured in Settings.

**Removed**

- `GlassCard.jsx`, `GradientButton.jsx`, `BackgroundBlobs.jsx`, `HowItWorks.jsx`,
  `CTA.jsx`, `Features.jsx`, `Testimonials.jsx`, `FAQ.jsx`, `ROICalculator.jsx`,
  and the `testimonials`/`faqs` exports — superseded by the mockup's landing.

**Fixed**

- Declared `color-scheme: only light`, correct for a light-only design.

---

## 2026-08-31 — Marketing site overhaul

**Added**

- Real pages replacing a shared placeholder: `AboutPage`, `BlogPage`, `CareersPage`,
  `ContactPage`, `LegalPage` (privacy/terms/cookies), `NotFoundPage`.
- `src/content/site.js` for page copy; `src/lib/seo.js` for per-route title,
  description and canonical; `ScrollToTop.jsx` for route and hash scrolling.
- Shared primitives replacing duplicated markup: `Modal.jsx` (focus trap, Escape,
  scroll lock, focus restore), `ContactForm.jsx`, `Field.jsx`, `PageShell.jsx`,
  `AuthShell.jsx`.
- Catch-all 404 route; skip link; `prefers-reduced-motion` handling.

**Removed**

- `DocumentPage.jsx` — 241 lines that rendered the same product dump on all seven
  company and legal routes.
- Dead `App.css`, unused `vite.svg` and `react.svg`.

**Fixed**

- Fonts referenced by the design system were never loaded; everything fell back to
  system sans.
- `index.html` title was `client`; no meta description, OG tags or favicon.
- Signup inputs were uncontrolled while `formData` state sat unused — nothing typed
  was captured.
- `AuthProvider` rendered `{!loading && children}`, so a slow Supabase call blanked
  the whole marketing site.
- In-page anchors (`#pricing`) were broken from every non-home page.
- Login's "Continue with Google" used a GitHub icon.
- Buttons nested inside anchors throughout.
- `npm run lint` failed on every file: core ESLint cannot see JSX-only identifiers.

**Performance**

- Entry bundle 199 kB → 135 kB gzip: Supabase lazy-loaded, react-query moved into
  the dashboard chunk, dashboard route split out.
