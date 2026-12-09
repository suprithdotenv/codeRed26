# TRACE frontend

The web interface for **TRACE**, an AI-assisted incident investigation tool for Kubernetes microservices.
It shows service health and dependencies, groups alerts into incidents, explores the evidence TRACE retrieves
(metrics, logs, traces, cluster events), and presents Gemini's evidence-backed root-cause analysis, with every
claim checked against the original records.

Everything on screen comes from the TRACE backend API. The UI never invents data: a missing source is shown as
missing, and a service without telemetry is shown as *unknown*, never as healthy.

## Stack

| | |
|---|---|
| Framework | Next.js 16 (App Router, Turbopack, Cache Components and Partial Prefetching) |
| UI | React 19, Tailwind CSS 4 (design tokens in `src/app/globals.css`), lucide-react icons |
| Data | TanStack Query (polling every 15 s; 2 s while an investigation runs) |
| Charts and graphs | Recharts, React Flow (`@xyflow/react`) for the dependency map |
| Type | Inter, with JetBrains Mono for identifiers |
| Tests | Playwright end-to-end, on desktop (1440), tablet (820) and phone (390) viewports |

## Getting started

Requirements: Node.js 22, and the TRACE backend running (by default on `http://127.0.0.1:8000`).

```bash
npm ci
npm run dev            # development server on http://localhost:3000
```

For production:

```bash
npm run build
npm run start -- --hostname 127.0.0.1 --port 3000
```

Or with Docker (configuration is read at runtime, never baked into the image):

```bash
docker build -t trace-frontend .
docker run -p 3000:3000 -e BACKEND_URL=http://host.docker.internal:8000 trace-frontend
```

### Configuration

| Variable | Default | Purpose |
|---|---|---|
| `BACKEND_URL` | `http://127.0.0.1:8000` | Where `/api/v1/*` is proxied. The browser only talks to the frontend's own origin, so no CORS setup is needed. |
| `TRACE_API_TOKEN` | unset | When set, `src/proxy.ts` adds `Authorization: Bearer <token>` to every `/api/v1` request **on the server**. The token never reaches the browser. |

The Gemini API key lives only in the backend; the frontend never sees it.

## Pages

The left sidebar is the only navigation. It has three states: icons only (the default), category names, and one
category opened to its pages. Tooltips appear when it is collapsed. Below 1024 px the same sidebar opens as a drawer
from a floating menu button. **Ctrl+K** (or `/`) opens search over services, incidents and evidence from any page.

| Category | Page | Route | What it shows |
|---|---|---|---|
| Observe | Overview | `/` | Health figures, system status, the dependency map with a service icon on every node, the selected incident, detection and experiment feeds, key metrics. `/overview` redirects here. |
| | Services | `/services`, `/services/[id]` | Every service as a pie (one slice per service, p95 latency labels) or a sortable, filterable list, plus a service detail view. |
| | Monitoring | `/monitoring` | Live Prometheus metrics for every service, flagged when unusual against the past hour or past a hard limit. |
| Investigate | Incidents | `/incidents`, `/incidents/[id]` | Incidents grouped from alerts; detail tabs for summary, timeline, evidence, investigation and response (decision, remediation, recovery). |
| | Investigations | `/investigations` | The Gemini workspace (see below). |
| | Evidence | `/evidence` | The evidence explorer (see below). |
| Experiment | Experiments | `/admin` | Fault-injection experiments, with explicit confirmation before anything starts. |
| System | System health | `/system` | Every part TRACE depends on, checked live; anything unreachable is shown as unavailable. |
| | Architecture | `/architecture` | How a symptom becomes a verified diagnosis: each part, what it takes in and produces. |
| | Evaluation | `/evaluations` | Measured evaluation results only, with the same injected faults, telemetry and model for every system compared. |
| | Settings | `/settings` | Fixed at the bottom of the sidebar. |

### Investigations: the Gemini workspace

A dark, Gemini-inspired workspace, scoped to this page: background `#131314`, cards `#1E1F20`, AI accent `#8B8CF7`,
interactive blue `#A8C7FA`, and a faint navy glow behind the welcome screen. Every other page keeps the light teal theme.

- **Welcome screen.** "Let's investigate." with four suggestion cards: find root cause, analyse service health,
  investigate deployment, and compare hypotheses.
- **Composer.** Grows with its text. Enter sends, Shift+Enter adds a new line, and send is disabled while the box is empty.
  An incident selector lists the API's incidents with their ID, title and severity.
- **How a prompt is handled.** Sending a prompt for an incident starts that incident's investigation
  (`POST /api/v1/incidents/{id}/investigate`) if it has not run yet. The reply is the investigation the backend returns:
  - a summary
  - root-cause hypotheses with the model's confidence, supporting and contradicting evidence counts, and status
  - expandable evidence cards that link to the original record
  - affected services
  - recommended next steps
- **AI output versus telemetry.** AI-generated content and observed telemetry are labelled separately. TRACE's
  verification of each factual claim is shown next to the hypothesis.
- **States.** The thinking, error and retry states reflect the real investigation status. Nothing is simulated.
- **History.** The history panel lists incidents, newest activity first. The prompts typed here are kept in this
  browser's local storage.

**Limitation:** the backend runs one structured Gemini investigation per incident and has no conversation endpoint. The
text of a prompt is therefore not sent to the model, and follow-up questions are not answered. The page states this
instead of pretending otherwise.

### Evidence explorer

- **Choosing what to see.** An incident selector, then category filters with live counts (Cluster Events, Podkills,
  Metrics, Logs, Traces, Engineer), search, a service filter and *Most relevant only*. All the filters combine.
- **Timeline.** Evidence over time, with a legend for Cluster (green), Podkills (red) and Metrics (orange).
- **Stream and inspector.** The evidence stream (time in UTC, a type icon, title, service and category) sits beside an
  inspector. The inspector shows the record's metadata, the full record, and a telemetry breakdown: observed value,
  baseline, correlation and source status.
- **Categories.** Each category comes only from fields the API returns. For example, a Kubernetes `Killing` or `Evicted`
  event counts as a podkill.
- **Deep links.** `?incident=INC-001&ev=EV-007` selects that record.

## Project layout

```
src/
  app/                  routes (one folder per page), globals.css (design tokens and themes)
  components/
    layout/             Shell, Sidebar, SearchPalette, GlobalSearch, AlertBell
    command/            Overview page (CommandCenter), feeds, service icons
    investigate/        Gemini workspace: Welcome, Composer, Thread, EvidenceCard, History
    domain/             evidence explorer, investigation view, dependency map, response panels
    service/ system/ charts/ graph/ ui/   page sections, charts and shared primitives
  lib/                  api.ts (typed API client), hooks.ts (queries), types.ts, helpers
  proxy.ts              adds the API token server-side when configured
e2e/                    Playwright specs
```

## Quality checks

```bash
npx tsc --noEmit       # types
npm run lint           # ESLint
npm run build          # production build
npm run e2e            # Playwright, against a running stack (API + `npm run start`)
```

The end-to-end suite is read-only: it never starts a fault experiment. Point it at a different stack with
`E2E_BASE_URL` (the frontend) and `E2E_API_URL` (the API, for checking the UI against backend data). Tests that need
incidents or evidence skip themselves, and say why, when the backend has none.
