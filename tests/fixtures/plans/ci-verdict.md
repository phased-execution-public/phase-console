---
slug: ci-verdict
created: 2026-12-14
status: active
phases: 2
handoffs: docs/handoffs/ci-verdict/
memory: project_ci-verdict
---

# CI verdict test plan

§Verification lines that may take CI's verdict at the phase's head (steady-console phase 47,
#699): a line whose last comment is `# ci: <check>`. Both readers — `phase-graph.sh --verify-ci`
and the console's `ciMarkOf` — must find the same lines and the same check names.

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | Marked | — | — | repoA | CI or the console verifies it |
| 2 | Plain | 1 | — | repoA | the console verifies it |

## Phases

### Phase 1 — Marked
- **Verification:**
  - `task verify:local # ci: required-checks`
  - `npm test`
  - `npm run build # heavy # ci: CI / build ubuntu`
  - `echo "#ci:not-a-mark"`

### Phase 2 — Plain
- **Verification:**
  - `npm test # heavy`
