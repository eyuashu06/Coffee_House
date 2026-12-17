'use client';

import React, { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { useCafe } from '../context/CafeContext';
import { apiFetch } from '../lib/api';
import { MAX_CART_ITEM_QUANTITY } from '../lib/cart';
import { saveTrackedOrderCode } from '../lib/trackedCodes';
import AuthModal from './AuthModal';
import PaymentModal from './PaymentModal';
import PhoneVerificationModal from './PhoneVerificationModal';
import CopyCodeButton from './CopyCodeButton';
import { useBodyScrollLock } from '../utils/useBodyScrollLock';
import { formatOpeningHoursDisplay, isWithinEthiopianOperatingHours } from '../utils/ethiopianTime';

export type OrderType = 'DELIVERY' | 'PICKUP' | 'DINE_IN';

export interface DeliveryZone {
  id: number;
  name: string;
  delivery_fee_etb: string;
}

export interface CartLineOption {
  id: number;
  name: string;
  price_etb?: string;
  price_modifier_etb?: string;
}

/**
 * What a cart line needs to know about its drink.
 *
 * Deliberately not the menu's CoffeeItemData: that is the grid's shape and requires
 * `rating`, which a cart line neither has nor displays. Typing the cart against it
 * meant a real object could not be built without a cast.
 */
export interface CartCoffee {
  id: number;
  name: string;
  /** ETB. Menu items carry a string, the server cart a decimal string; both coerce. */
  price: string | number;
  image_url: string;
}

export interface CartItem {
  /** Stable key so a quantity change finds the same line again after a re-render. */
  lineKey?: string;
  /** Set when the line came from the saved server cart (needed to PATCH/DELETE it). */
  serverLineId?: number;
  coffee: CartCoffee;
  quantity: number;
  temperature: string;
  milk: string;
  variant?: CartLineOption | null;
  addOns?: CartLineOption[];
}

/** Price one cart line: base + chosen variant + add-ons, times quantity. */
export function lineUnitPrice(item: CartItem): number {
  const base = Number(item.coffee.price) || 0;
  const variant = item.variant ? Number(item.variant.price_modifier_etb || 0) : 0;
  const addOns = (item.addOns || []).reduce((sum, a) => sum + Number(a.price_etb || 0), 0);
  return base + variant + addOns;
}

interface CartDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  cartItems: CartItem[];
  onUpdateQty: (index: number, delta: number) => void;
  onRemoveItem: (index: number) => void;
  onClearCart: () => void;
}

export default function CartDrawer({
  isOpen,
  onClose,
  cartItems,
  onUpdateQty,
  onRemoveItem,
  onClearCart,
}: CartDrawerProps) {
  const { user, setUser, sendPhoneOTP } = useAuth();
  const { t, tItem, language } = useLanguage();
  const { events } = useCafe();
  const birr = language === 'am' ? 'ብር' : 'ETB';
  const [promoCode, setPromoCode] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [orderSuccess, setOrderSuccess] = useState<string | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [isAuthRequiredOpen, setIsAuthRequiredOpen] = useState(false);

  const [authMode, setAuthMode] = useState<'LOGIN' | 'REGISTER'>('LOGIN');
  const [guestPhone, setGuestPhone] = useState('+251');
  const [guestName, setGuestName] = useState('');
  const [phoneError, setPhoneError] = useState<string | null>(null);

  // Phone OTP Verification Modal State
  const [isPhoneOtpModalOpen, setIsPhoneOtpModalOpen] = useState(false);
  const [phoneOtpDebugCode, setPhoneOtpDebugCode] = useState<string | null>(null);
  const [phoneOtpSmsNote, setPhoneOtpSmsNote] = useState<string | null>(null);
  const [verifiedPhone, setVerifiedPhone] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      try {
        return sessionStorage.getItem('verified_phone') || null;
      } catch {
        return null;
      }
    }
    return null;
  });
  const [isSendingOtp, setIsSendingOtp] = useState(false);

  const normalizeEthiopianPhoneInput = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return '+251';
    let digits = trimmed.replace(/[^\d+]/g, '');
    // Keep a single leading + and digits only
    if (digits.startsWith('+')) {
      digits = '+' + digits.slice(1).replace(/\+/g, '');
    } else {
      digits = digits.replace(/\+/g, '');
    }
    if (digits.startsWith('0')) digits = digits.slice(1); // local 09... / 07...
    if (digits.startsWith('251')) digits = `+${digits}`;
    if (!digits.startsWith('+251')) {
      const raw = digits.replace(/\D/g, '');
      digits = `+251${raw}`;
    }
    const national = digits.slice(4).replace(/\D/g, '').slice(0, 9); // 9 digits after +251
    return `+251${national}`;
  };

  const isValidEthiopianPhone = (value: string) => /^\+251[79]\d{8}$/.test(value.trim());

  // Fulfillment: how the customer wants the order, and the details that type needs.
  // The drawer used to hardcode DELIVERY with no address and no zone, so the courier
  // received an order it was impossible to deliver.
  const [orderType, setOrderType] = useState<OrderType>('DELIVERY');
  const [zones, setZones] = useState<DeliveryZone[]>([]);
  const [deliveryZoneId, setDeliveryZoneId] = useState<number | ''>('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [tableNumber, setTableNumber] = useState('');
  const [isScheduled, setIsScheduled] = useState(false);
  const [scheduledFor, setScheduledFor] = useState('');
  const [redeemPoints, setRedeemPoints] = useState(false);
  const [taxRatePercent, setTaxRatePercent] = useState<number>(0);
  const [minOrderEtb, setMinOrderEtb] = useState<number>(0);
  const [maxItemsPerOrder, setMaxItemsPerOrder] = useState<number>(50);
  const [busyMode, setBusyMode] = useState<boolean>(false);
  const [busyExtraPrep, setBusyExtraPrep] = useState<number>(0);
  const [isBusyPaused, setIsBusyPaused] = useState<boolean>(false);
  const [isClosedStore, setIsClosedStore] = useState(false);
  const [holidayReason, setHolidayReason] = useState<string | null>(null);
  const [openingHours, setOpeningHours] = useState('');
  const [openingHoursAm, setOpeningHoursAm] = useState('');

  // Auto-detect table QR deep link (?table=5) so dine-in table number prefills cleanly
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const qrTable = (params.get('table') || '').trim();
    if (qrTable) {
      setOrderType('DINE_IN');
      setTableNumber(qrTable);
    }
  }, []);

  // Payment Modal State
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [activeOrder, setActiveOrder] = useState<{ id: number; orderNumber: string; totalAmount: string } | null>(null);

  // Pre-fill user profile info if logged in so returning users never re-type
  useEffect(() => {
    if (user) {
      const fullName = `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.username;
      if (!guestName && fullName) setGuestName(fullName);
      if (user.phone && (!guestPhone || guestPhone === '+251')) {
        setGuestPhone(normalizeEthiopianPhoneInput(user.phone));
      }
    }
  }, [user]);

  const totalAmount = cartItems.reduce(
    (sum, item) => sum + lineUnitPrice(item) * item.quantity,
    0
  );
  const totalCartQuantity = cartItems.reduce((sum, item) => sum + item.quantity, 0);
  const belowMinOrder = minOrderEtb > 0 && totalAmount < minOrderEtb;
  const exceedsMaxItems = maxItemsPerOrder > 0 && totalCartQuantity > maxItemsPerOrder;

  const selectedZone = zones.find((zone) => zone.id === deliveryZoneId);
  const deliveryFee =
    orderType === 'DELIVERY' && selectedZone ? Number(selectedZone.delivery_fee_etb) || 0 : 0;

  // Match the server-side discount logic: highest eligible active promo (auto-apply or matching promo code).
  const normalizedCode = promoCode.trim().toUpperCase();
  const codePromoEvents = events.filter((ev) => ev.discount_percent > 0 && Boolean(ev.promo_code?.trim()));
  let bestPromo: { title: string; percent: number; amount: number } | null = null;
  for (const ev of events) {
    if (!ev.discount_percent || ev.discount_percent <= 0) continue;
    if (totalAmount < Number(ev.min_order_etb || 0)) continue;
    const evCode = (ev.promo_code || '').trim().toUpperCase();
    if (evCode && evCode !== normalizedCode) continue;
    const saved = Math.round(totalAmount * (ev.discount_percent / 100) * 100) / 100;
    if (!bestPromo || saved > bestPromo.amount) {
      bestPromo = { title: ev.title, percent: ev.discount_percent, amount: saved };
    }
  }
  const discountAmount = bestPromo ? bestPromo.amount : 0;
  const afterPromo = Math.max(0, totalAmount - discountAmount);
  const availableLoyaltyPoints = Math.max(0, Number(user?.loyalty_points || 0));
  const pointsApplied = redeemPoints && availableLoyaltyPoints > 0 ? Math.min(availableLoyaltyPoints, Math.floor(afterPromo)) : 0;
  const afterDiscounts = Math.max(0, afterPromo - pointsApplied);
  const taxAmount = taxRatePercent > 0 ? Math.round((afterDiscounts * taxRatePercent / 100) * 100) / 100 : 0;
  const orderTotal = afterDiscounts + taxAmount + deliveryFee;

  useEffect(() => {
    if (!isOpen) return;
    // Delivery zones and whether the cafe is taking orders both come from the backend:
    // the home page used to hardcode hours and address, which contradicted the database.
    let cancelled = false;
    const refreshStoreAndZones = async (includeZones: boolean) => {
      try {
        const [zonesRes, venueRes] = await Promise.all([
          includeZones ? apiFetch('/api/v1/delivery-zones/') : Promise.resolve(null),
          apiFetch('/api/v1/restaurant-settings/', { cache: 'no-store' }),
        ]);
        if (cancelled) return;
        if (zonesRes && zonesRes.ok) {
          const data = await zonesRes.json();
          setZones(Array.isArray(data) ? data : data.results || []);
        }
        if (venueRes.ok) {
          const venue = await venueRes.json();
          const storeAvailable = venue.is_currently_open !== undefined
            ? Boolean(venue.is_currently_open)
            : (venue.is_open !== false);
          setIsClosedStore(!storeAvailable);
          setHolidayReason(venue.active_holiday_reason || null);
          setTaxRatePercent(Number(venue.tax_rate_percent || 0));
          setMinOrderEtb(Number(venue.min_order_etb || 0));
          setMaxItemsPerOrder(Number(venue.max_items_per_order || 50));
          setBusyMode(Boolean(venue.busy_mode));
          setBusyExtraPrep(Number(venue.busy_extra_prep_minutes || 0));
          setIsBusyPaused(Boolean(venue.is_busy_paused));
          setOpeningHours(venue.opening_hours || '');
          setOpeningHoursAm(venue.opening_hours_am || '');
        } else {
          setIsClosedStore(!isWithinEthiopianOperatingHours());
        }
      } catch {
        if (!cancelled) {
          setIsClosedStore(!isWithinEthiopianOperatingHours());
        }
      }
    };
    void refreshStoreAndZones(true);
    const timer = setInterval(() => {
      void refreshStoreAndZones(false);
    }, 60000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isOpen]);

  const processOrderSubmission = async (
    overrideUser?: any,
    overridePhone?: string,
    overrideName?: string
  ) => {
    if (cartItems.length === 0) return;

    setIsSubmitting(true);
    setOrderSuccess(null);
    setOrderError(null);

    const effectiveUser = overrideUser || user;
    const contactName = effectiveUser
      ? `${effectiveUser.first_name || ''} ${effectiveUser.last_name || ''}`.trim() || effectiveUser.username
      : (overrideName || guestName).trim() || 'Valued Guest';
    const rawPhone = (effectiveUser?.phone || overridePhone || guestPhone).trim();
    const contactPhone = rawPhone ? normalizeEthiopianPhoneInput(rawPhone) : rawPhone;

    const payload: Record<string, unknown> = {
      contact_name: contactName,
      contact_phone: contactPhone,
      order_type: orderType,
      items: cartItems.map(item => ({
        menu_item: item.coffee.id,
        quantity: item.quantity,
        variant_name: item.variant?.name || '',
        add_ons: (item.addOns || []).map(a => ({ add_on_name: a.name })),
        temperature: item.temperature,
        milk_choice: item.milk,
      })),
    };

    if (orderType === 'DELIVERY') {
      if (deliveryZoneId) payload.delivery_zone = deliveryZoneId;
      if (deliveryAddress.trim()) payload.delivery_address = deliveryAddress.trim();
    }
    if (orderType === 'DINE_IN' && tableNumber.trim()) {
      payload.table_number = tableNumber.trim();
    }
    if (normalizedCode) {
      payload.promo_code = normalizedCode;
    }
    if (isScheduled && scheduledFor) {
      payload.scheduled_for = new Date(scheduledFor).toISOString();
    }
    if (pointsApplied > 0) {
      payload.redeem_points = pointsApplied;
    }

    try {
      const res = await apiFetch('/api/v1/orders/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (res.ok) {
        const orderData = await res.json();
        if (orderData.user) {
          setUser(orderData.user);
        }
        const orderNumber = orderData.order_number || `ORD-${orderData.id}`;
        const orderUserId = orderData.user?.id ?? effectiveUser?.id;
        if (orderUserId) {
          saveTrackedOrderCode(orderUserId, orderNumber);
        }
        setActiveOrder({
          id: orderData.id,
          orderNumber,
          totalAmount: orderData.total_amount_etb || orderTotal.toFixed(2),
        });
        // The customer has placed their order: immediately empty the cart so menu items don't remain
        onClearCart();
        setIsPaymentModalOpen(true);
      } else {
        let errMsg = t('Failed to place order.');
        try {
          const errData = await res.json();
          const flat = Object.entries(errData)
            .map(([, value]) => (Array.isArray(value) ? value.join(' ') : String(value)))
            .join(' ');
          errMsg = flat || errData.detail || errData.error || t('Please review your order details and try again.');
        } catch {}
        setOrderError(`${t('Order failed:', 'ትዕዛዝው አልተሳካም፦')} ${errMsg}`);
      }
    } catch (err: any) {
      setOrderError(t('Network error. Please check your connection and try again.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCheckoutClick = async () => {
    if (cartItems.length === 0) return;

    // A closed cafe cannot take the order, so do not open a payment modal for one.
    if (isClosedStore) return;

    // Verify phone number (Ethiopian mobile: +251 followed by 9 or 7 and 8 digits)
    const phoneToVerify = normalizeEthiopianPhoneInput(user?.phone || guestPhone);
    if (user?.phone || guestPhone) {
      setGuestPhone(phoneToVerify);
    }

    if (!isValidEthiopianPhone(phoneToVerify)) {
      setPhoneError(t('Enter a valid Ethiopian phone number starting with +2519 or +2517 (e.g. +251911234567).'));
      return;
    }
    setPhoneError(null);

    // If fulfillment is delivery, ensure address or zone is chosen
    if (orderType === 'DELIVERY' && !fulfillmentReady) {
      return;
    }

    // If phone has already been verified in this session, proceed directly
    if (verifiedPhone && verifiedPhone === phoneToVerify) {
      processOrderSubmission();
      return;
    }

    // Direct to phone verification OTP code first before opening payment methods
    setIsSendingOtp(true);
    setOrderError(null);
    try {
      const res = await sendPhoneOTP(phoneToVerify, guestName.trim() || undefined);
      if (res?.debug_otp) {
        setPhoneOtpDebugCode(res.debug_otp);
      }
      if (res?.sms_note) {
        setPhoneOtpSmsNote(res.sms_note);
      }
      setIsPhoneOtpModalOpen(true);
    } catch (err: any) {
      const msg = err?.message || '';
      // If a recent code was already sent within rate-limit window, open entry so customer can enter it
      if (msg.includes('wait') || msg.includes('moment') || msg.includes('429')) {
        setIsPhoneOtpModalOpen(true);
      } else {
        setOrderError(msg || t('Failed to send verification code. Please check your phone number.'));
      }
    } finally {
      setIsSendingOtp(false);
    }
  };

  const handlePhoneVerified = async (verifiedUser?: any) => {
    const currentPhone = normalizeEthiopianPhoneInput(user?.phone || guestPhone);
    setVerifiedPhone(currentPhone);
    try {
      sessionStorage.setItem('verified_phone', currentPhone);
    } catch {}
    setIsPhoneOtpModalOpen(false);
    // Proceed directly to order placement and open payment methods modal
    await processOrderSubmission(verifiedUser, currentPhone, guestName);
  };

  /** Whether the currently selected fulfillment type has everything it needs. */
  const fulfillmentReady =
    orderType !== 'DELIVERY' ||
    (Boolean(deliveryZoneId) || deliveryAddress.trim().length > 0);

  const missingFulfillmentMessage =
    orderType === 'DELIVERY' && !fulfillmentReady
      ? t('Choose a delivery zone or enter your address so we know where to bring it.')
      : null;

  const handlePaymentComplete = (payStatus: string, txRef: string, message: string) => {
    setIsPaymentModalOpen(false);
    if (payStatus === 'SUCCESS') {
      setOrderSuccess(`✅ ${t('Order')} #${activeOrder?.orderNumber || ''} ${t('placed and paid!')} ${message}`);
      onClearCart();
    } else if (payStatus === 'CASH_PENDING' || message.includes('Cash') || message.includes('ጥሬ')) {
      setOrderSuccess(`✅ ${t('Order')} #${activeOrder?.orderNumber || ''} ${t('placed!')} ${message}`);
      onClearCart();
    } else if (payStatus === 'PENDING') {
      // Payment still pending (e.g. transfer verification)
      setOrderSuccess(`⏳ ${t('Payment submitted for Order #', 'ክፍያ ተልኳል ለትዕዛዝ፦')}#${activeOrder?.orderNumber || ''}. ${message}`);
      onClearCart();
    } else {
      // Payment failed/cancelled – order is saved, customer retries from account
      setOrderError(`${t('Payment')} ${payStatus.toLowerCase()} — ${t('Order')} #${activeOrder?.orderNumber || ''}. ${t('Your order is saved — open My Orders in your account to complete payment.')}`);
      onClearCart();
    }
  };

  useBodyScrollLock(isOpen);

  if (!isOpen) return null;

  return (
    <>
      <div className="fixed inset-0 z-[90] flex justify-end overscroll-contain">
        {/* Overlay Backdrop */}
        <div 
          onClick={onClose}
          className="fixed inset-0 bg-black/70 transition-opacity overscroll-contain" 
        />

        {/* Slide-over Drawer Panel */}
        <div className="relative w-full max-w-md bg-surface-2 h-full shadow-2xl flex flex-col justify-between z-10 border-l border-[var(--border)]">
          {/* Header */}
          <div className="p-4 sm:p-5 bg-surface-2 border-b border-[var(--border)] flex items-center justify-between">
            <div className="flex items-center gap-2 text-[var(--accent)]">
              <i className="ph ph-shopping-bag text-xl"></i>
              <h3 className="font-display text-lg font-bold text-[var(--text)]">{t('Your Cart')}</h3>
            </div>
            <button 
              onClick={onClose}
              className="w-8 h-8 rounded-full bg-[var(--surface)] hover:bg-[var(--accent-soft)] text-[var(--text)] border border-[var(--border)] flex items-center justify-center transition-colors"
            >
              <i className="ph ph-x text-base"></i>
            </button>
          </div>

          {/* Closed-store notice: at the top of the drawer so the customer sees why
              checkout is blocked the moment the cart opens, not after scrolling. */}
          {isClosedStore && (() => {
            const displayHours =
              language === 'am' && openingHoursAm
                ? openingHoursAm
                : formatOpeningHoursDisplay(openingHours, language);
            return (
              <div className="px-5 py-3 bg-red-950/80 border-b border-red-500/40 text-red-200 text-xs leading-relaxed flex items-start gap-2">
                <i className="ph ph-clock text-sm mt-0.5 shrink-0"></i>
                <p>
                  {holidayReason
                    ? `${t('We are closed today')}: ${holidayReason}.`
                    : isBusyPaused
                    ? t('Our kitchen is temporarily paused due to high order volume. Please try again shortly.')
                    : t('We are closed right now and are not accepting orders.')}
                  {!holidayReason && !isBusyPaused && displayHours ? ` ${t('Our opening hours:')} ${displayHours}` : ''}
                </p>
              </div>
            );
          })()}

          {/* Content Body */}
          <div className="flex-1 p-4 sm:p-5 overflow-y-auto overscroll-contain space-y-3.5 sm:space-y-4">
            {orderSuccess ? (
                <div className="text-center py-12 px-4 space-y-4">
                  <div className="w-16 h-16 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center mx-auto border border-emerald-500/40">
                    <i className="ph ph-check text-3xl"></i>
                  </div>
                  <h4 className="font-display text-xl text-[var(--text)] font-bold">{t('Order Placed!')}</h4>
                  <p className="text-sm text-[var(--muted)] leading-relaxed">{orderSuccess}</p>

                  {activeOrder?.orderNumber && (
                    <div className="p-3 rounded-xl bg-surface border border-[var(--border)] flex flex-col gap-2 text-left">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="text-[10px] uppercase tracking-wider text-[var(--muted)] font-bold block">{t('Order ID')}</span>
                          <span className="font-mono text-sm font-bold text-[var(--text)] select-all truncate block">{activeOrder.orderNumber}</span>
                        </div>
                        <CopyCodeButton value={activeOrder.orderNumber} />
                      </div>
                      <div className="flex items-center gap-2 pt-1.5 border-t border-[var(--border)]/60">
                        <button
                          type="button"
                          onClick={() => {
                            const code = activeOrder.orderNumber;
                            onClose();
                            if (typeof window !== 'undefined') {
                              window.dispatchEvent(new CustomEvent('bunahub:track-code', { detail: { code, mode: 'ORDER' } }));
                              const el = document.getElementById('track');
                              if (el) {
                                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                              } else {
                                window.location.href = `/account?tab=orders&highlight=${encodeURIComponent(code)}`;
                              }
                            }
                          }}
                          className="flex-1 py-1.5 px-2.5 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]/40 text-[11px] font-bold hover:brightness-110 transition-all cursor-pointer flex items-center justify-center gap-1"
                        >
                          <i className="ph ph-magnifying-glass text-xs"></i>
                          <span>{t('Check in Tracker')}</span>
                        </button>
                        <a
                          href={`/account?tab=orders&highlight=${encodeURIComponent(activeOrder.orderNumber)}`}
                          className="flex-1 py-1.5 px-2.5 rounded-lg border border-[var(--border)] text-[var(--text)] text-[11px] font-semibold hover:border-[var(--accent)] hover:text-[var(--accent)] transition-all text-center flex items-center justify-center gap-1"
                        >
                          <i className="ph ph-receipt text-xs"></i>
                          <span>{t('My Orders')}</span>
                        </a>
                      </div>
                    </div>
                  )}

                  {/* For guest customers: give opportunity to sign up and save details for future orders */}
                  {!user && (
                    <div className="p-3.5 rounded-xl bg-surface-container/80 border border-[var(--accent)]/40 text-left space-y-2 my-2">
                      <div className="flex items-center gap-2 text-[var(--accent)] font-bold text-xs">
                        <i className="ph ph-bookmark-simple text-base"></i>
                        <span>{t('Save details for next time?')}</span>
                      </div>
                      <p className="text-[11px] text-[var(--muted)] leading-relaxed">
                        {t('Create a free account with your phone number to track this order, save your delivery addresses, and never type your details again.')}
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setAuthMode('REGISTER');
                          setIsAuthRequiredOpen(true);
                        }}
                        className="w-full py-2 px-3 rounded-lg bg-[var(--accent)] hover:brightness-110 text-[var(--accent-contrast)] font-bold text-xs uppercase tracking-wider transition-all flex items-center justify-center gap-1.5 shadow-sm cursor-pointer"
                      >
                        <i className="ph ph-user-plus text-sm"></i>
                        <span>{t('Create Free Account')}</span>
                      </button>
                    </div>
                  )}

                  <div className="flex flex-col gap-2">
                    <button
                      onClick={() => { setOrderSuccess(null); onClose(); }}
                      className="py-2.5 px-6 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] font-bold text-xs uppercase tracking-wider shadow-md hover:brightness-110"
                    >
                      {t('Back to Menu')}
                    </button>
                    <a
                      href="/?welcome=1"
                      className="py-2 px-6 rounded-full border border-[var(--border)] text-[var(--accent)] font-semibold text-xs text-center hover:bg-[var(--accent-soft)] transition-all"
                    >
                      {t('Back to Home')}
                    </a>
                  </div>
                </div>
            ) : orderError ? (
                <div className="py-8 px-4 space-y-4">
                  <div className="p-4 rounded-xl bg-red-950/70 border border-red-500/40 text-red-200 text-xs leading-relaxed flex items-start gap-2">
                    <i className="ph ph-warning-circle text-sm mt-0.5 shrink-0"></i>
                    <span>{orderError}</span>
                  </div>
                  {activeOrder?.orderNumber && (
                    <div className="p-3 rounded-xl bg-surface border border-[var(--border)] flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="text-[10px] uppercase tracking-wider text-[var(--muted)] font-bold block">{t('Order ID')}</span>
                        <span className="font-mono text-sm font-bold text-[var(--text)] select-all truncate block">{activeOrder.orderNumber}</span>
                      </div>
                      <CopyCodeButton value={activeOrder.orderNumber} />
                    </div>
                  )}
                  <button
                    onClick={() => setOrderError(null)}
                    className="w-full py-3 px-6 rounded-full border border-[var(--border)] text-[var(--muted)] font-bold text-xs uppercase tracking-wider hover:bg-outline-variant/10 transition-all"
                  >
                    {t('Try Again')}
                  </button>
                  <a
                    href="/?welcome=1"
                    className="block w-full py-3 px-6 rounded-full border border-[#683941] text-[var(--accent)] font-bold text-xs uppercase tracking-wider text-center hover:bg-[#f7b5be]/10 transition-all"
                  >
                    {t('Back to Home')}
                  </a>
                </div>
            ) : cartItems.length === 0 ? (
              <div className="text-center py-16 text-outline space-y-3">
                <i className="ph ph-coffee text-5xl text-[var(--accent)]/60"></i>
                <p className="text-sm">{t('Cart is Empty')}</p>
                <button
                  onClick={() => {
                    onClose();
                    if (typeof window !== 'undefined') {
                      const el = document.getElementById('menu');
                      if (el) {
                        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
                      } else {
                        window.location.href = '/#menu';
                      }
                    }
                  }}
                  className="py-3 px-8 rounded-full border border-[var(--border)] text-[var(--muted)] font-bold text-xs uppercase tracking-wider hover:bg-outline-variant/10 transition-all"
                >
                  {t('Browse Menu')}
                </button>
              </div>
            ) : (
              cartItems.map((item, idx) => (
                <div key={idx} className="flex items-center gap-2.5 sm:gap-3 p-2.5 sm:p-3 rounded-xl bg-surface-2/60 border border-[var(--border)]/50">
                  <img
                    src={item.coffee.image_url || 'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?w=800'}
                    alt={tItem(item.coffee.name)}
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).src = 'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?w=800';
                    }}
                    className="w-12 h-12 sm:w-14 sm:h-14 rounded-lg object-cover flex-shrink-0"
                  />
                  <div className="flex-1 min-w-0">
                    <h4 className="font-display text-sm font-semibold text-[var(--text)] truncate">{tItem(item.coffee.name)}</h4>
                    {item.variant && (
                      <span className="text-[10.5px] text-[var(--gold)] block">
                        {tItem(item.variant.name)}
                        {Number(item.variant.price_modifier_etb || 0) > 0 &&
                          ` (+${birr} ${Number(item.variant.price_modifier_etb).toFixed(2)})`}
                      </span>
                    )}
                    {(item.addOns || []).length > 0 && (
                      <span className="text-[10.5px] text-[var(--muted)] block truncate">
                        + {(item.addOns || []).map(a => tItem(a.name)).join(', ')}
                      </span>
                    )}
                    <span className="text-[10px] text-[var(--muted)] block">
                      {t(item.temperature)}{item.milk && item.milk !== 'N/A' ? ` • ${t(item.milk)}` : ''}
                    </span>
                    <span className="text-[11px] text-[var(--accent)] block font-semibold mt-0.5">
                      {birr} {lineUnitPrice(item).toFixed(2)} {t('each')}
                      {item.quantity > 1 && ` · ${birr} ${(lineUnitPrice(item) * item.quantity).toFixed(2)}`}
                    </span>
                  </div>

                  {/* Quantity Controller */}
                  <div className="flex items-center gap-1.5 sm:gap-2 bg-surface-2 px-1.5 sm:px-2 py-1 rounded-lg border border-[var(--border)]/50 shrink-0">
                    <button 
                      onClick={() => onUpdateQty(idx, -1)}
                      className="w-5 h-5 rounded bg-[var(--surface)] border border-[var(--border)] flex items-center justify-center text-xs font-bold hover:text-[var(--accent)] text-[var(--text)]"
                    >
                      -
                    </button>
                    <span className="text-xs font-bold text-[var(--text)] min-w-[14px] text-center">{item.quantity}</span>
                    <button
                      onClick={() => onUpdateQty(idx, 1)}
                      disabled={item.quantity >= MAX_CART_ITEM_QUANTITY}
                      className="w-5 h-5 rounded bg-[var(--surface)] border border-[var(--border)] flex items-center justify-center text-xs font-bold hover:text-[var(--accent)] text-[var(--text)] disabled:opacity-40"
                    >
                      +
                    </button>
                  </div>

                  {/* Remove */}
                  <button 
                    onClick={() => onRemoveItem(idx)}
                    className="p-1 text-rose-400 hover:text-rose-300 transition-colors"
                  >
                    <i className="ph ph-trash text-base"></i>
                  </button>
                </div>
              ))
            )}

            {/* In-drawer Checkout Options: Contact info & Delivery options */}
            {cartItems.length > 0 && !orderSuccess && (
              <div className="pt-2 space-y-3.5 border-t border-[var(--border)]">
                {/* Contact Information & Phone Verification */}
                {!user ? (
                  <div className="p-3.5 rounded-xl bg-surface border border-[var(--border)] space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] uppercase tracking-[0.08em] text-[var(--muted)] font-bold flex items-center gap-1.5">
                        <i className="ph ph-phone text-sm text-[var(--accent)]"></i>
                        {t('Contact & Phone Verification')}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setAuthMode('LOGIN');
                          setIsAuthRequiredOpen(true);
                        }}
                        className="text-[11px] text-[var(--accent)] hover:underline font-semibold flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        <i className="ph ph-sign-in text-xs"></i>
                        <span>{t('Sign In')}</span>
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[10.5px] font-semibold text-[var(--text)] mb-1">
                          {t('Phone Number')} <span className="text-red-400">*</span>
                        </label>
                        <div className={`flex items-center rounded-xl bg-surface-2 border overflow-hidden ${
                          phoneError ? 'border-red-500' : 'border-[var(--border)] focus-within:border-[var(--accent)]'
                        }`}>
                          <span className="px-2 text-[11px] text-[var(--muted)] select-none shrink-0 border-r border-[var(--border)]">+251</span>
                          <input
                            id="cart-phone-input"
                            type="tel"
                            value={guestPhone.startsWith('+251') ? guestPhone.slice(4) : guestPhone.replace(/[^\d]/g, '')}
                            onChange={(e) => {
                              const digits = e.target.value.replace(/[^\d]/g, '').slice(0, 9);
                              const fullPhone = digits ? `+251${digits}` : '+251';
                              setGuestPhone(fullPhone);
                              if (digits && digits.length >= 9 && typeof window !== 'undefined') {
                                try { localStorage.setItem('last_customer_phone', fullPhone); } catch {}
                              }
                              if (phoneError) setPhoneError(null);
                            }}
                            onFocus={() => {
                              if (!guestPhone || guestPhone === '+251') setGuestPhone('+251');
                            }}
                            placeholder="9XXXXXXXX"
                            maxLength={9}
                            inputMode="tel"
                            className="w-full px-2.5 py-2 text-xs text-[var(--text)] placeholder:text-[var(--muted)] bg-transparent focus:outline-none"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block text-[10.5px] font-semibold text-[var(--text)] mb-1">
                          {t('Your Name (Optional)')}
                        </label>
                        <input
                          type="text"
                          value={guestName}
                          onChange={(e) => setGuestName(e.target.value)}
                          placeholder={t('e.g. Abebe')}
                          className="w-full px-3 py-2 rounded-xl bg-surface-2 border border-[var(--border)] text-[var(--text)] text-xs placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none"
                        />
                      </div>
                    </div>

                    {phoneError && (
                      <p className="text-[11px] text-red-400 font-medium flex items-center gap-1">
                        <i className="ph ph-warning-circle text-xs"></i>
                        {phoneError}
                      </p>
                    )}
                    <p className="text-[10px] text-[var(--muted)] leading-tight">
                      {t('We will contact this number for delivery and order updates. No account required.')}
                    </p>
                  </div>
                ) : (
                  <div className="p-2.5 rounded-xl bg-[var(--accent-soft)]/20 border border-[var(--accent)]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 text-[var(--text)] min-w-0">
                      <i className="ph ph-shield-check text-base text-[var(--accent)] shrink-0"></i>
                      <div className="min-w-0">
                        <p className="font-semibold truncate">
                          {user.first_name || user.username} {user.phone ? `· ${user.phone}` : ''}
                        </p>
                        <p className="text-[10px] text-[var(--muted)]">{t('Using your saved account details')}</p>
                      </div>
                    </div>
                    {!user.phone && (
                      <div className="shrink-0 w-full sm:w-40">
                        <div className="flex items-center rounded-lg bg-surface border border-[var(--border)] overflow-hidden">
                          <span className="px-1.5 text-[10px] text-[var(--muted)] select-none shrink-0">+251</span>
                          <input
                            type="tel"
                            value={guestPhone.startsWith('+251') ? guestPhone.slice(4) : guestPhone.replace(/[^\d]/g, '')}
                            onChange={(e) => {
                              const digits = e.target.value.replace(/[^\d]/g, '').slice(0, 9);
                              const fullPhone = digits ? `+251${digits}` : '+251';
                              setGuestPhone(fullPhone);
                              if (digits && digits.length >= 9 && typeof window !== 'undefined') {
                                try { localStorage.setItem('last_customer_phone', fullPhone); } catch {}
                              }
                              if (phoneError) setPhoneError(null);
                            }}
                            onFocus={() => {
                              if (!guestPhone || guestPhone === '+251') setGuestPhone('+251');
                            }}
                            placeholder="9XXXXXXXX"
                            maxLength={9}
                            inputMode="tel"
                            className="w-full px-1.5 py-1 text-xs text-[var(--text)] bg-transparent focus:outline-none"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Fulfillment: all 3 compact pills side-by-side on one line */}
                <div className="space-y-1.5">
                  <span className="text-[10px] uppercase tracking-[0.08em] text-[var(--muted)] font-bold">
                    {t('How would you like it?')}
                  </span>
                  <div className="flex items-center gap-1 flex-nowrap w-full">
                    {([
                      { value: 'DELIVERY', label: t('Delivery'), icon: 'ph-moped', flexClass: 'shrink-0' },
                      { value: 'PICKUP', label: t('Store Pickup'), icon: 'ph-storefront', flexClass: 'shrink-0' },
                      { value: 'DINE_IN', label: t('Dine-In / Reserved Table'), icon: 'ph-fork-knife', flexClass: 'min-w-0 flex-1' },
                    ] as { value: OrderType; label: string; icon: string; flexClass: string }[]).map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        title={option.label}
                        onClick={() => setOrderType(option.value)}
                        aria-pressed={orderType === option.value}
                        className={`${option.flexClass} h-7 sm:h-8 inline-flex items-center justify-center gap-1 px-2 sm:px-2.5 rounded-full border text-[10px] sm:text-[10.5px] font-semibold leading-none transition-all active:scale-[0.98] cursor-pointer ${
                          orderType === option.value
                            ? 'bg-[var(--accent)] text-[var(--accent-contrast)] border-[var(--accent)] shadow-sm'
                            : 'bg-surface text-[var(--muted)] border-[var(--border)] hover:border-[var(--accent)] hover:text-[var(--accent)]'
                        }`}
                      >
                        <i className={`ph ${option.icon} text-[12px] shrink-0`}></i>
                        <span className="truncate">{option.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {orderType === 'DELIVERY' && (
                  <div className="p-3 rounded-xl bg-surface border border-[var(--border)] space-y-2.5 animate-fade-in overflow-hidden">
                    <label className="block text-[10px] uppercase tracking-[0.08em] text-[var(--muted)] font-bold leading-tight break-words">
                      {t('Delivery zone')}
                    </label>
                    <select
                      value={deliveryZoneId}
                      onChange={(e) => setDeliveryZoneId(e.target.value ? Number(e.target.value) : '')}
                      className="w-full px-3 py-2 rounded-xl bg-surface-2 border border-[var(--border)] text-[var(--text)] text-xs leading-tight focus:border-[var(--accent)] focus:outline-none break-words"
                    >
                      <option value="">{t('Choose your zone...')}</option>
                      {zones.map((zone) => (
                        <option key={zone.id} value={zone.id}>
                          {zone.name} — {birr} {Number(zone.delivery_fee_etb).toFixed(2)}
                        </option>
                      ))}
                    </select>

                    <label className="block text-[10px] uppercase tracking-[0.08em] text-[var(--muted)] font-bold mt-2 leading-tight break-words">
                      {t('Delivery address')}
                    </label>
                    <textarea
                      value={deliveryAddress}
                      onChange={(e) => setDeliveryAddress(e.target.value)}
                      rows={2}
                      placeholder={t('House, street, landmark...')}
                      className="w-full px-3 py-2 rounded-xl bg-surface-2 border border-[var(--border)] text-[var(--text)] text-xs placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none resize-none break-words"
                    />
                    {missingFulfillmentMessage && (
                      <p className="text-[11px] text-amber-500 dark:text-amber-400 leading-relaxed font-medium break-words">
                        {missingFulfillmentMessage}
                      </p>
                    )}
                  </div>
                )}

                {orderType === 'DINE_IN' && (
                  <div className="p-3 rounded-xl bg-surface border border-[var(--border)] space-y-2 animate-fade-in">
                    <label className="block text-[10px] uppercase tracking-[0.08em] text-[var(--muted)] font-bold">
                      {t('Table number or reservation code')}
                    </label>
                    <input
                      type="text"
                      value={tableNumber}
                      onChange={(e) => setTableNumber(e.target.value)}
                      placeholder={t('Table number or reservation code')}
                      className="w-full px-3 py-2 rounded-xl bg-surface-2 border border-[var(--border)] text-[var(--text)] text-xs placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none"
                    />
                  </div>
                )}

                {/* Order Scheduling (SRS FR-C6) */}
                <div className="p-3 rounded-xl bg-surface border border-[var(--border)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] uppercase tracking-[0.08em] text-[var(--muted)] font-bold flex items-center gap-1.5">
                      <i className="ph ph-clock text-sm text-[var(--accent)]"></i>
                      {t('Timing', 'የትዕዛዝ ሰዓት')}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => { setIsScheduled(false); setScheduledFor(''); }}
                        className={`h-6 px-2.5 rounded-full text-[10px] font-semibold border cursor-pointer ${
                          !isScheduled
                            ? 'bg-[var(--accent)] text-[var(--accent-contrast)] border-[var(--accent)]'
                            : 'bg-surface-2 text-[var(--muted)] border-[var(--border)]'
                        }`}
                      >
                        {t('ASAP', 'አሁን')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsScheduled(true)}
                        className={`h-6 px-2.5 rounded-full text-[10px] font-semibold border cursor-pointer ${
                          isScheduled
                            ? 'bg-[var(--accent)] text-[var(--accent-contrast)] border-[var(--accent)]'
                            : 'bg-surface-2 text-[var(--muted)] border-[var(--border)]'
                        }`}
                      >
                        {t('Schedule', 'ለበኋላ አስይዝ')}
                      </button>
                    </div>
                  </div>
                  {isScheduled && (
                    <div className="space-y-1">
                      <input
                        type="datetime-local"
                        value={scheduledFor}
                        onChange={(e) => setScheduledFor(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl bg-surface-2 border border-[var(--border)] text-[var(--text)] text-xs focus:border-[var(--accent)] focus:outline-none"
                      />
                      <p className="text-[10px] text-[var(--muted)]">
                        {t('Choose a time at least 15 minutes ahead within operating hours.', 'ከ15 ደቂቃ በኋላ እና በሥራ ሰዓት ውስጥ ያለ ጊዜ ይምረጡ።')}
                      </p>
                    </div>
                  )}
                </div>

                {/* Loyalty Points Redemption (SRS §14) */}
                {user && availableLoyaltyPoints > 0 && (
                  <label className="p-3 rounded-xl bg-surface border border-[var(--border)] flex items-center justify-between gap-2 cursor-pointer">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[var(--text)] flex items-center gap-1.5">
                        <i className="ph ph-star text-[var(--gold)]"></i>
                        <span>{t('Redeem Loyalty Points', 'የታማኝነት ነጥቦችን ይጠቀሙ')}</span>
                      </p>
                      <p className="text-[10px] text-[var(--muted)]">
                        {availableLoyaltyPoints} {t('pts available (1 pt = 1 ETB)', 'ነጥቦች አሉ (1 ነጥብ = 1 ብር)')}
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={redeemPoints}
                      onChange={(e) => setRedeemPoints(e.target.checked)}
                      className="w-4 h-4 rounded text-[var(--accent)] cursor-pointer"
                    />
                  </label>
                )}

                {isClosedStore && holidayReason && (
                  <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-400">
                    {t('Closed today:', 'ዛሬ ዝግ ነው፦')} {holidayReason}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Sticky Bottom Checkout Footer: Total & Pay to Order Button */}
          {cartItems.length > 0 && !orderSuccess && (
            <div className="p-4 sm:p-5 pb-[max(1rem,env(safe-area-inset-bottom))] bg-surface-2/95 backdrop-blur-md border-t border-[var(--border)] shrink-0 space-y-3 shadow-[0_-8px_20px_rgba(0,0,0,0.15)] z-20">
              {codePromoEvents.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={promoCode}
                      onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
                      placeholder={t('Promo code (optional)')}
                      className="flex-1 h-8 px-2.5 rounded-lg bg-surface border border-[var(--border)] text-[var(--text)] text-[11px] font-mono uppercase placeholder:normal-case focus:border-[var(--accent)] focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {codePromoEvents.map((ev) => (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={() => setPromoCode(ev.promo_code)}
                        className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]/40 hover:brightness-110 cursor-pointer"
                      >
                        {t('Use')} {ev.promo_code} ({ev.discount_percent}% {t('OFF')})
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-1 text-xs">
                <div className="flex items-center justify-between text-[var(--muted)]">
                  <span>{t('Subtotal')}:</span>
                  <span>{birr} {totalAmount.toFixed(2)}</span>
                </div>
                {discountAmount > 0 && bestPromo && (
                  <div className="flex items-center justify-between text-emerald-600 dark:text-emerald-400 font-semibold">
                    <span>{bestPromo.title} (-{bestPromo.percent}%):</span>
                    <span>-{birr} {discountAmount.toFixed(2)}</span>
                  </div>
                )}
                {pointsApplied > 0 && (
                  <div className="flex items-center justify-between text-emerald-600 dark:text-emerald-400 font-semibold">
                    <span>{t('Loyalty Points', 'የታማኝነት ነጥቦች')} (-{pointsApplied}):</span>
                    <span>-{birr} {pointsApplied.toFixed(2)}</span>
                  </div>
                )}
                {taxAmount > 0 && (
                  <div className="flex items-center justify-between text-[var(--muted)]">
                    <span>{t('Tax / VAT')} ({taxRatePercent}%):</span>
                    <span>{birr} {taxAmount.toFixed(2)}</span>
                  </div>
                )}
                {deliveryFee > 0 && (
                  <div className="flex items-center justify-between text-[var(--muted)]">
                    <span>{t('Delivery')}:</span>
                    <span>{birr} {deliveryFee.toFixed(2)}</span>
                  </div>
                )}
                <div className="flex items-center justify-between text-sm font-bold pt-1 border-t border-[var(--border)]/50">
                  <span className="text-[var(--text)]">{t('Total')}:</span>
                  <span className="text-[var(--accent)] text-lg font-display">{birr} {orderTotal.toFixed(2)}</span>
                </div>
              </div>

              {busyMode && !isBusyPaused && busyExtraPrep > 0 && (
                <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[11.5px] text-amber-300 flex items-center gap-2">
                  <i className="ph ph-hourglass-high text-base shrink-0"></i>
                  <span>
                    {language === 'am'
                      ? `አሁን ካፌው በሥራ ላይ ስለሆነ የዝግጅት ጊዜው +${busyExtraPrep} ደቂቃ ተጨምሯል።`
                      : `Busy kitchen hours: +${busyExtraPrep} min preparation buffer is currently applied.`}
                  </span>
                </div>
              )}

              {belowMinOrder && (
                <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-[11.5px] text-red-300">
                  {language === 'am'
                    ? `ዝቅተኛው የትዕዛዝ መጠን ${minOrderEtb.toFixed(2)} ብር ነው።`
                    : `Minimum order subtotal is ${minOrderEtb.toFixed(2)} ETB.`}
                </div>
              )}

              {exceedsMaxItems && (
                <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-[11.5px] text-red-300">
                  {language === 'am'
                    ? `በአንድ ትዕዛዝ ከ${maxItemsPerOrder} በላይ እቃዎች መያዝ አይቻልም።`
                    : `Maximum ${maxItemsPerOrder} total items allowed per order (currently ${totalCartQuantity}).`}
                </div>
              )}

              <button
                onClick={handleCheckoutClick}
                disabled={isSubmitting || isSendingOtp || isClosedStore || !fulfillmentReady || belowMinOrder || exceedsMaxItems}
                className="w-full py-3.5 px-6 rounded-full bg-[var(--accent)] hover:brightness-110 text-[var(--accent-contrast)] font-bold text-sm uppercase tracking-wider shadow-lg flex items-center justify-center gap-2 transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                <span>
                  {isSubmitting
                    ? t('Processing Order...')
                    : isSendingOtp
                    ? (language === 'am' ? 'የማረጋገጫ ኮድ በመላክ ላይ...' : t('Sending verification code...'))
                    : (language === 'am' ? 'ክፍያ ፈፅመው ይዘዙ' : t('Pay to Order'))}
                </span>
                <i className="ph ph-arrow-right text-base"></i>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Phone OTP Verification Modal */}
      <PhoneVerificationModal
        isOpen={isPhoneOtpModalOpen}
        onClose={() => setIsPhoneOtpModalOpen(false)}
        phone={normalizeEthiopianPhoneInput(user?.phone || guestPhone)}
        name={guestName}
        initialDebugOtp={phoneOtpDebugCode}
        initialSmsNote={phoneOtpSmsNote}
        onVerified={handlePhoneVerified}
        onChangePhone={() => {
          setIsPhoneOtpModalOpen(false);
          const el = document.getElementById('cart-phone-input');
          if (el) el.focus();
        }}
      />

      {/* Auth Modal: optional sign in or post-order registration to save details */}
      <AuthModal
        isOpen={isAuthRequiredOpen}
        onClose={() => setIsAuthRequiredOpen(false)}
        initialMode={authMode}
        promptMessage={
          authMode === 'REGISTER'
            ? t('Create an account with your phone number to save your details for next time.')
            : t('Sign in to automatically load your saved details and addresses.')
        }
        onSuccessCallback={() => {
          setIsAuthRequiredOpen(false);
        }}
      />

      {/* Chapa Mobile Payment Modal */}
      {activeOrder && (
        <PaymentModal
          isOpen={isPaymentModalOpen}
          onClose={() => setIsPaymentModalOpen(false)}
          orderId={activeOrder.id}
          orderNumber={activeOrder.orderNumber}
          totalAmountEtb={activeOrder.totalAmount}
          initialPhone={user?.phone || guestPhone}
          onPaymentComplete={handlePaymentComplete}
        />
      )}
    </>
  );
}
