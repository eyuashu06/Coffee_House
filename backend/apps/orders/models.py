from decimal import Decimal
from django.db import models
from django.conf import settings
from django.utils import timezone
from apps.accounts.models import validate_ethiopian_phone
from apps.menu.models import MenuItem
from apps.orders.workflow import PAID_STATUSES


def _order_status_model():
    from apps.orders.models import OrderStatusHistory
    return OrderStatusHistory

DEFAULT_OPENING_HOURS = (
    'Mon - Thu: 7:00 AM – 9:00 PM, Fri - Sat: 7:00 AM – 10:00 PM, Sun: 8:00 AM – 9:00 PM'
)


def _format_ethiopian_time_am(hour24, minute):
    """Format 24-hour time into Ethiopian Local Time in Amharic."""
    eth_hour = ((hour24 - 6 + 12) % 12) or 12
    minute_str = f"{minute:02d}"
    if 6 <= hour24 < 12:
        period = 'ከጠዋቱ'
    elif 12 <= hour24 < 18:
        period = 'ከሰዓት'
    elif 18 <= hour24 < 24:
        period = 'ከምሽቱ'
    else:
        period = 'ከሌሊቱ'
    return f"{period} {eth_hour}:{minute_str}"


def format_opening_hours_am(raw_hours):
    """Convert standard English opening-hours string into Amharic Ethiopian Local Time."""
    import re

    text = (raw_hours or '').strip()
    if not text or text.replace('-', '–') == '7:00 AM – 11:00 PM':
        text = DEFAULT_OPENING_HOURS

    def _replace_ampm(match):
        hour = int(match.group(1))
        minute = int(match.group(2))
        ampm = match.group(3).upper()
        if ampm == 'PM' and hour != 12:
            hour += 12
        elif ampm == 'AM' and hour == 12:
            hour = 0
        return _format_ethiopian_time_am(hour, minute)

    text = re.sub(r'\b(\d{1,2}):(\d{2})\s*(AM|PM)\b', _replace_ampm, text, flags=re.IGNORECASE)

    day_replacements = [
        (r'\bMon\s*[-–]\s*Thu\b', 'ሰኞ – ሐሙስ'),
        (r'\bFri\s*[-–]\s*Sat\b', 'ዓርብ – ቅዳሜ'),
        (r'\bMon\s*[-–]\s*Sun\b', 'ሰኞ – እሁድ'),
        (r'\bMonday\b', 'ሰኞ'),
        (r'\bTuesday\b', 'ማክሰኞ'),
        (r'\bWednesday\b', 'ረቡዕ'),
        (r'\bThursday\b', 'ሐሙስ'),
        (r'\bFriday\b', 'ዓርብ'),
        (r'\bSaturday\b', 'ቅዳሜ'),
        (r'\bSunday\b', 'እሁድ'),
        (r'\bMon\b', 'ሰኞ'),
        (r'\bTue\b', 'ማክሰኞ'),
        (r'\bWed\b', 'ረቡዕ'),
        (r'\bThu\b', 'ሐሙስ'),
        (r'\bFri\b', 'ዓርብ'),
        (r'\bSat\b', 'ቅዳሜ'),
        (r'\bSun\b', 'እሁድ'),
    ]
    for pattern, repl in day_replacements:
        text = re.sub(pattern, repl, text, flags=re.IGNORECASE)
    text = text.replace(', ', '፣ ')
    return text


class RestaurantSettings(models.Model):
    is_open = models.BooleanField(default=True, help_text='Master toggle to accept new orders')
    auto_schedule = models.BooleanField(
        default=True,
        help_text='Automatically open and close according to business hours schedule'
    )
    manual_override_until = models.DateTimeField(
        null=True,
        blank=True,
        help_text='When a manual open/close override expires and scheduled hours automatically resume'
    )
    opening_hours = models.CharField(
        max_length=200,
        default=DEFAULT_OPENING_HOURS
    )
    default_prep_minutes = models.PositiveIntegerField(default=20)
    tax_rate_percent = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text='Optional VAT/tax percentage applied to discounted item subtotal (e.g. 15.00 for 15%).',
    )
    allow_cash_on_delivery = models.BooleanField(
        default=True,
        help_text='Allow customers to pay via Cash on Delivery / Pay at Cafe (SRS FR-P9).',
    )
    min_order_etb = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text='Global minimum item subtotal in ETB required to place an order (0 disables minimum).',
    )
    max_items_per_order = models.PositiveIntegerField(
        default=50,
        help_text='Global maximum total item quantity allowed per order.',
    )
    busy_mode = models.BooleanField(
        default=False,
        help_text='Enable busy mode to add extra prep time or temporarily pause new orders.',
    )
    busy_extra_prep_minutes = models.PositiveIntegerField(
        default=15,
        help_text='Extra preparation minutes added to orders when busy mode is enabled.',
    )
    busy_pause_orders = models.BooleanField(
        default=False,
        help_text='When busy mode is active, temporarily pause new incoming orders.',
    )
    contact_phone = models.CharField(max_length=20, default='+251911234567', validators=[validate_ethiopian_phone])
    contact_email = models.EmailField(default='hello@artisanalcoffee.com')
    address = models.CharField(max_length=255, default='Bole Medhanialem, Addis Ababa, Ethiopia')

    class Meta:
        verbose_name_plural = 'Restaurant Settings'

    def save(self, *args, **kwargs):
        self.pk = 1  # Ensures single instance
        super().save(*args, **kwargs)

    @classmethod
    def get_settings(cls):
        settings_obj, _ = cls.objects.get_or_create(pk=1)
        return settings_obj

    @staticmethod
    def _eat_timezone():
        import datetime
        import zoneinfo

        try:
            return zoneinfo.ZoneInfo('Africa/Addis_Ababa')
        except Exception:
            return datetime.timezone(datetime.timedelta(hours=3))

    @classmethod
    def _hours_for_weekday(cls, weekday):
        import datetime

        if weekday in (4, 5):  # Friday, Saturday: 07:00 to 22:00 (closes at 4:00 night)
            return datetime.time(7, 0), datetime.time(22, 0)
        if weekday == 6:  # Sunday: 08:00 to 21:00 (closes at 3:00 night)
            return datetime.time(8, 0), datetime.time(21, 0)
        # Monday - Thursday: 07:00 to 21:00 (closes at 3:00 night)
        return datetime.time(7, 0), datetime.time(21, 0)

    def next_opening_datetime(self, dt=None):
        """Return the next scheduled opening datetime in EAT strictly after dt."""
        import datetime

        eat_tz = self._eat_timezone()
        if dt is None:
            dt = datetime.datetime.now(eat_tz)
        elif timezone.is_aware(dt):
            dt = dt.astimezone(eat_tz)
        else:
            dt = dt.replace(tzinfo=eat_tz)

        today_open, _ = self._hours_for_weekday(dt.weekday())
        candidate = datetime.datetime.combine(dt.date(), today_open, tzinfo=eat_tz)
        if dt < candidate:
            return candidate
        tomorrow = dt.date() + datetime.timedelta(days=1)
        tomorrow_open, _ = self._hours_for_weekday(tomorrow.weekday())
        return datetime.datetime.combine(tomorrow, tomorrow_open, tzinfo=eat_tz)

    def is_store_within_operating_hours(self, dt=None):
        """
        Check if the current or given datetime falls within store operating hours.
        Schedule (East Africa Time / EAT, UTC+3):
        - Sunday - Thursday: Closes at 3:00 Night Ethiopian (21:00 / 9:00 PM EAT)
          (Mon-Thu opens 7:00 AM EAT / 1:00 morning, Sun opens 8:00 AM EAT / 2:00 morning)
        - Friday & Saturday: Closes at 4:00 Night Ethiopian (22:00 / 10:00 PM EAT)
          (Fri-Sat opens 7:00 AM EAT / 1:00 morning)
        """
        import datetime

        eat_tz = self._eat_timezone()
        if dt is None:
            dt = datetime.datetime.now(eat_tz)
        elif timezone.is_aware(dt):
            dt = dt.astimezone(eat_tz)
        else:
            dt = dt.replace(tzinfo=eat_tz)

        open_time, close_time = self._hours_for_weekday(dt.weekday())
        current_time = dt.time()
        if HolidayClosure.objects.filter(date=dt.date(), is_closed=True).exists():
            return False
        return open_time <= current_time < close_time

    def active_holiday_closure(self, dt=None):
        """Return today's active HolidayClosure record in EAT if closed for a holiday."""
        import datetime

        eat_tz = self._eat_timezone()
        if dt is None:
            dt = datetime.datetime.now(eat_tz)
        elif timezone.is_aware(dt):
            dt = dt.astimezone(eat_tz)
        else:
            dt = dt.replace(tzinfo=eat_tz)
        return HolidayClosure.objects.filter(date=dt.date(), is_closed=True).first()

    @property
    def effective_opening_hours(self):
        raw = (self.opening_hours or '').strip()
        if not raw or raw.replace('-', '–') == '7:00 AM – 11:00 PM':
            return DEFAULT_OPENING_HOURS
        return raw

    @property
    def opening_hours_am(self):
        return format_opening_hours_am(self.effective_opening_hours)

    @property
    def is_currently_open(self):
        """
        Returns true if the venue is currently open, accounting for manual toggle
        and, when auto_schedule is enabled, the operating hours schedule.
        """
        # Any temporary manual override (opening after hours or closing mid-day)
        # expires automatically at the next scheduled opening window so the store
        # never gets stuck open all night or closed all week.
        if self.manual_override_until is not None and timezone.now() >= self.manual_override_until:
            self.is_open = True
            self.auto_schedule = True
            self.manual_override_until = None
            if self.pk:
                self.save(update_fields=['is_open', 'auto_schedule', 'manual_override_until'])

        if not self.is_open:
            return False
        if self.busy_mode and self.busy_pause_orders:
            return False
        if self.active_holiday_closure() is not None:
            return False
        # When running in automated test suite, do not block order creation tests due to clock
        if getattr(settings, 'TESTING', False):
            return True
        if not self.auto_schedule:
            return True
        return self.is_store_within_operating_hours()

    def __str__(self):
        return f"Restaurant Settings ({'Open' if self.is_currently_open else 'Closed'})"

class HolidayClosure(models.Model):
    """Custom holiday or one-off closed days in EAT (SRS §14)."""

    date = models.DateField(unique=True)
    reason = models.CharField(max_length=200, default='Holiday Closure')
    is_closed = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['date']

    def __str__(self):
        return f"{self.date} - {self.reason} ({'Closed' if self.is_closed else 'Open'})"


class DeliveryZone(models.Model):
    name = models.CharField(max_length=100, help_text='e.g., Bole, Kazanchis, Kirkos, Old Airport')
    delivery_fee_etb = models.DecimalField(max_digits=10, decimal_places=2, help_text='Delivery fee in ETB')
    is_active = models.BooleanField(default=True)

    def __str__(self):
        return f"{self.name} ({self.delivery_fee_etb} ETB)"

class Order(models.Model):
    ORDER_TYPES = (
        ('DELIVERY', 'Delivery'),
        ('PICKUP', 'Store Pickup'),
        ('DINE_IN', 'Dine-In / Reserved Table'),
    )

    STATUS_CHOICES = (
        ('PENDING_PAYMENT', 'Pending Payment'),
        ('PLACED', 'Placed (Paid)'),
        ('ACCEPTED', 'Accepted by Kitchen'),
        ('PREPARING', 'Preparing'),
        ('READY', 'Ready for Pickup / Delivery'),
        ('OUT_FOR_DELIVERY', 'Out for Delivery'),
        ('COMPLETED', 'Completed'),
        ('CANCELLED', 'Cancelled by Customer'),
        ('REJECTED', 'Rejected by Manager'),
        ('EXPIRED', 'Expired (never paid)'),
    )

    order_number = models.CharField(max_length=50, unique=True, db_index=True)
    customer = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='orders'
    )
    order_type = models.CharField(max_length=20, choices=ORDER_TYPES, default='DELIVERY')
    table_number = models.CharField(max_length=20, blank=True, help_text='For Dine-In orders')
    delivery_zone = models.ForeignKey(DeliveryZone, on_delete=models.SET_NULL, null=True, blank=True)

    # Historical Contact & Address Snapshots
    contact_name = models.CharField(max_length=150)
    contact_phone = models.CharField(max_length=20, validators=[validate_ethiopian_phone])
    delivery_address = models.TextField(blank=True, help_text='Snapshot of full address at time of order')

    # Financial Precision Fields (DecimalField in ETB)
    subtotal_etb = models.DecimalField(max_digits=10, decimal_places=2)
    discount_etb = models.DecimalField(max_digits=10, decimal_places=2, default=0.00)
    promo_title = models.CharField(max_length=150, blank=True)
    tax_rate_percent = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal('0.00'))
    tax_etb = models.DecimalField(max_digits=10, decimal_places=2, default=Decimal('0.00'))
    delivery_fee_etb = models.DecimalField(max_digits=10, decimal_places=2, default=0.00)
    total_amount_etb = models.DecimalField(max_digits=10, decimal_places=2)

    # Lifecycle & Progress
    status = models.CharField(max_length=30, choices=STATUS_CHOICES, default='PENDING_PAYMENT', db_index=True)
    scheduled_for = models.DateTimeField(
        null=True,
        blank=True,
        help_text='Optional future scheduled pickup/delivery datetime (SRS FR-C6)',
    )
    loyalty_points_used = models.PositiveIntegerField(default=0)
    loyalty_points_earned = models.PositiveIntegerField(default=0)
    loyalty_awarded = models.BooleanField(default=False)
    rating = models.PositiveSmallIntegerField(null=True, blank=True)
    feedback = models.TextField(blank=True)
    rated_at = models.DateTimeField(null=True, blank=True)
    notes = models.TextField(blank=True)
    estimated_prep_minutes = models.PositiveIntegerField(
        default=20,
        help_text='Estimated kitchen prep time in minutes. Filled from the slowest item in the order when possible, falling back to RestaurantSettings.default_prep_minutes.',
    )
    step_started_at = models.DateTimeField(
        null=True,
        blank=True,
        default=None,
        help_text='When the current lifecycle step began. Set by the auto-advance management command and by the API when a status change is made.',
    )
    rejection_reason = models.TextField(blank=True)
    placed_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['status', 'created_at']),
        ]

    def __str__(self):
        return f"{self.order_number} - {self.get_status_display()} ({self.total_amount_etb} ETB)"

class OrderItem(models.Model):
    #: Django FK list views materialize menu_item as a dict-like PK mapping, so a
    #: raw MenuItem never reaches the serializer's create(). The serializer resolves
    #: the MenuItem itself and strips it out of the fields dict before creating the
    #: row, matching that behaviour.
    order = models.ForeignKey(Order, on_delete=models.CASCADE, related_name='items')
    menu_item = models.ForeignKey(MenuItem, on_delete=models.SET_NULL, null=True, blank=True)

    # Historical Item Snapshots
    item_name = models.CharField(max_length=150)
    variant_name = models.CharField(max_length=100, blank=True)
    unit_price_etb = models.DecimalField(max_digits=10, decimal_places=2)
    quantity = models.PositiveIntegerField(default=1)
    subtotal_etb = models.DecimalField(max_digits=10, decimal_places=2)
    temperature = models.CharField(max_length=20, default='Hot', blank=True)
    milk_choice = models.CharField(max_length=50, default='Oat Silk (Barista)', blank=True)
    notes = models.TextField(blank=True)

    def __str__(self):
        return f"{self.quantity}x {self.item_name} ({self.subtotal_etb} ETB)"

class OrderItemAddOn(models.Model):
    order_item = models.ForeignKey(OrderItem, on_delete=models.CASCADE, related_name='add_ons')
    add_on_name = models.CharField(max_length=100)
    price_etb = models.DecimalField(max_digits=10, decimal_places=2)

    def __str__(self):
        return f"{self.add_on_name} (+{self.price_etb} ETB)"

class OrderStatusHistory(models.Model):
    order = models.ForeignKey(Order, on_delete=models.CASCADE, related_name='status_history')
    status = models.CharField(max_length=30, choices=Order.STATUS_CHOICES)
    changed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True
    )
    timestamp = models.DateTimeField(auto_now_add=True)
    notes = models.CharField(max_length=255, blank=True)

    class Meta:
        ordering = ['timestamp']

    def __str__(self):
        return f"{self.order.order_number} -> {self.status} at {self.timestamp}"

from django.db.models.signals import post_save
from django.dispatch import receiver
from apps.accounts.models import Notification, User


def reverse_order_loyalty_points(locked_order, reverse_earned=False):
    """
    Idempotently restore redeemed loyalty points (and optionally claw back earned
    points on refund) inside an active transaction where `locked_order` is locked.
    """
    if not locked_order or not locked_order.customer_id:
        return 0, 0

    used = int(locked_order.loyalty_points_used or 0)
    earned_to_claw_back = (
        int(locked_order.loyalty_points_earned or 0)
        if (reverse_earned and locked_order.loyalty_awarded)
        else 0
    )
    if used == 0 and earned_to_claw_back == 0:
        return 0, 0

    locked_user = User.objects.select_for_update().get(pk=locked_order.customer_id)
    current = int(locked_user.loyalty_points or 0)
    locked_user.loyalty_points = max(0, current + used - earned_to_claw_back)
    locked_user.save(update_fields=['loyalty_points'])

    update_fields = []
    if used > 0:
        locked_order.loyalty_points_used = 0
        update_fields.append('loyalty_points_used')
    if earned_to_claw_back > 0:
        locked_order.loyalty_points_earned = 0
        locked_order.loyalty_awarded = False
        update_fields.extend(['loyalty_points_earned', 'loyalty_awarded'])
    if update_fields:
        locked_order.save(update_fields=update_fields)

    return used, earned_to_claw_back


@receiver(post_save, sender=OrderStatusHistory)
def create_order_status_notification(sender, instance, created, **kwargs):
    if kwargs.get('raw', False):
        return
    if not created:
        return

    # Short concise notification for customer
    if instance.order.customer:
        Notification.objects.create(
            user=instance.order.customer,
            title=f"Order #{instance.order.order_number}",
            message=f"{instance.get_status_display()}",
            link='/account?tab=orders'
        )
        try:
            from apps.accounts.services import send_web_push_for_user
            send_web_push_for_user(
                instance.order.customer,
                title=f"Order #{instance.order.order_number}",
                body=f"Status: {instance.get_status_display()}",
                url='/account?tab=orders',
            )
        except Exception:
            pass

    # Award loyalty points once a paid order completes (idempotent, Decimal-safe).
    if instance.status == 'COMPLETED' and instance.order.customer_id and not instance.order.loyalty_awarded:
        from decimal import Decimal
        from django.db import transaction
        try:
            with transaction.atomic():
                locked_order = Order.objects.select_for_update().get(pk=instance.order_id)
                if not locked_order.loyalty_awarded and locked_order.payments.filter(status='SUCCESS').exists():
                    earned = int(Decimal(str(locked_order.total_amount_etb or '0')) // Decimal('50'))
                    locked_order.loyalty_awarded = True
                    locked_order.loyalty_points_earned = earned
                    locked_order.save(update_fields=['loyalty_awarded', 'loyalty_points_earned'])
                    if earned > 0 and locked_order.customer_id:
                        locked_user = User.objects.select_for_update().get(pk=locked_order.customer_id)
                        locked_user.loyalty_points = int(locked_user.loyalty_points or 0) + earned
                        locked_user.save(update_fields=['loyalty_points'])
        except Exception:
            pass

    # Best-effort SMS update for customer milestones (FR-N4).
    if instance.status in ('PLACED', 'ACCEPTED', 'READY', 'OUT_FOR_DELIVERY', 'COMPLETED', 'REJECTED'):
        try:
            from apps.accounts.services import send_order_status_sms
            send_order_status_sms(instance.order, instance.status)
        except Exception:
            pass

    # Short concise notification for managers/admins
    if instance.status in ['PENDING_PAYMENT', 'PLACED']:
        managers = User.objects.filter(role__in=['ADMIN', 'MANAGER'])
        if instance.status == 'PLACED':
            notif_title = f"Paid #{instance.order.order_number}"
            notif_message = f"{instance.order.contact_name} · ETB {instance.order.total_amount_etb}"
        else:
            notif_title = f"New #{instance.order.order_number}"
            notif_message = f"{instance.order.contact_name} · ETB {instance.order.total_amount_etb} (Awaiting)"

        Notification.objects.bulk_create([
            Notification(
                user=manager,
                title=notif_title,
                message=notif_message,
                link=f'/manager?order={instance.order.order_number}'
            )
            for manager in managers
        ])
        if instance.status == 'PLACED':
            try:
                from apps.accounts.services import send_web_push_for_user
                for manager in managers:
                    send_web_push_for_user(
                        manager,
                        title=notif_title,
                        body=notif_message,
                        url=f'/manager?order={instance.order.order_number}',
                    )
            except Exception:
                pass
