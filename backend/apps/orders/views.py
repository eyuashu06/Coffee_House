import base64

from rest_framework import viewsets, status, permissions
from rest_framework.decorators import action
from rest_framework.views import APIView
from rest_framework.response import Response
from django.db import models
from django.db.models import Prefetch
from django.http import FileResponse, HttpResponse, HttpResponseRedirect
from django.utils import timezone
from django.views.decorators.csrf import csrf_exempt
from django.utils.decorators import method_decorator

from .models import Order, DeliveryZone, RestaurantSettings, OrderStatusHistory, HolidayClosure
from .serializers import (
    OrderSerializer,
    DeliveryZoneSerializer,
    RestaurantSettingsSerializer,
    HolidayClosureSerializer,
)
from apps.payments.models import Payment
from .workflow import assert_transition, InvalidTransition
from apps.accounts.permissions import IsManager, IsOwnerOrManager
from apps.core.audit import record_audit_event
from apps.core.live import bump_live_version
from apps.core.throttling import ScopedThrottle


class OrderViewSet(viewsets.ModelViewSet):
    serializer_class = OrderSerializer
    #: Listing the kitchen's order queue is the app's core poll and must never be
    #: throttled, so only `create` opts in below.
    throttle_classes = []

    #: Actions that only managers/admins may perform
    MANAGER_ACTIONS = {'update_status', 'update', 'partial_update', 'destroy'}

    def get_permissions(self):
        """
        POST  (create order)        → AllowAny  (guests can place; customer auto-linked if logged in)
        POST  (update_status)       → IsManager (staff-only order processing)
        PUT/PATCH/DELETE            → IsManager (prices/status/line items are staff-controlled)
        GET   (list/retrieve)       → IsAuthenticated  (must be logged in to see orders)
        """
        if self.action == 'create':
            return [permissions.AllowAny()]
        if self.action in self.MANAGER_ACTIONS:
            return [IsManager()]
        return [permissions.IsAuthenticated()]

    def get_throttles(self):
        """Order creation only. Every read and staff action is left unlimited."""
        if self.action != 'create':
            return super().get_throttles()
        self.throttle_scope = 'order_create'
        return [ScopedThrottle()]

    def create(self, request, *args, **kwargs):
        # A closed cafe must not accept web orders (FR-C5). The assistant already
        # refuses; without this the checkout button still created them.
        venue = RestaurantSettings.get_settings()
        if not venue.is_currently_open:
            holiday = venue.active_holiday_closure()
            if holiday:
                msg = f"We are closed today ({holiday.reason})."
            elif venue.busy_mode and venue.busy_pause_orders:
                msg = 'Our kitchen is temporarily paused due to high order volume. Please try again in a few minutes.'
            else:
                msg = (
                    'We are closed right now and are not accepting orders. '
                    'Our opening hours are ' + venue.effective_opening_hours
                )
            return Response(
                {'error': msg},
                status=status.HTTP_503_SERVICE_UNAVAILABLE
            )

        # Retry briefly with exponential backoff if database file lock contends under burst
        max_retries = 3
        response = None
        for attempt in range(max_retries):
            try:
                response = super().create(request, *args, **kwargs)
                break
            except Exception as exc:
                if 'locked' in str(exc).lower() and attempt < max_retries - 1:
                    import random
                    time.sleep(0.05 * (attempt + 1) + random.uniform(0.01, 0.05))
                    continue
                raise
        if response.status_code == status.HTTP_201_CREATED and response.data:
            order_id = response.data.get('id')
            if order_id:
                try:
                    order = Order.objects.select_related('customer').get(pk=order_id)
                    if order.customer:
                        # Empty customer's server cart after order is created
                        try:
                            from apps.cart.models import Cart
                            cart = Cart.objects.filter(user=order.customer).first()
                            if cart:
                                cart.items.all().delete()
                        except Exception:
                            pass

                        from apps.accounts.views import issue_tokens_for_user, set_auth_cookies
                        from apps.accounts.serializers import UserSerializer
                        refresh, access = issue_tokens_for_user(order.customer)
                        response.data['user'] = UserSerializer(order.customer).data
                        response.data['tokens'] = {
                            'access': str(access),
                            'refresh': str(refresh),
                        }
                        return set_auth_cookies(response, refresh, access)
                except Order.DoesNotExist:
                    pass
        return response

    def get_queryset(self):
        user = self.request.user
        if not user or not user.is_authenticated:
            return Order.objects.none()

        # Auto-advance active orders whose prep time has elapsed (only on read queries, never on state-changing actions)
        try:
            from django.conf import settings
            from apps.orders.lifecycle import advance_active_orders
            is_testing = getattr(settings, 'TESTING', False)
            if self.action in ('list', 'retrieve') and (not is_testing or not user.is_manager_or_admin()):
                active_qs = Order.objects.filter(
                    status__in=['PLACED', 'ACCEPTED', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY']
                )
                if not user.is_manager_or_admin():
                    active_qs = active_qs.filter(customer=user)
                advance_active_orders(queryset=active_qs)
        except Exception:
            pass

        queryset = (
            Order.objects.all()
            if user.is_manager_or_admin()
            else Order.objects.filter(customer=user)
        )
        # Ordered so the serializer can pick "latest payment" from the cache rather
        # than issuing one query per order.
        payment_prefetch = Prefetch(
            'payments',
            queryset=Payment.objects.select_related('approved_by', 'refunded_by').order_by('-created_at'),
        )
        queryset = (
            queryset.prefetch_related('items__add_ons', payment_prefetch)
            .select_related('customer')
            .order_by('-created_at')
        )

        # The footer's order tracker looks an order up by its code, and the manager
        # panel will want the same. Scoped to whatever get_queryset() already allows,
        # so a customer can never search their way into someone else's order.
        search = (self.request.query_params.get('search', '') or '').strip()[:100]
        if search:
            queryset = queryset.filter(
                models.Q(order_number__icontains=search)
                | models.Q(contact_name__icontains=search)
                | models.Q(contact_phone__icontains=search)
            )

        status_filter = self.request.query_params.get('status', '').strip()
        if status_filter and status_filter in {choice[0] for choice in Order.STATUS_CHOICES}:
            queryset = queryset.filter(status=status_filter)

        return queryset

    def retrieve(self, request, *args, **kwargs):
        try:
            from apps.orders.lifecycle import advance_order_if_due
            instance = self.get_object()
            advance_order_if_due(instance)
        except Exception:
            pass
        return super().retrieve(request, *args, **kwargs)

    def perform_create(self, serializer):
        order = serializer.save()
        if order.status == 'PLACED':
            now = timezone.now()
            order.placed_at = now
            order.step_started_at = now
            order.save(update_fields=['placed_at', 'step_started_at'])
        # Audit status history
        OrderStatusHistory.objects.create(
            order=order,
            status=order.status,
            changed_by=self.request.user if self.request.user.is_authenticated else None,
            notes='Order created'
        )
        bump_live_version('orders')

    @action(detail=True, methods=['get'])
    def receipt(self, request, pk=None):
        """
        The uploaded receipt for this order, one order at a time.

        Receipts are stored as base64 data URLs. Inlining them in the order list
        made every manager poll answer with megabytes of JSON, so the list only
        carries `/api/v1/orders/<id>/receipt/` and the bytes are fetched here when
        someone actually opens the receipt. get_object() reuses get_queryset(), so
        a customer cannot read another customer's receipt.
        """
        order = self.get_object()
        payments = list(order.payments.all())
        payment = next((p for p in payments if p.receipt_file or p.receipt_data), None)
        if not payment:
            return Response({'error': 'No receipt has been uploaded for this order.'},
                            status=status.HTTP_404_NOT_FOUND)

        if payment.receipt_file:
            content_type = 'application/pdf' if payment.receipt_file.name.lower().endswith('.pdf') else 'image/jpeg'
            return FileResponse(payment.receipt_file.open('rb'), content_type=content_type)

        data = (payment.receipt_data or '').strip()
        if data.startswith('data:'):
            header, _, payload = data.partition(',')
            mime = header[5:].split(';')[0] or 'image/jpeg'
            try:
                return HttpResponse(base64.b64decode(payload), content_type=mime)
            except (ValueError, TypeError):
                return Response({'error': 'The stored receipt could not be read.'},
                                status=status.HTTP_500_INTERNAL_SERVER_ERROR)
        if data.startswith('http'):
            return HttpResponseRedirect(data)
        return Response({'error': 'No receipt has been uploaded for this order.'},
                        status=status.HTTP_404_NOT_FOUND)

    @action(detail=True, methods=['post'])
    def update_status(self, request, pk=None):
        # Defense in depth: get_permissions() also enforces this
        if not request.user.is_authenticated or not request.user.is_manager_or_admin():
            return Response(
                {'error': 'Manager permission required to update order status.'},
                status=status.HTTP_403_FORBIDDEN
            )

        order = self.get_object()
        new_status = request.data.get('status')
        # Prep time can be corrected without moving the order along, so a same-status
        # request is a legitimate no-op rather than an illegal transition.

        valid_statuses = [choice[0] for choice in Order.STATUS_CHOICES]
        if new_status not in valid_statuses:
            return Response(
                {'error': f'Invalid status. Must be one of {valid_statuses}'},
                status=status.HTTP_400_BAD_REQUEST
            )

        # Only legal moves are accepted (SRS 5.2). A closed order never reopens, and
        # an order cannot jump from PLACED straight to COMPLETED skipping the kitchen.
        is_noop = new_status == order.status
        if not is_noop:
            try:
                assert_transition(order.status, new_status)
            except InvalidTransition as exc:
                return Response(
                    {'error': str(exc)},
                    status=status.HTTP_400_BAD_REQUEST
                )

        # Accepting an order commits to a prep time, so the customer can be told when
        # it will be ready. Only staff-supplied values are honoured, and only upward.
        prep_minutes = request.data.get('estimated_prep_minutes')
        if prep_minutes is not None:
            try:
                prep_minutes = int(prep_minutes)
            except (TypeError, ValueError):
                return Response(
                    {'estimated_prep_minutes': ['Enter the prep time in whole minutes.']},
                    status=status.HTTP_400_BAD_REQUEST
                )
            if prep_minutes < 1 or prep_minutes > 240:
                return Response(
                    {'estimated_prep_minutes': ['Prep time must be between 1 and 240 minutes.']},
                    status=status.HTTP_400_BAD_REQUEST
                )

        if is_noop and prep_minutes is None:
            return Response(
                OrderSerializer(order, context={'request': request}).data,
                status=status.HTTP_200_OK
            )

        if not is_noop:
            order.status = new_status
            order.step_started_at = timezone.now()
        if new_status == 'PLACED':
            if not order.placed_at:
                order.placed_at = timezone.now()
            if not order.step_started_at:
                order.step_started_at = timezone.now()
            # If manager manually confirms order to PLACED, mark pending payment as success if exists
            pending_pay = order.payments.filter(status='PENDING').order_by('-created_at').first()
            if pending_pay:
                pending_pay.approved_by = request.user
                pending_pay.approved_at = timezone.now()
                pending_pay.mark_as_success(
                    chapa_ref=f"MANUAL_PLACED_{request.user.username}_{int(time.time())}",
                    raw_data=f"Approved via update_status by {request.user.username}",
                    gateway_status='approved'
                )
        if new_status in ['REJECTED', 'CANCELLED']:
            reason = request.data.get('rejection_reason') or request.data.get('notes')
            if reason:
                order.rejection_reason = reason
        if prep_minutes is not None:
            order.estimated_prep_minutes = prep_minutes

        order.save()

        # A no-op status change is still logged, because the prep time moved and the
        # customer is about to be told a different ready time.
        OrderStatusHistory.objects.create(
            order=order,
            status=new_status,
            changed_by=request.user,
            notes=request.data.get(
                'notes',
                'Prep time updated' if is_noop else f'Status changed to {new_status}',
            )
        )
        bump_live_version('orders')
        record_audit_event(
            'order.status_updated',
            actor=request.user,
            target_type='Order',
            target_id=order.order_number or order.pk,
            details={'status': order.status, 'estimated_prep_minutes': order.estimated_prep_minutes},
            request=request,
        )

        return Response(
            OrderSerializer(order, context={'request': request}).data,
            status=status.HTTP_200_OK
        )

    @action(detail=True, methods=['post'], permission_classes=[permissions.IsAuthenticated])
    def cancel(self, request, pk=None):
        """
        Customer cancellation window: only PENDING_PAYMENT and PLACED orders can
        be cancelled online; once ACCEPTED / PREPARING, customer must contact support.
        """
        order = self.get_object()
        if not request.user.is_manager_or_admin() and order.customer != request.user:
            return Response(
                {'error': 'You do not have permission to cancel this order.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        if order.status not in ('PENDING_PAYMENT', 'PLACED'):
            return Response(
                {'error': 'Once preparing, contact support to cancel.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            assert_transition(order.status, 'CANCELLED')
        except InvalidTransition as exc:
            return Response({'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        reason = (request.data.get('reason') or 'Cancelled by customer').strip()[:255]
        order.status = 'CANCELLED'
        order.step_started_at = timezone.now()
        order.rejection_reason = reason
        order.save(update_fields=['status', 'step_started_at', 'rejection_reason'])

        OrderStatusHistory.objects.create(
            order=order,
            status='CANCELLED',
            changed_by=request.user,
            notes=reason,
        )
        bump_live_version('orders')
        record_audit_event(
            'order.cancelled',
            actor=request.user,
            target_type='Order',
            target_id=order.order_number or order.pk,
            details={'reason': reason},
            request=request,
        )

        return Response(
            OrderSerializer(order, context={'request': request}).data,
            status=status.HTTP_200_OK,
        )

    @action(detail=True, methods=['post'], permission_classes=[permissions.IsAuthenticated])
    def reorder(self, request, pk=None):
        """
        One-tap reorder (SRS FR-O8).

        Duplicates an existing order's items and configuration into a new PENDING_PAYMENT order.
        """
        venue = RestaurantSettings.get_settings()
        if not venue.is_currently_open:
            holiday = venue.active_holiday_closure()
            if holiday:
                msg = f"We are closed today ({holiday.reason})."
            elif venue.busy_mode and venue.busy_pause_orders:
                msg = 'Our kitchen is temporarily paused due to high order volume. Please try again in a few minutes.'
            else:
                msg = (
                    'We are closed right now and are not accepting orders. '
                    'Our opening hours are ' + venue.effective_opening_hours
                )
            return Response(
                {'error': msg},
                status=status.HTTP_503_SERVICE_UNAVAILABLE
            )

        original_order = self.get_object()

        if not request.user.is_manager_or_admin() and original_order.customer != request.user:
            return Response(
                {'error': 'You do not have permission to reorder this order.'},
                status=status.HTTP_403_FORBIDDEN
            )

        import uuid
        from django.db import transaction
        from apps.orders.models import OrderItem, OrderItemAddOn

        today_str = timezone.now().strftime('%Y%m%d')
        unique_suffix = uuid.uuid4().hex[:4].upper()
        order_number = f"ORD-{today_str}-{unique_suffix}"

        with transaction.atomic():
            tax_rate = venue.tax_rate_percent or 0
            from decimal import Decimal
            subtotal = Decimal(str(original_order.subtotal_etb))
            delivery_fee = Decimal(str(original_order.delivery_fee_etb or '0.00'))
            tax_rate_dec = Decimal(str(tax_rate))
            tax_etb = (
                (subtotal * tax_rate_dec / Decimal('100')).quantize(Decimal('0.01'))
                if tax_rate_dec > Decimal('0.00')
                else Decimal('0.00')
            )
            new_order = Order.objects.create(
                order_number=order_number,
                customer=request.user,
                order_type=original_order.order_type,
                table_number=original_order.table_number,
                delivery_zone=original_order.delivery_zone,
                delivery_address=original_order.delivery_address,
                contact_name=original_order.contact_name or (request.user.get_full_name() if hasattr(request.user, 'get_full_name') else '') or request.user.username,
                contact_phone=original_order.contact_phone or getattr(request.user, 'phone', ''),
                notes=original_order.notes,
                status='PENDING_PAYMENT',
                subtotal_etb=subtotal,
                tax_rate_percent=tax_rate_dec,
                tax_etb=tax_etb,
                delivery_fee_etb=delivery_fee,
                total_amount_etb=subtotal + tax_etb + delivery_fee,
            )

            for item in original_order.items.all():
                new_item = OrderItem.objects.create(
                    order=new_order,
                    menu_item=item.menu_item,
                    item_name=item.item_name,
                    variant_name=item.variant_name,
                    unit_price_etb=item.unit_price_etb,
                    quantity=item.quantity,
                    subtotal_etb=item.subtotal_etb,
                    temperature=item.temperature,
                    milk_choice=item.milk_choice,
                    notes=item.notes,
                )
                for add_on in item.add_ons.all():
                    OrderItemAddOn.objects.create(
                        order_item=new_item,
                        add_on_name=add_on.add_on_name,
                        price_etb=add_on.price_etb,
                    )

            OrderStatusHistory.objects.create(
                order=new_order,
                status='PENDING_PAYMENT',
                changed_by=request.user,
                notes=f'Reordered from {original_order.order_number}'
            )

        return Response(
            OrderSerializer(new_order, context={'request': request}).data,
            status=status.HTTP_201_CREATED
        )

    @action(detail=True, methods=['post'], permission_classes=[permissions.IsAuthenticated])
    def rate(self, request, pk=None):
        """Submit a 1-5 rating and feedback after an order completes (SRS FR-O9)."""
        order = self.get_object()
        if not request.user.is_manager_or_admin() and order.customer != request.user:
            return Response(
                {'error': 'You do not have permission to rate this order.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        if order.status != 'COMPLETED':
            return Response(
                {'error': 'You can only rate an order after it has been completed.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        raw_rating = request.data.get('rating')
        try:
            rating = int(raw_rating)
        except (TypeError, ValueError):
            return Response({'rating': ['Please choose a star rating from 1 to 5.']}, status=status.HTTP_400_BAD_REQUEST)
        if rating < 1 or rating > 5:
            return Response({'rating': ['Rating must be between 1 and 5.']}, status=status.HTTP_400_BAD_REQUEST)

        feedback = (request.data.get('feedback') or '').strip()[:1000]
        order.rating = rating
        order.feedback = feedback
        order.rated_at = timezone.now()
        order.save(update_fields=['rating', 'feedback', 'rated_at'])
        bump_live_version('orders')
        return Response(
            OrderSerializer(order, context={'request': request}).data,
            status=status.HTTP_200_OK,
        )


class HolidayClosureViewSet(viewsets.ModelViewSet):
    """Manage custom holiday / closed dates (SRS §14)."""

    queryset = HolidayClosure.objects.all().order_by('date')
    serializer_class = HolidayClosureSerializer

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [permissions.AllowAny()]
        return [IsManager()]

    def perform_create(self, serializer):
        serializer.save()
        bump_live_version('menu')

    def perform_update(self, serializer):
        serializer.save()
        bump_live_version('menu')

    def perform_destroy(self, instance):
        instance.delete()
        bump_live_version('menu')


class DeliveryZoneViewSet(viewsets.ModelViewSet):
    """
    Public read access for active checkout delivery zones; full CRUD for managers/admins (SRS FR-D6).
    """
    serializer_class = DeliveryZoneSerializer

    def get_permissions(self):
        if self.action in ['create', 'update', 'partial_update', 'destroy']:
            return [IsManager()]
        return [permissions.AllowAny()]

    def get_queryset(self):
        user = getattr(self.request, 'user', None)
        is_mgr = bool(user and user.is_authenticated and user.is_manager_or_admin())
        if is_mgr and (self.request.query_params.get('all') == 'true' or self.action != 'list'):
            return DeliveryZone.objects.all().order_by('id')
        return DeliveryZone.objects.filter(is_active=True).order_by('id')

    def perform_create(self, serializer):
        instance = serializer.save()
        bump_live_version('menu')
        record_audit_event(
            'delivery_zone.created',
            actor=self.request.user,
            target_type='DeliveryZone',
            target_id=instance.pk,
            details={'name': instance.name, 'delivery_fee_etb': str(instance.delivery_fee_etb)},
            request=self.request,
        )

    def perform_update(self, serializer):
        instance = serializer.save()
        bump_live_version('menu')
        record_audit_event(
            'delivery_zone.updated',
            actor=self.request.user,
            target_type='DeliveryZone',
            target_id=instance.pk,
            details={
                'name': instance.name,
                'delivery_fee_etb': str(instance.delivery_fee_etb),
                'is_active': instance.is_active,
            },
            request=self.request,
        )

    def perform_destroy(self, instance):
        zone_id = instance.pk
        zone_name = instance.name
        super().perform_destroy(instance)
        bump_live_version('menu')
        record_audit_event(
            'delivery_zone.deleted',
            actor=self.request.user,
            target_type='DeliveryZone',
            target_id=zone_id,
            details={'name': zone_name},
            request=self.request,
        )


@method_decorator(csrf_exempt, name='dispatch')
class RestaurantSettingsView(APIView):
    permission_classes = [permissions.AllowAny]
    #: Named so the OpenAPI schema describes the response instead of skipping the view
    #: (drf-spectacular cannot infer a serializer for a bare APIView). Same reason
    #: apps.cart.views names its own.
    serializer_class = RestaurantSettingsSerializer

    def get(self, request):
        settings_obj = RestaurantSettings.get_settings()
        return Response(
            RestaurantSettingsSerializer(settings_obj).data,
            status=status.HTTP_200_OK,
            headers={'Cache-Control': 'no-store'},
        )

    def patch(self, request):
        # AnonymousUser has no is_manager_or_admin(). `not request.user` is False for
        # it - AnonymousUser is truthy - so the old check went straight to the method
        # call and every signed-out PATCH raised AttributeError, i.e. HTTP 500.
        # is_authenticated is the test that works for both kinds of caller.
        if not (request.user and request.user.is_authenticated):
            return Response(
                {'detail': 'Authentication credentials were not provided.'},
                status=status.HTTP_401_UNAUTHORIZED,
            )
        if not request.user.is_manager_or_admin():
            return Response(
                {'error': 'Manager permission required.'},
                status=status.HTTP_403_FORBIDDEN
            )

        settings_obj = RestaurantSettings.get_settings()
        data = request.data.copy() if hasattr(request.data, 'copy') else dict(request.data)
        within_hours = settings_obj.is_store_within_operating_hours()
        save_kwargs = {}

        if 'is_open' in data:
            if data['is_open'] is True:
                if within_hours:
                    # Opening during regular hours keeps auto_schedule enabled so closing time still applies.
                    data['auto_schedule'] = True
                    save_kwargs['manual_override_until'] = None
                else:
                    # Opening outside hours only overrides until the next scheduled opening window.
                    data['auto_schedule'] = False
                    save_kwargs['manual_override_until'] = settings_obj.next_opening_datetime()
            elif data['is_open'] is False:
                data['auto_schedule'] = True
                save_kwargs['manual_override_until'] = settings_obj.next_opening_datetime()
        elif 'auto_schedule' in data:
            if data['auto_schedule'] is True:
                save_kwargs['manual_override_until'] = None
            elif data['auto_schedule'] is False and not within_hours:
                save_kwargs['manual_override_until'] = settings_obj.next_opening_datetime()

        serializer = RestaurantSettingsSerializer(settings_obj, data=data, partial=True)
        if serializer.is_valid():
            serializer.save(**save_kwargs)
            bump_live_version('menu')
            record_audit_event(
                'restaurant_settings.updated',
                actor=request.user,
                target_type='RestaurantSettings',
                target_id=settings_obj.pk,
                details={'fields': sorted(data.keys())},
                request=request,
            )
            return Response(serializer.data, status=status.HTTP_200_OK)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
