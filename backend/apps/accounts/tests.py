from decimal import Decimal
from django.test import TestCase, override_settings
from django.contrib.auth import get_user_model
from rest_framework.test import APIClient
from rest_framework import status
from apps.accounts.models import Address

User = get_user_model()

#: Signup deliberately rejects undeliverable domains, so the fixtures use a real-looking
#: address and MX lookups are switched off (CI runs offline and example.com is banned).
TEST_EMAIL = 'testcustomer@coffeereceipts.com'
TEST_EMAIL_ALT = 'testcustomer2@coffeereceipts.com'
EXISTING_EMAIL = 'existinguser@coffeereceipts.com'


@override_settings(REQUIRE_EMAIL_MX=False)
class AuthAndProfileAPITests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.user_data = {
            'username': 'testcustomer',
            'email': TEST_EMAIL,
            'phone': '+251911223344',
            'password': 'Password123!',
            'first_name': 'Test',
            'last_name': 'Customer'
        }
        self.user = User.objects.create_user(
            username='existinguser',
            email=EXISTING_EMAIL,
            phone='0911000000',
            password='Password123!',
            role='CUSTOMER'
        )

    def test_register_requires_otp_verification_before_signin(self):
        res = self.client.post('/api/v1/auth/register/', self.user_data)
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        self.assertTrue(res.data.get('otp_required'))
        self.assertNotIn('access_token', res.cookies)
        self.assertNotIn('refresh_token', res.cookies)
        self.assertFalse(User.objects.filter(email=TEST_EMAIL).exists())

        otp_code = res.data.get('debug_otp')
        self.assertTrue(otp_code and len(otp_code) == 6 and otp_code.isdigit())

        # Unverified user cannot log in yet
        pre_login = self.client.post('/api/v1/auth/login/', {
            'email': TEST_EMAIL,
            'password': 'Password123!',
        })
        self.assertEqual(pre_login.status_code, status.HTTP_401_UNAUTHORIZED)

        # Wrong OTP fails
        bad_verify = self.client.post('/api/v1/auth/register/verify/', {
            'phone': '+251911223344',
            'email': TEST_EMAIL,
            'otp_code': '000000',
        })
        self.assertEqual(bad_verify.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(User.objects.filter(email=TEST_EMAIL).exists())

        # Resend within 30s is rate-limited
        resend_fast = self.client.post('/api/v1/auth/register/resend-otp/', {
            'phone': '+251911223344',
            'email': TEST_EMAIL,
        })
        self.assertEqual(resend_fast.status_code, status.HTTP_429_TOO_MANY_REQUESTS)

        # Valid 6-digit OTP creates user, signs them in, and allows email & phone login
        verify_res = self.client.post('/api/v1/auth/register/verify/', {
            'phone': '+251911223344',
            'email': TEST_EMAIL,
            'otp_code': otp_code,
        })
        self.assertEqual(verify_res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(verify_res.data['user']['username'], 'testcustomer')
        self.assertEqual(verify_res.data['user']['email'], TEST_EMAIL)
        self.assertEqual(verify_res.data['user']['phone'], '+251911223344')
        self.assertIn('access_token', verify_res.cookies)
        self.assertIn('refresh_token', verify_res.cookies)

        # Verified user can sign in with email + password
        email_login = self.client.post('/api/v1/auth/login/', {
            'email': TEST_EMAIL,
            'password': 'Password123!',
        })
        self.assertEqual(email_login.status_code, status.HTTP_200_OK)

        # Verified user can also sign in with phone OTP and keeps the same account
        otp_send = self.client.post('/api/v1/auth/phone-otp/send/', {'phone': '+251911223344'})
        self.assertEqual(otp_send.status_code, status.HTTP_200_OK)
        phone_verify = self.client.post('/api/v1/auth/phone-otp/verify/', {
            'phone': '+251911223344',
            'otp_code': otp_send.data['debug_otp'],
        })
        self.assertEqual(phone_verify.status_code, status.HTTP_200_OK)
        self.assertEqual(phone_verify.data['user']['email'], TEST_EMAIL)

    def test_register_invalid_ethiopian_phone(self):
        invalid_data = self.user_data.copy()
        invalid_data['username'] = 'invalidphoneuser'
        invalid_data['email'] = TEST_EMAIL_ALT
        invalid_data['phone'] = '12345'
        res = self.client.post('/api/v1/auth/register/', invalid_data)
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('phone', res.data)

    def test_register_duplicate_email(self):
        duplicate_data = self.user_data.copy()
        duplicate_data['username'] = 'differentuser'
        duplicate_data['email'] = EXISTING_EMAIL
        res = self.client.post('/api/v1/auth/register/', duplicate_data)
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('email', res.data)

    def test_register_confirm_password_must_match_when_provided(self):
        mismatched = self.user_data.copy()
        mismatched['username'] = 'mismatchuser'
        mismatched['email'] = TEST_EMAIL_ALT
        mismatched['confirm_password'] = 'DifferentPassword123!'
        res = self.client.post('/api/v1/auth/register/', mismatched)
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('confirm_password', res.data)

        matched = mismatched.copy()
        matched['confirm_password'] = matched['password']
        res_ok = self.client.post('/api/v1/auth/register/', matched)
        self.assertEqual(res_ok.status_code, status.HTTP_201_CREATED)

    def test_register_requires_phone_and_email(self):
        missing_phone = self.user_data.copy()
        missing_phone.pop('phone')
        res = self.client.post('/api/v1/auth/register/', missing_phone)
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('phone', res.data)

        missing_email = {
            'full_name': 'Phone Only Customer',
            'phone': '0911887766',
            'password': 'Password123!',
            'confirm_password': 'Password123!',
        }
        res_missing_email = self.client.post('/api/v1/auth/register/', missing_email)
        self.assertEqual(res_missing_email.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('email', res_missing_email.data)

        with_email = {
            'full_name': 'Email Phone Customer',
            'phone': '0911887766',
            'email': TEST_EMAIL_ALT,
            'password': 'Password123!',
            'confirm_password': 'Password123!',
        }
        res_ok = self.client.post('/api/v1/auth/register/', with_email)
        self.assertEqual(res_ok.status_code, status.HTTP_201_CREATED)
        verify_ok = self.client.post('/api/v1/auth/register/verify/', {
            'phone': '+251911887766',
            'email': TEST_EMAIL_ALT,
            'otp_code': res_ok.data['debug_otp'],
        })
        self.assertEqual(verify_ok.status_code, status.HTTP_201_CREATED)

        dup_phone = {
            'full_name': 'Duplicate Phone',
            'phone': '+251911887766',
            'email': 'anotheruser@coffeereceipts.com',
            'password': 'Password123!',
            'confirm_password': 'Password123!',
        }
        res_dup = self.client.post('/api/v1/auth/register/', dup_phone)
        self.assertEqual(res_dup.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('phone', res_dup.data)

    def test_login_requires_registered_email_and_rejects_username_or_phone(self):
        res_username = self.client.post('/api/v1/auth/login/', {
            'email': 'existinguser',
            'password': 'Password123!'
        })
        self.assertEqual(res_username.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('email', res_username.data)

        res_phone = self.client.post('/api/v1/auth/login/', {
            'email': '0911000000',
            'password': 'Password123!'
        })
        self.assertEqual(res_phone.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('email', res_phone.data)

        res_unregistered = self.client.post('/api/v1/auth/login/', {
            'email': 'never_signed_up@coffeereceipts.com',
            'password': 'Password123!'
        })
        self.assertEqual(res_unregistered.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_login_with_email_success(self):
        login_data = {
            'email': EXISTING_EMAIL,
            'password': 'Password123!'
        }
        res = self.client.post('/api/v1/auth/login/', login_data)
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertIn('access_token', res.cookies)
        self.assertIn('refresh_token', res.cookies)
        self.assertEqual(res.data['user']['username'], 'existinguser')

    def test_login_invalid_credentials(self):
        login_data = {
            'email': EXISTING_EMAIL,
            'password': 'WrongPassword'
        }
        res = self.client.post('/api/v1/auth/login/', login_data)
        # A recognised identifier with the wrong password is an authentication failure.
        self.assertEqual(res.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_login_missing_fields_is_bad_request(self):
        res = self.client.post('/api/v1/auth/login/', {'email': EXISTING_EMAIL})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_register_rejects_undeliverable_email_domain(self):
        rejected = self.user_data.copy()
        rejected['username'] = 'exampledomainuser'
        rejected['email'] = 'someone@example.com'
        res = self.client.post('/api/v1/auth/register/', rejected)
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('email', res.data)

    def test_user_profile_get_and_patch_via_cookie(self):
        # First login to obtain cookies
        login_res = self.client.post('/api/v1/auth/login/', {
            'email': EXISTING_EMAIL,
            'password': 'Password123!'
        })
        # Set cookies on client
        self.client.cookies['access_token'] = login_res.cookies['access_token'].value

        profile_res = self.client.get('/api/v1/auth/me/')
        self.assertEqual(profile_res.status_code, status.HTTP_200_OK)
        self.assertEqual(profile_res.data['username'], 'existinguser')

        # Patch profile
        patch_res = self.client.patch('/api/v1/auth/me/', {'first_name': 'UpdatedName'})
        self.assertEqual(patch_res.status_code, status.HTTP_200_OK)
        self.assertEqual(patch_res.data['first_name'], 'UpdatedName')

    def test_token_refresh_via_cookie(self):
        login_res = self.client.post('/api/v1/auth/login/', {
            'email': EXISTING_EMAIL,
            'password': 'Password123!'
        })
        self.client.cookies['refresh_token'] = login_res.cookies['refresh_token'].value

        refresh_res = self.client.post('/api/v1/auth/refresh/')
        self.assertEqual(refresh_res.status_code, status.HTTP_200_OK)
        self.assertIn('access_token', refresh_res.cookies)

    def test_logout_clears_cookies(self):
        login_res = self.client.post('/api/v1/auth/login/', {
            'email': EXISTING_EMAIL,
            'password': 'Password123!'
        })
        self.client.cookies['access_token'] = login_res.cookies['access_token'].value
        self.client.cookies['refresh_token'] = login_res.cookies['refresh_token'].value

        logout_res = self.client.post('/api/v1/auth/logout/')
        self.assertEqual(logout_res.status_code, status.HTTP_200_OK)
        # Verify access_token cookie is deleted/cleared
        self.assertEqual(logout_res.cookies['access_token'].value, '')

    def test_address_crud(self):
        login_res = self.client.post('/api/v1/auth/login/', {
            'email': EXISTING_EMAIL,
            'password': 'Password123!'
        })
        self.client.cookies['access_token'] = login_res.cookies['access_token'].value

        # Create address
        addr_res = self.client.post('/api/v1/addresses/', {
            'street_address': 'Bole Atlas, House 123',
            'city': 'Addis Ababa',
            'subcity_or_zone': 'Bole',
            'is_default': True
        })
        self.assertEqual(addr_res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(addr_res.data['subcity_or_zone'], 'Bole')
        self.assertTrue(addr_res.data['is_default'])

        # List addresses
        list_res = self.client.get('/api/v1/addresses/')
        self.assertEqual(list_res.status_code, status.HTTP_200_OK)
        self.assertEqual(len(list_res.data['results']), 1)

    @staticmethod
    def _link_params(email_body):
        """Pull uid and token out of the reset link in the email body."""
        from urllib.parse import parse_qs, urlparse

        start = email_body.index('http')
        end = email_body.index('\n', start)
        query = parse_qs(urlparse(email_body[start:end].strip()).query)
        return query['uid'][0], query['token'][0]

    def test_password_reset_flow(self):
        """
        The reset link a customer receives has to actually work.

        Driven from the emailed URL rather than the response body: the endpoint used
        to hand back a working token in its JSON, which let anyone reset anyone's
        password without touching their mailbox, and it no longer does.
        """
        from django.core import mail

        with self.settings(EMAIL_BACKEND='django.core.mail.backends.locmem.EmailBackend'):
            req_res = self.client.post('/api/v1/auth/password-reset/', {
                'email': EXISTING_EMAIL
            })
            self.assertEqual(req_res.status_code, status.HTTP_200_OK)
            self.assertEqual(len(mail.outbox), 1)

            body = mail.outbox[0].body
            self.assertNotIn('uidb64', req_res.data)
            uidb64, token = self._link_params(body)

        confirm_res = self.client.post('/api/v1/auth/password-reset/confirm/', {
            'uidb64': uidb64,
            'token': token,
            'new_password': 'NewPassword123!'
        })
        self.assertEqual(confirm_res.status_code, status.HTTP_200_OK)

        # Login with new password
        login_res = self.client.post('/api/v1/auth/login/', {
            'email': EXISTING_EMAIL,
            'password': 'NewPassword123!'
        })
        self.assertEqual(login_res.status_code, status.HTTP_200_OK)

    def test_password_reset_with_otp_flow(self):
        """
        Verify the 6-digit email OTP password recovery method.
        """
        from django.core import mail
        from datetime import timedelta
        from django.utils import timezone
        from apps.accounts.models import PasswordResetOTP

        # 1. Request OTP reset
        req_res = self.client.post('/api/v1/auth/password-reset/', {
            'email': EXISTING_EMAIL
        })
        self.assertEqual(req_res.status_code, status.HTTP_200_OK)
        self.assertIn('message', req_res.data)

        # 2. Verify OTP was saved in DB
        otp_entry = PasswordResetOTP.objects.filter(user=self.user, is_used=False).first()
        self.assertIsNotNone(otp_entry)
        self.assertEqual(len(otp_entry.otp_code), 6)
        self.assertTrue(otp_entry.otp_code.isdigit())

        # 3. Verify OTP was included in emailed message
        self.assertEqual(len(mail.outbox), 1)
        self.assertIn(otp_entry.otp_code, mail.outbox[0].body)

        # 4. Attempt reset with wrong OTP fails
        fail_res = self.client.post('/api/v1/auth/password-reset/confirm/', {
            'email': EXISTING_EMAIL,
            'otp_code': '000000',
            'new_password': 'BrandNewPassword123!'
        })
        self.assertEqual(fail_res.status_code, status.HTTP_400_BAD_REQUEST)

        # 5. Reset with valid OTP succeeds
        success_res = self.client.post('/api/v1/auth/password-reset/confirm/', {
            'email': EXISTING_EMAIL,
            'otp_code': otp_entry.otp_code,
            'new_password': 'BrandNewPassword123!'
        })
        self.assertEqual(success_res.status_code, status.HTTP_200_OK)

        # 6. Verify OTP is now marked as used
        otp_entry.refresh_from_db()
        self.assertTrue(otp_entry.is_used)

        # 7. Re-using the same OTP fails
        reuse_res = self.client.post('/api/v1/auth/password-reset/confirm/', {
            'email': EXISTING_EMAIL,
            'otp_code': otp_entry.otp_code,
            'new_password': 'AnotherPassword123!'
        })
        self.assertEqual(reuse_res.status_code, status.HTTP_400_BAD_REQUEST)

        # 8. User can authenticate with the newly set password
        login_res = self.client.post('/api/v1/auth/login/', {
            'username_or_email': EXISTING_EMAIL,
            'password': 'BrandNewPassword123!'
        })
        self.assertEqual(login_res.status_code, status.HTTP_200_OK)



@override_settings(REQUIRE_EMAIL_MX=False)
class ExpiredAccessCookieTests(TestCase):
    """
    An hour-old access cookie with a live refresh cookie is the normal case.

    JWTCookieAuthentication deliberately degrades an unusable access token to
    anonymous instead of raising, so that public endpoints stay reachable and the
    client has a chance to recover. That left /auth/me/ unable to tell "nobody is
    signed in" from "your access cookie expired", and it answered 200 to both. The
    frontend only attempts a refresh on a 401, so the session bootstrap never
    recovered and every customer was silently signed out once their access token
    ran out - with a perfectly valid refresh cookie still in the jar.
    """

    def setUp(self):
        self.client = APIClient()
        self.user = User.objects.create_user(
            username='sessioncustomer',
            email='sessioncustomer@coffeereceipts.com',
            phone='+251911000042',
            password='Password123!',
            role='CUSTOMER',
        )

    def _expire_access_cookie(self):
        """Sign a real, already-expired access token and keep the refresh one live."""
        from datetime import timedelta

        from django.utils import timezone
        from rest_framework_simplejwt.tokens import RefreshToken

        refresh = RefreshToken.for_user(self.user)
        refresh['role'] = self.user.role
        refresh['username'] = self.user.username
        access = refresh.access_token
        access.set_exp(from_time=timezone.now() - timedelta(hours=2),
                       lifetime=timedelta(seconds=1))

        self.client.cookies['access_token'] = str(access)
        self.client.cookies['refresh_token'] = str(refresh)

    def test_a_stale_access_cookie_asks_the_client_to_refresh(self):
        self._expire_access_cookie()
        res = self.client.get('/api/v1/auth/me/')
        self.assertEqual(res.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_the_refresh_then_serves_the_profile(self):
        """401 must be recoverable: the whole point is that it drives a refresh."""
        self._expire_access_cookie()

        refresh_res = self.client.post('/api/v1/auth/refresh/')
        self.assertEqual(refresh_res.status_code, status.HTTP_200_OK)

        # Replay of the original request, exactly as the frontend does it.
        me_res = self.client.get('/api/v1/auth/me/')
        self.assertEqual(me_res.status_code, status.HTTP_200_OK)
        self.assertEqual(me_res.data['username'], 'sessioncustomer')

    def test_a_visitor_with_no_cookies_is_not_chased_to_refresh(self):
        """200, not 401 - a first-time visitor has no refresh token to retry with."""
        res = self.client.get('/api/v1/auth/me/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data, {'authenticated': False})

    def test_a_protected_endpoint_agrees_with_the_profile(self):
        """
        Both have to say 401 for the refresh path to trigger.

        A protected endpoint answering 401 while /auth/me/ answered 200 was the
        inconsistency that let the session die quietly.
        """
        self._expire_access_cookie()
        self.assertEqual(self.client.get('/api/v1/orders/').status_code,
                         status.HTTP_401_UNAUTHORIZED)
        self.assertEqual(self.client.get('/api/v1/auth/me/').status_code,
                         status.HTTP_401_UNAUTHORIZED)

    def test_patching_the_profile_with_a_stale_cookie_also_asks_for_a_refresh(self):
        self._expire_access_cookie()
        res = self.client.patch('/api/v1/auth/me/', {'first_name': 'Still'})
        self.assertEqual(res.status_code, status.HTTP_401_UNAUTHORIZED)
        self.user.refresh_from_db()
        self.assertNotEqual(self.user.first_name, 'Still')


class AuthCookieSecureFlagTests(TestCase):
    """
    `Secure` is a statement about the transport, so SECURE_SSL decides it.

    It used to be `not DEBUG`, which is a statement about the deployment instead,
    and that is wrong in both directions: an HTTPS deployment still running
    DEBUG=1 sent the auth cookies with no Secure flag at all, and a DEBUG=0
    deployment behind a plain-HTTP load balancer had its cookies dropped by the
    browser, so sign-in appeared to succeed while nothing was stored.
    """

    def setUp(self):
        self.client = APIClient()
        User.objects.create_user(
            username='cookiecustomer', email='cookiecustomer@coffeereceipts.com',
            phone='+251911000043', password='Password123!', role='CUSTOMER',
        )

    def _login(self):
        res = self.client.post('/api/v1/auth/login/', {
            'email': 'cookiecustomer@coffeereceipts.com', 'password': 'Password123!',
        })
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        return res

    @staticmethod
    def _has_secure_flag(response, cookie_name):
        header = response.cookies[cookie_name].OutputString()
        return 'secure' in header.lower()

    @override_settings(DEBUG=True, SECURE_SSL=True)
    def test_https_deployment_marks_the_cookies_secure_even_in_debug(self):
        for cookie in ('access_token', 'refresh_token'):
            self.assertTrue(
                self._has_secure_flag(self._login(), cookie),
                f'{cookie} must carry the Secure flag when SECURE_SSL is on',
            )

    @override_settings(DEBUG=False, SECURE_SSL=False)
    def test_plain_http_deployment_does_not_mark_the_cookies_secure(self):
        for cookie in ('access_token', 'refresh_token'):
            self.assertFalse(
                self._has_secure_flag(self._login(), cookie),
                f'{cookie} must not carry Secure when the site is not on HTTPS, '
                'or the browser drops it and sign-in silently stops working',
            )

    @override_settings(DEBUG=False, SECURE_SSL=True)
    def test_a_refreshed_cookie_uses_the_same_rules_as_a_signin_cookie(self):
        """The refresh endpoint used to build its own dict, so the two could drift."""
        login = self._login()
        self.client.cookies['refresh_token'] = login.cookies['refresh_token'].value

        res = self.client.post('/api/v1/auth/refresh/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertTrue(self._has_secure_flag(res, 'access_token'))

    @override_settings(DEBUG=True, SECURE_SSL=False)
    def test_a_refreshed_cookie_is_not_secure_on_plain_http(self):
        login = self._login()
        self.client.cookies['refresh_token'] = login.cookies['refresh_token'].value

        res = self.client.post('/api/v1/auth/refresh/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertFalse(self._has_secure_flag(res, 'access_token'))


class PhoneLoginTests(TestCase):
    def setUp(self):
        self.client = APIClient()

    def test_customer_can_sign_in_with_phone_number_only(self):
        res = self.client.post('/api/v1/auth/phone-login/', {
            'phone': '0911223344',
            'name': 'Solomon Desta',
        }, format='json')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertIn('access_token', res.cookies)
        self.assertIn('refresh_token', res.cookies)
        self.assertEqual(res.data['user']['role'], 'CUSTOMER')
        self.assertEqual(res.data['user']['first_name'], 'Solomon')
        self.assertEqual(res.data['user']['last_name'], 'Desta')
        self.assertEqual(res.data['user']['email'], '251911223344@bunahub.com')

        # Returning sign-in with same phone preserves the user
        res2 = self.client.post('/api/v1/auth/phone-login/', {
            'phone': '+251911223344',
        }, format='json')
        self.assertEqual(res2.status_code, status.HTTP_200_OK)
        self.assertEqual(res2.data['user']['id'], res.data['user']['id'])
        self.assertEqual(res2.data['user']['first_name'], 'Solomon')

    def test_phone_otp_send_and_verify_flow(self):
        from .models import PhoneOTP

        # 1. Request OTP
        send_res = self.client.post('/api/v1/auth/phone-otp/send/', {
            'phone': '+251912345678',
            'name': 'Tewodros Kassahun',
        }, format='json')
        self.assertEqual(send_res.status_code, status.HTTP_200_OK)
        self.assertTrue(send_res.data['success'])

        otp_entry = PhoneOTP.objects.filter(phone='+251912345678', is_verified=False).first()
        self.assertIsNotNone(otp_entry)
        self.assertEqual(len(otp_entry.otp_code), 6)
        self.assertTrue(otp_entry.otp_code.isdigit())

        # 2. Try wrong OTP code
        fail_res = self.client.post('/api/v1/auth/phone-otp/verify/', {
            'phone': '+251912345678',
            'otp_code': '000000',
        }, format='json')
        self.assertEqual(fail_res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('error', fail_res.data)

        # 3. Verify with correct OTP code
        verify_res = self.client.post('/api/v1/auth/phone-otp/verify/', {
            'phone': '+251912345678',
            'otp_code': otp_entry.otp_code,
        }, format='json')
        self.assertEqual(verify_res.status_code, status.HTTP_200_OK)
        self.assertTrue(verify_res.data['success'])
        self.assertIn('access_token', verify_res.cookies)
        self.assertIn('refresh_token', verify_res.cookies)
        self.assertEqual(verify_res.data['user']['role'], 'CUSTOMER')
        self.assertEqual(verify_res.data['user']['first_name'], 'Tewodros')
        self.assertEqual(verify_res.data['user']['last_name'], 'Kassahun')

        # 4. Attempt to reuse verified OTP fails
        reuse_res = self.client.post('/api/v1/auth/phone-otp/verify/', {
            'phone': '+251912345678',
            'otp_code': otp_entry.otp_code,
        }, format='json')
        self.assertEqual(reuse_res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_phone_otp_invalid_phone_rejected(self):
        res = self.client.post('/api/v1/auth/phone-otp/send/', {
            'phone': '12345',
        }, format='json')
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_phone_otp_send_handles_string_error_from_gateway(self):
        from unittest import mock

        with mock.patch(
            'apps.accounts.views.send_otp_sms',
            return_value=(False, {'error': 'network offline'}),
        ):
            res = self.client.post('/api/v1/auth/phone-otp/send/', {
                'phone': '+251912345679',
                'name': 'Abebe Bikila',
            }, format='json')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertTrue(res.data['success'])
        self.assertIn('debug_otp', res.data)


class StaffManagementAPITests(TestCase):
    """Admin-only staff account CRUD & RBAC tests (SRS FR-D10)."""

    def setUp(self):
        self.client = APIClient()
        self.admin = User.objects.create_user(
            username='staffadmin',
            email='staffadmin@coffeereceipts.com',
            phone='+251911000101',
            password='Password123!',
            role='ADMIN',
            is_staff=True,
        )
        self.manager = User.objects.create_user(
            username='staffmgr',
            email='staffmgr@coffeereceipts.com',
            phone='+251911000102',
            password='Password123!',
            role='MANAGER',
            is_staff=True,
        )
        self.customer = User.objects.create_user(
            username='regularcust',
            email='regularcust@coffeereceipts.com',
            phone='+251911000103',
            password='Password123!',
            role='CUSTOMER',
        )

    def test_anonymous_and_non_admin_cannot_access_staff_endpoints(self):
        self.assertEqual(self.client.get('/api/v1/staff/').status_code, status.HTTP_401_UNAUTHORIZED)

        for non_admin in (self.customer, self.manager):
            self.client.force_authenticate(user=non_admin)
            self.assertEqual(self.client.get('/api/v1/staff/').status_code, status.HTTP_403_FORBIDDEN)
            self.assertEqual(
                self.client.post('/api/v1/staff/', {
                    'email': 'newbarista@coffeereceipts.com',
                    'password': 'Password123!',
                    'role': 'MANAGER',
                }, format='json').status_code,
                status.HTTP_403_FORBIDDEN,
            )
            self.assertEqual(
                self.client.patch(f'/api/v1/staff/{self.manager.pk}/', {'role': 'ADMIN'}, format='json').status_code,
                status.HTTP_403_FORBIDDEN,
            )
            self.assertEqual(
                self.client.delete(f'/api/v1/staff/{self.manager.pk}/').status_code,
                status.HTTP_403_FORBIDDEN,
            )

    def test_admin_staff_crud_and_login_with_created_account(self):
        self.client.force_authenticate(user=self.admin)

        # List defaults to staff only (admin + manager, not customer)
        list_res = self.client.get('/api/v1/staff/')
        self.assertEqual(list_res.status_code, status.HTTP_200_OK)
        emails = {row['email'] for row in list_res.data['results']}
        self.assertIn('staffadmin@coffeereceipts.com', emails)
        self.assertIn('staffmgr@coffeereceipts.com', emails)
        self.assertNotIn('regularcust@coffeereceipts.com', emails)

        # Create a new manager without explicit username (auto-derived)
        create_res = self.client.post('/api/v1/staff/', {
            'email': 'barista.lead@bunahub.pro.et',
            'phone': '0911000104',
            'first_name': 'Selam',
            'last_name': 'Tadesse',
            'role': 'MANAGER',
            'password': 'StaffPassword123!',
        }, format='json')
        self.assertEqual(create_res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(create_res.data['role'], 'MANAGER')
        self.assertTrue(create_res.data['is_staff'])
        self.assertEqual(create_res.data['phone'], '+251911000104')
        self.assertNotIn('password', create_res.data)
        created_id = create_res.data['id']

        # Newly created staff member can sign in via email
        anon_client = APIClient()
        login_res = anon_client.post('/api/v1/auth/login/', {
            'email': 'barista.lead@bunahub.pro.et',
            'password': 'StaffPassword123!',
        }, format='json')
        self.assertEqual(login_res.status_code, status.HTTP_200_OK)
        self.assertEqual(login_res.data['user']['role'], 'MANAGER')

        # Promote to ADMIN and deactivate, then reactivate
        patch_res = self.client.patch(f'/api/v1/staff/{created_id}/', {
            'role': 'ADMIN',
            'is_active': False,
        }, format='json')
        self.assertEqual(patch_res.status_code, status.HTTP_200_OK)
        self.assertEqual(patch_res.data['role'], 'ADMIN')
        self.assertFalse(patch_res.data['is_active'])

        # Delete the created staff member
        del_res = self.client.delete(f'/api/v1/staff/{created_id}/')
        self.assertEqual(del_res.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(User.objects.filter(pk=created_id).exists())

    def test_admin_cannot_lock_out_self_or_last_admin(self):
        self.client.force_authenticate(user=self.admin)

        res_demote = self.client.patch(
            f'/api/v1/staff/{self.admin.pk}/',
            {'role': 'MANAGER'},
            format='json',
        )
        self.assertEqual(res_demote.status_code, status.HTTP_400_BAD_REQUEST)

        res_deactivate = self.client.patch(
            f'/api/v1/staff/{self.admin.pk}/',
            {'is_active': False},
            format='json',
        )
        self.assertEqual(res_deactivate.status_code, status.HTTP_400_BAD_REQUEST)

        res_delete = self.client.delete(f'/api/v1/staff/{self.admin.pk}/')
        self.assertEqual(res_delete.status_code, status.HTTP_400_BAD_REQUEST)

        # Even another admin cannot deactivate the last active admin if only one remains
        other_admin = User.objects.create_user(
            username='tempadmin',
            email='tempadmin@coffeereceipts.com',
            password='Password123!',
            role='ADMIN',
            is_staff=True,
            is_active=False,
        )
        # Deactivating self fails; deleting inactive other_admin succeeds
        self.assertEqual(self.client.delete(f'/api/v1/staff/{other_admin.pk}/').status_code, status.HTTP_204_NO_CONTENT)


@override_settings(REQUIRE_EMAIL_MX=False)
class CustomerDirectoryAndPushAPITests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.customer = User.objects.create_user(
            username='loyal_cust',
            email='loyalcust@coffeereceipts.com',
            phone='+251911334455',
            password='Password123!',
            role='CUSTOMER',
            loyalty_points=45,
        )
        self.manager = User.objects.create_user(
            username='dir_manager',
            email='dirmanager@coffeereceipts.com',
            password='Password123!',
            role='MANAGER',
            is_staff=True,
        )

    def test_customer_directory_and_history_endpoints(self):
        from decimal import Decimal
        from apps.orders.models import Order
        from apps.payments.models import Payment

        order = Order.objects.create(
            order_number='ORD-DIR-01',
            customer=self.customer,
            order_type='PICKUP',
            contact_name='Loyal Cust',
            contact_phone='+251911334455',
            subtotal_etb=Decimal('320.00'),
            total_amount_etb=Decimal('320.00'),
            status='COMPLETED',
        )
        Payment.objects.create(
            order=order,
            tx_ref='TX-DIR-01',
            payment_method='cash',
            amount_etb=Decimal('320.00'),
            status='SUCCESS',
        )

        # Customer cannot access manager directory
        self.client.force_authenticate(self.customer)
        self.assertEqual(self.client.get('/api/v1/customers/').status_code, status.HTTP_403_FORBIDDEN)

        # Manager gets aggregated stats and per-customer orders
        self.client.force_authenticate(self.manager)
        list_res = self.client.get('/api/v1/customers/?search=loyal')
        self.assertEqual(list_res.status_code, status.HTTP_200_OK)
        row = next((c for c in list_res.data['results'] if c['id'] == self.customer.id), None)
        self.assertIsNotNone(row)
        self.assertEqual(row['loyalty_points'], 45)
        self.assertEqual(row['orders_count'], 1)
        self.assertEqual(row['paid_orders_count'], 1)

        hist_res = self.client.get(f'/api/v1/customers/{self.customer.id}/orders/')
        self.assertEqual(hist_res.status_code, status.HTTP_200_OK)
        self.assertEqual(len(hist_res.data['orders']), 1)
        self.assertEqual(hist_res.data['orders'][0]['order_number'], 'ORD-DIR-01')

    def test_web_push_subscription_lifecycle(self):
        from apps.accounts.models import PushSubscription

        vapid_res = self.client.get('/api/v1/push/vapid-public-key/')
        self.assertEqual(vapid_res.status_code, status.HTTP_200_OK)
        self.assertIn('configured', vapid_res.data)

        self.client.force_authenticate(self.customer)
        sub_res = self.client.post('/api/v1/push/subscribe/', {
            'endpoint': 'https://push.example.com/sub/abc123',
            'keys': {'p256dh': 'key1', 'auth': 'auth1'},
        }, format='json')
        self.assertEqual(sub_res.status_code, status.HTTP_201_CREATED)
        self.assertTrue(PushSubscription.objects.filter(endpoint='https://push.example.com/sub/abc123').exists())

        unsub_res = self.client.post('/api/v1/push/unsubscribe/', {
            'endpoint': 'https://push.example.com/sub/abc123',
        }, format='json')
        self.assertEqual(unsub_res.status_code, status.HTTP_200_OK)
        self.assertFalse(PushSubscription.objects.filter(endpoint='https://push.example.com/sub/abc123').exists())


class AccountSelfDeletionTests(TestCase):
    """Verify SRS §12 customer self-service account deletion & PII anonymization."""

    def setUp(self):
        self.client = APIClient()
        self.customer = User.objects.create_user(
            username='delcust',
            email='delcust@bunahub.et',
            password='Password123!',
            role='CUSTOMER',
            first_name='Abebe',
            last_name='Kebede',
            phone='+251911665544',
            loyalty_points=40,
        )
        self.manager = User.objects.create_user(
            username='delmgr',
            email='delmgr@bunahub.et',
            password='Password123!',
            role='MANAGER',
            is_staff=True,
        )

    def test_customer_can_delete_account_preserving_order_history(self):
        from apps.accounts.models import Address
        from apps.orders.models import Order

        Address.objects.create(
            user=self.customer,
            street_address='Bole Road 12',
            subcity_or_zone='Bole',
            is_default=True,
        )
        order = Order.objects.create(
            order_number='ORD-DEL-1',
            customer=self.customer,
            contact_name='Abebe Kebede',
            contact_phone='+251911665544',
            subtotal_etb=Decimal('150.00'),
            total_amount_etb=Decimal('150.00'),
            status='COMPLETED',
        )

        # Wrong password rejected
        self.client.force_authenticate(self.customer)
        bad_pw = self.client.post('/api/v1/auth/delete-account/', {'password': 'WrongPassword'}, format='json')
        self.assertEqual(bad_pw.status_code, status.HTTP_400_BAD_REQUEST)

        # Correct password anonymizes PII, deletes addresses, preserves Order row
        ok = self.client.post('/api/v1/auth/delete-account/', {'password': 'Password123!'}, format='json')
        self.assertEqual(ok.status_code, status.HTTP_200_OK)
        self.assertTrue(ok.data['deleted'])

        self.customer.refresh_from_db()
        self.assertFalse(self.customer.is_active)
        self.assertEqual(self.customer.phone, '')
        self.assertTrue(self.customer.email.endswith('@deleted.invalid'))
        self.assertEqual(self.customer.loyalty_points, 0)
        self.assertFalse(Address.objects.filter(user=self.customer).exists())

        order.refresh_from_db()
        self.assertIsNone(order.customer)
        self.assertEqual(order.order_number, 'ORD-DEL-1')

    def test_manager_cannot_self_delete_via_customer_endpoint(self):
        self.client.force_authenticate(self.manager)
        res = self.client.delete('/api/v1/auth/me/', {'password': 'Password123!'}, format='json')
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.manager.refresh_from_db()
        self.assertTrue(self.manager.is_active)

    @override_settings(DEBUG=False, TESTING=False, ALLOW_OTP_DEBUG_FALLBACK=False, REQUIRE_EMAIL_MX=False)
    def test_otp_send_does_not_leak_debug_otp_in_production_on_failure(self):
        from unittest import mock

        with mock.patch(
            'apps.accounts.views.send_otp_sms',
            return_value=(False, {'error': 'gateway down'}),
        ):
            otp_res = self.client.post('/api/v1/auth/phone-otp/send/', {
                'phone': '+251912345688',
                'name': 'Prod User',
            }, format='json')
        self.assertEqual(otp_res.status_code, status.HTTP_503_SERVICE_UNAVAILABLE)
        self.assertNotIn('debug_otp', otp_res.data)

        with mock.patch(
            'apps.accounts.views.send_otp_sms',
            return_value=(False, {'error': 'gateway down'}),
        ), mock.patch('apps.accounts.views._send_signup_otp_email', return_value=False):
            reg_res = self.client.post('/api/v1/auth/register/', {
                'username': 'prodsignup',
                'email': 'prodsignup@coffeereceipts.com',
                'phone': '+251912345689',
                'first_name': 'Prod',
                'last_name': 'User',
                'password': 'Password123!',
            }, format='json')
        self.assertEqual(reg_res.status_code, status.HTTP_201_CREATED)
        self.assertNotIn('debug_otp', reg_res.data)



