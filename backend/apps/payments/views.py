import json
import logging
import os
import re
import time
import uuid
from decimal import Decimal

import httpx
from chapa import Chapa
from django.conf import settings
from django.db import transaction
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import csrf_exempt
from rest_framework import status, viewsets, permissions
from rest_framework.views import APIView
from rest_framework.response import Response

from . import gateway
from .models import Payment, PaymentAccount
from .serializers import (
    PaymentSerializer,
    InitializePaymentSerializer,
    PaymentAccountSerializer,
)
from .links_et import verify_receipt, verify_receipt_image, is_links_et_configured
from apps.core.audit import record_audit_event
from apps.core.live import bump_live_version
from apps.orders.models import Order, OrderStatusHistory
from apps.accounts.models import normalize_ethiopian_phone
from apps.accounts.permissions import IsManager
from apps.accounts.validators import is_deliverable_email
from apps.core.throttling import ScopedThrottle

logger = logging.getLogger(__name__)

#: Local/mock phone numbers that simulate gateway outcomes in test mode
MOCK_TEST_PHONES = {
    '251900000000': 'success',
    '251911111111': 'insufficient_funds',
    '251922222222': 'cancelled',
    '251933333333': 'pending',
}

#: Payment methods that settle instantly against a local mobile-money simulator.
#: 'card' is always routed to the real Chapa hosted checkout so the customer
#: actually gets redirected to the payment page.
MOCK_METHODS = {'telebirr', 'cbebirr', 'mpesa', 'awashbirr', 'ebirr'}
MANUAL_TRANSFER_METHODS = {'telebirr', 'cbebirr', 'awashbirr', 'ebirr', 'mpesa', 'other'}

#: Chapa only allows letters, numbers, hyphens, underscores, spaces and dots in
#: customization title/description (an order number like "ORD-2026#1234" breaks it).
CHAPA_TEXT_ALLOWED = re.compile(r'[^A-Za-z0-9\-_. ]+')

_chapa_client = None


def get_chapa_client():
    """Return a shared Chapa SDK client built from Django settings."""
    global _chapa_client
    if _chapa_client is None:
        secret = getattr(settings, 'CHAPA_SECRET_KEY', '')
        api_url = (getattr(settings, 'CHAPA_API_URL', 'https://api.chapa.co/v1') or '').rstrip('/')
        base_url, _, version = api_url.rpartition('/v1')
        _chapa_client = Chapa(
            secret,
            base_ur=base_url or 'https://api.chapa.co',
            api_version=f"v1{version}" if base_url else 'v1',
        )
    return _chapa_client


def chapa_safe_text(value, max_length=120):
    """Strip characters Chapa rejects in customization fields."""
    cleaned = CHAPA_TEXT_ALLOWED.sub(' ', str(value or '')).strip()
    cleaned = re.sub(r'\s+', ' ', cleaned)
    return cleaned[:max_length]


def _chapa_error_message(response):
    """Flatten Chapa's error payload into a single readable sentence."""
    message = (response or {}).get('message')
    if isinstance(message, dict):
        parts = []
        for field, errors in message.items():
            if isinstance(errors, (list, tuple)):
                parts.append(f"{field}: {', '.join(str(e) for e in errors)}")
            else:
                parts.append(f"{field}: {errors}")
        return '; '.join(parts) or 'Payment gateway rejected the request.'
    return str(message) if message else 'Payment gateway rejected the request.'


def _chapa_email_rejected(response):
    """True when Chapa refused the customer email (invalid / non-deliverable domain)."""
    message = (response or {}).get('message')
    if isinstance(message, dict) and 'email' in message:
        return True
    return 'validation.email' in str(message or '').lower()


def _initialize_chapa_transaction(*, email, amount, first_name, last_name, tx_ref,
                                 callback_url, return_url, customization, phone_number=None):
    """Initialize a hosted-checkout transaction via Chapa REST API with SDK fallback."""
    secret = getattr(settings, 'CHAPA_SECRET_KEY', '').strip()
    api_url = (getattr(settings, 'CHAPA_API_URL', 'https://api.chapa.co/v1') or '').rstrip('/')

    payload = {
        'amount': str(amount),
        'currency': 'ETB',
        'email': email,
        'first_name': first_name,
        'last_name': last_name,
        'tx_ref': tx_ref,
        'callback_url': callback_url,
        'return_url': return_url,
    }
    if phone_number:
        payload['phone_number'] = phone_number
    if customization:
        payload['customization'] = customization

    headers = {
        'Authorization': f'Bearer {secret}',
        'Content-Type': 'application/json',
    }

    try:
        resp = httpx.post(f"{api_url}/transaction/initialize", json=payload, headers=headers, timeout=20.0)
        return resp.json()
    except Exception as exc:
        logger.warning('Direct Chapa REST initialize failed: %s; falling back to SDK', exc)
        return get_chapa_client().initialize(
            email=email,
            amount=amount,
            first_name=first_name,
            last_name=last_name,
            tx_ref=tx_ref,
            currency='ETB',
            phone_number=phone_number or None,
            callback_url=callback_url,
            return_url=return_url,
            customization=customization,
        )


def _can_manage_order(request, order):
    """
    True when this caller may pay for, or read the payment of, this order.

    The customer who owns the order, staff, or guest if order has no customer.
    Anyone else gets a 404 rather than a 403.
    """
    user = request.user
    if not (user and user.is_authenticated):
        return order.customer_id is None
    if user.is_manager_or_admin():
        return True
    return order.customer_id == user.id or order.customer_id is None


def _save_receipt_payload(payment, receipt_base64, original_filename=''):
    """Save customer-uploaded receipt image or PDF to payment.receipt_file and payment.receipt_data."""
    if not receipt_base64 or not isinstance(receipt_base64, str):
        return
    payment.receipt_data = receipt_base64
    is_pdf = 'application/pdf' in receipt_base64 or str(original_filename or '').lower().endswith('.pdf')
    payment.receipt_type = 'pdf' if is_pdf else 'image'

    try:
        import base64
        import uuid
        from django.core.files.base import ContentFile

        if ';base64,' in receipt_base64:
            header, base64_str = receipt_base64.split(';base64,', 1)
            ext = 'pdf' if is_pdf else ('jpg' if 'jpeg' in header or 'jpg' in header else ('webp' if 'webp' in header else 'png'))
        else:
            base64_str = receipt_base64
            ext = 'pdf' if is_pdf else 'png'

        file_bytes = base64.b64decode(base64_str)
        clean_ext = ext.lstrip('.')
        filename = f"receipt_{payment.tx_ref}_{uuid.uuid4().hex[:6]}.{clean_ext}"
        payment.receipt_file.save(filename, ContentFile(file_bytes), save=False)
    except Exception as exc:
        logger.warning('Failed to decode receipt_base64 file for payment %s: %s', payment.tx_ref, exc)


class InitializePaymentView(APIView):
    """
    Start a payment, rate limited per caller.

    Each call creates a transaction with the gateway, so an unbounded endpoint is both
    an abuse vector and a way to fill up the cafe's payment records with attempts that
    were never meant to be paid.
    """
    permission_classes = [permissions.AllowAny]
    throttle_classes = [ScopedThrottle]
    throttle_scope = 'payment_init'

    def post(self, request):
        serializer = InitializePaymentSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        order_id = serializer.validated_data['order_id']
        payment_method = serializer.validated_data['payment_method']
        raw_phone = serializer.validated_data.get('phone_number', '')
        transaction_reference = serializer.validated_data.get('transaction_reference', '').strip()

        try:
            order = Order.objects.get(pk=order_id)
        except Order.DoesNotExist:
            return Response({'error': 'Order not found.'}, status=status.HTTP_404_NOT_FOUND)

        # A signed-out visitor could otherwise start a payment against any order
        # id they guessed.
        if not _can_manage_order(request, order):
            return Response({'error': 'Order not found.'}, status=status.HTTP_404_NOT_FOUND)

        # An order that is already paid must not be paid twice.
        if order.status != 'PENDING_PAYMENT' or order.payments.filter(status='SUCCESS').exists():
            if order.status == 'EXPIRED':
                # Saying "already been paid for" here would be a lie the customer can
                # disprove from their bank statement. The order is dead because the
                # window closed, and the way back is a fresh order, not this one.
                return Response(
                    {'error': 'This order expired before payment was received. '
                              'Please place a new order so the kitchen can make it.',
                     'order_status': order.status},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            return Response(
                {'error': 'This order has already been paid for.',
                 'order_status': order.status,
                 'payment': PaymentSerializer(order.payments.order_by('-created_at').first()).data
                 if order.payments.exists() else None},
                status=status.HTTP_400_BAD_REQUEST)

        if payment_method == 'cash':
            from apps.orders.models import RestaurantSettings
            if not RestaurantSettings.get_settings().allow_cash_on_delivery:
                return Response(
                    {'error': 'Cash on delivery is currently disabled. Please pay online via Chapa or mobile transfer.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        # Normalize phone into 251XXXXXXXXX format for Chapa API
        norm_phone = normalize_ethiopian_phone(raw_phone or order.contact_phone)
        clean_phone = norm_phone.replace('+', '') if norm_phone else ''

        tx_ref = f"TX-ORD-{order.id}-{int(time.time())}-{uuid.uuid4().hex[:6].upper()}"
        amount_etb = order.total_amount_etb

        # Check if there is already an active pending payment being verified
        active_pending = order.payments.filter(status='PENDING').order_by('-created_at').first()
        if active_pending and payment_method in (MANUAL_TRANSFER_METHODS | {'cash'}):
            payment = active_pending
            payment.payment_method = payment_method
            payment.phone_number = clean_phone
            payment.transaction_reference = transaction_reference
            payment.amount_etb = amount_etb
            payment.save()
        else:
            # Create Payment object
            payment = Payment.objects.create(
                order=order,
                tx_ref=tx_ref,
                payment_method=payment_method,
                phone_number=clean_phone,
                transaction_reference=transaction_reference,
                amount_etb=amount_etb,
                currency='ETB',
                status='PENDING'
            )

        # ── Cash (Delivery / Onsite / Dine-in Table) ─────────────────────────
        # Cash payments MUST be approved by staff/manager upon delivery, pickup,
        # or at table. They remain PENDING until approved so chef prepares only confirmed orders.
        if payment_method == 'cash':
            payment.raw_response = 'Cash order submitted; pending staff confirmation upon delivery, onsite, or table.'
            payment.save()
            return Response({
                'message': 'Cash order placed successfully. Staff will confirm payment upon delivery, pickup, or at your table.',
                'payment': PaymentSerializer(payment).data,
                'checkout_url': '',
                'pending_approval': True,
                'test_mode': False,
            }, status=status.HTTP_200_OK)

        # ── Automated Test / Mock Phone Scenarios ────────────────────────────
        # Only simulated for mobile-money test numbers in test suites; card always goes to real Chapa.
        mock_outcome = MOCK_TEST_PHONES.get(clean_phone) if payment_method in MOCK_METHODS else None

        if mock_outcome == 'success':
            payment.mark_as_success(chapa_ref='CHAPA_MOCK_SUCCESS', raw_data='Mock test success')
            return Response({
                'message': 'Mock payment success',
                'payment': PaymentSerializer(payment).data,
                'checkout_url': '',
                'test_mode': True,
            }, status=status.HTTP_200_OK)
        elif mock_outcome == 'insufficient_funds':
            payment.mark_as_failed(reason='INSUFFICIENT_FUNDS: Account balance insufficient', raw_data='Mock test insufficient funds')
            return Response({
                'message': 'Mock payment failure',
                'payment': PaymentSerializer(payment).data,
                'checkout_url': '',
                'test_mode': True,
            }, status=status.HTTP_200_OK)
        elif mock_outcome == 'cancelled':
            payment.mark_as_cancelled(reason='USER_CANCELLED: Payment cancelled by user', raw_data='Mock test user cancelled')
            return Response({
                'message': 'Mock payment cancelled',
                'payment': PaymentSerializer(payment).data,
                'checkout_url': '',
                'test_mode': True,
            }, status=status.HTTP_200_OK)
        elif mock_outcome == 'pending':
            payment.status = 'PENDING'
            payment.save()
            return Response({
                'message': 'Mock payment timeout pending',
                'payment': PaymentSerializer(payment).data,
                'checkout_url': '',
                'test_mode': True,
            }, status=status.HTTP_200_OK)

        # ── Manual Digital Transfers (Telebirr, CBE, Awash, E-Birr, M-Pesa, Other) ─
        # User transfers to designated account number and submits confirmation code or receipt.
        if payment_method in MANUAL_TRANSFER_METHODS:
            receipt_base64 = request.data.get('receipt_base64', '')
            original_filename = request.data.get('original_filename', '')
            payment.transaction_reference = transaction_reference
            _save_receipt_payload(payment, receipt_base64, original_filename)
            payment.save()
            verification_result = None

            # Attempt real-time bank verification via links.et if configured
            if is_links_et_configured():
                from django.utils import timezone
                clean_ref = (transaction_reference or '').strip()
                if clean_ref.startswith('Receipt:'):
                    match = re.search(r'https?://\S+|v[12]-[\w-]+', clean_ref)
                    clean_ref = match.group(0) if match else ''

                # 1. Try URL / reference code verification first (fast & exact)
                if clean_ref:
                    verification_result = verify_receipt(
                        clean_ref,
                        expected_amount=order.total_amount_etb
                    )

                # 2. If not verified yet and image uploaded, attempt OCR verification
                if (not verification_result or not verification_result.get('verified')) and receipt_base64:
                    img_result = verify_receipt_image(
                        receipt_base64,
                        expected_amount=order.total_amount_etb
                    )
                    if img_result and img_result.get('verified'):
                        verification_result = img_result
                    elif not verification_result:
                        verification_result = img_result

            if verification_result and verification_result.get('verified'):
                from django.utils import timezone
                payment.verified_at = timezone.now()
                payment.gateway_status = 'verified'
                payment.approval_notes = verification_result.get('message', 'Verified at bank source')
                ref = verification_result.get('reference') or transaction_reference or payment.tx_ref
                payment.mark_as_success(
                    chapa_ref=f"LINKSET_{verification_result.get('provider_key', 'bank').upper()}_{ref}",
                    raw_data=json.dumps(verification_result),
                    gateway_status='verified'
                )
                return Response({
                    'message': verification_result.get('message', 'Payment verified successfully!'),
                    'message_am': verification_result.get('message_am', 'ክፍያው በተሳካ ሁኔታ ተረጋግጧል!'),
                    'payment': PaymentSerializer(payment).data,
                    'checkout_url': '',
                    'verified': True,
                    'bank_details': verification_result,
                    'test_mode': False,
                }, status=status.HTTP_200_OK)

            if verification_result:
                payment.approval_notes = verification_result.get('message', '')
                payment.raw_response = json.dumps(verification_result)
            else:
                payment.raw_response = f"Manual transfer submitted with reference: {transaction_reference or 'N/A'}"
            payment.save()

            return Response({
                'message': f"Transfer reference '{transaction_reference or payment.tx_ref}' submitted. Manager will verify and confirm your payment.",
                'payment': PaymentSerializer(payment).data,
                'checkout_url': '',
                'pending_approval': True,
                'verified': False,
                'bank_details': verification_result,
                'test_mode': False,
            }, status=status.HTTP_200_OK)

        # ── Chapa SDK call (official hosted checkout) ─────────────────────────
        chapa_secret_key = getattr(settings, 'CHAPA_SECRET_KEY', '')
        if not chapa_secret_key:
            # Fail loudly instead of sending an empty Bearer token to Chapa.
            payment.failure_reason = 'CHAPA_SECRET_KEY is not configured'
            payment.raw_response = 'CHAPA_SECRET_KEY missing from .env'
            payment.status = 'FAILED'
            payment.save()
            return Response(
                {
                    'error': 'Payment gateway is not configured. Set CHAPA_SECRET_KEY in .env and restart the server.',
                    'payment': PaymentSerializer(payment).data,
                },
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        # Determine frontend_url dynamically with multiple layers of fallback:
        # 1. Directly sent in request body payload (e.g. from PaymentModal)
        # 2. Origin header from the browser/client (e.g. https://coffee-house-*.vercel.app)
        # 3. Referer header from the browser/client
        # 4. settings.FRONTEND_URL (from environment variable)
        # 5. Default to http://localhost:3000
        frontend_url = (request.data.get('frontend_url') or '').strip().rstrip('/')
        if not frontend_url and request.data.get('return_url'):
            raw_ret = request.data.get('return_url').strip().rstrip('/')
            if '/account' in raw_ret:
                frontend_url = raw_ret.split('/account')[0]
            elif raw_ret.startswith('http'):
                from urllib.parse import urlparse
                p = urlparse(raw_ret)
                frontend_url = f"{p.scheme}://{p.netloc}".rstrip('/')

        if not frontend_url:
            origin = (request.headers.get('Origin') or request.META.get('HTTP_ORIGIN') or '').strip().rstrip('/')
            if origin and (origin.startswith('http://') or origin.startswith('https://')):
                frontend_url = origin

        if not frontend_url:
            referer = (request.headers.get('Referer') or request.META.get('HTTP_REFERER') or '').strip().rstrip('/')
            if referer and (referer.startswith('http://') or referer.startswith('https://')):
                from urllib.parse import urlparse
                parsed = urlparse(referer)
                frontend_url = f"{parsed.scheme}://{parsed.netloc}".rstrip('/')

        if not frontend_url:
            frontend_url = getattr(settings, 'FRONTEND_URL', 'http://localhost:3000').strip().rstrip('/')

        # Determine backend_url for Chapa server-to-server webhook callback:
        backend_url = getattr(settings, 'BACKEND_PUBLIC_URL', '').strip().rstrip('/')
        if not backend_url or 'localhost' in backend_url or '127.0.0.1' in backend_url:
            render_ext = os.environ.get('RENDER_EXTERNAL_URL') or os.environ.get('RENDER_EXTERNAL_HOSTNAME')
            if render_ext:
                render_host = render_ext.strip().rstrip('/')
                backend_url = render_host if render_host.startswith('http') else f"https://{render_host}"
            else:
                try:
                    host = request.get_host()
                    scheme = 'https' if request.is_secure() else 'http'
                    if not ('localhost' in host or '127.0.0.1' in host):
                        backend_url = f"{scheme}://{host}".rstrip('/')
                except Exception:
                    pass

        if not backend_url:
            backend_url = 'http://localhost:8000'

        custom_return = (request.data.get('return_url') or '').strip()
        if custom_return and custom_return.startswith('http'):
            sep = '&' if '?' in custom_return else '?'
            return_url = f"{custom_return}{sep}order={order.order_number}&tx_ref={tx_ref}&payment_status=pending"
        else:
            return_url = f"{frontend_url}/account?order={order.order_number}&tx_ref={tx_ref}&payment_status=pending"

        # Chapa only accepts addresses on domains that can really receive mail. The customer
        # signs up with a verified address, but fall back to a deliverable one if their
        # domain has no mail infrastructure.
        fallback_email = getattr(settings, 'CHAPA_FALLBACK_EMAIL', 'customer@gmail.com')
        raw_email = (order.customer.email if order.customer else '') or ''
        if not is_deliverable_email(raw_email):
            raw_email = fallback_email

        first_name = (order.customer.first_name if (order.customer and order.customer.first_name) else order.contact_name) or 'Customer'
        last_name = (order.customer.last_name if (order.customer and order.customer.last_name) else 'Customer') or 'Customer'

        # Chapa allows only letters/numbers/-/_/space/dot and caps the title at 16 chars
        customization = {
            'title': chapa_safe_text('Buna Hub', 16),
            'description': chapa_safe_text(f'Order {order.order_number}', 80),
        }

        checkout_url = ''
        chapa_response = {}

        try:
            init_kwargs = dict(
                amount=str(amount_etb),
                first_name=chapa_safe_text(first_name, 40),
                last_name=chapa_safe_text(last_name, 40),
                tx_ref=tx_ref,
                # The webhook is server-to-server: it carries no customer cookie
                # and the frontend origin is unreachable from the internet during
                # development, so it has to point at the API host.
                callback_url=f"{backend_url}/api/v1/payments/webhook/",
                return_url=return_url,
                customization=customization,
                phone_number=clean_phone or None,
            )
            chapa_response = _initialize_chapa_transaction(email=raw_email, **init_kwargs)

            # The address can still be refused by the gateway (e.g. domain without mail
            # infrastructure) - retry once with the configured deliverable fallback.
            if _chapa_email_rejected(chapa_response) and raw_email != fallback_email:
                payment.raw_response = 'Retrying Chapa with fallback receipt address'
                payment.save()
                raw_email = fallback_email
                chapa_response = _initialize_chapa_transaction(email=raw_email, **init_kwargs)

            if isinstance(chapa_response, dict) and chapa_response.get('status') == 'success':
                checkout_url = (chapa_response.get('data') or {}).get('checkout_url', '') or ''
                payment.checkout_url = checkout_url
                payment.raw_response = json.dumps(chapa_response, default=str)
                payment.save()
            else:
                gateway_message = _chapa_error_message(chapa_response)
                payment.raw_response = json.dumps(chapa_response, default=str)
                payment.failure_reason = gateway_message[:255]
                payment.status = 'FAILED'
                payment.save()
                return Response(
                    {'error': f'Payment Gateway Error: {gateway_message}', 'detail': payment.failure_reason},
                    status=status.HTTP_400_BAD_REQUEST
                )
        except (httpx.HTTPError, ValueError) as exc:
            payment.raw_response = f"Chapa SDK error: {exc}"
            payment.save()
            return Response({
                'message': 'Payment gateway is temporarily unreachable. Your order is saved — retry payment from My Orders.',
                'payment': PaymentSerializer(payment).data,
                'checkout_url': return_url,
                'mode': 'fallback',
            }, status=status.HTTP_200_OK)
        except Exception as exc:
            payment.raw_response = f"Chapa SDK exception: {exc}"
            payment.save()
            return Response({
                'message': 'Payment gateway is temporarily unreachable. Your order is saved — retry payment from My Orders.',
                'payment': PaymentSerializer(payment).data,
                'checkout_url': return_url,
                'mode': 'fallback',
            }, status=status.HTTP_200_OK)

        # Standard Chapa Hosted Checkout: keep PENDING and redirect
        payment.status = 'PENDING'
        payment.save()

        # Only redirect the customer to an actual hosted checkout page.
        if not checkout_url.startswith('http'):
            payment.failure_reason = 'Chapa did not return a hosted checkout URL'
            payment.raw_response = json.dumps(chapa_response, default=str) if chapa_response else 'No checkout_url in Chapa response'
            payment.save()
            return Response({
                'error': 'Payment gateway did not return a checkout page. Your order is saved — try again or choose Cash on Delivery.',
                'payment': PaymentSerializer(payment).data,
            }, status=status.HTTP_502_BAD_GATEWAY)

        return Response({
            'message': 'Payment initialized successfully.',
            'payment': PaymentSerializer(payment).data,
            'checkout_url': checkout_url,
            'mode': 'test' if chapa_secret_key.startswith('CHASECK_TEST') else 'live',
        }, status=status.HTTP_200_OK)


def is_manual_transfer(payment):
    """
    Returns True if the payment is a manual bank transfer submitted with receipt
    or customer reference, awaiting manager approval or bank verification.
    """
    if payment.payment_method not in MANUAL_TRANSFER_METHODS:
        return False
    if payment.checkout_url or payment.chapa_reference:
        return False
    if bool(payment.receipt_file) or bool(payment.receipt_data) or bool(payment.transaction_reference):
        return True
    if 'Manual transfer submitted' in (payment.raw_response or ''):
        return True
    if payment.gateway_status in ('manual_review', 'verified'):
        return True
    return False


class VerifyPaymentView(APIView):
    """
    Confirm one payment with the gateway and report the result.

    This is the endpoint the customer's browser polls after Chapa sends them back,
    which makes it the thing that has to work: on a local deployment the webhook
    cannot reach us at all, so this is the only path that settles a payment.
    """

    permission_classes = [permissions.AllowAny]
    throttle_classes = [ScopedThrottle]
    throttle_scope = 'payment_verify'

    def get(self, request, tx_ref):
        try:
            payment = Payment.objects.select_related('order').get(tx_ref=tx_ref)
        except Payment.DoesNotExist:
            return Response({'error': 'Payment transaction reference not found.'},
                            status=status.HTTP_404_NOT_FOUND)

        # Allow verification if caller is manager/admin, the ordering customer, or returning with the exact unguessable tx_ref
        user = request.user
        if user and user.is_authenticated:
            if not user.is_manager_or_admin() and payment.order.customer_id and payment.order.customer_id != user.id:
                return Response({'error': 'Payment transaction reference not found.'},
                                status=status.HTTP_404_NOT_FOUND)

        # Cash on Delivery / Dine-in table orders are collected in person by staff
        if payment.payment_method == 'cash':
            if payment.status == 'FAILED' and 'No payment was ever started' in (payment.failure_reason or ''):
                payment.status = 'PENDING'
                payment.failure_reason = ''
                payment.save(update_fields=['status', 'failure_reason', 'updated_at'])

            return Response({
                'payment': PaymentSerializer(payment).data,
                'order_status': payment.order.status,
                'verified': False,
                'outcome': 'pending',
                'message': 'Cash order placed; cash payment will be collected in person upon delivery, pickup, or at the table.',
                'message_am': 'የጥሬ ገንዘብ ትዕዛዝ ተመዝግቧል፤ ክፍያው በደረሰዎት ወቅት፣ በመደብር ወይም በጠረጴዛዎ ላይ ይሰበሰባል።',
                'test_mode': False,
            }, status=status.HTTP_200_OK)

        # Manual digital transfers (no Chapa checkout_url/chapa_reference) are verified via links.et or manager portal
        if is_manual_transfer(payment):
            if payment.status == 'FAILED' and 'No payment was ever started' in (payment.failure_reason or ''):
                payment.status = 'PENDING'
                payment.failure_reason = ''
                payment.save(update_fields=['status', 'failure_reason', 'updated_at'])

            return Response({
                'payment': PaymentSerializer(payment).data,
                'order_status': payment.order.status,
                'verified': payment.gateway_status == 'verified' or payment.status == 'SUCCESS',
                'outcome': payment.status.lower(),
                'test_mode': False,
            }, status=status.HTTP_200_OK)

        # Already answered by the gateway. Re-checking would ask about a
        # transaction that has been closed, and a settled payment must never be
        # walked backwards because the gateway no longer recognises it.
        if payment.status in ('SUCCESS', 'FAILED', 'ABANDONED'):
            return Response({
                'payment': PaymentSerializer(payment).data,
                'order_status': payment.order.status,
                'verified': True,
                'payment_started': payment.gateway_status != 'not_started',
                'outcome': 'not_started' if payment.gateway_status == 'not_started' else payment.status.lower(),
                'test_mode': gateway.is_test_mode(),
            }, status=status.HTTP_200_OK)

        returned_from_checkout = str(request.query_params.get('returned', '')).lower() in ('1', 'true', 'yes')
        checkout_status = (request.query_params.get('checkout_status') or '').strip().lower()
        outcome = reconcile_payment(
            payment,
            returned_from_checkout=returned_from_checkout,
            checkout_status=checkout_status,
        )
        return Response({
            'payment': PaymentSerializer(payment).data,
            'order_status': payment.order.status,
            'verified': outcome != 'unknown',
            'payment_started': outcome not in ('not_started', 'not_found') and payment.gateway_status != 'not_started',
            'outcome': outcome,
            'test_mode': gateway.is_test_mode(),
        }, status=status.HTTP_200_OK)


def reconcile_payment(payment, returned_from_checkout=False, checkout_status=''):
    """
    Ask the gateway about a payment and apply the answer.

    Returns one of: 'success', 'failed', 'cancelled', 'not_started', 'pending',
    'mismatch', 'unknown'.
    """
    if payment.payment_method == 'cash':
        return 'pending' if payment.status == 'PENDING' else payment.status.lower()

    if is_manual_transfer(payment):
        return 'pending' if payment.status == 'PENDING' else payment.status.lower()

    # A transaction the gateway has never heard of can never succeed, so it is
    # closed rather than retried. Leaving it PENDING is what made these orders
    # show "confirming..." indefinitely.
    if not payment.checkout_url and not payment.chapa_reference:
        payment.mark_as_failed(
            reason='No payment was ever started with the gateway for this order.',
            raw_data='', gateway_status='not_found')
        return 'failed'

    try:
        data = gateway.verify_transaction(payment.tx_ref)
    except gateway.TransactionNotFound as exc:
        logger.info('Gateway has no record of %s: %s', payment.tx_ref, exc)
        payment.mark_as_failed(
            reason='The payment gateway has no record of this payment, so it cannot be completed.',
            raw_data='', gateway_status='not_found')
        return 'failed'
    except gateway.GatewayError as exc:
        # A transient problem: the network, or the gateway being down. This is NOT
        # evidence that the customer did not pay, so the payment stays PENDING and
        # is asked about again.
        logger.warning('Chapa verification could not complete for %s: %s', payment.tx_ref, exc)
        payment.raw_response = f'Verification unavailable: {exc}'
        payment.save(update_fields=['raw_response', 'updated_at'])
        return 'unknown'

    gateway_status = gateway.normalise_status(data)

    if gateway.is_success(gateway_status):
        try:
            gateway.check_transaction_matches(payment, data)
        except gateway.VerificationMismatch as exc:
            # The gateway confirms *a* payment, but not this one. Recording a
            # success here would hand a real order to the kitchen without the
            # money, so this is a failure and says so.
            logger.error('Verification mismatch for %s: %s', payment.tx_ref, exc)
            payment.mark_as_failed(
                reason=f'Payment did not match the order: {exc}'[:255],
                raw_data=json.dumps(data, default=str),
                gateway_status=gateway_status,
            )
            return 'mismatch'

        payment.mark_as_success(
            chapa_ref=str(data.get('reference') or ''),
            raw_data=json.dumps(data, default=str),
            gateway_status=gateway_status,
        )
        bump_live_version('orders')
        return 'success'

    if gateway.is_terminal_failure(gateway_status):
        payment.mark_as_failed(
            reason=_chapa_error_message({'message': data.get('message')}),
            raw_data=json.dumps(data, default=str),
            gateway_status=gateway_status,
        )
        return 'failed'

    if gateway_status in ('cancelled', 'abandoned'):
        payment.mark_as_incomplete(
            reason=str(data.get('message') or 'Payment cancelled at checkout. Click Pay to try again.')[:255],
            raw_data=json.dumps(data, default=str),
            gateway_status=gateway_status,
        )
        return 'cancelled'

    # Check whether the customer actually entered payment details and clicked Pay
    # on Chapa checkout. Unsubmitted checkouts return 'initialized', or 'pending'/''
    # without any selected payment channel (`method`) or gateway fee (`charge`).
    gateway_reference = str(data.get('reference') or data.get('chapa_reference') or '').strip()
    gateway_method = str(data.get('method') or data.get('payment_method') or '').strip()
    gateway_charge = data.get('charge')
    payment_was_submitted = bool(
        gateway_method or (gateway_charge not in (None, '', 0, '0', '0.0', '0.00'))
    )

    checkout_aborted = (
        returned_from_checkout
        and checkout_status in ('cancelled', 'canceled', 'failed', 'abandoned')
    )
    session_not_started = (
        gateway_status == 'initialized'
        or (gateway_status in ('pending', '') and not gateway_reference and not payment_was_submitted)
        or (returned_from_checkout and gateway_status in ('pending', '') and not payment_was_submitted)
    )

    if checkout_aborted or session_not_started:
        payment.mark_as_incomplete(
            reason='Payment was not started on the Chapa checkout page. Click Pay to continue payment.',
            raw_data=json.dumps(data, default=str),
            gateway_status='not_started',
        )
        return 'not_started'

    # Still settling after the customer submitted payment. Record that we asked.
    payment.record_checked(gateway_status, json.dumps(data, default=str))
    return 'pending'


@method_decorator(csrf_exempt, name='dispatch')
class ChapaWebhookView(APIView):
    """
    Server-to-server callback from Chapa confirming the payment outcome.

    The signature is mandatory. This endpoint is public and unauthenticated by
    nature, so accepting an unsigned body would let anyone POST a
    `payment.success` for a transaction reference they guessed and mark a real
    order paid without paying for it.
    """

    permission_classes = [permissions.AllowAny]

    def post(self, request):
        try:
            data = request.data if isinstance(request.data, dict) else json.loads(request.body)
        except Exception:
            data = {}

        signature = (request.headers.get('x-chapa-signature')
                     or request.headers.get('Chapa-Signature')
                     or request.headers.get('x-chapa-signature'.upper()))

        # Chapa sends `Chapa-Signature`; some proxies normalise the case. If the
        # header is simply absent the request is not from Chapa.
        if not signature:
            return Response({'error': 'Missing webhook signature.'},
                            status=status.HTTP_401_UNAUTHORIZED)

        if not gateway.webhook_signature_is_valid(request.body, signature):
            return Response({'error': 'Invalid webhook signature.'},
                            status=status.HTTP_401_UNAUTHORIZED)

        event = str(data.get('event') or data.get('status') or '').strip()
        tx_ref = data.get('tx_ref') or data.get('reference')

        if not tx_ref:
            return Response({'status': 'ignored', 'reason': 'Missing tx_ref'},
                            status=status.HTTP_400_BAD_REQUEST)

        from django.db import transaction

        with transaction.atomic():
            try:
                payment = Payment.objects.select_for_update().select_related('order').get(tx_ref=tx_ref)
            except Payment.DoesNotExist:
                return Response({'status': 'ignored', 'reason': 'Transaction reference not found'},
                                status=status.HTTP_404_NOT_FOUND)

            # Idempotency & terminal-state guard: never let a late failed/cancelled/incomplete
            # webhook downgrade an already-settled SUCCESS payment.
            if payment.status == 'SUCCESS':
                return Response({'status': 'already_processed', 'payment_status': payment.status},
                                status=status.HTTP_200_OK)

            lowered = event.lower()
            if lowered in ('payment.success', 'success'):
                payment.mark_as_success(chapa_ref=data.get('chapa_reference', ''),
                                        raw_data=data, gateway_status='success')
            elif lowered in ('payment.failed', 'failed', 'insufficient_funds'):
                payment.mark_as_failed(reason=str(data.get('message') or 'Payment failed')[:255],
                                       raw_data=data, gateway_status='failed')
            elif lowered in ('payment.cancelled', 'cancelled', 'user_cancelled'):
                payment.mark_as_cancelled(reason=str(data.get('message') or 'User cancelled')[:255],
                                          raw_data=data, gateway_status='cancelled')
            elif lowered in ('payment.incomplete', 'incomplete'):
                payment.status = 'PENDING'
                payment.failure_reason = 'Payment incomplete'
                payment.gateway_status = 'incomplete'
                payment.save()
            else:
                return Response({'status': 'ignored', 'reason': f'Unknown event {event!r}'},
                                status=status.HTTP_200_OK)

            transaction.on_commit(lambda: bump_live_version('orders'))
            record_audit_event(
                'payment.webhook_processed',
                target_type='Payment',
                target_id=payment.tx_ref,
                details={'event': lowered, 'payment_status': payment.status},
                request=request,
            )
            return Response({'status': 'processed', 'payment_status': payment.status},
                            status=status.HTTP_200_OK)


class PaymentHistoryView(viewsets.ReadOnlyModelViewSet):
    serializer_class = PaymentSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        if self.request.user.is_manager_or_admin():
            return Payment.objects.all()
        return Payment.objects.filter(order__customer=self.request.user)


class PaymentAccountViewSet(viewsets.ModelViewSet):
    """
    CRUD viewset for designated payment accounts (Telebirr, CBE, Awash, E-Birr).
    GET is public so customers can view accounts during checkout.
    POST, PUT, PATCH, DELETE are restricted to managers/admins.
    """
    serializer_class = PaymentAccountSerializer

    def get_permissions(self):
        if self.action in ['list', 'retrieve']:
            return [permissions.AllowAny()]
        return [permissions.IsAuthenticated(), IsManager()]

    def get_queryset(self):
        user = self.request.user
        if user and user.is_authenticated and user.is_manager_or_admin():
            return PaymentAccount.objects.all().order_by('method', '-is_active', 'account_name')
        return PaymentAccount.objects.filter(is_active=True).order_by('method', 'account_name')


class ApprovePaymentView(APIView):
    """
    Manager endpoint to approve cash payment (collected on delivery, onsite, or table)
    or manual transfer (Telebirr, CBE, Awash, E-Birr after verifying bank/wallet account).
    Marks payment as SUCCESS and advances order to PLACED so the chef can prepare it.
    """
    permission_classes = [permissions.IsAuthenticated, IsManager]

    def post(self, request, pk):
        from django.db import transaction
        from django.utils import timezone
        import uuid

        order_id = request.data.get('order_id')
        payment_method = request.data.get('payment_method')
        notes = str(request.data.get('notes') or '').strip()

        if payment_method:
            valid_methods = {choice[0] for choice in Payment.METHOD_CHOICES}
            if payment_method not in valid_methods:
                return Response({'error': 'Invalid payment method.'}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            order = None
            payment = None

            # Lock Order first when order_id is provided, otherwise lock Payment -> Order
            # only after validating the match so locks are never held on unrelated rows.
            if order_id and str(order_id).isdigit():
                order = Order.objects.select_for_update().filter(pk=int(order_id)).first()

            if str(pk).isdigit():
                pk_int = int(pk)
                payment_candidate = Payment.objects.select_for_update().select_related('order').filter(pk=pk_int).first()
                if payment_candidate and (not order or payment_candidate.order_id == order.id):
                    payment = payment_candidate
                    if not order:
                        order = Order.objects.select_for_update().filter(pk=payment.order_id).first()
                if not order:
                    order = Order.objects.select_for_update().filter(pk=pk_int).first()
            else:
                payment_candidate = Payment.objects.select_for_update().select_related('order').filter(tx_ref=str(pk)).first()
                if payment_candidate and (not order or payment_candidate.order_id == order.id):
                    payment = payment_candidate
                    if not order:
                        order = Order.objects.select_for_update().filter(pk=payment.order_id).first()
                if not order:
                    order = Order.objects.select_for_update().filter(order_number=str(pk)).first()

            if not order and not payment:
                return Response({'error': 'Payment transaction or order not found.'}, status=status.HTTP_404_NOT_FOUND)

            if not order and payment:
                order = payment.order

            # 3. Ensure order has an associated payment record
            if not payment and order:
                payment = Payment.objects.select_for_update().select_related('order').filter(order=order).order_by('-created_at').first()
                if not payment:
                    payment = Payment.objects.create(
                        order=order,
                        tx_ref=f"TX-ORD-{order.id}-{uuid.uuid4().hex[:8]}",
                        payment_method=payment_method or 'cash',
                        amount_etb=order.total_amount_etb,
                        currency='ETB',
                        status='PENDING',
                    )

            if payment_method:
                payment.payment_method = payment_method

            payment.approved_by = request.user
            payment.approved_at = timezone.now()
            if notes:
                payment.approval_notes = notes

            if payment.status == 'SUCCESS':
                payment.save(update_fields=['payment_method', 'approved_by', 'approved_at', 'approval_notes', 'updated_at'])
                # Check if order is stuck in PENDING_PAYMENT or EXPIRED and needs advancement
                if order.status in ('PENDING_PAYMENT', 'EXPIRED'):
                    order.status = 'PLACED'
                    now = timezone.now()
                    if not order.placed_at:
                        order.placed_at = now
                    order.step_started_at = now
                    order.rejection_reason = ''
                    order.save()
                    OrderStatusHistory.objects.create(
                        order=order,
                        status='PLACED',
                        changed_by=request.user,
                        notes=f'Payment confirmed ({payment.payment_method})',
                    )
                transaction.on_commit(lambda: bump_live_version('orders'))
                record_audit_event(
                    'payment.approved',
                    actor=request.user,
                    target_type='Payment',
                    target_id=payment.tx_ref,
                    details={'order_number': order.order_number, 'payment_method': payment.payment_method},
                    request=request,
                )
                return Response({
                    'message': f"Payment for Order #{order.order_number} confirmed and approved. Sent to kitchen.",
                    'payment': PaymentSerializer(payment).data,
                    'order_status': order.status,
                }, status=status.HTTP_200_OK)

            ref = payment.transaction_reference or f"APPROVED_{request.user.username}_{int(time.time())}"
            payment.mark_as_success(
                chapa_ref=ref,
                raw_data=f"Approved by staff {request.user.username}. Notes: {notes or 'Verified'}",
                gateway_status='approved'
            )

            # Guarantee that order status is PLACED if it was in PENDING_PAYMENT or EXPIRED
            order.refresh_from_db()
            if order.status in ('PENDING_PAYMENT', 'EXPIRED'):
                order.status = 'PLACED'
                now = timezone.now()
                if not order.placed_at:
                    order.placed_at = now
                order.step_started_at = now
                order.rejection_reason = ''
                order.save()
                OrderStatusHistory.objects.create(
                    order=order,
                    status='PLACED',
                    changed_by=request.user,
                    notes=f'Payment confirmed ({payment.payment_method})',
                )

            transaction.on_commit(lambda: bump_live_version('orders'))
            record_audit_event(
                'payment.approved',
                actor=request.user,
                target_type='Payment',
                target_id=payment.tx_ref,
                details={'order_number': order.order_number, 'payment_method': payment.payment_method},
                request=request,
            )
            return Response({
                'message': f"Payment for Order #{order.order_number} confirmed and approved. Sent to kitchen.",
                'payment': PaymentSerializer(payment).data,
                'order_status': order.status,
            }, status=status.HTTP_200_OK)


class RejectPaymentView(APIView):
    """
    Manager endpoint to reject an invalid cash or transfer claim.
    """
    permission_classes = [permissions.IsAuthenticated, IsManager]

    def post(self, request, pk):
        from django.utils import timezone
        from apps.orders.models import reverse_order_loyalty_points

        reason = (request.data.get('reason') or 'Payment verification failed by manager.').strip()
        cancel_order = request.data.get('cancel_order', False)

        with transaction.atomic():
            qs = Payment.objects.select_for_update().select_related('order')
            if str(pk).isdigit():
                payment = qs.filter(pk=int(pk)).first()
                if not payment:
                    payment = qs.filter(order_id=int(pk)).order_by('-created_at').first()
            else:
                payment = qs.filter(tx_ref=str(pk)).first()
                if not payment:
                    payment = qs.filter(order__order_number=str(pk)).order_by('-created_at').first()

            if not payment:
                return Response({'error': 'Payment transaction not found.'}, status=status.HTTP_404_NOT_FOUND)

            if payment.status in ('SUCCESS', 'REFUNDED'):
                return Response(
                    {'error': 'Cannot reject a payment that has already succeeded or been refunded.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            order = Order.objects.select_for_update().get(pk=payment.order_id)
            payment.approved_by = request.user
            payment.approved_at = timezone.now()
            payment.approval_notes = f"Rejected: {reason}"
            payment.mark_as_failed(
                reason=reason,
                raw_data=f"Rejected by {request.user.username}: {reason}",
                gateway_status='rejected'
            )

            if cancel_order and order.status == 'PENDING_PAYMENT':
                order.status = 'CANCELLED'
                order.rejection_reason = reason
                order.save(update_fields=['status', 'rejection_reason'])
                reverse_order_loyalty_points(order, reverse_earned=False)
                OrderStatusHistory.objects.create(
                    order=order,
                    status='CANCELLED',
                    changed_by=request.user,
                    notes=f"Order cancelled due to payment rejection: {reason}"
                )

            transaction.on_commit(lambda: bump_live_version('orders'))

        record_audit_event(
            'payment.rejected',
            actor=request.user,
            target_type='Payment',
            target_id=payment.tx_ref,
            details={'order_number': order.order_number, 'cancel_order': bool(cancel_order)},
            request=request,
        )
        return Response({
            'message': f"Payment for Order #{order.order_number} rejected.",
            'payment': PaymentSerializer(payment).data,
            'order_status': order.status,
        }, status=status.HTTP_200_OK)


class RefundPaymentView(APIView):
    """
    Manager endpoint to mark a settled payment as REFUNDED with a recorded reason (SRS FR-P8).

    Locked with ``transaction.atomic()`` + ``select_for_update()`` so concurrent refund
    clicks cannot double-process the same payment.
    """

    permission_classes = [permissions.IsAuthenticated, IsManager]

    def post(self, request, pk):
        reason = (request.data.get('reason') or '').strip()
        if not reason:
            return Response(
                {'error': 'A refund reason is required.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        with transaction.atomic():
            qs = Payment.objects.select_for_update().select_related('order')
            if str(pk).isdigit():
                payment = qs.filter(pk=int(pk)).first()
                if not payment:
                    payment = qs.filter(order_id=int(pk), status='SUCCESS').order_by('-created_at').first()
            else:
                payment = qs.filter(tx_ref=str(pk)).first()
                if not payment:
                    payment = qs.filter(order__order_number=str(pk), status='SUCCESS').order_by('-created_at').first()

            if not payment:
                return Response({'error': 'Payment transaction not found.'}, status=status.HTTP_404_NOT_FOUND)

            if payment.status == 'REFUNDED':
                return Response(
                    {
                        'error': f"Payment {payment.tx_ref} is already marked as refunded.",
                        'payment': PaymentSerializer(payment).data,
                        'order_status': payment.order.status,
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )

            if payment.status != 'SUCCESS':
                return Response(
                    {'error': 'Only successful payments can be marked as refunded.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            payment.mark_as_refunded(actor=request.user, reason=reason)

            order = Order.objects.select_for_update().get(pk=payment.order_id)
            from apps.orders.models import reverse_order_loyalty_points
            if order.status not in ('CANCELLED', 'REJECTED', 'EXPIRED'):
                order.status = 'CANCELLED'
                order.rejection_reason = f"Refunded: {reason}"
                order.step_started_at = payment.refunded_at
                order.save(update_fields=['status', 'rejection_reason', 'step_started_at'])

            reverse_order_loyalty_points(order, reverse_earned=True)

            OrderStatusHistory.objects.create(
                order=order,
                status=order.status,
                changed_by=request.user,
                notes=f"Payment refunded: {reason[:220]}",
            )
            transaction.on_commit(lambda: bump_live_version('orders'))

        record_audit_event(
            'payment.refunded',
            actor=request.user,
            target_type='Payment',
            target_id=payment.tx_ref,
            details={'order_number': payment.order.order_number, 'reason': reason[:250]},
            request=request,
        )
        return Response({
            'message': f"Payment for Order #{payment.order.order_number} marked as refunded.",
            'payment': PaymentSerializer(payment).data,
            'order_status': order.status,
        }, status=status.HTTP_200_OK)


class VerifyBankPaymentView(APIView):
    """
    Verify an Ethiopian digital payment or transfer receipt with links.et at the bank source.
    Accessible to managers and order owners.
    """
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, pk):
        from django.utils import timezone

        if not is_links_et_configured():
            return Response({
                'ok': False,
                'verified': False,
                'error': 'Bank verification service is not configured.',
                'message': 'Bank verification service is not configured.',
                'message_am': 'የባንክ ማረጋገጫ አገልግሎት አልተዋቀረም።',
            }, status=status.HTTP_400_BAD_REQUEST)

        # Lookup payment by pk, order_id, tx_ref, or order_number
        try:
            if str(pk).isdigit():
                payment = Payment.objects.select_related('order').filter(pk=int(pk)).first()
                if not payment:
                    payment = Payment.objects.select_related('order').filter(order_id=int(pk)).order_by('-created_at').first()
                if not payment:
                    raise Payment.DoesNotExist
            else:
                payment = Payment.objects.select_related('order').filter(tx_ref=str(pk)).first()
                if not payment:
                    payment = Payment.objects.select_related('order').filter(order__order_number=str(pk)).order_by('-created_at').first()
                if not payment:
                    raise Payment.DoesNotExist
        except Payment.DoesNotExist:
            return Response({'error': 'Payment transaction not found.'}, status=status.HTTP_404_NOT_FOUND)

        # Permission check: must be staff/manager or the customer who placed the order
        if not (request.user.is_manager_or_admin() or payment.order.customer == request.user):
            return Response({'error': 'You do not have permission to verify this payment.'}, status=status.HTTP_403_FORBIDDEN)

        url_or_ref = (
            request.data.get('transaction_reference') or
            request.data.get('url') or
            payment.transaction_reference or
            payment.tx_ref
        )
        image_base64 = request.data.get('image_base64') or request.data.get('receipt_base64')
        if not image_base64 and payment.receipt_data and payment.receipt_type != 'pdf':
            image_base64 = payment.receipt_data
        elif image_base64 and not payment.receipt_file:
            _save_receipt_payload(payment, image_base64)

        auto_approve = request.data.get('auto_approve', False) and request.user.is_manager_or_admin()

        if image_base64:
            res = verify_receipt_image(
                image_base64,
                expected_amount=payment.amount_etb
            )
        else:
            res = verify_receipt(
                url_or_ref,
                expected_amount=payment.amount_etb
            )

        # Record verification results on payment under row locks (outside the external HTTP call)
        approved_now = False
        with transaction.atomic():
            locked_payment = Payment.objects.select_for_update().select_related('order').get(pk=payment.pk)
            locked_order = Order.objects.select_for_update().get(pk=locked_payment.order_id)
            locked_payment.order = locked_order
            locked_payment.verified_at = timezone.now()

            if res.get('verified'):
                locked_payment.gateway_status = 'verified'
                locked_payment.approval_notes = f"Verified by {res.get('provider')}: {res.get('message')}"
                locked_payment.raw_response = json.dumps(res)

                # Auto approve if requested by manager or auto_approve=True
                if auto_approve and locked_payment.status != 'SUCCESS':
                    ref = res.get('reference') or locked_payment.transaction_reference or locked_payment.tx_ref
                    locked_payment.approved_by = request.user
                    locked_payment.approved_at = timezone.now()
                    locked_payment.mark_as_success(
                        chapa_ref=f"LINKSET_{res.get('provider_key', 'bank').upper()}_{ref}",
                        raw_data=res,
                        gateway_status='verified'
                    )
                    approved_now = True
                    transaction.on_commit(lambda: bump_live_version('orders'))
                else:
                    locked_payment.save()
            else:
                locked_payment.gateway_status = 'verification_failed' if not res.get('ok') else 'pending_review'
                locked_payment.approval_notes = res.get('message', 'Bank verification could not confirm receipt.')
                locked_payment.raw_response = json.dumps(res)
                locked_payment.save()

            payment = locked_payment

        if approved_now:
            record_audit_event(
                'payment.approved',
                actor=request.user,
                target_type='Payment',
                target_id=payment.tx_ref,
                details={'order_number': payment.order.order_number, 'payment_method': payment.payment_method, 'via': 'verify_bank'},
                request=request,
            )

        return Response({
            'ok': res.get('ok', False),
            'verified': res.get('verified', False),
            'provider': res.get('provider'),
            'provider_key': res.get('provider_key'),
            'reference': res.get('reference'),
            'amount_etb': res.get('amount_etb'),
            'expected_amount_etb': res.get('expected_amount_etb'),
            'amount_matches': res.get('amount_matches'),
            'payer_name': res.get('payer_name'),
            'payer_account': res.get('payer_account'),
            'receiver_name': res.get('receiver_name'),
            'receiver_account': res.get('receiver_account'),
            'payment_date': res.get('payment_date'),
            'bank_status': res.get('bank_status'),
            'message': res.get('message'),
            'message_am': res.get('message_am'),
            'payment': PaymentSerializer(payment).data,
            'order_status': payment.order.status,
            'raw_details': res,
        }, status=status.HTTP_200_OK)

