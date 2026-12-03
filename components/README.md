# Frontend: hero + copilot screen

Branch: `agent/claude-frontend-motion`. Owner of this lane: frontend (Claude).
Integration owner: Devin.

```bash
npm install
npm run dev        # http://localhost:3000
npm run build      # production build + type-check
```

## Routes

| Route | What | Files |
|-------|------|-------|
| `/` | Scroll-driven glyph hero (edotheory-style motion, Tombola copy) | `app/page.tsx`, `components/hero/**` |
| `/copilot` | Block A: interview → playback → confirm | `app/copilot/page.tsx`, `components/copilot/**` |
| `/copilot?start=website` | Same, opening with "paste your website" | same |

The hero's CTAs link to `/copilot?start=website` and `/copilot`.

## Hero (`components/hero`)

- `GlyphHero.tsx`: React wrapper. A fixed canvas, a 1500vh hidden scroll track,
  screen-reader copy, and real `<a>` CTAs laid over their glyph cells.
- `copy.ts`: all hero copy.
- `engine/`: framework-free TypeScript.
  - `config.ts`: **every tunable**: palette, timeline windows (scroll %),
    glitch rates, grid size, title style (`raster` | `plain`).
  - `GlyphField.ts`: the renderer. It uses a persistent glyph mask with
    per-cell dirty redraws, tinted with a colour field (`source-in`). Overlays
    (text, mark, indicator) use the same glyph sprites, tinted per cell.
  - `composition.ts`: lays the title/message/CTAs out on the grid. The title
    is rasterised into glyph cells and falls back to letter-spaced text on
    narrow screens.
  - `mark.ts`: the central mark, a brain in real 3D (no 2D approximation):
    cortex with a midline fissure, lateral sulcus and fbm folds, plus
    cerebellum and brain stem. A point cloud is sampled once and cached.
    Each frame it is rotated, projected and depth-tested into glyph cells
    (the donut.c technique), then drawn as **line work**: the silhouette is
    outlined with `/ - | \ _` strokes oriented along it, and the fold
    grooves with `~ ( ) / \`, over a dim body shade. That is what makes it
    read as a brain at glyph size.
  - **Motion:** idle sways around a three-quarter profile so it always reads
    as a brain. `GlyphField.setWorking(true)` (and scrolling) spins it fast,
    then it settles back to the nearest full turn.
  - **Colour looks** (`LOOKS` in `config.ts`): `mono` (default) is a pure
    black page with a near-black glyph field running right up to a white
    brain (no ring around it) and a few violet streams. `classic` is the
    previous look: lighter greys and a black ring around the brain. Compare
    with `/?look=classic`. Either way, the field clears outward as the brain
    dissolves on scroll.
- Respects `prefers-reduced-motion`: churn is slowed 8×, with no pops. The
  brain stays still when idle and turns slowly when working.
- Measured with the page visible (dev build): about 3.4 ms per frame on the
  densest scene and about 2.4 ms mid-scroll. The brain raster adds about
  0.11 ms per frame (Node micro-benchmark, 12k points). The model build takes
  about 9 ms once per layout.

## Copilot screen (`components/copilot`)

Black and white, matching the hero: near-black ground, white type, hairline
rules, 4px corners. **Host Grotesk** for reading (loaded in `app/layout.tsx`)
and **IBM Plex Mono**, uppercase and tracked, for labels, indices and status.
Violet (`--signal`) only marks what is live: the copilot working, the field
it is asking about, the current stage. Tokens in `styles/tokens.css`.

- **Sidebar** (`Sidebar.tsx`, 248px): wordmark with a small brain glyph that
  spins up (and turns violet) while the copilot works, **New idea**, the
  session list (Recent, plus TEMP Examples), and the **idea profile** as a
  numbered spec list (`01 Product …`) with a 7-segment bar, each known value
  truncated under its label, and `Asking` on the field in question. Below
  820px it becomes a drawer.
- **Top bar**: breadcrumb (`Ideas / <idea>`) and the four stages
  (`01 Interview — 02 Research — 03 Pricing — 04 Checkout`), current one
  marked. Below 1100px only the current stage shows.
- **Empty state**: a large idle brain, a regular-weight headline, a one-line
  explanation of what happens next, a `Describe an idea | Start from a
  website` switch, the composer, and the examples as a ruled list.
- **Conversation** (`Thread.tsx`): a 760px transcript. A mono gutter names the
  speaker (`You`, `Tombola`) when it changes; progress, website extraction and
  playback render as spec sheets (indexed rows, mono header, status at
  right). Superseded playbacks are dimmed.
- **Quick replies** come from the copilot's latest message (`Message.replies`),
  not from the UI, so the backend decides them.
- **Corrections**: "Correct something" asks which part to change and offers
  the profile's fields as replies. Picking one re-asks it (showing the current
  value), the answer replaces it, and a new playback round follows. Typing
  while a playback is open is treated as a correction; in the mock, text that
  names a field ("the pricing is…") updates that field directly.
- **Loading**: if the client reports progress, a live spec sheet with the
  violet brain spinner (`BrainGlyph.tsx`, built from the hero's own 3D model).
  Otherwise a `Thinking ▌` row with the same spinner.
- **Menu** (`Menu.tsx`): top right, with New idea, Download profile JSON
  (once confirmed) and Replay the intro. It no longer links to `/demo`.
- **After research** (`BuildProposal.tsx`): once `state.research.execution`
  is `completed`, the thread ends with a next-step card from the copilot.
  - Decision `build`: "This looks strong enough to test commercially", up to
    three facts taken from the research summary (competitors, market-size
    figures, coverage; nothing invented), a sample-data note when the research
    is the bundled example, **Generate landing + checkout** and **Download
    research JSON**. The top bar moves on to Pricing.
  - Clicking runs `handoff.ts`: `{ action: "research-result", sessionId }` →
    the Block B payload (`profile`, `report`, `decision`) → `POST
    /api/generate-landing` with `mode: "new"` → redirect to the `founder_url`'s
    path on this app only. It never starts on its own: it creates Creem test
    resources and may call Claude.
  - While it runs (1–3 minutes) the card shows live steps and the elapsed
    time, and the sidebar and composer say "Building landing + checkout…".
    A per-session lock in `CopilotApp` (a ref, so it survives remounts and
    double clicks) allows one run at a time; once generation has answered,
    the lock stays held, so a second store is never created.
  - Failures stay in the card with the error and **Try again**. An expired
    server session says so and suggests a new idea. On success the stage
    shows Checkout and the browser opens the founder dashboard. The founder
    key in `founder_url` is only ever passed to the redirect.
  - Any other decision gets a quieter "Iterate first" card with the download
    only.
- `/demo` stays as a developer harness and uses the same `handoff.ts`.
- **Founder dashboard** (`app/founder/[id]`, styles in `styles/founder.css`
  under `fd-`): the copilot's look (top bar with the four stages at
  Checkout, hairline spec-sheet cards, mono labels, violet only for live
  sales and the current stage). Its behaviour is unchanged. The utility
  classes at the top of `founder.css` stay for the purchase pages.

**Integration seam: `client.ts`.** The UI only talks to a `CopilotClient`:

```ts
start(mode: "chat" | "website")        → InterviewState   // may return no messages
send(state, text, onProgress?)         → InterviewState
confirm(state, onProgress?)            → InterviewState
requestCorrection(state)               → InterviewState
```

`onProgress(progress)` is optional. A streaming backend can call it with
`{ title, steps: [{ label, state: done | active | pending | blocked, note? }] }`
and the UI shows it live. `getExampleSessions()` (TEMP) feeds the sidebar's
Examples group. Return `[]` once real sessions can be listed.

- `mockClient.ts` is a **TEMP** scripted mock (no reasoning; it stores answers
  verbatim). A first message that is a URL plays a three-step "reading your
  website" progress, then an extraction card that only knows the name and
  address. It says plainly that the site reader isn't connected.
  `mockSessions.ts` (TEMP) builds the two example sessions. Replace it by implementing `CopilotClient` against the real intake
  API and returning it from `getCopilotClient()`. Nothing else needs to change.
- `types.ts` holds **TEMP** UI view-models, loosely shaped on the README §5
  `IdeaProfile` draft. They are not the shared contracts. Map the real
  contracts onto them in the adapter, or replace them once
  `docs/CONTRACTS.md` lands.
- The UI already handles: `profile[]` + `asking` (sidebar profile), a
  message's `playback` (open / confirmed / superseded), `extraction`,
  `progress` and `replies`, `awaitingConfirmation`, `correcting`, `confirmed`,
  `stage` (top bar), and errors thrown by the client (shown inline).

## Project agent (`components/agent`)

A small pixel brain, about 62 × 45 px, floating in the bottom-right corner
with neurons firing on it. Drag it anywhere on the screen. Clicking it
opens a small panel beside it: an "ask anything" box with two or three suggested questions under it ("What's
on my watchlist?", "Remind me what changed", "Deep search with Keenable").
A thread appears above the box once a question is asked; after each reply
the suggestions become that reply's follow-ups. Front end only: nothing is
stored or sent, and nothing calls Keenable.

| Where | How it mounts |
|-------|---------------|
| `/` | `<ProjectAgent />` in `app/page.tsx`. No profile, so the mock answers for a demo project. |
| `/copilot` | `CopilotApp` mounts `<ProjectAgent context={…} placement="copilot" introduce />` only once `state.confirmed`, keyed by session, with the confirmed profile as context. |

- `ProjectAgent.tsx` holds the state (open, thread, thinking, unread) and
  closes on Escape or a click outside, returning focus to the launcher. The
  panel mounts on first open and stays mounted, so the thread and draft
  survive closing.
- `ProjectAgentButton.tsx` is the launcher: no box or backdrop, just the
  brain (`BrainObject.tsx`), with a violet dot only when a reply arrived
  while the panel was closed.
- `BrainObject.tsx` is a cartoon version of the hero's brain: the same 3D
  model, motion and rasteriser (`components/hero/engine/mark.ts`), but the
  cortex alone (no cerebellum or stem), on a 23 × 16 grid of square pixels
  in flat tones: a white outline, a grey body in two shades, dark fold
  lines from the groove depth. A dark edge around the shape keeps it
  legible over the hero's glyph field.
  - **Neurons:** sparks start at random points on the visible side of the
    3D surface and hop to neighbouring points for a few steps, so each pixel
    flashes at its own moment and the sparks turn with the brain. About three
    a second when idle; many more, and violet, while the agent thinks (the
    brain also spins up and tints violet). A press sets off a small burst.
  - While dragged, sparks come faster and it leans into the direction of
    travel.
  - `mark.ts` exposes `BrainModel.cortex` (the cortex points come first) so
    the cortex can be drawn alone. The hero is unchanged.
- `useDock.ts` makes it draggable (pointer events, so touch works). A press
  that moves under 5px is a click. It stays exactly where it is dropped,
  anywhere in the window (no snapping to a side). The spot is kept in
  `localStorage` (`tombola.agent.page` / `tombola.agent.copilot`) as a
  fraction of the free room across and down, so it keeps its place when the
  window is resized. `ProjectAgent` anchors the panel to it: on the side of
  the window it sits on, and above or below it, whichever has room.
- `ProjectAgentPanel.tsx` is the panel (`role="dialog"`, non-modal, `inert`
  while closed). Replies can carry numbered points and a "From memory · …"
  line naming what they drew on.
- Narrow screens (≤ 560px) get a bottom sheet wherever the brain is.
  `placement="copilot"` lifts the launcher clear of the copilot composer below
  1200px. `prefers-reduced-motion` turns off the panel motion, the sway, the
  bob and the lean; the brain only turns while the agent is working. The
  neurons keep firing, fewer and over shorter paths, since that is a change
  of light, not of position.
- The seam is `AgentClient` in `types.ts`:

```
snapshot(context?)                     → { subject, status, suggestions[] }
ask(question, history, context?)       → { text, points?, used?, followUps? }
```

`mockAgent.ts` is **TEMP**. It matches the question to an intent (watchlist,
what changed, deep search, summary, validate, research, pricing) and fills
templates from the profile it is given. It never invents market figures, and
the deep search answer says Keenable isn't connected and shows the planned
queries. Replace it by returning a real `AgentClient` from `getAgentClient()`
in `client.ts`. Nothing else needs to change.

## Not done / open

- Blocks B–D (research, proposal + pricing review, Creem checkout) have no
  screens yet. After confirming, a progress card lists them, with research
  marked "not connected in this preview".
- Sessions live in memory only, so a reload starts fresh. The same goes for
  the project agent's thread.
- The edotheory.com reference was behind a Cloudflare human check, so the hero
  follows the written spec rather than the live site.
- `AGENTS.md` at the repo root is generated by `next dev`. It is left
  uncommitted because Devin may own that file.
