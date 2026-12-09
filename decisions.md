# Decisions

Why the project is the way it is. Each entry records the choice, the reasoning, and
what it costs — so a decision can be revisited on its merits rather than rediscovered.
Paired with [changes.md](changes.md), which logs the edits themselves.

Status values: **active**, **superseded**, **revisit**.

---

## 31. `/example` is a real implementation, not a mocked one

**2026-09-02 · active**

The public demo runs on `createSandboxSource()`: an in-memory `WorkspaceSource`
seeded from `src/data/seed/`, built fresh per visit, serving the view model
directly. It satisfies the same interface as the Postgres-backed source, so the
demo exercises the real provider, the real query keys and the real optimistic
updates.

**Why.** The alternative was to point `/example` at a seeded real workspace,
which would mean a hosted project, a session for every anonymous visitor, and a
public database that strangers can write to. The demo is a sales surface: it has
to load with no account, survive being poked at, and show the exact figures the
design specified. Keeping it as a source rather than a special case in the
provider also means the screens have no demo branch in them at all.

**Cost.** Two implementations of one interface, and a seed that can drift from
what the schema would actually produce. The mapper tests pin the real shape and
the e2e flows pin the demo's, which is the best available substitute for one
code path. Reload resets the demo: deliberate, but it will surprise someone.

## 30. The browser never computes an SLA target, only reads one

**2026-09-02 · active**

`src/data/map.ts` derives every SLA pill and every wait time from columns the
server owns: `conversations.awaiting_since` and `sla_state.due_at`,
`satisfied_at`, `breached_at`. The only judgement it makes is cosmetic — how
near a due time counts as a warning, which is the last quarter of the target and
never less than the final minute.

**Why.** plan.md's first constraint is that the clock is server-side, and a
browser that recomputes it will disagree with it: a different clock, a different
time zone, no idea when the workspace is closed. Reading `due_at` means an
agent's screen and the escalation that fires behind it are the same statement.
The one exception is that the pill shows a breach as soon as `due_at` has passed,
without waiting for the worker's sweep to stamp `breached_at` — later than the
truth would be worse than early.

**Cost.** A clock rendered from a timestamp does not tick on its own; it moves
when the query refetches. Nobody has asked for a live countdown yet, and when
they do it is a `setInterval` over the same `due_at`, not a second source of
truth.

## 29. The queue's wait time is a column, not a derivation

**2026-09-02 · active**

`conversations.awaiting_since` is set by the trigger that handles every message:
the oldest inbound message with no reply after it sets it, an agent's reply
clears it, a rule event leaves it alone.

**Why.** "Sorted by who has waited longest" is the product, and the existing
timestamps could not answer it. `first_inbound_at` stops being true the moment a
thread is answered and the customer writes again; `last_message_at` moves when
we reply, which would reward ignoring people. Both would have forced the sort
into the browser, over whatever subset of rows it happened to have. A column
means the database does the ordering, with an index for it.

**Cost.** One more piece of state the trigger has to keep right, which is why
there are four tests on it, including the answered-then-asked-again case that
the old timestamps got wrong.

## 28. The screens read through views, with security_invoker

**2026-09-02 · active**

`conversation_overview` and `policy_overview` assemble what a screen needs — the
conversation, its customer, channel and policy, its first-response clock, its
last message, how many previous conversations that customer has had — in one
query, declared `with (security_invoker = true)`.

**Why.** The alternative is six REST reads stitched together in the browser, which
is slower and puts the tenancy rules somewhere they can be got wrong. The flag is
the whole point: a view without it runs with its owner's rights, silently
bypassing every policy underneath and handing one workspace's member the lot.
`supabase/tests/tenancy.test.ts` asserts the option is present on both views,
reads them as a member of each workspace, and refuses them to anon — so the day
someone recreates a view without the flag, the suite fails rather than the
product leaks.

**Cost.** Two more objects to keep in step with the tables beneath them, and a
view cannot be written through, so the writes go to the tables directly.

## 27. The provider changed its internals, not its surface

**2026-09-02 · active**

`WorkspaceProvider` now holds react-query queries and mutations over a
`WorkspaceSource` instead of `useState` over a seed. `assign`, `snooze`,
`resolve`, `reopen`, `sendReply`, `savePolicies` and `toggleMissedAction` keep
the names and signatures the screens were built against; every one of them
applies its change to the cache first and rolls it back with a message if the
write is refused.

**Why.** plan.md's rule for this phase was that the screens must not change when
the data becomes real, and the test of it was that the phase 1 Playwright flows
still pass. Optimistic updates are not a flourish here: the inbox is a
keyboard-speed screen, and an agent who waits for a round trip before seeing a
conversation assigned will stop using the queue. Rolling back matters more — a
screen that keeps showing a reply the server refused is lying about having
messaged a customer.

**Cost.** Every action is now two statements of truth that have to agree: the
optimistic patch in the provider and the write in the source. They are tested
together (`WorkspaceProvider.test.tsx` holds a write open, refuses another, and
checks what the screen says in each case), but they can still drift.

## 26. The tenancy tests run against Postgres in WebAssembly

**2026-09-01 · active**

`supabase/tests` boots PGlite — Postgres 18 compiled to WASM — applies the real
migrations, and exercises the policies as `anon`, `authenticated` and
`service_role` with `request.jwt.claims` set exactly as PostgREST sets it.

**Why.** plan.md calls an RLS mistake a breach rather than a bug, so the rules
had to be executed, not reviewed. The conventional route is Docker plus the
Supabase CLI and pgTAP; neither this machine nor CI has Docker, and a suite that
cannot run is a suite nobody trusts. PGlite is real Postgres, so `set local
role`, `security definer` and policy evaluation behave as they do in production,
and the 97 tests run on every pull request in about thirty seconds.

**Cost.** It is not the same binary Supabase runs, and `supabase/tests/bootstrap.sql`
has to stand in for the managed `auth` schema — a divergence that could drift.
The bootstrap is deliberately minimal for that reason. A pgTAP run against a real
project is still worth adding once one exists.

---

## 25. Cross-workspace references are impossible, not merely forbidden

**2026-09-01 · active**

Child tables reference `(workspace_id, id)` rather than `id`, backed by a
composite unique constraint on each parent. A trigger makes `workspace_id`
immutable.

**Why.** RLS decides what a query may read; it does not stop a row being stitched
to another tenant's row by a writer that bypasses RLS — which the Node service
does, by design, with `BYPASSRLS`. The composite key means the database itself
refuses, whoever is asking. The tests prove it by trying it as the service role.

**Cost.** Wider foreign keys and an extra unique index per parent, and
`on delete set null` needs a column list so it does not try to null a
`workspace_id`. Both are cheap next to the class of bug removed.

---

## 24. The SLA clock is two clocks, and pausing moves the target

**2026-09-01 · active**

`sla_state` holds one row per `(conversation, kind)` — `first_response` and
`resolution` — rather than one `due_at` per conversation. A snooze sets
`paused_at`; resuming shifts `due_at` by the working time that passed.

**Why.** plan.md's sketch had a single `due_at`, but a thread can miss first
response and still resolve on time, and the Reports screen already shows the two
separately. On pausing: banking elapsed seconds means two fields that must agree,
and they eventually will not. Shifting the target needs only `paused_at`, and it
says the right thing — a snooze buys the team time on the wall clock without
quietly forgiving the target.

**Cost.** Two rows per conversation, and a policy that sets only one target
leaves the other clock absent rather than empty. Reads have to say which clock
they mean.

---

## 23. The service is a separate npm package, not a workspace

**2026-09-01 · active**

`server/` has its own `package.json`, lockfile and `node_modules`. The repository
root is still the client.

**Why.** The honest structure for two deployables is npm workspaces with the
client moved into `client/`, but that move would touch the Vercel build, the
Playwright config, every path in the Vite config and the whole CI file — churn
with no benefit today. A standalone package keeps Fastify and `pg` out of the
client's dependency graph and off the Vercel build entirely.

**Cost.** Two `npm ci` runs in CI, two lockfiles to keep patched, and no shared
types between client and server — the two `atLeast` role ladders are duplicated
on purpose, each tested. Revisit when the client moves into its own directory.

---

## 22. FORCE ROW LEVEL SECURITY is deliberately not used

**2026-09-01 · active**

Tables are `enable row level security`, not `force`.

**Why.** FORCE subjects the table owner to the policies too, and the owner is
what runs the `security definer` helpers and the bookkeeping triggers.
`app.is_member` reads `memberships`, so under FORCE it would evaluate the
`memberships` policy, which calls `app.is_member` — straight recursion. Worse,
the trigger that stops a first-response clock updates `sla_state`, which has no
update policy at all: under FORCE it would silently update zero rows rather than
fail. Clients never connect as the owner; PostgREST connects as `anon` or
`authenticated`, and both are fully constrained.

**Cost.** A future direct connection as the owning role would bypass the
policies. The tenancy suite asserts the roles that actually serve traffic.

---

## 21. Nothing reaches a customer without an agent, enforced three times

**2026-09-01 · active**

The product's core promise is written as a database rule (a browser may insert
only `direction = 'outbound'` with `sender_id = auth.uid()`), as a service guard
(session verified, role checked, sender set from the token — never from the
request body), and as UI copy.

**Why.** It is the claim the whole product rests on, and copy enforces nothing.
The database rule holds even if the service is compromised; the service guard
holds for the paths RLS cannot see, such as talking to Meta at all. Inbound
messages are the mirror image: only `service_role` can write them, so an agent
cannot fabricate what a customer said.

**Cost.** The reply path costs a round-trip through the service instead of a
direct Supabase insert, and the two role ladders have to stay in step. Both are
tested.

---

## 20. No performance claim the product cannot evidence

**2026-08-31 · active · user decision**

Marketing surfaces carry no metrics, testimonials or outcome figures. Sample data
inside the `/example` demo is fine; a number presented to a visitor as fact is not.

**Why.** The owner had already made this call once, in August, deleting `Stats.jsx`
and `Testimonials.jsx`. Rebuilding from the mockups reintroduced the same content
because the design file carries invented figures — a named customer, a median
response time, a compliance percentage — for a product with no customers and no
backend. It also sat badly against the design's own stance elsewhere, which strips
AI framing and states plainly that nothing sends without an agent.

**Cost.** The landing page loses its proof section, and the design's intended
rhythm with it. Real numbers can go back the moment there are any.

---

## 19. Coverage thresholds are a ratchet, not a target

**2026-08-31 · active**

Global floors sit just under current coverage; `src/lib` and `src/state` are held
far higher. Presentational pages are deliberately allowed to sit below the global
number.

**Why.** A round aspirational number (80%) would fail on day one and be switched
off within a week. A floor under today's figure cannot be met by accident and
cannot regress, and it can be raised whenever a slice of coverage lands. The
logic layers get a real bar because that is where behaviour lives; pages are
covered by Playwright, and chasing unit coverage on them would mean testing JSX
against itself.

**Cost.** The global number looks unimpressive out of context. Raise the floors
as coverage climbs, or they stop meaning anything.

---

## 18. Focusability is judged semantically, not by layout

**2026-08-31 · active**

`Modal`'s focus trap filters candidates on `hidden` and `aria-hidden` rather than
`offsetParent !== null`.

**Why.** `offsetParent` is a layout property: null for any element without a layout
box, and null inside a fixed-position container in some engines. When the filter
emptied the list the trap silently did nothing and Tab escaped the dialog. The
semantic check behaves identically in jsdom and in browsers, which is also what
made it testable.

**Cost.** An element hidden purely by CSS would now be counted. Browsers skip such
elements natively, so the practical risk is small.

---

## 17. Tests are a gate, not a suggestion

**2026-08-31 · active**

`npm run build` runs `tsc --noEmit` first, and CI runs format, lint, types, unit,
build and e2e on every pull request.

**Why.** The suite has already paid for itself: within one session it found a dead
focus trap, three unclickable buttons at 1280px, and a meta description that had
never been set. None of those were visible by looking at the screen.

**Cost.** CI minutes, and a slower local build. Both are cheaper than the defects.

---

## 16. Environment variables fail fast in production

**2026-08-31 · active**

`src/lib/env.js` throws on a missing variable in production builds, warns once and
uses a demo fallback in development.

**Why.** The previous `import.meta.env.VITE_SUPABASE_ANON_KEY || 'placeholder_key'`
meant a misconfigured deploy looked healthy until the first request failed, with an
error that pointed at Supabase rather than at the missing config. Failing at startup
names the actual problem.

**Cost.** A production build now needs real values present, including for previews.

---

## 15. The product is headed for real release, on Supabase plus a Node service

**2026-08-31 · active · user decision**

Chosen over a portfolio-grade front end or an investor demo. TypeScript migration is
in scope; the backend is Supabase Postgres with a separate Node service for webhooks
and the SLA engine. Recorded in full in [plan.md](plan.md).

**Why.** The project owner's call. It sets the bar for everything else: multi-tenant
isolation, an authoritative server-side clock, and Meta platform review.

**Cost.** Months rather than weeks, and the critical path runs through Meta app
review, which is outside our control. The licence was therefore set to proprietary
rather than MIT — an open-source licence is hard to walk back.

---

## 14. The workspace has one state, shared by every screen

**2026-08-31 · active**

`WorkspaceProvider` holds the conversations, policies and escalation switches.
The inbox, queue and sidebar all read from it, and `src/content/conversations.js`
is the only conversation list.

**Why.** The queue table and the inbox previously carried separate copies of the
same six people, already diverging in names and subjects. Assigning in one had no
effect on the other, which is exactly the confusion the product exists to remove.
One state also makes the sidebar counts real rather than hardcoded.

**Cost.** State lives in memory, so a reload restores the seed data. Persisting it
means swapping the provider's internals, not the screens.

---

## 13. Demo actions do the real thing locally, and say when they cannot

**2026-08-31 · active**

Assign, Take next, Bulk assign, Filter, Snooze, Resolve, Reopen, reply, policy
editing and both CSV exports all work against local state. The controls that have
no local meaning — Messenger's "Later", the four non-Targets settings tabs — say so
rather than doing nothing.

**Why.** A demo whose buttons are decorative teaches visitors that the product is a
mockup. Local state is enough to show the actual behaviour: claiming the
longest-waiting conversation, watching the sidebar counts move, exporting the queue.

**Cost.** Nothing is written to a server, and the numbers on Reports remain fixed
demo data rather than being computed from the live conversations.

---

## 12. Product screens follow the design's demo data verbatim

**2026-08-31 · active**

The numbers on Queue, Reports and Settings (04:12 longest wait, 94.2% compliance,
the 12:00–14:00 breach window, the three policies) are copied exactly from the
artboards into `src/content/workspace.js` rather than invented or randomised.

**Why.** The design's numbers tell a coherent story — the lunchtime dip explains the
breaches, which explains the VIP policy. Invented data breaks that. Keeping it in one
content module means the screens stay layout-only and the story can be edited in one place.

**Cost.** Data is static. Wiring real APIs means replacing this module, not editing
the screens.

---

## 11. Inbox uses the three-pane layout (1a), not two-pane (1b)

**2026-08-31 · active · user decision**

The design shipped both and asked which to keep.

**Why.** Chosen by the project owner. Queue, thread and customer record are visible
at once, which is the denser and more informative of the two.

**Cost.** Needs a wide display. Below 880px the workspace scrolls horizontally
instead of reflowing; there is no mobile layout in the mockups to build against.

---

## 10. Landing matches the mockup exactly; ROI calculator, FAQ and testimonial grid deleted

**2026-08-31 · active · user decision**

**Why.** Chosen by the project owner over re-adding them. The mockup's landing is
deliberately lean — hero, numbers, four capabilities, one quote, pricing.

**Cost.** Two conversion tools and an SEO surface are gone. The components were
deleted rather than left unused; restoring them means rebuilding in the new system.

---

## 9. AI framing removed from product copy, not just the visuals

**2026-08-31 · active**

"AI-prioritised" became "Rule fired · VIP + delivery keyword", logged in the thread
and configured on the settings screen. The landing says outright that nothing writes
to a customer without an agent pressing send.

**Why.** Carried over from the design's own direction. The feature was always
keyword and VIP rules; describing it as AI oversold it and made the behaviour harder
to predict. Saying what it does is both more honest and more useful.

**Cost.** Loses a marketing term some buyers scan for.

---

## 8. Urgency reads through value, never colour

**2026-08-31 · active**

Breached renders as a solid dark block, warning as a pale tint, on-track as plain
type. The `.sla-*` utilities in `src/index.css` are the single source of this.

**Why.** From the design. A traffic-light palette fails for colour-blind users and
turns into noise when a queue is mostly red. Value survives greyscale and print.

**Cost.** Needs the label text ("Breached") alongside, since hue no longer carries
the meaning on its own.

---

## 7. Light-only theme, declared as such

**2026-08-31 · active**

`color-scheme: only light` in CSS and in the meta tag. No dark variants.

**Why.** The Industry system is a light design; a half-derived dark mode would drift
from it. Declaring the scheme stops browsers from auto-darkening a page that has no
dark palette.

**Note.** This was first added in response to a page rendering black in a test
browser. That turned out to be a Dark Reader extension, not a browser behaviour —
the declaration is still correct, but it was not the fix it appeared to be. Users
running Dark Reader will see an inverted site regardless.

---

## 6. Design assets are extracted to the repo, not fetched on demand

**2026-08-31 · active**

`design/industry-tokens.md` holds the tokens, artboard inventory and copy.

**Why.** Reading the Claude Design project needs either `/design-login` (unavailable
in non-interactive sessions) or a connected Chrome extension. Neither is guaranteed.
Committing the extracted system means the build never blocks on browser access.

**Cost.** The file drifts if the design changes. It names its source project and
file so it can be refreshed.

---

## 5. One `LegalPage` component serves privacy, terms and cookies

**2026-08-31 · active**

Same for `PageShell` (all content pages), `AuthShell` (three auth screens),
`Modal` and `ContactForm` (previously duplicated in CTA and Pricing).

**Why.** The originals were near-identical copies that had already drifted apart.
One implementation means an accessibility or styling fix lands everywhere at once.

**Cost.** Slightly more indirection when a single page needs to diverge.

---

## 4. Supabase is lazy-loaded; react-query lives in the dashboard chunk

**2026-08-31 · active**

`src/lib/supabase.js` exports `getSupabase()`, which imports the client on first use.
`QueryClientProvider` moved from `App.jsx` into `DashboardPage.jsx`.

**Why.** Marketing visitors never touch auth or data fetching, but were downloading
both. This took the entry bundle from 199 kB to 135 kB gzip.

**Cost.** Auth methods are async. Real login flows must await the client.

---

## 3. `AuthProvider` never blocks the first paint

**2026-08-31 · active**

It renders `{children}` unconditionally and exposes `loading` through context.

**Why.** It previously rendered `{!loading && children}`, so every marketing page
waited on a Supabase session call — a slow or unreachable backend meant a blank site.

**Cost.** Consumers that need a resolved session must read `loading` themselves.
`ProtectedRoute` will need this when auth becomes real.

---

## 2. `eslint-plugin-react` added for `jsx-uses-vars` only

**2026-08-31 · active**

**Why.** Core ESLint cannot see identifiers used only in JSX, so `no-unused-vars`
flagged every lowercase JSX import — `motion` in particular. Lint failed on every
file in the repo and was therefore being ignored. The plugin's recommended set was
deliberately not enabled, only the one rule.

**Cost.** One more devDependency.

---

## 1. Placeholder and dead code is deleted, not left in place

**2026-08-31 · active**

`DocumentPage.jsx` (one product dump served on seven routes), `App.css`, unused SVG
assets and the superseded landing components were removed rather than kept around.

**Why.** The dump actively misled visitors — About, Careers and Privacy all showed
the same text. Unused files invite accidental reuse and hide what is live.

**Cost.** Recovering deleted work means rewriting it. Retained deliberately:
`ProtectedRoute.jsx`, `EmptyState.jsx`, `SkeletonLoader.jsx` and
`useConversations.js` — currently unused, but scaffolding the product phase needs.

**2026-09-02.** That bet paid off for three of the four. `ProtectedRoute` became
the session gate in phase 2; `EmptyState` and `SkeletonLoader` are wired into
every list in phase 3. `useConversations.ts` was deleted — its sample-data
fallback was the opposite of what the product needed, and its `postgres_changes`
subscription now lives in `src/data/supabase-source.ts`, scoped to a workspace.

---

## Open questions

- **Team screen has no design.** The current one is invented. Either draw it or
  decide it does not ship.
- **Onboarding is one screen of four.** Steps 1, 3 and 4 were never drawn.
- **Reports numbers are static.** Every other screen is live; the report metrics are
  still fixed demo data rather than derived from the conversations.
- **Nothing persists.** A reload resets the workspace to seed data.
- **No mobile layout for the workspace.** Horizontal scroll is a stopgap.
- **`og-image.svg` is an SVG.** Most social scrapers want PNG or JPEG.
- **The LICENSE copyright holder is a placeholder.** Set the real legal entity.
- **Reports numbers are static.** Every other screen is live.
- **CI has never run.** No git remote exists, so `ci.yml` is unproven. This is
  Phase 1's own exit criterion and needs the repository owner.
