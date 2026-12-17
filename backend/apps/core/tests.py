"""
The rate limits themselves (SRS §12).

Every other suite runs with throttling stood down, because DRF keeps its counters in
the cache for the life of the process and the whole suite shares one address. These
tests turn it back on so the limits are actually proven, rather than merely declared
in settings.
"""

from unittest import mock

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework import status
from rest_framework.test import APIClient

from apps.core import throttling
from apps.core.throttling import ScopedThrottle, running_tests, throttling_active
from apps.orders.models import Order

User = get_user_model()


class ThrottleTestCase(TestCase):
    """Base class: throttling on, cache clean, rates restored afterwards."""

    throttle_rates: dict = {}

    def setUp(self):
        super().setUp()
        self.rates = dict(self.throttle_rates)
        activate = mock.patch.object(throttling, 'throttling_active', return_value=True)
        # The rates are patched onto the class rather than through override_settings
        # because DRF reads THROTTLE_RATES into a class attribute at import time, so
        # a settings override made later never reaches the throttle.
        apply_rates = mock.patch.object(ScopedThrottle, 'THROTTLE_RATES', self.rates)
        activate.start()
        apply_rates.start()
        self.addCleanup(activate.stop)
        self.addCleanup(apply_rates.stop)
        # Counts live in the cache for the life of the process, so a test that did not
        # start clean would pass or fail depending on what ran before it.
        cache.clear()
        self.addCleanup(cache.clear)


class LoginThrottleTests(ThrottleTestCase):
    """
    Unlimited sign-in is a password-guessing oracle.

    20/minute in settings is far above a human typing and far below a script; the
    test uses a tiny rate so it can actually reach the wall.
    """

    throttle_rates = {'auth_login': '3/min'}

    def setUp(self):
        super().setUp()
        User.objects.create_user(
            username='guessme', email='guessme@example.org',
            password='Password123!', phone='+251911000000',
        )
        self.client = APIClient()

    def _attempt(self):
        return self.client.post('/api/v1/auth/login/', {
            'email': 'guessme@example.org', 'password': 'not-the-password',
        }, format='json')

    def test_repeated_failures_are_eventually_refused(self):
        statuses = [self._attempt().status_code for _ in range(5)]
        self.assertIn(status.HTTP_429_TOO_MANY_REQUESTS, statuses)

    def test_the_limit_is_per_address_not_global(self):
        for _ in range(5):
            self._attempt()

        # Every test client request comes from 127.0.0.1, so a genuinely different
        # caller has to say so. This is the whole point of scoping the limit to the
        # address: one attacker must not lock out everyone behind the same NAT.
        other = APIClient()
        res = other.post('/api/v1/auth/login/', {
            'email': 'guessme@example.org', 'password': 'not-the-password',
        }, format='json', REMOTE_ADDR='203.0.113.7')
        self.assertNotEqual(res.status_code, status.HTTP_429_TOO_MANY_REQUESTS)

    def test_reading_the_profile_is_not_throttled_by_signin_attempts(self):
        """Flooding sign-in must not lock the same address out of everything."""
        for _ in range(5):
            self._attempt()
        res = self.client.get('/api/v1/auth/me/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)


class PasswordResetThrottleTests(ThrottleTestCase):
    """Each reset attempt mails somebody, so the limit is tight by design."""

    throttle_rates = {'auth_password_reset': '2/hour'}

    def setUp(self):
        super().setUp()
        User.objects.create_user(
            username='resettarget', email='reset@example.org',
            password='Password123!', phone='+251911000000',
        )
        self.client = APIClient()

    def _request(self):
        return self.client.post(
            '/api/v1/auth/password-reset/', {'email': 'reset@example.org'}, format='json')

    def test_reset_requests_are_limited(self):
        codes = [self._request().status_code for _ in range(5)]
        self.assertIn(status.HTTP_429_TOO_MANY_REQUESTS, codes)


class OrderCreationThrottleTests(ThrottleTestCase):
    """Order creation is the expensive write; reads must stay unlimited."""

    throttle_rates = {'order_create': '2/min'}

    def setUp(self):
        super().setUp()
        self.client = APIClient()

    def _create(self):
        return self.client.post('/api/v1/orders/', {
            'order_type': 'PICKUP', 'contact_name': 'Flooder',
            'contact_phone': '+251911111111', 'items': [],
        }, format='json')

    def test_creating_orders_in_a_loop_is_refused(self):
        codes = [self._create().status_code for _ in range(5)]
        self.assertIn(status.HTTP_429_TOO_MANY_REQUESTS, codes)

    def test_the_kitchen_can_still_poll_the_order_list(self):
        """The dashboard polls every five seconds; it must never hit this limit."""
        for _ in range(5):
            self._create()
        manager = User.objects.create_user(
            username='poller', email='poller@example.org',
            password='Password123!', role='MANAGER',
        )
        self.client.force_authenticate(manager)
        for _ in range(10):
            res = self.client.get('/api/v1/orders/?page_size=200')
            self.assertEqual(res.status_code, status.HTTP_200_OK)


class PaymentThrottleTests(ThrottleTestCase):
    throttle_rates = {'payment_init': '2/min', 'payment_verify': '2/min'}

    def setUp(self):
        super().setUp()
        self.user = User.objects.create_user(
            username='floodpayer', email='floodpayer@example.org', password='Password123!')
        self.order = Order.objects.create(
            customer=self.user, order_number='ORD-THROTTLE-1', order_type='PICKUP',
            contact_name='Flood', contact_phone='+251911000000',
            subtotal_etb=100, total_amount_etb=100, status='PENDING_PAYMENT',
        )
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def _initialize(self):
        return self.client.post('/api/v1/payments/initialize/', {
            'order_id': self.order.id, 'payment_method': 'telebirr',
            'phone_number': '251900000000',
        }, format='json')

    def test_payment_initialisation_is_limited(self):
        codes = [self._initialize().status_code for _ in range(4)]
        self.assertIn(status.HTTP_429_TOO_MANY_REQUESTS, codes)

    def test_the_verify_endpoint_has_its_own_budget(self):
        """Polling for a settling payment must not exhaust the payment-init limit."""
        for _ in range(4):
            self._initialize()
        # Every attempt above was refused, so there is no transaction to verify; the
        # point is that the endpoint answers rather than throttling.
        res = self.client.get('/api/v1/payments/verify/TX-DOES-NOT-EXIST/')
        self.assertEqual(res.status_code, status.HTTP_404_NOT_FOUND)


class ThrottleStandDownTests(TestCase):
    """The stand-down is deliberate, bounded, and provable."""

    def test_it_recognises_the_test_runner_and_nothing_else(self):
        self.assertTrue(running_tests(['manage.py', 'test', 'apps']))
        self.assertFalse(running_tests(['manage.py', 'runserver', '0.0.0.0:8000']))
        self.assertFalse(running_tests(['manage.py', 'migrate']))

    def test_throttling_is_off_while_the_suite_runs(self):
        self.assertFalse(throttling_active())

    def test_the_throttle_is_the_stock_drf_one_when_active(self):
        """Only the stand-down is ours; the limiting behaviour is DRF's."""
        import rest_framework.throttling as drf_throttling

        self.assertTrue(issubclass(ScopedThrottle, drf_throttling.ScopedRateThrottle))
        self.assertEqual(ScopedThrottle.scope_attr, 'throttle_scope')


class PasswordResetTokenExposureTests(TestCase):
    """
    A working reset token in the response body is an account takeover.

    It was returned unconditionally, "for testing", which meant anyone who could call
    the endpoint could reset any registered user's password without touching their
    mailbox. The local console mail backend already prints the link, so the
    convenience was never needed.
    """

    def setUp(self):
        self.client = APIClient()
        self.user = User.objects.create_user(
            username='victim', email='victim@example.org',
            password='Password123!', phone='+251911000000',
        )

    def _request_reset(self):
        return self.client.post(
            '/api/v1/auth/password-reset/', {'email': 'victim@example.org'}, format='json')

    def test_the_token_is_not_handed_back_by_default(self):
        res = self._request_reset()
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertNotIn('token', res.data)
        self.assertNotIn('uidb64', res.data)

    def test_the_token_is_still_mailed(self):
        """Withholding it from the response must not break the actual flow."""
        from django.core import mail

        with self.settings(EMAIL_BACKEND='django.core.mail.backends.locmem.EmailBackend'):
            self._request_reset()
        self.assertEqual(len(mail.outbox), 1)
        self.assertIn('reset-password?uid=', mail.outbox[0].body)

    def test_a_developer_can_opt_back_in(self):
        with override_settings(EXPOSE_PASSWORD_RESET_TOKEN=True):
            res = self._request_reset()
        self.assertIn('token', res.data)
        self.assertIn('uidb64', res.data)

    def test_the_exposed_token_only_resets_that_users_password(self):
        """Opting in must not hand out a token for somebody else's account."""
        other = User.objects.create_user(
            username='bystander', email='bystander@example.org',
            password='Password123!', phone='+251911000001',
        )
        with override_settings(EXPOSE_PASSWORD_RESET_TOKEN=True):
            res = self._request_reset()

        confirm = self.client.post('/api/v1/auth/password-reset/confirm/', {
            'uidb64': res.data['uidb64'], 'token': res.data['token'],
            'new_password': 'Hijacked123!',
        }, format='json')
        self.assertEqual(confirm.status_code, status.HTTP_200_OK)

        other.refresh_from_db()
        self.user.refresh_from_db()
        # Only the account the link was requested for changed.
        self.assertTrue(self.user.check_password('Hijacked123!'))
        self.assertFalse(other.check_password('Hijacked123!'))

class UrlMountTests(TestCase):
    """
    `/api/v1/` is the API and `/api/` is a legacy alias for the same routes.

    The alias used to be included without a namespace, so its route names landed in
    the global reverse dict alongside the versioned ones. Whichever include was
    registered last won every reverse() - and that was the alias - so anything
    building a URL by name produced `/api/...` for an API documented as
    `/api/v1/...`. Namespacing each mount makes the choice explicit at every call
    site instead of leaving it to include order.
    """

    def test_the_versioned_mount_wins_the_default_reverse(self):
        """Both mounts are namespaced, so an unqualified name resolves to neither."""
        from django.urls import NoReverseMatch, reverse

        with self.assertRaises(NoReverseMatch):
            reverse('order-list')
        self.assertTrue(reverse('v1:order-list').startswith('/api/v1/orders'))

    def test_each_mount_resolves_to_its_own_prefix(self):
        from django.urls import reverse

        for name in ('order-list', 'auth-me', 'menu-items-list'):
            self.assertTrue(reverse(f'v1:{name}').startswith('/api/v1/'), name)
            self.assertTrue(reverse(f'unversioned:{name}').startswith('/api/'), name)
            self.assertFalse(reverse(f'unversioned:{name}').startswith('/api/v1/'), name)

    def test_both_mounts_still_serve_the_whole_api(self):
        for prefix in ('/api/v1/', '/api/'):
            for path in ('menu/items/', 'delivery-zones/', 'restaurant-settings/',
                         'auth/me/', 'assistant/quick-actions/'):
                res = self.client.get(f'{prefix}{path}')
                # 401 would mean "needs a sign-in", which is a working route; 404
                # would mean the alias lost a branch somewhere.
                self.assertNotEqual(res.status_code, status.HTTP_404_NOT_FOUND,
                                    f'{prefix}{path}')

    def test_the_openapi_schema_still_generates(self):
        """Two namespaced mounts of one app list is unusual; the schema must cope."""
        res = self.client.get('/api/schema/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)


class ReadReplicaRouterTests(TestCase):
    """Database load-balancing router tests."""

    def setUp(self):
        super().setUp()
        from coffee_project.db_router import ReadReplicaRouter

        self.router = ReadReplicaRouter()
        ReadReplicaRouter._cycle_cache = None
        ReadReplicaRouter._cycle_aliases = ()

    def test_falls_back_to_default_without_replicas(self):
        from apps.menu.models import MenuItem

        with override_settings(DATABASES={'default': {'ENGINE': 'django.db.backends.sqlite3'}}):
            self.assertEqual(self.router.db_for_read(MenuItem), 'default')
            self.assertEqual(self.router.db_for_write(MenuItem), 'default')

    def test_balances_reads_across_multiple_replicas_and_pins_writes(self):
        from apps.menu.models import MenuItem
        from apps.orders.models import Order

        dbs = {
            'default': {'ENGINE': 'django.db.backends.sqlite3'},
            'replica_1': {'ENGINE': 'django.db.backends.sqlite3'},
            'replica_2': {'ENGINE': 'django.db.backends.sqlite3'},
        }
        with override_settings(DATABASES=dbs):
            # Inside TestCase, Django wraps each test in an atomic block; simulate non-atomic read
            with mock.patch('coffee_project.db_router.connections', {'default': mock.Mock(in_atomic_block=False)}):
                picks = [self.router.db_for_read(MenuItem) for _ in range(4)]
                self.assertEqual(picks, ['replica_1', 'replica_2', 'replica_1', 'replica_2'])
                # Write-critical apps stay on Primary even for reads
                self.assertEqual(self.router.db_for_read(Order), 'default')

            # Inside an explicit atomic block, reads stay on Primary
            with mock.patch('coffee_project.db_router.connections', {'default': mock.Mock(in_atomic_block=True)}):
                self.assertEqual(self.router.db_for_read(MenuItem), 'default')

            self.assertEqual(self.router.db_for_write(MenuItem), 'default')
            self.assertTrue(self.router.allow_migrate('default', 'menu'))
            self.assertFalse(self.router.allow_migrate('replica_1', 'menu'))


class HealthCheckAndCacheVersioningTests(TestCase):
    """Verify /api/v1/health/ and non-destructive catalog cache invalidation."""

    def setUp(self):
        super().setUp()
        cache.clear()
        self.client = APIClient()

    def test_health_check_endpoint_returns_healthy(self):
        res = self.client.get('/api/v1/health/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['status'], 'healthy')
        self.assertEqual(res.data['database']['primary']['status'], 'ok')
        self.assertEqual(res.data['cache']['status'], 'ok')

    def test_head_requests_return_empty_body(self):
        root_res = self.client.head('/')
        self.assertEqual(root_res.status_code, status.HTTP_200_OK)
        self.assertEqual(root_res.content, b'')

        health_res = self.client.head('/api/v1/health/')
        self.assertEqual(health_res.status_code, status.HTTP_200_OK)
        self.assertEqual(health_res.content, b'')

    def test_catalog_cache_bump_preserves_unrelated_keys(self):
        from apps.menu.views import _bump_catalog_cache_version, _get_catalog_cache_version

        cache.set('throttle_test_key', 'keep-me', timeout=60)
        v1 = _get_catalog_cache_version()
        _bump_catalog_cache_version()
        v2 = _get_catalog_cache_version()
        self.assertGreater(v2, v1)
        self.assertEqual(cache.get('throttle_test_key'), 'keep-me')


class SecurityAndConfigHardeningTests(TestCase):
    """Guard against hardcoded credentials and unsafe DB/SMS fallbacks."""

    def test_settings_contains_no_hardcoded_secret_literals(self):
        from pathlib import Path

        settings_path = Path(__file__).resolve().parents[2] / 'coffee_project' / 'settings.py'
        source = settings_path.read_text(encoding='utf-8')
        forbidden_markers = (
            'DEFAULT_NEON_DATABASE_URL',
            'CHASECK_TEST-',
            'CHAPUBK_TEST-',
            'vk_live_',
            'txb_',
            'esms_live_',
            'ICR3X8',
            'npg_',
            'mmry aavx',
            'NkU1iFiDH',
        )
        for marker in forbidden_markers:
            self.assertNotIn(marker, source, f'Hardcoded secret marker found in settings.py: {marker}')

    def test_send_otp_sms_skips_network_when_unconfigured(self):
        from apps.accounts.services import send_otp_sms

        with override_settings(TEXTBEE_API_KEY='', SMSETHIOPIA_API_KEY='', ESMS_API_KEY=''):
            with mock.patch('apps.accounts.services.urllib.request.urlopen') as mock_urlopen:
                sent, details = send_otp_sms('+251911223344', '123456')

        self.assertFalse(sent)
        self.assertEqual(details.get('error'), 'No SMS gateway configured.')
        mock_urlopen.assert_not_called()

    def test_s3_bucket_requires_django_storages_when_enabled(self):
        import sys
        import types
        from coffee_project.settings import _build_s3_storage_config

        with mock.patch.dict(sys.modules, {'storages': None, 'storages.backends': None, 'storages.backends.s3': None}):
            with self.assertRaises(RuntimeError):
                _build_s3_storage_config('buna-media-bucket')

        fake_s3 = types.ModuleType('storages.backends.s3')
        fake_backends = types.ModuleType('storages.backends')
        fake_storages = types.ModuleType('storages')
        fake_backends.s3 = fake_s3
        fake_storages.backends = fake_backends
        with mock.patch.dict(
            sys.modules,
            {
                'storages': fake_storages,
                'storages.backends': fake_backends,
                'storages.backends.s3': fake_s3,
            },
        ):
            cfg = _build_s3_storage_config('buna-media-bucket')
        self.assertEqual(cfg['BACKEND'], 'storages.backends.s3.S3Storage')
        self.assertEqual(cfg['OPTIONS']['bucket_name'], 'buna-media-bucket')


class LiveVersionAndAuditTests(TestCase):
    """Verify shared-cache live revision bumps and structured audit emission."""

    def setUp(self):
        super().setUp()
        cache.clear()
        self.client = APIClient()

    def test_live_version_endpoint_reflects_scope_bumps_without_clearing_cache(self):
        from apps.core.live import bump_live_version

        cache.set('unrelated_throttle_bucket', 'alive', timeout=60)
        initial = self.client.get('/api/v1/live-version/')
        self.assertEqual(initial.status_code, status.HTTP_200_OK)
        self.assertEqual(initial['Cache-Control'], 'no-store')
        self.assertEqual(initial.data, {'orders': 1, 'reservations': 1, 'menu': 1})

        bump_live_version('orders', 'reservations')
        bump_live_version('orders')

        updated = self.client.get('/api/v1/live-version/')
        self.assertEqual(updated.status_code, status.HTTP_200_OK)
        self.assertEqual(updated.data['orders'], 3)
        self.assertEqual(updated.data['reservations'], 2)
        self.assertEqual(updated.data['menu'], 1)
        self.assertEqual(cache.get('unrelated_throttle_bucket'), 'alive')

    def test_record_audit_event_emits_structured_json(self):
        import json
        from types import SimpleNamespace
        from apps.core.audit import record_audit_event

        actor = SimpleNamespace(is_authenticated=True, id=42, username='manager1', role='MANAGER')
        fake_req = SimpleNamespace(META={'HTTP_X_FORWARDED_FOR': '198.51.100.2, 10.0.0.1'})

        with self.assertLogs('buna_hub.audit', level='INFO') as logs:
            record_audit_event(
                'payment.approved',
                actor=actor,
                target_type='Payment',
                target_id='TX-123',
                details={'order_number': 'ORD-2026-0001'},
                request=fake_req,
            )

        self.assertEqual(len(logs.output), 1)
        raw_json = logs.output[0].split(':', 2)[-1]
        payload = json.loads(raw_json)
        self.assertEqual(payload['action'], 'payment.approved')
        self.assertEqual(payload['actor_id'], 42)
        self.assertEqual(payload['actor_username'], 'manager1')
        self.assertEqual(payload['actor_role'], 'MANAGER')
        self.assertEqual(payload['target_type'], 'Payment')
        self.assertEqual(payload['target_id'], 'TX-123')
        self.assertEqual(payload['ip'], '198.51.100.2')
        self.assertEqual(payload['details'], {'order_number': 'ORD-2026-0001'})

    def test_audit_log_persisted_and_restricted_to_managers(self):
        from django.contrib.auth import get_user_model
        from apps.core.audit import record_audit_event
        from apps.core.models import AuditLog

        User = get_user_model()
        customer = User.objects.create_user(
            username='auditcust', email='auditcust@bunahub.et', password='Password123!', role='CUSTOMER'
        )
        manager = User.objects.create_user(
            username='auditmgr', email='auditmgr@bunahub.et', password='Password123!', role='MANAGER', is_staff=True
        )

        record_audit_event(
            'payment.refunded',
            actor=manager,
            target_type='Payment',
            target_id='TX-AUDIT-1',
            details={'reason': 'Out of stock'},
        )
        self.assertTrue(AuditLog.objects.filter(action='payment.refunded', target_id='TX-AUDIT-1').exists())

        self.client.force_authenticate(customer)
        forbidden = self.client.get('/api/v1/audit-logs/')
        self.assertEqual(forbidden.status_code, status.HTTP_403_FORBIDDEN)

        self.client.force_authenticate(manager)
        res = self.client.get('/api/v1/audit-logs/?search=TX-AUDIT-1')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['count'], 1)
        self.assertEqual(res.data['results'][0]['actor_username'], 'auditmgr')
        self.assertEqual(res.data['results'][0]['action'], 'payment.refunded')

    def test_system_health_endpoint_for_managers_only(self):
        from django.contrib.auth import get_user_model

        User = get_user_model()
        customer = User.objects.create_user(
            username='syscust', email='syscust@bunahub.et', password='Password123!', role='CUSTOMER'
        )
        manager = User.objects.create_user(
            username='sysmgr', email='sysmgr@bunahub.et', password='Password123!', role='MANAGER', is_staff=True
        )

        self.client.force_authenticate(customer)
        self.assertEqual(self.client.get('/api/v1/system-health/').status_code, status.HTTP_403_FORBIDDEN)

        self.client.force_authenticate(manager)
        res = self.client.get('/api/v1/system-health/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertIn('database', res.data)
        self.assertIn('metrics', res.data)
        self.assertIn('failed_payments_24h', res.data['metrics'])
        self.assertIn('webhook_errors_24h', res.data['metrics'])
        self.assertIn('stuck_orders_count', res.data['metrics'])
