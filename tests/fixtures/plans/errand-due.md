---
slug: errand-due
created: 2026-12-13
status: active
phases: 3
handoffs: docs/handoffs/errand-due/
memory: project_errand-due
---

# Errands with a start — a table row that says when, and the bullet that does not

A row of the `## Operator errands` table says when in the plan it falls; the
bullet bound to it says when it is due (`due:`) or which phase it unblocks
(`unblocks:`). One that says neither is asked at launch, before it can be
done (steady-console phase 23, #511). Synthetic, in the shape a real plan writes.

## Session budget

> **Target model:** `claude-opus-5` · **Budget:** ~200K · **Branch:** current

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | Build the box | — | — | r | x |
| 2 | Ship the box | 1 | — | r | x |
| 3 | Retire the old box | 2 | — | r | x |

## Phases

### Phase 1 — Build the box
- **Human step:** operator-act · press Start on the console run (E-1) · open: phase-console run start errand-due · proof: `cmd:"true"` · why: permission · window: 2d
- **Verification:**
  - `true`

### Phase 2 — Ship the box
- **Human step:** operator-act · approve the deploy window (E-2) · open: https://example.com/deploys · proof: `cmd:"true"` · why: permission · due: phase:errand-due/1
- **Human step:** operator-act · sign the release notes (E-3) · open: https://example.com/notes · proof: `cmd:"true"` · why: permission · unblocks: 3
- **Verification:**
  - `true`

### Phase 3 — Retire the old box
- **Human step:** operator-act · prune the old run branches (E-4) · open: git branch --list · proof: `cmd:"true"` · why: permission
- **Verification:**
  - `true`

## Operator errands

| Id | Phase · why | What only the owner can do | Exact steps | Expected | How the agent verifies |
|---|---|---|---|---|---|
| E-1 | before 2 · permission | press Start on the console run | `! phase-console run start errand-due` | the run is live | the run's status |
| E-2 | after 1 · permission | approve the deploy window | open the deploys page and approve | the window is open | the page |
| E-3 | in 3 · permission | sign the release notes | open the notes and sign | signed | the notes |
| E-4 | after 3 · permission | prune the old run branches | `! git branch -d pe/errand-due` | nothing of this plan's left | `git branch --list 'pe/*'` |
| E-5 | — · reach | read the retirement memo | open it once | nothing | nobody |

- **Human step:** operator-act · read the retirement memo (E-5) · open: https://example.com/memo · proof: `cmd:"true"` · why: reach
