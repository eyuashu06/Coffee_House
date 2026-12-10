"""
Database load-balancing router for read/write splitting across Primary and Read Replicas.

When one or more replica aliases (e.g. ``replica``, ``replica_1``, ``replica_2``)
are configured in ``settings.DATABASES``, read queries for read-heavy,
eventual-consistency-safe apps are balanced across the replicas, while all
writes, migrations, atomic transactions, and strongly-consistent checkout/auth
reads stay pinned to ``default`` (Primary).
"""

import itertools
import threading

from django.conf import settings
from django.db import connections


class ReadReplicaRouter:
    """Route read-heavy queries to load-balanced replicas and writes to Primary."""

    # Apps whose GET/list/aggregation queries tolerate millisecond replication lag.
    # Checkout, payments, cart, orders, and auth stay on 'default' for strict
    # read-your-own-writes consistency.
    READ_REPLICA_APPS = frozenset({'menu', 'reports', 'assistant'})

    _lock = threading.Lock()
    _cycle_cache = None
    _cycle_aliases = ()

    @classmethod
    def get_replica_aliases(cls):
        """Return sorted database aliases configured as read replicas."""
        return tuple(
            alias
            for alias in sorted(settings.DATABASES.keys())
            if alias == 'replica' or alias.startswith('replica_')
        )

    @classmethod
    def _next_replica(cls):
        """Select the next read replica using thread-safe round-robin balancing."""
        aliases = cls.get_replica_aliases()
        if not aliases:
            return 'default'
        if len(aliases) == 1:
            return aliases[0]

        with cls._lock:
            if cls._cycle_aliases != aliases or cls._cycle_cache is None:
                cls._cycle_aliases = aliases
                cls._cycle_cache = itertools.cycle(aliases)
            return next(cls._cycle_cache)

    def db_for_read(self, model, **hints):
        if model._meta.app_label not in self.READ_REPLICA_APPS:
            return 'default'
        # Inside an explicit transaction, read from Primary to see uncommitted
        # writes and maintain transaction isolation.
        if connections['default'].in_atomic_block:
            return 'default'
        return self._next_replica()

    def db_for_write(self, model, **hints):
        return 'default'

    def allow_relation(self, obj1, obj2, **hints):
        db_set = {'default', *self.get_replica_aliases()}
        if obj1._state.db in db_set and obj2._state.db in db_set:
            return True
        return None

    def allow_migrate(self, db, app_label, model_name=None, **hints):
        return db == 'default'
