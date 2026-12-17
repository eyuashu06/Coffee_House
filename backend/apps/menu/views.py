import hashlib
import time
from urllib.parse import urlencode
from rest_framework import permissions, status, viewsets
from rest_framework.parsers import MultiPartParser, FormParser, JSONParser
from rest_framework.response import Response
from rest_framework.views import APIView
from django.db import models
from django.db.models import Sum, Q
from django.db.models.functions import Coalesce
from django.core.cache import cache
from apps.orders.workflow import PAID_STATUSES
from .models import Category, MenuItem, CafeSettings, CafeLocation, PromotionalEvent
from .serializers import (
    CategorySerializer,
    MenuItemSerializer,
    CafeSettingsSerializer,
    CafeLocationSerializer,
    PromotionalEventSerializer,
)
from apps.accounts.permissions import IsManager
from apps.core.audit import record_audit_event
from apps.core.live import bump_live_version

CATALOG_CACHE_VERSION_KEY = 'catalog_cache_version'
CATALOG_PRIMARY_PIN_KEY = 'catalog_primary_pin'


def _get_catalog_cache_version():
    """Return the active catalog cache generation without colliding after cache restarts."""
    return cache.get_or_set(CATALOG_CACHE_VERSION_KEY, lambda: int(time.time() * 1000), timeout=None)


def _bump_catalog_cache_version():
    """Invalidate catalog caches across all backend instances and pin reads briefly to Primary."""
    # Briefly pin catalog cache-miss rebuilds to Primary so replication lag never
    # writes pre-update rows into Redis under the new cache version.
    cache.set(CATALOG_PRIMARY_PIN_KEY, '1', timeout=5)
    try:
        cache.incr(CATALOG_CACHE_VERSION_KEY)
    except ValueError:
        cache.set(CATALOG_CACHE_VERSION_KEY, int(time.time() * 1000) + 1, timeout=None)


def _canonical_query_digest(request, allowed_params):
    """Hash only whitelisted query params to prevent cache-busting Redis floods."""
    pairs = []
    for key in sorted(allowed_params):
        val = request.query_params.get(key)
        if val is not None and val != '':
            pairs.append((key, str(val).strip()[:100]))
    canonical = urlencode(pairs)
    return hashlib.sha256(canonical.encode('utf-8')).hexdigest()[:16]


class CategoryViewSet(viewsets.ModelViewSet):
    queryset = Category.objects.filter(is_active=True).order_by('display_order', 'name')
    serializer_class = CategorySerializer

    def get_queryset(self):
        user = getattr(self.request, 'user', None)
        is_mgr = bool(user and user.is_authenticated and user.is_manager_or_admin())
        if is_mgr and (self.request.query_params.get('all') == 'true' or self.action != 'list'):
            qs = Category.objects.all().order_by('display_order', 'name')
        else:
            qs = Category.objects.filter(is_active=True).order_by('display_order', 'name')
        if cache.get(CATALOG_PRIMARY_PIN_KEY):
            qs = qs.using('default')
        return qs

    def get_permissions(self):
        if self.action in ['create', 'update', 'partial_update', 'destroy']:
            return [IsManager()]
        return [permissions.AllowAny()]

    def list(self, request, *args, **kwargs):
        if request.query_params.get('all') == 'true':
            return super().list(request, *args, **kwargs)
        version = _get_catalog_cache_version()
        qs_digest = _canonical_query_digest(request, ('page', 'page_size'))
        cache_key = f"categories_list_v{version}_{qs_digest}"
        cached_data = cache.get(cache_key)
        if cached_data is not None:
            resp = Response(cached_data)
            resp['Cache-Control'] = 'public, max-age=120, stale-while-revalidate=300'
            resp['X-Cache'] = 'HIT'
            return resp
        response = super().list(request, *args, **kwargs)
        if response.status_code == 200:
            cache.set(cache_key, response.data, timeout=120)
            response['Cache-Control'] = 'public, max-age=120, stale-while-revalidate=300'
            response['X-Cache'] = 'MISS'
        return response

    def perform_create(self, serializer):
        instance = serializer.save()
        _bump_catalog_cache_version()
        bump_live_version('menu')
        record_audit_event(
            'category.created',
            actor=self.request.user,
            target_type='Category',
            target_id=instance.pk,
            details={'name': instance.name},
            request=self.request,
        )

    def perform_update(self, serializer):
        instance = serializer.save()
        _bump_catalog_cache_version()
        bump_live_version('menu')
        record_audit_event(
            'category.updated',
            actor=self.request.user,
            target_type='Category',
            target_id=instance.pk,
            details={'name': instance.name},
            request=self.request,
        )

    def destroy(self, request, *args, **kwargs):
        instance = self.get_object()
        if instance.items.exists():
            return Response(
                {
                    'error': 'Cannot delete a category that still has menu items. '
                             'Reassign or delete its items first, or deactivate the category instead.'
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        return super().destroy(request, *args, **kwargs)

    def perform_destroy(self, instance):
        cat_id = instance.pk
        cat_name = instance.name
        super().perform_destroy(instance)
        _bump_catalog_cache_version()
        bump_live_version('menu')
        record_audit_event(
            'category.deleted',
            actor=self.request.user,
            target_type='Category',
            target_id=cat_id,
            details={'name': cat_name},
            request=self.request,
        )


class MenuItemViewSet(viewsets.ModelViewSet):
    """
    Read access for everyone (customer menu + manager menu tab).
    Writes (create, update, delete, availability toggles) restricted to managers/admins.
    Supports both JSON payloads and multipart/form-data for image file uploads.
    """
    serializer_class = MenuItemSerializer
    parser_classes = [MultiPartParser, FormParser, JSONParser]
    queryset = (
        MenuItem.objects.select_related('category')
        .prefetch_related('variants', 'add_ons')
        .order_by('category__display_order', 'name')
    )

    def get_queryset(self):
        qs = (
            MenuItem.objects.select_related('category')
            .prefetch_related('variants', 'add_ons')
            .annotate(
                popularity_count=Coalesce(
                    Sum(
                        'orderitem__quantity',
                        filter=Q(orderitem__order__status__in=list(PAID_STATUSES)),
                    ),
                    0,
                )
            )
        )
        if cache.get(CATALOG_PRIMARY_PIN_KEY):
            qs = qs.using('default')
        category = self.request.query_params.get('category')
        search = (self.request.query_params.get('search') or '').strip()[:100]
        available = self.request.query_params.get('available')
        ordering = (self.request.query_params.get('ordering') or '').strip()
        if category and category != 'all':
            qs = qs.filter(category__slug=category)
        if search:
            qs = qs.filter(models.Q(name__icontains=search) | models.Q(description__icontains=search))
        if available == 'true':
            qs = qs.filter(is_available=True)
        if ordering in ('price_asc', 'base_price_etb'):
            return qs.order_by('base_price_etb', 'name')
        if ordering in ('price_desc', '-base_price_etb'):
            return qs.order_by('-base_price_etb', 'name')
        if ordering == 'popular':
            return qs.order_by('-is_popular', '-popularity_count', '-is_signature', 'name')
        if ordering == 'newest':
            return qs.order_by('-is_new', '-created_at', '-id')
        return qs.order_by('category__display_order', 'name')

    def get_permissions(self):
        if self.action in ['create', 'update', 'partial_update', 'destroy']:
            return [IsManager()]
        return [permissions.AllowAny()]

    def list(self, request, *args, **kwargs):
        version = _get_catalog_cache_version()
        qs_digest = _canonical_query_digest(
            request, ('category', 'search', 'available', 'ordering', 'page', 'page_size')
        )
        cache_key = f"menu_items_list_v{version}_{qs_digest}"
        cached_data = cache.get(cache_key)
        if cached_data is not None:
            resp = Response(cached_data)
            resp['Cache-Control'] = 'public, max-age=60, stale-while-revalidate=180'
            resp['X-Cache'] = 'HIT'
            return resp

        response = super().list(request, *args, **kwargs)
        if response.status_code == 200:
            cache.set(cache_key, response.data, timeout=60)
            response['Cache-Control'] = 'public, max-age=60, stale-while-revalidate=180'
            response['X-Cache'] = 'MISS'
        return response

    def perform_create(self, serializer):
        instance = serializer.save()
        _bump_catalog_cache_version()
        bump_live_version('menu')
        record_audit_event(
            'menu_item.created',
            actor=self.request.user,
            target_type='MenuItem',
            target_id=instance.pk,
            details={'name': instance.name, 'price_etb': str(instance.price_etb)},
            request=self.request,
        )

    def perform_update(self, serializer):
        instance = serializer.save()
        _bump_catalog_cache_version()
        bump_live_version('menu')
        record_audit_event(
            'menu_item.updated',
            actor=self.request.user,
            target_type='MenuItem',
            target_id=instance.pk,
            details={
                'name': instance.name,
                'price_etb': str(instance.price_etb),
                'is_available': instance.is_available,
            },
            request=self.request,
        )

    def destroy(self, request, *args, **kwargs):
        instance = self.get_object()
        if instance.items.exists():
            return Response(
                {
                    'error': 'Cannot delete a category that still has menu items. '
                             'Reassign or delete its items first, or deactivate the category instead.'
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        return super().destroy(request, *args, **kwargs)

    def perform_destroy(self, instance):
        item_id = instance.pk
        item_name = instance.name
        super().perform_destroy(instance)
        _bump_catalog_cache_version()
        bump_live_version('menu')
        record_audit_event(
            'menu_item.deleted',
            actor=self.request.user,
            target_type='MenuItem',
            target_id=item_id,
            details={'name': item_name},
            request=self.request,
        )


class CafeSettingsView(APIView):
    """
    Retrieve and update Cafe brand identity (name, tagline, phone, hours, etc.).
    """
    def get_permissions(self):
        if self.request.method in ['PUT', 'PATCH', 'POST']:
            return [IsManager()]
        return [permissions.AllowAny()]

    def get(self, request):
        settings_obj, _ = CafeSettings.objects.get_or_create(id=1)
        serializer = CafeSettingsSerializer(settings_obj)
        return Response(serializer.data)

    def patch(self, request):
        settings_obj, _ = CafeSettings.objects.get_or_create(id=1)
        serializer = CafeSettingsSerializer(settings_obj, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        try:
            from apps.orders.models import RestaurantSettings
            rs = RestaurantSettings.get_settings()
            if 'opening_hours' in request.data:
                rs.opening_hours = request.data['opening_hours']
            if 'primary_phone' in request.data:
                rs.contact_phone = request.data['primary_phone']
            if 'contact_email' in request.data:
                rs.contact_email = request.data['contact_email']
            rs.save()
        except Exception:
            pass
        bump_live_version('menu')
        record_audit_event(
            'cafe_settings.updated',
            actor=request.user,
            target_type='CafeSettings',
            target_id=settings_obj.pk,
            details={'fields': sorted(request.data.keys())},
            request=request,
        )
        return Response(serializer.data)

    def put(self, request):
        return self.patch(request)


class CafeLocationViewSet(viewsets.ModelViewSet):
    """
    Manage Cafe branch locations (Piassa flagship, Bole branch, etc.).
    """
    serializer_class = CafeLocationSerializer
    queryset = CafeLocation.objects.all().order_by('display_order', '-is_primary', 'id')

    def get_queryset(self):
        qs = CafeLocation.objects.all()
        # Public visitors only see active locations; managers see all
        user = self.request.user
        if not (user and user.is_authenticated and getattr(user, 'role', '') in ['MANAGER', 'ADMIN']):
            qs = qs.filter(is_active=True)
        return qs.order_by('display_order', '-is_primary', 'id')

    def get_permissions(self):
        if self.action in ['create', 'update', 'partial_update', 'destroy']:
            return [IsManager()]
        return [permissions.AllowAny()]

    def perform_create(self, serializer):
        is_primary = serializer.validated_data.get('is_primary', False)
        if is_primary:
            CafeLocation.objects.filter(is_primary=True).update(is_primary=False)
            try:
                from apps.orders.models import RestaurantSettings
                rs = RestaurantSettings.get_settings()
                rs.address = f"{serializer.validated_data.get('address', '')}, {serializer.validated_data.get('city', 'Addis Ababa')}"
                rs.save()
            except Exception:
                pass
        serializer.save()

    def perform_update(self, serializer):
        is_primary = serializer.validated_data.get('is_primary', False)
        if is_primary:
            CafeLocation.objects.filter(is_primary=True).exclude(pk=serializer.instance.pk).update(is_primary=False)
            try:
                from apps.orders.models import RestaurantSettings
                rs = RestaurantSettings.get_settings()
                addr = serializer.validated_data.get('address') or serializer.instance.address
                city = serializer.validated_data.get('city') or serializer.instance.city
                rs.address = f"{addr}, {city}"
                rs.save()
            except Exception:
                pass
        serializer.save()


class PromotionalEventViewSet(viewsets.ModelViewSet):
    """
    Create and manage live event ads, seasonal announcements, and percentage
    discounts for the storefront and checkout.
    """
    serializer_class = PromotionalEventSerializer
    queryset = PromotionalEvent.objects.all()

    def get_queryset(self):
        from django.utils import timezone
        qs = PromotionalEvent.objects.all()
        user = self.request.user
        is_staff = bool(user and user.is_authenticated and getattr(user, 'role', '') in ['MANAGER', 'ADMIN'])
        if is_staff and self.request.query_params.get('all') == 'true':
            return qs.order_by('-is_active', '-created_at')
        now = timezone.now()
        return (
            qs.filter(is_active=True)
            .filter(models.Q(starts_at__isnull=True) | models.Q(starts_at__lte=now))
            .filter(models.Q(ends_at__isnull=True) | models.Q(ends_at__gte=now))
            .order_by('-created_at')
        )

    def get_permissions(self):
        if self.action in ['create', 'update', 'partial_update', 'destroy']:
            return [IsManager()]
        return [permissions.AllowAny()]