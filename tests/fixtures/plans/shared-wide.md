---
slug: shared-wide
created: 2026-01-01
status: active
phases: 5
handoffs: docs/handoffs/shared-wide/
memory: project_shared_wide
---

# shared-wide test plan

A plan-wide `Isolation: shared`. Phase 1 names eleven repositories, phase 2 carries 26
§Verification commands, phases 3–5 one repository each — lint F56 names the first two alone.

## Session budget
**Isolation:** shared

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | wide-repos | — | — | one, two, three, four, five, six, seven, eight, nine, ten, eleven | x |
| 2 | wide-verify | 1 | — | one | x |
| 3 | fine-a | 2 | — | one | x |
| 4 | fine-b | 3 | — | one | x |
| 5 | fine-c | 4 | — | one | x |

### Phase 1 — wide-repos
- **Verification:**
  - `true # heavy`

### Phase 2 — wide-verify
- **Verification:**
  - `true # heavy 1`
  - `true # heavy 2`
  - `true # heavy 3`
  - `true # heavy 4`
  - `true # heavy 5`
  - `true # heavy 6`
  - `true # heavy 7`
  - `true # heavy 8`
  - `true # heavy 9`
  - `true # heavy 10`
  - `true # heavy 11`
  - `true # heavy 12`
  - `true # heavy 13`
  - `true # heavy 14`
  - `true # heavy 15`
  - `true # heavy 16`
  - `true # heavy 17`
  - `true # heavy 18`
  - `true # heavy 19`
  - `true # heavy 20`
  - `true # heavy 21`
  - `true # heavy 22`
  - `true # heavy 23`
  - `true # heavy 24`
  - `true # heavy 25`
  - `true # heavy 26`

### Phase 3 — fine-a
- **Verification:**
  - `true # heavy`

### Phase 4 — fine-b
- **Verification:**
  - `true # heavy`

### Phase 5 — fine-c
- **Verification:**
  - `true # heavy`
