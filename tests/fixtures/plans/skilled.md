---
slug: skilled
created: 2026-01-01
status: active
phases: 2
handoffs: docs/handoffs/skilled/
memory: project_skilled
---

# Skills-directive test plan

Carries a `## Session budget` with a `Skills (every session):` line, so the engine
must re-inject those skills into every boot prompt + the QA brief. Phase 2's
`- **Skills:**` bullet adds to the line (measured-console phase 11).

## Session budget
**Target model:** `claude-opus-5`  ·  **Budget:** ~1M working set/session  ·  **Branch:** current branch (no new branch)
**Skills (every session):** `design-system`, `some-plugin:test-first`, `BOOT_TOKEN`

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | a | — | — | r | x |
| 2 | b | 1 | — | r | x |

### Phase 1 — a
- **Size:** S
- **Verification:**
  - `true`

### Phase 2 — b
- **Size:** S
- **Skills:** invoke `wave-tool-authoring` at boot — recipe R (a diagnostic code: the `STAGE_TABLE` row, the
  sidecar, the template ×6, the three committed rosters moving together); invoke `wave-backend-db-schema-change`
- **Verification:**
  - `true`
