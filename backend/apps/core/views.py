"""
Infrastructure health-check endpoint for L7 load balancers and orchestrators.
"""

import logging

from django.core.cache import cache
from django.db import connections
from rest_framework import permissions, status
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.live import get_live_versions
from coffee_project.db_router import ReadReplicaRouter

logger = logging.getLogger(__name__)


def _ping_db(alias):
    """Run a minimal SELECT 1 check on the given database alias."""
    try:
        with connections[alias].cursor() as cursor:
            cursor.execute('SELECT 1')
            cursor.fetchone()
        return {'status': 'ok'}
    except Exception:
        logger.warning('Health check ping failed for database alias %s', alias, exc_info=True)
        return {'status': 'error'}


class HealthCheckView(APIView):
    """
    Lightweight readiness/liveness endpoint.

    Returns HTTP 200 when the Primary DB and cache respond, and HTTP 503 when the
    Primary DB is unreachable so load balancers pull unhealthy nodes out of rotation.
    """

    permission_classes = [permissions.AllowAny]
    authentication_classes = []
    throttle_classes = []

    def _evaluate_health(self):
        primary_status = _ping_db('default')

        replica_aliases = ReadReplicaRouter.get_replica_aliases()
        replica_statuses = {alias: _ping_db(alias) for alias in replica_aliases}

        try:
            cache.set('__health_ping__', '1', timeout=5)
            cache_ok = cache.get('__health_ping__') == '1'
            cache_status = {'status': 'ok' if cache_ok else 'degraded'}
        except Exception:
            logger.warning('Health check ping failed for cache backend', exc_info=True)
            cache_ok = False
            cache_status = {'status': 'error'}

        primary_ok = primary_status['status'] == 'ok'
        replicas_ok = all(r['status'] == 'ok' for r in replica_statuses.values())

        if not primary_ok:
            overall = 'unhealthy'
            http_status = status.HTTP_503_SERVICE_UNAVAILABLE
        elif not replicas_ok or not cache_ok:
            overall = 'degraded'
            http_status = status.HTTP_200_OK
        else:
            overall = 'healthy'
            http_status = status.HTTP_200_OK

        payload = {
            'status': overall,
            'database': {
                'primary': primary_status,
                'replicas': replica_statuses,
            },
            'cache': cache_status,
        }
        return payload, http_status

    def get(self, request):
        payload, http_status = self._evaluate_health()
        return Response(payload, status=http_status)

    def head(self, request):
        """Return status only without body bytes to satisfy Gunicorn RFC 9110 checks."""
        _, http_status = self._evaluate_health()
        return Response(status=http_status)


class LiveVersionView(APIView):
    """
    Zero-DB shared-cache revision probe for sub-3s dashboard and tracker updates.
    """

    permission_classes = [permissions.AllowAny]
    authentication_classes = []
    throttle_classes = []

    def get(self, request):
        resp = Response(get_live_versions(), status=status.HTTP_200_OK)
        resp['Cache-Control'] = 'no-store'
        return resp
