from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import (
    RegisterView,
    RegisterVerifyOTPView,
    RegisterResendOTPView,
    LoginView,
    LogoutView,
    CookieTokenRefreshView,
    UserProfileView,
    AccountDeleteView,
    AddressViewSet,
    PasswordResetRequestView,
    PasswordResetConfirmView,
    NotificationViewSet,
    StaffManagementViewSet,
    VapidPublicKeyView,
    PushSubscribeView,
    PushUnsubscribeView,
    CustomerDirectoryView,
    CustomerOrderHistoryView,
    PhoneLoginView,
    PhoneOTPSendView,
    PhoneOTPVerifyView,
)

class OptionalSlashRouter(DefaultRouter):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.trailing_slash = '/?'

router = OptionalSlashRouter()
router.register(r'addresses', AddressViewSet, basename='address')
router.register(r'auth/notifications', NotificationViewSet, basename='notification')
router.register(r'staff', StaffManagementViewSet, basename='staff')

urlpatterns = [
    path('auth/phone-otp/send/', PhoneOTPSendView.as_view(), name='auth-phone-otp-send'),
    path('auth/phone-otp/send', PhoneOTPSendView.as_view(), name='auth-phone-otp-send-noslash'),
    path('auth/phone-otp/verify/', PhoneOTPVerifyView.as_view(), name='auth-phone-otp-verify'),
    path('auth/phone-otp/verify', PhoneOTPVerifyView.as_view(), name='auth-phone-otp-verify-noslash'),
    path('auth/phone-login/', PhoneLoginView.as_view(), name='auth-phone-login'),
    path('auth/phone-login', PhoneLoginView.as_view(), name='auth-phone-login-noslash'),
    path('auth/register/', RegisterView.as_view(), name='auth-register'),
    path('auth/register', RegisterView.as_view(), name='auth-register-noslash'),
    path('auth/register/verify/', RegisterVerifyOTPView.as_view(), name='auth-register-verify'),
    path('auth/register/verify', RegisterVerifyOTPView.as_view(), name='auth-register-verify-noslash'),
    path('auth/register/resend-otp/', RegisterResendOTPView.as_view(), name='auth-register-resend-otp'),
    path('auth/register/resend-otp', RegisterResendOTPView.as_view(), name='auth-register-resend-otp-noslash'),
    path('auth/login/', LoginView.as_view(), name='auth-login'),
    path('auth/login', LoginView.as_view(), name='auth-login-noslash'),
    path('auth/logout/', LogoutView.as_view(), name='auth-logout'),
    path('auth/logout', LogoutView.as_view(), name='auth-logout-noslash'),
    path('auth/refresh/', CookieTokenRefreshView.as_view(), name='auth-refresh'),
    path('auth/refresh', CookieTokenRefreshView.as_view(), name='auth-refresh-noslash'),
    path('auth/me/', UserProfileView.as_view(), name='auth-me'),
    path('auth/me', UserProfileView.as_view(), name='auth-me-noslash'),
    path('auth/delete-account/', AccountDeleteView.as_view(), name='auth-delete-account'),
    path('auth/delete-account', AccountDeleteView.as_view(), name='auth-delete-account-noslash'),
    path('auth/password-reset/', PasswordResetRequestView.as_view(), name='auth-password-reset'),
    path('auth/password-reset', PasswordResetRequestView.as_view(), name='auth-password-reset-noslash'),
    path('auth/password-reset/confirm/', PasswordResetConfirmView.as_view(), name='auth-password-reset-confirm'),
    path('auth/password-reset/confirm', PasswordResetConfirmView.as_view(), name='auth-password-reset-confirm-noslash'),
    path('push/vapid-public-key/', VapidPublicKeyView.as_view(), name='push-vapid-public-key'),
    path('push/subscribe/', PushSubscribeView.as_view(), name='push-subscribe'),
    path('push/unsubscribe/', PushUnsubscribeView.as_view(), name='push-unsubscribe'),
    path('customers/', CustomerDirectoryView.as_view(), name='customer-directory'),
    path('customers/<int:pk>/orders/', CustomerOrderHistoryView.as_view(), name='customer-order-history'),
    path('', include(router.urls)),
]
