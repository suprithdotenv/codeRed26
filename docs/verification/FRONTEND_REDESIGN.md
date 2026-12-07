# Frontend redesign: design notes and verification

## Intent
Each page has one purpose and one focal point; secondary detail is disclosed on demand. No mock data: every view reads the existing API. Routing, auth-less behaviour, safety checks and confirmations are unchanged. Backend and Kubernetes were not modified for the redesign.

| Page | Purpose | Focal point |
|---|---|---|
| Overview | Is anything wrong, and where | Headline sentence from live health, dependency map, one primary action |
| Services | Find a service, inspect it | Directory (list or map) with a detail drawer (`?s=`) |
| Incidents | Manage incidents | Active/closed list ordered by severity; detail with stage track and Summary, Evidence, Investigation, Response tabs |
| Investigations | Read an investigation | Master-detail; verified facts (solid rail) are visually separate from AI reasoning (dashed violet) |
| Evidence | Explore what was collected | Source chips, search, service filter, expandable records; provenance collapsed |
| Control center | Run reversible faults | Configure, live run, history, cluster and audit kept on separate tabs; typed confirmation |

## Design system
* Tokens (`frontend/src/app/globals.css`): warm paper `#f5f4f0`, ink `#1b1a21`, indigo accent `#4a3fd1` for actions, violet `#7b4fd8` only for model reasoning, green/amber/red only for state.
* Type: Bricolage Grotesque (headings), Instrument Sans (body), JetBrains Mono (identifiers and commands only).
* One motif, the thread (a line with nodes), is used for topology edges, the incident stage track, the activity rail, the experiment phase track and the evidence chain.
* Components in `components/ui` (primitives, overlay, thread): buttons, inputs, tables, tabs, status, sheet, modal (focus trap, Esc), drawer, skeleton, empty, error and notice states.
* Motion is limited to a short route fade, dashes on failure-path edges and dialog entry. All of it is disabled under `prefers-reduced-motion`.
* Contrast: all text/background token pairs meet WCAG AA (4.5:1); the lowest is `dim` on `tint` at 4.95.
* On phones the dependency map becomes a readable list of services in trouble, and the stage track stacks vertically.

## Verification (Playwright + Chrome against the live stack)
* Page crawl: 15 routes at 1440, 820 and 390 px, no horizontal overflow, no console errors.
* Interaction regression (44 checks): every nav link, map hover and select, service drawer and Esc, directory search and filters, incident filters and tabs, legacy URL redirects, unknown incident error, report dialog, keyboard focus ring, mobile menu, reduced motion, and a real experiment started from the UI (confirmation, live run, banner on other tabs, rollback, recovery verified).
* Incident flow (real backend): manual incident, evidence retrieval, investigation with no model key shows "could not run" and zero hypotheses, evidence explorer filter, search and expand, a safe command passes safety checks, `kubectl delete deployment --all` is blocked, approve is blocked until the diagnosis is decided, decision persists after reload, recovery check.
* Error states were captured by forcing a 503 on the cluster and overview calls.

## Limitations
* Gemini is not configured, so the AI evidence-chain view was verified only in its not-configured and empty states, not with real hypotheses.
* The Architecture graph remains dense by nature.
* The captures in `docs/verification/screenshots/` replace the earlier set (`desktop-*`, `tablet-*`, `mobile-*`, `flow-*`).

## Command Center (reference-matched rebuild)

`/` is the Knowledge Graph. Layout and visual language follow the supplied reference: lavender-white canvas, labelled sidebar with six areas,
top bar (search, cluster, live status, incident bell, New Investigation), stat tiles, a hub-and-spoke service graph with pill nodes and curved
directional edges, a contextual service panel (Overview / Metrics / Logs / Traces / Cluster), an incident timeline and key metrics.

Every value is read from the existing API. Where the API cannot supply something, the UI says so instead of inventing it:

- 24h and 7d range buttons are disabled: Prometheus history served by TRACE is 6 h system-wide and 2 h per service.
- "Suspected cause" is labelled *Structural*: it is derived from alerts and the dependency map. AI Insights only appears when a model has produced a hypothesis.
- The red dashed edges join dependencies whose two ends are both alerting. The arrow is the call direction, not a claim about cause.
- No user card or theme toggle: the app has no accounts and dark mode is deferred.

Screenshots: `command-center-*.png`, and `command-center-vs-reference.png` (reference above, implementation below).
