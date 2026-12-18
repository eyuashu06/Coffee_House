from decimal import Decimal
from django.test import TestCase
from apps.menu.models import Category, MenuItem, ItemVariant, AddOn

class MenuModelTests(TestCase):
    def setUp(self):
        self.category = Category.objects.create(name='Coffee', slug='coffee')
        self.menu_item = MenuItem.objects.create(
            name='Ethiopian Geisha Pour-Over',
            slug='ethiopian-geisha-pour-over',
            description='Single-origin micro-lot from Bench Maji.',
            category=self.category,
            base_price_etb=Decimal('250.00'),
            is_available=True
        )

    def test_menu_item_decimal_precision(self):
        self.assertEqual(self.menu_item.base_price_etb, Decimal('250.00'))
        self.assertIsInstance(self.menu_item.base_price_etb, Decimal)

    def test_variants_and_addons(self):
        variant = ItemVariant.objects.create(
            menu_item=self.menu_item,
            name='Large',
            price_modifier_etb=Decimal('50.00')
        )
        addon = AddOn.objects.create(
            menu_item=self.menu_item,
            name='Extra Shot',
            price_etb=Decimal('35.00')
        )

        self.assertEqual(variant.price_modifier_etb, Decimal('50.00'))
        self.assertEqual(addon.price_etb, Decimal('35.00'))


class MenuTimeWindowAndDietaryTests(TestCase):
    def setUp(self):
        from datetime import time, datetime
        from django.utils import timezone
        self.time = time
        self.datetime = datetime
        self.tz = timezone.get_current_timezone()
        self.category = Category.objects.create(name='Breakfast', slug='breakfast')
        self.morning_item = MenuItem.objects.create(
            name='Chechebsa Special',
            slug='chechebsa-special',
            description='Spiced flatbread breakfast special.',
            category=self.category,
            base_price_etb=Decimal('220.00'),
            is_available=True,
            is_daily_special=True,
            available_from=time(7, 0),
            available_until=time(11, 30),
            dietary_tags=['Vegetarian', 'Spicy'],
            allergens=['Gluten', 'Dairy'],
        )
        self.overnight_item = MenuItem.objects.create(
            name='Late Night Espresso',
            slug='late-night-espresso',
            description='Available overnight.',
            category=self.category,
            base_price_etb=Decimal('90.00'),
            is_available=True,
            available_from=time(22, 0),
            available_until=time(2, 0),
        )
        from apps.menu.views import _bump_catalog_cache_version
        _bump_catalog_cache_version()

    def test_time_window_availability_normal_and_overnight(self):
        in_morning = self.timezone_dt(9, 15)
        after_morning = self.timezone_dt(14, 0)
        self.assertTrue(self.morning_item.is_available_now(in_morning))
        self.assertFalse(self.morning_item.is_available_now(after_morning))

        late_night = self.timezone_dt(23, 30)
        early_morning = self.timezone_dt(1, 0)
        midday = self.timezone_dt(12, 0)
        self.assertTrue(self.overnight_item.is_available_now(late_night))
        self.assertTrue(self.overnight_item.is_available_now(early_morning))
        self.assertFalse(self.overnight_item.is_available_now(midday))

        self.morning_item.is_available = False
        self.assertFalse(self.morning_item.is_available_now(in_morning))

    def timezone_dt(self, hour, minute):
        from django.utils import timezone
        return timezone.make_aware(self.datetime(2026, 12, 17, hour, minute), self.tz)

    def test_menu_api_exposes_special_dietary_and_allergens(self):
        res = self.client.get('/api/v1/menu/items/')
        self.assertEqual(res.status_code, 200)
        items = res.json()
        if isinstance(items, dict):
            items = items.get('results', [])
        match = next((x for x in items if x['id'] == self.morning_item.id), None)
        self.assertIsNotNone(match)
        self.assertTrue(match['is_daily_special'])
        self.assertEqual(match['dietary_tags'], ['Vegetarian', 'Spicy'])
        self.assertEqual(match['allergens'], ['Gluten', 'Dairy'])
        self.assertIn('is_available_now', match)


class CategoryCrudAndMenuSortingTests(TestCase):
    """Verify FR-M1 category CRUD guards and FR-M5 Popular/New tags and sorting."""

    def setUp(self):
        from django.contrib.auth import get_user_model
        from rest_framework.test import APIClient
        from apps.menu.views import _bump_catalog_cache_version

        User = get_user_model()
        self.client = APIClient()
        self.manager = User.objects.create_user(
            username='menumanager',
            email='menumanager@bunahub.et',
            password='TestPassword123!',
            role='MANAGER',
            is_staff=True,
        )
        self.customer = User.objects.create_user(
            username='menucustomer',
            email='menucustomer@bunahub.et',
            password='TestPassword123!',
            role='CUSTOMER',
        )
        self.cat = Category.objects.create(name='Specialty Drinks', slug='specialty-drinks', display_order=1)
        self.cheap = MenuItem.objects.create(
            name='Iced Tea',
            slug='iced-tea',
            description='Refreshing tea.',
            category=self.cat,
            base_price_etb=Decimal('80.00'),
            is_available=True,
            is_new=True,
        )
        self.expensive = MenuItem.objects.create(
            name='Signature Geisha',
            slug='signature-geisha',
            description='Top-rated pour over.',
            category=self.cat,
            base_price_etb=Decimal('320.00'),
            is_available=True,
            is_popular=True,
        )
        _bump_catalog_cache_version()

    def test_category_crud_and_non_empty_delete_guard(self):
        self.client.force_authenticate(self.customer)
        forbidden = self.client.post('/api/v1/menu/categories/', {'name': 'Desserts'}, format='json')
        self.assertEqual(forbidden.status_code, 403)

        self.client.force_authenticate(self.manager)
        created = self.client.post('/api/v1/menu/categories/', {
            'name': 'Fresh Juices',
            'icon': 'emoji_food_beverage',
            'display_order': 5,
        }, format='json')
        self.assertEqual(created.status_code, 201)
        new_cat_id = created.data['id']
        self.assertEqual(created.data['slug'], 'fresh-juices')

        # Deactivating hides from public list, but manager with ?all=true still sees it
        self.client.patch(f'/api/v1/menu/categories/{new_cat_id}/', {'is_active': False}, format='json')
        self.client.force_authenticate(None)
        pub_cats = self.client.get('/api/v1/menu/categories/').json()
        pub_list = pub_cats if isinstance(pub_cats, list) else pub_cats.get('results', [])
        self.assertFalse(any(c['id'] == new_cat_id for c in pub_list))

        self.client.force_authenticate(self.manager)
        mgr_cats = self.client.get('/api/v1/menu/categories/?all=true').json()
        mgr_list = mgr_cats if isinstance(mgr_cats, list) else mgr_cats.get('results', [])
        self.assertTrue(any(c['id'] == new_cat_id for c in mgr_list))

        # Cannot delete category that still has items
        blocked = self.client.delete(f'/api/v1/menu/categories/{self.cat.id}/')
        self.assertEqual(blocked.status_code, 400)

        # Empty category deletes cleanly
        ok_del = self.client.delete(f'/api/v1/menu/categories/{new_cat_id}/')
        self.assertEqual(ok_del.status_code, 204)

    def test_menu_ordering_and_popular_new_flags(self):
        asc_res = self.client.get('/api/v1/menu/items/?ordering=price_asc').json()
        asc_items = asc_res if isinstance(asc_res, list) else asc_res.get('results', [])
        asc_prices = [Decimal(str(i['base_price_etb'])) for i in asc_items]
        self.assertEqual(asc_prices, sorted(asc_prices))

        desc_res = self.client.get('/api/v1/menu/items/?ordering=price_desc').json()
        desc_items = desc_res if isinstance(desc_res, list) else desc_res.get('results', [])
        desc_prices = [Decimal(str(i['base_price_etb'])) for i in desc_items]
        self.assertEqual(desc_prices, sorted(desc_prices, reverse=True))

        pop_res = self.client.get('/api/v1/menu/items/?ordering=popular').json()
        pop_items = pop_res if isinstance(pop_res, list) else pop_res.get('results', [])
        self.assertEqual(pop_items[0]['id'], self.expensive.id)
        self.assertTrue(pop_items[0]['is_popular'])

        new_res = self.client.get('/api/v1/menu/items/?ordering=newest').json()
        new_items = new_res if isinstance(new_res, list) else new_res.get('results', [])
        self.assertEqual(new_items[0]['id'], self.cheap.id)
        self.assertTrue(new_items[0]['is_new'])

    def test_menu_item_create_update_delete_and_audit(self):
        from apps.core.models import AuditLog

        self.client.force_authenticate(self.customer)
        denied = self.client.post('/api/v1/menu/items/', {
            'name': 'Blocked Latte',
            'category_id': self.cat.id,
            'base_price_etb': '150.00',
        }, format='json')
        self.assertEqual(denied.status_code, 403)

        self.client.force_authenticate(self.manager)
        created = self.client.post('/api/v1/menu/items/', {
            'name': 'Harar Pour Over',
            'description': 'Floral single-origin pour over.',
            'category_id': self.cat.id,
            'base_price_etb': '210.00',
            'is_available': True,
        }, format='json')
        self.assertEqual(created.status_code, 201)
        item_id = created.data['id']
        self.assertTrue(AuditLog.objects.filter(action='menu_item.created', target_id=str(item_id)).exists())

        updated = self.client.patch(f'/api/v1/menu/items/{item_id}/', {
            'is_available': False,
            'base_price_etb': '230.00',
        }, format='json')
        self.assertEqual(updated.status_code, 200)
        self.assertFalse(updated.data['is_available'])
        self.assertEqual(Decimal(str(updated.data['base_price_etb'])), Decimal('230.00'))
        self.assertTrue(AuditLog.objects.filter(action='menu_item.updated', target_id=str(item_id)).exists())

        deleted = self.client.delete(f'/api/v1/menu/items/{item_id}/')
        self.assertEqual(deleted.status_code, 204)
        self.assertFalse(MenuItem.objects.filter(pk=item_id).exists())
        self.assertTrue(AuditLog.objects.filter(action='menu_item.deleted', target_id=str(item_id)).exists())

