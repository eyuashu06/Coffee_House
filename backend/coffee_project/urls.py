from django.conf import settings
from django.contrib import admin
from django.urls import path, include, re_path
from django.views.static import serve
from drf_spectacular.views import SpectacularAPIView, SpectacularSwaggerView, SpectacularRedocView
from apps.core.views import AuditLogListView, HealthCheckView, LiveVersionView, SystemHealthView

v1_patterns = [
    path('health/', HealthCheckView.as_view(), name='health-check'),
    path('live-version/', LiveVersionView.as_view(), name='live-version'),
    path('audit-logs/', AuditLogListView.as_view(), name='audit-logs'),
    path('system-health/', SystemHealthView.as_view(), name='system-health'),
    path('', include('apps.accounts.urls')),
    path('', include('apps.orders.urls')),
    path('', include('apps.payments.urls')),
    path('', include('apps.menu.urls')),
    path('', include('apps.assistant.urls')),
    path('', include('apps.cart.urls')),
    path('', include('apps.reports.urls')),
    path('', include('api.urls')),
]

from django.http import HttpResponse, JsonResponse

def root_status_view(request):
    if request.method == 'HEAD':
        return HttpResponse(status=200, content_type='application/json')
    return JsonResponse({
        'status': 'online',
        'service': 'Coffee House Backend API',
        'version': 'v1',
        'endpoints': {
            'docs': '/api/docs/',
            'admin': '/admin/',
            'menu_items': '/api/v1/menu/items/',
            'categories': '/api/v1/menu/categories/',
            'assistant_chat': '/api/v1/assistant/message/',
        }
    })

urlpatterns = [
    path('', root_status_view, name='root-status'),
    path('admin/', admin.site.urls),
    # Versioned API routes. The namespace is what makes the two mounts below
    # unambiguous: `api/` was previously included un-namespaced, so its route names
    # landed in the global reverse dict and - being registered last - won every
    # reverse(), pointing generated URLs at the un-versioned alias. Namespacing each
    # mount means `reverse('v1:...')` and `reverse('unversioned:...')` are explicit
    # and no longer depend on include order.
    path('api/v1/', include((v1_patterns, 'v1'))),
    path('api/', include((v1_patterns, 'unversioned'))),  # Alias without version prefix
    # OpenAPI Schema & Docs
    path('api/schema/', SpectacularAPIView.as_view(), name='schema'),
    path('api/docs/', SpectacularSwaggerView.as_view(url_name='schema'), name='swagger-ui'),
    path('api/redoc/', SpectacularRedocView.as_view(url_name='schema'), name='redoc'),
]

# Menu photos live in MEDIA_ROOT but nothing ever served them: every item pointed at a
# /media/... URL that 404'd, and the frontend rewrite proxied the 404 back to the browser.
#
# `static()` is a no-op when DEBUG is off, so the media route is declared explicitly.
# A real deployment should put nginx in front of this, but silently dropping every menu
# photo is not a fix.
urlpatterns += [
    re_path(
        r'^media/(?P<path>.*)$',
        serve,
        {'document_root': settings.MEDIA_ROOT},
    ),
]
