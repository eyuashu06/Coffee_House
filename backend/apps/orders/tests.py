from datetime import timedelta
from decimal import Decimal
from unittest import mock

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from apps.menu.models import Category, MenuItem
from apps.orders.expiry import EXPIRY_REASON, expire_unpaid_orders
from apps.orders.models import DeliveryZone, Order, OrderItem, OrderStatusHistory, RestaurantSettings
from apps.orders.workflow import ALLOWED_TRANSITIONS, InvalidTransition, can_transition
from apps.payments.models import Payment

User = get_user_model()


def make_menu_item(name, price):
    category, _ = Category.objects.get_or_create(name='Coffee', slug='coffee')
    return MenuItem.objects.create(
        name=name,
        slug=name.lower().replace(' ', '-'),
        description='Test fixture item',
        category=category,
        base_price_etb=price,
    )

class OrdersModelTests(TestCase):
    def setUp(self):
        self.zone = DeliveryZone.objects.create(
            name='Bole',
            delivery_fee_etb=Decimal('100.00'),
            is_active=True
        )
        self.order = Order.objects.create(
            order_number='ORD-20260930-001',
            order_type='DELIVERY',
            delivery_zone=self.zone,
            contact_name='Abebe Bikila',
            contact_phone='+251911112233',
            delivery_address='Bole Medhanialem, House #123',
            subtotal_etb=Decimal('500.00'),
            delivery_fee_etb=Decimal('100.00'),
            total_amount_etb=Decimal('600.00'),
            status='PENDING_PAYMENT'
        )

    def test_order_snapshot_integrity(self):
        item = OrderItem.objects.create(
            order=self.order,
            item_name='Smoked Vanilla Bourbon Latte',
            variant_name='Large',
            unit_price_etb=Decimal('250.00'),
            quantity=2,
            subtotal_etb=Decimal('500.00'),
            temperature='Hot',
            milk_choice='Oat Silk (Barista)'
        )

        self.assertEqual(self.order.total_amount_etb, Decimal('600.00'))
        self.assertEqual(item.subtotal_etb, Decimal('500.00'))
        self.assertEqual(self.order.contact_phone, '+251911112233')

    def test_restaurant_settings_singleton(self):
        s1 = RestaurantSettings.get_settings()
        s2 = RestaurantSettings.get_settings()
        self.assertEqual(s1.pk, s2.pk)


class OrderTransitionTableTests(TestCase):
    """Every status must appear in the table, and closed orders must be dead ends."""

    def test_every_status_is_reachable_and_has_a_row(self):
        for code, _label in Order.STATUS_CHOICES:
            self.assertIn(code, ALLOWED_TRANSITIONS, f'{code} missing from the transition table')

    def test_closed_orders_cannot_transition(self):
        for code in ('COMPLETED', 'CANCELLED', 'REJECTED'):
            self.assertEqual(ALLOWED_TRANSITIONS[code], set())
            for target, _ in Order.STATUS_CHOICES:
                self.assertFalse(can_transition(code, target))

    def test_kitchen_cannot_be_skipped(self):
        self.assertFalse(can_transition('PLACED', 'COMPLETED'))
        self.assertFalse(can_transition('PREPARING', 'OUT_FOR_DELIVERY'))
        self.assertTrue(can_transition('PREPARING', 'READY'))

    def test_pickup_goes_ready_then_completed(self):
        self.assertTrue(can_transition('READY', 'COMPLETED'))

    def test_delivery_needs_out_for_delivery(self):
        self.assertTrue(can_transition('READY', 'OUT_FOR_DELIVERY'))
        self.assertTrue(can_transition('OUT_FOR_DELIVERY', 'COMPLETED'))


class OrderStatusApiTests(TestCase):
    """The manager endpoint must only accept legal moves, and never reopen a closed order."""

    def setUp(self):
        self.client = APIClient()
        self.manager = User.objects.create_user(
            username='kitchenmanager', email='manager@coffeereceipts.com',
            phone='+251911000111', password='Password123!', role='MANAGER',
        )
        self.customer = User.objects.create_user(
            username='ordercustomer', email='customer@coffeereceipts.com',
            phone='+251911000222', password='Password123!', role='CUSTOMER',
        )
        self.zone = DeliveryZone.objects.create(name='Bole', delivery_fee_etb=Decimal('100.00'))
        self.item = make_menu_item('Test Pour Over', Decimal('120.00'))

    def _order(self, status):
        return Order.objects.create(
            order_number=f'ORD-TEST-{status}',
            customer=self.customer,
            contact_name='Selam Bekele',
            contact_phone='+251911000333',
            subtotal_etb=Decimal('120.00'),
            delivery_fee_etb=Decimal('0.00'),
            total_amount_etb=Decimal('120.00'),
            status=status,
        )

    def _login(self, user):
        self.client.force_authenticate(user=user)

    def _move(self, order, target):
        return self.client.post(
            f'/api/v1/orders/{order.id}/update_status/',
            {'status': target},
            format='json',
        )

    def test_legal_transition_is_accepted(self):
        self._login(self.manager)
        order = self._order('ACCEPTED')
        res = self._move(order, 'PREPARING')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        order.refresh_from_db()
        self.assertEqual(order.status, 'PREPARING')

    def test_skipping_the_kitchen_is_rejected(self):
        self._login(self.manager)
        order = self._order('PLACED')
        res = self._move(order, 'COMPLETED')
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        order.refresh_from_db()
        self.assertEqual(order.status, 'PLACED')

    def test_completed_order_cannot_be_reopened(self):
        self._login(self.manager)
        order = self._order('COMPLETED')
        res = self._move(order, 'PREPARING')
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        order.refresh_from_db()
        self.assertEqual(order.status, 'COMPLETED')

    def test_unknown_status_is_rejected(self):
        self._login(self.manager)
        order = self._order('PLACED')
        res = self._move(order, 'TELEPORTED')
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_customer_cannot_change_status(self):
        self._login(self.customer)
        order = self._order('PLACED')
        res = self._move(order, 'ACCEPTED')
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)

    def test_manager_can_commit_to_a_prep_time(self):
        self._login(self.manager)
        order = self._order('PLACED')
        res = self.client.post(
            f'/api/v1/orders/{order.id}/update_status/',
            {'status': 'ACCEPTED', 'estimated_prep_minutes': 35},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        order.refresh_from_db()
        self.assertEqual(order.estimated_prep_minutes, 35)

    def test_absurd_prep_time_is_rejected(self):
        self._login(self.manager)
        order = self._order('PLACED')
        res = self.client.post(
            f'/api/v1/orders/{order.id}/update_status/',
            {'status': 'ACCEPTED', 'estimated_prep_minutes': 0},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        order.refresh_from_db()
        self.assertEqual(order.status, 'PLACED')

    def test_prep_time_without_a_status_change_is_still_validated(self):
        self._login(self.manager)
        order = self._order('PLACED')
        res = self.client.post(
            f'/api/v1/orders/{order.id}/update_status/',
            {'status': 'ACCEPTED', 'estimated_prep_minutes': 'soon'},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_prep_time_can_be_corrected_without_changing_status(self):
        self._login(self.manager)
        order = self._order('ACCEPTED')
        res = self.client.post(
            f'/api/v1/orders/{order.id}/update_status/',
            {'status': 'ACCEPTED', 'estimated_prep_minutes': 45},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        order.refresh_from_db()
        self.assertEqual(order.estimated_prep_minutes, 45)
        self.assertEqual(order.status, 'ACCEPTED')

    def test_repeating_the_current_status_is_a_noop(self):
        self._login(self.manager)
        order = self._order('PREPARING')
        before = order.status_history.count()
        res = self._move(order, 'PREPARING')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        order.refresh_from_db()
        self.assertEqual(order.status, 'PREPARING')
        self.assertEqual(order.status_history.count(), before)


class OrderCreationTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.item = make_menu_item('Test Macchiato', Decimal('90.00'))
        self.zone = DeliveryZone.objects.create(
            name='Bole', delivery_fee_etb=Decimal('100.00'), is_active=True,
        )
        self.payload = {
            'order_type': 'DELIVERY',
            'contact_name': 'Marta Tesfaye',
            'contact_phone': '+251911444555',
            'delivery_address': 'Kazanchis, House 7',
            'items': [{'menu_item': self.item.id, 'quantity': 2}],
        }

    def test_closed_store_refuses_new_orders(self):
        venue = RestaurantSettings.get_settings()
        venue.is_open = False
        venue.save()
        res = self.client.post('/api/v1/orders/', self.payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_503_SERVICE_UNAVAILABLE)
        self.assertFalse(Order.objects.exists())

    def test_open_store_accepts_order_and_prices_it_server_side(self):
        res = self.client.post('/api/v1/orders/', self.payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        order = Order.objects.get(order_number=res.data['order_number'])
        # 90 ETB x 2 from the menu, not whatever the client claimed.
        self.assertEqual(order.total_amount_etb, Decimal('180.00'))
        self.assertEqual(order.items.count(), 1)

    def test_client_cannot_invent_a_price(self):
        tampered = dict(self.payload)
        tampered['total_amount_etb'] = '1.00'
        tampered['items'] = [{'menu_item': self.item.id, 'quantity': 2, 'unit_price_etb': '0.01'}]
        res = self.client.post('/api/v1/orders/', tampered, format='json')
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res.data['total_amount_etb'], '180.00')

    def test_delivery_fee_comes_from_the_zone_not_the_client(self):
        payload = dict(self.payload)
        payload['delivery_zone'] = self.zone.id
        payload['delivery_fee_etb'] = '1.00'  # the browser would like a 1 birr delivery
        res = self.client.post('/api/v1/orders/', payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        # 2 x 90 + the zone's 100 fee
        self.assertEqual(res.data['delivery_fee_etb'], '100.00')
        self.assertEqual(res.data['total_amount_etb'], '280.00')

    def test_inactive_zone_is_rejected(self):
        self.zone.is_active = False
        self.zone.save()
        payload = dict(self.payload)
        payload['delivery_zone'] = self.zone.id
        res = self.client.post('/api/v1/orders/', payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_delivery_without_zone_or_address_is_rejected(self):
        payload = dict(self.payload)
        payload['delivery_address'] = ''
        res = self.client.post('/api/v1/orders/', payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('delivery_address', res.data)

    def test_pickup_needs_no_address(self):
        payload = dict(self.payload)
        payload['order_type'] = 'PICKUP'
        payload['delivery_address'] = ''
        res = self.client.post('/api/v1/orders/', payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        order = Order.objects.get(order_number=res.data['order_number'])
        self.assertEqual(order.order_type, 'PICKUP')
        self.assertEqual(order.delivery_fee_etb, Decimal('0.00'))

    def test_dine_in_needs_a_table_number(self):
        payload = dict(self.payload)
        payload['order_type'] = 'DINE_IN'
        res = self.client.post('/api/v1/orders/', payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('table_number', res.data)

    def test_dine_in_with_table_number_is_accepted(self):
        payload = dict(self.payload)
        payload['order_type'] = 'DINE_IN'
        payload['table_number'] = '7'
        res = self.client.post('/api/v1/orders/', payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        order = Order.objects.get(order_number=res.data['order_number'])
        self.assertEqual(order.order_type, 'DINE_IN')
        self.assertEqual(order.table_number, '7')

    def test_unknown_order_type_is_rejected(self):
        payload = dict(self.payload)
        payload['order_type'] = 'TELEPORT'
        res = self.client.post('/api/v1/orders/', payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_empty_cart_is_rejected(self):
        payload = dict(self.payload)
        payload['items'] = []
        res = self.client.post('/api/v1/orders/', payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_prep_time_defaults_to_the_venue_setting(self):
        # When no line has its own prep time, the venue's default is used.
        self.item.prep_minutes = 0
        self.item.save(update_fields=['prep_minutes'])
        venue = RestaurantSettings.get_settings()
        venue.default_prep_minutes = 35
        venue.save()
        res = self.client.post('/api/v1/orders/', self.payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        order = Order.objects.get(order_number=res.data['order_number'])
        self.assertEqual(order.estimated_prep_minutes, 35)


class OrderSearchTests(TestCase):
    """The footer's tracker looks an order up by its code; it must be scoped per user."""

    def setUp(self):
        self.client = APIClient()
        self.customer = User.objects.create_user(
            username='searchcustomer', email='search@coffeereceipts.com',
            phone='+251911666000', password='Password123!', role='CUSTOMER',
        )
        self.other = User.objects.create_user(
            username='othersearcher', email='othersearch@coffeereceipts.com',
            phone='+251911666111', password='Password123!', role='CUSTOMER',
        )
        self.manager = User.objects.create_user(
            username='searchmanager', email='searchmgr@coffeereceipts.com',
            phone='+251911666222', password='Password123!', role='MANAGER',
        )
        self.mine = Order.objects.create(
            order_number='ORD-SEARCH-AAA', customer=self.customer,
            contact_name='Selam Bekele', contact_phone='+251911666333',
            subtotal_etb=Decimal('100.00'), total_amount_etb=Decimal('100.00'),
            status='PLACED',
        )
        self.theirs = Order.objects.create(
            order_number='ORD-SEARCH-BBB', customer=self.other,
            contact_name='Marta Tesfaye', contact_phone='+251911666444',
            subtotal_etb=Decimal('200.00'), total_amount_etb=Decimal('200.00'),
            status='PLACED',
        )

    def _numbers(self, res):
        return [row['order_number'] for row in res.data['results']]

    def test_customer_finds_their_own_order_by_code(self):
        self.client.force_authenticate(self.customer)
        res = self.client.get('/api/v1/orders/?search=ORD-SEARCH')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(self._numbers(res), ['ORD-SEARCH-AAA'])

    def test_customer_cannot_search_into_someone_elses_order(self):
        self.client.force_authenticate(self.customer)
        res = self.client.get('/api/v1/orders/?search=ORD-SEARCH-BBB')
        self.assertEqual(res.data['results'], [])

    def test_manager_can_search_every_order(self):
        self.client.force_authenticate(self.manager)
        res = self.client.get('/api/v1/orders/?search=ORD-SEARCH')
        self.assertEqual(len(res.data['results']), 2)

    def test_status_filter_applies(self):
        self.client.force_authenticate(self.manager)
        res = self.client.get('/api/v1/orders/?status=PLACED')
        self.assertEqual(len(res.data['results']), 2)
        res = self.client.get('/api/v1/orders/?status=COMPLETED')
        self.assertEqual(res.data['results'], [])

    def test_bogus_status_filter_is_ignored_not_an_error(self):
        self.client.force_authenticate(self.manager)
        res = self.client.get('/api/v1/orders/?status=NOT_A_STATUS')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(len(res.data['results']), 2)

    def test_anonymous_caller_sees_nothing(self):
        self.client.force_authenticate(user=None)
        res = self.client.get('/api/v1/orders/?search=ORD-SEARCH')
        self.assertNotEqual(res.status_code, status.HTTP_200_OK)


class OrderListPayloadTests(TestCase):
    """
    The manager dashboard polls the order list every few seconds.

    It used to inline every order's base64 receipt image and issue one extra query
    per order for the latest payment, so a 200-order poll could answer with tens of
    megabytes of JSON in hundreds of queries - enough for the host to reset the
    connection, which is exactly what the browser was reporting.
    """

    def setUp(self):
        self.client = APIClient()
        self.manager = User.objects.create_user(
            username='payloadmgr', email='payload@coffeereceipts.com',
            phone='+251911777000', password='Password123!', role='MANAGER',
        )
        self.customer = User.objects.create_user(
            username='payloadcust', email='payloadcust@coffeereceipts.com',
            phone='+251911777111', password='Password123!', role='CUSTOMER',
        )
        self.orders = []
        for index in range(10):
            order = Order.objects.create(
                order_number=f'ORD-PAYLOAD-{index}', customer=self.customer,
                contact_name='Payload Test', contact_phone='+251911777222',
                subtotal_etb=Decimal('100.00'), total_amount_etb=Decimal('100.00'),
                status='PLACED',
            )
            Payment.objects.create(
                order=order, tx_ref=f'payload-tx-{index}', amount_etb=Decimal('100.00'),
                status='SUCCESS', payment_method='card', receipt_type='image',
                receipt_data='data:image/png;base64,' + ('A' * 5000),
            )
            self.orders.append(order)

    def test_order_list_does_not_inline_receipt_images(self):
        self.client.force_authenticate(self.manager)
        res = self.client.get('/api/v1/orders/?page_size=200')
        self.assertEqual(res.status_code, status.HTTP_200_OK)

        rows = res.data['results']
        self.assertEqual(len(rows), 10)
        for row in rows:
            payment = row['latest_payment']
            self.assertIsNone(payment['receipt_data'])
            self.assertTrue(payment['has_receipt'])
            self.assertTrue(payment['receipt_url'].endswith(f"/orders/{row['id']}/receipt/"))

    def test_order_list_does_not_query_per_order(self):
        self.client.force_authenticate(self.manager)
        # Pagination count, the orders, their items and one payments prefetch.
        with self.assertNumQueries(4):
            res = self.client.get('/api/v1/orders/?page_size=200')
        self.assertEqual(res.status_code, status.HTTP_200_OK)

    def test_receipt_bytes_are_served_on_demand(self):
        self.client.force_authenticate(self.manager)
        res = self.client.get(f'/api/v1/orders/{self.orders[0].id}/receipt/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res['Content-Type'], 'image/png')
        self.assertEqual(len(res.content), 3750)  # 5000 base64 chars decoded

    def test_receipt_of_someone_elses_order_is_not_found(self):
        other = User.objects.create_user(
            username='payloadother', email='payloadother@coffeereceipts.com',
            phone='+251911777333', password='Password123!', role='CUSTOMER',
        )
        self.client.force_authenticate(other)
        res = self.client.get(f'/api/v1/orders/{self.orders[0].id}/receipt/')
        self.assertEqual(res.status_code, status.HTTP_404_NOT_FOUND)


class ExpireUnpaidOrderTests(TestCase):
    """
    FR-P7: an order nobody pays for has to close on its own.

    Before this there was no terminal unpaid state at all, so a customer who closed
    the payment tab left the order sitting in PENDING_PAYMENT for good - invisible to
    nobody, counted against the manager's live queue, and payable again forever.
    """

    def setUp(self):
        self.customer = User.objects.create_user(
            username='expirycustomer', email='expiry@coffeereceipts.com',
            phone='+251911777000', password='Password123!', role='CUSTOMER',
        )

    def _order(self, number, *, age_minutes=45, status='PENDING_PAYMENT'):
        order = Order.objects.create(
            order_number=number, customer=self.customer,
            contact_name='Selam Bekele', contact_phone='+251911777111',
            subtotal_etb=Decimal('120.00'), total_amount_etb=Decimal('120.00'),
            status=status,
        )
        # created_at is auto_now_add, so it is written directly to age the fixture.
        Order.objects.filter(pk=order.pk).update(
            created_at=timezone.now() - timedelta(minutes=age_minutes)
        )
        order.refresh_from_db()
        return order

    def _payment(self, order, status='PENDING'):
        from apps.payments.models import Payment

        return Payment.objects.create(
            order=order, tx_ref=f'TX-{order.order_number}', status=status,
            amount_etb=order.total_amount_etb,
            checkout_url='https://checkout.chapa.co/x',
        )

    def test_overdue_unpaid_order_expires(self):
        order = self._order('ORD-EXPIRE-1')

        self.assertEqual(expire_unpaid_orders(), 1)

        order.refresh_from_db()
        self.assertEqual(order.status, 'EXPIRED')
        self.assertEqual(order.rejection_reason, EXPIRY_REASON)
        self.assertTrue(OrderStatusHistory.objects.filter(
            order=order, status='EXPIRED').exists())

    def test_a_fresh_order_is_left_alone(self):
        """Thirty minutes is a promise; expiring at twenty would break it."""
        order = self._order('ORD-EXPIRE-FRESH', age_minutes=5)

        self.assertEqual(expire_unpaid_orders(), 0)
        order.refresh_from_db()
        self.assertEqual(order.status, 'PENDING_PAYMENT')

    def test_an_order_that_was_paid_is_never_expired(self):
        order = self._order('ORD-EXPIRE-PAID', status='PLACED')
        self._payment(order, status='SUCCESS')

        self.assertEqual(expire_unpaid_orders(), 0)
        order.refresh_from_db()
        self.assertEqual(order.status, 'PLACED')

    def test_running_twice_expires_nothing_the_second_time(self):
        """The job runs on a timer, so it has to be safe to repeat."""
        self._order('ORD-EXPIRE-IDEMPOTENT')

        self.assertEqual(expire_unpaid_orders(), 1)
        self.assertEqual(expire_unpaid_orders(), 0)
        self.assertEqual(
            OrderStatusHistory.objects.filter(status='EXPIRED').count(), 1)

    def test_a_payment_the_gateway_has_not_answered_is_not_a_failure_to_pay(self):
        """
        The window closed while a payment was still in flight.

        Expiring here would close an order the customer is about to be charged for,
        so the job asks the gateway first. An unreachable gateway is not an answer,
        and the order stays open for the next run.
        """
        order = self._order('ORD-EXPIRE-INFLIGHT')
        self._payment(order)

        with mock.patch('apps.payments.views.reconcile_payment', return_value='unknown'):
            self.assertEqual(expire_unpaid_orders(), 0)

        order.refresh_from_db()
        self.assertEqual(order.status, 'PENDING_PAYMENT')

    def test_a_late_confirmed_payment_saves_the_order(self):
        """The answer arrives inside the run: the order must survive it."""
        order = self._order('ORD-EXPIRE-LATEPAID')
        self._payment(order)

        def gateway_confirms(payment):
            payment.mark_as_success(chapa_ref='chapa-ref-1')
            return 'success'

        with mock.patch('apps.payments.views.reconcile_payment', side_effect=gateway_confirms):
            self.assertEqual(expire_unpaid_orders(), 0)

        order.refresh_from_db()
        self.assertEqual(order.status, 'PLACED')

    def test_a_declined_payment_does_expire_the_order(self):
        order = self._order('ORD-EXPIRE-DECLINED')
        self._payment(order)

        def gateway_declines(payment):
            payment.mark_as_failed(reason='Insufficient balance')
            return 'failed'

        with mock.patch('apps.payments.views.reconcile_payment', side_effect=gateway_declines):
            self.assertEqual(expire_unpaid_orders(), 1)

        order.refresh_from_db()
        self.assertEqual(order.status, 'EXPIRED')

    def test_the_window_comes_from_settings_and_can_be_overridden(self):
        order = self._order('ORD-EXPIRE-WINDOW', age_minutes=45)

        self.assertEqual(expire_unpaid_orders(older_than_minutes=90), 0)
        order.refresh_from_db()
        self.assertEqual(order.status, 'PENDING_PAYMENT')

        self.assertEqual(expire_unpaid_orders(older_than_minutes=30), 1)

    def test_the_management_command_reports_what_it_did(self):
        from io import StringIO

        from django.core.management import call_command

        self._order('ORD-EXPIRE-CMD')
        out = StringIO()
        call_command('expire_unpaid_orders', stdout=out)

        self.assertIn('Expired 1', out.getvalue())
        self.assertEqual(
            Order.objects.get(order_number='ORD-EXPIRE-CMD').status, 'EXPIRED')

    def test_dry_run_changes_nothing(self):
        from io import StringIO

        from django.core.management import call_command

        self._order('ORD-EXPIRE-DRY')
        out = StringIO()
        call_command('expire_unpaid_orders', '--dry-run', stdout=out)

        self.assertIn('1 order(s) are past the window', out.getvalue())
        self.assertEqual(
            Order.objects.get(order_number='ORD-EXPIRE-DRY').status, 'PENDING_PAYMENT')


class ExpiredOrderApiTests(TestCase):
    """An expired order must be read-only: no payment, no reopening."""

    def setUp(self):
        self.client = APIClient()
        self.customer = User.objects.create_user(
            username='expiredowner', email='expired@coffeereceipts.com',
            phone='+251911888000', password='Password123!', role='CUSTOMER',
        )
        self.manager = User.objects.create_user(
            username='expiredmgr', email='expiredmgr@coffeereceipts.com',
            phone='+251911888111', password='Password123!', role='MANAGER',
        )
        self.order = Order.objects.create(
            order_number='ORD-EXPIRED-API', customer=self.customer,
            contact_name='Selam Bekele', contact_phone='+251911888222',
            subtotal_etb=Decimal('120.00'), total_amount_etb=Decimal('120.00'),
            status='EXPIRED', rejection_reason=EXPIRY_REASON,
        )
        self.client.force_authenticate(self.customer)

    def test_payment_cannot_be_started_on_an_expired_order(self):
        res = self.client.post('/api/v1/payments/initialize/', {
            'order_id': self.order.id, 'payment_method': 'telebirr',
            'phone_number': '251900000000',
        }, format='json')

        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('expired', res.data['error'].lower())
        # "Already been paid for" would be a lie the customer can disprove.
        self.assertNotIn('already been paid', res.data['error'])

    def test_the_manager_cannot_reopen_it(self):
        self.client.force_authenticate(self.manager)
        res = self.client.post(
            f'/api/v1/orders/{self.order.id}/update_status/',
            {'status': 'PENDING_PAYMENT'}, format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.order.refresh_from_db()
        self.assertEqual(self.order.status, 'EXPIRED')


class ReorderApiTests(TestCase):
    """One-tap reorder (SRS FR-O8)."""

    def setUp(self):
        self.client = APIClient()
        self.customer = User.objects.create_user(
            username='reordercust', email='reorder@coffeereceipts.com',
            phone='+251911777000', password='Password123!', role='CUSTOMER',
        )
        self.other_customer = User.objects.create_user(
            username='othercust', email='other@coffeereceipts.com',
            phone='+251911777111', password='Password123!', role='CUSTOMER',
        )
        self.item = make_menu_item('Espresso Roast', Decimal('150.00'))
        self.order = Order.objects.create(
            order_number='ORD-REORDER-1', customer=self.customer,
            order_type='PICKUP', contact_name='Reorder Test',
            contact_phone='+251911777000', subtotal_etb=Decimal('300.00'),
            total_amount_etb=Decimal('300.00'), status='COMPLETED',
        )
        OrderItem.objects.create(
            order=self.order, menu_item=self.item, item_name='Espresso Roast',
            unit_price_etb=Decimal('150.00'), quantity=2, subtotal_etb=Decimal('300.00'),
        )

    def test_customer_can_reorder_own_order(self):
        self.client.force_authenticate(self.customer)
        res = self.client.post(f'/api/v1/orders/{self.order.id}/reorder/')

        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        self.assertIn('order_number', res.data)
        self.assertNotEqual(res.data['order_number'], self.order.order_number)
        self.assertEqual(res.data['status'], 'PENDING_PAYMENT')
        self.assertEqual(len(res.data['items']), 1)
        self.assertEqual(res.data['items'][0]['item_name'], 'Espresso Roast')

    def test_customer_cannot_reorder_someone_elses_order(self):
        self.client.force_authenticate(self.other_customer)
        res = self.client.post(f'/api/v1/orders/{self.order.id}/reorder/')

        self.assertIn(res.status_code, [status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND])

    def test_reorder_blocked_when_cafe_closed(self):
        venue = RestaurantSettings.get_settings()
        venue.is_open = False
        venue.save()

        self.client.force_authenticate(self.customer)
        res = self.client.post(f'/api/v1/orders/{self.order.id}/reorder/')

        self.assertEqual(res.status_code, status.HTTP_503_SERVICE_UNAVAILABLE)
        venue.is_open = True
        venue.save()

    def test_reorder_uses_live_price_and_rejects_unavailable_or_deleted_items(self):
        self.client.force_authenticate(self.customer)

        # Live menu price change is reflected on reorder
        self.item.base_price_etb = Decimal('180.00')
        self.item.save(update_fields=['base_price_etb'])
        live_res = self.client.post(f'/api/v1/orders/{self.order.id}/reorder/')
        self.assertEqual(live_res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(Decimal(str(live_res.data['total_amount_etb'])), Decimal('360.00'))

        # Sold-out item cannot be reordered
        self.item.is_available = False
        self.item.save(update_fields=['is_available'])
        sold_out_res = self.client.post(f'/api/v1/orders/{self.order.id}/reorder/')
        self.assertEqual(sold_out_res.status_code, status.HTTP_400_BAD_REQUEST)

        # Deleted menu item cannot be reordered
        self.item.delete()
        deleted_res = self.client.post(f'/api/v1/orders/{self.order.id}/reorder/')
        self.assertEqual(deleted_res.status_code, status.HTTP_400_BAD_REQUEST)



class RestaurantSettingsApiTests(TestCase):
    """
    The venue settings the whole ordering flow depends on.

    Reading them is public (the checkout form needs the opening hours before anyone
    signs in); changing them is staff-only.
    """

    def setUp(self):
        self.client = APIClient()
        self.manager = User.objects.create_user(
            username='settingsmanager', email='manager@coffeereceipts.com',
            phone='+251911000050', password='Password123!', role='MANAGER',
        )
        self.customer = User.objects.create_user(
            username='settingscustomer', email='customer@coffeereceipts.com',
            phone='+251911000051', password='Password123!', role='CUSTOMER',
        )

    def test_reading_the_settings_is_public(self):
        res = self.client.get('/api/v1/restaurant-settings/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertIn('opening_hours', res.data)

    def test_a_manager_can_change_them(self):
        self.client.force_authenticate(self.manager)
        res = self.client.patch('/api/v1/restaurant-settings/', {'is_open': False})
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertFalse(RestaurantSettings.get_settings().is_open)

    def test_a_customer_is_refused(self):
        self.client.force_authenticate(self.customer)
        res = self.client.patch('/api/v1/restaurant-settings/', {'is_open': False})
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)
        self.assertTrue(RestaurantSettings.get_settings().is_open)

    def test_a_signed_out_caller_is_asked_to_sign_in(self):
        """
        This used to be a 500, not a 403.

        The check was `not request.user or not request.user.is_manager_or_admin()`.
        AnonymousUser is truthy, so `not request.user` was False and the call went
        straight through to a method AnonymousUser does not have - AttributeError,
        HTTP 500, for every signed-out visitor who touched the endpoint. The 401 is
        also the status the frontend retries a token refresh on.
        """
        res = self.client.patch('/api/v1/restaurant-settings/', {'is_open': False})
        self.assertEqual(res.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertTrue(RestaurantSettings.get_settings().is_open)

    def test_nothing_a_signed_out_caller_sends_can_change_the_settings(self):
        for payload in ({'is_open': False}, {'contact_phone': '+251911999999'},
                        {'opening_hours': 'Always'}):
            res = self.client.patch('/api/v1/restaurant-settings/', payload)
            self.assertEqual(res.status_code, status.HTTP_401_UNAUTHORIZED, payload)

        venue = RestaurantSettings.get_settings()
        self.assertTrue(venue.is_open)
        self.assertNotEqual(venue.contact_phone, '+251911999999')
        self.assertNotEqual(venue.opening_hours, 'Always')

    def test_store_operating_hours_schedule(self):
        import datetime
        from django.utils import timezone
        import zoneinfo

        eat_tz = zoneinfo.ZoneInfo('Africa/Addis_Ababa')
        venue = RestaurantSettings.get_settings()

        # Monday: 07:00 (1:00 day) to 21:00 (3:00 night)
        # 2026-10-19 is a Monday
        mon_early = datetime.datetime(2026, 10, 19, 6, 59, tzinfo=eat_tz)
        mon_open = datetime.datetime(2026, 10, 19, 7, 0, tzinfo=eat_tz)
        mon_noon = datetime.datetime(2026, 10, 19, 12, 0, tzinfo=eat_tz)
        mon_late = datetime.datetime(2026, 10, 19, 20, 59, tzinfo=eat_tz)
        mon_closed = datetime.datetime(2026, 10, 19, 21, 0, tzinfo=eat_tz)
        mon_night = datetime.datetime(2026, 10, 19, 23, 0, tzinfo=eat_tz)

        self.assertFalse(venue.is_store_within_operating_hours(mon_early))
        self.assertTrue(venue.is_store_within_operating_hours(mon_open))
        self.assertTrue(venue.is_store_within_operating_hours(mon_noon))
        self.assertTrue(venue.is_store_within_operating_hours(mon_late))
        self.assertFalse(venue.is_store_within_operating_hours(mon_closed))
        self.assertFalse(venue.is_store_within_operating_hours(mon_night))

        # Friday: 07:00 (1:00 day) to 22:00 (4:00 night) - extended service
        # 2026-10-23 is a Friday
        fri_open = datetime.datetime(2026, 10, 23, 7, 0, tzinfo=eat_tz)
        fri_extended = datetime.datetime(2026, 10, 23, 21, 30, tzinfo=eat_tz)
        fri_closed = datetime.datetime(2026, 10, 23, 22, 0, tzinfo=eat_tz)

        self.assertTrue(venue.is_store_within_operating_hours(fri_open))
        self.assertTrue(venue.is_store_within_operating_hours(fri_extended))
        self.assertFalse(venue.is_store_within_operating_hours(fri_closed))

        # Saturday: 07:00 (1:00 day) to 22:00 (4:00 night) - extended service
        # 2026-10-24 is a Saturday
        sat_open = datetime.datetime(2026, 10, 24, 7, 0, tzinfo=eat_tz)
        sat_extended = datetime.datetime(2026, 10, 24, 21, 45, tzinfo=eat_tz)
        sat_closed = datetime.datetime(2026, 10, 24, 22, 0, tzinfo=eat_tz)

        self.assertTrue(venue.is_store_within_operating_hours(sat_open))
        self.assertTrue(venue.is_store_within_operating_hours(sat_extended))
        self.assertFalse(venue.is_store_within_operating_hours(sat_closed))

        # Sunday: 08:00 (2:00 day) to 21:00 (3:00 night)
        # 2026-10-25 is a Sunday
        sun_early = datetime.datetime(2026, 10, 25, 7, 30, tzinfo=eat_tz)
        sun_open = datetime.datetime(2026, 10, 25, 8, 0, tzinfo=eat_tz)
        sun_closed = datetime.datetime(2026, 10, 25, 21, 0, tzinfo=eat_tz)

        self.assertFalse(venue.is_store_within_operating_hours(sun_early))
        self.assertTrue(venue.is_store_within_operating_hours(sun_open))
        self.assertFalse(venue.is_store_within_operating_hours(sun_closed))

    def test_manager_can_reopen_store_after_auto_close_outside_operating_hours(self):
        from django.test import override_settings

        venue = RestaurantSettings.get_settings()
        venue.is_open = True
        venue.auto_schedule = True
        venue.save()

        self.client.force_authenticate(self.manager)
        with override_settings(TESTING=False), mock.patch.object(
            RestaurantSettings, 'is_store_within_operating_hours', return_value=False
        ):
            # Auto-closed outside operating hours
            res_closed = self.client.get('/api/v1/restaurant-settings/')
            self.assertEqual(res_closed.status_code, status.HTTP_200_OK)
            self.assertFalse(res_closed.data['is_open'])
            self.assertFalse(res_closed.data['is_currently_open'])

            # Manager manually re-opens the store -> disables auto_schedule and stays open
            res_open = self.client.patch(
                '/api/v1/restaurant-settings/',
                {'is_open': True, 'auto_schedule': False},
                format='json',
            )
            self.assertEqual(res_open.status_code, status.HTTP_200_OK)
            self.assertTrue(res_open.data['is_open'])
            self.assertTrue(res_open.data['is_currently_open'])
            self.assertFalse(res_open.data['auto_schedule'])

            # Manager closes it again -> re-enables auto_schedule and returns closed
            res_reclose = self.client.patch(
                '/api/v1/restaurant-settings/',
                {'is_open': False, 'auto_schedule': True},
                format='json',
            )
            self.assertEqual(res_reclose.status_code, status.HTTP_200_OK)
            self.assertFalse(res_reclose.data['is_open'])
            self.assertFalse(res_reclose.data['is_currently_open'])

    def test_opening_during_hours_keeps_auto_schedule_and_late_override_expires(self):
        import datetime
        from django.test import override_settings
        from django.utils import timezone

        venue = RestaurantSettings.get_settings()
        venue.is_open = True
        venue.auto_schedule = True
        venue.manual_override_until = None
        venue.save()

        self.client.force_authenticate(self.manager)

        # 1. Opening during operating hours keeps auto_schedule=True so night closing works
        with override_settings(TESTING=False), mock.patch.object(
            RestaurantSettings, 'is_store_within_operating_hours', return_value=True
        ):
            res_day = self.client.patch(
                '/api/v1/restaurant-settings/',
                {'is_open': True},
                format='json',
            )
            self.assertEqual(res_day.status_code, status.HTTP_200_OK)
            self.assertTrue(res_day.data['auto_schedule'])
            self.assertTrue(res_day.data['is_currently_open'])
            self.assertIsNone(res_day.data['manual_override_until'])

        # 2. Opening outside operating hours sets a temporary override until next opening
        with override_settings(TESTING=False), mock.patch.object(
            RestaurantSettings, 'is_store_within_operating_hours', return_value=False
        ):
            res_night = self.client.patch(
                '/api/v1/restaurant-settings/',
                {'is_open': True},
                format='json',
            )
            self.assertEqual(res_night.status_code, status.HTTP_200_OK)
            self.assertFalse(res_night.data['auto_schedule'])
            self.assertTrue(res_night.data['is_currently_open'])
            self.assertIsNotNone(res_night.data['manual_override_until'])

            # Simulate next morning after override expires -> auto_schedule resumes and closes at night
            venue.refresh_from_db()
            venue.manual_override_until = timezone.now() - datetime.timedelta(minutes=1)
            venue.save(update_fields=['manual_override_until'])

            res_next_night = self.client.get('/api/v1/restaurant-settings/')
            self.assertEqual(res_next_night.status_code, status.HTTP_200_OK)
            self.assertEqual(res_next_night['Cache-Control'], 'no-store')
            self.assertTrue(res_next_night.data['auto_schedule'])
            self.assertFalse(res_next_night.data['is_currently_open'])


class OrderLifecycleAutoAdvanceTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            username='lifecycle_cust',
            email='lifecycle@example.com',
            password='testpassword123',
            phone='+251911999888'
        )

    def test_pickup_order_advances_through_all_steps_to_completed(self):
        from apps.orders.lifecycle import advance_order_if_due
        from apps.accounts.models import Notification

        t0 = timezone.now()
        order = Order.objects.create(
            order_number='ORD-TEST-0001',
            customer=self.user,
            contact_name='Lifecycle Tester',
            contact_phone='+251911999888',
            order_type='PICKUP',
            subtotal_etb=Decimal('250.00'),
            total_amount_etb=Decimal('250.00'),
            status='PLACED',
            estimated_prep_minutes=20,
            placed_at=t0,
            step_started_at=t0,
        )

        # 1 minute later: not ready to advance from PLACED
        advance_order_if_due(order, now=t0 + timezone.timedelta(minutes=1))
        order.refresh_from_db()
        self.assertEqual(order.status, 'PLACED')

        # 2 minutes later: advances to ACCEPTED
        advance_order_if_due(order, now=t0 + timezone.timedelta(minutes=2))
        order.refresh_from_db()
        self.assertEqual(order.status, 'ACCEPTED')

        # 4 minutes later: advances to PREPARING
        advance_order_if_due(order, now=t0 + timezone.timedelta(minutes=4))
        order.refresh_from_db()
        self.assertEqual(order.status, 'PREPARING')

        # 15 minutes after t0 (11 min into prep): still PREPARING (prep time is 20 min)
        advance_order_if_due(order, now=t0 + timezone.timedelta(minutes=15))
        order.refresh_from_db()
        self.assertEqual(order.status, 'PREPARING')

        # 24 minutes after t0 (20 min prep completed): advances to READY
        advance_order_if_due(order, now=t0 + timezone.timedelta(minutes=24))
        order.refresh_from_db()
        self.assertEqual(order.status, 'READY')

        # 30 minutes after t0 (5 min after READY for pickup): advances to COMPLETED
        advance_order_if_due(order, now=t0 + timezone.timedelta(minutes=30))
        order.refresh_from_db()
        self.assertEqual(order.status, 'COMPLETED')

        # Verify customer received notifications for the steps
        notifs = list(Notification.objects.filter(user=self.user).order_by('created_at'))
        self.assertTrue(len(notifs) >= 4)
        messages = [n.message for n in notifs]
        self.assertTrue(any('Ready' in m for m in messages))
        self.assertIn('Completed', messages)

    def test_delivery_order_advances_through_out_for_delivery_to_completed(self):
        from apps.orders.lifecycle import advance_order_if_due

        t0 = timezone.now()
        order = Order.objects.create(
            order_number='ORD-TEST-0002',
            customer=self.user,
            contact_name='Delivery Tester',
            contact_phone='+251911999888',
            order_type='DELIVERY',
            delivery_address='Bole Atlas, Addis Ababa',
            subtotal_etb=Decimal('350.00'),
            total_amount_etb=Decimal('350.00'),
            status='PLACED',
            estimated_prep_minutes=20,
            placed_at=t0,
            step_started_at=t0,
        )

        # 45 minutes later: spans PLACED (2m) -> ACCEPTED (2m) -> PREPARING (20m) -> READY (2m) -> OUT_FOR_DELIVERY (15m) -> COMPLETED
        advance_order_if_due(order, now=t0 + timedelta(minutes=45))
        order.refresh_from_db()
        self.assertEqual(order.status, 'COMPLETED')


class RemainingSRSOrdersTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.customer = User.objects.create_user(
            username='srs_customer',
            email='srscustomer@coffeereceipts.com',
            phone='+251911777888',
            password='Password123!',
            role='CUSTOMER',
            loyalty_points=120,
        )
        self.manager = User.objects.create_user(
            username='srs_manager',
            email='srsmanager@coffeereceipts.com',
            password='Password123!',
            role='MANAGER',
            is_staff=True,
        )
        self.item = make_menu_item('Yirgacheffe Pour Over', Decimal('250.00'))
        self.settings_obj = RestaurantSettings.get_settings()
        self.settings_obj.is_open = True
        self.settings_obj.auto_schedule = False
        self.settings_obj.save()

    def test_scheduled_order_creation_and_past_rejection(self):
        import datetime

        self.client.force_authenticate(self.customer)
        eat_tz = RestaurantSettings._eat_timezone()
        tomorrow = timezone.localtime(timezone.now(), eat_tz).date() + timedelta(days=1)
        future_dt = datetime.datetime.combine(
            tomorrow, datetime.time(12, 0), tzinfo=eat_tz
        ).isoformat()
        res = self.client.post('/api/v1/orders/', {
            'order_type': 'PICKUP',
            'contact_name': 'SRS Tester',
            'contact_phone': '+251911777888',
            'scheduled_for': future_dt,
            'items': [{'menu_item': self.item.id, 'quantity': 1}],
        }, format='json')
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        self.assertIsNotNone(res.data['scheduled_for'])

        past_dt = (timezone.now() - timedelta(hours=1)).isoformat()
        bad_res = self.client.post('/api/v1/orders/', {
            'order_type': 'PICKUP',
            'contact_name': 'SRS Tester',
            'contact_phone': '+251911777888',
            'scheduled_for': past_dt,
            'items': [{'menu_item': self.item.id, 'quantity': 1}],
        }, format='json')
        self.assertEqual(bad_res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_holiday_closure_crud_and_store_settings_flag(self):
        import datetime
        from apps.orders.models import HolidayClosure

        today_et = datetime.datetime.now(RestaurantSettings._eat_timezone()).date()
        self.client.force_authenticate(self.customer)
        forbidden = self.client.post('/api/v1/holidays/', {
            'date': today_et.isoformat(),
            'reason': 'Unauthorized',
        }, format='json')
        self.assertEqual(forbidden.status_code, status.HTTP_403_FORBIDDEN)

        self.client.force_authenticate(self.manager)
        created = self.client.post('/api/v1/holidays/', {
            'date': today_et.isoformat(),
            'reason': 'Meskel Holiday',
            'is_closed': True,
        }, format='json')
        self.assertEqual(created.status_code, status.HTTP_201_CREATED)
        self.assertEqual(HolidayClosure.objects.count(), 1)

        settings_res = self.client.get('/api/v1/restaurant-settings/')
        self.assertEqual(settings_res.status_code, status.HTTP_200_OK)
        self.assertFalse(settings_res.data['is_currently_open'])
        self.assertEqual(settings_res.data['active_holiday_reason'], 'Meskel Holiday')

    def test_menu_item_time_window_rejected_when_outside_hours(self):
        import datetime
        from datetime import time

        # Pick a 1-hour window 12 hours away from current Addis time so it is guaranteed outside now
        now_et = datetime.datetime.now(RestaurantSettings._eat_timezone())
        away_hour = (now_et.hour + 12) % 24
        window_item = make_menu_item('Afternoon Pastry', Decimal('150.00'))
        window_item.available_from = time(away_hour, 0)
        window_item.available_until = time(away_hour, 59)
        window_item.save()

        self.client.force_authenticate(self.customer)
        res = self.client.post('/api/v1/orders/', {
            'order_type': 'PICKUP',
            'contact_name': 'SRS Tester',
            'contact_phone': '+251911777888',
            'items': [{'menu_item': window_item.id, 'quantity': 1}],
        }, format='json')
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_loyalty_points_redeem_and_earn_on_completion(self):
        self.client.force_authenticate(self.customer)
        res = self.client.post('/api/v1/orders/', {
            'order_type': 'PICKUP',
            'contact_name': 'SRS Tester',
            'contact_phone': '+251911777888',
            'redeem_points': 50,
            'items': [{'menu_item': self.item.id, 'quantity': 1}],
        }, format='json')
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        order = Order.objects.get(pk=res.data['id'])
        self.assertEqual(order.loyalty_points_used, 50)
        self.assertEqual(order.total_amount_etb, Decimal('200.00'))
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.loyalty_points, 70)

        # Excessive redeem rejected
        bad_redeem = self.client.post('/api/v1/orders/', {
            'order_type': 'PICKUP',
            'contact_name': 'SRS Tester',
            'contact_phone': '+251911777888',
            'redeem_points': 999,
            'items': [{'menu_item': self.item.id, 'quantity': 1}],
        }, format='json')
        self.assertEqual(bad_redeem.status_code, status.HTTP_400_BAD_REQUEST)

        # Mark payment PAID + advance to COMPLETED to award loyalty points (200 / 50 = 4 pts)
        Payment.objects.create(
            order=order,
            tx_ref='TX-LOYALTY-1',
            payment_method='cash',
            amount_etb=order.total_amount_etb,
            status='SUCCESS',
        )
        order.status = 'READY'
        order.save(update_fields=['status'])

        self.client.force_authenticate(self.manager)
        with mock.patch('apps.accounts.services.send_order_status_sms') as mock_sms:
            status_res = self.client.post(f'/api/v1/orders/{order.id}/update_status/', {
                'status': 'COMPLETED',
            }, format='json')
            self.assertEqual(status_res.status_code, status.HTTP_200_OK)
            self.assertTrue(mock_sms.called)

        order.refresh_from_db()
        self.assertTrue(order.loyalty_awarded)
        self.assertEqual(order.loyalty_points_earned, 4)
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.loyalty_points, 74)

    def test_loyalty_points_rollback_on_failure_and_restore_on_cancel_and_expiry(self):
        from apps.orders.expiry import expire_unpaid_orders

        # 1. Atomic rollback if order line creation raises
        self.client.force_authenticate(self.customer)
        with mock.patch('apps.orders.serializers.OrderItem.objects.create', side_effect=RuntimeError('line error')):
            with self.assertRaises(RuntimeError):
                self.client.post('/api/v1/orders/', {
                    'order_type': 'PICKUP',
                    'contact_name': 'Rollback Tester',
                    'contact_phone': '+251911777888',
                    'redeem_points': 40,
                    'items': [{'menu_item': self.item.id, 'quantity': 1}],
                }, format='json')
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.loyalty_points, 120)

        # 2. Customer cancellation restores redeemed points idempotently
        res = self.client.post('/api/v1/orders/', {
            'order_type': 'PICKUP',
            'contact_name': 'Cancel Tester',
            'contact_phone': '+251911777888',
            'redeem_points': 50,
            'items': [{'menu_item': self.item.id, 'quantity': 1}],
        }, format='json')
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        order_id = res.data['id']
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.loyalty_points, 70)

        cancel_res = self.client.post(f'/api/v1/orders/{order_id}/cancel/', {'reason': 'Changed mind'}, format='json')
        self.assertEqual(cancel_res.status_code, status.HTTP_200_OK)
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.loyalty_points, 120)

        # 3. Expiry restores redeemed points
        res2 = self.client.post('/api/v1/orders/', {
            'order_type': 'PICKUP',
            'contact_name': 'Expire Tester',
            'contact_phone': '+251911777888',
            'redeem_points': 30,
            'items': [{'menu_item': self.item.id, 'quantity': 1}],
        }, format='json')
        self.assertEqual(res2.status_code, status.HTTP_201_CREATED)
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.loyalty_points, 90)

        Order.objects.filter(pk=res2.data['id']).update(created_at=timezone.now() - timedelta(minutes=60))
        expired_count = expire_unpaid_orders()
        self.assertGreaterEqual(expired_count, 1)
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.loyalty_points, 120)

    def test_order_rating_and_long_wait_alerts(self):
        old_time = timezone.now() - timedelta(minutes=55)
        order = Order.objects.create(
            order_number='ORD-WAIT-001',
            customer=self.customer,
            contact_name='Wait Tester',
            contact_phone='+251911777888',
            order_type='PICKUP',
            subtotal_etb=Decimal('250.00'),
            total_amount_etb=Decimal('250.00'),
            status='PREPARING',
            estimated_prep_minutes=15,
            placed_at=old_time,
            step_started_at=old_time,
        )

        self.client.force_authenticate(self.manager)
        analytics_res = self.client.get('/api/v1/analytics/')
        self.assertEqual(analytics_res.status_code, status.HTTP_200_OK)
        self.assertGreaterEqual(analytics_res.data['long_wait_count'], 1)
        self.assertTrue(any(o['order_number'] == 'ORD-WAIT-001' for o in analytics_res.data['long_wait_orders']))

        # Rating requires COMPLETED status
        self.client.force_authenticate(self.customer)
        early_rate = self.client.post(f'/api/v1/orders/{order.id}/rate/', {'rating': 5}, format='json')
        self.assertEqual(early_rate.status_code, status.HTTP_400_BAD_REQUEST)

        order.status = 'COMPLETED'
        order.save(update_fields=['status'])
        ok_rate = self.client.post(f'/api/v1/orders/{order.id}/rate/', {
            'rating': 5,
            'feedback': 'Amazing espresso!',
        }, format='json')
        self.assertEqual(ok_rate.status_code, status.HTTP_200_OK)
        order.refresh_from_db()
        self.assertEqual(order.rating, 5)
        self.assertEqual(order.feedback, 'Amazing espresso!')


class DeliveryZoneAndTaxSettingsTests(TestCase):
    """Verify FR-D6 delivery zone CRUD and FR-D7/FR-C4 server-side tax calculation."""

    def setUp(self):
        self.client = APIClient()
        self.customer = User.objects.create_user(
            username='taxcustomer',
            email='taxcustomer@bunahub.et',
            password='TestPassword123!',
            role='CUSTOMER',
            phone='+251911223344',
        )
        self.manager = User.objects.create_user(
            username='taxmanager',
            email='taxmanager@bunahub.et',
            password='TestPassword123!',
            role='MANAGER',
            is_staff=True,
        )
        self.item = make_menu_item('Taxed Latte', Decimal('200.00'))
        settings_obj = RestaurantSettings.get_settings()
        settings_obj.is_open = True
        settings_obj.auto_schedule = False
        settings_obj.save()

    def test_delivery_zone_crud_permissions_and_filtering(self):
        # Customer cannot create a zone
        self.client.force_authenticate(self.customer)
        forbidden = self.client.post('/api/v1/delivery-zones/', {
            'name': 'CMC',
            'delivery_fee_etb': '90.00',
        }, format='json')
        self.assertEqual(forbidden.status_code, status.HTTP_403_FORBIDDEN)

        # Manager creates active and paused zones
        self.client.force_authenticate(self.manager)
        created = self.client.post('/api/v1/delivery-zones/', {
            'name': 'CMC',
            'delivery_fee_etb': '90.00',
            'is_active': True,
        }, format='json')
        self.assertEqual(created.status_code, status.HTTP_201_CREATED)
        zone_id = created.data['id']

        paused = self.client.post('/api/v1/delivery-zones/', {
            'name': 'Ayat',
            'delivery_fee_etb': '120.00',
            'is_active': False,
        }, format='json')
        self.assertEqual(paused.status_code, status.HTTP_201_CREATED)

        # Public list only shows active zones
        self.client.force_authenticate(None)
        public_list = self.client.get('/api/v1/delivery-zones/')
        self.assertEqual(public_list.status_code, status.HTTP_200_OK)
        names_public = [z['name'] for z in (public_list.data if isinstance(public_list.data, list) else public_list.data['results'])]
        self.assertIn('CMC', names_public)
        self.assertNotIn('Ayat', names_public)

        # Manager with ?all=true sees paused zones too
        self.client.force_authenticate(self.manager)
        mgr_list = self.client.get('/api/v1/delivery-zones/?all=true')
        names_mgr = [z['name'] for z in (mgr_list.data if isinstance(mgr_list.data, list) else mgr_list.data['results'])]
        self.assertIn('CMC', names_mgr)
        self.assertIn('Ayat', names_mgr)

        # Manager updates fee and deletes zone
        updated = self.client.patch(f'/api/v1/delivery-zones/{zone_id}/', {
            'delivery_fee_etb': '95.00',
        }, format='json')
        self.assertEqual(updated.status_code, status.HTTP_200_OK)
        self.assertEqual(Decimal(str(updated.data['delivery_fee_etb'])), Decimal('95.00'))

        deleted = self.client.delete(f'/api/v1/delivery-zones/{zone_id}/')
        self.assertEqual(deleted.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(DeliveryZone.objects.filter(pk=zone_id).exists())

    def test_tax_rate_settings_and_server_side_order_tax(self):
        zone = DeliveryZone.objects.create(name='Bole', delivery_fee_etb=Decimal('50.00'), is_active=True)

        self.client.force_authenticate(self.manager)
        settings_res = self.client.patch('/api/v1/restaurant-settings/', {
            'default_prep_minutes': 25,
            'tax_rate_percent': '15.00',
        }, format='json')
        self.assertEqual(settings_res.status_code, status.HTTP_200_OK)
        self.assertEqual(Decimal(str(settings_res.data['tax_rate_percent'])), Decimal('15.00'))
        self.assertEqual(settings_res.data['default_prep_minutes'], 25)

        # Invalid tax rate rejected
        bad_tax = self.client.patch('/api/v1/restaurant-settings/', {
            'tax_rate_percent': '85.00',
        }, format='json')
        self.assertEqual(bad_tax.status_code, status.HTTP_400_BAD_REQUEST)

        # Customer places delivery order; server ignores tampered tax/total and computes 15% on 200.00 = 30.00 + 50.00 delivery = 280.00
        self.client.force_authenticate(self.customer)
        order_res = self.client.post('/api/v1/orders/', {
            'order_type': 'DELIVERY',
            'delivery_zone': zone.id,
            'delivery_address': 'Bole Atlas',
            'contact_name': 'Tax Customer',
            'contact_phone': '+251911223344',
            'tax_etb': '0.00',
            'total_amount_etb': '1.00',
            'items': [{'menu_item': self.item.id, 'quantity': 1}],
        }, format='json')
        self.assertEqual(order_res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(Decimal(str(order_res.data['subtotal_etb'])), Decimal('200.00'))
        self.assertEqual(Decimal(str(order_res.data['tax_rate_percent'])), Decimal('15.00'))
        self.assertEqual(Decimal(str(order_res.data['tax_etb'])), Decimal('30.00'))
        self.assertEqual(Decimal(str(order_res.data['delivery_fee_etb'])), Decimal('50.00'))
        self.assertEqual(Decimal(str(order_res.data['total_amount_etb'])), Decimal('280.00'))

    def test_global_order_rules_and_busy_mode(self):
        self.client.force_authenticate(self.manager)
        cfg = self.client.patch('/api/v1/restaurant-settings/', {
            'min_order_etb': '300.00',
            'max_items_per_order': 3,
            'busy_mode': True,
            'busy_extra_prep_minutes': 12,
            'busy_pause_orders': False,
        }, format='json')
        self.assertEqual(cfg.status_code, status.HTTP_200_OK)
        self.assertTrue(cfg.data['busy_mode'])
        self.assertFalse(cfg.data['is_busy_paused'])

        self.client.force_authenticate(self.customer)
        # 1 item * 200.00 = 200.00 < min_order_etb 300.00 -> rejected
        too_small = self.client.post('/api/v1/orders/', {
            'order_type': 'PICKUP',
            'contact_name': 'Rule Tester',
            'contact_phone': '+251911223344',
            'items': [{'menu_item': self.item.id, 'quantity': 1}],
        }, format='json')
        self.assertEqual(too_small.status_code, status.HTTP_400_BAD_REQUEST)

        # 4 items > max_items_per_order 3 -> rejected
        too_many = self.client.post('/api/v1/orders/', {
            'order_type': 'PICKUP',
            'contact_name': 'Rule Tester',
            'contact_phone': '+251911223344',
            'items': [{'menu_item': self.item.id, 'quantity': 4}],
        }, format='json')
        self.assertEqual(too_many.status_code, status.HTTP_400_BAD_REQUEST)

        # 2 items = 400.00 -> accepted with +12 min busy buffer (20 + 12 = 32 min)
        ok_order = self.client.post('/api/v1/orders/', {
            'order_type': 'PICKUP',
            'contact_name': 'Rule Tester',
            'contact_phone': '+251911223344',
            'items': [{'menu_item': self.item.id, 'quantity': 2}],
        }, format='json')
        self.assertEqual(ok_order.status_code, status.HTTP_201_CREATED)
        self.assertEqual(ok_order.data['estimated_prep_minutes'], 32)

        # Pausing new orders in busy mode blocks checkout with 503
        self.client.force_authenticate(self.manager)
        self.client.patch('/api/v1/restaurant-settings/', {'busy_pause_orders': True}, format='json')
        self.client.force_authenticate(self.customer)
        paused_res = self.client.post('/api/v1/orders/', {
            'order_type': 'PICKUP',
            'contact_name': 'Rule Tester',
            'contact_phone': '+251911223344',
            'items': [{'menu_item': self.item.id, 'quantity': 2}],
        }, format='json')
        self.assertEqual(paused_res.status_code, status.HTTP_503_SERVICE_UNAVAILABLE)

    def test_update_status_to_placed_confirms_pending_payment(self):
        from apps.payments.models import Payment

        order = Order.objects.create(
            order_number='ORD-TIME-CHECK',
            customer=self.customer,
            order_type='PICKUP',
            contact_name='Time Tester',
            contact_phone='+251911223344',
            subtotal_etb=Decimal('200.00'),
            total_amount_etb=Decimal('200.00'),
            status='PENDING_PAYMENT',
        )
        payment = Payment.objects.create(
            order=order,
            tx_ref='TX-PENDING-MANUAL-1',
            amount_etb=Decimal('200.00'),
            payment_method='telebirr',
            status='PENDING',
        )

        self.client.force_authenticate(self.manager)
        res = self.client.post(f'/api/v1/orders/{order.id}/update_status/', {
            'status': 'PLACED',
        }, format='json')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        order.refresh_from_db()
        payment.refresh_from_db()
        self.assertEqual(order.status, 'PLACED')
        self.assertEqual(payment.status, 'SUCCESS')

    def test_order_line_rejects_missing_menu_item_and_strips_extra_keys(self):
        self.client.force_authenticate(self.customer)

        missing_item_res = self.client.post('/api/v1/orders/', {
            'order_type': 'PICKUP',
            'contact_name': 'Price Tester',
            'contact_phone': '+251911223344',
            'items': [{'item_name': 'Free Coffee', 'quantity': 1, 'unit_price_etb': '0.01'}],
        }, format='json')
        self.assertEqual(missing_item_res.status_code, status.HTTP_400_BAD_REQUEST)

        unknown_item_res = self.client.post('/api/v1/orders/', {
            'order_type': 'PICKUP',
            'contact_name': 'Price Tester',
            'contact_phone': '+251911223344',
            'items': [{'menu_item': 999999, 'quantity': 1, 'unit_price_etb': '0.01'}],
        }, format='json')
        self.assertEqual(unknown_item_res.status_code, status.HTTP_400_BAD_REQUEST)

        extra_keys_res = self.client.post('/api/v1/orders/', {
            'order_type': 'PICKUP',
            'contact_name': 'Safe Keys',
            'contact_phone': '+251911223344',
            'items': [{
                'menu_item': self.item.id,
                'quantity': 2,
                'unexpected_kwarg': 'should_be_ignored',
                'id': 99999,
            }],
        }, format='json')
        self.assertEqual(extra_keys_res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(Decimal(str(extra_keys_res.data['total_amount_etb'])), Decimal('400.00'))

