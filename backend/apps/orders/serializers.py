import time
import uuid
from rest_framework import serializers
from decimal import Decimal
from django.utils import timezone
from .models import Order, OrderItem, OrderItemAddOn, DeliveryZone, RestaurantSettings, HolidayClosure
from apps.menu.models import MenuItem
from apps.accounts.models import normalize_ethiopian_phone

MAX_ORDER_ITEM_QUANTITY = 15


class DeliveryZoneSerializer(serializers.ModelSerializer):
    class Meta:
        model = DeliveryZone
        fields = '__all__'

    def validate_name(self, value):
        cleaned = (value or '').strip()
        if not cleaned:
            raise serializers.ValidationError('Delivery zone name is required.')
        return cleaned

    def validate_delivery_fee_etb(self, value):
        if value is None or value < Decimal('0.00'):
            raise serializers.ValidationError('Delivery fee cannot be negative.')
        return value


class HolidayClosureSerializer(serializers.ModelSerializer):
    class Meta:
        model = HolidayClosure
        fields = ('id', 'date', 'reason', 'is_closed', 'created_at')
        read_only_fields = ('id', 'created_at')


class RestaurantSettingsSerializer(serializers.ModelSerializer):
    is_currently_open = serializers.BooleanField(read_only=True)
    manual_is_open = serializers.BooleanField(source='is_open', read_only=True)

    class Meta:
        model = RestaurantSettings
        fields = '__all__'
        read_only_fields = ('manual_override_until',)

    def validate_default_prep_minutes(self, value):
        if value is None or value < 1 or value > 240:
            raise serializers.ValidationError('Default prep time must be between 1 and 240 minutes.')
        return value

    def validate_tax_rate_percent(self, value):
        if value is None or value < Decimal('0.00') or value > Decimal('50.00'):
            raise serializers.ValidationError('Tax rate must be between 0% and 50%.')
        return value

    def validate_min_order_etb(self, value):
        if value is None or value < Decimal('0.00'):
            raise serializers.ValidationError('Minimum order amount cannot be negative.')
        return value

    def validate_max_items_per_order(self, value):
        if value is None or value < 1 or value > 200:
            raise serializers.ValidationError('Maximum items per order must be between 1 and 200.')
        return value

    def validate_busy_extra_prep_minutes(self, value):
        if value is None or value < 0 or value > 120:
            raise serializers.ValidationError('Busy extra prep time must be between 0 and 120 minutes.')
        return value

    def to_representation(self, instance):
        data = super().to_representation(instance)
        # Reflect actual effective operating status and normalized hours to clients
        data['is_open'] = instance.is_currently_open
        data['manual_is_open'] = instance.is_open
        data['is_currently_open'] = instance.is_currently_open
        data['is_busy_paused'] = bool(instance.busy_mode and instance.busy_pause_orders)
        data['opening_hours'] = instance.effective_opening_hours
        data['opening_hours_am'] = instance.opening_hours_am
        holiday = instance.active_holiday_closure()
        data['active_holiday_reason'] = holiday.reason if holiday else None
        return data


class OrderItemAddOnSerializer(serializers.ModelSerializer):
    # Price is resolved from the menu server-side; the client never supplies it.
    price_etb = serializers.DecimalField(max_digits=10, decimal_places=2, required=False)

    class Meta:
        model = OrderItemAddOn
        fields = ('id', 'add_on_name', 'price_etb')


class OrderItemSerializer(serializers.ModelSerializer):
    add_ons = OrderItemAddOnSerializer(many=True, required=False)
    item_name = serializers.CharField(required=False, allow_blank=True)
    unit_price_etb = serializers.DecimalField(max_digits=10, decimal_places=2, required=False)
    quantity = serializers.IntegerField(min_value=1, max_value=MAX_ORDER_ITEM_QUANTITY, default=1)
    # Backend always computes this — never required from frontend
    subtotal_etb = serializers.DecimalField(max_digits=10, decimal_places=2, read_only=True)
    temperature = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    milk_choice = serializers.CharField(required=False, allow_blank=True, allow_null=True)

    class Meta:
        model = OrderItem
        fields = (
            'id',
            'menu_item',
            'item_name',
            'variant_name',
            'unit_price_etb',
            'quantity',
            'subtotal_etb',
            'temperature',
            'milk_choice',
            'notes',
            'add_ons',
        )


class OrderSerializer(serializers.ModelSerializer):
    items = OrderItemSerializer(many=True, required=False)

    customer_username = serializers.CharField(source='customer.username', read_only=True)
    order_number = serializers.CharField(read_only=True)
    placed_at = serializers.DateTimeField(read_only=True)
    latest_payment = serializers.SerializerMethodField()
    payment_state = serializers.SerializerMethodField()
    # Backend always computes these — not required from frontend
    subtotal_etb = serializers.DecimalField(max_digits=10, decimal_places=2, read_only=True)
    discount_etb = serializers.DecimalField(max_digits=10, decimal_places=2, read_only=True)
    promo_title = serializers.CharField(read_only=True)
    total_amount_etb = serializers.DecimalField(max_digits=10, decimal_places=2, required=False, allow_null=True)
    delivery_fee_etb = serializers.DecimalField(max_digits=10, decimal_places=2, required=False)
    # Contact fields are optional — backend fills them from the authenticated user / defaults
    contact_name = serializers.CharField(max_length=150, required=False, allow_blank=True)
    contact_phone = serializers.CharField(max_length=20, required=False, allow_blank=True)
    order_type = serializers.ChoiceField(choices=Order.ORDER_TYPES, default='DELIVERY')
    order_type_label = serializers.CharField(source='get_order_type_display', read_only=True)

    class Meta:
        model = Order
        fields = (
            'id',
            'order_number',
            'customer',
            'customer_username',
            'order_type',
            'order_type_label',
            'table_number',
            'delivery_zone',
            'contact_name',
            'contact_phone',
            'delivery_address',
            'subtotal_etb',
            'discount_etb',
            'promo_title',
            'tax_rate_percent',
            'tax_etb',
            'delivery_fee_etb',
            'total_amount_etb',
            'status',
            'scheduled_for',
            'loyalty_points_used',
            'loyalty_points_earned',
            'rating',
            'feedback',
            'rated_at',
            'notes',
            'estimated_prep_minutes',
            'rejection_reason',
            'placed_at',
            'created_at',
            'items',
            'latest_payment',
            'payment_state',
        )
        read_only_fields = (
            'id', 'order_number', 'customer', 'created_at', 'placed_at',
            'tax_rate_percent', 'tax_etb',
            'loyalty_points_used', 'loyalty_points_earned', 'rating', 'feedback', 'rated_at',
        )

    def get_latest_payment(self, order):
        """Latest payment attempt, so the customer and staff can track approval/payment."""
        # `order.payments.all()` reads the viewset's prefetch cache. Asking the
        # manager for `.order_by('-created_at').first()` instead meant a fresh query
        # per order, so a 200-order poll cost 200 extra round trips every 5 s.
        payments = list(order.payments.all())
        payment = max(payments, key=lambda p: p.created_at) if payments else None
        if not payment:
            return None

        bank_verification = None
        if payment.gateway_status in ('verified', 'verification_failed', 'pending_review') and payment.raw_response:
            try:
                import json
                parsed = json.loads(payment.raw_response)
                if isinstance(parsed, dict) and ('provider' in parsed or 'verified' in parsed):
                    bank_verification = parsed
            except Exception:
                pass

        # Receipt images live inline as base64 data URLs in `receipt_data`. Shipping
        # them with every order made the manager's 5-second poll answer with
        # megabytes of JSON - enough for the host to reset the connection or time
        # the worker out. The data stays in the database and is served one order at
        # a time by the `receipt` action on OrderViewSet.
        inline_receipt = bool(payment.receipt_data) and not payment.receipt_file
        receipt_link = payment.receipt_url if payment.receipt_file else (
            f'/api/v1/orders/{order.pk}/receipt/' if inline_receipt else None
        )

        return {
            'id': payment.id,
            'tx_ref': payment.tx_ref,
            'status': payment.status,
            'payment_method': payment.payment_method,
            'transaction_reference': payment.transaction_reference,
            'failure_reason': payment.failure_reason,
            'approved_at': payment.approved_at,
            'approved_by': payment.approved_by.username if payment.approved_by else None,
            'approval_notes': payment.approval_notes,
            'refund_reason': payment.refund_reason,
            'refunded_at': payment.refunded_at,
            'refunded_by': payment.refunded_by.username if payment.refunded_by else None,
            'phone_number': payment.phone_number,
            'checkout_url': payment.checkout_url,
            'created_at': payment.created_at,
            'verified_at': payment.verified_at,
            'gateway_status': payment.gateway_status,
            'bank_verification': bank_verification,
            'receipt_url': receipt_link,
            'has_receipt': bool(payment.receipt_file or payment.receipt_data),
            'receipt_data': None,
            'receipt_type': payment.receipt_type or ('pdf' if (payment.receipt_file and payment.receipt_file.name.endswith('.pdf')) or (payment.receipt_data and 'application/pdf' in payment.receipt_data) else 'image'),
        }

    def get_payment_state(self, order):
        """
        Whether the money is actually in, in one word.

        The UI used to decide "paid" from `latest_payment.status`, which is wrong
        in both directions: a customer who paid on a first attempt and then made
        a second, abandoned one would see an unpaid order, and a paid order whose
        newest attempt is still pending looked unpaid too. This derives the answer
        from whether *any* payment for the order succeeded, so the customer, the
        kitchen and the receipt can never disagree.

        Values: `paid`, `settling` (attempt in flight), `failed`, `unpaid`.
        """
        payments = list(order.payments.all())
        if any(payment.status == 'SUCCESS' for payment in payments):
            return 'paid'

        statuses = {payment.status for payment in payments}
        if 'REFUNDED' in statuses:
            return 'refunded'
        if 'PENDING' in statuses:
            return 'settling'
        if statuses & {'FAILED', 'ABANDONED'}:
            return 'failed'
        return 'unpaid'

    def validate(self, attrs):
        """
        Each order type needs the details that make it fulfillable.

        The web form only ever sent DELIVERY, so nothing checked that a delivery order
        actually had somewhere to be delivered to - the courier got an order with no
        address, and a dine-in order could not name its table.
        """
        order_type = attrs.get('order_type', 'DELIVERY')

        if order_type == 'DINE_IN' and not (attrs.get('table_number') or '').strip():
            raise serializers.ValidationError(
                {'table_number': ['Which table are you sitting at?']}
            )

        if order_type == 'DELIVERY':
            has_zone = bool(attrs.get('delivery_zone'))
            has_address = bool((attrs.get('delivery_address') or '').strip())
            if not has_zone and not has_address:
                raise serializers.ValidationError(
                    {
                        'delivery_address': [
                            'Choose a delivery zone or enter the address to deliver to.'
                        ]
                    }
                )

        if attrs.get('delivery_zone') and not attrs['delivery_zone'].is_active:
            raise serializers.ValidationError(
                {'delivery_zone': ['We do not deliver to that zone at the moment.']}
            )

        items = attrs.get('items')
        if items is not None and not items:
            raise serializers.ValidationError({'items': ['Your cart is empty.']})
        venue_rules = RestaurantSettings.get_settings()
        max_total_items = int(venue_rules.max_items_per_order or 50)
        if items:
            total_qty = sum(int(item.get('quantity') or 1) for item in items)
            if total_qty > max_total_items:
                raise serializers.ValidationError({
                    'items': [f'An order cannot exceed {max_total_items} total items.']
                })

        notes = attrs.get('notes')
        if notes and len(notes) > 1000:
            attrs['notes'] = notes[:1000]

        scheduled_for = attrs.get('scheduled_for')
        if scheduled_for is not None:
            import datetime
            now = timezone.now()
            if scheduled_for < now + datetime.timedelta(minutes=10):
                raise serializers.ValidationError({
                    'scheduled_for': ['Scheduled time must be at least 10 minutes in the future.']
                })
            if scheduled_for > now + datetime.timedelta(days=7):
                raise serializers.ValidationError({
                    'scheduled_for': ['Orders can be scheduled up to 7 days in advance.']
                })
            venue = RestaurantSettings.get_settings()
            if not venue.is_store_within_operating_hours(scheduled_for):
                holiday = venue.active_holiday_closure(scheduled_for)
                if holiday:
                    raise serializers.ValidationError({
                        'scheduled_for': [f'Store is closed on that date ({holiday.reason}).']
                    })
                raise serializers.ValidationError({
                    'scheduled_for': [
                        f'Selected time is outside operating hours ({venue.effective_opening_hours}).'
                    ]
                })

        return attrs

    def create(self, validated_data):
        # Raw line payloads drive prep/pricing (server-side). The nested serializer
        # representation is read-only in effect here because we recompute all
        # pricing fields ourselves.
        items_data = list(self.initial_data.get('items') or [])
        validated_data.pop('items', None)
        request = self.context.get('request')

        # Auto assign customer if authenticated via cookie or header JWT
        if request and getattr(request, 'user', None) and getattr(request.user, 'is_authenticated', False):
            validated_data['customer'] = request.user
            if not validated_data.get('contact_name'):
                validated_data['contact_name'] = (
                    f"{request.user.first_name} {request.user.last_name}".strip()
                    or request.user.username
                )
            if not validated_data.get('contact_phone'):
                validated_data['contact_phone'] = getattr(request.user, 'phone', None) or '+251911000000'
        else:
            # Seamless customer onboarding by phone: save customer profile without forcing password/email
            phone = (validated_data.get('contact_phone') or '').strip()
            name = (validated_data.get('contact_name') or '').strip()
            if phone:
                from apps.accounts.services import get_or_create_customer_by_phone
                cust_user, _ = get_or_create_customer_by_phone(phone, name=name)
                if cust_user:
                    validated_data['customer'] = cust_user

        # Fallback defaults
        if not validated_data.get('contact_name'):
            validated_data['contact_name'] = 'Valued Customer'
        if not validated_data.get('contact_phone'):
            validated_data['contact_phone'] = '+251911000000'

        # Generate unique order number
        timestamp_part = time.strftime('%Y%m%d')
        random_suffix = f"{int(time.time() * 1000) % 10000:04d}-{uuid.uuid4().hex[:4].upper()}"
        validated_data['order_number'] = f"ORD-{timestamp_part}-{random_suffix}"

        # Promise a prep time from the lines actually in the order, so a food-heavy
        # order is not promised the same wait as a drink-only one. If no line has its
        # own prep time, fall back to the venue's setting so every order still has one
        # the customer can be shown instead of a model default nobody set.
        venue_settings = RestaurantSettings.get_settings()
        if not validated_data.get('estimated_prep_minutes') and items_data:
            prep_minutes = self._order_prep_minutes_from_lines(items_data)
            if prep_minutes:
                validated_data['estimated_prep_minutes'] = prep_minutes
        if not validated_data.get('estimated_prep_minutes'):
            validated_data['estimated_prep_minutes'] = venue_settings.default_prep_minutes
        if venue_settings.busy_mode and venue_settings.busy_extra_prep_minutes:
            validated_data['estimated_prep_minutes'] = (
                int(validated_data['estimated_prep_minutes']) + int(venue_settings.busy_extra_prep_minutes)
            )

        # The delivery fee comes from the zone the customer chose, not from the browser.
        # The client could send its own value, so it is always overwritten here.
        zone = validated_data.get('delivery_zone')
        if zone is not None:
            delivery_fee = Decimal(str(zone.delivery_fee_etb))
        else:
            delivery_fee = Decimal('0.00')
        validated_data['delivery_fee_etb'] = delivery_fee

        # Resolve every line server-side so prices can never be tampered with.
        prepared_lines = [self._prepare_line(item) for item in items_data]

        # Item subtotals decide the order total (the frontend value is ignored)
        item_subtotals = [line['fields']['subtotal_etb'] for line in prepared_lines]
        items_subtotal = sum(item_subtotals, Decimal('0'))

        min_order = Decimal(str(venue_settings.min_order_etb or '0.00'))
        if min_order > Decimal('0.00') and items_subtotal < min_order:
            raise serializers.ValidationError({
                'items': [f'Minimum order subtotal is {min_order:.2f} ETB.']
            })

        # Apply active PromotionalEvent percentage discount (server-side only)
        requested_code = str(self.initial_data.get('promo_code') or '').strip().upper()
        discount_etb, promo_title = self._resolve_active_discount(items_subtotal, requested_code)

        # Item subtotals minus discount plus delivery fee are the total.
        # Whatever the browser sent in total_amount_etb / discount_etb is discarded.
        discounted_subtotal = max(Decimal('0.00'), items_subtotal - discount_etb)

        # Optional loyalty point redemption (1 point = 1 ETB discount) and order
        # creation share one atomic transaction so any line-creation failure rolls
        # back the point deduction cleanly.
        from django.contrib.auth import get_user_model
        from django.db import transaction

        try:
            requested_points = int(self.initial_data.get('redeem_points') or 0)
        except (TypeError, ValueError):
            requested_points = 0

        with transaction.atomic():
            points_used = 0
            if requested_points > 0 and validated_data.get('customer') is not None:
                UserModel = get_user_model()
                locked_user = UserModel.objects.select_for_update().get(pk=validated_data['customer'].pk)
                available_points = int(locked_user.loyalty_points or 0)
                if requested_points > available_points:
                    raise serializers.ValidationError({
                        'redeem_points': [f'You only have {available_points} loyalty points available.']
                    })
                max_usable = int(discounted_subtotal)
                points_used = min(requested_points, available_points, max_usable)
                if points_used > 0:
                    locked_user.loyalty_points = available_points - points_used
                    locked_user.save(update_fields=['loyalty_points'])
                    discount_etb += Decimal(points_used)
                    discounted_subtotal = max(Decimal('0.00'), items_subtotal - discount_etb)
                    loyalty_tag = f"Loyalty (-{points_used} pts)"
                    promo_title = f"{promo_title} + {loyalty_tag}" if promo_title else loyalty_tag

            tax_rate = Decimal(str(venue_settings.tax_rate_percent or '0.00'))
            tax_etb = (
                (discounted_subtotal * tax_rate / Decimal('100')).quantize(Decimal('0.01'))
                if tax_rate > Decimal('0.00')
                else Decimal('0.00')
            )

            validated_data['subtotal_etb'] = items_subtotal
            validated_data['discount_etb'] = discount_etb
            validated_data['promo_title'] = promo_title[:150]
            validated_data['loyalty_points_used'] = points_used
            validated_data['tax_rate_percent'] = tax_rate
            validated_data['tax_etb'] = tax_etb
            validated_data['total_amount_etb'] = discounted_subtotal + tax_etb + delivery_fee

            order = Order.objects.create(**validated_data)

            for line in prepared_lines:
                fields = line['fields']
                # The serializer's FK field must accept the raw MenuItem instance, which
                # the default ModelSerializer only does when the FK is declared on the
                # outer serializer. That is already true here: items = OrderItemSerializer
                # declares menu_item as a field, so during create() DRF lets us pass the
                # resolved MenuItem directly.
                order_item = OrderItem.objects.create(order=order, **fields)
                order_item.refresh_from_db()

                for add_on in line['add_ons']:
                    OrderItemAddOn.objects.create(order_item=order_item, **add_on)

        return order

    def _resolve_active_discount(self, items_subtotal, promo_code=''):
        """
        Look up currently live PromotionalEvent offers and return the best
        (discount_etb, promo_title) applicable to this subtotal.
        """
        if items_subtotal <= 0:
            return Decimal('0.00'), ''
        from apps.menu.models import PromotionalEvent
        now = timezone.now()
        best_discount = Decimal('0.00')
        best_title = ''
        for promo in PromotionalEvent.objects.filter(is_active=True, discount_percent__gt=0):
            if not promo.is_live_now(now):
                continue
            if items_subtotal < Decimal(str(promo.min_order_etb or 0)):
                continue
            code = (promo.promo_code or '').strip().upper()
            if code and code != promo_code:
                continue
            pct = min(90, max(0, int(promo.discount_percent)))
            amount = (items_subtotal * Decimal(pct) / Decimal('100')).quantize(Decimal('0.01'))
            if amount > best_discount:
                best_discount = amount
                label = f"{promo.title} ({pct}% OFF)"
                best_title = label[:150]
        return best_discount, best_title

    def _order_prep_minutes_from_lines(self, items_data):
        """Slowest item prep time across the lines that have one set."""
        from apps.menu.models import MenuItem

        slowest = 0
        for item_info in items_data:
            menu_item_id = item_info.get('menu_item')
            if not menu_item_id:
                continue
            menu_item = None
            if isinstance(menu_item_id, MenuItem):
                menu_item = menu_item_id
            else:
                try:
                    menu_item = MenuItem.objects.only('prep_minutes').get(pk=menu_item_id)
                except MenuItem.DoesNotExist:
                    continue
            if menu_item is None:
                continue
            if menu_item.prep_minutes:
                slowest = max(slowest, menu_item.prep_minutes)
        return slowest or None

    def _prepare_line(self, item_info):
        """
        Build one order line, resolving the menu price, the chosen variant and any
        add-ons from the database. Nothing about pricing is trusted from the client.
        """
        if not isinstance(item_info, dict):
            raise serializers.ValidationError({'items': ['Each order item must be an object.']})
        add_ons_data = list(item_info.get('add_ons') or [])
        menu_item_id = item_info.get('menu_item')
        menu_item = None
        if isinstance(menu_item_id, MenuItem):
            menu_item = menu_item_id
        elif menu_item_id not in (None, ''):
            try:
                menu_item = MenuItem.objects.select_related('category').prefetch_related('variants', 'add_ons').get(pk=menu_item_id)
            except (MenuItem.DoesNotExist, TypeError, ValueError):
                raise serializers.ValidationError({'items': ['Selected menu item does not exist.']})

        if menu_item is None:
            raise serializers.ValidationError({'items': ['Each order item must reference a valid menu item.']})

        if not menu_item.is_available:
            raise serializers.ValidationError({'items': [f"'{menu_item.name}' is currently sold out."]})
        if (menu_item.available_from or menu_item.available_until) and not menu_item.is_available_now():
            window_str = f"{menu_item.available_from.strftime('%H:%M') if menu_item.available_from else 'open'} – {menu_item.available_until.strftime('%H:%M') if menu_item.available_until else 'close'} EAT"
            raise serializers.ValidationError({
                'items': [f"'{menu_item.name}' is only available during {window_str}."]
            })

        unit_price = Decimal(str(menu_item.base_price_etb))
        item_name = menu_item.name[:150]

        # Chosen variant (e.g. "400ml Large" +80 ETB) - priced from the menu
        variant_name = str(item_info.get('variant_name') or '').strip()
        if variant_name:
            variant = next(
                (v for v in menu_item.variants.all() if v.name.lower() == variant_name.lower()),
                None,
            )
            if variant:
                unit_price += Decimal(str(variant.price_modifier_etb))
                variant_name = variant.name[:100]
            else:
                variant_name = ''

        # Add-ons - priced from the menu; anything not on the item's add-on list is
        # dropped so a client cannot invent products or free extras.
        resolved_add_ons = []
        for add_on in add_ons_data:
            if not isinstance(add_on, dict):
                continue
            name = str(add_on.get('add_on_name') or '').strip()
            if not name:
                continue
            match = next(
                (a for a in menu_item.add_ons.all() if a.name.lower() == name.lower()),
                None,
            )
            if not match:
                continue  # not offered for this item
            price = Decimal(str(match.price_etb))
            unit_price += price
            resolved_add_ons.append({'add_on_name': match.name[:100], 'price_etb': price})

        try:
            raw_qty = int(item_info.get('quantity') or 1)
        except (TypeError, ValueError):
            raw_qty = 1
        qty = max(1, min(raw_qty, MAX_ORDER_ITEM_QUANTITY))

        sanitized_fields = {
            'menu_item': menu_item,
            'item_name': item_name,
            'variant_name': variant_name,
            'unit_price_etb': unit_price,
            'quantity': qty,
            'subtotal_etb': unit_price * qty,
            'temperature': str(item_info.get('temperature') or 'Hot').strip()[:20],
            'milk_choice': str(item_info.get('milk_choice') or 'Oat Silk (Barista)').strip()[:50],
            'notes': str(item_info.get('notes') or '').strip()[:500],
        }

        return {'fields': sanitized_fields, 'add_ons': resolved_add_ons}
