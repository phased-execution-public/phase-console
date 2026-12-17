---
slug: mirrors
created: 2026-01-01
status: active
phases: 4
handoffs: docs/handoffs/mirrors/
memory: project_mirrors
---

# Mirrors test plan

Phases 1 and 2 both carry the whole-repo mirror for `apps/backend` (lint F58); phase 3 runs it
under `- **Verification tier:** full` (silent); phase 4's scoped line is not a mirror.

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | build-a | — | — | one | x |
| 2 | build-b | 1 | — | one | x |
| 3 | readiness | 2 | — | one | x |
| 4 | scoped | 3 | — | one | x |

### Phase 1 — build-a
- **Verify in:** apps/backend
- **Verification:**
  - `task verify:local`

### Phase 2 — build-b
- **Verify in:** apps/backend
- **Verification:**
  - `npm test`

### Phase 3 — readiness
- **Verification tier:** full
- **Verify in:** apps/backend
- **Verification:**
  - `task verify:local`

### Phase 4 — scoped
- **Verify in:** apps/backend
- **Verification:**
  - `npm run test:unit`
