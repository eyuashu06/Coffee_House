from django.db import models

class Category(models.Model):
    name = models.CharField(max_length=100)
    slug = models.SlugField(unique=True)
    icon = models.CharField(max_length=50, default='local_cafe')
    display_order = models.PositiveIntegerField(default=0)
    is_active = models.BooleanField(default=True)

    class Meta:
        verbose_name_plural = 'Categories'
        ordering = ['display_order', 'name']

    def __str__(self):
        return self.name

class MenuItem(models.Model):
    #: Read in _prepare_line and _order_prep_minutes_from_lines via instance
    #: attributes, not a serializer PK field.

    name = models.CharField(max_length=150)
    slug = models.SlugField(unique=True)
    description = models.TextField()
    category = models.ForeignKey(Category, on_delete=models.CASCADE, related_name='items')
    base_price_etb = models.DecimalField(max_digits=10, decimal_places=2, help_text='Price in ETB')
    image = models.ImageField(upload_to='menu_items/', blank=True, null=True)
    image_url = models.URLField(max_length=500, blank=True, help_text='External image link fallback')
    is_available = models.BooleanField(default=True)
    is_signature = models.BooleanField(default=False)
    is_popular = models.BooleanField(default=False)
    is_new = models.BooleanField(default=False)
    is_daily_special = models.BooleanField(default=False)
    available_from = models.TimeField(
        null=True,
        blank=True,
        help_text='Optional daily start time in EAT (e.g. 07:00 for breakfast menu)',
    )
    available_until = models.TimeField(
        null=True,
        blank=True,
        help_text='Optional daily end time in EAT (e.g. 11:30 for breakfast menu)',
    )
    dietary_tags = models.JSONField(
        default=list,
        blank=True,
        help_text='Dietary labels e.g. ["vegan", "vegetarian", "gluten_free", "dairy_free", "spicy"]',
    )
    allergens = models.JSONField(
        default=list,
        blank=True,
        help_text='Allergen warnings e.g. ["dairy", "gluten", "nuts", "soy", "eggs"]',
    )
    prep_minutes = models.PositiveIntegerField(
        default=20,
        help_text='Estimated kitchen prep time in minutes for this item. Drinks and food can have different values; the order prep time is the slowest item in the order.',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['category', 'name']

    def is_available_now(self, dt=None):
        """Return True when item is enabled and within its optional EAT time window."""
        if not self.is_available:
            return False
        if not self.available_from and not self.available_until:
            return True

        import datetime
        import zoneinfo
        from django.utils import timezone

        try:
            eat_tz = zoneinfo.ZoneInfo('Africa/Addis_Ababa')
        except Exception:
            eat_tz = datetime.timezone(datetime.timedelta(hours=3))

        if dt is None:
            dt = datetime.datetime.now(eat_tz)
        elif timezone.is_aware(dt):
            dt = dt.astimezone(eat_tz)
        else:
            dt = dt.replace(tzinfo=eat_tz)

        current_t = dt.time()
        start = self.available_from
        end = self.available_until
        if start and end:
            if start <= end:
                return start <= current_t <= end
            return current_t >= start or current_t <= end
        if start:
            return current_t >= start
        return current_t <= end

    def get_image_display(self):
        if self.image:
            try:
                if self.image.storage.exists(self.image.name):
                    return self.image.url
            except Exception:
                pass
            if self.image_url:
                return self.image_url
            return self.image.url
        return self.image_url

    def __str__(self):
        return f"{self.name} ({self.base_price_etb} ETB)"

class ItemVariant(models.Model):
    menu_item = models.ForeignKey(MenuItem, on_delete=models.CASCADE, related_name='variants')
    name = models.CharField(max_length=50, help_text='e.g., Small, Medium, Large, Double Shot')
    price_modifier_etb = models.DecimalField(max_digits=10, decimal_places=2, default=0.00)

    def __str__(self):
        return f"{self.menu_item.name} - {self.name} (+{self.price_modifier_etb} ETB)"

class AddOn(models.Model):
    menu_item = models.ForeignKey(MenuItem, on_delete=models.CASCADE, related_name='add_ons')
    name = models.CharField(max_length=100, help_text='e.g., Extra Cheese, Caramel Syrup')
    price_etb = models.DecimalField(max_digits=10, decimal_places=2)

    def __str__(self):
        return f"{self.name} (+{self.price_etb} ETB)"


class CafeSettings(models.Model):
    cafe_name = models.CharField(max_length=120, default='Buna Hub')
    tagline = models.CharField(max_length=200, default='Artisanal Reserve')
    description = models.TextField(
        default='An Ethiopian coffee house in Piassa — ceremony buna, slow teas, and a kitchen that stays open late.'
    )
    primary_phone = models.CharField(max_length=50, default='+251 11 555 0148')
    contact_email = models.EmailField(default='selam@bunahub.et')
    opening_hours = models.CharField(max_length=100, default='1:00 – 3:00')
    ceremony_time = models.CharField(max_length=100, default='9:00 (ከቀኑ 9:00)')
    hero_slides = models.JSONField(default=list, blank=True)
    dining_slides = models.JSONField(default=list, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = 'Cafe Settings'
        verbose_name_plural = 'Cafe Settings'

    def __str__(self):
        return self.cafe_name


class CafeLocation(models.Model):
    name = models.CharField(max_length=150, help_text="e.g. Piassa Flagship, Bole Medhanialem Branch")
    address = models.CharField(max_length=255, help_text="e.g. Gulele Road 14, Piassa")
    city = models.CharField(max_length=100, default='Addis Ababa')
    phone = models.CharField(max_length=50, blank=True, default='+251 11 555 0148')
    email = models.EmailField(blank=True, default='selam@bunahub.et')
    opening_hours = models.CharField(max_length=100, default='1:00 – 3:00')
    is_primary = models.BooleanField(default=False, help_text="Primary / Main Branch")
    is_active = models.BooleanField(default=True)
    display_order = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['display_order', '-is_primary', 'id']

    def __str__(self):
        return f"{self.name} ({self.address}, {self.city})"


class PromotionalEvent(models.Model):
    KIND_CHOICES = (
        ('EVENT', 'Event'),
        ('DISCOUNT', 'Discount Offer'),
        ('AD', 'Announcement / Ad'),
    )

    title = models.CharField(max_length=150)
    subtitle = models.TextField(blank=True)
    badge_text = models.CharField(max_length=40, blank=True, help_text='e.g. 20% OFF, LIVE EVENT, WEEKEND SPECIAL')
    kind = models.CharField(max_length=20, choices=KIND_CHOICES, default='EVENT')
    discount_percent = models.PositiveIntegerField(
        default=0,
        help_text='0 for announcement/event only, or 1–90 for a percentage order discount.',
    )
    promo_code = models.CharField(
        max_length=40,
        blank=True,
        help_text='Optional code (e.g. BUNA15). Leave blank to auto-apply when active.',
    )
    min_order_etb = models.DecimalField(max_digits=10, decimal_places=2, default=0.00)
    cta_label = models.CharField(max_length=60, blank=True, default='Order Now')
    cta_href = models.CharField(max_length=200, blank=True, default='#menu')
    image_url = models.TextField(blank=True, help_text='Optional banner image URL or compressed image data URI')
    starts_at = models.DateTimeField(null=True, blank=True)
    ends_at = models.DateTimeField(null=True, blank=True)
    is_active = models.BooleanField(default=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-is_active', '-created_at']

    def is_live_now(self, now=None):
        from django.utils import timezone
        if not self.is_active:
            return False
        now = now or timezone.now()
        if self.starts_at and self.starts_at > now:
            return False
        if self.ends_at and self.ends_at < now:
            return False
        return True

    def __str__(self):
        return f"{self.title} ({self.kind})"
