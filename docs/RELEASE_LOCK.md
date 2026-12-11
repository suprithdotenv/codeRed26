# Locked release

This file records the commit that was demonstrated and approved as working.

| | |
|---|---|
| Commit | `f1c4b7975fb24a521d713ac2ebfd6265b2cc5df7` |
| Short id | `f1c4b79` |
| Tag | `trace-demo-locked` |
| Branch | `main` |
| Author | suprithdotenv |

A commit cannot contain its own id, so this file is added in the commit that follows the locked one.

## Return to exactly this code

```bash
git fetch origin --tags
git checkout trace-demo-locked      # or: git checkout f1c4b79
```

## What this version contains

- Live incident experience over one WebSocket, with fault-injection progress driven by real backend state.
- Service health taken from each service's own alerts; call-graph guesses are labelled as inferred.
- Overview alert card that shakes until handled, and a checkmark that dismisses it without resolving it.
- Gemini report as a short summary with a detailed view, recommendations that always give the engineer something to decide on, and a final "Close this alert" step.
- Controlled remediation execution (off by default), Alembic migrations 0001 to 0005, 490 backend tests.

## Run it

Backend API and worker with `TRACE_API_TOKEN` set, the web server on port 3000, and the two cluster proxies in `infra/`. See `README.md`.
