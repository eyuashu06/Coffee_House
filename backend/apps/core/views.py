"""
Infrastructure health-check endpoint for L7 load balancers and orchestrators.
"""

import logging

from django.core.cache import cache
from django.db import connections
from django.db.models import Q
from rest_framework import permissions, serializers, status
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.permissions import IsManager
from apps.core.live import get_live_versions
from apps.core.models import AuditLog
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


class AuditLogSerializer(serializers.ModelSerializer):
    class Meta:
        model = AuditLog
        fields = (
            'id',
            'actor_username',
            'actor_role',
            'action',
            'target_type',
            'target_id',
            'ip_address',
            'details',
            'created_at',
        )


class AuditLogListView(APIView):
    """
    Manager/Owner endpoint to inspect recent sensitive audit events (SRS FR-D11).
    """

    permission_classes = [IsManager]
    serializer_class = AuditLogSerializer

    def get(self, request):
        qs = AuditLog.objects.all().order_by('-created_at')
        action = (request.query_params.get('action') or '').strip()
        target_type = (request.query_params.get('target_type') or '').strip()
        search = (request.query_params.get('search') or '').strip()[:100]

        if action:
            qs = qs.filter(action__icontains=action)
        if target_type:
            qs = qs.filter(target_type__iexact=target_type)
        if search:
            qs = qs.filter(
                Q(action__icontains=search)
                | Q(actor_username__icontains=search)
                | Q(target_type__icontains=search)
                | Q(target_id__icontains=search)
            )

        try:
            limit = max(1, min(200, int(request.query_params.get('limit') or 100)))
        except (TypeError, ValueError):
            limit = 100

        rows = list(qs[:limit])
        return Response({
            'results': AuditLogSerializer(rows, many=True).data,
            'count': len(rows),
        })


class SystemHealthView(APIView):
    """
    Operational system health & payment/webhook diagnostics for admins/managers (SRS §10).
    """

    permission_classes = [IsManager]
    serializer_class = AuditLogSerializer

    def get(self, request):
        from datetime import timedelta
        from django.utils import timezone
        from apps.orders.models import Order
        from apps.payments.models import Payment

        infra_payload, _ = HealthCheckView()._evaluate_health()
        now = timezone.now()
        since_24h = now - timedelta(hours=24)
        stale_cutoff = now - timedelta(minutes=15)

        failed_24h = Payment.objects.filter(status='FAILED', updated_at__gte=since_24h).count()
        abandoned_24h = Payment.objects.filter(status='ABANDONED', updated_at__gte=since_24h).count()
        stale_pending = Payment.objects.filter(status='PENDING', created_at__lte=stale_cutoff).count()
        webhook_errors_24h = Payment.objects.filter(
            updated_at__gte=since_24h,
            status__in=['FAILED', 'ABANDONED'],
        ).exclude(failure_reason='').count()

        active_paid = Order.objects.filter(
            status__in=['PLACED', 'ACCEPTED', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY']
        ).order_by('created_at')[:100]
        stuck_count = 0
        for active_order in active_paid:
            anchor = active_order.step_started_at or active_order.placed_at or active_order.created_at
            elapsed_min = max(0, int((now - anchor).total_seconds() // 60))
            if active_order.status == 'PREPARING':
                threshold = max(10, int(active_order.estimated_prep_minutes or 20))
            elif active_order.status == 'OUT_FOR_DELIVERY':
                threshold = 30
            elif active_order.status == 'READY':
                threshold = 15
            else:
                threshold = 10
            if elapsed_min >= threshold:
                stuck_count += 1

        recent_issues = [
            {
                'tx_ref': p.tx_ref,
                'order_number': p.order.order_number if p.order else '',
                'payment_method': p.payment_method,
                'status': p.status,
                'failure_reason': p.failure_reason,
                'updated_at': p.updated_at.isoformat(),
            }
            for p in Payment.objects.select_related('order')
            .filter(status__in=['FAILED', 'ABANDONED'])
            .order_by('-updated_at')[:10]
        ]

        return Response({
            'generated_at': now.isoformat(),
            'status': infra_payload['status'],
            'database': infra_payload['database'],
            'cache': infra_payload['cache'],
            'metrics': {
                'failed_payments_24h': failed_24h,
                'abandoned_payments_24h': abandoned_24h,
                'stale_pending_payments': stale_pending,
                'webhook_errors_24h': webhook_errors_24h,
                'stuck_orders_count': stuck_count,
                'audit_events_24h': AuditLog.objects.filter(created_at__gte=since_24h).count(),
            },
            'recent_payment_issues': recent_issues,
        })
