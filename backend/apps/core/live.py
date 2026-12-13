"""
Lightweight shared-cache live revision counters for <3s UI synchronization.

Instead of opening long-lived SSE/WebSocket threads per client on Gunicorn or
hammering database read queries every few seconds, state-changing handlers bump
a version integer in Django's shared cache (Redis in multi-node production).
Dashboards and order trackers poll ``/api/v1/live-version/`` (0 DB queries)
every 2 seconds and only refetch full payloads when the relevant revision rises.
"""

from django.core.cache import cache

LIVE_SCOPES = ('orders', 'reservations', 'menu')
_CACHE_KEY_PREFIX = 'buna_live_v_'
_KEY_TTL_SECONDS = 86400 * 7


def _key(scope):
    return f'{_CACHE_KEY_PREFIX}{scope}'


def bump_live_version(*scopes):
    """Atomically increment one or more live-revision counters in shared cache."""
    for scope in scopes:
        if scope not in LIVE_SCOPES:
            continue
        cache_key = _key(scope)
        try:
            if cache.add(cache_key, 2, timeout=_KEY_TTL_SECONDS):
                continue
            cache.incr(cache_key)
        except Exception:
            try:
                current = int(cache.get(cache_key) or 1)
                cache.set(cache_key, current + 1, timeout=_KEY_TTL_SECONDS)
            except Exception:
                pass


def get_live_versions():
    """Return the current integer revision for every live scope in one cache call."""
    keys = [_key(scope) for scope in LIVE_SCOPES]
    try:
        raw = cache.get_many(keys)
    except Exception:
        raw = {}
    return {
        scope: int(raw.get(_key(scope)) or 1)
        for scope in LIVE_SCOPES
    }
