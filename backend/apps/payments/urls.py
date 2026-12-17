from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import (
    InitializePaymentView,
    VerifyPaymentView,
    ChapaWebhookView,
    PaymentHistoryView,
    PaymentAccountViewSet,
    ApprovePaymentView,
    RejectPaymentView,
    RefundPaymentView,
    VerifyBankPaymentView,
)

class OptionalSlashRouter(DefaultRouter):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.trailing_slash = '/?'

router = OptionalSlashRouter()
router.register(r'payments/history', PaymentHistoryView, basename='payment-history')
router.register(r'payments/accounts', PaymentAccountViewSet, basename='payment-accounts')

urlpatterns = [
    path('payments/initialize/', InitializePaymentView.as_view(), name='payment-initialize'),
    path('payments/initialize', InitializePaymentView.as_view(), name='payment-initialize-noslash'),
    path('payments/verify/<str:tx_ref>/', VerifyPaymentView.as_view(), name='payment-verify'),
    path('payments/verify/<str:tx_ref>', VerifyPaymentView.as_view(), name='payment-verify-noslash'),
    path('payments/webhook/', ChapaWebhookView.as_view(), name='payment-webhook'),
    path('payments/webhook', ChapaWebhookView.as_view(), name='payment-webhook-noslash'),
    path('payments/<str:pk>/approve/', ApprovePaymentView.as_view(), name='payment-approve'),
    path('payments/<str:pk>/approve', ApprovePaymentView.as_view(), name='payment-approve-noslash'),
    path('payments/<str:pk>/reject/', RejectPaymentView.as_view(), name='payment-reject'),
    path('payments/<str:pk>/reject', RejectPaymentView.as_view(), name='payment-reject-noslash'),
    path('payments/<str:pk>/refund/', RefundPaymentView.as_view(), name='payment-refund'),
    path('payments/<str:pk>/refund', RefundPaymentView.as_view(), name='payment-refund-noslash'),
    path('payments/<str:pk>/verify-bank/', VerifyBankPaymentView.as_view(), name='payment-verify-bank'),
    path('payments/<str:pk>/verify-bank', VerifyBankPaymentView.as_view(), name='payment-verify-bank-noslash'),
    path('', include(router.urls)),
]

