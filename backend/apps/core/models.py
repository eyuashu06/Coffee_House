from django.conf import settings
from django.db import models


class AuditLog(models.Model):
    """
    Persistent audit trail of sensitive manager/admin/customer actions (SRS FR-D11).
    """

    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='audit_logs',
    )
    actor_username = models.CharField(max_length=150, blank=True, default='')
    actor_role = models.CharField(max_length=30, blank=True, default='')
    action = models.CharField(max_length=100, db_index=True)
    target_type = models.CharField(max_length=80, blank=True, default='', db_index=True)
    target_id = models.CharField(max_length=100, blank=True, default='')
    ip_address = models.CharField(max_length=64, blank=True, default='')
    details = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['action', 'created_at']),
            models.Index(fields=['target_type', 'created_at']),
        ]

    def __str__(self):
        who = self.actor_username or 'system'
        return f"[{self.created_at:%Y-%m-%d %H:%M}] {who} -> {self.action} ({self.target_type} #{self.target_id})"
