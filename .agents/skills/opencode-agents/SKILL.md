---
name: opencode-agents
description: >-
  Use this skill when the user asks to work with OpenCode-style coding
  assistants (plan, build, review subagents) or wants multi-agent planning,
  implementation, and code review collaboration on Coffee_House.
---

# OpenCode-Style Subagent Team (`plan`, `build`, `review`)

This skill lets Antigravity spin up three specialized OpenCode-style subagents via `define_subagent` and `invoke_subagent` so planning, full-stack building, and security/quality review work cleanly together.

## Subagent Definitions

If `opencode-plan`, `opencode-build`, or `opencode-review` are not yet defined in the current conversation, define them with `define_subagent`:

1. **`opencode-plan`**
   - `EnableWriteTools`: `false`
   - `EnableMCPTools`: `true`
   - `EnableSubagentTools`: `false`
   - **Role**: Read-only architect. Inspects `backend/`, `frontend/`, and `docker-compose.yml` to map exact file paths, DB migrations, read-replica routing impact, API schemas, and verification steps.

2. **`opencode-build`**
   - `EnableWriteTools`: `true`
   - `EnableMCPTools`: `true`
   - `EnableSubagentTools`: `false`
   - **Role**: Full-stack builder. Implements changes across Django/DRF and Next.js/TypeScript, adds tests, and runs verification (`npm run build`, `py_compile`, `manage.py test`).

3. **`opencode-review`**
   - `EnableWriteTools`: `false`
   - `EnableMCPTools`: `false`
   - `EnableSubagentTools`: `false`
   - **Role**: Read-only code & security reviewer. Audits diffs for race conditions (`select_for_update`), N+1 queries, scaling regressions (`LocMemCache`, `cache.clear()`), and auth/payment security.

## Collaboration Workflow

1. **Plan (`opencode-plan`)**: For non-trivial tasks, invoke `opencode-plan` first (using `Workspace: "inherit"`) to inspect target files and return a concrete plan.
2. **Build (`opencode-build`)**: Hand the approved plan to `opencode-build`. When running multiple independent builders in parallel (e.g., frontend + backend), give each `Workspace: "share"` or disjoint file ownership.
3. **Review (`opencode-review`)**: After `opencode-build` finishes, invoke `opencode-review` on the modified files/diff to catch bugs, security issues, or missing tests before reporting completion.
