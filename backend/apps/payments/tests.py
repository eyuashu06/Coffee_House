import json
from decimal import Decimal
from unittest import mock
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from apps.orders.models import Order, OrderStatusHistory
from apps.payments import gateway
from apps.payments.models import Payment

User = get_user_model()

class ChapaMobilePaymentAPITests(TestCase):
    def setUp(self):
        from django.test import override_settings

        self.override = override_settings(CHAPA_WEBHOOK_SECRET='webhook-secret-value')
        self.override.enable()
        self.addCleanup(self.override.disable)

        self.client = APIClient()
        self.user = User.objects.create_user(
            username='testpayer',
            email='payer@example.com',
            password='Password123!',
            phone='+251911223344'
        )
        # Paying for an order now requires being signed in: the endpoint used to
        # accept any order id from an anonymous caller.
        self.client.force_authenticate(self.user)
        self.order = Order.objects.create(
            customer=self.user,
            order_number='ORD-TEST-001',
            order_type='DELIVERY',
            contact_name='Test Payer',
            contact_phone='+251911223344',
            delivery_address='Bole Atlas, Addis Ababa',
            subtotal_etb=Decimal('500.00'),
            delivery_fee_etb=Decimal('100.00'),
            total_amount_etb=Decimal('600.00'),
            status='PENDING_PAYMENT'
        )

    def test_mobile_payment_success_scenario(self):
        """Test phone 251900000000 expects successful mobile payment."""
        res = self.client.post('/api/v1/payments/initialize/', {
            'order_id': self.order.id,
            'payment_method': 'telebirr',
            'phone_number': '251900000000'
        })
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertIn('payment', res.data)
        payment_data = res.data['payment']
        self.assertEqual(payment_data['status'], 'SUCCESS')

        # Verify associated order was marked PLACED
        self.order.refresh_from_db()
        self.assertEqual(self.order.status, 'PLACED')

    def test_mobile_payment_insufficient_funds_scenario(self):
        """Test phone 251911111111 expects INSUFFICIENT_FUNDS failure."""
        res = self.client.post('/api/v1/payments/initialize/', {
            'order_id': self.order.id,
            'payment_method': 'cbebirr',
            'phone_number': '251911111111'
        })
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        payment_data = res.data['payment']
        self.assertEqual(payment_data['status'], 'FAILED')
        self.assertIn('INSUFFICIENT_FUNDS', payment_data['failure_reason'])

    def test_mobile_payment_user_cancellation_scenario(self):
        """Test phone 251922222222 expects USER_CANCELLED status."""
        res = self.client.post('/api/v1/payments/initialize/', {
            'order_id': self.order.id,
            'payment_method': 'mpesa',
            'phone_number': '251922222222'
        })
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        payment_data = res.data['payment']
        self.assertEqual(payment_data['status'], 'ABANDONED')
        self.assertIn('USER_CANCELLED', payment_data['failure_reason'])

        # Verify associated order was marked CANCELLED
        self.order.refresh_from_db()
        self.assertEqual(self.order.status, 'CANCELLED')

    def test_mobile_payment_timeout_scenario(self):
        """Test phone 251933333333 expects PENDING timeout status."""
        res = self.client.post('/api/v1/payments/initialize/', {
            'order_id': self.order.id,
            'payment_method': 'telebirr',
            'phone_number': '251933333333'
        })
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        payment_data = res.data['payment']
        self.assertEqual(payment_data['status'], 'PENDING')

    def test_chapa_webhook_success_event(self):
        """A properly signed webhook settles the payment."""
        payment = Payment.objects.create(
            order=self.order,
            tx_ref='TX-TEST-WEBHOOK-001',
            amount_etb=Decimal('600.00'),
            status='PENDING'
        )

        body = {
            'event': 'payment.success',
            'tx_ref': 'TX-TEST-WEBHOOK-001',
            'chapa_reference': 'CHAPA-REF-123456'
        }
        res = post_signed_webhook(self.client, body)

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        payment.refresh_from_db()
        self.assertEqual(payment.status, 'SUCCESS')
        self.order.refresh_from_db()
        self.assertEqual(self.order.status, 'PLACED')

    def test_payment_verify_endpoint(self):
        payment = Payment.objects.create(
            order=self.order,
            tx_ref='TX-TEST-VERIFY-001',
            amount_etb=Decimal('600.00'),
            status='SUCCESS'
        )

        verify_res = self.client.get('/api/v1/payments/verify/TX-TEST-VERIFY-001/')
        self.assertEqual(verify_res.status_code, status.HTTP_200_OK)
        self.assertEqual(verify_res.data['payment']['status'], 'SUCCESS')


def post_signed_webhook(client, body, secret='webhook-secret-value'):
    """
    POST a webhook signed exactly as Chapa would sign it.

    The signature covers the raw request bytes, and the test client sends compact
    JSON, so the signature has to be computed over those same bytes - signing
    `json.dumps(body)` produces spaces after the separators and never matches.
    """
    import hashlib
    import hmac

    from django.core.serializers.json import DjangoJSONEncoder

    raw = json.dumps(body, separators=(',', ':'), cls=DjangoJSONEncoder).encode()
    signature = hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
    return client.post(
        '/api/v1/payments/webhook/', raw, content_type='application/json',
        HTTP_CHAPA_SIGNATURE=signature)


class VerifyPaymentReconciliationTests(TestCase):
    """
    The path that actually settles a real card payment.

    The Chapa SDK's own `verify()` raised TypeError against the installed httpx
    (`Client.get() got an unexpected keyword argument 'data'`) and the exception
    was swallowed, so real payments stayed PENDING forever and customers who had
    paid were told they had not. Every one of these tests drives the replacement
    with a mocked HTTP response, which is what the old suite never did.
    """

    def setUp(self):
        from django.test import override_settings

        self.override = override_settings(
            CHAPA_SECRET_KEY='CHASECK_TEST-secret',
            CHAPA_WEBHOOK_SECRET='hook-secret',
            CHAPA_VERIFY_TIMEOUT=5,
        )
        self.override.enable()
        self.addCleanup(self.override.disable)

        self.client = APIClient()
        self.user = User.objects.create_user(
            username='recon', email='recon@example.org', password='Password123!')
        self.order = Order.objects.create(
            customer=self.user, order_number='ORD-RECON-1', order_type='PICKUP',
            contact_name='Recon User', contact_phone='+251911000000',
            subtotal_etb=Decimal('420.00'), delivery_fee_etb=Decimal('0.00'),
            total_amount_etb=Decimal('420.00'), status='PENDING_PAYMENT')
        self.payment = Payment.objects.create(
            order=self.order, tx_ref='TX-RECON-1', amount_etb=Decimal('420.00'),
            status='PENDING', checkout_url='https://checkout.chapa.co/x')

    def gateway_says(self, data, http_status=200):
        """Mock the gateway's verification answer."""
        response = mock.Mock()
        response.status_code = http_status
        response.json.return_value = {'status': 'success', 'data': data}
        response.text = json.dumps({'status': 'success', 'data': data})
        return mock.patch.object(gateway.httpx, 'get', return_value=response)

    def verify(self):
        self.client.force_authenticate(self.user)
        return self.client.get('/api/v1/payments/verify/TX-RECON-1/')

    def test_a_real_payment_is_confirmed_and_the_kitchen_is_notified(self):
        """The reported bug: paid, but the customer was told NOT PAID YET."""
        with self.gateway_says({
            'reference': 'APFfKlGX7Ch5X',
            'tx_ref': 'TX-RECON-1',
            'status': 'success',
            'currency': 'ETB',
            'amount': '420.00',
        }):
            res = self.verify()

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['payment']['status'], 'SUCCESS')
        self.assertEqual(res.data['outcome'], 'success')
        self.payment.refresh_from_db()
        self.order.refresh_from_db()
        self.assertEqual(self.payment.status, 'SUCCESS')
        self.assertEqual(self.payment.chapa_reference, 'APFfKlGX7Ch5X')
        self.assertIsNotNone(self.payment.verified_at)
        self.assertEqual(self.order.status, 'PLACED')
        self.assertIsNotNone(self.order.placed_at)
        self.assertTrue(OrderStatusHistory.objects.filter(
            order=self.order, status='PLACED').exists())

    def test_chapa_reference_is_not_compared_to_tx_ref(self):
        """
        Chapa's `reference` is its own short id and never equals our tx_ref.

        Comparing them rejected every genuine payment. Guarded here so the mistake
        cannot come back.
        """
        with self.gateway_says({
            'reference': 'APFfKlGX7Ch5X',
            'tx_ref': 'TX-RECON-1',
            'status': 'success', 'currency': 'ETB', 'amount': 420,
            'charge': 10.5,
        }):
            res = self.verify()
        self.assertEqual(res.data['payment']['status'], 'SUCCESS')

    def test_a_still_pending_transaction_stays_pending(self):
        """Not an answer yet: the order must not be called unpaid or paid."""
        with self.gateway_says({
            'reference': 'abc', 'tx_ref': 'TX-RECON-1', 'status': 'pending',
            'currency': 'ETB', 'amount': '420.00',
        }):
            res = self.verify()

        self.assertEqual(res.data['outcome'], 'pending')
        self.assertEqual(res.data['payment']['status'], 'PENDING')
        self.order.refresh_from_db()
        self.assertEqual(self.order.status, 'PENDING_PAYMENT')
        self.payment.refresh_from_db()
        self.assertIsNotNone(self.payment.verified_at)

    def test_a_declined_payment_fails_and_says_why(self):
        with self.gateway_says({
            'reference': 'abc', 'tx_ref': 'TX-RECON-1', 'status': 'failed',
            'currency': 'ETB', 'amount': '420.00',
            'message': 'Insufficient balance',
        }):
            res = self.verify()

        self.assertEqual(res.data['outcome'], 'failed')
        self.assertEqual(res.data['payment']['status'], 'FAILED')
        self.assertIn('Insufficient', res.data['payment']['failure_reason'])

    def test_a_different_amount_is_not_treated_as_paid(self):
        """
        Someone paid 1 birr against a 420 birr order. Marking this paid would send
        a real order to the kitchen for free.
        """
        with self.gateway_says({
            'reference': 'abc', 'tx_ref': 'TX-RECON-1', 'status': 'success',
            'currency': 'ETB', 'amount': '1.00',
        }):
            res = self.verify()

        self.assertEqual(res.data['outcome'], 'mismatch')
        self.assertEqual(res.data['payment']['status'], 'FAILED')
        self.order.refresh_from_db()
        self.assertNotEqual(self.order.status, 'PLACED')

    def test_a_foreign_transaction_is_not_treated_as_paid(self):
        with self.gateway_says({
            'reference': 'abc', 'tx_ref': 'SOMEONE-ELSES-TX', 'status': 'success',
            'currency': 'ETB', 'amount': '420.00',
        }):
            res = self.verify()

        self.assertEqual(res.data['outcome'], 'mismatch')
        self.order.refresh_from_db()
        self.assertNotEqual(self.order.status, 'PLACED')

    def test_another_currency_is_not_treated_as_paid(self):
        with self.gateway_says({
            'reference': 'abc', 'tx_ref': 'TX-RECON-1', 'status': 'success',
            'currency': 'USD', 'amount': '420.00',
        }):
            res = self.verify()
        self.assertEqual(res.data['outcome'], 'mismatch')

    def test_an_unreachable_gateway_does_not_destroy_a_paid_payment(self):
        """
        A network blip is not evidence that the customer did not pay. The payment
        must stay PENDING so it is asked about again.
        """
        with mock.patch.object(gateway.httpx, 'get',
                               side_effect=gateway.httpx.ConnectError('no route')):
            res = self.verify()

        self.assertEqual(res.data['outcome'], 'unknown')
        self.assertEqual(res.data['payment']['status'], 'PENDING')
        self.order.refresh_from_db()
        self.assertEqual(self.order.status, 'PENDING_PAYMENT')

    def test_a_payment_the_gateway_never_saw_is_closed_as_failed(self):
        """Otherwise it polls forever, and the customer never learns to retry."""
        self.payment.checkout_url = ''
        self.payment.chapa_reference = ''
        self.payment.save()
        with self.gateway_says({}, http_status=404):
            res = self.verify()

        self.assertEqual(res.data['outcome'], 'failed')
        self.assertEqual(res.data['payment']['status'], 'FAILED')

    def test_a_second_verify_of_a_settled_payment_is_idempotent(self):
        with self.gateway_says({
            'reference': 'r1', 'tx_ref': 'TX-RECON-1', 'status': 'success',
            'currency': 'ETB', 'amount': '420.00',
        }):
            self.verify()
            res = self.verify()

        self.assertEqual(res.data['payment']['status'], 'SUCCESS')
        self.assertEqual(OrderStatusHistory.objects.filter(
            order=self.order, status='PLACED').count(), 1)

    def test_an_unstarted_chapa_checkout_is_marked_incomplete_immediately(self):
        """Customer never submitted payment details at checkout: stop polling at once."""
        with self.gateway_says({
            'reference': None, 'tx_ref': 'TX-RECON-1', 'status': 'initialized',
            'method': None, 'charge': None, 'currency': 'ETB', 'amount': '420.00',
        }):
            res = self.verify()

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['outcome'], 'not_started')
        self.assertFalse(res.data['payment_started'])
        self.assertEqual(res.data['payment']['status'], 'ABANDONED')
        self.order.refresh_from_db()
        # Order stays PENDING_PAYMENT so customer can immediately redirect back to pay
        self.assertEqual(self.order.status, 'PENDING_PAYMENT')

    def test_returning_from_chapa_without_method_submission_marks_incomplete_immediately(self):
        """Returning from Chapa with no chosen method or charge immediately allows retry."""
        self.client.force_authenticate(self.user)
        with self.gateway_says({
            'reference': 'session-only-ref', 'tx_ref': 'TX-RECON-1', 'status': 'pending',
            'method': None, 'charge': None, 'currency': 'ETB', 'amount': '420.00',
        }):
            res = self.client.get('/api/v1/payments/verify/TX-RECON-1/?returned=1')

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['outcome'], 'not_started')
        self.assertFalse(res.data['payment_started'])
        self.assertEqual(res.data['payment']['status'], 'ABANDONED')
        self.order.refresh_from_db()
        self.assertEqual(self.order.status, 'PENDING_PAYMENT')

    def test_hosted_checkout_cancellation_keeps_order_payable(self):
        with self.gateway_says({
            'reference': 'r1', 'tx_ref': 'TX-RECON-1', 'status': 'cancelled',
            'currency': 'ETB', 'amount': '420.00',
        }):
            res = self.verify()

        self.assertEqual(res.data['outcome'], 'cancelled')
        self.assertEqual(res.data['payment']['status'], 'ABANDONED')
        self.order.refresh_from_db()
        self.assertEqual(self.order.status, 'PENDING_PAYMENT')

    def test_late_signed_webhook_settles_previously_incomplete_payment(self):
        self.payment.mark_as_incomplete(
            reason='Returned before submission', gateway_status='not_started')
        body = {
            'event': 'payment.success',
            'tx_ref': 'TX-RECON-1',
            'chapa_reference': 'CHAPA-LATE-OK',
        }
        res = post_signed_webhook(self.client, body, secret='hook-secret')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.payment.refresh_from_db()
        self.order.refresh_from_db()
        self.assertEqual(self.payment.status, 'SUCCESS')
        self.assertEqual(self.order.status, 'PLACED')


class PaymentEndpointOwnershipTests(TestCase):
    """Initialize and verify must only work for the order's own customer."""

    def setUp(self):
        self.client = APIClient()
        self.owner = User.objects.create_user(
            username='owner', email='owner@example.org', password='Password123!')
        self.stranger = User.objects.create_user(
            username='stranger', email='stranger@example.org', password='Password123!')
        self.order = Order.objects.create(
            customer=self.owner, order_number='ORD-OWN-1', order_type='PICKUP',
            contact_name='Owner', contact_phone='+251911000000',
            subtotal_etb=Decimal('200.00'), delivery_fee_etb=Decimal('0.00'),
            total_amount_etb=Decimal('200.00'), status='PENDING_PAYMENT')
        self.payment = Payment.objects.create(
            order=self.order, tx_ref='TX-OWN-1', amount_etb=Decimal('200.00'),
            status='PENDING', checkout_url='https://checkout.chapa.co/x')

    def test_a_stranger_cannot_start_a_payment_on_someone_elses_order(self):
        self.client.force_authenticate(self.stranger)
        res = self.client.post('/api/v1/payments/initialize/', {
            'order_id': self.order.id, 'payment_method': 'telebirr',
            'phone_number': '251900000000',
        }, format='json')
        self.assertEqual(res.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(Payment.objects.filter(order=self.order).count(), 1)

    def test_a_signed_out_visitor_cannot_start_a_payment(self):
        res = self.client.post('/api/v1/payments/initialize/', {
            'order_id': self.order.id, 'payment_method': 'telebirr',
            'phone_number': '251900000000',
        }, format='json')
        self.assertEqual(res.status_code, status.HTTP_404_NOT_FOUND)

    def test_a_stranger_cannot_check_someone_elses_payment(self):
        self.client.force_authenticate(self.stranger)
        res = self.client.get('/api/v1/payments/verify/TX-OWN-1/')
        self.assertEqual(res.status_code, status.HTTP_404_NOT_FOUND)

    def test_the_owner_can_check_their_own_payment(self):
        self.client.force_authenticate(self.owner)
        with mock.patch.object(gateway, 'verify_transaction',
                               side_effect=gateway.GatewayError('offline')):
            res = self.client.get('/api/v1/payments/verify/TX-OWN-1/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)

    def test_an_already_paid_order_cannot_be_paid_again(self):
        self.order.status = 'PLACED'
        self.order.save()
        Payment.objects.filter(order=self.order).update(status='SUCCESS')
        self.client.force_authenticate(self.owner)
        res = self.client.post('/api/v1/payments/initialize/', {
            'order_id': self.order.id, 'payment_method': 'telebirr',
            'phone_number': '251900000000',
        }, format='json')
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)


class MissingGatewayKeyTests(TestCase):
    """
    No key is baked into the source any more, so an unconfigured server must say
    so plainly instead of sending an empty Bearer token to Chapa.
    """

    def setUp(self):
        from django.test import override_settings

        self.override = override_settings(CHAPA_SECRET_KEY='')
        self.override.enable()
        self.addCleanup(self.override.disable)

        self.client = APIClient()
        self.owner = User.objects.create_user(
            username='nokey', email='nokey@example.org', password='Password123!')
        self.order = Order.objects.create(
            customer=self.owner, order_number='ORD-NOKEY-1', order_type='PICKUP',
            contact_name='No Key', contact_phone='+251911000000',
            subtotal_etb=Decimal('200.00'), delivery_fee_etb=Decimal('0.00'),
            total_amount_etb=Decimal('200.00'), status='PENDING_PAYMENT')
        self.client.force_authenticate(self.owner)

    def test_card_payment_without_a_key_fails_loudly(self):
        res = self.client.post('/api/v1/payments/initialize/', {
            'order_id': self.order.id, 'payment_method': 'card',
        }, format='json')

        self.assertEqual(res.status_code, status.HTTP_503_SERVICE_UNAVAILABLE)
        self.assertIn('CHAPA_SECRET_KEY', res.data['error'])
        payment = Payment.objects.get(order=self.order)
        self.assertEqual(payment.status, 'FAILED')
        self.assertIn('CHAPA_SECRET_KEY', payment.failure_reason)


class PaymentStateDerivationTests(TestCase):
    """
    `payment_state` is what the UI asks instead of guessing from one attempt.

    It has to be right when a customer pays, retries, and abandons, otherwise the
    receipt is withheld from someone who paid.
    """

    def setUp(self):
        self.user = User.objects.create_user(
            username='stater', email='stater@example.org', password='Password123!')
        self.order = Order.objects.create(
            customer=self.user, order_number='ORD-STATE-1', order_type='PICKUP',
            contact_name='Stater', contact_phone='+251911000000',
            subtotal_etb=Decimal('100.00'), delivery_fee_etb=Decimal('0.00'),
            total_amount_etb=Decimal('100.00'), status='PENDING_PAYMENT')

    def state(self):
        from apps.orders.serializers import OrderSerializer

        return OrderSerializer(self.order).data['payment_state']

    def test_no_payment_at_all(self):
        self.assertEqual(self.state(), 'unpaid')

    def test_one_attempt_in_flight(self):
        Payment.objects.create(order=self.order, tx_ref='TX-S1',
                               amount_etb=Decimal('100.00'), status='PENDING')
        self.assertEqual(self.state(), 'settling')

    def test_a_successful_payment(self):
        Payment.objects.create(order=self.order, tx_ref='TX-S1',
                               amount_etb=Decimal('100.00'), status='SUCCESS')
        self.assertEqual(self.state(), 'paid')

    def test_a_failed_attempt(self):
        Payment.objects.create(order=self.order, tx_ref='TX-S1',
                               amount_etb=Decimal('100.00'), status='FAILED')
        self.assertEqual(self.state(), 'failed')

    def test_paid_then_a_later_abandoned_attempt_is_still_paid(self):
        """The case that withheld a receipt from a customer who had paid."""
        Payment.objects.create(order=self.order, tx_ref='TX-S1',
                               amount_etb=Decimal('100.00'), status='SUCCESS')
        Payment.objects.create(order=self.order, tx_ref='TX-S2',
                               amount_etb=Decimal('100.00'), status='ABANDONED')
        self.assertEqual(self.state(), 'paid')

    def test_an_older_success_survives_a_newer_pending_attempt(self):
        Payment.objects.create(order=self.order, tx_ref='TX-S1',
                               amount_etb=Decimal('100.00'), status='SUCCESS')
        Payment.objects.create(order=self.order, tx_ref='TX-S2',
                               amount_etb=Decimal('100.00'), status='PENDING')
        self.assertEqual(self.state(), 'paid')


class LatePaymentAfterExpiryTests(TestCase):
    """
    Money that arrives after the order closed still has to reach the kitchen.

    The expiry job closes unpaid orders on a timer, and a webhook can land after it.
    Treating that as a closed order would leave a confirmed payment sitting on an
    order nobody will ever make - the cafe has the money and not the drink.
    """

    def setUp(self):
        self.user = User.objects.create_user(
            username='latepayer', email='late@example.org', password='Password123!')
        self.order = Order.objects.create(
            customer=self.user, order_number='ORD-LATE-1', order_type='PICKUP',
            contact_name='Late', contact_phone='+251911000000',
            subtotal_etb=Decimal('90.00'), delivery_fee_etb=Decimal('0.00'),
            total_amount_etb=Decimal('90.00'), status='EXPIRED',
            rejection_reason='Payment was not received before the order expired.')

    def test_a_confirmed_payment_reinstates_an_expired_order(self):
        payment = Payment.objects.create(
            order=self.order, tx_ref='TX-LATE-1', amount_etb=Decimal('90.00'),
            status='PENDING', checkout_url='https://checkout.chapa.co/x')

        payment.mark_as_success(chapa_ref='chapa-ref-9')

        self.payment = Payment.objects.get(pk=payment.pk)
        self.order.refresh_from_db()
        self.assertEqual(self.order.status, 'PLACED')
        self.assertIsNotNone(self.order.placed_at)
        self.assertEqual(self.order.rejection_reason, '')
        self.assertTrue(OrderStatusHistory.objects.filter(
            order=self.order, status='PLACED').exists())

    def test_a_failed_late_payment_leaves_the_order_expired(self):
        """Only money reopens an order. A decline must not resurrect it."""
        payment = Payment.objects.create(
            order=self.order, tx_ref='TX-LATE-2', amount_etb=Decimal('90.00'),
            status='PENDING', checkout_url='https://checkout.chapa.co/x')

        payment.mark_as_failed(reason='Insufficient balance')

        self.order.refresh_from_db()
        self.assertEqual(self.order.status, 'EXPIRED')


class ReconcileCommandTests(TestCase):

    def setUp(self):
        from django.core.management import call_command

        self.call_command = call_command
        self.user = User.objects.create_user(
            username='rec', email='rec@example.org', password='Password123!')
        self.order = Order.objects.create(
            customer=self.user, order_number='ORD-REC-CMD', order_type='PICKUP',
            contact_name='Rec', contact_phone='+251911000000',
            subtotal_etb=Decimal('75.00'), delivery_fee_etb=Decimal('0.00'),
            total_amount_etb=Decimal('75.00'), status='PENDING_PAYMENT')
        self.payment = Payment.objects.create(
            order=self.order, tx_ref='TX-REC-CMD', amount_etb=Decimal('75.00'),
            status='PENDING', checkout_url='https://checkout.chapa.co/x')
        # Old enough to be picked up by the default age cutoff.
        Payment.objects.filter(pk=self.payment.pk).update(
            created_at=timezone.now() - timezone.timedelta(hours=1))

    def test_a_stuck_payment_is_settled_by_the_command(self):
        with mock.patch.object(gateway, 'verify_transaction', return_value={
            'reference': 'r1', 'tx_ref': 'TX-REC-CMD', 'status': 'success',
            'currency': 'ETB', 'amount': '75.00',
        }):
            self.call_command('reconcile_payments', stdout=mock.Mock(), stderr=mock.Mock())

        self.payment.refresh_from_db()
        self.order.refresh_from_db()
        self.assertEqual(self.payment.status, 'SUCCESS')
        self.assertEqual(self.order.status, 'PLACED')

    def test_a_fresh_payment_is_left_alone(self):
        """Reconciling a payment mid-flight could race the real settlement."""
        Payment.objects.filter(pk=self.payment.pk).update(created_at=timezone.now())
        with mock.patch.object(gateway, 'verify_transaction') as verify:
            self.call_command('reconcile_payments', stdout=mock.Mock(), stderr=mock.Mock())
        verify.assert_not_called()


class WebhookSignatureTests(TestCase):
    """
    The webhook is public and unauthenticated, so an unsigned POST must not be
    able to mark a payment paid. It used to be accepted: the signature was only
    checked when the header happened to be present.
    """

    def setUp(self):
        from django.test import override_settings

        self.override = override_settings(
            CHAPA_SECRET_KEY='CHASECK_TEST-secret',
            CHAPA_WEBHOOK_SECRET='webhook-secret-value')
        self.override.enable()
        self.addCleanup(self.override.disable)

        self.client = APIClient()
        self.user = User.objects.create_user(
            username='hookpayer', email='hook@example.org', password='Password123!')
        self.order = Order.objects.create(
            customer=self.user, order_number='ORD-HOOK-001', order_type='PICKUP',
            contact_name='Hook Payer', contact_phone='+251911000000',
            subtotal_etb=Decimal('300.00'), delivery_fee_etb=Decimal('0.00'),
            total_amount_etb=Decimal('300.00'), status='PENDING_PAYMENT')
        self.payment = Payment.objects.create(
            order=self.order, tx_ref='TX-HOOK-1', amount_etb=Decimal('300.00'),
            status='PENDING')

    def test_unsigned_webhook_is_rejected(self):
        res = self.client.post('/api/v1/payments/webhook/', {
            'event': 'payment.success', 'tx_ref': 'TX-HOOK-1',
        }, format='json')
        self.assertEqual(res.status_code, status.HTTP_401_UNAUTHORIZED)
        self.payment.refresh_from_db()
        self.assertEqual(self.payment.status, 'PENDING')
        self.order.refresh_from_db()
        self.assertEqual(self.order.status, 'PENDING_PAYMENT')

    def test_wrong_signature_is_rejected(self):
        res = self.client.post(
            '/api/v1/payments/webhook/',
            {'event': 'payment.success', 'tx_ref': 'TX-HOOK-1'},
            format='json',
            HTTP_CHAPA_SIGNATURE='deadbeef' * 8)
        self.assertEqual(res.status_code, status.HTTP_401_UNAUTHORIZED)
        self.payment.refresh_from_db()
        self.assertEqual(self.payment.status, 'PENDING')

    def test_valid_signature_is_accepted(self):
        res = post_signed_webhook(
            self.client, {'event': 'payment.success', 'tx_ref': 'TX-HOOK-1'})
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.payment.refresh_from_db()
        self.assertEqual(self.payment.status, 'SUCCESS')

    def test_duplicate_webhook_does_not_duplicate_history(self):
        """Chapa retries webhooks. The second one must be a no-op."""
        body = {'event': 'payment.success', 'tx_ref': 'TX-HOOK-1'}
        for _ in range(3):
            post_signed_webhook(self.client, body)

        self.payment.refresh_from_db()
        self.assertEqual(self.payment.status, 'SUCCESS')
        self.assertEqual(
            OrderStatusHistory.objects.filter(order=self.order, status='PLACED').count(), 1)
        # One notification, not one per webhook.
        from apps.accounts.models import Notification
        customer_notifications = Notification.objects.filter(
            user=self.user, title__contains='ORD-HOOK-001')
        self.assertLessEqual(customer_notifications.count(), 1)


class ManualPaymentAndApprovalTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.manager = User.objects.create_user(
            username='testmanager',
            email='manager@example.com',
            password='Password123!',
            role='MANAGER',
            is_staff=True
        )
        self.customer = User.objects.create_user(
            username='testcust',
            email='cust@example.com',
            password='Password123!',
            role='CUSTOMER'
        )
        self.order = Order.objects.create(
            customer=self.customer,
            order_number='ORD-MANUAL-001',
            order_type='DELIVERY',
            contact_name='Test Cust',
            contact_phone='+251911998877',
            delivery_address='Bole, Addis Ababa',
            subtotal_etb=Decimal('350.00'),
            delivery_fee_etb=Decimal('50.00'),
            total_amount_etb=Decimal('400.00'),
            status='PENDING_PAYMENT'
        )

    def test_cash_payment_initializes_as_pending_not_placed(self):
        """Cash on delivery/onsite/table must stay PENDING_PAYMENT until staff approves."""
        self.client.force_authenticate(self.customer)
        res = self.client.post('/api/v1/payments/initialize/', {
            'order_id': self.order.id,
            'payment_method': 'cash',
        })
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.order.refresh_from_db()
        self.assertEqual(self.order.status, 'PENDING_PAYMENT')
        payment = self.order.payments.first()
        self.assertIsNotNone(payment)
        self.assertEqual(payment.status, 'PENDING')
        self.assertEqual(payment.payment_method, 'cash')

    def test_manual_transfer_stores_transaction_reference_and_stays_pending(self):
        """Telebirr/CBE/Awash/E-Birr manual transfer stores user's confirmation code."""
        self.client.force_authenticate(self.customer)
        res = self.client.post('/api/v1/payments/initialize/', {
            'order_id': self.order.id,
            'payment_method': 'cbebirr',
            'phone_number': '+251911998877',
            'transaction_reference': 'CBE-FT-88990011',
        })
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.order.refresh_from_db()
        self.assertEqual(self.order.status, 'PENDING_PAYMENT')
        payment = self.order.payments.first()
        self.assertEqual(payment.status, 'PENDING')
        self.assertEqual(payment.transaction_reference, 'CBE-FT-88990011')

    @patch('apps.payments.views.verify_receipt')
    def test_cbe_bare_transaction_code_is_verified_via_links_et(self, mock_verify):
        self.client.force_authenticate(self.customer)
        mock_verify.return_value = {
            'ok': True,
            'verified': True,
            'provider': 'Commercial Bank of Ethiopia (CBE)',
            'provider_key': 'cbe',
            'amount_etb': '400.00',
            'reference': 'FT263003P3GC',
            'message': 'Verified at Commercial Bank of Ethiopia (CBE)',
        }
        with self.settings(LINKS_ET_API_KEY='test-links-et-api-key'):
            res = self.client.post('/api/v1/payments/initialize/', {
                'order_id': self.order.id,
                'payment_method': 'cbebirr',
                'phone_number': '+251911998877',
                'transaction_reference': 'v2-hfHCxNHQzq8MIgKx3LKC',
            })
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertTrue(res.data.get('verified'))
        mock_verify.assert_called_once()
        called_arg = mock_verify.call_args[0][0]
        self.assertEqual(called_arg, 'v2-hfHCxNHQzq8MIgKx3LKC')
        self.order.refresh_from_db()
        self.assertEqual(self.order.status, 'PLACED')

    def test_manager_can_approve_payment_and_advance_order_to_placed(self):
        """Manager verifies account and approves payment, order moves to PLACED for chef."""
        payment = Payment.objects.create(
            order=self.order,
            tx_ref='TX-MANUAL-123',
            payment_method='telebirr',
            transaction_reference='TEL-TX-12345',
            amount_etb=Decimal('400.00'),
            status='PENDING'
        )
        self.client.force_authenticate(self.manager)
        res = self.client.post(f'/api/v1/payments/{payment.id}/approve/', {
            'notes': 'Verified in Telebirr merchant balance.'
        })
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        payment.refresh_from_db()
        self.assertEqual(payment.status, 'SUCCESS')
        self.assertEqual(payment.approved_by, self.manager)
        self.assertIsNotNone(payment.approved_at)

        self.order.refresh_from_db()
        self.assertEqual(self.order.status, 'PLACED')
        self.assertIsNotNone(self.order.placed_at)

    def test_non_manager_cannot_approve_payment(self):
        """Customer or unauthorized user cannot approve payment."""
        payment = Payment.objects.create(
            order=self.order,
            tx_ref='TX-UNAUTH-123',
            payment_method='cash',
            amount_etb=Decimal('400.00'),
            status='PENDING'
        )
        self.client.force_authenticate(self.customer)
        res = self.client.post(f'/api/v1/payments/{payment.id}/approve/', {})
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)
        payment.refresh_from_db()
        self.assertEqual(payment.status, 'PENDING')

    def test_payment_accounts_crud_by_manager(self):
        """Public can list accounts; manager can edit/add account numbers."""
        from apps.payments.models import PaymentAccount
        # Public list
        self.client.force_authenticate(None)
        res = self.client.get('/api/v1/payments/accounts/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)

        # Non-manager cannot create
        self.client.force_authenticate(self.customer)
        res = self.client.post('/api/v1/payments/accounts/', {
            'method': 'telebirr',
            'account_name': 'Hacker Account',
            'account_number': '0999999999',
        })
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)

        # Manager can create and update
        self.client.force_authenticate(self.manager)
        create_res = self.client.post('/api/v1/payments/accounts/', {
            'method': 'telebirr',
            'account_name': 'Buna Hub Telebirr Pay',
            'account_number': '0911002233',
            'instructions': 'Pay via Telebirr merchant 0911002233',
            'is_active': True,
        })
        self.assertEqual(create_res.status_code, status.HTTP_201_CREATED)
        acc_id = create_res.data['id']

        patch_res = self.client.patch(f'/api/v1/payments/accounts/{acc_id}/', {
            'account_number': '0911998877',
        })
        self.assertEqual(patch_res.status_code, status.HTTP_200_OK)
        self.assertEqual(patch_res.data['account_number'], '0911998877')


class RefundPaymentAPITests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.customer = User.objects.create_user(
            username='refund_customer',
            email='refundcust@example.com',
            password='Password123!',
            phone='+251911555666',
        )
        self.manager = User.objects.create_user(
            username='refund_manager',
            email='refundmgr@example.com',
            password='Password123!',
            role='MANAGER',
            is_staff=True,
        )
        self.order = Order.objects.create(
            customer=self.customer,
            order_number='ORD-REFUND-01',
            order_type='PICKUP',
            contact_name='Refund Tester',
            contact_phone='+251911555666',
            subtotal_etb=Decimal('300.00'),
            total_amount_etb=Decimal('300.00'),
            status='PLACED',
        )
        self.payment = Payment.objects.create(
            order=self.order,
            tx_ref='TX-REFUND-01',
            payment_method='telebirr',
            amount_etb=Decimal('300.00'),
            status='SUCCESS',
        )

    def test_customer_cannot_refund_payment(self):
        self.client.force_authenticate(self.customer)
        res = self.client.post(f'/api/v1/payments/{self.payment.id}/refund/', {
            'reason': 'Self refund attempt',
        }, format='json')
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)

    def test_manager_can_refund_successful_payment_once(self):
        from apps.orders.models import OrderStatusHistory
        self.client.force_authenticate(self.manager)
        res = self.client.post(f'/api/v1/payments/{self.payment.id}/refund/', {
            'reason': 'Item out of stock',
        }, format='json')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.payment.refresh_from_db()
        self.assertEqual(self.payment.status, 'REFUNDED')
        self.assertEqual(self.payment.refund_reason, 'Item out of stock')
        self.assertEqual(self.payment.refunded_by, self.manager)
        self.assertIsNotNone(self.payment.refunded_at)
        self.assertTrue(
            OrderStatusHistory.objects.filter(
                order=self.order,
                notes__icontains='Payment refunded',
            ).exists()
        )

        # Second refund rejected
        second = self.client.post(f'/api/v1/payments/{self.payment.id}/refund/', {
            'reason': 'Duplicate',
        }, format='json')
        self.assertEqual(second.status_code, status.HTTP_400_BAD_REQUEST)

    def test_cash_on_delivery_can_be_disabled_by_manager(self):
        from apps.orders.models import RestaurantSettings

        pending_order = Order.objects.create(
            customer=self.customer,
            order_number='ORD-CASH-TOGGLE-1',
            order_type='PICKUP',
            contact_name='Cash Tester',
            contact_phone='+251911555666',
            subtotal_etb=Decimal('200.00'),
            total_amount_etb=Decimal('200.00'),
            status='PENDING_PAYMENT',
        )
        settings_obj = RestaurantSettings.get_settings()
        settings_obj.allow_cash_on_delivery = False
        settings_obj.save()

        self.client.force_authenticate(self.customer)
        blocked = self.client.post('/api/v1/payments/initialize/', {
            'order_id': pending_order.id,
            'payment_method': 'cash',
            'phone_number': '+251911555666',
        }, format='json')
        self.assertEqual(blocked.status_code, status.HTTP_400_BAD_REQUEST)

        settings_obj.allow_cash_on_delivery = True
        settings_obj.save()
        allowed = self.client.post('/api/v1/payments/initialize/', {
            'order_id': pending_order.id,
            'payment_method': 'cash',
            'phone_number': '+251911555666',
        }, format='json')
        self.assertEqual(allowed.status_code, status.HTTP_200_OK)
        self.assertTrue(allowed.data['pending_approval'])

    def test_refund_completed_order_reverses_loyalty_and_cancels_order(self):
        from apps.orders.models import OrderStatusHistory
        from apps.reports.reporting import sales_summary

        self.customer.loyalty_points = 50
        self.customer.save(update_fields=['loyalty_points'])

        order = Order.objects.create(
            customer=self.customer,
            order_number='ORD-REFUND-LOYALTY',
            order_type='PICKUP',
            contact_name='Loyalty Refund',
            contact_phone='+251911555666',
            subtotal_etb=Decimal('250.00'),
            discount_etb=Decimal('50.00'),
            total_amount_etb=Decimal('200.00'),
            loyalty_points_used=50,
            status='READY',
        )
        pay = Payment.objects.create(
            order=order,
            tx_ref='TX-REFUND-LOY-1',
            payment_method='telebirr',
            amount_etb=Decimal('200.00'),
            status='SUCCESS',
        )
        order.status = 'COMPLETED'
        order.save(update_fields=['status'])
        OrderStatusHistory.objects.create(order=order, status='COMPLETED')

        order.refresh_from_db()
        self.customer.refresh_from_db()
        self.assertTrue(order.loyalty_awarded)
        self.assertEqual(order.loyalty_points_earned, 4)
        self.assertEqual(self.customer.loyalty_points, 54)

        self.client.force_authenticate(self.manager)
        res = self.client.post(f'/api/v1/payments/{pay.id}/refund/', {'reason': 'Quality issue'}, format='json')
        self.assertEqual(res.status_code, status.HTTP_200_OK)

        order.refresh_from_db()
        self.customer.refresh_from_db()
        self.assertEqual(order.status, 'CANCELLED')
        self.assertFalse(order.loyalty_awarded)
        self.assertEqual(order.loyalty_points_earned, 0)
        self.assertEqual(order.loyalty_points_used, 0)
        # 54 + 50 (restored) - 4 (clawed back) = 100
        self.assertEqual(self.customer.loyalty_points, 100)
        self.assertEqual(sales_summary(30)['orders'], 1)  # Only self.order in setUp remains paid

    def test_verify_bank_auto_approve_audits_and_reject_guards_settled(self):
        from unittest import mock
        from apps.core.models import AuditLog

        pending_order = Order.objects.create(
            customer=self.customer,
            order_number='ORD-BANK-AUTO-1',
            order_type='PICKUP',
            contact_name='Bank Auto',
            contact_phone='+251911555666',
            subtotal_etb=Decimal('200.00'),
            total_amount_etb=Decimal('200.00'),
            loyalty_points_used=20,
            status='PENDING_PAYMENT',
        )
        pending_pay = Payment.objects.create(
            order=pending_order,
            tx_ref='TX-BANK-AUTO-1',
            transaction_reference='FT-AUTO-1',
            payment_method='cbe_birr',
            amount_etb=Decimal('200.00'),
            status='PENDING',
        )

        # Rejecting already-settled self.payment fails
        self.client.force_authenticate(self.manager)
        reject_settled = self.client.post(f'/api/v1/payments/{self.payment.id}/reject/', {'reason': 'Invalid'}, format='json')
        self.assertEqual(reject_settled.status_code, status.HTTP_400_BAD_REQUEST)

        # Verify-bank auto_approve marks payment SUCCESS, moves order PLACED, and emits audit log
        with mock.patch('apps.payments.views.is_links_et_configured', return_value=True), \
             mock.patch('apps.payments.views.verify_receipt', return_value={
                 'ok': True, 'verified': True, 'provider': 'CBE', 'provider_key': 'cbe',
                 'reference': 'FT-AUTO-1', 'message': 'Verified',
             }):
            v_res = self.client.post(f'/api/v1/payments/{pending_pay.id}/verify-bank/', {
                'auto_approve': True,
            }, format='json')
        self.assertEqual(v_res.status_code, status.HTTP_200_OK)
        pending_pay.refresh_from_db()
        pending_order.refresh_from_db()
        self.assertEqual(pending_pay.status, 'SUCCESS')
        self.assertEqual(pending_order.status, 'PLACED')
        self.assertTrue(AuditLog.objects.filter(action='payment.approved', target_id='TX-BANK-AUTO-1').exists())

        # Rejecting pending payment with cancel_order=True restores loyalty points
        self.customer.loyalty_points = 10
        self.customer.save(update_fields=['loyalty_points'])
        cancel_order = Order.objects.create(
            customer=self.customer,
            order_number='ORD-REJ-LOY-1',
            order_type='PICKUP',
            contact_name='Reject Loy',
            contact_phone='+251911555666',
            subtotal_etb=Decimal('150.00'),
            total_amount_etb=Decimal('130.00'),
            loyalty_points_used=20,
            status='PENDING_PAYMENT',
        )
        cancel_pay = Payment.objects.create(
            order=cancel_order,
            tx_ref='TX-REJ-LOY-1',
            payment_method='telebirr',
            amount_etb=Decimal('130.00'),
            status='PENDING',
        )
        rej_res = self.client.post(f'/api/v1/payments/{cancel_pay.id}/reject/', {
            'reason': 'Invalid ref',
            'cancel_order': True,
        }, format='json')
        self.assertEqual(rej_res.status_code, status.HTTP_200_OK)
        cancel_order.refresh_from_db()
        self.customer.refresh_from_db()
        self.assertEqual(cancel_order.status, 'CANCELLED')
        self.assertEqual(cancel_order.loyalty_points_used, 0)
        self.assertEqual(self.customer.loyalty_points, 30)

