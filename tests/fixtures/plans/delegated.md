---
slug: delegated
created: 2026-12-13
status: active
phases: 5
handoffs: docs/handoffs/delegated/
memory: project_delegated
---

# Delegated gates test plan (steady-console phase 26, #564)

Three manual gates a person may hand a named delegate — phases 3 and 4 by
phase, phase 4 also by its class word `release` — and one ai gate.

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | base    | — | — | r | x |
| 2 | design  | 1 | — | r | x |
| 3 | review  | 1 | — | r | x |
| 4 | release | 1 | — | r | x |
| 5 | aigate  | 1 | — | r | x |

### Phase 1 — base
- **Size:** S
- **Verification:**
  - `true`

### Phase 2 — design *(GATED)*
- **Gates (must clear first):** the owner reviews the design
- **Gate-check:** manual design review by the owner
- **Verification:**
  - `true`

### Phase 3 — review *(GATED)*
- **Gates (must clear first):** the owner reviews the copy
- **Gate-check:** manual copy review
- **Verification:**
  - `true`

### Phase 4 — release *(GATED)*
- **Gates (must clear first):** the owner signs the release
- **Gate-check:** manual release sign-off
- **Verification:**
  - `true`

### Phase 5 — aigate *(GATED)*
- **Gates (must clear first):** the smoke suite passes on staging
- **Gate-check:** ai verify the smoke suite on staging
- **Verification:**
  - `true`
