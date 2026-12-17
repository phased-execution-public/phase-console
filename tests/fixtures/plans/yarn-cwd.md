---
slug: yarn-cwd
created: 2026-01-01
status: active
phases: 2
handoffs: docs/handoffs/yarn-cwd/
memory: project_yarn_cwd
---

# yarn-cwd test plan

Phase 1's §Verification runs `yarn --cwd sub verify:local` from the root — the wrong Yarn when
`sub/package.json` pins yarn@2+ (lint F55); phase 2's twin runs plain `yarn …` under
`- **Verify in:** sub`, which F55 leaves alone.

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | cwd | — | — | r | x |
| 2 | twin | 1 | — | r | x |

### Phase 1 — cwd
- **Verification:**
  - `yarn --cwd sub verify:local`

### Phase 2 — twin
- **Verify in:** sub
- **Verification:**
  - `yarn verify:local`
