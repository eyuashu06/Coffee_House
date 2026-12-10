# Coffee_House (Buna Hub) — Agent Collaboration & Engineering Guide

This repository uses an **OpenCode-style multi-agent workflow** (`plan` → `build` → `review`) compatible with both Antigravity subagents (`opencode-agents` skill) and OpenCode CLI.

## Project Architecture
- **Frontend (`frontend/`)**: Next.js 14 App Router, TypeScript, Tailwind CSS (`output: 'standalone'`), proxying `/api/v1/*` and `/media/*` via `next.config.js` `rewrites()`.
- **Backend (`backend/`)**: Django 4.2 + DRF + SimpleJWT (`httpOnly` cookies + Bearer), Gunicorn (`gthread`), WhiteNoise, `drf-spectacular`.
  - Apps: `accounts`, `menu`, `cart`, `orders`, `payments`, `assistant`, `reports`, `core`, `api`.
- **Database & Scaling**:
  - Primary RW + optional Read Replicas via `coffee_project/db_router.py` (`ReadReplicaRouter` routes `menu`, `reports`, `assistant` reads to replicas; writes, transactions, `orders`, `payments`, `cart`, `accounts` stay on `'default'`).
  - Distributed cache & `ScopedThrottle` backing store via Redis (`REDIS_URL`), with versioned catalog keys (`catalog_cache_version`) in `apps/menu/views.py`.
  - Infrastructure: `docker-compose.yml` (`db`, `redis`, `backend`, `worker`, `frontend`, `nginx`) and `nginx/nginx.conf`.

## Verification Commands
- **Backend tests**: `cd backend && SECRET_KEY=dev-only python manage.py test apps api`
- **Frontend build**: `cd frontend && npm run build`
- **Frontend lint**: `cd frontend && npm run lint`

## OpenCode-Style Agent Roles
1. **`opencode-plan` (Read-Only Architect)**: Explores files, maps DB/API/UI changes, and outputs a verified step-by-step plan before any edits.
2. **`opencode-build` (Full-Stack Implementer)**: Executes approved plans across `backend/` and `frontend/`, preserves existing comments/docstrings, adds tests, and runs build/test verification.
3. **`opencode-review` (Read-Only Code & Security Reviewer)**: Audits diffs for N+1 queries, `transaction.atomic()` + `select_for_update()` locking, `httpOnly` JWT / role guards, and horizontal-scaling safety (no local-only state or `cache.clear()`).

## Non-Negotiable Guardrails
- Never use `float` for ETB currency calculations — use `Decimal`.
- Never call `cache.clear()` on shared Redis caches; bump versioned keys instead so `ScopedThrottle` buckets stay intact.
- Keep `ChapaWebhookView` and `ApprovePaymentView` atomic with `select_for_update()`.
- Do not break `APPEND_SLASH = False` or `skipTrailingSlashRedirect: true`.
