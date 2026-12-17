'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import CartDrawer, { CartItem } from '../components/CartDrawer';
import AuthModal from '../components/AuthModal';
import ItemModal from '../components/ItemModal';
import AssistantChat from '../components/AssistantChat';
import OnboardingModal from '../components/OnboardingModal';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import LanguageToggle from '../components/LanguageToggle';
import ThemeToggle from '../components/ThemeToggle';
import { useMenu, MenuItem } from '../context/MenuContext';
import Slideshow, { Slide } from '../components/Slideshow';
import Reveal from '../components/Reveal';
import { apiFetch } from '../lib/api';
import { useCart, readLocalCart, saveLocalCart, clearLocalCart, MAX_CART_ITEM_QUANTITY } from '../lib/cart';
import {
    purgeLegacyTrackedCodes,
    readTrackedCodes,
    saveTrackedReservationCode,
    TRACKED_CODES_EVENT,
    TrackedCodes,
} from '../lib/trackedCodes';
import Link from 'next/link';
import EthiopianPhoneInput, { extractEthiopianDigits } from '../components/EthiopianPhoneInput';
import ReservationCalendarPicker, { formatReservationDateDisplay } from '../components/ReservationCalendarPicker';
import PhoneVerificationModal from '../components/PhoneVerificationModal';
import {
    formatTimeForLanguage,
    formatDateTimeForLanguage,
    formatOpeningHoursDisplay,
    formatCeremonyTimeDisplay,
    isWithinEthiopianOperatingHours,
} from '../utils/ethiopianTime';
import { useCafe, DEFAULT_HERO_SLIDES, DEFAULT_DINING_SLIDES } from '../context/CafeContext';
import ProfileDropdown from '../components/ProfileDropdown';
import NotificationsDropdown from '../components/NotificationsDropdown';
import CopyCodeButton from '../components/CopyCodeButton';
import { formatOrderType } from '../utils/translations';

const PENDING_RESERVATION_KEY = 'artisanal-reserve:pending-reservation';

export interface PendingReservationData {
    name: string;
    date_time: string;
    party_size: number | string;
    contact_phone: string;
    autoSubmit?: boolean;
}

const MAX_RESERVATION_DAYS = 28;

const getLocalMaxReservationDate = (): Date => {
    const max = new Date();
    max.setDate(max.getDate() + MAX_RESERVATION_DAYS);
    max.setHours(23, 59, 59, 999);
    return max;
};

const splitDateTime = (dateTime: string): { date: string; time: string } => {
    if (!dateTime || !dateTime.includes('T')) return { date: '', time: '' };
    const [date, rawTime] = dateTime.split('T');
    return { date: date || '', time: (rawTime || '').slice(0, 5) };
};

const getPendingReservation = (): PendingReservationData | null => {
    if (typeof window === 'undefined') return null;
    try {
        const raw = window.localStorage.getItem(PENDING_RESERVATION_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch {
        return null;
    }
};

const savePendingReservation = (data: PendingReservationData) => {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(PENDING_RESERVATION_KEY, JSON.stringify(data));
    } catch { /* ignore */ }
};

const clearPendingReservation = () => {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.removeItem(PENDING_RESERVATION_KEY);
    } catch { /* ignore */ }
};

export type { MenuItem };

export interface DeliveryZone {
    id: number;
    name: string;
    delivery_fee_etb: string;
}

interface TrackOrderSummary {
    order_number: string;
    status: string;
    order_type: string;
    table_number?: string;
    total_amount_etb: string;
    payment_state?: string;
    created_at: string;
    items?: Array<{ item_name: string; quantity: number }>;
}

interface TrackReservationSummary {
    id: number;
    order_code?: string;
    name: string;
    party_size: number;
    date_time: string;
    status: string;
    contact_phone?: string;
}

type TrackDetails =
    | { kind: 'ORDER'; order: TrackOrderSummary }
    | { kind: 'RESERVATION'; reservation: TrackReservationSummary };

/**
 * Render the server cart in the drawer's line shape.
 *
 * The saved cart stores ids and names only, so the drink's photo and description are
 * looked up from the menu already loaded on this page. A drink that left the menu falls
 * back to its stored name rather than rendering an empty row.
 */
function serverCartToCartItems(
    cart: { items: import('../lib/cart').ServerCartLine[] } | null,
    menu: MenuItem[]
): CartItem[] {
    if (!cart) return [];
    return cart.items.map((line) => {
        const menuItem = menu.find((item) => item.id === line.menu_item);
        return {
            lineKey: `server-${line.id}`,
            serverLineId: line.id,
            coffee: {
                id: line.menu_item,
                name: line.menu_item_name,
                price: menuItem?.base_price_etb ?? menuItem?.price ?? line.unit_price_etb,
                image_url: menuItem?.image_url ?? '',
            },
            quantity: line.quantity,
            temperature: line.temperature,
            milk: line.milk_choice,
            variant: line.variant_label
                ? { id: line.variant ?? 0, name: line.variant_label, price_modifier_etb: '0' }
                : null,
            addOns: line.add_on_labels.map((name, index) => ({ id: index, name })),
        };
    });
}

/** Section kicker shown above each heading — small, spaced, accent-coloured. */
function Kicker({ children }: { children: React.ReactNode }) {
    return (
        <p className="text-[12.5px] sm:text-[13px] uppercase tracking-[0.22em] font-semibold text-[var(--accent)]">
            {children}
        </p>
    );
}

export default function Home() {
    const router = useRouter();
    const { user, loading: authLoading, logout, sendPhoneOTP } = useAuth();
    const isSignedIn = !!user && !authLoading;
    const isStaff = user?.role === 'ADMIN' || user?.role === 'MANAGER';
    const { t, language, tCategory, tItem, tItemDescription, locale } = useLanguage();
    const { settings: cafeSettings, locations: cafeLocations, events: liveEvents, primaryLocation } = useCafe();
    const { items, menuStatus, fetchMenu } = useMenu();
    const [isCartOpen, setIsCartOpen] = useState(false);
    const [selectedItem, setSelectedItem] = useState<MenuItem | null>(null);
    const [isItemModalOpen, setIsItemModalOpen] = useState(false);
    const [initialAuthMode, setInitialAuthMode] = useState<'LOGIN' | 'REGISTER'>('LOGIN');
    const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
    const [authPromptMessage, setAuthPromptMessage] = useState<string | null>(null);
    const [postLoginRedirect, setPostLoginRedirect] = useState<string | null>(null);
    const [activeCat, setActiveCat] = useState('all');
    const [dietaryFilter, setDietaryFilter] = useState<string>('all');
    const [menuSort, setMenuSort] = useState<'featured' | 'popular' | 'price_asc' | 'price_desc' | 'newest'>('featured');
    const [menuSearch, setMenuSearch] = useState('');
    const [activeHolidayReason, setActiveHolidayReason] = useState<string | null>(null);
    const [qrTableBanner, setQrTableBanner] = useState<string | null>(null);
    const [isGuideOpen, setIsGuideOpen] = useState(false);
    const [bookingData, setBookingData] = useState<{ name: string; date_time: string; party_size: number | string; contact_phone: string }>({ name: '', date_time: '', party_size: 2, contact_phone: '' });
    const [bookingDate, setBookingDate] = useState('');
    const [bookingTime, setBookingTime] = useState('');
    const [bookingStatus, setBookingStatus] = useState<'IDLE' | 'LOADING' | 'SUCCESS' | 'ERROR'>('IDLE');
    // Code of the booking just made, so the customer can keep it and track the table.
    const [bookingCode, setBookingCode] = useState<string | null>(null);
    const [bookingError, setBookingError] = useState<string | null>(null);
    const [isReservationOtpOpen, setIsReservationOtpOpen] = useState(false);
    const [reservationOtpDebugCode, setReservationOtpDebugCode] = useState<string | null>(null);
    const [reservationOtpSmsNote, setReservationOtpSmsNote] = useState<string | null>(null);
    const [isSendingReservationOtp, setIsSendingReservationOtp] = useState(false);
    const pendingOtpReservationRef = useRef<typeof bookingData | null>(null);
    const isSubmittingReservationRef = useRef<boolean>(false);
    const [isOpenNow, setIsOpenNow] = useState<boolean>(() => isWithinEthiopianOperatingHours());

    useEffect(() => {
        const checkStoreStatus = async () => {
            try {
                const res = await apiFetch('/api/v1/restaurant-settings/', {
                    cache: 'no-store',
                });
                if (res.ok) {
                    const data = await res.json();
                    const backendOpen = data.is_currently_open !== undefined
                        ? Boolean(data.is_currently_open)
                        : (data.is_open !== false);
                    setIsOpenNow(backendOpen);
                    setActiveHolidayReason(data.active_holiday_reason || null);
                    return;
                }
            } catch {}

            setIsOpenNow(isWithinEthiopianOperatingHours());
        };

        const handleVisibilityOrFocus = () => {
            if (document.visibilityState === 'visible') {
                void checkStoreStatus();
            }
        };

        checkStoreStatus();
        const timer = setInterval(checkStoreStatus, 60000); // Check every minute
        window.addEventListener('focus', handleVisibilityOrFocus);
        document.addEventListener('visibilitychange', handleVisibilityOrFocus);
        return () => {
            clearInterval(timer);
            window.removeEventListener('focus', handleVisibilityOrFocus);
            document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
        };
    }, []);

    useEffect(() => {
        if (typeof window === 'undefined') return;
        const params = new URLSearchParams(window.location.search);
        const table = params.get('table')?.trim();
        if (table) {
            setQrTableBanner(table);
        }
    }, []);

    // Order tracking. This used to be a form that always printed a hardcoded
    // "BH-1024 ready for pickup" for any input, which told customers their order was
    // ready before it existed. It now asks the API about their actual orders.
    // Order and reservation tracking.
    const [trackMode, setTrackMode] = useState<'ORDER' | 'RESERVATION'>('ORDER');
    const [trackCode, setTrackCode] = useState('');
    const [trackResult, setTrackResult] = useState<string | null>(null);
    const [trackDetails, setTrackDetails] = useState<TrackDetails | null>(null);
    const [trackLink, setTrackLink] = useState<{ text: string; href: string } | null>(null);
    const [trackAuthPrompt, setTrackAuthPrompt] = useState(false);
    const [isTracking, setIsTracking] = useState(false);
    const [recentCodes, setRecentCodes] = useState<TrackedCodes>({});
    const wasSignedInRef = useRef(false);

    const refreshRecentCodes = useCallback(() => {
        if (typeof window === 'undefined') return;
        purgeLegacyTrackedCodes();
        if (!isSignedIn || !user?.id) {
            setRecentCodes({});
            return;
        }
        setRecentCodes(readTrackedCodes(user.id));
    }, [isSignedIn, user?.id]);

    useEffect(() => {
        refreshRecentCodes();
        if (wasSignedInRef.current && !isSignedIn) {
            setTrackCode('');
            setTrackDetails(null);
            setTrackResult(null);
            setTrackLink(null);
            setTrackAuthPrompt(false);
        }
        wasSignedInRef.current = isSignedIn;
    }, [refreshRecentCodes, isSignedIn]);

    useEffect(() => {
        if (typeof window === 'undefined') return;
        const onUpdated = () => refreshRecentCodes();
        window.addEventListener(TRACKED_CODES_EVENT, onUpdated);
        return () => window.removeEventListener(TRACKED_CODES_EVENT, onUpdated);
    }, [refreshRecentCodes]);

    const runTrackerLookup = useCallback(async (rawCode: string, explicitMode?: 'ORDER' | 'RESERVATION') => {
        const code = rawCode.trim().replace(/^#/, '');
        if (!code) {
            if (!user) {
                setInitialAuthMode('LOGIN');
                setIsAuthModalOpen(true);
            }
            return;
        }

        setIsTracking(true);
        setTrackResult(null);
        setTrackDetails(null);
        setTrackLink(null);
        setTrackAuthPrompt(false);

        const upper = code.toUpperCase();
        const isResCode = explicitMode === 'RESERVATION' || upper.startsWith('RES-');
        const tryResFirst = isResCode;
        let orderAuthRequired = false;

        try {
            const findReservation = async () => {
                const res = await apiFetch(`/api/v1/reservations/?search=${encodeURIComponent(code)}`);
                if (!res.ok) return null;
                const data = await res.json();
                const list = Array.isArray(data) ? data : data.results || [];
                return list.find(
                    (r: { order_code?: string; id: number }) =>
                        r.order_code?.toUpperCase() === upper || String(r.id) === code
                ) || null;
            };

            const findOrder = async () => {
                const res = await apiFetch(`/api/v1/orders/?search=${encodeURIComponent(code)}`);
                if (res.status === 401) {
                    orderAuthRequired = true;
                    return null;
                }
                if (!res.ok) return null;
                const data = await res.json();
                const orders = Array.isArray(data) ? data : data.results || [];
                return orders.find(
                    (order: { order_number?: string }) =>
                        order.order_number?.toUpperCase() === upper
                ) || null;
            };

            if (tryResFirst) {
                const resMatch = await findReservation();
                if (resMatch) {
                    setTrackMode('RESERVATION');
                    setTrackDetails({ kind: 'RESERVATION', reservation: resMatch });
                    if (user) {
                        const codeKey = resMatch.order_code || String(resMatch.id);
                        setTrackLink({ text: t('View in Account'), href: `/account?tab=reservations&highlight=${encodeURIComponent(codeKey)}` });
                    }
                    return;
                }
            }

            const orderMatch = await findOrder();
            if (orderMatch) {
                setTrackMode('ORDER');
                setTrackDetails({ kind: 'ORDER', order: orderMatch });
                if (user) {
                    setTrackLink({ text: t('View in Account'), href: `/account?tab=orders&highlight=${encodeURIComponent(orderMatch.order_number)}` });
                }
                return;
            }

            if (!tryResFirst) {
                const resMatch = await findReservation();
                if (resMatch) {
                    setTrackMode('RESERVATION');
                    setTrackDetails({ kind: 'RESERVATION', reservation: resMatch });
                    if (user) {
                        const codeKey = resMatch.order_code || String(resMatch.id);
                        setTrackLink({ text: t('View in Account'), href: `/account?tab=reservations&highlight=${encodeURIComponent(codeKey)}` });
                    }
                    return;
                }
            }

            if (orderAuthRequired && !user && !isResCode) {
                setTrackAuthPrompt(true);
                setTrackResult(t('Please sign in to view details for this order.'));
            } else if (isResCode) {
                setTrackResult(`${t('No reservation with that code on your account.')} (${code})`);
            } else if (upper.startsWith('ORD-') || upper.startsWith('BH')) {
                setTrackResult(`${t('No order with that code on your account.')} (${code})`);
            } else {
                setTrackResult(`${t('No order or reservation with that code on your account.')} (${code})`);
            }
        } catch {
            setTrackResult(t('We could not check that code right now. Please try again.'));
        } finally {
            setIsTracking(false);
        }
    }, [user, t]);

    const handleTrackSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        await runTrackerLookup(trackCode, trackMode);
    };

    useEffect(() => {
        if (typeof window === 'undefined') return;
        const handler = (event: Event) => {
            const detail = (event as CustomEvent<{ code?: string; mode?: 'ORDER' | 'RESERVATION' }>).detail;
            if (!detail?.code) return;
            refreshRecentCodes();
            setTrackCode(detail.code);
            if (detail.mode) setTrackMode(detail.mode);
            void runTrackerLookup(detail.code, detail.mode);
        };
        window.addEventListener('bunahub:track-code', handler);
        return () => window.removeEventListener('bunahub:track-code', handler);
    }, [refreshRecentCodes, runTrackerLookup]);

    // Signed-in customers get a cart in the database (it survives a refresh, a closed
    // tab and a second device). Guests keep theirs locally in the active tab session.
    const { cart: serverCart, addLine: addServerLine, setQuantity: setServerQuantity,
            removeLine: removeServerLine, clearCart: clearServerCart, syncGuestCart } =
        useCart(isSignedIn);
    // Guests start from whatever was left in localStorage so a refresh keeps the order.
    const [guestCart, setGuestCart] = useState<CartItem[]>([]);
    useEffect(() => { if (!isSignedIn) setGuestCart(readLocalCart() as CartItem[]); }, [isSignedIn]);

    const cartItems = isSignedIn ? serverCartToCartItems(serverCart, items) : guestCart;

    // Middleware sends signed-out visitors here with ?auth=login&redirect=/account —
    // honour it so the sign-in form actually opens (and remember where to go after).
    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const auth = params.get('auth');
        const redirect = params.get('redirect');
        if (redirect) setPostLoginRedirect(redirect);
        if (auth === 'login' || auth === 'register') {
            setInitialAuthMode(auth === 'register' ? 'REGISTER' : 'LOGIN');
            setIsAuthModalOpen(true);
        }
    }, []);

    // Staff can browse the customer storefront freely, and access the manager
    // dashboard anytime from the profile dropdown or via /manager.

    // On sign-in clear any leftover guest cart instead of auto-merging it, so a
    // customer account never receives items the user did not add while signed in.
    useEffect(() => {
        if (isSignedIn) {
            void syncGuestCart().then(() => setGuestCart([]));
        }
    }, [isSignedIn, syncGuestCart]);

    const handleBookingFieldChange = (field: keyof typeof bookingData, val: any) => {
        setBookingData(prev => {
            const next = { ...prev, [field]: val };
            savePendingReservation({ ...next, autoSubmit: false });
            return next;
        });
        if (field === 'party_size') {
            const count = Number(val);
            const phone = primaryLocation?.phone || cafeSettings.primary_phone || '+251 11 555 0148';
            if (!isNaN(count) && count > 6) {
                setBookingError(`${t('For parties larger than 6, please call us directly at')} ${phone}.`);
            } else if (bookingError && bookingError.includes(t('For parties larger than 6, please call us directly at'))) {
                setBookingError(null);
            }
        }
        if (field === 'date_time') {
            if (val) {
                const chosen = new Date(val);
                if (!isNaN(chosen.getTime()) && chosen.getTime() < Date.now()) {
                    setBookingError(t('Reservation time cannot be in the past. Please select an upcoming time.'));
                } else if (!isNaN(chosen.getTime()) && chosen.getTime() > getLocalMaxReservationDate().getTime()) {
                    setBookingError(t('Reservations can only be booked up to 28 days in advance.'));
                } else if (
                    bookingError &&
                    (bookingError.includes(t('Reservation time cannot be in the past')) ||
                     bookingError.includes(t('Reservations can only be booked up to 28 days in advance.')))
                ) {
                    setBookingError(null);
                }
            } else if (
                bookingError &&
                (bookingError.includes(t('Reservation time cannot be in the past')) ||
                 bookingError.includes(t('Reservations can only be booked up to 28 days in advance.')))
            ) {
                setBookingError(null);
            }
        }
    };

    const handleReservationDatePartChange = (nextDate: string, nextTime: string) => {
        setBookingDate(nextDate);
        setBookingTime(nextTime);
        if (bookingStatus === 'ERROR') {
            setBookingStatus('IDLE');
        }
        const combined = nextDate && nextTime ? `${nextDate}T${nextTime}` : '';
        handleBookingFieldChange('date_time', combined);
    };

    const executeReservation = async (
        dataToSubmit: typeof bookingData,
        overrideUser?: { id?: number } | null
    ) => {
        if (isSubmittingReservationRef.current) return false;
        isSubmittingReservationRef.current = true;
        setBookingStatus('LOADING');
        setBookingError(null);
        setBookingCode(null);
        const payload = {
            ...dataToSubmit,
            party_size: Math.max(1, parseInt(String(dataToSubmit.party_size), 10) || 1),
        };
        try {
            const res = await apiFetch('/api/v1/reservations/', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            if (res.ok) {
                setBookingStatus('SUCCESS');
                clearPendingReservation();
                try {
                    const created = await res.json();
                    const code = typeof created?.order_code === 'string' ? created.order_code : null;
                    setBookingCode(code);
                    const reservationUserId =
                        (typeof created?.user === 'number' ? created.user : created?.user?.id) ??
                        overrideUser?.id ??
                        user?.id;
                    if (code && reservationUserId) {
                        saveTrackedReservationCode(reservationUserId, code);
                        setRecentCodes(readTrackedCodes(reservationUserId));
                    }
                } catch {
                    setBookingCode(null);
                }
                const userName = user ? `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.username : dataToSubmit.name;
                const userPhone = user?.phone || dataToSubmit.contact_phone || '';
                setBookingDate('');
                setBookingTime('');
                setBookingData({
                    name: userName,
                    date_time: '',
                    party_size: 2,
                    contact_phone: userPhone,
                });
                setTimeout(() => setBookingStatus('IDLE'), 20000);
                setTimeout(() => {
                    const el = document.getElementById('booking-form') || document.getElementById('visit');
                    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }, 100);
                return true;
            } else {
                // The API explains why (slot full, party too large, past date) and can
                // suggest free times nearby - showing that beats a bare "failed".
                let message = t('That time is not available. Please try another.');
                let alternatives: string[] = [];
                try {
                    const data = await res.json();
                    const flat = Object.entries(data)
                        .filter(([key]) => key !== 'alternatives')
                        .map(([, value]) => (Array.isArray(value) ? value.join(' ') : String(value)))
                        .join(' ');
                    if (flat) message = flat;
                    if (Array.isArray(data.alternatives)) alternatives = data.alternatives;
                } catch { /* keep the generic message */ }
                setBookingError(
                    alternatives.length > 0
                        ? `${message} ${t('Free times nearby:')} ${alternatives.join(', ')}`
                        : message
                );
                setBookingStatus('ERROR');
                setTimeout(() => setBookingStatus('IDLE'), 8000);
                const el = document.getElementById('booking-form');
                if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                return false;
            }
        } catch {
            setBookingError(t('Network error. Please check your connection and try again.'));
            setBookingStatus('ERROR');
            setTimeout(() => setBookingStatus('IDLE'), 5000);
            return false;
        } finally {
            isSubmittingReservationRef.current = false;
        }
    };

    const handleAuthSuccess = async () => {
        setIsAuthModalOpen(false);
        setAuthPromptMessage(null);
        const pending = getPendingReservation();
        if (pending && pending.autoSubmit && !isSubmittingReservationRef.current) {
            const chosen = new Date(pending.date_time);
            if (!pending.date_time || isNaN(chosen.getTime()) || chosen.getTime() < Date.now()) {
                setBookingError(t('Reservation time cannot be in the past. Please select an upcoming time.'));
                setBookingStatus('ERROR');
            } else {
                void executeReservation(pending);
            }
        }
    };

    const handleReservationOtpVerified = async (verifiedUser: any) => {
        setIsReservationOtpOpen(false);
        const pendingPayload = pendingOtpReservationRef.current;
        pendingOtpReservationRef.current = null;
        if (pendingPayload) {
            await executeReservation(pendingPayload, verifiedUser);
        }
    };

    const handleBookingSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        // 1. Validate fields
        if (!bookingData.name.trim()) {
            setBookingError(t('Please enter your name.'));
            setBookingStatus('ERROR');
            return;
        }
        const phoneDigits = extractEthiopianDigits(bookingData.contact_phone);
        if (phoneDigits.length !== 9) {
            setBookingError(t('Enter a valid Ethiopian phone number starting with +2519 or +2517 (e.g. +251911234567).'));
            setBookingStatus('ERROR');
            return;
        }
        const normalizedPhone = `+251${phoneDigits}`;

        const combinedDateTime = bookingDate && bookingTime ? `${bookingDate}T${bookingTime}` : bookingData.date_time;
        if (!combinedDateTime || !bookingDate || !bookingTime) {
            setBookingError(t('Choose a date and time for the table.'));
            setBookingStatus('ERROR');
            return;
        }
        const chosen = new Date(combinedDateTime);
        if (isNaN(chosen.getTime()) || chosen.getTime() < Date.now()) {
            setBookingError(t('Reservation time cannot be in the past. Please select an upcoming time.'));
            setBookingStatus('ERROR');
            return;
        }
        if (chosen.getTime() > getLocalMaxReservationDate().getTime()) {
            setBookingError(t('Reservations can only be booked up to 28 days in advance.'));
            setBookingStatus('ERROR');
            return;
        }
        const partyCount = Math.max(1, parseInt(String(bookingData.party_size), 10) || 1);
        if (partyCount > 6) {
            const phone = primaryLocation?.phone || cafeSettings.primary_phone || '+251 11 555 0148';
            setBookingError(`${t('For parties larger than 6, please call us directly at')} ${phone}.`);
            setBookingStatus('ERROR');
            return;
        }

        const normalizedPayload = {
            ...bookingData,
            name: bookingData.name.trim(),
            contact_phone: normalizedPhone,
            date_time: combinedDateTime,
            party_size: partyCount,
        };

        // 2. If the visitor has not signed in / signed up yet, verify their phone
        // number via 6-digit SMS OTP first. Until verified, the reservation is
        // NOT placed in the database or sent to the admin dashboard.
        if (!user) {
            setBookingError(null);
            setBookingStatus('IDLE');
            setIsSendingReservationOtp(true);
            try {
                // Check slot availability first so we don't ask for OTP on a full/closed slot.
                const availParams = new URLSearchParams({
                    date: bookingDate,
                    time: bookingTime,
                    guests: String(partyCount),
                });
                const availRes = await apiFetch(`/api/v1/reservations/availability/?${availParams.toString()}`);
                if (availRes.ok) {
                    const availData = await availRes.json();
                    if (!availData.available) {
                        const reasonMessages: Record<string, string> = {
                            too_far_in_advance: t('Reservations can only be booked up to 28 days in advance.'),
                            past_date: t('Reservation time cannot be in the past. Please select an upcoming time.'),
                            fully_booked: t('That time is not available. Please try another.'),
                            outside_hours: t('Selected time is outside our opening hours.'),
                        };
                        const baseMsg = reasonMessages[availData.reason] || t('That time is not available. Please try another.');
                        const alts = Array.isArray(availData.alternatives) && availData.alternatives.length > 0
                            ? ` ${t('Free times nearby:')} ${availData.alternatives.join(', ')}`
                            : '';
                        setBookingError(`${baseMsg}${alts}`);
                        setBookingStatus('ERROR');
                        return;
                    }
                }

                pendingOtpReservationRef.current = normalizedPayload;
                const otpRes = await sendPhoneOTP(normalizedPhone, normalizedPayload.name);
                setReservationOtpDebugCode(otpRes?.debug_otp || null);
                setReservationOtpSmsNote(otpRes?.sms_note || null);
                setIsReservationOtpOpen(true);
            } catch (err: any) {
                const msg = err?.message || '';
                if (msg.includes('wait') || msg.includes('moment') || msg.includes('429')) {
                    pendingOtpReservationRef.current = normalizedPayload;
                    setIsReservationOtpOpen(true);
                } else {
                    pendingOtpReservationRef.current = null;
                    setBookingError(msg || t('Failed to send verification code. Please check your phone number.'));
                    setBookingStatus('ERROR');
                }
            } finally {
                setIsSendingReservationOtp(false);
            }
            return;
        }

        await executeReservation(normalizedPayload);
    };

    useEffect(() => {
        // Restore any saved reservation fields on load (within valid 28-day window)
        const pending = getPendingReservation();
        if (pending) {
            const parts = splitDateTime(pending.date_time || '');
            const chosen = pending.date_time ? new Date(pending.date_time) : null;
            const isValidSavedDate =
                chosen &&
                !isNaN(chosen.getTime()) &&
                chosen.getTime() >= Date.now() &&
                chosen.getTime() <= getLocalMaxReservationDate().getTime();
            if (isValidSavedDate) {
                setBookingDate(parts.date);
                setBookingTime(parts.time);
            }
            setBookingData(prev => ({
                name: pending.name || prev.name,
                date_time: isValidSavedDate ? pending.date_time : '',
                party_size: pending.party_size || prev.party_size,
                contact_phone: pending.contact_phone || prev.contact_phone,
            }));
        }
    }, []);

    useEffect(() => {
        if (!user || isSubmittingReservationRef.current) return;
        const pending = getPendingReservation();
        const userFullName = `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.username;
        if (pending) {
            const updated = {
                name: pending.name || userFullName,
                date_time: pending.date_time || '',
                party_size: pending.party_size || 2,
                contact_phone: pending.contact_phone || user.phone || '',
            };
            const parts = splitDateTime(updated.date_time);
            if (parts.date) setBookingDate(parts.date);
            if (parts.time) setBookingTime(parts.time);
            setBookingData(prev => ({
                ...prev,
                ...updated,
            }));

            if (pending.autoSubmit && !isSubmittingReservationRef.current) {
                const chosen = new Date(pending.date_time);
                if (!pending.date_time || isNaN(chosen.getTime()) || chosen.getTime() < Date.now()) {
                    savePendingReservation({ ...updated, autoSubmit: false });
                    setBookingError(t('Reservation time cannot be in the past. Please select an upcoming time.'));
                    setBookingStatus('ERROR');
                    const el = document.getElementById('booking-form');
                    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                } else {
                    void executeReservation(updated);
                }
            }
        } else if (user) {
            setBookingData(prev => {
                const nextName = prev.name || userFullName;
                const nextPhone = prev.contact_phone || user.phone || '';
                if (nextName !== prev.name || nextPhone !== prev.contact_phone) {
                    return { ...prev, name: nextName, contact_phone: nextPhone };
                }
                return prev;
            });
        }
    }, [user]);

    const canCustomizeItem = (item: MenuItem) => {
        const isBeverage = ['micro-lot-coffee', 'espresso-infusions', 'premium-tea'].includes(
            (item.category_slug || '').toLowerCase()
        );
        return isBeverage || (item.variants?.length ?? 0) > 0 || (item.add_ons?.length ?? 0) > 0;
    };

    const handleOpenItemModal = (item: MenuItem) => {
        setSelectedItem(item);
        setIsItemModalOpen(true);
    };

    const handleConfirmAddToCart = (
        item: MenuItem,
        quantity: number,
        temperature: string,
        milk: string,
        variant?: { id: number; name: string; price_modifier_etb: string } | null,
        addOns: { id: number; name: string; price_etb: string }[] = []
    ) => {
        const safeQuantity = Math.max(1, Math.min(MAX_CART_ITEM_QUANTITY, quantity));
        const newLine: CartItem = {
            lineKey: `guest-${item.id}-${temperature}-${milk}-${variant?.id ?? 'none'}-${addOns.map(a => a.id).sort().join('.')}`,
            coffee: {
                id: item.id,
                name: item.name,
                price: parseFloat(item.base_price_etb ?? item.price),
                image_url: item.image_url,
            },
            quantity: safeQuantity,
            temperature,
            milk,
            variant: variant ?? null,
            addOns
        };

        if (isSignedIn) {
            // The server merges identical lines itself, so this is a single call.
            void addServerLine({
                coffee: newLine.coffee,
                quantity: safeQuantity,
                temperature,
                milk,
                variant: variant ?? null,
                addOns
            });
        } else {
            setGuestCart(prev => {
                // Same drink + same options = one line with a higher quantity.
                const index = prev.findIndex(
                    (i) =>
                        i.coffee.id === item.id &&
                        i.temperature === temperature &&
                        i.milk === milk &&
                        (i.variant?.id ?? null) === (variant?.id ?? null) &&
                        (i.addOns || []).map(a => a.name).sort().join('|') ===
                            addOns.map(a => a.name).sort().join('|')
                );
                const next =
                    index === -1
                        ? [...prev, newLine]
                        : prev.map((existing, idx) =>
                              idx === index
                                  ? { ...existing, quantity: Math.min(MAX_CART_ITEM_QUANTITY, existing.quantity + safeQuantity) }
                                  : existing
                          );
                saveLocalCart(next as unknown as Parameters<typeof saveLocalCart>[0]);
                return next;
            });
        }
        setIsItemModalOpen(false);
        setIsCartOpen(true);
    };

    const handleChatAddToCart = (chatItem: { id: number; name: string; price: string; image_url?: string; available: boolean }) => {
        const full = items.find(i => i.id === chatItem.id);
        if (full) {
            if ((full.variants && full.variants.length > 0) || (full.add_ons && full.add_ons.length > 0)) {
                handleOpenItemModal(full);
            } else {
                handleConfirmAddToCart(full, 1, 'HOT', 'WHOLE_MILK');
            }
        } else {
            const fallback: MenuItem = {
                id: chatItem.id,
                name: chatItem.name,
                category_slug: 'micro-lot-coffee',
                category_name: 'Micro-Lot Coffee',
                description: '',
                base_price_etb: chatItem.price,
                price: chatItem.price,
                image_url: chatItem.image_url || '',
                is_signature: false,
                is_available: chatItem.available,
            };
            handleConfirmAddToCart(fallback, 1, 'HOT', 'WHOLE_MILK');
        }
    };

    const handleUpdateQty = (index: number, delta: number) => {
        const line = cartItems[index];
        if (!line) return;
        if (delta > 0 && line.quantity >= MAX_CART_ITEM_QUANTITY) return;
        const nextQty = Math.min(MAX_CART_ITEM_QUANTITY, line.quantity + delta);

        if (isSignedIn && line.serverLineId) {
            // Quantity 0 removes the line; the API treats it that way.
            void setServerQuantity(line.serverLineId, nextQty);
            return;
        }
        setGuestCart(prev => {
            const next = [...prev];
            if (nextQty <= 0) {
                next.splice(index, 1);
            } else {
                next[index] = { ...next[index], quantity: nextQty };
            }
            saveLocalCart(next as unknown as Parameters<typeof saveLocalCart>[0]);
            return next;
        });
    };

    const handleRemoveItem = (index: number) => {
        const line = cartItems[index];
        if (isSignedIn && line?.serverLineId) {
            void removeServerLine(line.serverLineId);
            return;
        }
        setGuestCart(prev => {
            const next = prev.filter((_, i) => i !== index);
            saveLocalCart(next as unknown as Parameters<typeof saveLocalCart>[0]);
            return next;
        });
    };

    const handleClearCart = () => {
        clearLocalCart();
        setGuestCart([]);
        void clearServerCart();
    };

    const birr = language === 'am' ? 'ብር' : 'Br';

    const filteredItems = items
        .filter((item) => {
            const matchesCategory = activeCat === 'all' || item.category_slug === activeCat;
            const itemTags = (item.dietary_tags || []).map((tag) => tag.toLowerCase());
            const isPopularItem = Boolean(item.is_popular || item.is_signature || (item.popularity_count ?? 0) >= 3);
            const matchesDietary =
                dietaryFilter === 'all' ||
                (dietaryFilter === 'special'
                    ? Boolean(item.is_daily_special)
                    : dietaryFilter === 'popular'
                    ? isPopularItem
                    : dietaryFilter === 'new'
                    ? Boolean(item.is_new)
                    : itemTags.includes(dietaryFilter));
            const q = menuSearch.toLowerCase().trim();
            if (!q) return matchesCategory && matchesDietary;
            const translatedName = tItem(item.name)?.toLowerCase() || '';
            const translatedDesc = tItemDescription(item.description)?.toLowerCase() || '';
            const rawName = (item.name || '').toLowerCase();
            const rawDesc = (item.description || '').toLowerCase();
            const catName = (item.category_name || '').toLowerCase();
            const tagsStr = [...(item.dietary_tags || []), ...(item.allergens || [])].join(' ').toLowerCase();
            const matchesSearch = rawName.includes(q) || translatedName.includes(q) ||
                rawDesc.includes(q) || translatedDesc.includes(q) ||
                catName.includes(q) || tagsStr.includes(q);
            return matchesCategory && matchesDietary && matchesSearch;
        })
        .sort((a, b) => {
            if (menuSort === 'price_asc') {
                return Number(a.price || a.base_price_etb || 0) - Number(b.price || b.base_price_etb || 0);
            }
            if (menuSort === 'price_desc') {
                return Number(b.price || b.base_price_etb || 0) - Number(a.price || a.base_price_etb || 0);
            }
            if (menuSort === 'popular') {
                const scoreA = (a.is_popular ? 1000 : 0) + (a.popularity_count ?? 0) + (a.is_signature ? 10 : 0);
                const scoreB = (b.is_popular ? 1000 : 0) + (b.popularity_count ?? 0) + (b.is_signature ? 10 : 0);
                return scoreB - scoreA;
            }
            if (menuSort === 'newest') {
                const newA = a.is_new ? 1 : 0;
                const newB = b.is_new ? 1 : 0;
                if (newA !== newB) return newB - newA;
                return b.id - a.id;
            }
            return 0;
        });

    const categories = Array.from(new Set(items.map(item => item.category_slug)))
        .filter(Boolean)
        .map(slug => {
            const item = items.find(item => item.category_slug === slug);
            return item ? { slug: item.category_slug, name: item.category_name } : null;
        })
        .filter(Boolean);

    const totalCartCount = cartItems.reduce((sum, item) => sum + item.quantity, 0);

    const heroSource =
        cafeSettings.hero_slides && cafeSettings.hero_slides.length > 0
            ? cafeSettings.hero_slides
            : DEFAULT_HERO_SLIDES;

    const diningSource =
        cafeSettings.dining_slides && cafeSettings.dining_slides.length > 0
            ? cafeSettings.dining_slides
            : DEFAULT_DINING_SLIDES;

    const heroSlides: Slide[] = heroSource.map((s) => ({
        src: s.src,
        alt: t(s.alt || 'Buna Hub cafe photograph'),
        caption: s.caption ? t(s.caption) : undefined,
    }));

    const diningSlides: Slide[] = diningSource.map((s) => ({
        src: s.src,
        alt: t(s.alt || 'Buna Hub cafe photograph'),
        caption: s.caption ? t(s.caption) : undefined,
    }));

    const navLinks = [
        { href: '#story', label: t('Story') },
        { href: '#menu', label: t('Menu') },
        { href: '#visit', label: t('Visit us') },
    ];

    return (
        <div className="relative">
            <div id="root" className="site-bg min-h-screen font-body text-[var(--text)] overflow-x-clip">

                {/* ======================= NAV ======================= */}
                <header className="sticky top-0 z-50 glass-bar border-b border-[var(--border)]">
                    <div className={`max-w-[1360px] mx-auto flex items-center justify-between gap-1.5 sm:gap-3 ${isStaff ? 'px-2.5 sm:px-6' : 'px-3.5 sm:px-6'} h-16`}>
                        <Link href="/?welcome=1" className="flex items-center gap-1.5 sm:gap-2.5 min-w-0 group">
                            <span className="w-8 h-8 sm:w-9 sm:h-9 shrink-0 rounded-full bg-[var(--accent-soft)] border border-[var(--accent)] flex items-center justify-center text-[var(--accent)] text-[15px] sm:text-[16px] group-hover:scale-105 transition-transform"><i className="ph ph-coffee-bean"></i></span>
                            <span className={`font-display ${isStaff ? 'text-[15px] xs:text-[17px] sm:text-[21px] max-w-[74px] xs:max-w-[120px]' : 'text-[18px] sm:text-[21px] max-w-[130px] xs:max-w-[180px]'} sm:max-w-none tracking-wide truncate`}>{t(cafeSettings.cafe_name || 'Buna Hub')}</span>
                        </Link>
                        <nav className="hidden md:flex items-center gap-6 lg:gap-8 text-[15px] font-medium text-[var(--muted)]">
                            {navLinks.map((link) => (
                                <a key={link.href} className="hover:text-[var(--accent)] transition-colors" href={link.href}>{link.label}</a>
                            ))}
                            {user && (
                                <Link className="hover:text-[var(--accent)] transition-colors" href="/account?tab=orders">{t('My Orders')}</Link>
                            )}
                            {!isStaff && user && (
                                <Link className="hover:text-[var(--accent)] transition-colors" href="/account">{t('Dashboard')}</Link>
                            )}
                        </nav>
                        <div className="flex items-center gap-1 sm:gap-2 shrink-0">
                            <ThemeToggle className={`flex ${isStaff ? 'h-8 w-8 sm:h-9 sm:w-9' : 'h-9 w-9'} shrink-0 cursor-pointer`} />
                            <LanguageToggle className={`flex ${isStaff ? 'h-8 sm:h-9 px-1.5 sm:px-3' : 'h-9 px-2 sm:px-3'} rounded-full border border-[var(--border)] text-[var(--muted)] text-[12px] sm:text-[13.5px] items-center gap-1 sm:gap-1.5 hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors shrink-0 cursor-pointer`} />
                            <button
                                type="button"
                                onClick={() => setIsCartOpen(true)}
                                className={`${isStaff ? 'h-8 sm:h-9 px-2 sm:px-4' : 'h-9 px-2.5 sm:px-4'} rounded-full border border-[var(--border)] text-[13px] sm:text-[14px] flex items-center gap-1 sm:gap-1.5 hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors shrink-0 cursor-pointer`}
                                aria-label={t('Open cart')}
                            >
                                <i className="ph ph-shopping-bag-open text-[16px]"></i>
                                <span className="hidden sm:inline">{t('Cart')}</span>
                                {totalCartCount > 0 && (
                                    <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-[11px] font-bold">
                                        {totalCartCount}
                                    </span>
                                )}
                            </button>
                            <NotificationsDropdown />
                            {isStaff ? (
                                <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
                                    <Link
                                        href="/manager"
                                        aria-label={t('Dashboard')}
                                        title={t('Manager Dashboard')}
                                        className="h-8 sm:h-9 w-8 sm:w-auto sm:px-3.5 rounded-full bg-[var(--accent-soft)] border border-[var(--accent)] text-[var(--accent)] font-bold text-[12.5px] sm:text-[13.5px] flex items-center justify-center gap-1.5 hover:bg-[var(--accent)] hover:text-[var(--accent-contrast)] transition-all shrink-0"
                                    >
                                        <i className="ph ph-gauge text-[16px]"></i>
                                        <span className="hidden sm:inline">{t('Dashboard')}</span>
                                    </Link>
                                    <ProfileDropdown
                                        onOpenSignIn={() => { setInitialAuthMode('LOGIN'); setIsAuthModalOpen(true); }}
                                        onOpenSignUp={() => { setInitialAuthMode('REGISTER'); setIsAuthModalOpen(true); }}
                                    />
                                </div>
                            ) : (
                                <div className="hidden md:flex shrink-0">
                                    <ProfileDropdown
                                        onOpenSignIn={() => { setInitialAuthMode('LOGIN'); setIsAuthModalOpen(true); }}
                                        onOpenSignUp={() => { setInitialAuthMode('REGISTER'); setIsAuthModalOpen(true); }}
                                    />
                                </div>
                            )}
                        </div>
                    </div>
                </header>

                {/* ======================= HOLIDAY & TABLE QR BANNERS ======================= */}
                {(activeHolidayReason || qrTableBanner) && (
                    <div className="px-4 sm:px-6 pt-3">
                        <div className="max-w-[1360px] mx-auto space-y-2">
                            {activeHolidayReason && (
                                <div className="px-4 py-2.5 rounded-xl bg-amber-500/15 border border-amber-500/35 text-amber-200 text-[13px] flex items-center justify-between gap-3">
                                    <span className="font-medium">
                                        {language === 'am' ? 'የበዓል / የመዝጊያ ማስታወቂያ፦ ' : 'Holiday Notice: '}
                                        {activeHolidayReason}
                                    </span>
                                </div>
                            )}
                            {qrTableBanner && (
                                <div className="px-4 py-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[13px] flex items-center justify-between gap-3">
                                    <span className="font-semibold">
                                        {language === 'am'
                                            ? `ለጠረጴዛ ${qrTableBanner} ትዕዛዝ እያዘጋጁ ነው (Dine-In QR)`
                                            : `Table ${qrTableBanner} QR Mode Active — Dine-In order will automatically tag Table ${qrTableBanner}`}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => setIsCartOpen(true)}
                                        className="px-3 py-1 rounded-full bg-emerald-500 text-black text-xs font-bold shrink-0"
                                    >
                                        {t('Open Cart')}
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {/* ======================= HERO (text + slideshow side by side) ======================= */}
                <section className="px-4 sm:px-6 pt-6 sm:pt-10">
                    <div className="max-w-[1360px] mx-auto grid lg:grid-cols-2 gap-6 lg:gap-12 items-center">
                        <div className="order-2 lg:order-1">
                            <div className="inline-flex items-center gap-2 text-[13.5px] text-[var(--muted)] flex-wrap" suppressHydrationWarning>
                                <span className={`w-2 h-2 rounded-full shrink-0 ${isOpenNow ? 'bg-emerald-500 animate-pulse' : 'bg-red-500'}`}></span>
                                <span>{isOpenNow ? t('Open today') : (language === 'am' ? 'በአሁኑ ሰዓት ዝግ ነው' : 'Closed right now')}</span>
                                <span>·</span>
                                <span className="font-mono">
                                    {formatOpeningHoursDisplay(primaryLocation?.opening_hours || cafeSettings.opening_hours, language)}
                                </span>
                                <span>·</span>
                                <span className="truncate max-w-[200px]">{primaryLocation ? `${t(primaryLocation.name)}, ${t(primaryLocation.city)}` : `${t('Piassa')}, ${t('Addis Ababa')}`}</span>
                            </div>
                            <h1 className="mt-4 font-display text-[36px] xs:text-[42px] sm:text-[58px] lg:text-[68px] leading-[1.05] tracking-tight">
                                {t(cafeSettings.cafe_name || 'Buna Hub').split(' ').map((word, i) => (
                                    <span key={`${word}-${i}`} className="word-in mr-3 last:mr-0" style={{ animationDelay: `${0.15 + i * 0.18}s` }}>{word}</span>
                                ))}
                            </h1>
                            <p className="mt-4 text-[15px] sm:text-[17px] lg:text-[19px] leading-relaxed text-[var(--muted)] max-w-[46ch]">
                                {t(cafeSettings.description || 'Artisanal Ethiopian single origins, handcrafted roasts, and traditional coffee ceremony in the heart of Addis Ababa.')}
                            </p>
                            <div className="mt-7 flex flex-wrap items-center gap-3">
                                <a href="#menu" className="h-12 px-7 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-[15px] sm:text-[16px] font-semibold flex items-center gap-2 hover:brightness-110 transition-all shadow-[var(--shadow)]">{t('View the Menu')} <i className="ph ph-arrow-down text-[15px]"></i></a>
                            </div>
                        </div>

                        <div className="order-1 lg:order-2">
                            <Slideshow
                                slides={heroSlides}
                                intervalMs={4500}
                                className="aspect-[4/3] sm:aspect-[16/10] lg:aspect-auto lg:h-[540px]"
                            />
                        </div>
                    </div>

                    {/* quick links — 2-up on phones, full row from sm up */}
                    <div className="max-w-[1360px] mx-auto grid grid-cols-2 sm:grid-cols-4 gap-2 mt-8">
                        <a href="#visit" className="h-auto sm:h-16 py-3 sm:py-0 rounded-[14px] bg-[var(--surface)] border border-[var(--border)] flex items-center gap-2.5 sm:gap-3 px-3 sm:px-4 hover:border-[var(--accent)] transition-colors min-w-0">
                            <span className="text-[var(--accent)] text-[20px] sm:text-[22px] shrink-0"><i className="ph ph-calendar-check"></i></span>
                            <span className="min-w-0"><span className="block text-[13.5px] sm:text-[15px] font-semibold leading-tight truncate">{t('Book')}</span><span className="block text-[11.5px] sm:text-[12.5px] text-[var(--muted)] truncate">{t('save a stool')}</span></span>
                        </a>
                        <a href="#menu" className="h-auto sm:h-16 py-3 sm:py-0 rounded-[14px] bg-[var(--surface)] border border-[var(--border)] flex items-center gap-2.5 sm:gap-3 px-3 sm:px-4 hover:border-[var(--accent)] transition-colors min-w-0">
                            <span className="text-[var(--accent)] text-[20px] sm:text-[22px] shrink-0"><i className="ph ph-book-open"></i></span>
                            <span className="min-w-0"><span className="block text-[13.5px] sm:text-[15px] font-semibold leading-tight truncate">{t('Menu')}</span><span className="block text-[11.5px] sm:text-[12.5px] text-[var(--muted)] truncate">{t('coffee, teas & bites')}</span></span>
                        </a>
                        <a href="#story" className="h-auto sm:h-16 py-3 sm:py-0 rounded-[14px] bg-[var(--surface)] border border-[var(--border)] flex items-center gap-2.5 sm:gap-3 px-3 sm:px-4 hover:border-[var(--accent)] transition-colors min-w-0">
                            <span className="text-[var(--accent)] text-[20px] sm:text-[22px] shrink-0"><i className="ph ph-scroll"></i></span>
                            <span className="min-w-0"><span className="block text-[13.5px] sm:text-[15px] font-semibold leading-tight truncate">{t('Story')}</span><span className="block text-[11.5px] sm:text-[12.5px] text-[var(--muted)] truncate">{t("from Kaldi's hills")}</span></span>
                        </a>
                        {isStaff ? (
                            <Link href="/manager" className="h-auto sm:h-16 py-3 sm:py-0 rounded-[14px] bg-[var(--accent-soft)] border border-[var(--accent)] text-[var(--accent)] flex items-center gap-2.5 sm:gap-3 px-3 sm:px-4 hover:brightness-110 transition-all font-semibold min-w-0">
                                <span className="text-[var(--accent)] text-[20px] sm:text-[22px] shrink-0"><i className="ph ph-gauge"></i></span>
                                <span className="min-w-0"><span className="block text-[13.5px] sm:text-[15px] font-bold leading-tight truncate">{t('Dashboard')}</span><span className="block text-[11.5px] sm:text-[12.5px] opacity-80 truncate">{t('admin & orders')}</span></span>
                            </Link>
                        ) : user ? (
                            <Link href="/account?tab=orders" className="h-auto sm:h-16 py-3 sm:py-0 rounded-[14px] bg-[var(--surface)] border border-[var(--border)] flex items-center gap-2.5 sm:gap-3 px-3 sm:px-4 hover:border-[var(--accent)] transition-colors min-w-0">
                                <span className="text-[var(--accent)] text-[20px] sm:text-[22px] shrink-0"><i className="ph ph-receipt"></i></span>
                                <span className="min-w-0"><span className="block text-[13.5px] sm:text-[15px] font-semibold leading-tight truncate">{t('My Orders')}</span><span className="block text-[11.5px] sm:text-[12.5px] text-[var(--muted)] truncate">{t('track & reorder')}</span></span>
                            </Link>
                        ) : (
                            <button
                                type="button"
                                onClick={() => { setInitialAuthMode('LOGIN'); setIsAuthModalOpen(true); }}
                                className="h-auto sm:h-16 py-3 sm:py-0 rounded-[14px] bg-[var(--surface)] border border-[var(--border)] flex items-center gap-2.5 sm:gap-3 px-3 sm:px-4 hover:border-[var(--accent)] transition-colors text-left cursor-pointer min-w-0"
                            >
                                <span className="text-[var(--accent)] text-[20px] sm:text-[22px] shrink-0"><i className="ph ph-user-circle"></i></span>
                                <span className="min-w-0"><span className="block text-[13.5px] sm:text-[15px] font-semibold leading-tight truncate">{t('Sign In / Sign Up')}</span><span className="block text-[11.5px] sm:text-[12.5px] text-[var(--muted)] truncate">{t('orders & profile')}</span></span>
                            </button>
                        )}
                    </div>
                </section>

                <main>
                    {/* ======================= LIVE EVENTS, ADS & DISCOUNTS ======================= */}
                    {liveEvents.length > 0 && (
                        <section className="px-4 sm:px-6 pt-10 pb-2">
                            <div className="max-w-[1360px] mx-auto">
                                <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                                    <div>
                                        <Kicker>{t('Events & Special Offers')}</Kicker>
                                        <h2 className="font-display text-[24px] sm:text-[30px] leading-tight mt-1">
                                            {t("What's Happening at Buna Hub")}
                                        </h2>
                                    </div>
                                </div>
                                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                                    {liveEvents.map((ev) => (
                                        <div
                                            key={ev.id}
                                            className="rounded-[18px] bg-[var(--surface)] border border-[var(--accent)]/40 overflow-hidden shadow-[var(--shadow)] flex flex-col justify-between"
                                        >
                                            {ev.image_url && (
                                                <div className="h-44 w-full overflow-hidden border-b border-[var(--border)] bg-[var(--surface-2)]">
                                                    <img
                                                        src={ev.image_url}
                                                        alt={ev.title}
                                                        className="w-full h-full object-cover"
                                                    />
                                                </div>
                                            )}
                                            <div className="p-5 flex-1 flex flex-col justify-between gap-4">
                                                <div className="space-y-2">
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider bg-[var(--accent)] text-[var(--accent-contrast)]">
                                                            {ev.badge_text || (ev.discount_percent > 0 ? `${ev.discount_percent}% ${t('OFF')}` : t(ev.kind))}
                                                        </span>
                                                        {ev.discount_percent > 0 && (
                                                            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                                                                {ev.promo_code ? `${t('Code')}: ${ev.promo_code}` : t('Auto-applied at checkout')}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <h3 className="font-display text-[20px] leading-snug text-[var(--text)]">
                                                        {ev.title}
                                                    </h3>
                                                    {ev.subtitle && (
                                                        <p className="text-[13.5px] text-[var(--muted)] leading-relaxed">
                                                            {ev.subtitle}
                                                        </p>
                                                    )}
                                                    {Number(ev.min_order_etb || 0) > 0 && (
                                                        <p className="text-[12px] text-[var(--gold)] font-medium">
                                                            {t('Min. order')}: {Number(ev.min_order_etb).toFixed(0)} {language === 'am' ? 'ብር' : 'ETB'}
                                                        </p>
                                                    )}
                                                </div>
                                                <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border)]/60">
                                                    {ev.ends_at ? (
                                                        <span className="text-[11.5px] text-[var(--muted)]">
                                                            {t('Ends')}: {new Date(ev.ends_at).toLocaleDateString(locale, { month: 'short', day: 'numeric' })}
                                                        </span>
                                                    ) : (
                                                        <span className="text-[11.5px] text-[var(--muted)]">{t('Limited time')}</span>
                                                    )}
                                                    <a
                                                        href={ev.cta_href || '#menu'}
                                                        className="px-4 py-1.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]/40 text-[12.5px] font-bold hover:bg-[var(--accent)] hover:text-[var(--accent-contrast)] transition-all"
                                                    >
                                                        {t(ev.cta_label || 'Order Now')}
                                                    </a>
                                                </div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        </section>
                    )}

                    {/* ======================= STORY (image + text, side by side) ======================= */}
                    <section id="story" className="scroll-mt-20 px-4 sm:px-6 py-16 sm:py-24">
                        <div className="max-w-[1360px] mx-auto">
                            <Reveal className="max-w-2xl">
                                <Kicker>{t('Our Story')}</Kicker>
                                <h2 className="mt-3 font-display text-[34px] sm:text-[44px] leading-[1.08]">
                                    {t('Roasted over glowing coals,')}<br />{t('brewed in the clay jebena.')}
                                </h2>
                            </Reveal>

                            <div className="mt-10 sm:mt-14 grid md:grid-cols-2 gap-8 lg:gap-14 items-center">
                                <Reveal>
                                    <figure className="grain bg-[var(--surface)] border border-[var(--border)] rounded-[18px] p-2.5 shadow-[var(--shadow)]">
                                        <img
                                            src="/images/ethiopian_roasting.jpg"
                                            alt={t('Woman roasting fresh coffee beans in a traditional pan over hot coals')}
                                            decoding="async"
                                            loading="lazy"
                                            className="w-full aspect-[4/3] object-cover rounded-[12px]"
                                        />
                                    </figure>
                                </Reveal>
                                <Reveal delay={120}>
                                    <h3 className="font-display text-[26px] sm:text-[30px] leading-snug">{t('Where it all began')}</h3>
                                    <p className="mt-4 text-[16.5px] leading-[1.75] text-[var(--muted)]">
                                        {t('Coffee began in the highlands of Kaffa — beans washed by hand, roasted over charcoal, and brewed in a black clay jebena.')}
                                    </p>
                                    <p className="mt-4 text-[16.5px] leading-[1.75] text-[var(--muted)]">
                                        {t('Every afternoon the pan comes out. Whoever is seated nearby gets the first cup.')}
                                    </p>
                                </Reveal>
                            </div>

                            <Reveal className="mt-14">
                                <blockquote className="linen-sheet bg-[var(--surface)] border border-[var(--border)] px-6 sm:px-10 py-9">
                                    <p className="font-display italic text-[24px] sm:text-[27px] leading-[1.35]">
                                        {language === 'am' ? '«ኑ ቡና እንጠጣ!»' : '“Come, let’s drink coffee!”'}
                                        <span className="block mt-3 not-italic font-body text-[15px] text-[var(--muted)]">
                                            {t('— Traditional Ethiopian hospitality offered to every guest, a celebration of warmth and friendship never rushed through.')}
                                        </span>
                                    </p>
                                </blockquote>
                            </Reveal>

                            <div className="mt-14 grid md:grid-cols-2 gap-8 lg:gap-14 items-center">
                                <Reveal className="md:order-2">
                                    <figure className="grain bg-[var(--surface)] border border-[var(--border)] rounded-[18px] p-2.5 shadow-[var(--shadow)]">
                                        <Slideshow
                                            slides={diningSlides}
                                            intervalMs={4500}
                                            className="w-full aspect-[4/3]"
                                            rounded="rounded-[12px]"
                                        />
                                    </figure>
                                </Reveal>
                                <Reveal delay={120} className="md:order-1">
                                    <h3 className="font-display text-[26px] sm:text-[30px] leading-snug">{t('From roasting pan to artisanal kitchen')}</h3>
                                    <p className="mt-4 text-[16.5px] leading-[1.75] text-[var(--muted)]">
                                        {t('Three rounds — abol, tona, and baraka — paired with freshly prepared artisanal smash burgers and wood-fired pizza. Staying for the third is how strangers become regulars.')}
                                    </p>
                                    <p className="mt-4 text-[16.5px] leading-[1.75] text-[var(--muted)]">
                                        {t('Our own roastery sits behind the counter, while our kitchen prepares Addis Ababa comfort food with local prime ingredients.')}
                                    </p>
                                </Reveal>
                            </div>
                        </div>
                    </section>

                    {/* ======================= MENU ======================= */}
                    <section id="menu" className="scroll-mt-20 px-4 sm:px-6 py-16 sm:py-20">
                        <div className="max-w-[1360px] mx-auto">
                            <Reveal className="max-w-2xl">
                                <Kicker>{t('Menu')}</Kicker>
                                <h2 className="mt-3 font-display text-[34px] sm:text-[44px] leading-tight">{t('Laid out like dishes on the table')}</h2>
                                <p className="mt-3 text-[16.5px] text-[var(--muted)] max-w-[62ch]">
                                    {t('Handcrafted coffees, teas, and fresh kitchen specialties. Prices in birr, taxes included — our traditional ceremony is always poured fresh.')}
                                </p>
                            </Reveal>

                            {/* Interactive Search & Category Filter Controls */}
                            <div className="mt-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                                {/* Search input */}
                                <div className="relative w-full sm:max-w-xs">
                                    <i className="ph ph-magnifying-glass absolute left-3.5 top-1/2 -translate-y-1/2 text-[17px] text-[var(--muted)]"></i>
                                    <input
                                        type="text"
                                        value={menuSearch}
                                        onChange={(e) => setMenuSearch(e.target.value)}
                                        placeholder={t('Search coffee, burgers, pizza...')}
                                        className="w-full h-10 pl-9 pr-9 rounded-full bg-[var(--surface)] border border-[var(--border)] text-[14px] text-[var(--text)] placeholder:text-[var(--muted)] focus:outline-none focus:border-[var(--accent)] transition-colors shadow-sm"
                                    />
                                    {menuSearch && (
                                        <button
                                            onClick={() => setMenuSearch('')}
                                            aria-label={t('Clear search')}
                                            className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--text)] transition-colors"
                                        >
                                            <i className="ph ph-x-circle text-[16px]"></i>
                                        </button>
                                    )}
                                </div>

                                {/* Category chips */}
                                <div className="-mx-4 px-4 sm:mx-0 sm:px-0 overflow-x-auto no-scrollbar">
                                    <div className="flex flex-nowrap sm:flex-wrap items-center gap-2 w-max sm:w-auto">
                                        <button onClick={() => setActiveCat('all')} className={`chip h-9 px-4 rounded-full text-[13.5px] sm:text-[14px] transition-colors ${activeCat === 'all' ? 'chip-active' : ''}`}>{t('All')}</button>
                                        {categories.map((cat, idx) => cat && (
                                            <button key={cat.slug || idx} onClick={() => setActiveCat(cat.slug)} className={`chip h-9 px-4 rounded-full text-[13.5px] sm:text-[14px] transition-colors ${activeCat === cat.slug ? 'chip-active' : ''}`}>{tCategory(cat.name)}</button>
                                        ))}
                                    </div>
                                </div>
                            </div>

                            {/* Dietary, Popular, New & Sort bar */}
                            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                {[
                                    { id: 'all', label: language === 'am' ? 'ሁሉም አይነቶች' : 'All Dietary' },
                                    { id: 'popular', label: language === 'am' ? 'ተወዳጅ' : 'Popular' },
                                    { id: 'new', label: language === 'am' ? 'አዲስ' : 'New' },
                                    { id: 'special', label: language === 'am' ? 'የዕለቱ ልዩ' : 'Daily Specials' },
                                    { id: 'vegan', label: language === 'am' ? 'ቪጋን / ጾም' : 'Vegan' },
                                    { id: 'vegetarian', label: language === 'am' ? 'ቬጀቴሪያን' : 'Vegetarian' },
                                    { id: 'gluten-free', label: language === 'am' ? 'ግሉተን የሌለው' : 'Gluten-Free' },
                                    { id: 'dairy-free', label: language === 'am' ? 'ወተት የሌለው' : 'Dairy-Free' },
                                    { id: 'spicy', label: language === 'am' ? 'ቅመም' : 'Spicy' },
                                ].map((pill) => (
                                    <button
                                        key={pill.id}
                                        type="button"
                                        onClick={() => setDietaryFilter(pill.id)}
                                        className={`px-3 py-1 rounded-full text-[11.5px] font-semibold border transition-colors ${
                                            dietaryFilter === pill.id
                                                ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]'
                                                : 'bg-[var(--surface)] border-[var(--border)] text-[var(--muted)] hover:border-[var(--accent)]/50'
                                        }`}
                                    >
                                        {pill.label}
                                    </button>
                                ))}
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                    <label htmlFor="menu-sort-select" className="text-[11.5px] font-semibold text-[var(--muted)]">
                                        {t('Sort')}:
                                    </label>
                                    <select
                                        id="menu-sort-select"
                                        value={menuSort}
                                        onChange={(e) => setMenuSort(e.target.value as typeof menuSort)}
                                        className="h-8 px-2.5 rounded-full bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] text-[11.5px] font-semibold focus:border-[var(--accent)] focus:outline-none cursor-pointer"
                                    >
                                        <option value="featured">{t('Featured')}</option>
                                        <option value="popular">{t('Most Popular')}</option>
                                        <option value="price_asc">{t('Price: Low to High')}</option>
                                        <option value="price_desc">{t('Price: High to Low')}</option>
                                        <option value="newest">{t('Newest')}</option>
                                    </select>
                                </div>
                            </div>

                            {menuStatus === 'loading' && items.length === 0 ? (
                                <div aria-busy="true" aria-label={t('Loading menu')} className="mt-8 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 pb-8">
                                    {Array.from({ length: 8 }).map((_, index) => (
                                        <div key={index} className="rounded-[20px] bg-[var(--surface)] border border-[var(--border)] p-4 animate-pulse">
                                            <div className="w-full aspect-[16/10] rounded-[14px] bg-[var(--surface-2)]" />
                                            <div className="mt-3 h-4 w-2/3 rounded-full bg-[var(--surface-2)]" />
                                            <div className="mt-2 h-3 w-full rounded-full bg-[var(--surface-2)]" />
                                            <div className="mt-4 h-9 w-full rounded-full bg-[var(--surface-2)]" />
                                        </div>
                                    ))}
                                </div>
                            ) : menuStatus === 'error' && items.length === 0 ? (
                                <div className="text-center text-[var(--muted)] py-14 col-span-full">
                                    <i className="ph ph-warning-circle text-[36px] text-[var(--muted)]/60 mb-2"></i>
                                    <p className="text-[20px] font-display text-[var(--text)]">{t('We could not load the menu.')}</p>
                                    <p className="mt-2 text-[14.5px]">{t('Check your connection and try again in a moment.')}</p>
                                    <button
                                        onClick={() => { void fetchMenu(); }}
                                        className="mt-4 px-5 py-2 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-[13.5px] font-semibold hover:brightness-110 transition-all"
                                    >
                                        {t('Try again')}
                                    </button>
                                </div>
                            ) : filteredItems.length === 0 ? (
                                <div className="text-center text-[var(--muted)] py-14 col-span-full">
                                    <i className="ph ph-magnifying-glass text-[36px] text-[var(--muted)]/60 mb-2"></i>
                                    <p className="text-[20px] font-display text-[var(--text)]">{t('No menu items found.')}</p>
                                    <p className="mt-2 text-[14.5px]">
                                        {menuSearch ? t('Try clearing your search query or choosing another category.') : t('The menu is empty right now. Please check back soon.')}
                                    </p>
                                    {menuSearch && (
                                        <button
                                            onClick={() => { setMenuSearch(''); setActiveCat('all'); }}
                                            className="mt-4 px-4 py-2 rounded-full border border-[var(--border)] text-[13.5px] text-[var(--accent)] hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] transition-colors"
                                        >
                                            {t('Reset Filters & Show All Orders').replace('Orders', 'Items')}
                                        </button>
                                    )}
                                </div>
                            ) : (
                                <>
                                    {/* ================= MOBILE SETUP (< sm) ================= */}
                                    {/* pb-24 keeps the last card clear of the floating chat button */}
                                    <div className="mt-8 sm:hidden flex flex-col gap-3 pb-24">
                                        {filteredItems.map((item) => {
                                            const itemImg = (item as any).image_display || item.image_url || '/images/ethiopian_pizza_cafe_2.jpg';
                                            const isAvailableNow = item.is_available_now !== false && item.is_available !== false;
                                            return (
                                                <div
                                                    key={item.id}
                                                    onClick={() => handleOpenItemModal(item)}
                                                    className="dish-card p-3 rounded-[18px] bg-[var(--surface)] border border-[var(--border)] active:scale-[0.99] transition-transform flex flex-row items-center gap-3 cursor-pointer hover:border-[var(--accent)]/60"
                                                >
                                                    {/* Mobile Thumbnail - 96px, crystal clear, unclipped, rounded corners */}
                                                    <div className="w-24 h-24 rounded-[14px] overflow-hidden border border-[var(--border)] shrink-0 relative bg-[var(--surface-2,var(--surface))] shadow-sm">
                                                        <img
                                                            src={itemImg}
                                                            alt={tItem(item.name)}
                                                            loading="lazy"
                                                            onError={(e) => {
                                                                (e.currentTarget as HTMLImageElement).src = 'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?w=800';
                                                            }}
                                                            className="w-full h-full object-cover"
                                                        />
                                                        {item.is_signature && (
                                                            <div className="absolute top-1.5 left-1.5 bg-amber-500 text-white rounded-full p-1 shadow-sm">
                                                                <i className="ph ph-star text-[9.5px]"></i>
                                                            </div>
                                                        )}
                                                    </div>

                                                    {/* Mobile Content Details */}
                                                    <div className="flex-1 min-w-0 flex flex-col justify-between py-0.5">
                                                        <div>
                                                            {item.category_name && (
                                                                <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--muted)] block truncate">
                                                                    {tCategory(item.category_name)}
                                                                </span>
                                                            )}
                                                            <div className="flex items-start justify-between gap-1.5 mt-0.5">
                                                                <h4 className="font-display text-[15.5px] leading-snug text-[var(--text)] font-semibold line-clamp-1">
                                                                    {tItem(item.name)}
                                                                </h4>
                                                                <span className="font-mono text-[14px] font-bold text-[var(--gold)] whitespace-nowrap shrink-0">
                                                                    {parseFloat(item.price)} {birr}
                                                                </span>
                                                            </div>
                                                            <p className="mt-1 text-[12px] leading-snug text-[var(--muted)] line-clamp-2">
                                                                {tItemDescription(item.description)}
                                                            </p>
                                                            {(item.is_daily_special || item.is_popular || item.is_new || (item.available_from && item.available_until) || (item.dietary_tags && item.dietary_tags.length > 0)) && (
                                                                <div className="mt-1.5 flex flex-wrap gap-1">
                                                                    {item.is_popular && (
                                                                        <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-400 text-[9.5px] font-bold">
                                                                            {t('Popular')}
                                                                        </span>
                                                                    )}
                                                                    {item.is_new && (
                                                                        <span className="px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-400 text-[9.5px] font-bold">
                                                                            {t('New')}
                                                                        </span>
                                                                    )}
                                                                    {item.is_daily_special && (
                                                                        <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-400 text-[9.5px] font-bold">
                                                                            {t('Special')}
                                                                        </span>
                                                                    )}
                                                                    {item.available_from && item.available_until && (
                                                                        <span className="px-1.5 py-0.5 rounded bg-[var(--surface-2)] text-[var(--muted)] text-[9.5px] font-mono">
                                                                            {item.available_from.slice(0, 5)}–{item.available_until.slice(0, 5)}
                                                                        </span>
                                                                    )}
                                                                    {(item.dietary_tags || []).slice(0, 2).map((tag) => (
                                                                        <span key={tag} className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 text-[9.5px] font-medium">
                                                                            {t(tag)}
                                                                        </span>
                                                                    ))}
                                                                </div>
                                                            )}
                                                        </div>

                                                        <div className="mt-2.5 flex items-center justify-between">
                                                            {!isAvailableNow ? (
                                                                <span className="text-[10.5px] text-red-400 font-semibold">
                                                                    {language === 'am' ? 'ከሰዓት ውጭ' : 'Outside hours'}
                                                                </span>
                                                            ) : canCustomizeItem(item) ? (
                                                                <span className="text-[10.5px] text-[var(--accent)] font-medium">
                                                                    {t('Tap to customize')}
                                                                </span>
                                                            ) : (
                                                                <span className="text-[10.5px] text-[var(--muted)] font-medium">
                                                                    {t('Ready to add')}
                                                                </span>
                                                            )}
                                                            <button
                                                                disabled={!isAvailableNow}
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    if (!isAvailableNow) return;
                                                                    if (canCustomizeItem(item)) {
                                                                        handleOpenItemModal(item);
                                                                    } else {
                                                                        handleConfirmAddToCart(item, 1, 'N/A', 'N/A', null, []);
                                                                    }
                                                                }}
                                                                className="h-8 px-3 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-[12px] font-semibold flex items-center gap-1 active:scale-95 transition-transform shadow-sm disabled:opacity-40 disabled:cursor-not-allowed"
                                                            >
                                                                <i className="ph ph-shopping-bag text-[12px]"></i>
                                                                <span>{isAvailableNow ? t('Add') : t('Unavailable')}</span>
                                                            </button>
                                                        </div>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>

                                    {/* ================= WEBSITE DISPLAY (sm+) ================= */}
                                    {/* Refined medium-sized cards for balanced, beautiful food & drink display */}
                                    <div className="mt-8 hidden sm:grid sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 sm:gap-4.5 pb-8">
                                        {filteredItems.map((item) => {
                                            const itemImg = (item as any).image_display || item.image_url || '/images/ethiopian_pizza_cafe_2.jpg';
                                            const isAvailableNow = item.is_available_now !== false && item.is_available !== false;
                                            return (
                                                <div
                                                    key={item.id}
                                                    onClick={() => handleOpenItemModal(item)}
                                                    className="dish-card p-3.5 sm:p-4 flex flex-col justify-between rounded-[20px] bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--accent)] hover:shadow-lg transition-all duration-300 group cursor-pointer"
                                                >
                                                    <div>
                                                        {/* Food & Drink Image - Sleek 16:10 medium aspect ratio, crisp and unclipped */}
                                                        <div className="w-full aspect-[16/10] rounded-[14px] overflow-hidden relative border border-[var(--border)] bg-[var(--surface-2,var(--surface))] group-hover:border-[var(--accent)]/50 transition-colors shadow-sm">
                                                            <img
                                                                src={itemImg}
                                                                alt={tItem(item.name)}
                                                                loading="lazy"
                                                                onError={(e) => {
                                                                    (e.currentTarget as HTMLImageElement).src = 'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?w=800';
                                                                }}
                                                                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500 ease-out"
                                                            />
                                                            {/* Signature & Special Badges */}
                                                            <div className="absolute top-2.5 left-2.5 flex flex-col gap-1 items-start">
                                                                {item.is_signature && (
                                                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-black/70 text-amber-300 backdrop-blur-md border border-amber-400/30 flex items-center gap-1 shadow-sm">
                                                                        <i className="ph ph-star text-[10px] text-amber-400"></i>
                                                                        <span>{t('Signature')}</span>
                                                                    </span>
                                                                )}
                                                                {item.is_daily_special && (
                                                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-amber-500 text-black shadow-sm">
                                                                        {t('Daily Special')}
                                                                    </span>
                                                                )}
                                                                {item.is_popular && (
                                                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-rose-500 text-white shadow-sm">
                                                                        {t('Popular')}
                                                                    </span>
                                                                )}
                                                                {item.is_new && (
                                                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-cyan-500 text-black shadow-sm">
                                                                        {t('New')}
                                                                    </span>
                                                                )}
                                                            </div>
                                                            {/* Category Badge */}
                                                            {item.category_name && (
                                                                <div className="absolute top-2.5 right-2.5">
                                                                    <span className="px-2 py-0.5 rounded-full text-[9.5px] font-semibold uppercase tracking-wider bg-black/60 text-white/90 backdrop-blur-md border border-white/10 shadow-sm">
                                                                        {tCategory(item.category_name)}
                                                                    </span>
                                                                </div>
                                                            )}
                                                        </div>

                                                        {/* Details */}
                                                        <div className="mt-3">
                                                            <div className="flex items-start justify-between gap-1.5">
                                                                <h3 className="font-display text-[16.5px] sm:text-[17.5px] leading-snug text-[var(--text)] group-hover:text-[var(--accent)] transition-colors line-clamp-1">
                                                                    {tItem(item.name)}
                                                                </h3>
                                                                <span className="font-mono text-[14.5px] sm:text-[15.5px] text-[var(--gold)] font-bold whitespace-nowrap shrink-0">
                                                                    {parseFloat(item.price)} {birr}
                                                                </span>
                                                            </div>
                                                            <p className="mt-1 text-[12.5px] leading-snug text-[var(--muted)] line-clamp-2">
                                                                {tItemDescription(item.description)}
                                                            </p>
                                                            {(item.available_from && item.available_until || (item.dietary_tags && item.dietary_tags.length > 0) || (item.allergens && item.allergens.length > 0)) && (
                                                                <div className="mt-2 flex flex-wrap gap-1">
                                                                    {item.available_from && item.available_until && (
                                                                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-mono border ${
                                                                            isAvailableNow
                                                                                ? 'bg-[var(--surface-2)] text-[var(--muted)] border-[var(--border)]'
                                                                                : 'bg-red-500/15 text-red-400 border-red-500/30'
                                                                        }`}>
                                                                            {item.available_from.slice(0, 5)}–{item.available_until.slice(0, 5)}
                                                                        </span>
                                                                    )}
                                                                    {(item.dietary_tags || []).slice(0, 3).map((tag) => (
                                                                        <span key={tag} className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-400 border border-emerald-500/25">
                                                                            {t(tag)}
                                                                        </span>
                                                                    ))}
                                                                    {(item.allergens || []).length > 0 && (
                                                                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/25">
                                                                            {language === 'am' ? 'አለርጂ፦ ' : 'Allergens: '}{(item.allergens || []).slice(0, 2).map((a) => t(a)).join(', ')}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            )}
                                                        </div>
                                                    </div>

                                                    {/* Interactive Add to Cart button */}
                                                    <button
                                                        disabled={!isAvailableNow}
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            if (!isAvailableNow) return;
                                                            if (canCustomizeItem(item)) {
                                                                handleOpenItemModal(item);
                                                            } else {
                                                                handleConfirmAddToCart(item, 1, 'N/A', 'N/A', null, []);
                                                            }
                                                        }}
                                                        className="mt-3.5 w-full h-9 rounded-full border border-[var(--border)] text-[12.5px] sm:text-[13px] font-semibold text-[var(--text)] group-hover:border-[var(--accent)] group-hover:bg-[var(--accent)] group-hover:text-[var(--accent-contrast)] transition-all duration-200 flex items-center justify-center gap-1.5 shadow-sm disabled:opacity-45 disabled:cursor-not-allowed disabled:group-hover:bg-transparent disabled:group-hover:text-[var(--text)] disabled:group-hover:border-[var(--border)]"
                                                    >
                                                        <i className="ph ph-shopping-bag text-[14px]"></i>
                                                        <span>
                                                            {!isAvailableNow
                                                                ? (language === 'am' ? 'አሁን አይገኝም' : 'Outside Time Window')
                                                                : canCustomizeItem(item)
                                                                    ? t('Customize & Add')
                                                                    : t('Add to Cart')}
                                                        </span>
                                                    </button>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </>
                            )}
                        </div>
                    </section>


                    {/* ======================= VISIT & BOOKING ======================= */}
                    <section id="visit" className="scroll-mt-20 px-4 sm:px-6 py-16 sm:py-20 relative">
                        <div id="book" className="absolute -top-20" />
                        <div className="max-w-[1360px] mx-auto">
                            <Reveal className="max-w-2xl mb-10">
                                <Kicker>{t('Visit us')}</Kicker>
                                <h2 className="mt-3 font-display text-[34px] sm:text-[44px] leading-tight">{t('Book a table')}</h2>
                            </Reveal>

                            <Reveal>
                                <div className="grid lg:grid-cols-[260px_1fr] xl:grid-cols-[260px_1fr_340px] rounded-[18px] overflow-hidden border border-[var(--border)] shadow-[var(--shadow)]">
                                    <aside className="bg-[var(--surface-2)] px-5 sm:px-7 py-8 border-b lg:border-b-0 lg:border-r border-[var(--border)]">
                                        <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-[13.5px] sm:text-[14px] ${isOpenNow ? 'text-[var(--gold)]' : 'text-red-400'}`} suppressHydrationWarning>
                                            <span className={`w-2 h-2 rounded-full shrink-0 ${isOpenNow ? 'bg-emerald-500 animate-pulse' : 'bg-red-500'}`}></span>
                                            <span>{isOpenNow ? t('Open now') : (language === 'am' ? 'በአሁኑ ሰዓት ዝግ ነው' : 'Closed now')}</span>
                                            <span>·</span>
                                            <span>
                                                {isOpenNow
                                                    ? (language === 'am' ? 'ኩሽና እስከ ማታ 3:00 (አርብ/ቅዳሜ 4:00)' : 'kitchen till 9:00 PM (Fri/Sat 10:00 PM)')
                                                    : (language === 'am' ? 'ጧት 1:00 ይከፈታል' : 'opens at 7:00 AM')}
                                            </span>
                                        </div>
                                        <div className="flex items-baseline justify-between mt-6">
                                            <h3 className="font-display text-[26px] leading-tight">{t('Hours')}</h3>
                                            <span className="text-[12px] font-medium text-[var(--gold)]">
                                                {language === 'am' ? 'የኢትዮጵያ ሰዓት አቆጣጠር' : 'Standard time (EAT)'}
                                            </span>
                                        </div>
                                        <dl className="mt-4 space-y-2.5 text-[14.5px] sm:text-[15px]" suppressHydrationWarning>
                                            <div className="flex items-baseline justify-between gap-3"><dt className="text-[var(--muted)] shrink-0">{t('Mon – Thu')}</dt><dd className="font-mono text-right">{language === 'am' ? 'ከጠዋቱ 1:00 – ከምሽቱ 3:00' : '7:00 AM – 9:00 PM'}</dd></div>
                                            <div className="flex items-baseline justify-between gap-3"><dt className="text-[var(--muted)] shrink-0">{t('Friday')}</dt><dd className="font-mono text-right">{language === 'am' ? 'ከጠዋቱ 1:00 – ከምሽቱ 4:00' : '7:00 AM – 10:00 PM'}</dd></div>
                                            <div className="flex items-baseline justify-between gap-3"><dt className="text-[var(--muted)] shrink-0">{t('Saturday')}</dt><dd className="font-mono text-right">{language === 'am' ? 'ከጠዋቱ 1:00 – ከምሽቱ 4:00' : '7:00 AM – 10:00 PM'}</dd></div>
                                            <div className="flex items-baseline justify-between gap-3"><dt className="text-[var(--muted)] shrink-0">{t('Sunday')}</dt><dd className="font-mono text-right">{language === 'am' ? 'ከጠዋቱ 2:00 – ከምሽቱ 3:00' : '8:00 AM – 9:00 PM'}</dd></div>
                                        </dl>
                                        <p className="mt-5 text-[14px] italic text-[var(--muted)]" suppressHydrationWarning>
                                            {language === 'am'
                                                ? `ባህላዊ የቡና ሥነ-ሥርዓት በየቀኑ ${formatCeremonyTimeDisplay(cafeSettings.ceremony_time, 'am')} — ቦታ ማስያዝ አያስፈልግም።`
                                                : `Full ceremony every afternoon from ${formatCeremonyTimeDisplay(cafeSettings.ceremony_time, 'en')} — no booking needed.`}
                                        </p>
                                        <div className="mt-8 pt-7 border-t border-[var(--border)] space-y-4">
                                            <div>
                                                <span className="text-[12px] font-bold uppercase tracking-wider text-[var(--accent)] block mb-1">
                                                    {primaryLocation?.is_primary ? t('Main Branch') : t('Primary Location')}
                                                </span>
                                                <p className="text-[15px] font-semibold text-[var(--text)]">{t(primaryLocation?.name || '')}</p>
                                                <p className="text-[14px] leading-relaxed text-[var(--muted)]">{t(primaryLocation?.address || '')}<br />{t(primaryLocation?.city || '')}</p>
                                                <p className="mt-2 text-[14px]">{primaryLocation?.phone || cafeSettings.primary_phone}</p>
                                                {primaryLocation?.email && (
                                                    <p className="text-[13.5px] text-[var(--muted)]">{primaryLocation.email}</p>
                                                )}
                                            </div>

                                            {cafeLocations.filter(loc => loc.id !== primaryLocation?.id && loc.is_active).length > 0 && (
                                                <div className="pt-3 border-t border-[var(--border)]/60">
                                                    <span className="text-[12px] font-bold uppercase tracking-wider text-[var(--muted)] block mb-2">
                                                        {t('Other Branches')}
                                                    </span>
                                                    <div className="space-y-2.5">
                                                        {cafeLocations.filter(loc => loc.id !== primaryLocation?.id && loc.is_active).map(loc => (
                                                            <div key={loc.id} className="text-[13.5px]">
                                                                <p className="font-semibold text-[var(--text)]">{t(loc.name)}</p>
                                                                <p className="text-[var(--muted)]">{t(loc.address)}, {t(loc.city)}</p>
                                                                {loc.phone && <p className="text-[12.5px] text-[var(--accent)]">{loc.phone}</p>}
                                                            </div>
                                                        ))}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    </aside>

                                    <div className="bg-[var(--surface)] px-5 sm:px-10 py-9">
                                        <p className="text-[16px] text-[var(--muted)] max-w-[52ch]">{t("Three fields and you're in. We confirm every request by phone within the hour — for parties over eight, call us instead.")}</p>
                                        <form id="booking-form" onSubmit={handleBookingSubmit} className="mt-7 grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-5 max-w-[560px]">
                                            <div className="sm:col-span-2">
                                                <label htmlFor="bk-name" className="block text-[14.5px] text-[var(--muted)] mb-2">{t('Name')}</label>
                                                <input id="bk-name" type="text" required value={bookingData.name} onChange={(e) => handleBookingFieldChange('name', e.target.value)} placeholder="Aster Kebede" className="field w-full h-12 px-4 text-[16px]" />
                                            </div>
                                            <div>
                                                <label htmlFor="bk-phone" className="block text-[14.5px] text-[var(--muted)] mb-2">{t('Phone')}</label>
                                                <EthiopianPhoneInput
                                                    id="bk-phone"
                                                    required
                                                    value={bookingData.contact_phone}
                                                    onChange={(val) => handleBookingFieldChange('contact_phone', val)}
                                                    className="h-12"
                                                />
                                            </div>
                                            <div>
                                                <label htmlFor="bk-party" className="block text-[14.5px] text-[var(--muted)] mb-2">{t('Party size')}</label>
                                                <div className="flex items-center rounded-xl border border-[var(--border)] bg-surface focus-within:border-[var(--accent)] overflow-hidden h-12">
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            const current = Number(bookingData.party_size) || 1;
                                                            handleBookingFieldChange('party_size', Math.max(1, current - 1));
                                                        }}
                                                        disabled={Number(bookingData.party_size) <= 1}
                                                        className="w-11 h-full flex items-center justify-center text-[var(--muted)] hover:text-[var(--accent)] hover:bg-surface-2 disabled:opacity-30 transition-colors shrink-0 cursor-pointer"
                                                        aria-label="Decrease party size"
                                                    >
                                                        <i className="ph ph-minus font-bold text-base"></i>
                                                    </button>
                                                    <input
                                                        id="bk-party"
                                                        type="number"
                                                        min="1"
                                                        max="50"
                                                        required
                                                        value={bookingData.party_size}
                                                        onChange={(e) => {
                                                            const raw = e.target.value;
                                                            if (raw === '') {
                                                                handleBookingFieldChange('party_size', '');
                                                            } else {
                                                                const parsed = parseInt(raw, 10);
                                                                handleBookingFieldChange('party_size', isNaN(parsed) ? '' : parsed);
                                                            }
                                                        }}
                                                        onBlur={() => {
                                                            if (!bookingData.party_size || Number(bookingData.party_size) < 1) {
                                                                handleBookingFieldChange('party_size', 1);
                                                            }
                                                        }}
                                                        placeholder="2"
                                                        className="w-full h-full text-center text-[16px] font-bold text-[var(--text)] bg-transparent focus:outline-none px-1"
                                                    />
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            const current = Number(bookingData.party_size) || 1;
                                                            handleBookingFieldChange('party_size', current + 1);
                                                        }}
                                                        className="w-11 h-full flex items-center justify-center text-[var(--muted)] hover:text-[var(--accent)] hover:bg-surface-2 transition-colors shrink-0 cursor-pointer"
                                                        aria-label="Increase party size"
                                                    >
                                                        <i className="ph ph-plus font-bold text-base"></i>
                                                    </button>
                                                </div>
                                            </div>
                                            <div className="sm:col-span-2">
                                                <ReservationCalendarPicker
                                                    selectedDate={bookingDate}
                                                    selectedTime={bookingTime}
                                                    onChange={handleReservationDatePartChange}
                                                    maxDays={MAX_RESERVATION_DAYS}
                                                />
                                                <p className="mt-1.5 text-[12px] text-[var(--muted)]">
                                                    {t('Bookings open up to 28 days ahead')}
                                                </p>
                                                {bookingData.date_time && (() => {
                                                    const dateLabel = formatReservationDateDisplay(bookingData.date_time, language);
                                                    const timeLabel = formatTimeForLanguage(bookingData.date_time, language);
                                                    return (
                                                        <div className="mt-2.5 p-3 rounded-[12px] bg-[var(--surface-2,var(--surface))] border border-[var(--border)] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[13px]">
                                                            <div className="flex items-center gap-2 text-[var(--text)] min-w-0">
                                                                <i className="ph ph-calendar-check text-[var(--accent)] text-[16px] shrink-0"></i>
                                                                <span className="font-semibold">{dateLabel}</span>
                                                            </div>
                                                            {timeLabel && (
                                                                <div className="flex items-center gap-1.5 text-[var(--gold)] font-medium shrink-0">
                                                                    <i className="ph ph-clock text-[14px] shrink-0"></i>
                                                                    <span>{timeLabel}</span>
                                                                </div>
                                                            )}
                                                        </div>
                                                    );
                                                })()}
                                            </div>
                                            <div className="sm:col-span-2 flex flex-col gap-3 pt-1">
                                                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                                                    <button id="bk-btn" type="submit" disabled={bookingStatus === 'LOADING' || isSendingReservationOtp} className="w-full sm:w-auto min-h-[48px] h-auto py-2.5 px-7 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-[15px] font-semibold hover:brightness-110 transition-all flex items-center justify-center gap-2 sm:whitespace-nowrap shrink-0 text-center leading-snug cursor-pointer disabled:opacity-50">
                                                        {isSendingReservationOtp
                                                            ? t('Sending verification code...')
                                                            : bookingStatus === 'LOADING'
                                                            ? t('Booking your table...')
                                                            : t('Book a Table')}
                                                    </button>
                                                    <p id="bk-note" className="flex-1 min-w-0 text-[13.5px] italic text-[var(--muted)] leading-snug">
                                                        {!user
                                                            ? t('Phone OTP verification required before booking is placed.')
                                                            : t('No deposit — we hold your table for 20 minutes.')}
                                                    </p>
                                                </div>
                                                {(bookingStatus === 'SUCCESS' || bookingCode) && (
                                                    <div className="p-3.5 rounded-[14px] bg-[var(--accent-soft)]/50 border border-[var(--accent)]/40 space-y-2">
                                                        {bookingStatus === 'SUCCESS' && (
                                                            <p className="text-[var(--accent)] font-semibold text-sm flex items-center gap-1.5">
                                                                <i className="ph ph-check-circle text-base"></i>
                                                                <span>{t("Your table is booked! We'll call you shortly to confirm.")}</span>
                                                            </p>
                                                        )}
                                                        {bookingCode && (
                                                            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                                                                <div className="min-w-0">
                                                                    <span className="block text-[11px] uppercase tracking-wider text-[var(--muted)] font-bold">
                                                                        {t('Reservation ID')}
                                                                    </span>
                                                                    <span className="font-mono text-sm font-bold text-[var(--text)] select-all">
                                                                        {bookingCode}
                                                                    </span>
                                                                </div>
                                                                <div className="flex items-center gap-2 shrink-0">
                                                                    <CopyCodeButton value={bookingCode} />
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => {
                                                                            setTrackMode('RESERVATION');
                                                                            setTrackCode(bookingCode);
                                                                            void runTrackerLookup(bookingCode, 'RESERVATION');
                                                                            document.getElementById('track')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                                                        }}
                                                                        className="px-3 py-1 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] text-[11.5px] font-bold hover:brightness-110 transition-all cursor-pointer flex items-center gap-1"
                                                                    >
                                                                        <span>{t('Check in Tracker')}</span>
                                                                        <i className="ph ph-arrow-down text-xs"></i>
                                                                    </button>
                                                                </div>
                                                            </div>
                                                        )}
                                                    </div>
                                                )}
                                                {bookingStatus === 'ERROR' && (
                                                    <p className="text-red-500 dark:text-red-400 text-sm">
                                                        {bookingError ?? t('There was an error booking your table. Please try again.')}
                                                    </p>
                                                )}
                                            </div>
                                        </form>
                                    </div>

                                    <div className="hidden xl:block relative min-h-[440px]">
                                        <img
                                            src="/images/ethiopian_pizza_cafe_2.jpg"
                                            alt={t('Table with freshly baked artisan pizza and traditional Ethiopian coffee')}
                                            decoding="async"
                                            loading="lazy"
                                            className="absolute inset-0 w-full h-full object-cover"
                                        />
                                    </div>
                                </div>
                            </Reveal>
                        </div>
                    </section>
                </main>

                {/* ======================= FOOTER ======================= */}
                <footer className="mt-10 bg-[var(--bg-deep)] border-t border-[var(--border)]">
                    <div className="max-w-[1360px] mx-auto px-4 sm:px-6 pt-14 pb-28 md:pb-12">
                        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-4">
                            <div>
                                <div className="flex items-center gap-2.5">
                                    <span className="w-9 h-9 rounded-full bg-[var(--accent-soft)] border border-[var(--accent)] flex items-center justify-center text-[var(--accent)] text-[16px]"><i className="ph ph-coffee-bean"></i></span>
                                    <span className="font-display text-[23px]">{t(cafeSettings.cafe_name || 'Buna Hub')}</span>
                                </div>
                                <p className="mt-4 text-[15px] leading-relaxed text-[var(--muted)] max-w-[34ch]">
                                    {t(cafeSettings.description || 'An Ethiopian coffee house in Piassa — coffee ceremony, slow teas, and a kitchen that stays open late.')}
                                </p>
                                <div className="mt-5 flex items-center gap-3 text-[var(--muted)]">
                                    <a href="#" aria-label="Instagram" className="w-9 h-9 rounded-full border border-[var(--border)] flex items-center justify-center text-[17px] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors"><i className="ph ph-instagram-logo"></i></a>
                                    <a href="#" aria-label="Telegram" className="w-9 h-9 rounded-full border border-[var(--border)] flex items-center justify-center text-[17px] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors"><i className="ph ph-telegram-logo"></i></a>
                                    <a href="#" aria-label="TikTok" className="w-9 h-9 rounded-full border border-[var(--border)] flex items-center justify-center text-[17px] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors"><i className="ph ph-tiktok-logo"></i></a>
                                    <a href="#" aria-label="Facebook" className="w-9 h-9 rounded-full border border-[var(--border)] flex items-center justify-center text-[17px] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors"><i className="ph ph-facebook-logo"></i></a>
                                </div>
                            </div>
                            <div>
                                <h3 className="font-display text-[20px]">{t('Hours')}</h3>
                                <p className="text-[12px] text-[var(--gold)] mt-1">
                                    {language === 'am' ? 'የኢትዮጵያ ሰዓት አቆጣጠር' : 'Standard time (EAT)'}
                                </p>
                                <ul className="mt-3 space-y-2 text-[15px] text-[var(--muted)]" suppressHydrationWarning>
                                    <li className="flex justify-between gap-4"><span>{t('Mon – Thu')}</span><span className="text-[var(--text)] font-mono">{language === 'am' ? 'ከጠዋቱ 1:00 – ከምሽቱ 3:00' : '7:00 AM – 9:00 PM'}</span></li>
                                    <li className="flex justify-between gap-4"><span>{t('Fri')}</span><span className="text-[var(--text)] font-mono">{language === 'am' ? 'ከጠዋቱ 1:00 – ከምሽቱ 4:00' : '7:00 AM – 10:00 PM'}</span></li>
                                    <li className="flex justify-between gap-4"><span>{t('Sat')}</span><span className="text-[var(--text)] font-mono">{language === 'am' ? 'ከጠዋቱ 1:00 – ከምሽቱ 4:00' : '7:00 AM – 10:00 PM'}</span></li>
                                    <li className="flex justify-between gap-4"><span>{t('Sun')}</span><span className="text-[var(--text)] font-mono">{language === 'am' ? 'ከጠዋቱ 2:00 – ከምሽቱ 3:00' : '8:00 AM – 9:00 PM'}</span></li>
                                </ul>
                            </div>
                            <div>
                                <h3 className="font-display text-[20px]">{t('Find us')}</h3>
                                <ul className="mt-4 space-y-3 text-[15px] text-[var(--muted)]">
                                    <li className="flex gap-2.5">
                                        <i className="ph ph-map-pin text-[16px] mt-0.5"></i>
                                        <span>
                                            <strong className="text-[var(--text)] block">{t(primaryLocation?.name || '')}</strong>
                                            {t(primaryLocation?.address || '')}<br />{t(primaryLocation?.city || '')}
                                        </span>
                                    </li>
                                    <li className="flex gap-2.5 items-center">
                                        <i className="ph ph-phone text-[16px]"></i>
                                        {primaryLocation?.phone || cafeSettings.primary_phone || '+251 11 555 0148'}
                                    </li>
                                    <li className="flex gap-2.5 items-center">
                                        <i className="ph ph-envelope text-[16px]"></i>
                                        {primaryLocation?.email || cafeSettings.contact_email || 'selam@bunahub.et'}
                                    </li>
                                    {cafeLocations.filter(loc => loc.id !== primaryLocation?.id && loc.is_active).length > 0 && (
                                        <li className="pt-2 border-t border-[var(--border)]/50">
                                            <span className="text-[12px] uppercase tracking-wider text-[var(--accent)] font-bold block mb-1">
                                                {t('Other Branches')}
                                            </span>
                                            {cafeLocations.filter(loc => loc.id !== primaryLocation?.id && loc.is_active).map(loc => (
                                                <div key={loc.id} className="text-[13px] mb-1.5">
                                                    <span className="font-medium text-[var(--text)]">{t(loc.name)}: </span>
                                                    <span>{t(loc.address)}</span>
                                                </div>
                                            ))}
                                        </li>
                                    )}
                                </ul>
                            </div>
                            <div id="track" className="scroll-mt-24">
                                <h3 className="font-display text-[20px]">{t('Track order or reservation')}</h3>
                                <p className="mt-2 text-[14px] text-[var(--muted)]">{t('Paste your Order ID or Table Reservation ID below to check status right away.')}</p>

                                {/* Order ID / Reservation ID selector tabs */}
                                <div className="mt-3 flex flex-wrap items-center gap-2">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setTrackMode('ORDER');
                                            if (!trackCode && isSignedIn && recentCodes.order) setTrackCode(recentCodes.order);
                                        }}
                                        className={`h-8 px-3.5 rounded-full text-[12.5px] font-semibold border transition-all cursor-pointer flex items-center gap-1.5 ${
                                            trackMode === 'ORDER'
                                                ? 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]'
                                                : 'bg-surface border-[var(--border)] text-[var(--muted)] hover:border-[var(--accent)]'
                                        }`}
                                    >
                                        <i className="ph ph-receipt text-sm"></i>
                                        <span>{t('Order ID')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setTrackMode('RESERVATION');
                                            if (!trackCode && isSignedIn && recentCodes.reservation) setTrackCode(recentCodes.reservation);
                                        }}
                                        className={`h-8 px-3.5 rounded-full text-[12.5px] font-semibold border transition-all cursor-pointer flex items-center gap-1.5 ${
                                            trackMode === 'RESERVATION'
                                                ? 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]'
                                                : 'bg-surface border-[var(--border)] text-[var(--muted)] hover:border-[var(--accent)]'
                                        }`}
                                    >
                                        <i className="ph ph-calendar-check text-sm"></i>
                                        <span>{t('Reservation ID')}</span>
                                    </button>
                                </div>

                                {/* Quick-copy & check bar for recent IDs from this signed-in user */}
                                {isSignedIn && (recentCodes.order || recentCodes.reservation) && (
                                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                                        {recentCodes.order && (
                                            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-surface-2 border border-[var(--border)] text-[11px]">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setTrackMode('ORDER');
                                                        setTrackCode(recentCodes.order!);
                                                        void runTrackerLookup(recentCodes.order!, 'ORDER');
                                                    }}
                                                    className="font-mono font-bold text-[var(--accent)] hover:underline cursor-pointer"
                                                >
                                                    {recentCodes.order}
                                                </button>
                                                <CopyCodeButton value={recentCodes.order} compact />
                                            </div>
                                        )}
                                        {recentCodes.reservation && (
                                            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-surface-2 border border-[var(--border)] text-[11px]">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setTrackMode('RESERVATION');
                                                        setTrackCode(recentCodes.reservation!);
                                                        void runTrackerLookup(recentCodes.reservation!, 'RESERVATION');
                                                    }}
                                                    className="font-mono font-bold text-[var(--accent)] hover:underline cursor-pointer"
                                                >
                                                    {recentCodes.reservation}
                                                </button>
                                                <CopyCodeButton value={recentCodes.reservation} compact />
                                            </div>
                                        )}
                                    </div>
                                )}

                                <form id="track-form" className="mt-3 flex flex-wrap sm:flex-nowrap gap-2" onSubmit={handleTrackSubmit}>
                                    <input
                                        type="text"
                                        value={trackCode}
                                        onChange={(e) => setTrackCode(e.target.value)}
                                        placeholder={trackMode === 'RESERVATION' ? 'RES-20261015-8479' : 'ORD-20261015-9540'}
                                        aria-label={t('Order or reservation code')}
                                        className="field flex-1 h-11 px-4 text-[14px] font-mono min-w-0"
                                    />
                                    <button
                                        type="button"
                                        onClick={async () => {
                                            try {
                                                const clip = await navigator.clipboard?.readText();
                                                if (clip) {
                                                    const clean = clip.trim().replace(/^#/, '');
                                                    setTrackCode(clean);
                                                    const detectedMode = clean.toUpperCase().startsWith('RES-') ? 'RESERVATION' : 'ORDER';
                                                    setTrackMode(detectedMode);
                                                }
                                            } catch {}
                                        }}
                                        title={t('Paste')}
                                        className="h-11 px-3 rounded-full border border-[var(--border)] bg-surface-2 text-[var(--muted)] hover:text-[var(--accent)] hover:border-[var(--accent)] text-[13px] font-semibold transition-all shrink-0 cursor-pointer flex items-center gap-1"
                                    >
                                        <i className="ph ph-clipboard-text text-base"></i>
                                        <span className="hidden sm:inline">{t('Paste')}</span>
                                    </button>
                                    <button type="submit" disabled={isTracking} className="h-11 px-5 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-[15px] font-semibold hover:brightness-110 transition-all shrink-0 disabled:opacity-50 cursor-pointer">
                                        {isTracking ? t('Checking...') : t('Check')}
                                    </button>
                                </form>

                                {trackDetails && trackDetails.kind === 'ORDER' && (
                                    <div className="mt-4 p-4 rounded-2xl bg-surface-2 border border-[var(--border)] space-y-2.5 text-[13px]">
                                        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border)]/60">
                                            <div className="flex items-center gap-2 min-w-0">
                                                <span className="font-mono font-bold text-[var(--text)] select-all">{trackDetails.order.order_number}</span>
                                                <CopyCodeButton value={trackDetails.order.order_number} compact />
                                            </div>
                                            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]">
                                                {t(trackDetails.order.status.replace(/_/g, ' ').toLowerCase())}
                                            </span>
                                        </div>
                                        <div className="space-y-1 text-[12.5px] text-[var(--muted)]">
                                            <p>
                                                <strong className="text-[var(--text)]">{formatOrderType(trackDetails.order.order_type, t)}</strong>
                                                {trackDetails.order.table_number ? ` · ${t('Table')} ${trackDetails.order.table_number}` : ''}
                                                {' · '}
                                                <strong className="text-[var(--accent)] font-mono">
                                                    {Number(trackDetails.order.total_amount_etb).toFixed(2)} {language === 'am' ? 'ብር' : 'ETB'}
                                                </strong>
                                            </p>
                                            {trackDetails.order.items && trackDetails.order.items.length > 0 && (
                                                <p className="text-[var(--muted)] truncate">
                                                    {trackDetails.order.items.map((it) => `${it.quantity}× ${tItem(it.item_name)}`).join(', ')}
                                                </p>
                                            )}
                                            <p className="text-[11.5px]">
                                                {trackDetails.order.payment_state === 'paid'
                                                    ? t('Paid')
                                                    : t('Awaiting Payment')}
                                                {' · '}
                                                {formatDateTimeForLanguage(trackDetails.order.created_at, language)}
                                            </p>
                                        </div>
                                        {trackLink && (
                                            <Link
                                                href={trackLink.href}
                                                className="inline-flex items-center gap-1.5 text-[12.5px] font-bold text-[var(--accent)] hover:underline pt-1"
                                            >
                                                <span>{trackLink.text}</span>
                                                <i className="ph ph-arrow-right text-xs"></i>
                                            </Link>
                                        )}
                                    </div>
                                )}

                                {trackDetails && trackDetails.kind === 'RESERVATION' && (
                                    <div className="mt-4 p-4 rounded-2xl bg-surface-2 border border-[var(--border)] space-y-2.5 text-[13px]">
                                        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border)]/60">
                                            <div className="flex items-center gap-2 min-w-0">
                                                <span className="font-mono font-bold text-[var(--text)] select-all">
                                                    {trackDetails.reservation.order_code || `#${trackDetails.reservation.id}`}
                                                </span>
                                                <CopyCodeButton
                                                    value={trackDetails.reservation.order_code || String(trackDetails.reservation.id)}
                                                    compact
                                                />
                                            </div>
                                            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]">
                                                {t(trackDetails.reservation.status)}
                                            </span>
                                        </div>
                                        <div className="space-y-1 text-[12.5px] text-[var(--muted)]">
                                            <p>
                                                <strong className="text-[var(--text)]">{trackDetails.reservation.name}</strong>
                                                {' · '}
                                                <span>{trackDetails.reservation.party_size} {t(trackDetails.reservation.party_size === 1 ? 'guest' : 'guests')}</span>
                                            </p>
                                            <p className="text-[var(--text)] font-medium">
                                                {formatDateTimeForLanguage(trackDetails.reservation.date_time, language)}
                                            </p>
                                            {trackDetails.reservation.contact_phone && (
                                                <p className="text-[11.5px] font-mono">{trackDetails.reservation.contact_phone}</p>
                                            )}
                                        </div>
                                        {trackLink && (
                                            <Link
                                                href={trackLink.href}
                                                className="inline-flex items-center gap-1.5 text-[12.5px] font-bold text-[var(--accent)] hover:underline pt-1"
                                            >
                                                <span>{trackLink.text}</span>
                                                <i className="ph ph-arrow-right text-xs"></i>
                                            </Link>
                                        )}
                                    </div>
                                )}

                                {trackResult && (
                                    <div className="mt-4 flex flex-wrap items-center gap-2 text-[14px] text-[var(--gold)]">
                                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--gold)] shrink-0"></span>
                                        <span>{trackResult}</span>
                                        {trackAuthPrompt && !user && (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setInitialAuthMode('LOGIN');
                                                    setIsAuthModalOpen(true);
                                                }}
                                                className="underline ml-1 font-semibold text-[var(--accent)] hover:brightness-125 transition-all cursor-pointer"
                                            >
                                                {t('Sign In')}
                                            </button>
                                        )}
                                        {trackLink && (
                                            <Link
                                                href={trackLink.href}
                                                className="underline ml-1 font-semibold text-[var(--accent)] hover:brightness-125 transition-all"
                                            >
                                                {trackLink.text}
                                            </Link>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>
                        <div className="mt-14 pt-6 border-t border-[var(--border)] flex flex-col sm:flex-row items-center justify-between gap-3 text-[13.5px] text-[var(--muted)]">
                            <div className="flex flex-wrap items-center justify-center gap-4">
                                <button
                                    type="button"
                                    onClick={() => setIsGuideOpen(true)}
                                    className="hover:text-[var(--accent)] transition-colors cursor-pointer"
                                >
                                    {language === 'am' ? 'ፈጣን መመሪያ' : 'Quick Guide'}
                                </button>
                                <Link href="/support" className="hover:text-[var(--accent)] transition-colors">
                                    {language === 'am' ? 'ድጋፍ' : 'Support'}
                                </Link>
                                <Link href="/terms" className="hover:text-[var(--accent)] transition-colors">
                                    {language === 'am' ? 'ውሎች እና ተመላሽ' : 'Terms & Refunds'}
                                </Link>
                                <Link href="/privacy" className="hover:text-[var(--accent)] transition-colors">
                                    {language === 'am' ? 'ግላዊነት' : 'Privacy'}
                                </Link>
                            </div>
                            <span>© 2026 {t(cafeSettings.cafe_name || 'Buna Hub')} · {t('Come, drink coffee')}</span>
                        </div>
                    </div>
                </footer>
            </div>

            {/* Mobile Sticky Bottom Navigation Bar (matches /account & /manager ergonomics) */}
            <nav
                aria-label={t('Mobile navigation')}
                className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-surface-2/95 backdrop-blur-md border-t border-[var(--border)] px-1.5 pt-1.5 pb-[max(0.45rem,env(safe-area-inset-bottom))] flex items-center justify-around shadow-2xl"
            >
                <a
                    href="#menu"
                    className="flex flex-col items-center justify-center flex-1 py-1.5 px-1 rounded-xl text-[10.5px] font-semibold text-[var(--muted)] hover:text-[var(--accent)] active:scale-95 transition-all"
                >
                    <i className="ph ph-book-open text-[20px] mb-0.5"></i>
                    <span className="truncate max-w-[64px]">{t('Menu')}</span>
                </a>
                <a
                    href="#visit"
                    className="flex flex-col items-center justify-center flex-1 py-1.5 px-1 rounded-xl text-[10.5px] font-semibold text-[var(--muted)] hover:text-[var(--accent)] active:scale-95 transition-all"
                >
                    <i className="ph ph-calendar-check text-[20px] mb-0.5"></i>
                    <span className="truncate max-w-[64px]">{t('Book')}</span>
                </a>
                <a
                    href="#track"
                    className="flex flex-col items-center justify-center flex-1 py-1.5 px-1 rounded-xl text-[10.5px] font-semibold text-[var(--muted)] hover:text-[var(--accent)] active:scale-95 transition-all"
                >
                    <i className="ph ph-magnifying-glass text-[20px] mb-0.5"></i>
                    <span className="truncate max-w-[64px]">{t('Track')}</span>
                </a>
                {isStaff ? (
                    <Link
                        href="/manager"
                        className="flex flex-col items-center justify-center flex-1 py-1.5 px-1 rounded-xl text-[10.5px] font-bold text-[var(--accent)] bg-[var(--accent-soft)]/60 active:scale-95 transition-all"
                    >
                        <i className="ph ph-gauge text-[20px] mb-0.5"></i>
                        <span className="truncate max-w-[64px]">{t('Dashboard')}</span>
                    </Link>
                ) : user ? (
                    <Link
                        href="/account"
                        className="flex flex-col items-center justify-center flex-1 py-1.5 px-1 rounded-xl text-[10.5px] font-semibold text-[var(--muted)] hover:text-[var(--accent)] active:scale-95 transition-all"
                    >
                        <i className="ph ph-user-circle text-[20px] mb-0.5"></i>
                        <span className="truncate max-w-[64px]">{t('Account')}</span>
                    </Link>
                ) : (
                    <button
                        type="button"
                        onClick={() => { setInitialAuthMode('LOGIN'); setIsAuthModalOpen(true); }}
                        className="flex flex-col items-center justify-center flex-1 py-1.5 px-1 rounded-xl text-[10.5px] font-semibold text-[var(--muted)] hover:text-[var(--accent)] active:scale-95 transition-all cursor-pointer"
                    >
                        <i className="ph ph-user-circle text-[20px] mb-0.5"></i>
                        <span className="truncate max-w-[64px]">{t('Sign In')}</span>
                    </button>
                )}
            </nav>

            {/* Auth and Cart Modals */}
            <AuthModal
                isOpen={isAuthModalOpen}
                onClose={() => {
                    setIsAuthModalOpen(false);
                    setAuthPromptMessage(null);
                }}
                initialMode={initialAuthMode}
                promptMessage={authPromptMessage}
                postLoginRedirect={postLoginRedirect}
                onSuccessCallback={handleAuthSuccess}
            />
            <ItemModal
                isOpen={isItemModalOpen}
                onClose={() => setIsItemModalOpen(false)}
                item={selectedItem}
                onAddToCart={handleConfirmAddToCart}
            />
            {/* Bilingual AI assistant (RAG, grounded in the live menu database) */}
            <AssistantChat onAddToCart={handleChatAddToCart} onOpenCart={() => setIsCartOpen(true)} />

            <PhoneVerificationModal
                isOpen={isReservationOtpOpen}
                onClose={() => {
                    setIsReservationOtpOpen(false);
                    pendingOtpReservationRef.current = null;
                }}
                phone={
                    pendingOtpReservationRef.current?.contact_phone ||
                    (extractEthiopianDigits(bookingData.contact_phone).length === 9
                        ? `+251${extractEthiopianDigits(bookingData.contact_phone)}`
                        : bookingData.contact_phone)
                }
                name={pendingOtpReservationRef.current?.name || bookingData.name}
                subtitle={t('Verify your phone to confirm your table reservation')}
                submitLabel={t('Verify & Book Table')}
                initialDebugOtp={reservationOtpDebugCode}
                initialSmsNote={reservationOtpSmsNote}
                onVerified={handleReservationOtpVerified}
                onChangePhone={() => {
                    setIsReservationOtpOpen(false);
                    pendingOtpReservationRef.current = null;
                    const el = document.getElementById('bk-phone');
                    if (el) el.focus();
                }}
            />

            <CartDrawer
                isOpen={isCartOpen}
                onClose={() => setIsCartOpen(false)}
                cartItems={cartItems}
                onUpdateQty={handleUpdateQty}
                onRemoveItem={handleRemoveItem}
                onClearCart={handleClearCart}
            />
            <OnboardingModal forceOpen={isGuideOpen} onClose={() => setIsGuideOpen(false)} />
        </div>
    );
}
