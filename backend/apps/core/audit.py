"""
Structured audit trail helpers for sensitive staff and customer actions (SRS FR-D11).

Emits JSON-formatted events on the ``buna_hub.audit`` logger so container log
collectors (Loki/Grafana/CloudWatch) and APM tools can index actor, action,
target, and non-PII change metadata without coupling business transactions to a
blocking sink.
"""

import json
import logging
from datetime import datetime, timezone

audit_logger = logging.getLogger('buna_hub.audit')


def _extract_client_ip(request):
    """Best-effort client IP extraction respecting X-Forwarded-For."""
    if request is None:
        return None
    meta = getattr(request, 'META', {}) or {}
    xff = meta.get('HTTP_X_FORWARDED_FOR', '')
    if xff:
        return xff.split(',')[0].strip()
    return meta.get('REMOTE_ADDR')


def record_audit_event(
    action,
    actor=None,
    target_type='',
    target_id='',
    details=None,
    request=None,
):
    """Emit a structured JSON audit record for a sensitive state change."""
    try:
        is_auth = bool(actor and getattr(actor, 'is_authenticated', False))
        payload = {
            'timestamp': datetime.now(timezone.utc).isoformat(),
            'action': str(action),
            'actor_id': getattr(actor, 'id', None) if is_auth else None,
            'actor_username': getattr(actor, 'username', None) if is_auth else None,
            'actor_role': getattr(actor, 'role', None) if is_auth else None,
            'target_type': str(target_type),
            'target_id': str(target_id),
            'ip': _extract_client_ip(request),
            'details': details if isinstance(details, dict) else {},
        }
        audit_logger.info(json.dumps(payload, default=str, sort_keys=True))

        # Best-effort DB persistence so Manager/Owner dashboard can browse audit history (FR-D11).
        try:
            from django.contrib.auth import get_user_model
            from apps.core.models import AuditLog

            UserModel = get_user_model()
            actor_obj = actor if (is_auth and isinstance(actor, UserModel) and getattr(actor, 'pk', None)) else None
            AuditLog.objects.create(
                actor=actor_obj,
                actor_username=(payload['actor_username'] or '')[:150],
                actor_role=(payload['actor_role'] or '')[:30],
                action=payload['action'][:100],
                target_type=payload['target_type'][:80],
                target_id=payload['target_id'][:100],
                ip_address=(payload['ip'] or '')[:64],
                details=payload['details'],
            )
        except Exception:
            pass
    except Exception:
        # Audit emission must never break primary order/payment workflows.
        pass
