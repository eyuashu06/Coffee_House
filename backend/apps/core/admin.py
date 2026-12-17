from django.contrib import admin
from .models import AuditLog


@admin.register(AuditLog)
class AuditLogAdmin(admin.ModelAdmin):
    list_display = ('created_at', 'action', 'actor_username', 'actor_role', 'target_type', 'target_id', 'ip_address')
    list_filter = ('action', 'target_type', 'actor_role')
    search_fields = ('action', 'actor_username', 'target_id', 'target_type')
    readonly_fields = (
        'actor', 'actor_username', 'actor_role', 'action',
        'target_type', 'target_id', 'ip_address', 'details', 'created_at',
    )

    def has_add_permission(self, request):
        return False

    def has_delete_permission(self, request, obj=None):
        return False
