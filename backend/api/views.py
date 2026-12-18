from rest_framework import viewsets, status
from rest_framework.permissions import AllowAny
from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework.decorators import action
from django.db import models
from django.db.models import Sum
from datetime import date, timedelta
from .models import Category, CoffeeItem, Order, KnowledgeBase, TableReservation
from .serializers import CategorySerializer, CoffeeItemSerializer, OrderSerializer, KnowledgeBaseSerializer, TableReservationSerializer
from .rag_engine import CoffeeSommelierRAG
from apps.assistant.reservations import (
    check_availability,
    max_advance_days,
    max_guests,
    suggest_alternative_times,
)
from apps.core.audit import record_audit_event
from apps.core.live import bump_live_version

class CategoryViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = Category.objects.all()
    serializer_class = CategorySerializer

class LegacyWritePermissionMixin:
    """
    The legacy menu/order tables are read-only to everyone but staff.

    These viewsets are bare `ModelViewSet`s, so with no `permission_classes` they
    inherited the project default of `IsAuthenticatedOrReadOnly` - a rule written for
    the live endpoints, where each view overrides it per action. The result was that
    any signed-in customer could POST a row into `api.CoffeeItem` or `api.Order` with
    a price entirely of their own choosing (this app resolves nothing server-side,
    unlike apps.orders), or DELETE one. The live menu and orders are unaffected, but
    it is a free write surface on a money table and nothing needs it: the tables are
    seeded, not edited, through the running app.

    Reads stay as they were - public for the menu, owner-scoped for orders - so
    `get_permissions` only narrows the write actions.
    """

    WRITE_ACTIONS = {'create', 'update', 'partial_update', 'destroy'}

    def get_permissions(self):
        from apps.accounts.permissions import IsManager

        if self.action in self.WRITE_ACTIONS:
            return [IsManager()]
        return super().get_permissions()


class CoffeeItemViewSet(LegacyWritePermissionMixin, viewsets.ModelViewSet):
    queryset = CoffeeItem.objects.all()
    serializer_class = CoffeeItemSerializer

    def get_queryset(self):
        queryset = CoffeeItem.objects.all()
        category = self.request.query_params.get('category', None)
        search = self.request.query_params.get('search', None)

        if category and category != 'all':
            queryset = queryset.filter(category__slug=category)
        if search:
            queryset = queryset.filter(
                models.Q(name__icontains=search) |
                models.Q(description__icontains=search) |
                models.Q(tasting_notes__icontains=search) |
                models.Q(origin__icontains=search) |
                models.Q(category__name__icontains=search) |
                models.Q(category__slug__icontains=search)
            )
        return queryset

class OrderViewSet(LegacyWritePermissionMixin, viewsets.ModelViewSet):
    serializer_class = OrderSerializer

    def get_queryset(self):
        user = self.request.user
        if user.is_authenticated:
            if user.role in ['MANAGER', 'ADMIN'] or user.is_superuser:
                return Order.objects.all().order_by('-created_at')
            return Order.objects.filter(user=user).order_by('-created_at')
        # Anonymous callers get nothing: "guest orders live in the session" is not a
        # thing here, and returning every order to an unauthenticated caller leaked
        # every customer's name, phone and address.
        return Order.objects.none()

    def perform_create(self, serializer):
        if self.request.user.is_authenticated:
            serializer.save(user=self.request.user)
        else:
            serializer.save()

class SommelierRAGView(APIView):
    """
    Legacy AI sommelier endpoint.

    Receives JSON: { "query": "user question" }
    Returns JSON: { "answer": "...", "recommendations": [...], "sources": [...] }

    Deprecated in favour of /api/v1/assistant/message/, which this now delegates
    to. It forwards the caller so the sign-in gate applies here too - otherwise
    this endpoint would be a way around it.
    """
    permission_classes = [AllowAny]

    def post(self, request):
        query = request.data.get('query', '').strip()
        if not query:
            return Response({'error': 'Query string is required.'}, status=status.HTTP_400_BAD_REQUEST)

        rag = CoffeeSommelierRAG()
        user = request.user if request.user and request.user.is_authenticated else None
        result = rag.generate_response(query, user=user)
        return Response(result, status=status.HTTP_200_OK)

class AnalyticsAPIView(APIView):
    """Live revenue/throughput figures for the manager dashboard."""

    # Money counts only for orders that were actually paid for.
    PAID_STATUSES = ['PLACED', 'ACCEPTED', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY', 'COMPLETED']

    def get(self, request):
        # Distinguish "we don't know who you are" from "we know, and you may not
        # see this". Conflating them made an expired access cookie look like a
        # permissions bug and stopped the frontend from ever attempting a token
        # refresh -- 401 is the signal the client retries on, 403 is terminal.
        if not request.user.is_authenticated:
            return Response(
                {'detail': 'Authentication credentials were not provided.'},
                status=status.HTTP_401_UNAUTHORIZED,
            )
        if not request.user.is_manager_or_admin():
            return Response({'error': 'Manager permission required.'}, status=status.HTTP_403_FORBIDDEN)

        from django.db.models import Avg, Count
        from django.db.models.functions import TruncDate
        from django.utils import timezone as dj_timezone
        from apps.orders.models import Order as AppOrder
        from apps.orders.workflow import CLOSED_STATUSES
        from apps.payments.models import Payment

        now = dj_timezone.localtime()
        today = now.date()
        month_start = today.replace(day=1)

        paid_qs = AppOrder.objects.filter(status__in=self.PAID_STATUSES)

        # All-time totals so recorded historical sales are never hidden
        total_orders_count = paid_qs.count()
        total_revenue = paid_qs.aggregate(total=Sum('total_amount_etb'))['total'] or 0

        # Successful payments totals
        payments_qs = Payment.objects.filter(status='SUCCESS')
        payments_total = payments_qs.aggregate(total=Sum('amount_etb'))['total'] or 0
        payments_count = payments_qs.count()

        # Trailing 30 days revenue (avoids 0.00 right after month boundary rollover)
        last_30_start = today - timedelta(days=29)
        last_30_orders = paid_qs.filter(created_at__date__gte=last_30_start)
        last_30_revenue = last_30_orders.aggregate(total=Sum('total_amount_etb'))['total'] or 0

        daily_orders = paid_qs.filter(created_at__date=today)
        monthly_orders = paid_qs.filter(created_at__date__gte=month_start)

        daily_revenue = daily_orders.aggregate(total=Sum('total_amount_etb'))['total'] or 0
        monthly_revenue = monthly_orders.aggregate(total=Sum('total_amount_etb'))['total'] or 0

        # If current calendar month has no orders yet, fall back to last 30 days
        display_monthly_revenue = monthly_revenue if monthly_revenue > 0 else (last_30_revenue if last_30_revenue > 0 else total_revenue)
        display_monthly_orders = monthly_orders.count() if monthly_orders.exists() else (last_30_orders.count() if last_30_orders.exists() else total_orders_count)

        avg_ticket = (
            monthly_orders.aggregate(avg=Avg('total_amount_etb'))['avg']
            or last_30_orders.aggregate(avg=Avg('total_amount_etb'))['avg']
            or paid_qs.aggregate(avg=Avg('total_amount_etb'))['avg']
            or 0
        )

        # Orders currently being worked on (not finished, not cancelled, not expired)
        live_orders = AppOrder.objects.exclude(status__in=CLOSED_STATUSES)
        in_kitchen = AppOrder.objects.filter(status__in=['ACCEPTED', 'PREPARING'])
        awaiting_payment = AppOrder.objects.filter(status='PENDING_PAYMENT').count()

        # Revenue for the last 7 days (oldest first)
        week_start = today - timedelta(days=6)
        weekly_rows = (
            paid_qs.filter(created_at__date__gte=week_start)
            .annotate(day=TruncDate('created_at'))
            .values('day')
            .annotate(revenue=Sum('total_amount_etb'), orders=Count('id'))
            .order_by('day')
        )
        weekly_map = {row['day']: row for row in weekly_rows}
        weekly = []
        for offset in range(7):
            day = week_start + timedelta(days=offset)
            row = weekly_map.get(day)
            weekly.append({
                'day': day.isoformat(),
                'revenue': float(row['revenue']) if row else 0.0,
                'orders': row['orders'] if row else 0,
            })

        # 30-day series for extended chart visibility
        thirty_day_rows = (
            paid_qs.filter(created_at__date__gte=last_30_start)
            .annotate(day=TruncDate('created_at'))
            .values('day')
            .annotate(revenue=Sum('total_amount_etb'), orders=Count('id'))
            .order_by('day')
        )
        thirty_day_map = {row['day']: row for row in thirty_day_rows}
        monthly_series = []
        for offset in range(30):
            day = last_30_start + timedelta(days=offset)
            row = thirty_day_map.get(day)
            monthly_series.append({
                'day': day.isoformat(),
                'revenue': float(row['revenue']) if row else 0.0,
                'orders': row['orders'] if row else 0,
            })

        # Revenue by payment method actually collected (settled payments only)
        method_rows = (
            Payment.objects.filter(status='SUCCESS')
            .values('payment_method')
            .annotate(revenue=Sum('amount_etb'), payments=Count('id'))
            .order_by('-revenue')
        )

        # Long-wait / stuck-order alerts for active paid orders (SRS FR-D12)
        long_wait_orders = []
        active_paid = AppOrder.objects.filter(
            status__in=['PLACED', 'ACCEPTED', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY']
        ).order_by('created_at')[:100]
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
                long_wait_orders.append({
                    'id': active_order.id,
                    'order_number': active_order.order_number,
                    'status': active_order.status,
                    'order_type': active_order.order_type,
                    'contact_name': active_order.contact_name,
                    'elapsed_minutes': elapsed_min,
                    'threshold_minutes': threshold,
                })
        long_wait_orders.sort(key=lambda item: item['elapsed_minutes'], reverse=True)

        return Response({
            'generated_at': now.isoformat(),
            'daily_revenue': float(daily_revenue),
            'monthly_revenue': float(display_monthly_revenue),
            'total_revenue': float(total_revenue or payments_total),
            'total_payments_revenue': float(payments_total),
            'last_30_days_revenue': float(last_30_revenue),
            'daily_orders_count': daily_orders.count(),
            'monthly_orders_count': display_monthly_orders,
            'total_orders_count': total_orders_count,
            'total_payments_count': payments_count,
            'average_order_value': float(avg_ticket),
            'live_orders_count': live_orders.count(),
            'in_kitchen_count': in_kitchen.count(),
            'awaiting_payment_count': awaiting_payment,
            'long_wait_count': len(long_wait_orders),
            'long_wait_orders': long_wait_orders[:15],
            'weekly': weekly,
            'monthly_series': monthly_series,
            'by_payment_method': [
                {
                    'method': row['payment_method'],
                    'revenue': float(row['revenue']),
                    'payments': row['payments'],
                }
                for row in method_rows
            ],
        })

class TableReservationViewSet(viewsets.ModelViewSet):
    serializer_class = TableReservationSerializer

    def get_queryset(self):
        user = self.request.user
        search = self.request.query_params.get('search', '').strip()
        code = self.request.query_params.get('order_code', '').strip() or search

        if not user or not user.is_authenticated:
            # Allow guest lookup of an exact reservation code on list without exposing entire list
            if self.action == 'list' and code and (code.upper().startswith('RES-') or len(code) >= 6):
                return TableReservation.objects.filter(order_code__iexact=code)
            return TableReservation.objects.none()

        if user.role in ['MANAGER', 'ADMIN'] or user.is_superuser:
            qs = TableReservation.objects.all()
        else:
            if self.action == 'list' and code and code.upper().startswith('RES-'):
                qs = TableReservation.objects.filter(models.Q(user=user) | models.Q(order_code__iexact=code))
            else:
                qs = TableReservation.objects.filter(user=user)

        if search and self.action == 'list':
            qs = qs.filter(
                models.Q(order_code__icontains=search)
                | models.Q(name__icontains=search)
                | models.Q(contact_phone__icontains=search)
            )
        return qs.order_by('-created_at')

    def get_permissions(self):
        from rest_framework import permissions
        from apps.accounts.permissions import IsManager
        # Reading by exact reservation code (`list`) and checking slot availability
        # (`availability`) stay public. Creating or retrieving own reservations requires
        # an authenticated account; updating or deleting reservations is staff-only.
        if self.action in ['list', 'availability']:
            return [permissions.AllowAny()]
        if self.action in ['update', 'partial_update', 'destroy']:
            return [IsManager()]
        return [permissions.IsAuthenticated()]

    @action(detail=False, methods=['get'])
    def availability(self, request):
        """
        Is a table free at this time? The web booking form calls this before it lets
        someone submit, and the assistant already refuses - without it the web path
        could double-book every slot the assistant protected.
        """
        date_str = request.query_params.get('date')
        time_str = request.query_params.get('time')
        guests = request.query_params.get('guests')

        try:
            guests = int(guests) if guests not in (None, '') else None
        except (TypeError, ValueError):
            return Response({'available': False, 'reason': 'invalid_guests'},
                            status=status.HTTP_400_BAD_REQUEST)

        ok, reason = check_availability(date_str, time_str, guests)
        payload = {'available': ok, 'reason': reason}
        if not ok and reason == 'fully_booked':
            payload['alternatives'] = suggest_alternative_times(date_str, time_str, guests)
        return Response(payload, status=status.HTTP_200_OK)

    def create(self, request, *args, **kwargs):
        """
        Availability is enforced on the write path too: the form being bypassable must
        not mean the database accepts a booking for a full slot.
        """
        from django.utils import timezone as dj_timezone
        from rest_framework import status as drf_status
        from rest_framework.response import Response as DRFResponse
        from apps.assistant.reservations import parse_iso_datetime

        date_time = request.data.get('date_time')
        party_size = request.data.get('party_size')

        if not request.user or not request.user.is_authenticated:
            return DRFResponse(
                {'detail': 'Please verify your phone number with OTP or sign in before reserving a table.'},
                status=drf_status.HTTP_401_UNAUTHORIZED,
            )

        missing = {}
        if not str(request.data.get('name') or '').strip():
            missing['name'] = ['Tell us the name for the booking.']
        if not str(request.data.get('contact_phone') or getattr(request.user, 'phone', '') or '').strip():
            missing['contact_phone'] = ['A phone number lets us confirm your table.']
        if missing:
            return DRFResponse(missing, status=drf_status.HTTP_400_BAD_REQUEST)

        try:
            party_size = int(party_size)
        except (TypeError, ValueError):
            return DRFResponse(
                {'party_size': ['Enter how many guests are coming.']},
                status=drf_status.HTTP_400_BAD_REQUEST,
            )

        if party_size < 1:
            return DRFResponse(
                {'party_size': ['A table needs at least one guest.']},
                status=drf_status.HTTP_400_BAD_REQUEST,
            )

        when = parse_iso_datetime(date_time) if date_time else None

        if when is None:
            if date_time:
                return DRFResponse(
                    {'date_time': ['Use the format YYYY-MM-DDTHH:MM.']},
                    status=drf_status.HTTP_400_BAD_REQUEST,
                )
            return DRFResponse(
                {'date_time': ['Choose a date and time for the table.']},
                status=drf_status.HTTP_400_BAD_REQUEST,
            )

        if when < dj_timezone.now():
            return DRFResponse(
                {'date_time': ['That time has already passed. Pick a slot in the future.']},
                status=drf_status.HTTP_400_BAD_REQUEST,
            )

        advance_days = max_advance_days()
        max_allowed_date = dj_timezone.localdate() + timedelta(days=advance_days)
        if dj_timezone.localtime(when).date() > max_allowed_date:
            return DRFResponse(
                {'date_time': [f'Reservations can only be booked up to {advance_days} days in advance.']},
                status=drf_status.HTTP_400_BAD_REQUEST,
            )

        ok, reason = check_availability(
            when.date().isoformat(), when.strftime('%H:%M'), party_size,
        )
        if not ok:
            message = {
                'too_large': f'We seat up to {max_guests()} guests per table. '
                             'Please book two tables or contact us for a group.',
                'too_far_in_advance': f'Reservations can only be booked up to {advance_days} days in advance.',
                'fully_booked': 'That slot is fully booked.',
                'invalid_datetime': 'That date and time could not be read.',
                'past_date': 'That time has already passed. Pick a slot in the future.',
            }.get(reason, 'That slot is not available.')
            response = {'date_time': [message], 'reason': reason}
            if reason == 'fully_booked':
                response['alternatives'] = suggest_alternative_times(
                    when.date().isoformat(), when.strftime('%H:%M'), party_size,
                )
            return DRFResponse(response, status=drf_status.HTTP_409_CONFLICT)

        return super().create(request, *args, **kwargs)

    def perform_create(self, serializer):
        save_kwargs = {}
        if self.request.user.is_authenticated:
            save_kwargs['user'] = self.request.user
            if not self.request.user.is_manager_or_admin():
                save_kwargs['status'] = 'PENDING'
        else:
            save_kwargs['status'] = 'PENDING'
        instance = serializer.save(**save_kwargs)
        bump_live_version('reservations')
        record_audit_event(
            'reservation.created',
            actor=self.request.user,
            target_type='TableReservation',
            target_id=getattr(instance, 'order_code', None) or instance.pk,
            details={'party_size': instance.party_size},
            request=self.request,
        )

    def perform_update(self, serializer):
        instance = serializer.save()
        bump_live_version('reservations')
        record_audit_event(
            'reservation.updated',
            actor=self.request.user,
            target_type='TableReservation',
            target_id=getattr(instance, 'order_code', None) or instance.pk,
            details={'status': getattr(instance, 'status', None)},
            request=self.request,
        )

    def perform_destroy(self, instance):
        res_id = getattr(instance, 'order_code', None) or instance.pk
        super().perform_destroy(instance)
        bump_live_version('reservations')
        record_audit_event(
            'reservation.deleted',
            actor=self.request.user,
            target_type='TableReservation',
            target_id=res_id,
            request=self.request,
        )
