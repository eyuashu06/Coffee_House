'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useAuth } from '../../context/AuthContext';
import Link from 'next/link';
import ThemeToggle from '../../components/ThemeToggle';
import ReceiptModal from '../../components/ReceiptModal';
import NotificationsDropdown from '../../components/NotificationsDropdown';
import LanguageToggle from '../../components/LanguageToggle';
import ProfileDropdown from '../../components/ProfileDropdown';
import { apiFetch } from '../../lib/api';
import { useLanguage } from '../../context/LanguageContext';
import { formatDateForLanguage, formatDateTimeForLanguage, formatOpeningHoursDisplay, formatTimeForLanguage } from '../../utils/ethiopianTime';
import { formatOrderType } from '../../utils/translations';

import EthiopianPhoneInput from '../../components/EthiopianPhoneInput';
import {
  useCafe,
  type CafeLocation,
  type HomepageSlide,
  type PromotionalEvent,
  DEFAULT_HERO_SLIDES,
  DEFAULT_DINING_SLIDES,
} from '../../context/CafeContext';
import AssistantChat from '../../components/AssistantChat';
import { useBodyScrollLock } from '../../utils/useBodyScrollLock';
import { isPushSupported, subscribeToWebPush, unsubscribeFromWebPush } from '../../lib/pushNotifications';
import { generateQrMatrix, qrMatrixToSvgPath } from '../../utils/qrSvg';

interface OrderItem {
  id: number;
  item_name: string;
  variant_name?: string;
  unit_price_etb: string;
  quantity: number;
  subtotal_etb: string;
  temperature?: string;
  milk_choice?: string;
  notes?: string;
  add_ons?: { id: number; add_on_name: string; price_etb: string }[];
}

interface Order {
  id: number;
  order_number: string;
  customer_username: string;
  order_type: string;
  table_number: string;
  contact_name: string;
  contact_phone: string;
  delivery_address: string;
  special_instructions?: string;
  subtotal_etb?: string;
  discount_etb?: string;
  promo_title?: string;
  tax_rate_percent?: string;
  tax_etb?: string;
  delivery_fee_etb?: string;
  total_amount_etb: string;
  status: string;
  created_at: string;
  /** Committed prep time; the panel offers an editor once an order is accepted. */
  estimated_prep_minutes?: number | null;
  scheduled_for?: string | null;
  loyalty_points_used?: number;
  loyalty_points_earned?: number;
  rating?: number | null;
  feedback?: string;
  rated_at?: string | null;
  items: OrderItem[];
  latest_payment?: {
    id: number;
    tx_ref: string;
    status: 'PENDING' | 'SUCCESS' | 'FAILED' | 'ABANDONED' | 'REFUNDED';
    payment_method: string;
    transaction_reference?: string;
    phone_number?: string;
    approved_by?: string;
    approved_at?: string;
    approval_notes?: string;
    failure_reason?: string;
    refund_reason?: string;
    refunded_at?: string | null;
    created_at: string;
    verified_at?: string | null;
    gateway_status?: string;
    bank_verification?: any;
    receipt_url?: string | null;
    receipt_data?: string | null;
    receipt_type?: string | null;
  } | null;
  /** Backend's authoritative "has the money arrived" answer. */
  payment_state?: 'paid' | 'settling' | 'failed' | 'unpaid' | 'refunded';
}

export interface PaymentAccount {
  id: number;
  method: string;
  method_display: string;
  account_name: string;
  account_number: string;
  bank_name?: string;
  instructions?: string;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

const PAYMENT_LABELS: Record<string, string> = {
  telebirr: 'Telebirr', cbebirr: 'CBE Birr / CBE', mpesa: 'M-Pesa', awashbirr: 'Awash Bank / Birr',
  ebirr: 'E-Birr', card: 'Chapa Online (Card/Bank)', cash: 'Cash (Delivery/Onsite/Table)',
};

/**
 * Whether money was actually captured. The backend decides this from whether any
 * payment for the order succeeded, so a later abandoned retry cannot make a paid
 * order look unpaid to the manager either.
 */
const isOrderPaid = (order: Order): boolean =>
  order.payment_state
    ? order.payment_state === 'paid' || order.payment_state === 'refunded'
    : order.latest_payment?.status === 'SUCCESS' || order.latest_payment?.status === 'REFUNDED';

const isOrderRefunded = (order: Order): boolean =>
  order.payment_state === 'refunded' || order.latest_payment?.status === 'REFUNDED';

interface Category {
  id: number;
  name: string;
  slug: string;
  icon?: string;
  display_order?: number;
  is_active?: boolean;
}

interface DeliveryZoneItem {
  id: number;
  name: string;
  delivery_fee_etb: string;
  is_active: boolean;
}

interface MenuItem {
  id: number;
  name: string;
  category_name?: string;
  category_slug?: string;
  category?: { id: number; name: string; slug: string } | null;
  category_id?: number;
  price?: string;
  base_price_etb?: string;
  description?: string;
  image_url?: string;
  image_display?: string;
  is_available: boolean;
  is_signature?: boolean;
  is_popular?: boolean;
  is_new?: boolean;
  popularity_count?: number;
  is_daily_special?: boolean;
  is_available_now?: boolean;
  available_from?: string | null;
  available_until?: string | null;
  dietary_tags?: string[];
  allergens?: string[];
  variants?: { id: number; name: string; price_modifier_etb: string }[];
}

const STATUS_LABELS: Record<string, string> = {
  PENDING_PAYMENT: 'Awaiting Payment',
  PLACED: 'New (Paid)',
  ACCEPTED: 'Accepted',
  PREPARING: 'Preparing',
  READY: 'Ready',
  OUT_FOR_DELIVERY: 'Out for Delivery',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
  REJECTED: 'Rejected',
  EXPIRED: 'Expired (unpaid)',
};

const STATUS_BADGE: Record<string, string> = {
  PENDING_PAYMENT: 'bg-amber-100 text-amber-800 border-amber-300 dark:bg-yellow-900/50 dark:text-yellow-300 dark:border-yellow-800 border',
  PLACED: 'bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]',
  ACCEPTED: 'bg-cyan-100 text-cyan-800 border-cyan-300 dark:bg-cyan-900/50 dark:text-cyan-300 dark:border-cyan-800 border',
  PREPARING: 'bg-blue-100 text-blue-800 border-blue-300 dark:bg-blue-900/50 dark:text-blue-300 dark:border-blue-800 border',
  READY: 'bg-green-100 text-green-800 border-green-300 dark:bg-green-900/50 dark:text-green-300 dark:border-green-800 border',
  OUT_FOR_DELIVERY: 'bg-purple-100 text-purple-800 border-purple-300 dark:bg-purple-900/50 dark:text-purple-300 dark:border-purple-800 border',
  COMPLETED: 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-900/40 dark:text-emerald-300 dark:border-emerald-800 border',
  CANCELLED: 'bg-red-100 text-red-800 border-red-300 dark:bg-red-950 dark:text-red-300 dark:border-red-900 border',
  REJECTED: 'bg-red-100 text-red-800 border-red-300 dark:bg-red-950 dark:text-red-300 dark:border-red-900 border',
  EXPIRED: 'bg-stone-200 text-stone-800 border-stone-300 dark:bg-stone-800 dark:text-stone-400 dark:border-stone-700 border',
};

const STATUS_FILTERS = [
  'ALL', 'PENDING_PAYMENT', 'PLACED', 'ACCEPTED', 'PREPARING',
  'READY', 'OUT_FOR_DELIVERY', 'COMPLETED', 'CANCELLED', 'REJECTED', 'EXPIRED',
];

// Terminal states are not counted as "live". An expired order is one the customer
// never paid for, so leaving it in the live count told staff there was work waiting
// that no amount of kitchen time would clear.
const CLOSED_STATUSES = ['COMPLETED', 'CANCELLED', 'REJECTED', 'EXPIRED'];

/** How long the kitchen should promise for a status, by order type. */
const DEFAULT_PREP_MINUTES: Record<string, number> = {
  DELIVERY: 30,
  PICKUP: 20,
  DINE_IN: 25,
};

interface TableReservation {
  id: number;
  order_code: string;
  name: string;
  date_time: string;
  party_size: number;
  contact_phone: string;
  status: string;
  created_at: string;
}

interface Analytics {
  generated_at?: string;
  daily_revenue: number;
  monthly_revenue: number;
  daily_orders_count: number;
  monthly_orders_count: number;
  total_revenue?: number;
  total_payments_revenue?: number;
  total_orders_count?: number;
  total_payments_count?: number;
  last_30_days_revenue?: number;
  last_30_days_orders_count?: number;
  display_monthly_revenue?: number;
  monthly_series?: { day: string; revenue: number; orders: number }[];
  average_order_value?: number;
  live_orders_count?: number;
  in_kitchen_count?: number;
  awaiting_payment_count?: number;
  weekly?: { day: string; revenue: number; orders: number }[];
  by_payment_method?: { method: string; revenue: number; payments: number }[];
  long_wait_count?: number;
  long_wait_orders?: {
    id: number;
    order_number: string;
    status: string;
    order_type: string;
    contact_name: string;
    elapsed_minutes: number;
    threshold_minutes: number;
  }[];
}

interface CustomerSummary {
  id: number;
  username: string;
  email: string;
  phone: string;
  first_name: string;
  last_name: string;
  loyalty_points: number;
  date_joined: string;
  orders_count: number;
  paid_orders_count: number;
  total_spent_etb: string;
  last_order_at: string | null;
}

interface StaffShiftRow {
  id: number;
  username: string;
  full_name: string;
  role: string;
  status_updates_count: number;
  orders_handled_count: number;
  payments_approved_count: number;
  refunds_processed_count: number;
  last_activity_at: string | null;
}

interface HolidayClosure {
  id: number;
  date: string;
  reason: string;
  is_closed: boolean;
}

interface StaffMember {
  id: number;
  username: string;
  email: string;
  phone: string;
  first_name: string;
  last_name: string;
  role: 'ADMIN' | 'MANAGER' | 'CUSTOMER';
  is_active: boolean;
  is_staff: boolean;
  date_joined: string;
  last_login: string | null;
}

interface AuditLogEntry {
  id: number;
  actor_username: string;
  actor_role: string;
  action: string;
  target_type: string;
  target_id: string;
  ip_address: string;
  details: Record<string, unknown>;
  created_at: string;
}

interface SystemHealthPayload {
  generated_at: string;
  status: 'healthy' | 'degraded' | 'unhealthy';
  database: {
    primary: { status: string };
    replicas: Record<string, { status: string }>;
  };
  cache: { status: string };
  metrics: {
    failed_payments_24h: number;
    abandoned_payments_24h: number;
    stale_pending_payments: number;
    webhook_errors_24h: number;
    stuck_orders_count: number;
    audit_events_24h: number;
  };
  recent_payment_issues: {
    tx_ref: string;
    order_number: string;
    payment_method: string;
    status: string;
    failure_reason: string;
    updated_at: string;
  }[];
}

const EMPTY_ANALYTICS: Analytics = {
  daily_revenue: 0,
  monthly_revenue: 0,
  daily_orders_count: 0,
  monthly_orders_count: 0,
  total_revenue: 0,
  total_payments_revenue: 0,
  total_orders_count: 0,
  total_payments_count: 0,
  last_30_days_revenue: 0,
  last_30_days_orders_count: 0,
};

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  telebirr: 'Telebirr', cbebirr: 'CBE Birr', mpesa: 'M-Pesa', awashbirr: 'Awash Birr',
  ebirr: 'E-Birr', card: 'Card / Bank', cash: 'Cash on Delivery',
};

/** Highlight a money figure when it changes, so staff see revenue move live. */
function useMoneyFlash(value: number) {
  const [flash, setFlash] = useState<'up' | 'down' | null>(null);
  const previous = useRef(value);
  useEffect(() => {
    if (previous.current !== value) {
      setFlash(value > previous.current ? 'up' : 'down');
      previous.current = value;
      const t = setTimeout(() => setFlash(null), 1400);
      return () => clearTimeout(t);
    }
  }, [value]);
  return flash;
}

function MoneyCell({ value, className = '' }: { value: number; className?: string }) {
  const flash = useMoneyFlash(value);
  const { locale } = useLanguage();
  return (
    <span className={`font-display leading-none transition-colors duration-500 ${className} ${
      flash === 'up' ? 'text-emerald-300' : flash === 'down' ? 'text-red-300' : ''
    }`}>
      {value.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
      {flash && <span className="ml-2 align-middle text-[12px] font-sans font-bold">{flash === 'up' ? '▲' : '▼'}</span>}
    </span>
  );
}

interface RevenueReport {
  generated_at: string;
  range_days: number;
  order_type: string;
  summary: {
    range_days: number;
    revenue: number;
    orders: number;
    completed_orders: number;
    delivery_fees: number;
    average_order_value: number;
    daily: Array<{ day: string; revenue: number; orders: number }>;
  };
  top_items: Array<{
    item_name: string;
    quantity: number;
    revenue: number;
    orders: number;
  }>;
  peak_hours: {
    hours: Array<{ hour: number; orders: number; revenue: number }>;
    busiest_hour: number | null;
  };
  order_types: Array<{
    order_type: string;
    label: string;
    orders: number;
    revenue: number;
    share: number;
  }>;
  unpaid: {
    awaiting_payment: number;
    awaiting_payment_value: number;
    expired_last_30_days: number;
  };
}

export default function ManagerDashboard() {
  const { user, loading, logout, sessionExpired, authError, checkAuth, reportUnauthorized } = useAuth();
  const { t, tItem, tCategory, tItemDescription, locale, language } = useLanguage();
  const birr = language === 'am' ? 'ብር' : 'ETB';
  const {
    settings: cafeSettings,
    locations: cafeLocations,
    updateSettings,
    addLocation,
    updateLocation,
    deleteLocation,
    fetchAllEvents,
    createEvent,
    updateEvent,
    deleteEvent,
    refreshCafeData,
  } = useCafe();
  
  const [orders, setOrders] = useState<Order[]>([]);
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [reservations, setReservations] = useState<TableReservation[]>([]);
  const [analytics, setAnalytics] = useState<Analytics>(EMPTY_ANALYTICS);
  const [lastSync, setLastSync] = useState<Date | null>(null);
  
  const [activeTab, setActiveTab] = useState<'dashboard' | 'orders' | 'menu' | 'reservations' | 'customers' | 'reports' | 'cafe' | 'staff'>('dashboard');
  const [isMobileMoreOpen, setIsMobileMoreOpen] = useState(false);
  const [filterStatus, setFilterStatus] = useState<string>('ALL');
  const [isOpen, setIsOpen] = useState(true);
  const [isLoading, setIsLoading] = useState(true);
  const [liveError, setLiveError] = useState(false);
  const pollBusy = useRef(false);
  const pollFailures = useRef(0);
  const pollPausedUntil = useRef(0);
  const lastLiveVersion = useRef<{ orders: number; reservations: number } | null>(null);
  const lastFullSyncAt = useRef(0);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [selectedReceiptOrder, setSelectedReceiptOrder] = useState<Order | null>(null);
  const [receiptMode, setReceiptMode] = useState<'receipt' | 'kitchen'>('receipt');
  const [rejectOrder, setRejectOrder] = useState<Order | null>(null);
  const [rejectReason, setRejectReason] = useState<string>('Payment verification failed.');
  const [isRejectingPayment, setIsRejectingPayment] = useState<boolean>(false);
  const [refundOrder, setRefundOrder] = useState<Order | null>(null);
  const [refundReason, setRefundReason] = useState<string>('Customer requested refund');
  const [isRefundingPayment, setIsRefundingPayment] = useState<boolean>(false);

  // Customers, Staff Shifts, Holidays, Table QR, Push Alerts state
  const [customersList, setCustomersList] = useState<CustomerSummary[]>([]);
  const [customerSearch, setCustomerSearch] = useState('');
  const [isLoadingCustomers, setIsLoadingCustomers] = useState(false);
  const [selectedCustomerHistory, setSelectedCustomerHistory] = useState<{ customer: CustomerSummary; orders: Order[] } | null>(null);
  const [isLoadingCustomerHistory, setIsLoadingCustomerHistory] = useState(false);
  const [staffShifts, setStaffShifts] = useState<StaffShiftRow[]>([]);
  const [holidays, setHolidays] = useState<HolidayClosure[]>([]);
  const [holidayDate, setHolidayDate] = useState('');
  const [holidayReason, setHolidayReason] = useState('');
  const [isSavingHoliday, setIsSavingHoliday] = useState(false);
  const [qrTableCount, setQrTableCount] = useState<number>(8);
  const [qrOrigin, setQrOrigin] = useState<string>('https://bunahub.et');
  const [pushSupported, setPushSupported] = useState(false);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);

  // FR-D2: Sound & visual alert state for new paid (PLACED) orders
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [newOrderAlert, setNewOrderAlert] = useState<{
    order_number: string;
    contact_name: string;
    total_amount_etb: string;
  } | null>(null);
  const seenPlacedOrderIdsRef = useRef<Set<number> | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);

  // FR-D6 & FR-D7: Delivery zones & operational settings (default prep & tax rate)
  const [deliveryZones, setDeliveryZones] = useState<DeliveryZoneItem[]>([]);
  const [editingZone, setEditingZone] = useState<DeliveryZoneItem | null>(null);
  const [zoneForm, setZoneForm] = useState({ name: '', delivery_fee_etb: '50.00', is_active: true });
  const [isSavingZone, setIsSavingZone] = useState(false);
  const [opsSettingsForm, setOpsSettingsForm] = useState({
    default_prep_minutes: '20',
    tax_rate_percent: '0.00',
    address: 'Bole Medhanialem, Addis Ababa, Ethiopia',
    allow_cash_on_delivery: true,
    min_order_etb: '0.00',
    max_items_per_order: '50',
    busy_mode: false,
    busy_extra_prep_minutes: '15',
    busy_pause_orders: false,
  });
  const [isSavingOpsSettings, setIsSavingOpsSettings] = useState(false);

  // FR-M1: Category management state
  const [showCategoryManager, setShowCategoryManager] = useState(false);
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [categoryForm, setCategoryForm] = useState({
    name: '',
    icon: 'local_cafe',
    display_order: '0',
    is_active: true,
  });
  const [isSavingCategory, setIsSavingCategory] = useState(false);

  // Menu Management State
  const [menuSearch, setMenuSearch] = useState('');
  const [menuCategoryFilter, setMenuCategoryFilter] = useState('ALL');
  const [isItemModalOpen, setIsItemModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<MenuItem | null>(null);
  const [itemForm, setItemForm] = useState({
    name: '',
    category_id: '',
    price: '',
    description: '',
    image_url: '',
    is_signature: false,
    is_popular: false,
    is_new: false,
    is_available: true,
    is_daily_special: false,
    available_from: '',
    available_until: '',
    dietary_tags: [] as string[],
    allergens: [] as string[],
  });
  const [isSavingItem, setIsSavingItem] = useState(false);
  const [deleteConfirmItem, setDeleteConfirmItem] = useState<MenuItem | null>(null);
  const [isDeletingItem, setIsDeletingItem] = useState(false);

  // Search & Navigation Highlight State
  const [orderSearch, setOrderSearch] = useState('');
  const [highlightOrder, setHighlightOrder] = useState<string | null>(null);
  const [highlightRes, setHighlightRes] = useState<string | null>(null);

  // Orders View Mode: 'cards' (grid layout) vs 'table' (row-by-row layout)
  const [orderViewMode, setOrderViewMode] = useState<'cards' | 'table'>('cards');
  const [expandedOrderIds, setExpandedOrderIds] = useState<Set<number>>(new Set());

  useEffect(() => {
    if (typeof window !== 'undefined') {
      try {
        const saved = localStorage.getItem('bunahub_order_view_mode');
        if (saved === 'cards' || saved === 'table') {
          setOrderViewMode(saved);
        }
      } catch {}
    }
  }, []);

  const handleSetOrderViewMode = (mode: 'cards' | 'table') => {
    setOrderViewMode(mode);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('bunahub_order_view_mode', mode);
      } catch {}
    }
  };

  const toggleRowExpanded = (orderId: number) => {
    setExpandedOrderIds(prev => {
      const next = new Set(prev);
      if (next.has(orderId)) {
        next.delete(orderId);
      } else {
        next.add(orderId);
      }
      return next;
    });
  };

  // Menu Item Image Upload State (Supports both file upload and web link)
  const [imageInputMode, setImageInputMode] = useState<'upload' | 'url'>('upload');
  const [itemImageFile, setItemImageFile] = useState<File | null>(null);
  const [itemImagePreview, setItemImagePreview] = useState<string | null>(null);
  const [clearExistingImage, setClearExistingImage] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Handle URL query parameters and reactive notification navigation
  const syncFromUrl = useCallback(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const tabParam = params.get('tab');
    const orderParam = params.get('order');
    const highlightParam = params.get('highlight');
    const resParam = params.get('reservation');

    const isRes = resParam || (highlightParam && highlightParam.toUpperCase().startsWith('RES-'));
    const isOrd = orderParam || (highlightParam && highlightParam.toUpperCase().startsWith('ORD-'));

    if (isRes) {
      const code = resParam || highlightParam;
      setActiveTab('reservations');
      setHighlightRes(code);
      setTimeout(() => {
        const el = document.getElementById(`res-${code}`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 400);
    } else if (isOrd || orderParam) {
      const code = orderParam || highlightParam;
      setActiveTab('orders');
      setFilterStatus('ALL');
      setOrderSearch('');
      if (code) {
        setHighlightOrder(code);
        setTimeout(() => {
          const el = document.getElementById(`order-${code}`);
          if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 400);
      }
    } else if (tabParam && ['dashboard', 'orders', 'menu', 'reservations', 'reports', 'cafe', 'staff'].includes(tabParam)) {
      setActiveTab(tabParam as any);
    }
  }, []);

  useEffect(() => {
    syncFromUrl();
    const handleNotificationNav = () => {
      syncFromUrl();
    };
    window.addEventListener('popstate', syncFromUrl);
    window.addEventListener('notification-navigate', handleNotificationNav);
    return () => {
      window.removeEventListener('popstate', syncFromUrl);
      window.removeEventListener('notification-navigate', handleNotificationNav);
    };
  }, [syncFromUrl]);

  // Auto-expand highlighted order in table view so details are immediately visible
  useEffect(() => {
    if (highlightOrder && orders.length > 0) {
      const match = orders.find(o => o.order_number === highlightOrder);
      if (match) {
        setExpandedOrderIds(prev => new Set(prev).add(match.id));
      }
    }
  }, [highlightOrder, orders]);

  // Cafe Brand Identity State
  const [brandForm, setBrandForm] = useState({
    cafe_name: '',
    tagline: '',
    description: '',
    primary_phone: '',
    contact_email: '',
    opening_hours: '',
    ceremony_time: '',
  });
  const [isSavingSettings, setIsSavingSettings] = useState(false);

  // Homepage Slideshow Editor State
  const [slidesTab, setSlidesTab] = useState<'hero' | 'dining'>('hero');
  const [heroSlidesDraft, setHeroSlidesDraft] = useState<HomepageSlide[]>(DEFAULT_HERO_SLIDES);
  const [diningSlidesDraft, setDiningSlidesDraft] = useState<HomepageSlide[]>(DEFAULT_DINING_SLIDES);
  const [isSavingSlides, setIsSavingSlides] = useState(false);

  useEffect(() => {
    if (cafeSettings) {
      setBrandForm({
        cafe_name: cafeSettings.cafe_name || '',
        tagline: cafeSettings.tagline || '',
        description: cafeSettings.description || '',
        primary_phone: cafeSettings.primary_phone || '',
        contact_email: cafeSettings.contact_email || '',
        opening_hours: cafeSettings.opening_hours || '',
        ceremony_time: cafeSettings.ceremony_time || '',
      });
      setHeroSlidesDraft(
        cafeSettings.hero_slides && cafeSettings.hero_slides.length > 0
          ? cafeSettings.hero_slides
          : DEFAULT_HERO_SLIDES
      );
      setDiningSlidesDraft(
        cafeSettings.dining_slides && cafeSettings.dining_slides.length > 0
          ? cafeSettings.dining_slides
          : DEFAULT_DINING_SLIDES
      );
    }
  }, [cafeSettings]);

  // Branch Locations State
  const [isLocationModalOpen, setIsLocationModalOpen] = useState(false);
  const [editingLocation, setEditingLocation] = useState<CafeLocation | null>(null);
  const [locationForm, setLocationForm] = useState({
    name: '',
    address: '',
    city: 'Addis Ababa',
    phone: '',
    email: '',
    opening_hours: '7:00 AM – 9:00 PM',
    is_primary: false,
    is_active: true,
  });
  const [isSavingLocation, setIsSavingLocation] = useState(false);
  const [deleteConfirmLocation, setDeleteConfirmLocation] = useState<CafeLocation | null>(null);
  const [isDeletingLocation, setIsDeletingLocation] = useState(false);

  // Payment Accounts (Telebirr, CBE, Awash, E-Birr) State
  const [paymentAccounts, setPaymentAccounts] = useState<PaymentAccount[]>([]);
  const [isAccountModalOpen, setIsAccountModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<PaymentAccount | null>(null);
  const [accountForm, setAccountForm] = useState({
    method: 'telebirr',
    account_name: '',
    account_number: '',
    bank_name: '',
    instructions: '',
    is_active: true,
  });
  const [isSavingAccount, setIsSavingAccount] = useState(false);
  const [deleteConfirmAccount, setDeleteConfirmAccount] = useState<PaymentAccount | null>(null);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [isApprovingPayment, setIsApprovingPayment] = useState<number | null>(null);
  const [isVerifyingBank, setIsVerifyingBank] = useState<number | null>(null);

  // Events, Ads & Discounts State
  const [eventsList, setEventsList] = useState<PromotionalEvent[]>([]);
  const [isEventModalOpen, setIsEventModalOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<PromotionalEvent | null>(null);
  const [isSavingEvent, setIsSavingEvent] = useState(false);
  const [eventForm, setEventForm] = useState({
    title: '',
    subtitle: '',
    badge_text: '',
    kind: 'EVENT' as 'EVENT' | 'DISCOUNT' | 'AD',
    discount_percent: 0,
    promo_code: '',
    min_order_etb: '0',
    cta_label: 'Order Now',
    cta_href: '#menu',
    image_url: '',
    starts_at: '',
    ends_at: '',
    is_active: true,
  });

  const loadManagerEvents = useCallback(async () => {
    const all = await fetchAllEvents();
    setEventsList(all);
  }, [fetchAllEvents]);

  useEffect(() => {
    if (user && (user.role === 'MANAGER' || user.role === 'ADMIN')) {
      void loadManagerEvents();
    }
  }, [user, loadManagerEvents]);
  const [bankVerificationResults, setBankVerificationResults] = useState<Record<number, any>>({});
  const [viewingReceipt, setViewingReceipt] = useState<{
    order: Order;
    url: string;
    type: 'pdf' | 'image';
  } | null>(null);

  // Staff Management State (Admin-only, SRS FR-D10)
  const [staffMembers, setStaffMembers] = useState<StaffMember[]>([]);
  const [isLoadingStaff, setIsLoadingStaff] = useState(false);
  const [staffSearch, setStaffSearch] = useState('');
  const [staffRoleFilter, setStaffRoleFilter] = useState<'STAFF' | 'ADMIN' | 'MANAGER' | 'ALL'>('STAFF');
  const [isStaffModalOpen, setIsStaffModalOpen] = useState(false);
  const [editingStaff, setEditingStaff] = useState<StaffMember | null>(null);
  const [staffForm, setStaffForm] = useState({
    username: '',
    email: '',
    phone: '',
    first_name: '',
    last_name: '',
    role: 'MANAGER' as 'ADMIN' | 'MANAGER' | 'CUSTOMER',
    is_active: true,
    password: '',
  });
  const [staffFormError, setStaffFormError] = useState<string | null>(null);
  const [isSavingStaff, setIsSavingStaff] = useState(false);
  const [deleteConfirmStaff, setDeleteConfirmStaff] = useState<StaffMember | null>(null);
  const [isDeletingStaff, setIsDeletingStaff] = useState(false);

  useBodyScrollLock(
    Boolean(
      isItemModalOpen ||
      deleteConfirmItem ||
      isLocationModalOpen ||
      deleteConfirmLocation ||
      deleteConfirmAccount ||
      isAccountModalOpen ||
      isStaffModalOpen ||
      deleteConfirmStaff ||
      rejectOrder ||
      refundOrder ||
      selectedCustomerHistory ||
      viewingReceipt ||
      isMobileMoreOpen ||
      isEventModalOpen
    )
  );

  // Reports state
  const [reportData, setReportData] = useState<RevenueReport | null>(null);
  const [reportRange, setReportRange] = useState<'7d' | '30d' | '90d' | 'all'>('all');
  const [reportOrderType, setReportOrderType] = useState<string>('ALL');
  const [isLoadingReport, setIsLoadingReport] = useState(false);
  const [dashboardChartPeriod, setDashboardChartPeriod] = useState<'7d' | '30d'>('30d');
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [auditSearch, setAuditSearch] = useState('');
  const [isLoadingAuditLogs, setIsLoadingAuditLogs] = useState(false);
  const [systemHealth, setSystemHealth] = useState<SystemHealthPayload | null>(null);
  const [isLoadingSystemHealth, setIsLoadingSystemHealth] = useState(false);

  const fetchSystemHealth = useCallback(async () => {
    setIsLoadingSystemHealth(true);
    try {
      const res = await apiFetch('/api/v1/system-health/', { cache: 'no-store' });
      if (res.ok) {
        setSystemHealth(await res.json());
      }
    } catch {
    } finally {
      setIsLoadingSystemHealth(false);
    }
  }, []);

  const fetchAuditLogs = useCallback(async (search = '') => {
    setIsLoadingAuditLogs(true);
    try {
      const qs = search.trim() ? `?limit=100&search=${encodeURIComponent(search.trim())}` : '?limit=100';
      const res = await apiFetch(`/api/v1/audit-logs/${qs}`, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setAuditLogs(Array.isArray(data?.results) ? data.results : []);
      }
    } catch {
    } finally {
      setIsLoadingAuditLogs(false);
    }
  }, []);

  const fetchReport = useCallback(async () => {
    setIsLoadingReport(true);
    try {
      const typeParam = reportOrderType === 'ALL' ? '' : `&order_type=${reportOrderType}`;
      const [res, shiftRes] = await Promise.all([
        apiFetch(`/api/v1/reports/?range=${reportRange}${typeParam}`),
        apiFetch(`/api/v1/reports/shifts/?range=${reportRange}`),
      ]);
      void fetchAuditLogs(auditSearch);
      void fetchSystemHealth();
      if (res.status === 401) {
        reportUnauthorized();
        return;
      }
      if (res.ok) {
        const data = await res.json();
        setReportData(data);
      }
      if (shiftRes.ok) {
        const sData = await shiftRes.json();
        setStaffShifts(Array.isArray(sData?.shifts) ? sData.shifts : []);
      }
    } catch (e) {
      console.error('Failed to fetch report:', e);
    } finally {
      setIsLoadingReport(false);
    }
  }, [reportOrderType, reportRange, reportUnauthorized]);

  const fetchCustomers = useCallback(async (search = '') => {
    setIsLoadingCustomers(true);
    try {
      const qs = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
      const res = await apiFetch(`/api/v1/customers/${qs}`, { cache: 'no-store' });
      if (res.status === 401) {
        reportUnauthorized();
        return;
      }
      if (res.ok) {
        const data = await res.json();
        setCustomersList(Array.isArray(data?.results) ? data.results : Array.isArray(data) ? data : []);
      }
    } catch (e) {
      console.error('Failed to fetch customers:', e);
    } finally {
      setIsLoadingCustomers(false);
    }
  }, [reportUnauthorized]);

  const handleOpenCustomerHistory = async (customer: CustomerSummary) => {
    setSelectedCustomerHistory({ customer, orders: [] });
    setIsLoadingCustomerHistory(true);
    try {
      const res = await apiFetch(`/api/v1/customers/${customer.id}/orders/`, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setSelectedCustomerHistory({
          customer: data.customer || customer,
          orders: Array.isArray(data.orders) ? data.orders : [],
        });
      }
    } finally {
      setIsLoadingCustomerHistory(false);
    }
  };

  const fetchHolidays = useCallback(async () => {
    try {
      const res = await apiFetch('/api/v1/holidays/', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setHolidays(Array.isArray(data) ? data : data.results || []);
      }
    } catch {}
  }, []);

  const handleSaveHoliday = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!holidayDate) return;
    setIsSavingHoliday(true);
    try {
      const res = await apiFetch('/api/v1/holidays/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: holidayDate, reason: holidayReason.trim() || 'Holiday Closure', is_closed: true }),
      });
      if (res.ok) {
        setHolidayDate('');
        setHolidayReason('');
        await fetchHolidays();
        setActionMsg(t('Holiday closure saved.'));
        setTimeout(() => setActionMsg(null), 3000);
      }
    } finally {
      setIsSavingHoliday(false);
    }
  };

  const handleDeleteHoliday = async (holidayId: number) => {
    const res = await apiFetch(`/api/v1/holidays/${holidayId}/`, { method: 'DELETE' });
    if (res.ok) {
      setHolidays((prev) => prev.filter((h) => h.id !== holidayId));
    }
  };

  const handleRefundPayment = async () => {
    if (!refundOrder?.latest_payment?.id) return;
    setIsRefundingPayment(true);
    try {
      const res = await apiFetch(`/api/v1/payments/${refundOrder.latest_payment.id}/refund/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: refundReason.trim() || 'Refunded by manager' }),
      });
      if (res.ok) {
        setRefundOrder(null);
        setActionMsg(t('Payment refunded and customer notified.'));
        setTimeout(() => setActionMsg(null), 3500);
        await pollLive(true);
      } else {
        const err = await res.json().catch(() => ({}));
        setActionMsg(err.detail || t('Could not process refund.'));
        setTimeout(() => setActionMsg(null), 3500);
      }
    } finally {
      setIsRefundingPayment(false);
    }
  };

  const handleExportCsv = () => {
    const typeParam = reportOrderType === 'ALL' ? '' : `&order_type=${reportOrderType}`;
    window.open(`/api/v1/reports/export.csv?range=${reportRange}${typeParam}`, '_blank');
  };

  const fetchStaffMembers = useCallback(async () => {
    if (!user || user.role !== 'ADMIN') return;
    setIsLoadingStaff(true);
    try {
      const params = new URLSearchParams({ page_size: '200' });
      if (staffRoleFilter !== 'STAFF') {
        params.set('role', staffRoleFilter);
      }
      if (staffSearch.trim()) {
        params.set('search', staffSearch.trim());
      }
      const res = await apiFetch(`/api/v1/staff/?${params.toString()}`, { cache: 'no-store' });
      if (res.status === 401) {
        reportUnauthorized();
        return;
      }
      if (res.ok) {
        const data = await res.json();
        setStaffMembers(Array.isArray(data) ? data : data.results || []);
      }
    } catch (e) {
      console.error('Failed to fetch staff members:', e);
    } finally {
      setIsLoadingStaff(false);
    }
  }, [user, staffRoleFilter, staffSearch, reportUnauthorized]);

  const playNewOrderChime = useCallback(() => {
    if (!soundEnabled || typeof window === 'undefined') return;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      if (!audioCtxRef.current) {
        audioCtxRef.current = new AudioCtx();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      const now = ctx.currentTime;
      const notes = [523.25, 659.25, 783.99];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.11);
        gain.gain.setValueAtTime(0.001, now + idx * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.16, now + idx * 0.11 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.34);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.11);
        osc.stop(now + idx * 0.11 + 0.36);
      });
    } catch {
      // Ignore browser autoplay restrictions until user interacts.
    }
  }, [soundEnabled]);

  const fetchDeliveryZones = useCallback(async () => {
    try {
      const res = await apiFetch('/api/v1/delivery-zones/?all=true', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setDeliveryZones(Array.isArray(data) ? data : data.results || []);
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setQrOrigin(window.location.origin);
      try {
        const savedSound = localStorage.getItem('buna-hub:manager-sound');
        if (savedSound === 'off') setSoundEnabled(false);
      } catch {}
      setPushSupported(isPushSupported() || 'Notification' in window);
      if ('Notification' in window && Notification.permission === 'granted' && 'serviceWorker' in navigator) {
        navigator.serviceWorker
          .getRegistration('/sw.js')
          .then((reg) => reg?.pushManager?.getSubscription())
          .then((sub) => { if (sub) setPushEnabled(true); })
          .catch(() => {});
      }
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    if (activeTab === 'reports') {
      fetchReport();
    }
    if (activeTab === 'customers') {
      void fetchCustomers(customerSearch);
    }
    if (activeTab === 'cafe') {
      void fetchHolidays();
      void fetchDeliveryZones();
    }
    if (activeTab === 'staff' && user.role === 'ADMIN') {
      void fetchStaffMembers();
    }
  }, [user, activeTab, fetchReport, fetchCustomers, customerSearch, fetchHolidays, fetchDeliveryZones, fetchStaffMembers]);

  /**
   * Sub-3s live-refresh loop for orders, revenue, and reservations.
   *
   * Polls the zero-DB `/api/v1/live-version/` endpoint every 2 seconds and only
   * triggers full `orders`, `analytics`, and `reservations` queries when a shared
   * revision changes (or every 30s as a safety sync). Failures back off
   * exponentially (5s → 10s → 20s → 40s, capped at 60s).
   */
  const pollLive = async (force = false) => {
    if (pollBusy.current) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if (!force && Date.now() < pollPausedUntil.current) return;
    pollBusy.current = true;
    try {
      let shouldFetchFull = force || lastLiveVersion.current === null || (Date.now() - lastFullSyncAt.current >= 30_000);
      try {
        const revRes = await apiFetch('/api/v1/live-version/');
        if (revRes.ok) {
          const revData = await revRes.json();
          const nextOrders = Number(revData?.orders || 0);
          const nextReservations = Number(revData?.reservations || 0);
          if (
            !lastLiveVersion.current ||
            lastLiveVersion.current.orders !== nextOrders ||
            lastLiveVersion.current.reservations !== nextReservations
          ) {
            shouldFetchFull = true;
          }
          lastLiveVersion.current = { orders: nextOrders, reservations: nextReservations };
        } else if (revRes.status >= 500) {
          shouldFetchFull = true;
        }
      } catch {
        shouldFetchFull = true;
      }

      if (!shouldFetchFull) {
        pollFailures.current = 0;
        pollPausedUntil.current = 0;
        setLiveError(false);
        return;
      }

      const results = await Promise.all([fetchOrders(), fetchAnalytics(), fetchReservations()]);
      const failed = results.some(ok => ok === false);
      if (failed) {
        pollFailures.current += 1;
        const delay = Math.min(5000 * 2 ** (pollFailures.current - 1), 60000);
        pollPausedUntil.current = Date.now() + delay;
      } else {
        pollFailures.current = 0;
        pollPausedUntil.current = 0;
        lastFullSyncAt.current = Date.now();
      }
      setLiveError(failed);
    } finally {
      pollBusy.current = false;
    }
  };

  useEffect(() => {
    if (!user) return;
    fetchStoreStatus();
    fetchMenuItems();
    fetchCategories();
    fetchPaymentAccounts();
    pollLive(true);

    const onFocus = () => {
      void fetchStoreStatus();
      void pollLive(true);
    };

    // Check shared live-revision every 2s so new paid orders appear within <3s
    const interval = setInterval(() => {
      void pollLive(false);
    }, 2000);

    // Refresh open/closed status every minute so scheduled closing updates live
    const storeTimer = setInterval(() => {
      void fetchStoreStatus();
    }, 60000);

    // Catch up immediately when the manager comes back to the tab
    window.addEventListener('focus', onFocus);

    return () => {
      clearInterval(interval);
      clearInterval(storeTimer);
      window.removeEventListener('focus', onFocus);
    };
    // Deliberately keyed on `user` alone. The fetchers are plain functions,
    // recreated on every render, so listing them would tear down and rebuild the
    // interval on every render - a request loop against the API.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const fetchOrders = async (): Promise<boolean> => {
    try {
      const res = await apiFetch('/api/v1/orders/?page_size=200', {
        headers: { 'Cache-Control': 'no-cache' },
      });
      if (res.status === 401) {
        reportUnauthorized();
        return false;
      }
      if (!res.ok) return false;
      const data = await res.json();
      const nextList: Order[] = Array.isArray(data) ? data : data.results || [];
      const placedOrders = nextList.filter((o) => o.status === 'PLACED');
      if (seenPlacedOrderIdsRef.current === null) {
        seenPlacedOrderIdsRef.current = new Set(placedOrders.map((o) => o.id));
      } else {
        const newlyArrived = placedOrders.filter((o) => !seenPlacedOrderIdsRef.current!.has(o.id));
        placedOrders.forEach((o) => seenPlacedOrderIdsRef.current!.add(o.id));
        if (newlyArrived.length > 0) {
          const latest = newlyArrived[0];
          setNewOrderAlert({
            order_number: latest.order_number,
            contact_name: latest.contact_name,
            total_amount_etb: latest.total_amount_etb,
          });
          playNewOrderChime();
        }
      }
      setOrders(nextList);
      return true;
    } catch (e) {
      console.error(e);
      return false;
    } finally {
      setIsLoading(false);
    }
  };

  const fetchMenuItems = async () => {
    try {
      const res = await apiFetch('/api/v1/menu/items/?page_size=200');
      if (res.ok) {
        const data = await res.json();
        setMenuItems(Array.isArray(data) ? data : data.results || []);
      }
    } catch (e) {
      console.error(e);
    }
  };

  const fetchCategories = async () => {
    try {
      const res = await apiFetch('/api/v1/menu/categories/?all=true', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setCategories(Array.isArray(data) ? data : data.results || []);
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!categoryForm.name.trim()) return;
    setIsSavingCategory(true);
    try {
      const url = editingCategory
        ? `/api/v1/menu/categories/${editingCategory.id}/`
        : '/api/v1/menu/categories/';
      const method = editingCategory ? 'PATCH' : 'POST';
      const res = await apiFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: categoryForm.name.trim(),
          icon: categoryForm.icon.trim() || 'local_cafe',
          display_order: Math.max(0, Number(categoryForm.display_order) || 0),
          is_active: categoryForm.is_active,
        }),
      });
      if (res.ok) {
        setEditingCategory(null);
        setCategoryForm({ name: '', icon: 'local_cafe', display_order: '0', is_active: true });
        await fetchCategories();
        setActionMsg(editingCategory ? t('Category updated.') : t('Category created.'));
        setTimeout(() => setActionMsg(null), 3000);
      } else {
        const err = await res.json().catch(() => ({}));
        setActionMsg(err.error || err.detail || t('Could not save category.'));
        setTimeout(() => setActionMsg(null), 3500);
      }
    } finally {
      setIsSavingCategory(false);
    }
  };

  const handleToggleCategoryActive = async (cat: Category) => {
    const res = await apiFetch(`/api/v1/menu/categories/${cat.id}/`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: !(cat.is_active ?? true) }),
    });
    if (res.ok) {
      await fetchCategories();
    }
  };

  const handleDeleteCategory = async (cat: Category) => {
    const res = await apiFetch(`/api/v1/menu/categories/${cat.id}/`, { method: 'DELETE' });
    if (res.ok || res.status === 204) {
      await fetchCategories();
      setActionMsg(t('Category deleted.'));
      setTimeout(() => setActionMsg(null), 3000);
    } else {
      const err = await res.json().catch(() => ({}));
      setActionMsg(err.error || err.detail || t('Cannot delete category while items belong to it.'));
      setTimeout(() => setActionMsg(null), 4000);
    }
  };

  const handleSaveZone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!zoneForm.name.trim()) return;
    setIsSavingZone(true);
    try {
      const url = editingZone ? `/api/v1/delivery-zones/${editingZone.id}/` : '/api/v1/delivery-zones/';
      const method = editingZone ? 'PATCH' : 'POST';
      const feeNum = Math.max(0, Number(zoneForm.delivery_fee_etb) || 0);
      const res = await apiFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: zoneForm.name.trim(),
          delivery_fee_etb: feeNum.toFixed(2),
          is_active: zoneForm.is_active,
        }),
      });
      if (res.ok) {
        setEditingZone(null);
        setZoneForm({ name: '', delivery_fee_etb: '50.00', is_active: true });
        await fetchDeliveryZones();
        setActionMsg(editingZone ? t('Delivery zone updated.') : t('Delivery zone added.'));
        setTimeout(() => setActionMsg(null), 3000);
      } else {
        const err = await res.json().catch(() => ({}));
        setActionMsg(err.error || err.detail || t('Failed to save delivery zone.'));
        setTimeout(() => setActionMsg(null), 3500);
      }
    } finally {
      setIsSavingZone(false);
    }
  };

  const handleToggleZoneActive = async (zone: DeliveryZoneItem) => {
    const res = await apiFetch(`/api/v1/delivery-zones/${zone.id}/`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: !zone.is_active }),
    });
    if (res.ok) {
      await fetchDeliveryZones();
    }
  };

  const handleDeleteZone = async (zone: DeliveryZoneItem) => {
    const res = await apiFetch(`/api/v1/delivery-zones/${zone.id}/`, { method: 'DELETE' });
    if (res.ok || res.status === 204) {
      await fetchDeliveryZones();
      setActionMsg(t('Delivery zone removed.'));
      setTimeout(() => setActionMsg(null), 3000);
    }
  };

  const handleSaveOpsSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingOpsSettings(true);
    try {
      const prepVal = Math.max(1, Math.min(240, Math.round(Number(opsSettingsForm.default_prep_minutes) || 20)));
      const taxVal = Math.max(0, Math.min(50, Number(opsSettingsForm.tax_rate_percent) || 0));
      const minOrderVal = Math.max(0, Number(opsSettingsForm.min_order_etb) || 0);
      const maxItemsVal = Math.max(1, Math.min(200, Math.round(Number(opsSettingsForm.max_items_per_order) || 50)));
      const busyExtraVal = Math.max(0, Math.min(120, Math.round(Number(opsSettingsForm.busy_extra_prep_minutes) || 0)));
      const res = await apiFetch('/api/v1/restaurant-settings/', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          default_prep_minutes: prepVal,
          tax_rate_percent: taxVal.toFixed(2),
          address: opsSettingsForm.address.trim() || 'Bole Medhanialem, Addis Ababa, Ethiopia',
          allow_cash_on_delivery: opsSettingsForm.allow_cash_on_delivery,
          min_order_etb: minOrderVal.toFixed(2),
          max_items_per_order: maxItemsVal,
          busy_mode: opsSettingsForm.busy_mode,
          busy_extra_prep_minutes: busyExtraVal,
          busy_pause_orders: opsSettingsForm.busy_pause_orders,
        }),
      });
      if (res.ok) {
        await fetchStoreStatus();
        setActionMsg(t('Operational settings updated.'));
        setTimeout(() => setActionMsg(null), 3000);
      } else {
        const err = await res.json().catch(() => ({}));
        setActionMsg(err.error || err.detail || t('Failed to save operational settings.'));
        setTimeout(() => setActionMsg(null), 3500);
      }
    } finally {
      setIsSavingOpsSettings(false);
    }
  };

  const fetchPaymentAccounts = async () => {
    try {
      const res = await apiFetch('/api/v1/payments/accounts/');
      if (res.ok) {
        const data = await res.json();
        setPaymentAccounts(Array.isArray(data) ? data : data.results || []);
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleOpenAddStaff = () => {
    setEditingStaff(null);
    setStaffFormError(null);
    setStaffForm({
      username: '',
      email: '',
      phone: '',
      first_name: '',
      last_name: '',
      role: 'MANAGER',
      is_active: true,
      password: '',
    });
    setIsStaffModalOpen(true);
  };

  const handleOpenEditStaff = (member: StaffMember) => {
    setEditingStaff(member);
    setStaffFormError(null);
    setStaffForm({
      username: member.username,
      email: member.email,
      phone: member.phone || '',
      first_name: member.first_name || '',
      last_name: member.last_name || '',
      role: member.role,
      is_active: member.is_active,
      password: '',
    });
    setIsStaffModalOpen(true);
  };

  const formatStaffApiError = (data: Record<string, unknown>, fallback: string): string => {
    if (!data || typeof data !== 'object') return fallback;
    if (typeof data.error === 'string') return data.error;
    if (typeof data.detail === 'string') return data.detail;
    for (const [key, val] of Object.entries(data)) {
      if (Array.isArray(val) && val.length > 0) {
        return `${key}: ${String(val[0])}`;
      }
      if (typeof val === 'string' && val) {
        return `${key}: ${val}`;
      }
    }
    return fallback;
  };

  const handleSaveStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    setStaffFormError(null);
    if (!staffForm.email.trim()) {
      setStaffFormError(t('Email address is required.'));
      return;
    }
    if (!editingStaff && staffForm.password.length < 6) {
      setStaffFormError(t('Password must be at least 6 characters long.'));
      return;
    }
    if (editingStaff && staffForm.password && staffForm.password.length < 6) {
      setStaffFormError(t('Password must be at least 6 characters long.'));
      return;
    }

    setIsSavingStaff(true);
    try {
      const payload: Record<string, unknown> = {
        email: staffForm.email.trim(),
        phone: staffForm.phone.trim(),
        first_name: staffForm.first_name.trim(),
        last_name: staffForm.last_name.trim(),
        role: staffForm.role,
        is_active: staffForm.is_active,
      };
      if (staffForm.username.trim()) {
        payload.username = staffForm.username.trim();
      }
      if (staffForm.password) {
        payload.password = staffForm.password;
      }

      const url = editingStaff ? `/api/v1/staff/${editingStaff.id}/` : '/api/v1/staff/';
      const method = editingStaff ? 'PATCH' : 'POST';
      const res = await apiFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStaffFormError(formatStaffApiError(data, t('Failed to save staff member.', 'የሠራተኛ መለያ ማስቀመጥ አልተሳካም።')));
        return;
      }

      setIsStaffModalOpen(false);
      await fetchStaffMembers();
      setActionMsg(
        editingStaff
          ? t('Staff account updated successfully!', 'የሠራተኛ መለያ በተሳካ ሁኔታ ተሻሽሏል!')
          : t('Staff account created successfully!', 'አዲስ የሠራተኛ መለያ በተሳካ ሁኔታ ተፈጥሯል!')
      );
      setTimeout(() => setActionMsg(null), 3500);
    } catch {
      setStaffFormError(t('Failed to save staff member.', 'የሠራተኛ መለያ ማስቀመጥ አልተሳካም።'));
    } finally {
      setIsSavingStaff(false);
    }
  };

  const handleToggleStaffActive = async (member: StaffMember) => {
    try {
      const res = await apiFetch(`/api/v1/staff/${member.id}/`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: !member.is_active }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionMsg(`❌ ${formatStaffApiError(data, t('Failed to update staff status.', 'የሠራተኛ ሁኔታ ማስተካከል አልተሳካም።'))}`);
        setTimeout(() => setActionMsg(null), 4000);
        return;
      }
      await fetchStaffMembers();
      setActionMsg(
        data.is_active
          ? t('Staff account activated.', 'የሠራተኛ መለያ ንቁ ሆኗል።')
          : t('Staff account deactivated.', 'የሠራተኛ መለያ ታግዷል።')
      );
      setTimeout(() => setActionMsg(null), 3000);
    } catch {
      setActionMsg(`❌ ${t('Failed to update staff status.', 'የሠራተኛ ሁኔታ ማስተካከል አልተሳካም።')}`);
      setTimeout(() => setActionMsg(null), 3000);
    }
  };

  const handleConfirmDeleteStaff = async () => {
    if (!deleteConfirmStaff) return;
    setIsDeletingStaff(true);
    try {
      const res = await apiFetch(`/api/v1/staff/${deleteConfirmStaff.id}/`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setActionMsg(`❌ ${formatStaffApiError(data, t('Failed to delete staff account.', 'የሠራተኛ መለያ መሰረዝ አልተሳካም።'))}`);
        setTimeout(() => setActionMsg(null), 4000);
        return;
      }
      setDeleteConfirmStaff(null);
      await fetchStaffMembers();
      setActionMsg(t('Staff account deleted.', 'የሠራተኛ መለያ ተሰርዟል።'));
      setTimeout(() => setActionMsg(null), 3000);
    } catch {
      setActionMsg(`❌ ${t('Failed to delete staff account.', 'የሠራተኛ መለያ መሰረዝ አልተሳካም።')}`);
      setTimeout(() => setActionMsg(null), 3000);
    } finally {
      setIsDeletingStaff(false);
    }
  };

  const handleOpenAddAccount = () => {
    setEditingAccount(null);
    setAccountForm({
      method: 'telebirr',
      account_name: '',
      account_number: '',
      bank_name: '',
      instructions: '',
      is_active: true,
    });
    setIsAccountModalOpen(true);
  };

  const handleOpenEditAccount = (acc: PaymentAccount) => {
    setEditingAccount(acc);
    setAccountForm({
      method: acc.method,
      account_name: acc.account_name,
      account_number: acc.account_number,
      bank_name: acc.bank_name || '',
      instructions: acc.instructions || '',
      is_active: acc.is_active,
    });
    setIsAccountModalOpen(true);
  };

  const handleToggleAccountActive = async (acc: PaymentAccount) => {
    try {
      const res = await apiFetch(`/api/v1/payments/accounts/${acc.id}/`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: !acc.is_active }),
      });
      if (res.ok) {
        fetchPaymentAccounts();
      }
    } catch {}
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingAccount(true);
    try {
      const url = editingAccount
        ? `/api/v1/payments/accounts/${editingAccount.id}/`
        : '/api/v1/payments/accounts/';
      const method = editingAccount ? 'PATCH' : 'POST';
      const res = await apiFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(accountForm),
      });
      if (res.ok) {
        setIsAccountModalOpen(false);
        setActionMsg(`✅ ${editingAccount ? t('Payment account updated!') : t('Payment account added!')}`);
        setTimeout(() => setActionMsg(null), 3000);
        await fetchPaymentAccounts();
      } else {
        const err = await res.json().catch(() => ({}));
        setActionMsg(err.error || err.detail || t('Failed to save payment account.'));
      }
    } catch (err: any) {
      setActionMsg(err.message || t('Error saving payment account.'));
    } finally {
      setIsSavingAccount(false);
    }
  };

  const handleConfirmDeleteAccount = async () => {
    if (!deleteConfirmAccount) return;
    setIsDeletingAccount(true);
    try {
      const res = await apiFetch(`/api/v1/payments/accounts/${deleteConfirmAccount.id}/`, {
        method: 'DELETE',
      });
      if (res.ok) {
        setActionMsg(`🗑️ ${t('Payment account deleted.')}`);
        setTimeout(() => setActionMsg(null), 3000);
        setDeleteConfirmAccount(null);
        await fetchPaymentAccounts();
      } else {
        const err = await res.json().catch(() => ({}));
        setActionMsg(err.error || err.detail || t('Failed to delete payment account.'));
      }
    } catch (e: any) {
      setActionMsg(e.message || t('Error deleting payment account.'));
    } finally {
      setIsDeletingAccount(false);
    }
  };

  const handleOpenAddItem = () => {
    setEditingItem(null);
    setItemForm({
      name: '',
      category_id: categories.length > 0 ? String(categories[0].id) : '',
      price: '',
      description: '',
      image_url: '',
      is_signature: false,
      is_popular: false,
      is_new: false,
      is_available: true,
      is_daily_special: false,
      available_from: '',
      available_until: '',
      dietary_tags: [],
      allergens: [],
    });
    setImageInputMode('upload');
    setItemImageFile(null);
    setItemImagePreview(null);
    setClearExistingImage(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
    setIsItemModalOpen(true);
  };

  const handleOpenEditItem = (item: MenuItem) => {
    setEditingItem(item);
    const catId = item.category?.id || categories.find(c => c.slug === item.category_slug || c.name === item.category_name)?.id || (categories.length > 0 ? categories[0].id : '');
    setItemForm({
      name: item.name,
      category_id: String(catId),
      price: String(item.price ?? item.base_price_etb ?? ''),
      description: item.description || '',
      image_url: item.image_url || '',
      is_signature: !!item.is_signature,
      is_popular: !!item.is_popular,
      is_new: !!item.is_new,
      is_available: item.is_available ?? true,
      is_daily_special: !!item.is_daily_special,
      available_from: item.available_from ? item.available_from.slice(0, 5) : '',
      available_until: item.available_until ? item.available_until.slice(0, 5) : '',
      dietary_tags: item.dietary_tags || [],
      allergens: item.allergens || [],
    });
    setItemImageFile(null);
    setClearExistingImage(false);
    if (item.image_display) {
      setItemImagePreview(item.image_display);
      setImageInputMode(item.image_url && item.image_url === item.image_display ? 'url' : 'upload');
    } else {
      setItemImagePreview(null);
      setImageInputMode('upload');
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
    setIsItemModalOpen(true);
  };

  const handleImageFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (file.size > 5 * 1024 * 1024) {
        setActionMsg(t('Image size exceeds 5MB limit. Please choose a smaller file.'));
        setTimeout(() => setActionMsg(null), 3500);
        return;
      }
      setItemImageFile(file);
      setItemImagePreview(URL.createObjectURL(file));
      setClearExistingImage(false);
    }
  };

  const handleDropImage = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const file = e.dataTransfer.files?.[0];
    if (file && file.type.startsWith('image/')) {
      if (file.size > 5 * 1024 * 1024) {
        setActionMsg(t('Image size exceeds 5MB limit. Please choose a smaller file.'));
        setTimeout(() => setActionMsg(null), 3500);
        return;
      }
      setItemImageFile(file);
      setItemImagePreview(URL.createObjectURL(file));
      setClearExistingImage(false);
    }
  };

  const handleRemoveImage = () => {
    setItemImageFile(null);
    setItemImagePreview(null);
    setItemForm(prev => ({ ...prev, image_url: '' }));
    setClearExistingImage(true);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleSaveMenuItem = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingItem(true);
    try {
      const url = editingItem ? `/api/v1/menu/items/${editingItem.id}/` : '/api/v1/menu/items/';
      const method = editingItem ? 'PATCH' : 'POST';

      let res: Response;
      const effectiveCatId = itemForm.category_id || (categories.length > 0 ? String(categories[0].id) : '');
      const parsedPrice = parseFloat(itemForm.price) || 0;

      if (itemImageFile) {
        // Send multipart form data for file upload
        const formData = new FormData();
        formData.append('name', itemForm.name.trim());
        formData.append('description', itemForm.description.trim());
        formData.append('price', String(parsedPrice));
        formData.append('base_price_etb', String(parsedPrice));
        if (effectiveCatId) {
          formData.append('category_id', effectiveCatId);
        }
        formData.append('is_signature', String(itemForm.is_signature));
        formData.append('is_popular', String(itemForm.is_popular));
        formData.append('is_new', String(itemForm.is_new));
        formData.append('is_available', String(itemForm.is_available));
        formData.append('is_daily_special', String(itemForm.is_daily_special));
        if (itemForm.available_from) formData.append('available_from', itemForm.available_from);
        if (itemForm.available_until) formData.append('available_until', itemForm.available_until);
        formData.append('dietary_tags', JSON.stringify(itemForm.dietary_tags));
        formData.append('allergens', JSON.stringify(itemForm.allergens));
        formData.append('image', itemImageFile);
        if (editingItem) {
          formData.append('clear_image', 'false');
        }

        res = await apiFetch(url, {
          method,
          body: formData,
        });
      } else {
        // Send JSON payload
        const payload: Record<string, any> = {
          name: itemForm.name.trim(),
          description: itemForm.description.trim(),
          price: parsedPrice,
          base_price_etb: parsedPrice,
          image_url: itemForm.image_url.trim(),
          is_signature: itemForm.is_signature,
          is_popular: itemForm.is_popular,
          is_new: itemForm.is_new,
          is_available: itemForm.is_available,
          is_daily_special: itemForm.is_daily_special,
          available_from: itemForm.available_from || null,
          available_until: itemForm.available_until || null,
          dietary_tags: itemForm.dietary_tags,
          allergens: itemForm.allergens,
        };
        if (effectiveCatId) {
          payload.category_id = Number(effectiveCatId);
        }
        if (clearExistingImage) {
          payload.clear_image = true;
          payload.image_url = '';
        } else if (imageInputMode === 'url' && itemForm.image_url.trim()) {
          // If manager switched to URL mode and provided a URL, clear old image file so URL is displayed
          payload.clear_image = true;
        }

        res = await apiFetch(url, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      }

      if (res.ok) {
        setIsItemModalOpen(false);
        setItemImageFile(null);
        setItemImagePreview(null);
        await fetchMenuItems();
        setActionMsg(editingItem ? t('Item updated successfully!') : t('Item created successfully!'));
        setTimeout(() => setActionMsg(null), 3500);
      } else {
        const err = await res.json().catch(() => ({}));
        let errorMsg = err.detail || err.error;
        if (!errorMsg && typeof err === 'object' && Object.keys(err).length > 0) {
          errorMsg = Object.entries(err)
            .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`)
            .join(' | ');
        }
        setActionMsg(errorMsg || t('Failed to save menu item.'));
        setTimeout(() => setActionMsg(null), 4500);
      }
    } catch {
      setActionMsg(t('Failed to save menu item.'));
      setTimeout(() => setActionMsg(null), 3500);
    } finally {
      setIsSavingItem(false);
    }
  };

  const handleDeleteMenuItem = async () => {
    if (!deleteConfirmItem) return;
    setIsDeletingItem(true);
    try {
      const res = await apiFetch(`/api/v1/menu/items/${deleteConfirmItem.id}/`, {
        method: 'DELETE',
      });
      if (res.ok || res.status === 204) {
        setDeleteConfirmItem(null);
        await fetchMenuItems();
        setActionMsg(t('Item deleted successfully!'));
        setTimeout(() => setActionMsg(null), 3500);
      } else {
        setActionMsg(t('Failed to delete menu item.'));
        setTimeout(() => setActionMsg(null), 3500);
      }
    } catch {
      setActionMsg(t('Failed to delete menu item.'));
      setTimeout(() => setActionMsg(null), 3500);
    } finally {
      setIsDeletingItem(false);
    }
  };

  const handleSaveBrandSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingSettings(true);
    const success = await updateSettings(brandForm);
    setIsSavingSettings(false);
    if (success) {
      setActionMsg(t('Settings saved successfully!'));
    } else {
      setActionMsg(t('Failed to save settings.'));
    }
    setTimeout(() => setActionMsg(null), 3500);
  };

  const compressSlideImage = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const maxDim = 1400;
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            if (width >= height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(String(reader.result || ''));
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL('image/jpeg', 0.84));
        };
        img.onerror = () => reject(new Error('Could not decode selected image.'));
        img.src = String(reader.result || '');
      };
      reader.onerror = () => reject(new Error('Could not read file.'));
      reader.readAsDataURL(file);
    });

  const handleSlideFieldChange = (
    target: 'hero' | 'dining',
    index: number,
    field: keyof HomepageSlide,
    value: string
  ) => {
    const updater = target === 'hero' ? setHeroSlidesDraft : setDiningSlidesDraft;
    updater((prev) => prev.map((s, i) => (i === index ? { ...s, [field]: value } : s)));
  };

  const handleSlideUpload = async (target: 'hero' | 'dining', index: number, file: File | undefined) => {
    if (!file) return;
    try {
      const dataUrl = await compressSlideImage(file);
      handleSlideFieldChange(target, index, 'src', dataUrl);
    } catch {
      setActionMsg(t('Could not process that image file. Try JPG, PNG, or WEBP.'));
      setTimeout(() => setActionMsg(null), 3500);
    }
  };

  const handleMoveSlide = (target: 'hero' | 'dining', index: number, delta: -1 | 1) => {
    const updater = target === 'hero' ? setHeroSlidesDraft : setDiningSlidesDraft;
    updater((prev) => {
      const nextIndex = index + delta;
      if (nextIndex < 0 || nextIndex >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(nextIndex, 0, moved);
      return copy;
    });
  };

  const handleRemoveSlide = (target: 'hero' | 'dining', index: number) => {
    const updater = target === 'hero' ? setHeroSlidesDraft : setDiningSlidesDraft;
    updater((prev) => prev.filter((_, i) => i !== index));
  };

  const handleAddSlide = (target: 'hero' | 'dining') => {
    const updater = target === 'hero' ? setHeroSlidesDraft : setDiningSlidesDraft;
    updater((prev) => [
      ...prev,
      {
        src: '/images/ethiopian_ceremony.jpg',
        alt: 'Buna Hub cafe photograph',
        caption: '',
      },
    ]);
  };

  const handleSaveSlides = async () => {
    const cleanHero = heroSlidesDraft.filter((s) => s.src.trim());
    const cleanDining = diningSlidesDraft.filter((s) => s.src.trim());
    setIsSavingSlides(true);
    const success = await updateSettings({
      hero_slides: cleanHero,
      dining_slides: cleanDining,
    });
    setIsSavingSlides(false);
    setActionMsg(success ? t('Homepage images saved!') : t('Failed to save homepage images.'));
    setTimeout(() => setActionMsg(null), 3500);
  };

  const handleResetDefaultSlides = async () => {
    setHeroSlidesDraft(DEFAULT_HERO_SLIDES);
    setDiningSlidesDraft(DEFAULT_DINING_SLIDES);
    setIsSavingSlides(true);
    const success = await updateSettings({
      hero_slides: [],
      dining_slides: [],
    });
    setIsSavingSlides(false);
    setActionMsg(success ? t('Homepage images reset to defaults!') : t('Failed to reset homepage images.'));
    setTimeout(() => setActionMsg(null), 3500);
  };

  const toDateTimeLocal = (iso: string | null | undefined) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const handleOpenAddEvent = () => {
    setEditingEvent(null);
    setEventForm({
      title: '',
      subtitle: '',
      badge_text: '',
      kind: 'EVENT',
      discount_percent: 0,
      promo_code: '',
      min_order_etb: '0',
      cta_label: 'Order Now',
      cta_href: '#menu',
      image_url: '',
      starts_at: '',
      ends_at: '',
      is_active: true,
    });
    setIsEventModalOpen(true);
  };

  const handleOpenEditEvent = (ev: PromotionalEvent) => {
    setEditingEvent(ev);
    setEventForm({
      title: ev.title,
      subtitle: ev.subtitle || '',
      badge_text: ev.badge_text || '',
      kind: ev.kind,
      discount_percent: ev.discount_percent || 0,
      promo_code: ev.promo_code || '',
      min_order_etb: String(ev.min_order_etb || '0'),
      cta_label: ev.cta_label || 'Order Now',
      cta_href: ev.cta_href || '#menu',
      image_url: ev.image_url || '',
      starts_at: toDateTimeLocal(ev.starts_at),
      ends_at: toDateTimeLocal(ev.ends_at),
      is_active: ev.is_active,
    });
    setIsEventModalOpen(true);
  };

  const handleEventBannerUpload = async (file: File | undefined) => {
    if (!file) return;
    try {
      const dataUrl = await compressSlideImage(file);
      setEventForm((prev) => ({ ...prev, image_url: dataUrl }));
    } catch {
      setActionMsg(t('Could not process that image file. Try JPG, PNG, or WEBP.'));
      setTimeout(() => setActionMsg(null), 3500);
    }
  };

  const handleSaveEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!eventForm.title.trim()) return;
    setIsSavingEvent(true);
    const payload: Partial<PromotionalEvent> = {
      title: eventForm.title.trim(),
      subtitle: eventForm.subtitle.trim(),
      badge_text: eventForm.badge_text.trim(),
      kind: eventForm.kind,
      discount_percent: Math.min(90, Math.max(0, Number(eventForm.discount_percent) || 0)),
      promo_code: eventForm.promo_code.trim().toUpperCase(),
      min_order_etb: String(Math.max(0, Number(eventForm.min_order_etb) || 0)),
      cta_label: eventForm.cta_label.trim() || 'Order Now',
      cta_href: eventForm.cta_href.trim() || '#menu',
      image_url: eventForm.image_url.trim(),
      starts_at: eventForm.starts_at ? new Date(eventForm.starts_at).toISOString() : null,
      ends_at: eventForm.ends_at ? new Date(eventForm.ends_at).toISOString() : null,
      is_active: eventForm.is_active,
    };
    const result = editingEvent
      ? await updateEvent(editingEvent.id, payload)
      : await createEvent(payload);
    setIsSavingEvent(false);
    if (result) {
      setIsEventModalOpen(false);
      await loadManagerEvents();
      setActionMsg(editingEvent ? t('Event / offer updated!') : t('Event / offer created!'));
    } else {
      setActionMsg(t('Failed to save event / offer.'));
    }
    setTimeout(() => setActionMsg(null), 3500);
  };

  const handleToggleEventActive = async (ev: PromotionalEvent) => {
    const updated = await updateEvent(ev.id, { is_active: !ev.is_active });
    if (updated) {
      await loadManagerEvents();
      setActionMsg(updated.is_active ? t('Event / offer activated!') : t('Event / offer paused.'));
      setTimeout(() => setActionMsg(null), 3000);
    }
  };

  const handleDeleteEvent = async (ev: PromotionalEvent) => {
    const ok = await deleteEvent(ev.id);
    if (ok) {
      await loadManagerEvents();
      setActionMsg(t('Event / offer deleted.'));
      setTimeout(() => setActionMsg(null), 3000);
    }
  };

  const handleOpenAddBranch = () => {
    setEditingLocation(null);
    setLocationForm({
      name: '',
      address: '',
      city: 'Addis Ababa',
      phone: brandForm.primary_phone || '+251 11 555 0148',
      email: brandForm.contact_email || 'selam@bunahub.et',
      opening_hours: brandForm.opening_hours || '7:00 AM – 9:00 PM',
      is_primary: cafeLocations.length === 0,
      is_active: true,
    });
    setIsLocationModalOpen(true);
  };

  const handleOpenEditBranch = (loc: CafeLocation) => {
    setEditingLocation(loc);
    setLocationForm({
      name: loc.name,
      address: loc.address,
      city: loc.city,
      phone: loc.phone || '',
      email: loc.email || '',
      opening_hours: loc.opening_hours || '7:00 AM – 9:00 PM',
      is_primary: loc.is_primary,
      is_active: loc.is_active,
    });
    setIsLocationModalOpen(true);
  };

  const handleSaveBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingLocation(true);
    let success = false;
    if (editingLocation) {
      success = await updateLocation(editingLocation.id, locationForm);
    } else {
      success = await addLocation(locationForm);
    }
    setIsSavingLocation(false);
    if (success) {
      setIsLocationModalOpen(false);
      setActionMsg(editingLocation ? t('Branch updated successfully!') : t('Branch created successfully!'));
    } else {
      setActionMsg(t('Failed to save branch.'));
    }
    setTimeout(() => setActionMsg(null), 3500);
  };

  const handleSetPrimaryBranch = async (loc: CafeLocation) => {
    const success = await updateLocation(loc.id, { is_primary: true });
    if (success) {
      setActionMsg(`${tItem(loc.name)} → ${t('Primary Branch')}`);
      setTimeout(() => setActionMsg(null), 3000);
    }
  };

  const handleDeleteBranch = async () => {
    if (!deleteConfirmLocation) return;
    setIsDeletingLocation(true);
    const success = await deleteLocation(deleteConfirmLocation.id);
    setIsDeletingLocation(false);
    if (success) {
      setDeleteConfirmLocation(null);
      setActionMsg(t('Branch deleted successfully!'));
    } else {
      setActionMsg(t('Failed to delete branch.'));
    }
    setTimeout(() => setActionMsg(null), 3500);
  };

  const fetchReservations = async (): Promise<boolean> => {
    try {
      const res = await apiFetch('/api/v1/reservations/?page_size=100');
      if (res.status === 401) {
        reportUnauthorized();
        return false;
      }
      if (!res.ok) return false;
      const data = await res.json();
      setReservations(Array.isArray(data) ? data : data.results || []);
      return true;
    } catch (e) {
      console.error(e);
      return false;
    }
  };

  const fetchAnalytics = async (): Promise<boolean> => {
    try {
      const res = await apiFetch('/api/v1/analytics/');
      if (res.status === 401) {
        reportUnauthorized();
        return false;
      }
      if (!res.ok) return false;
      const data = await res.json();
      setAnalytics({ ...EMPTY_ANALYTICS, ...data });
      setLastSync(new Date());
      return true;
    } catch (e) {
      console.error(e);
      return false;
    }
  };

  const fetchStoreStatus = async () => {
    try {
      const res = await apiFetch('/api/v1/restaurant-settings/', {
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        setIsOpen(data.is_open);
        setOpsSettingsForm({
          default_prep_minutes: String(data.default_prep_minutes ?? 20),
          tax_rate_percent: String(data.tax_rate_percent ?? '0.00'),
          address: data.address || 'Bole Medhanialem, Addis Ababa, Ethiopia',
          allow_cash_on_delivery: data.allow_cash_on_delivery !== false,
          min_order_etb: String(data.min_order_etb ?? '0.00'),
          max_items_per_order: String(data.max_items_per_order ?? 50),
          busy_mode: Boolean(data.busy_mode),
          busy_extra_prep_minutes: String(data.busy_extra_prep_minutes ?? 15),
          busy_pause_orders: Boolean(data.busy_pause_orders),
        });
      }
    } catch (e) {
      console.error(e);
    }
  };

  const toggleStoreStatus = async () => {
    try {
      const nextOpen = !isOpen;
      const res = await apiFetch('/api/v1/restaurant-settings/', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_open: nextOpen }),
      });
      if (res.ok) {
        const data = await res.json();
        const actualOpen = typeof data.is_open === 'boolean' ? data.is_open : nextOpen;
        setIsOpen(actualOpen);
        setActionMsg(`${t('Cafe is now')} ${actualOpen ? t('OPEN') : t('CLOSED')}`);
        setTimeout(() => setActionMsg(null), 3000);
      } else {
        setActionMsg(t('Failed to update store status.'));
      }
    } catch (e) {
      setActionMsg(t('Failed to update store status.'));
    }
  };

  const toggleMenuItemAvailability = async (item: MenuItem) => {
    try {
      const res = await apiFetch(`/api/v1/menu/items/${item.id}/`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_available: !item.is_available }),
      });
      if (res.ok) {
        setMenuItems(prev => prev.map(m => m.id === item.id ? { ...m, is_available: !item.is_available } : m));
        setActionMsg(`${tItem(item.name)} — ${!item.is_available ? t('Available') : t('Sold Out')}`);
        setTimeout(() => setActionMsg(null), 3000);
      }
    } catch (e) {
      setActionMsg(t('Failed to update menu item status.'));
    }
  };

  const handleUpdateStatus = async (orderId: number, newStatus: string, notes?: string, customPrepMinutes?: number | null) => {
    setActionMsg(null);
    const order = orders.find((o) => o.id === orderId);

    // Accepting the order also commits to a prep time, so the customer has a number
    // to wait against instead of "soon". It used to stay at the model default forever.
    const shouldSetPrep =
      newStatus === 'ACCEPTED' &&
      order &&
      (!order.estimated_prep_minutes || customPrepMinutes);

    const prepMinutesToSet = (customPrepMinutes !== undefined && customPrepMinutes !== null)
      ? customPrepMinutes
      : (order?.estimated_prep_minutes ?? DEFAULT_PREP_MINUTES[order?.order_type || ''] ?? 20);

    try {
      const res = await apiFetch(`/api/v1/orders/${orderId}/update_status/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: newStatus,
          notes: notes || undefined,
          rejection_reason: newStatus === 'REJECTED' ? (notes || t('Rejected by manager.')) : undefined,
          estimated_prep_minutes: shouldSetPrep ? prepMinutesToSet : undefined,
        }),
      });

      if (res.ok) {
        const updatedOrder = await res.json();
        setOrders(prev => prev.map(o => o.id === orderId ? { ...o, status: updatedOrder.status, estimated_prep_minutes: updatedOrder.estimated_prep_minutes ?? o.estimated_prep_minutes } : o));
        setActionMsg(`${t('Order')} #${updatedOrder.order_number} → ${t(STATUS_LABELS[newStatus] || newStatus)}`);
        setTimeout(() => setActionMsg(null), 3000);
        fetchAnalytics(); // Refresh analytics after order update
      } else {
        const err = await res.json();
        setActionMsg(err.error || t('Failed to update order status.'));
      }
    } catch (e) {
      setActionMsg(t('Error updating status.'));
    }
  };

  /**
   * Adjust the prep time after accepting, without moving the status.
   *
   * Re-sends the current status as a no-op transition (the API treats same-status as a
   * no-op) so the value can be corrected after the fact, which is what happens when an
   * order turns out to be bigger than it looked.
   */
  const handleSetPrepTime = async (orderId: number, minutes: number) => {
    const order = orders.find((o) => o.id === orderId);
    if (!order || !Number.isFinite(minutes) || minutes === order.estimated_prep_minutes) return;

    try {
      const res = await apiFetch(`/api/v1/orders/${orderId}/update_status/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: order.status,
          estimated_prep_minutes: minutes,
          notes: t('Prep time updated'),
        }),
      });
      if (res.ok) {
        const updated = await res.json();
        setOrders(prev => prev.map(o => o.id === orderId ? { ...o, estimated_prep_minutes: updated.estimated_prep_minutes } : o));
        setActionMsg(`${t('Order')} #${updated.order_number} — ${minutes} ${t('min')}`);
        setTimeout(() => setActionMsg(null), 3000);
      } else {
        const err = await res.json();
        setActionMsg(err.estimated_prep_minutes?.[0] || err.error || t('Failed to update prep time.'));
      }
    } catch {
      setActionMsg(t('Error updating prep time.'));
    }
  };

  const handleApprovePayment = async (paymentId?: number, orderId?: number, options?: { payment_method?: string; notes?: string }) => {
    if (!paymentId && !orderId) return;
    const targetId = paymentId || orderId;
    setIsApprovingPayment(orderId || null);
    setActionMsg(null);
    try {
      const res = await apiFetch(`/api/v1/payments/${targetId}/approve/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          order_id: orderId,
          notes: options?.notes || 'Verified and approved by manager portal',
          payment_method: options?.payment_method || undefined,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setActionMsg(`✅ ${data.message || t('Payment approved and order sent to kitchen!')}`);
        setTimeout(() => setActionMsg(null), 3500);
        if (orderId) {
          setOrders(prev => prev.map(o => {
            if (o.id === orderId) {
              return {
                ...o,
                status: 'PLACED',
                payment_state: 'paid',
                latest_payment: o.latest_payment ? {
                  ...o.latest_payment,
                  status: 'SUCCESS',
                  payment_method: options?.payment_method || o.latest_payment.payment_method || 'cash',
                } : {
                  id: 0,
                  tx_ref: `TX-ORD-${orderId}`,
                  status: 'SUCCESS',
                  payment_method: options?.payment_method || 'cash',
                  created_at: new Date().toISOString(),
                },
              };
            }
            return o;
          }));
        }
        await fetchOrders();
        fetchAnalytics();
      } else {
        const err = await res.json().catch(() => ({}));
        setActionMsg(err.error || err.detail || t('Failed to approve payment.'));
      }
    } catch (e: any) {
      setActionMsg(e.message || t('Error approving payment.'));
    } finally {
      setIsApprovingPayment(null);
    }
  };

  const handleVerifyBankPayment = async (order: Order, autoApprove: boolean = false) => {
    const targetId = order.latest_payment?.id || order.id;
    setIsVerifyingBank(order.id);
    setActionMsg(null);
    try {
      const res = await apiFetch(`/api/v1/payments/${targetId}/verify-bank/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ auto_approve: autoApprove }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setBankVerificationResults((prev) => ({ ...prev, [order.id]: data }));
        if (data.verified) {
          const msg = language === 'am' && data.message_am ? data.message_am : data.message;
          setActionMsg(`✅ ${msg || t('Bank payment verified successfully!')}`);
          await fetchOrders();
          fetchAnalytics();
        } else {
          const msg = language === 'am' && data.message_am ? data.message_am : data.message;
          setActionMsg(`⚠️ ${msg || t('Bank verification could not confirm receipt.')}`);
        }
        setTimeout(() => setActionMsg(null), 6000);
      } else {
        setActionMsg(`❌ ${data.error || data.message || t('Failed to verify payment with bank.')}`);
      }
    } catch (e: any) {
      setActionMsg(`❌ ${e.message || t('Error verifying payment with bank.')}`);
    } finally {
      setIsVerifyingBank(null);
    }
  };

  const openRejectPaymentModal = (order: Order) => {
    setRejectOrder(order);
    setRejectReason(t('Payment verification failed.'));
  };

  const handleRejectPayment = (paymentId?: number, orderId?: number) => {
    const targetOrder = orders.find(o => o.id === orderId || o.latest_payment?.id === paymentId);
    if (targetOrder) {
      openRejectPaymentModal(targetOrder);
    } else if (orderId) {
      setRejectOrder({ id: orderId } as Order);
      setRejectReason(t('Payment verification failed.'));
    }
  };

  const handleConfirmRejectPayment = async () => {
    if (!rejectOrder) return;
    const targetId = rejectOrder.latest_payment?.id || rejectOrder.id;
    const reasonToSend = rejectReason.trim() || t('Payment verification failed.');
    setIsRejectingPayment(true);
    setActionMsg(null);
    try {
      const res = await apiFetch(`/api/v1/payments/${targetId}/reject/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: reasonToSend, cancel_order: true }),
      });
      if (res.ok) {
        setActionMsg(`❌ ${t('Payment rejected.')}`);
        setTimeout(() => setActionMsg(null), 3000);
        setRejectOrder(null);
        await fetchOrders();
        fetchAnalytics();
      } else {
        const err = await res.json().catch(() => ({}));
        setActionMsg(err.error || err.detail || t('Failed to reject payment.'));
      }
    } catch (e: any) {
      setActionMsg(e.message || t('Error rejecting payment.'));
    } finally {
      setIsRejectingPayment(false);
    }
  };

  const handleUpdateReservationStatus = async (reservationId: number, newStatus: string) => {
    setActionMsg(null);
    try {
      const res = await apiFetch(`/api/v1/reservations/${reservationId}/`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus }),
      });

      if (res.ok) {
        const updatedRes = await res.json();
        setReservations(prev => prev.map(r => r.id === reservationId ? { ...r, status: updatedRes.status } : r));
        setActionMsg(`${t('Reservation status updated to:')} ${t(newStatus)}`);
        setTimeout(() => setActionMsg(null), 3000);
      } else {
        const err = await res.json();
        setActionMsg(err.error || t('Failed to update reservation status.'));
      }
    } catch (e) {
      setActionMsg(t('Error updating reservation status.'));
    }
  };

  useEffect(() => {
    // Not when the server is unreachable: the session may be perfectly valid and
    // bouncing the manager to the sign-in form only hides the real problem.
    if (!loading && !user && !sessionExpired && !authError) {
      window.location.href = '/?auth=login&redirect=/manager';
    }
  }, [loading, user, sessionExpired, authError]);

  if (authError && !user) {
    return (
      <div className="min-h-screen bg-surface text-[var(--text)] font-body flex flex-col items-center justify-center gap-4 px-6 text-center">
        <span className="material-symbols-outlined text-5xl text-amber-400">cloud_off</span>
        <h2 className="font-display text-[26px] font-bold">{t('Server not responding')}</h2>
        <p className="text-[var(--muted)] text-[15px] max-w-md">{t(authError)}</p>
        <button
          onClick={() => checkAuth()}
          className="h-10 px-6 rounded-full bg-[#f7b5be] text-[#4e232b] font-semibold hover:brightness-110 transition-colors"
        >
          {t('Try again')}
        </button>
      </div>
    );
  }

  if (loading || (isLoading && user)) {
    return (
      <div className="min-h-screen bg-surface flex items-center justify-center">
        <div className="w-8 h-8 border-2 border-[#f7b5be] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!user && sessionExpired) {
    return (
      <div className="min-h-screen bg-surface text-[var(--text)] font-body flex flex-col items-center justify-center gap-4 px-6 text-center">
        <span className="material-symbols-outlined text-5xl text-amber-400">lock_clock</span>
        <h2 className="font-display text-[26px] font-bold">{t('Session expired')}</h2>
        <p className="text-[var(--muted)] text-[15px] max-w-md">
          {t('You were signed out, so live orders and revenue have stopped updating. Please sign in again.')}
        </p>
        <button
          onClick={() => window.location.reload()}
          className="h-10 px-6 rounded-full bg-[#f7b5be] text-[#4e232b] font-semibold hover:brightness-110 transition-colors"
        >
          {t('Sign in again')}
        </button>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-surface flex flex-col items-center justify-center gap-4 text-center p-6 font-body text-[var(--text)]">
        <span className="material-symbols-outlined text-5xl text-[var(--accent)] animate-pulse">lock</span>
        <h2 className="font-display text-[24px] font-bold">{t('Manager Portal')}</h2>
        <p className="text-[var(--muted)] text-[15px] max-w-sm">
          {t('Sign in with your manager or admin credentials to access this dashboard.')}
        </p>
        <Link
          href="/?auth=login&redirect=/manager"
          className="h-10 px-6 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold flex items-center justify-center hover:brightness-110 transition-colors shadow-sm"
        >
          {t('Sign In to Manager Portal')}
        </Link>
      </div>
    );
  }

  if (user.role !== 'MANAGER' && user.role !== 'ADMIN') {
    return (
      <div className="min-h-screen bg-surface text-[var(--text)] flex flex-col items-center justify-center font-body">
        <span className="material-symbols-outlined text-5xl text-red-500 mb-4">gavel</span>
        <h2 className="font-display text-[26px] font-bold">{t('Access Denied')}</h2>
        <p className="text-[var(--muted)] mt-2 mb-6 text-[15px]">{t('You do not have permission to view this page.')}</p>
        <Link href="/?welcome=1" className="h-10 px-6 rounded-full bg-[#f7b5be] text-[#4e232b] font-semibold flex items-center hover:bg-[#ffd9dd] transition-colors">
          {t('Return to Home')}
        </Link>
      </div>
    );
  }

  const filteredOrders = orders.filter(o => {
    const matchesStatus = filterStatus === 'ALL' || o.status === filterStatus;
    const q = orderSearch.trim().toLowerCase();
    if (!q) return matchesStatus;
    const matchesSearch =
      o.order_number.toLowerCase().includes(q) ||
      (o.contact_name && o.contact_name.toLowerCase().includes(q)) ||
      (o.contact_phone && o.contact_phone.toLowerCase().includes(q)) ||
      (o.table_number && o.table_number.toLowerCase().includes(q));
    return matchesSearch && matchesStatus;
  });
  const liveOrderCount = orders.filter(o => !CLOSED_STATUSES.includes(o.status)).length;

  return (
    <div className="bg-surface text-[var(--text)] font-body min-h-screen flex flex-col md:flex-row">
      {/* DESKTOP SIDEBAR (hidden on mobile) */}
      <aside className="hidden md:flex md:w-64 bg-surface-2 border-r border-[var(--border)] md:min-h-screen flex-col flex-shrink-0 relative z-20">
        <div className="p-6 border-b border-[var(--border)]">
          <Link href="/?welcome=1" className="flex items-center gap-2.5 group">
            <span className="w-8 h-8 rounded-full bg-[var(--accent-soft)] border border-[var(--accent)] flex items-center justify-center text-[var(--accent)] text-[16px] group-hover:scale-105 transition-transform"><i className="ph ph-coffee-bean"></i></span>
            <span className="font-display text-[21px] tracking-wide text-[var(--text)]">{t('Manager')}</span>
          </Link>
        </div>
        <nav className="flex-1 p-4 space-y-2 flex flex-col">
          <button onClick={() => setActiveTab('dashboard')} className={`flex items-center gap-3 px-4 py-3 rounded-[12px] text-[15.5px] transition-colors whitespace-nowrap ${activeTab === 'dashboard' ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-bold' : 'text-[var(--muted)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]'}`}>
            <i className="ph ph-chart-line-up text-xl"></i> {t('Dashboard')}
          </button>
          <button 
            onClick={() => {
              setActiveTab('orders');
              setFilterStatus('ALL');
              setOrderSearch('');
              setHighlightOrder(null);
            }} 
            className={`flex items-center gap-3 px-4 py-3 rounded-[12px] text-[15.5px] transition-colors whitespace-nowrap ${activeTab === 'orders' ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-bold' : 'text-[var(--muted)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]'}`}
          >
            <i className="ph ph-receipt text-xl"></i> {t('Live Orders')}
            {liveOrderCount > 0 && (
              <span className="ml-auto bg-[var(--accent)] text-[var(--accent-contrast)] text-[11px] font-bold px-2 py-0.5 rounded-full">{liveOrderCount}</span>
            )}
          </button>
          <button onClick={() => setActiveTab('menu')} className={`flex items-center gap-3 px-4 py-3 rounded-[12px] text-[15.5px] transition-colors whitespace-nowrap ${activeTab === 'menu' ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-bold' : 'text-[var(--muted)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]'}`}>
            <i className="ph ph-list-dashes text-xl"></i> {t('Menu Management')}
          </button>
          <button onClick={() => setActiveTab('reservations')} className={`flex items-center gap-3 px-4 py-3 rounded-[12px] text-[15.5px] transition-colors whitespace-nowrap ${activeTab === 'reservations' ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-bold' : 'text-[var(--muted)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]'}`}>
            <i className="ph ph-calendar-blank text-xl"></i> {t('Table Reservations')}
            {reservations.filter(r => r.status === 'PENDING').length > 0 && (
              <span className="ml-auto bg-blue-500 text-white text-[11px] font-bold px-2 py-0.5 rounded-full">{reservations.filter(r => r.status === 'PENDING').length}</span>
            )}
          </button>
          <button onClick={() => setActiveTab('customers')} className={`flex items-center gap-3 px-4 py-3 rounded-[12px] text-[15.5px] transition-colors whitespace-nowrap ${activeTab === 'customers' ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-bold' : 'text-[var(--muted)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]'}`}>
            <i className="ph ph-users text-xl"></i> {t('Customers', 'ደንበኞች')}
          </button>
          <button onClick={() => setActiveTab('reports')} className={`flex items-center gap-3 px-4 py-3 rounded-[12px] text-[15.5px] transition-colors whitespace-nowrap ${activeTab === 'reports' ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-bold' : 'text-[var(--muted)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]'}`}>
            <i className="ph ph-chart-line-up text-xl"></i> {t('Reports & Analytics')}
          </button>
          <button onClick={() => setActiveTab('cafe')} className={`flex items-center gap-3 px-4 py-3 rounded-[12px] text-[15.5px] transition-colors whitespace-nowrap ${activeTab === 'cafe' ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-bold' : 'text-[var(--muted)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]'}`}>
            <i className="ph ph-buildings text-xl"></i> {t('Cafe & Branches')}
          </button>
          {user.role === 'ADMIN' && (
            <button onClick={() => setActiveTab('staff')} className={`flex items-center gap-3 px-4 py-3 rounded-[12px] text-[15.5px] transition-colors whitespace-nowrap ${activeTab === 'staff' ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-bold' : 'text-[var(--muted)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]'}`}>
              <i className="ph ph-users-three text-xl"></i> {t('Staff & Roles', 'ሠራተኞች እና ሚናዎች')}
            </button>
          )}
        </nav>
        <div className="p-4 border-t border-[var(--border)]">
          <Link
            href="/?welcome=1"
            className="flex items-center gap-3 px-3 py-2.5 rounded-[12px] text-[14.5px] text-[var(--muted)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] transition-colors"
          >
            <i className="ph ph-storefront text-xl"></i> {t('View Customer Site')}
          </Link>
        </div>
      </aside>

      {/* MOBILE STICKY TOP APP BAR */}
      <header className="md:hidden sticky top-0 z-40 bg-surface-2/95 backdrop-blur-md border-b border-[var(--border)] px-2.5 sm:px-3.5 h-14 flex items-center justify-between gap-1.5 shrink-0">
        <Link href="/?welcome=1" className="flex items-center gap-1.5 sm:gap-2 group min-w-0">
          <span className="w-8 h-8 rounded-full bg-[var(--accent-soft)] border border-[var(--accent)] flex items-center justify-center text-[var(--accent)] text-[15px] shrink-0">
            <i className="ph ph-coffee-bean"></i>
          </span>
          <div className="min-w-0">
            <span className="font-display text-[15.5px] sm:text-[17px] font-bold tracking-wide truncate block leading-tight text-[var(--text)]">
              {t('Manager')}
            </span>
            <span className="text-[10.5px] sm:text-[11px] text-[var(--muted)] flex items-center gap-1 leading-tight truncate">
              <i className="ph ph-storefront shrink-0"></i>
              <span className="truncate">{t('Customer Site')}</span>
            </span>
          </div>
        </Link>

        <div className="flex items-center gap-1 sm:gap-2 shrink-0">
          {/* Quick Store Open/Close Status Pill */}
          <button
            type="button"
            onClick={toggleStoreStatus}
            className={`h-8 px-2 sm:px-2.5 rounded-full text-[10.5px] sm:text-[11px] font-bold flex items-center gap-1 sm:gap-1.5 transition-all shadow-sm cursor-pointer shrink-0 ${
              isOpen
                ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30'
                : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/30'
            }`}
          >
            <span className={`w-2 h-2 rounded-full shrink-0 ${isOpen ? 'bg-emerald-500 animate-pulse' : 'bg-rose-500'}`}></span>
            <span>{isOpen ? t('OPEN') : t('CLOSED')}</span>
          </button>

          {/* Theme, Notifications, Dashboard & Profile Icon Pair */}
          <div className="flex items-center gap-1 sm:gap-1.5 flex-nowrap shrink-0">
            <ThemeToggle className="!h-8 !w-8 shrink-0 cursor-pointer" />
            <NotificationsDropdown buttonClassName="w-8 h-8" />
            <button
              type="button"
              onClick={() => setActiveTab('dashboard')}
              aria-label={t('Dashboard')}
              title={t('Dashboard')}
              className={`h-8 w-8 sm:w-auto sm:px-2.5 rounded-full border text-[11px] font-bold flex items-center justify-center gap-1 transition-all cursor-pointer shrink-0 whitespace-nowrap ${
                activeTab === 'dashboard'
                  ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]'
                  : 'bg-surface border-[var(--border)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)]'
              }`}
            >
              <i className="ph ph-gauge text-[15px]"></i>
              <span className="hidden sm:inline">{t('Dashboard')}</span>
            </button>
            <ProfileDropdown isManagerPage={true} />
          </div>
        </div>
      </header>

      {/* MAIN CONTENT */}
      <main className="flex-1 p-3.5 sm:p-6 md:p-10 md:h-screen overflow-y-auto pb-24 md:pb-10">
        
        {/* DESKTOP Store Overview Card (hidden on mobile, because mobile top bar already displays status and tools) */}
        <div className="hidden md:flex relative z-30 flex-col 2xl:flex-row 2xl:items-center justify-between gap-3.5 mb-6 sm:mb-8 bg-surface-2 border border-[var(--border)] p-4 sm:p-5 rounded-[18px]">
          <div className="min-w-0">
            <h1 className="font-display text-[24px] lg:text-[28px] leading-none mb-1 text-[var(--text)]">{t('Store Overview')}</h1>
            <p className="text-[var(--muted)] text-[13.5px]">{t('Manage incoming orders and store status.')}</p>
          </div>
          <div className="flex items-center justify-between 2xl:justify-end gap-2 flex-nowrap min-w-0">
            <div className="flex items-center gap-1.5 flex-nowrap shrink-0">
              <div className="h-8 flex items-center gap-1.5 px-2.5 rounded-full bg-surface border border-[var(--border)] shrink-0">
                <span className={`w-2 h-2 rounded-full shrink-0 ${isOpen ? 'bg-emerald-500 animate-pulse' : 'bg-rose-500'}`}></span>
                <span className="text-[11px] font-bold tracking-wide whitespace-nowrap">
                  {isOpen ? t('STORE OPEN') : t('STORE CLOSED')}
                </span>
              </div>

              <button 
                type="button"
                onClick={toggleStoreStatus}
                className={`h-8 px-2.5 rounded-full text-[11px] font-bold transition-all shadow-sm flex items-center gap-1.5 whitespace-nowrap cursor-pointer shrink-0 ${
                  isOpen 
                    ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/30 hover:bg-rose-500/20' 
                    : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 hover:bg-emerald-500/20'
                }`}
              >
                <i className={`ph ${isOpen ? 'ph-door' : 'ph-door-open'} text-[13px]`}></i>
                <span>{isOpen ? t('Close Store') : t('Open Store')}</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5 flex-nowrap shrink-0">
              <LanguageToggle
                iconSize={15}
                className="h-8 px-2.5 rounded-full border border-[var(--border)] text-[var(--muted)] text-[11px] font-semibold flex items-center gap-1 hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors whitespace-nowrap cursor-pointer shrink-0"
              />
              <ThemeToggle className="!h-8 !w-8 shrink-0 cursor-pointer" />
              <button
                type="button"
                onClick={() => {
                  const next = !soundEnabled;
                  setSoundEnabled(next);
                  try {
                    localStorage.setItem('buna-hub:manager-sound', next ? 'on' : 'off');
                  } catch {}
                  if (next) {
                    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
                    if (AudioCtx && !audioCtxRef.current) {
                      audioCtxRef.current = new AudioCtx();
                    }
                    if (audioCtxRef.current?.state === 'suspended') {
                      void audioCtxRef.current.resume();
                    }
                  }
                }}
                title={soundEnabled ? t('Mute New Order Sound') : t('Enable New Order Sound')}
                className={`h-8 px-2.5 rounded-full border text-[11px] font-bold flex items-center gap-1 whitespace-nowrap cursor-pointer shrink-0 ${
                  soundEnabled
                    ? 'bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)]'
                    : 'bg-surface border-[var(--border)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)]'
                }`}
              >
                <i className={`ph ${soundEnabled ? 'ph-speaker-high' : 'ph-speaker-slash'} text-[14px]`}></i>
                <span className="hidden xl:inline">{soundEnabled ? t('Sound On') : t('Muted')}</span>
              </button>
              {pushSupported && (
                <button
                  type="button"
                  disabled={pushBusy}
                  onClick={async () => {
                    setPushBusy(true);
                    try {
                      if (pushEnabled) {
                        await unsubscribeFromWebPush();
                        setPushEnabled(false);
                        setActionMsg(t('Browser push alerts disabled.'));
                      } else {
                        const res = await subscribeToWebPush();
                        setPushEnabled(res.ok);
                        setActionMsg(res.message);
                      }
                      setTimeout(() => setActionMsg(null), 3500);
                    } finally {
                      setPushBusy(false);
                    }
                  }}
                  title={pushEnabled ? t('Disable Push Alerts') : t('Enable Push Alerts')}
                  className={`h-8 px-2.5 rounded-full border text-[11px] font-bold flex items-center gap-1 whitespace-nowrap cursor-pointer shrink-0 ${
                    pushEnabled
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                      : 'bg-surface border-[var(--border)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)]'
                  }`}
                >
                  <i className={`ph ${pushEnabled ? 'ph-bell-ringing' : 'ph-bell'} text-[14px]`}></i>
                  <span className="hidden xl:inline">{pushEnabled ? t('Push On') : t('Push')}</span>
                </button>
              )}
              <NotificationsDropdown buttonClassName="w-8 h-8" />
              <button
                type="button"
                onClick={() => setActiveTab('dashboard')}
                className={`h-8 px-2.5 rounded-full border text-[11px] font-bold flex items-center gap-1.5 whitespace-nowrap transition-all cursor-pointer shrink-0 ${
                  activeTab === 'dashboard'
                    ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]'
                    : 'bg-surface border-[var(--border)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)]'
                }`}
              >
                <i className="ph ph-gauge text-[14px]"></i>
                <span>{t('Dashboard')}</span>
              </button>
              <ProfileDropdown isManagerPage={true} />
            </div>
          </div>
        </div>

        {newOrderAlert && (
          <div className="mb-5 p-4 rounded-[14px] bg-emerald-500/15 border border-emerald-500/50 text-emerald-700 dark:text-emerald-300 flex flex-wrap items-center justify-between gap-3 animate-fade-in">
            <div className="flex items-center gap-3">
              <span className="w-9 h-9 rounded-full bg-emerald-500/20 flex items-center justify-center shrink-0">
                <i className="ph ph-bell-ringing text-xl animate-bounce"></i>
              </span>
              <div>
                <p className="font-bold text-[14.5px]">
                  {t('New Paid Order Arrived!')} #{newOrderAlert.order_number}
                </p>
                <p className="text-[12.5px] opacity-90">
                  {newOrderAlert.contact_name} · {newOrderAlert.total_amount_etb} {birr}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('orders');
                  setFilterStatus('PLACED');
                  setHighlightOrder(newOrderAlert.order_number);
                  setNewOrderAlert(null);
                }}
                className="h-9 px-4 rounded-full bg-emerald-600 text-white text-xs font-bold hover:brightness-110 transition-all cursor-pointer"
              >
                {t('View Order')}
              </button>
              <button
                type="button"
                onClick={() => setNewOrderAlert(null)}
                aria-label={t('Dismiss alert')}
                className="w-8 h-8 rounded-full border border-emerald-500/40 flex items-center justify-center hover:bg-emerald-500/20 cursor-pointer"
              >
                <i className="ph ph-x text-sm"></i>
              </button>
            </div>
          </div>
        )}

        {actionMsg && (
          <div className="mb-6 p-4 rounded-[14px] bg-[var(--accent-soft)] border border-[var(--accent)] text-[var(--accent)] flex items-center gap-3 animate-fade-in">
            <i className="ph ph-info text-xl"></i>
            <span className="text-[15px]">{actionMsg}</span>
          </div>
        )}

        {liveError && (
          <div className="mb-6 p-4 rounded-[14px] bg-amber-500/10 border border-amber-500/40 text-amber-700 dark:text-amber-300 flex flex-wrap items-center gap-3 animate-fade-in">
            <i className="ph ph-cloud-slash text-xl"></i>
            <span className="text-[15px] flex-1 min-w-[200px]">
              {t('The server is not answering, so live orders and revenue are paused. Retrying automatically.')}
            </span>
            <button
              type="button"
              onClick={() => { pollFailures.current = 0; pollPausedUntil.current = 0; void pollLive(true); }}
              className="h-9 px-4 rounded-full bg-amber-500/20 border border-amber-500/40 font-semibold text-[13px] hover:bg-amber-500/30 transition-colors"
            >
              {t('Retry now')}
            </button>
          </div>
        )}

        {/* DASHBOARD TAB */}
        {activeTab === 'dashboard' && (
          <div className="animate-fade-in space-y-6">
            <div className="flex items-center justify-between gap-4">
              <h2 className="font-display text-[24px] text-[var(--text)]">{t('Analytics Overview')}</h2>
              <span className="flex items-center gap-2 text-[12.5px] text-[var(--muted)]">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                {liveError ? t('Offline — retrying') : t('Live')}{lastSync && !liveError ? ` · ${formatTimeForLanguage(lastSync, language)}` : ''}
              </span>
            </div>

            {/* FR-D12: Long-Wait / Stuck-Order Alerts */}
            {analytics.long_wait_orders && analytics.long_wait_orders.length > 0 && (
              <div className="bg-amber-500/10 border border-amber-500/40 rounded-[18px] p-4 sm:p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-amber-400 font-bold text-[14.5px]">
                    <i className="ph ph-warning-circle text-xl"></i>
                    <span>
                      {t('Long-Wait / Stuck Orders')} ({analytics.long_wait_count ?? analytics.long_wait_orders.length})
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('orders')}
                    className="text-xs font-semibold text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    {t('Open Live Orders')} →
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {analytics.long_wait_orders.map((lw) => (
                    <button
                      key={lw.id}
                      type="button"
                      onClick={() => {
                        setActiveTab('orders');
                        setOrderSearch(lw.order_number);
                        setHighlightOrder(lw.order_number);
                      }}
                      className="p-3 rounded-xl bg-surface-2 border border-amber-500/30 hover:border-amber-400 text-left transition-colors cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-bold text-[var(--text)]">#{lw.order_number}</span>
                        <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[10.5px] font-bold">
                          {lw.elapsed_minutes}m / {lw.threshold_minutes}m
                        </span>
                      </div>
                      <p className="text-[11.5px] text-[var(--muted)] mt-1 truncate">
                        {lw.contact_name || t('Guest')} · {t(STATUS_LABELS[lw.status] || lw.status)}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="bg-surface-2 border border-[var(--border)] p-6 rounded-[18px] relative overflow-hidden">
                <div className="absolute -right-4 -bottom-4 text-[120px] text-[var(--accent)] opacity-15"><i className="ph ph-vault"></i></div>
                <h3 className="text-[var(--muted)] font-bold text-[13px] uppercase tracking-wider mb-2">{t('Total Recorded Revenue')}</h3>
                <div className="text-[40px] text-[var(--accent)] font-bold leading-none">
                  <MoneyCell value={analytics.total_revenue || analytics.total_payments_revenue || 0} />
                </div>
                <p className="text-[var(--muted)] text-[14px] mt-3">
                  {analytics.total_orders_count ?? 0} {t('paid orders recorded')} · {analytics.total_payments_count ?? 0} {t('settled payments')}
                </p>
              </div>

              <div className="bg-surface-2 border border-[var(--border)] p-6 rounded-[18px] relative overflow-hidden">
                <div className="absolute -right-4 -bottom-4 text-[120px] text-[var(--accent)] opacity-15"><i className="ph ph-calendar-check"></i></div>
                <h3 className="text-[var(--muted)] font-bold text-[13px] uppercase tracking-wider mb-2">{t('30-Day Revenue')}</h3>
                <div className="text-[40px] text-[var(--accent)] font-bold leading-none">
                  <MoneyCell value={analytics.last_30_days_revenue ?? analytics.monthly_revenue} />
                </div>
                <p className="text-[var(--muted)] text-[14px] mt-3">
                  {t('from')} {analytics.last_30_days_orders_count ?? analytics.monthly_orders_count} {t('paid orders')} ({t('last 30 days')})
                </p>
              </div>

              <div className="bg-surface-2 border border-[var(--border)] p-6 rounded-[18px] relative overflow-hidden">
                <div className="absolute -right-4 -bottom-4 text-[120px] text-[var(--accent)] opacity-15"><i className="ph ph-trend-up"></i></div>
                <h3 className="text-[var(--muted)] font-bold text-[13px] uppercase tracking-wider mb-2">{t("Today's Revenue")}</h3>
                <div className="text-[40px] text-[var(--accent)] font-bold leading-none">
                  <MoneyCell value={analytics.daily_revenue} />
                </div>
                <p className="text-[var(--muted)] text-[14px] mt-3">
                  {t('from')} {analytics.daily_orders_count} {t('paid orders')} {t('today')}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {[
                { label: 'Live Orders', value: analytics.live_orders_count ?? 0, icon: 'ph-bell-ringing', tone: 'text-[var(--accent)]' },
                { label: 'In Kitchen', value: analytics.in_kitchen_count ?? 0, icon: 'ph-coffee', tone: 'text-blue-600 dark:text-blue-300' },
                { label: 'Awaiting Payment', value: analytics.awaiting_payment_count ?? 0, icon: 'ph-hourglass', tone: 'text-amber-600 dark:text-yellow-300' },
                { label: 'Avg. Order Value', value: analytics.average_order_value ?? 0, money: true, icon: 'ph-chart-line', tone: 'text-emerald-600 dark:text-emerald-300' },
              ].map(card => (
                <div key={card.label} className="bg-surface-2 border border-[var(--border)] p-5 rounded-[18px]">
                  <div className="flex items-center gap-2 text-[var(--muted)] text-[12px] font-bold uppercase tracking-wider mb-2">
                    <i className={`${card.icon} text-[16px] ${card.tone}`}></i>{t(card.label)}
                  </div>
                  {card.money
                    ? <MoneyCell value={card.value as number} className={`text-[26px] ${card.tone}`} />
                    : <div className={`font-display text-[30px] ${card.tone} leading-none`}>{card.value as number}</div>}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              {/* REVENUE CHART WITH 7D / 30D SELECTOR */}
              <div className="lg:col-span-2 bg-surface-2 border border-[var(--border)] p-6 rounded-[18px]">
                <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
                  <h3 className="text-[var(--muted)] font-bold text-[13px] uppercase tracking-wider">
                    {dashboardChartPeriod === '30d' ? t('Last 30 Days Revenue') : t('Last 7 Days Revenue')}
                  </h3>
                  <div className="flex items-center bg-surface border border-[var(--border)] rounded-[10px] p-0.5 text-[12px]">
                    <button
                      type="button"
                      onClick={() => setDashboardChartPeriod('7d')}
                      className={`px-2.5 py-1 rounded-[7px] font-semibold transition-colors cursor-pointer ${
                        dashboardChartPeriod === '7d' ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {t('7 Days')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDashboardChartPeriod('30d')}
                      className={`px-2.5 py-1 rounded-[7px] font-semibold transition-colors cursor-pointer ${
                        dashboardChartPeriod === '30d' ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {t('30 Days')}
                    </button>
                  </div>
                </div>
                {(() => {
                  const series = dashboardChartPeriod === '30d' && (analytics.monthly_series?.length ?? 0) > 0
                    ? (analytics.monthly_series || [])
                    : (analytics.weekly || []);
                  const totalInSeries = series.reduce((sum, d) => sum + (d.revenue || 0), 0);

                  if (series.length === 0 || totalInSeries === 0) {
                    return <p className="text-[var(--muted)] text-[14px] py-10 text-center">{t('No revenue recorded for this period yet.')}</p>;
                  }

                  const max = Math.max(...series.map(d => d.revenue), 1);
                  return (
                    <div className="flex items-end gap-1.5 sm:gap-2 h-[180px] overflow-x-auto pb-1">
                      {series.map(day => (
                        <div key={day.day} className="flex-1 min-w-[20px] sm:min-w-[24px] flex flex-col items-center gap-1.5 h-full justify-end group">
                          <span className="text-[10px] text-[var(--muted)] opacity-0 group-hover:opacity-100 transition-opacity">
                            {day.revenue > 0 ? day.revenue.toFixed(0) : ''}
                          </span>
                          <div
                            title={`${day.day}: ${birr} ${day.revenue.toFixed(2)} · ${day.orders} ${t('orders')}`}
                            className="w-full rounded-t-[6px] sm:rounded-t-[8px] bg-gradient-to-t from-[var(--accent)] to-[var(--accent-soft)] group-hover:brightness-110 transition-all duration-300"
                            style={{ height: `${Math.max((day.revenue / max) * 100, day.revenue > 0 ? 6 : 2)}%` }}
                          />
                          <span className="text-[9.5px] sm:text-[10.5px] text-[var(--muted)] whitespace-nowrap">
                            {dashboardChartPeriod === '30d'
                              ? new Date(day.day).toLocaleDateString(locale, { day: 'numeric', month: 'numeric' })
                              : new Date(day.day).toLocaleDateString(locale, { weekday: 'short' })}
                          </span>
                        </div>
                      ))}
                    </div>
                  );
                })()}
              </div>

              {/* REVENUE BY PAYMENT METHOD */}
              <div className="bg-surface-2 border border-[var(--border)] p-6 rounded-[18px]">
                <h3 className="text-[var(--muted)] font-bold text-[13px] uppercase tracking-wider mb-4">{t('Collected by Method')}</h3>
                {(analytics.by_payment_method || []).length === 0 ? (
                  <p className="text-[var(--muted)] text-[14px]">{t('No settled payments yet.')}</p>
                ) : (
                  <div className="space-y-3">
                    {(analytics.by_payment_method || []).map(row => {
                      const total = (analytics.by_payment_method || []).reduce((sum, r) => sum + r.revenue, 0) || 1;
                      return (
                        <div key={row.method}>
                          <div className="flex justify-between text-[13.5px] mb-1">
                            <span className="text-[var(--muted)]">{t(PAYMENT_METHOD_LABELS[row.method] || row.method)}</span>
                            <span className="text-[var(--accent)] font-bold">{row.revenue.toFixed(2)} {birr}</span>
                          </div>
                          <div className="h-2 rounded-full bg-surface overflow-hidden">
                            <div
                              className="h-full rounded-full bg-[var(--accent)] transition-all duration-700"
                              style={{ width: `${Math.max((row.revenue / total) * 100, 3)}%` }}
                            />
                          </div>
                          <p className="text-[11px] text-[var(--muted)] mt-1">{row.payments} {t('payments')}</p>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ORDERS TAB */}
        {activeTab === 'orders' && (
          <div className="animate-fade-in space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="font-display text-[24px] text-[var(--text)]">{t('Live Orders')}</h2>
                <p className="text-[13px] text-[var(--muted)]">{t('View, filter, search, and update customer orders in real time.')}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
                <div className="relative flex-1 sm:w-72">
                  <i className="ph ph-magnifying-glass absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--muted)] text-[16px]"></i>
                  <input
                    type="text"
                    value={orderSearch}
                    onChange={(e) => setOrderSearch(e.target.value)}
                    placeholder={t('Search by order #, phone, customer...')}
                    className="w-full h-10 pl-10 pr-9 rounded-full bg-surface-2 border border-[var(--border)] text-[13.5px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none transition-colors"
                  />
                  {orderSearch && (
                    <button
                      onClick={() => setOrderSearch('')}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--text)] text-xs"
                      title={t('Clear search')}
                    >
                      <i className="ph ph-x"></i>
                    </button>
                  )}
                </div>

                {/* View Mode Switcher: Cards vs Table / Rows */}
                <div className="flex items-center p-1 rounded-full bg-surface-2 border border-[var(--border)] shrink-0 shadow-xs">
                  <button
                    type="button"
                    onClick={() => handleSetOrderViewMode('cards')}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer ${
                      orderViewMode === 'cards'
                        ? 'bg-[var(--accent)] text-[var(--accent-contrast)] shadow-xs'
                        : 'text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                    title={t('Switch to Card View')}
                  >
                    <i className="ph ph-squares-four text-sm"></i>
                    <span>{t('Cards')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSetOrderViewMode('table')}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer ${
                      orderViewMode === 'table'
                        ? 'bg-[var(--accent)] text-[var(--accent-contrast)] shadow-xs'
                        : 'text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                    title={t('Switch to Table View')}
                  >
                    <i className="ph ph-table text-sm"></i>
                    <span>{t('Table / Rows')}</span>
                  </button>
                </div>
              </div>
            </div>

            {orderSearch && (
              <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-[var(--accent-soft)] border border-[var(--accent)] text-xs text-[var(--accent)] w-fit">
                <span>{t('Filtering by:')} <strong>&quot;{orderSearch}&quot;</strong></span>
                <button
                  type="button"
                  onClick={() => setOrderSearch('')}
                  className="ml-2 font-bold underline hover:opacity-80 cursor-pointer"
                >
                  {t('Show All Orders')}
                </button>
              </div>
            )}

            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar scroll-smooth pb-1 -mx-3.5 px-3.5 sm:mx-0 sm:px-0 sm:flex-wrap">
              {STATUS_FILTERS.map(status => {
                const count = status === 'ALL' 
                  ? orders.length 
                  : orders.filter(o => o.status === status).length;
                return (
                  <button 
                    key={status} 
                    type="button"
                    onClick={() => {
                      setFilterStatus(status);
                      if (status === 'ALL') setOrderSearch('');
                    }}
                    className={`px-3.5 py-1.5 rounded-full text-[12.5px] font-bold tracking-wide transition-all border flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap ${
                      filterStatus === status 
                        ? 'bg-[var(--accent)] text-[var(--accent-contrast)] border-[var(--accent)] shadow-sm' 
                        : 'bg-transparent text-[var(--muted)] border-[var(--border)] hover:text-[var(--text)] hover:border-[var(--muted)]'
                    }`}
                  >
                    <span>{t(status === 'ALL' ? 'ALL' : (STATUS_LABELS[status] || status))}</span>
                    {count > 0 && (
                      <span className={`text-[10.5px] px-1.5 py-0.2 rounded-full font-mono ${
                        filterStatus === status
                          ? 'bg-black/20 text-[var(--accent-contrast)]'
                          : 'bg-surface border border-[var(--border)] text-[var(--muted)]'
                      }`}>
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {filteredOrders.length === 0 ? (
              <div className="py-12 px-4 text-center text-[var(--muted)] bg-surface-2 border border-[var(--border)] rounded-[18px]">
                <i className="ph ph-receipt text-4xl mb-3 block text-[var(--muted)] opacity-60"></i>
                <p className="text-[15px] font-medium text-[var(--text)] mb-1">
                  {orderSearch ? t('No orders match your search.') : t('No orders found for this status.')}
                </p>
                {(orderSearch || filterStatus !== 'ALL') && (
                  <button
                    type="button"
                    onClick={() => {
                      setOrderSearch('');
                      setFilterStatus('ALL');
                    }}
                    className="mt-4 px-5 py-2 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-bold hover:brightness-110 transition-all inline-flex items-center gap-2 cursor-pointer shadow-sm"
                  >
                    <i className="ph ph-arrow-counter-clockwise"></i>
                    {t('Reset Filters & Show All Orders')}
                  </button>
                )}
              </div>
            ) : orderViewMode === 'cards' ? (
              <div className="grid grid-cols-1 xl:grid-cols-2 2xl:grid-cols-3 gap-6">
                {filteredOrders.map(order => (
                  <div
                    key={order.id}
                    id={`order-${order.order_number}`}
                    className={`bg-surface-2 rounded-[18px] p-4 sm:p-5 flex flex-col justify-between transition-all duration-500 ${
                      highlightOrder === order.order_number
                        ? 'border-2 border-[var(--accent)] ring-4 ring-[var(--accent)]/30 shadow-2xl scale-[1.01]'
                        : 'border border-[var(--border)]'
                    }`}
                  >
                    <div>
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2 mb-3 pb-2.5 border-b border-[var(--border)]/40">
                        <div className="min-w-0">
                          <span className="text-[14px] sm:text-[15.5px] font-mono font-bold text-[var(--text)] tracking-tight block">#{order.order_number}</span>
                          <span className="inline-flex items-center gap-1.5 text-[11px] sm:text-[11.5px] text-[var(--muted)] mt-0.5">
                            <i className="ph ph-clock text-[12px]"></i>
                            {formatDateTimeForLanguage(order.created_at, language)}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 self-start shrink-0">
                          <span className={`px-2 py-0.5 rounded-md text-[10.5px] font-bold uppercase tracking-wider ${STATUS_BADGE[order.status] || 'bg-surface text-[var(--muted)] border border-[var(--border)]'}`}>
                            {t(STATUS_LABELS[order.status] || order.status)}
                          </span>
                        </div>
                      </div>
                      
                      <div className="text-[14px] text-[var(--muted)] mb-4 space-y-1">
                        <p><strong className="text-[var(--text)]">{t('Type:')}</strong> {formatOrderType(order.order_type, t)} {order.table_number && `(${t('Table')} ${order.table_number})`}</p>
                        {order.scheduled_for && (
                          <p className="text-indigo-300 text-[12px] font-semibold">
                            <i className="ph ph-calendar-clock mr-1"></i>
                            {t('Scheduled For')}: {formatDateTimeForLanguage(order.scheduled_for, language)}
                          </p>
                        )}
                        <p><strong className="text-[var(--text)]">{t('Customer:')}</strong> {order.contact_name}</p>
                        <p><strong className="text-[var(--text)]">{t('Phone:')}</strong> {order.contact_phone ? <a href={`tel:${order.contact_phone}`} className="text-[var(--accent)] underline font-semibold ml-1">{order.contact_phone}</a> : t('N/A')}</p>
                        {order.rating && (
                          <p className="text-[12px] text-amber-400 font-semibold">
                            {'★'.repeat(order.rating)}{'☆'.repeat(5 - order.rating)} ({order.rating}/5)
                            {order.feedback && <span className="text-[var(--muted)] font-normal ml-1.5">“{order.feedback}”</span>}
                          </p>
                        )}
                        {isOrderRefunded(order) && (
                          <p className="text-[11.5px] text-purple-300 font-semibold">
                            {t('REFUNDED')}{order.latest_payment?.refund_reason ? ` — ${order.latest_payment.refund_reason}` : ''}
                          </p>
                        )}
                        <p className="pt-1">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-bold uppercase ${
                              isOrderPaid(order)
                                ? 'bg-emerald-100 text-emerald-800 border border-emerald-300 dark:bg-emerald-900/50 dark:text-emerald-300 dark:border-emerald-800'
                                : order.latest_payment?.payment_method === 'cash'
                                  ? 'bg-amber-100 text-amber-800 border border-amber-300 dark:bg-amber-950 dark:text-amber-300 dark:border-amber-800'
                                  : order.latest_payment?.transaction_reference
                                    ? 'bg-blue-100 text-blue-800 border border-blue-300 dark:bg-blue-950 dark:text-blue-300 dark:border-blue-800'
                                    : order.status === 'PENDING_PAYMENT'
                                      ? 'bg-red-100 text-red-800 border border-red-300 dark:bg-red-950 dark:text-red-300 dark:border-red-800'
                                      : 'bg-surface text-[var(--muted)] border border-[var(--border)]'
                            }`}
                          >
                            <i className={`ph ${isOrderPaid(order) ? 'ph-check-circle' : order.latest_payment?.payment_method === 'cash' ? 'ph-hand-coins' : order.latest_payment?.transaction_reference ? 'ph-clock' : 'ph-warning'}`}></i>
                            {isOrderPaid(order)
                              ? `${t('Paid')} · ${t(PAYMENT_LABELS[order.latest_payment?.payment_method || ''] || order.latest_payment?.payment_method || '')}`
                              : order.latest_payment?.payment_method === 'cash'
                                ? t('Cash · Pending Staff Approval', 'ጥሬ ገንዘብ · ማረጋገጫ ይጠብቃል')
                                : order.latest_payment?.transaction_reference
                                  ? `${t(PAYMENT_LABELS[order.latest_payment.payment_method] || 'Transfer')} · ${t('Verification Required', 'ማረጋገጫ ይጠብቃል')}`
                                  : order.status === 'PENDING_PAYMENT'
                                    ? t('Not paid yet', 'እስካሁን አልተከፈለም')
                                    : t('Payment status unknown', 'የክፍያ ሁኔታ የማወቅ አልተቻለም')}
                          </span>
                        </p>
                        {Boolean(order.latest_payment?.receipt_url || order.latest_payment?.receipt_data) && (
                          <div className="pt-1">
                            <button
                              type="button"
                              onClick={() => {
                                const url = order.latest_payment?.receipt_url || order.latest_payment?.receipt_data || '';
                                const type = order.latest_payment?.receipt_type === 'pdf' ? 'pdf' : 'image';
                                setViewingReceipt({ order, url, type });
                              }}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[var(--accent-soft)] text-[var(--accent)] hover:brightness-110 transition-all cursor-pointer border border-[var(--accent)]/30 shadow-xs"
                            >
                              <i className={`ph ${order.latest_payment?.receipt_type === 'pdf' ? 'ph-file-pdf' : 'ph-image'} text-[14px]`}></i>
                              <span>
                                {order.latest_payment?.receipt_type === 'pdf' ? t('View PDF Receipt', 'የፒዲኤፍ ደረሰኝ እይ') : t('View Receipt Image', 'የደረሰኝ ምስል እይ')}
                              </span>
                            </button>
                          </div>
                        )}
                        {order.latest_payment?.status === 'FAILED' && order.latest_payment.failure_reason && (
                          <p className="text-[12px] text-red-700 dark:text-red-300/90">
                            Last attempt: {order.latest_payment.failure_reason}
                          </p>
                        )}                      </div>

                      <div className="space-y-2 mb-4">
                        <p className="text-[12px] uppercase text-[var(--muted)] font-bold tracking-wider">{t('Items')}</p>
                        {order.items.map((item, idx) => (
                          <div key={idx} className="flex justify-between gap-3 text-[14.5px] border-b border-[var(--border)]/50 pb-2">
                            <span>
                              {item.quantity}x {tItem(item.item_name)}
                              {item.variant_name && (
                                <span className="text-[12px] text-amber-600 dark:text-amber-400"> ({item.variant_name})</span>
                              )}
                              {item.add_ons && item.add_ons.length > 0 && (
                                <span className="block text-[11px] text-[var(--muted)]">
                                  + {item.add_ons.map(a => a.add_on_name).join(', ')}
                                </span>
                              )}
                              <span className="text-[12px] text-[var(--muted)]">
                                {item.temperature && item.temperature !== 'Hot' ? item.temperature : ''}
                                {item.milk_choice && item.milk_choice !== 'None' ? ` ${item.milk_choice}` : ''}
                              </span>
                            </span>
                            <span className="shrink-0">{item.subtotal_etb} {birr}</span>
                          </div>
                        ))}
                      </div>

                      <div className="flex justify-between text-[16px] font-bold text-[var(--accent)] mb-6">
                        <span>{t('Total:')}</span>
                        <span>{order.total_amount_etb} {birr}</span>
                      </div>
                    </div>

                    <div className="flex flex-col gap-2 mt-auto">
                      {order.status === 'PENDING_PAYMENT' && (
                        <div className="space-y-2.5">
                          {order.latest_payment?.payment_method === 'cash' ? (
                            <div className="p-3.5 rounded-[14px] bg-amber-500/10 border border-amber-500/30 text-xs space-y-2">
                              <div className="flex items-center justify-between">
                                <span className="font-bold text-amber-800 dark:text-amber-300 flex items-center gap-1.5 text-[12.5px]">
                                  <i className="ph ph-hand-coins text-base"></i>
                                  {t('Cash Payment Approval Required', 'የጥሬ ገንዘብ ክፍያ ማረጋገጫ')}
                                </span>
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-amber-500/20 text-amber-800 dark:text-amber-300">
                                  {formatOrderType(order.order_type, t)}
                                </span>
                              </div>
                              <p className="text-[12px] text-[var(--text)] leading-relaxed">
                                {order.order_type === 'DELIVERY'
                                  ? t('Collect cash upon delivery to customer:')
                                  : order.order_type === 'DINE_IN'
                                    ? `${t('Collect cash at Table')} ${order.table_number || ''}:`
                                    : t('Collect cash at pickup counter:')}{' '}
                                <strong className="font-mono text-[var(--accent)] font-bold">{order.total_amount_etb} {birr}</strong>
                              </p>
                              <div className="flex gap-2 pt-1">
                                <button
                                  type="button"
                                  disabled={isApprovingPayment === order.id}
                                  onClick={() => handleApprovePayment(order.latest_payment?.id, order.id, { payment_method: 'cash', notes: 'Cash collected by staff' })}
                                  className="flex-1 h-9 rounded-[10px] bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[12px] flex items-center justify-center gap-1.5 transition-all shadow-sm cursor-pointer disabled:opacity-50"
                                >
                                  {isApprovingPayment === order.id ? (
                                    <i className="ph ph-spinner animate-spin"></i>
                                  ) : (
                                    <i className="ph ph-check-circle text-base"></i>
                                  )}
                                  <span>{t('Approve Cash Received', 'ጥሬ ገንዘብ መቀበልን አረጋግጥ')}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openRejectPaymentModal(order)}
                                  className="h-9 px-3 rounded-[10px] border border-red-300 text-red-700 hover:bg-red-100 dark:border-red-900 dark:text-red-400 font-bold text-[12px] transition-colors cursor-pointer"
                                >
                                  {t('Reject', 'አትቀበል')}
                                </button>
                              </div>
                            </div>
                          ) : (order.latest_payment?.transaction_reference || ['telebirr', 'cbebirr', 'awashbirr', 'ebirr', 'mpesa'].includes(order.latest_payment?.payment_method || '')) ? (() => {
                            const bVerification = bankVerificationResults[order.id] || order.latest_payment?.bank_verification;
                            const isBankVerified = bVerification?.verified || order.latest_payment?.gateway_status === 'verified';
                            return (
                              <div className="p-3.5 rounded-[14px] bg-blue-500/10 border border-blue-500/30 text-xs space-y-2.5">
                                <div className="flex items-center justify-between">
                                  <span className="font-bold text-blue-800 dark:text-blue-300 flex items-center gap-1.5 text-[12.5px]">
                                    <i className="ph ph-bank text-base"></i>
                                    {t(PAYMENT_LABELS[order.latest_payment?.payment_method || ''] || 'Transfer')} {t('Verification', 'ማረጋገጫ')}
                                  </span>
                                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${isBankVerified ? 'bg-emerald-500/20 text-emerald-800 dark:text-emerald-300' : 'bg-blue-500/20 text-blue-800 dark:text-blue-300'}`}>
                                    {isBankVerified ? t('Bank Verified') : t('Check Account', 'ሂሳብዎን ይፈትሹ')}
                                  </span>
                                </div>
                                <div className="p-2.5 rounded-lg bg-surface border border-[var(--border)] font-mono text-[11.5px] space-y-1">
                                  <div className="flex justify-between items-center">
                                    <span className="text-[var(--muted)] font-sans flex items-center gap-1">
                                      <i className="ph ph-file-text text-[14px] text-[var(--accent)]"></i>
                                      {order.latest_payment?.transaction_reference?.startsWith('Receipt:') ? t('Receipt Document:') : t('Transaction Ref:')}
                                    </span>
                                    <strong className="text-[var(--accent)] text-[12px] select-all font-bold tracking-wider truncate max-w-[210px]" title={order.latest_payment?.transaction_reference || order.latest_payment?.tx_ref || 'N/A'}>
                                      {order.latest_payment?.transaction_reference || order.latest_payment?.tx_ref || 'N/A'}
                                    </strong>
                                  </div>
                                  {order.latest_payment?.phone_number && (
                                    <div className="flex justify-between items-center">
                                      <span className="text-[var(--muted)] font-sans">{t('Sender Phone:')}</span>
                                      <span>{order.latest_payment.phone_number}</span>
                                    </div>
                                  )}
                                  <div className="flex justify-between items-center">
                                    <span className="text-[var(--muted)] font-sans">{t('Amount:')}</span>
                                    <span className="font-bold text-[var(--text)]">{order.total_amount_etb} {birr}</span>
                                  </div>
                                </div>

                                {Boolean(order.latest_payment?.receipt_url || order.latest_payment?.receipt_data) && (
                                  <div className="p-2.5 rounded-lg bg-surface border border-[var(--border)] flex items-center justify-between gap-2.5">
                                    <div className="flex items-center gap-2.5 min-w-0">
                                      {order.latest_payment?.receipt_type === 'pdf' ? (
                                        <div className="w-10 h-10 rounded-lg bg-red-500/10 text-red-500 flex items-center justify-center shrink-0 border border-red-500/20 text-xl font-bold">
                                          <i className="ph ph-file-pdf"></i>
                                        </div>
                                      ) : (
                                        <div
                                          onClick={() => {
                                            const url = order.latest_payment?.receipt_url || order.latest_payment?.receipt_data || '';
                                            setViewingReceipt({ order, url, type: 'image' });
                                          }}
                                          className="w-10 h-10 rounded-lg overflow-hidden border border-[var(--border)] shrink-0 cursor-pointer hover:opacity-85 transition-opacity bg-black/10 flex items-center justify-center"
                                        >
                                          <img
                                            src={order.latest_payment?.receipt_url || order.latest_payment?.receipt_data || ''}
                                            alt="Receipt"
                                            className="w-full h-full object-cover"
                                          />
                                        </div>
                                      )}
                                      <div className="min-w-0">
                                        <p className="text-[11.5px] font-bold text-[var(--text)] truncate">
                                          {order.latest_payment?.receipt_type === 'pdf' ? t('PDF Receipt Uploaded') : t('Receipt Image Uploaded')}
                                        </p>
                                        <p className="text-[10px] text-[var(--muted)] truncate">
                                          {order.latest_payment?.receipt_type === 'pdf' ? t('Tap to view document') : t('Tap to inspect screenshot')}
                                        </p>
                                      </div>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const url = order.latest_payment?.receipt_url || order.latest_payment?.receipt_data || '';
                                        const type = order.latest_payment?.receipt_type === 'pdf' ? 'pdf' : 'image';
                                        setViewingReceipt({ order, url, type });
                                      }}
                                      className="px-2.5 py-1.5 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] text-[11px] font-bold hover:brightness-110 transition-all shrink-0 flex items-center gap-1 cursor-pointer shadow-xs"
                                    >
                                      <i className="ph ph-eye text-sm"></i>
                                      <span>{t('View Receipt')}</span>
                                    </button>
                                  </div>
                                )}

                                {isBankVerified && bVerification && (
                                  <div className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-[11px] space-y-1">
                                    <div className="flex items-center gap-1.5 font-bold text-emerald-800 dark:text-emerald-300 text-[11.5px]">
                                      <i className="ph ph-shield-check text-base"></i>
                                      <span>{t('Verified by Bank at Source')} ({bVerification.provider || 'Bank'})</span>
                                    </div>
                                    <div className="grid grid-cols-2 gap-1 font-mono pt-0.5 text-[10.5px]">
                                      {bVerification.payer_name && (
                                        <div>
                                          <span className="text-[var(--muted)] font-sans block text-[10px]">{t('Payer Name')}:</span>
                                          <span className="font-semibold text-[var(--text)]">{bVerification.payer_name}</span>
                                        </div>
                                      )}
                                      {bVerification.reference && (
                                        <div>
                                          <span className="text-[var(--muted)] font-sans block text-[10px]">{t('Bank Reference')}:</span>
                                          <span className="font-semibold text-[var(--accent)] truncate block">{bVerification.reference}</span>
                                        </div>
                                      )}
                                      <div>
                                        <span className="text-[var(--muted)] font-sans block text-[10px]">{t('Amount')}:</span>
                                        <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                                          {bVerification.amount_etb || order.total_amount_etb} {birr}
                                          {bVerification.amount_matches && <span className="ml-1 font-sans text-[9.5px]">✓</span>}
                                        </span>
                                      </div>
                                      {bVerification.payment_date && (
                                        <div>
                                          <span className="text-[var(--muted)] font-sans block text-[10px]">{t('Date')}:</span>
                                          <span className="text-[var(--text)] truncate block">{bVerification.payment_date}</span>
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                )}

                                {!isBankVerified && bVerification && !bVerification.verified && (
                                  <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] space-y-1">
                                    <div className="flex items-center gap-1.5 font-bold text-amber-800 dark:text-amber-300 text-[11.5px]">
                                      <i className="ph ph-warning-octagon text-base text-amber-600"></i>
                                      <span>{t('Bank Verification Unconfirmed')}</span>
                                    </div>
                                    <p className="text-[11px] text-amber-900/90 dark:text-amber-200/90 font-sans leading-relaxed">
                                      {language === 'am' && bVerification.message_am ? bVerification.message_am : (bVerification.message || bVerification.error || t('Bank verification could not confirm receipt.'))}
                                    </p>
                                    <p className="text-[10px] text-[var(--muted)]">
                                      {t('Inspect the customer receipt image/PDF above or check your account balance, then approve manually if funds arrived.')}
                                    </p>
                                  </div>
                                )}

                                <p className="text-[11px] text-[var(--muted)]">
                                  {isBankVerified
                                    ? t('Payment verified at bank source. You can approve or verify again anytime.')
                                    : t('Check your cafe bank/wallet balance for this reference before approving.', 'ከማፅደቅዎ በፊት የባንክ/ቴሌብር ሂሳብዎን ይፈትሹ።')}
                                </p>

                                <div className="space-y-1.5 pt-0.5">
                                  <div className="flex gap-2">
                                    <button
                                      type="button"
                                      disabled={isVerifyingBank === order.id}
                                      onClick={() => handleVerifyBankPayment(order, false)}
                                      className="flex-1 h-8 rounded-[9px] bg-sky-600 hover:bg-sky-700 text-white font-bold text-[11.5px] flex items-center justify-center gap-1.5 transition-all shadow-sm cursor-pointer disabled:opacity-50"
                                      title={t('Verify with Bank')}
                                    >
                                      {isVerifyingBank === order.id ? (
                                        <i className="ph ph-spinner animate-spin"></i>
                                      ) : (
                                        <i className="ph ph-shield-check text-base"></i>
                                      )}
                                      <span>{isVerifyingBank === order.id ? t('Verifying with Bank...') : t('Verify with Bank')}</span>
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isVerifyingBank === order.id || isApprovingPayment === order.id}
                                      onClick={() => handleVerifyBankPayment(order, true)}
                                      className="h-8 px-2.5 rounded-[9px] bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[11px] flex items-center justify-center gap-1 transition-all shadow-sm cursor-pointer disabled:opacity-50 shrink-0"
                                      title={t('Verify & Approve')}
                                    >
                                      <i className="ph ph-lightning text-xs"></i>
                                      <span>{t('Verify & Approve')}</span>
                                    </button>
                                  </div>

                                  <div className="flex gap-2">
                                    <button
                                      type="button"
                                      disabled={isApprovingPayment === order.id}
                                      onClick={() => handleApprovePayment(order.latest_payment?.id, order.id)}
                                      className="flex-1 h-9 rounded-[10px] bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[12px] flex items-center justify-center gap-1.5 transition-all shadow-sm cursor-pointer disabled:opacity-50"
                                    >
                                      {isApprovingPayment === order.id ? (
                                        <i className="ph ph-spinner animate-spin"></i>
                                      ) : (
                                        <i className="ph ph-check-circle text-base"></i>
                                      )}
                                      <span>{t('Approve Payment (Funds Verified)', 'ክፍያውን አፅድቅ (ገንዘቡ ገብቷል)')}</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => openRejectPaymentModal(order)}
                                      className="h-9 px-3 rounded-[10px] border border-red-300 text-red-700 hover:bg-red-100 dark:border-red-900 dark:text-red-400 font-bold text-[12px] transition-colors cursor-pointer shrink-0"
                                    >
                                      {t('Reject', 'አትቀበል')}
                                    </button>
                                  </div>
                                </div>
                              </div>
                            );
                          })() : (
                            <div className="space-y-2">
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  disabled={isApprovingPayment === order.id}
                                  onClick={() => handleApprovePayment(order.latest_payment?.id, order.id, { payment_method: 'cash', notes: 'Paid in cash at counter' })}
                                  className="flex-1 h-10 rounded-[12px] bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[12.5px] flex items-center justify-center gap-1.5 transition-all shadow-sm cursor-pointer disabled:opacity-50"
                                >
                                  {isApprovingPayment === order.id ? (
                                    <i className="ph ph-spinner animate-spin text-base"></i>
                                  ) : (
                                    <i className="ph ph-money text-base"></i>
                                  )}
                                  <span>{t('Mark Paid in Cash')}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleUpdateStatus(order.id, 'CANCELLED', 'Customer never completed payment.')}
                                  className="h-10 px-3.5 rounded-[12px] border border-red-300 text-red-700 hover:bg-red-100 dark:border-red-900 dark:text-red-400 font-bold text-[12.5px] dark:hover:bg-red-950 cursor-pointer"
                                >
                                  {t('Cancel')}
                                </button>
                              </div>
                              <p className="text-[11px] text-[var(--muted)] text-center">
                                {t('Online payment pending. If customer pays at counter, confirm cash above.')}
                              </p>
                            </div>
                          )}
                        </div>
                      )}
                      {order.status === 'PLACED' && (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-2 p-2 rounded-xl bg-surface border border-[var(--border)]">
                            <label className="text-[12px] font-semibold text-[var(--muted)] shrink-0" htmlFor={`prep-placed-${order.id}`}>
                              <i className="ph ph-clock mr-1 text-[var(--accent)] align-middle"></i>
                              {t('Ready in')}
                            </label>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  const cur = order.estimated_prep_minutes ?? DEFAULT_PREP_MINUTES[order.order_type] ?? 20;
                                  handleSetPrepTime(order.id, Math.max(1, cur - 5));
                                }}
                                className="w-7 h-7 rounded-lg border border-[var(--border)] text-[var(--muted)] hover:text-[var(--accent)] hover:border-[var(--accent)] font-bold text-xs flex items-center justify-center cursor-pointer shrink-0"
                                title={t('Subtract 5 minutes')}
                              >-5</button>
                              <input
                                id={`prep-placed-${order.id}`}
                                type="number"
                                min={1}
                                max={240}
                                value={order.estimated_prep_minutes ?? DEFAULT_PREP_MINUTES[order.order_type] ?? 20}
                                onChange={(e) => {
                                  const val = Number(e.target.value);
                                  if (val >= 1 && val <= 240) {
                                    setOrders(prev => prev.map(o => o.id === order.id ? { ...o, estimated_prep_minutes: val } : o));
                                  }
                                }}
                                onBlur={(e) => handleSetPrepTime(order.id, Number(e.target.value))}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') handleSetPrepTime(order.id, Number((e.target as HTMLInputElement).value));
                                }}
                                className="w-14 h-7 text-center rounded-lg bg-surface-2 border border-[var(--border)] text-[var(--text)] text-xs font-bold focus:border-[var(--accent)] focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  const cur = order.estimated_prep_minutes ?? DEFAULT_PREP_MINUTES[order.order_type] ?? 20;
                                  handleSetPrepTime(order.id, Math.min(240, cur + 5));
                                }}
                                className="w-7 h-7 rounded-lg border border-[var(--border)] text-[var(--muted)] hover:text-[var(--accent)] hover:border-[var(--accent)] font-bold text-xs flex items-center justify-center cursor-pointer shrink-0"
                                title={t('Add 5 minutes')}
                              >+5</button>
                              <span className="text-[12px] text-[var(--muted)]">{t('min')}</span>
                            </div>
                          </div>
                          <div className="flex gap-2">
                            <button onClick={() => handleUpdateStatus(order.id, 'ACCEPTED', undefined, order.estimated_prep_minutes)} className="flex-1 h-10 rounded-[12px] bg-[var(--accent-soft)] text-[var(--accent)] font-bold text-[13px] hover:brightness-110">{t('Accept Order')}</button>
                            <button onClick={() => handleUpdateStatus(order.id, 'REJECTED', 'Rejected by manager.')} className="flex-1 h-10 rounded-[12px] border border-red-300 text-red-700 hover:bg-red-100 dark:border-red-900 dark:text-red-400 font-bold text-[13px] dark:hover:bg-red-950">{t('Reject')}</button>
                          </div>
                        </div>
                      )}
                      {['ACCEPTED', 'PREPARING'].includes(order.status) && (
                        <div className="flex items-center justify-between gap-2 p-2 rounded-xl bg-surface border border-[var(--border)] mb-2">
                          <label className="text-[12px] font-semibold text-[var(--muted)] shrink-0" htmlFor={`prep-${order.id}`}>
                            <i className="ph ph-clock mr-1 text-[var(--accent)] align-middle"></i>
                            {t('Ready in')}
                          </label>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                const cur = order.estimated_prep_minutes ?? DEFAULT_PREP_MINUTES[order.order_type] ?? 20;
                                handleSetPrepTime(order.id, Math.max(1, cur - 5));
                              }}
                              className="w-7 h-7 rounded-lg border border-[var(--border)] text-[var(--muted)] hover:text-[var(--accent)] hover:border-[var(--accent)] font-bold text-xs flex items-center justify-center cursor-pointer shrink-0"
                              title={t('Subtract 5 minutes')}
                            >-5</button>
                            <input
                              id={`prep-${order.id}`}
                              type="number"
                              min={1}
                              max={240}
                              value={order.estimated_prep_minutes ?? DEFAULT_PREP_MINUTES[order.order_type] ?? 20}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                if (val >= 1 && val <= 240) {
                                  setOrders(prev => prev.map(o => o.id === order.id ? { ...o, estimated_prep_minutes: val } : o));
                                }
                              }}
                              onBlur={(e) => handleSetPrepTime(order.id, Number(e.target.value))}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') handleSetPrepTime(order.id, Number((e.target as HTMLInputElement).value));
                              }}
                              className="w-14 h-7 text-center rounded-lg bg-surface-2 border border-[var(--border)] text-[var(--text)] text-xs font-bold focus:border-[var(--accent)] focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const cur = order.estimated_prep_minutes ?? DEFAULT_PREP_MINUTES[order.order_type] ?? 20;
                                handleSetPrepTime(order.id, Math.min(240, cur + 5));
                              }}
                              className="w-7 h-7 rounded-lg border border-[var(--border)] text-[var(--muted)] hover:text-[var(--accent)] hover:border-[var(--accent)] font-bold text-xs flex items-center justify-center cursor-pointer shrink-0"
                              title={t('Add 5 minutes')}
                            >+5</button>
                            <span className="text-[12px] text-[var(--muted)]">{t('min')}</span>
                          </div>
                        </div>
                      )}
                      {order.status === 'ACCEPTED' && (
                        <button onClick={() => handleUpdateStatus(order.id, 'PREPARING')} className="w-full h-10 rounded-[12px] bg-blue-100 border border-blue-300 text-blue-800 hover:bg-blue-200 dark:bg-blue-900/40 dark:border-blue-800 dark:text-blue-300 font-bold text-[13px] dark:hover:bg-blue-900/60">{t('Start Preparing')}</button>
                      )}
                      {order.status === 'PREPARING' && (
                        <button onClick={() => handleUpdateStatus(order.id, 'READY')} className="w-full h-10 rounded-[12px] bg-blue-100 border border-blue-300 text-blue-800 hover:bg-blue-200 dark:bg-blue-900/40 dark:border-blue-800 dark:text-blue-300 font-bold text-[13px] dark:hover:bg-blue-900/60">{t('Mark Ready')}</button>
                      )}
                      {order.status === 'READY' && order.order_type === 'DELIVERY' && (
                        <button onClick={() => handleUpdateStatus(order.id, 'OUT_FOR_DELIVERY')} className="w-full h-10 rounded-[12px] bg-purple-100 border border-purple-300 text-purple-800 hover:bg-purple-200 dark:bg-purple-900/40 dark:border-purple-800 dark:text-purple-300 font-bold text-[13px] dark:hover:bg-purple-900/60">{t('Send for Delivery')}</button>
                      )}
                      {order.status === 'READY' && (order.order_type === 'DINE_IN' || order.order_type === 'PICKUP') && (
                        <button onClick={() => handleUpdateStatus(order.id, 'COMPLETED')} className="w-full h-10 rounded-[12px] bg-green-100 border border-green-300 text-green-800 hover:bg-green-200 dark:bg-green-900/40 dark:border-green-800 dark:text-green-300 font-bold text-[13px] dark:hover:bg-green-900/60">{t('Complete Order')}</button>
                      )}
                      {order.status === 'OUT_FOR_DELIVERY' && (
                        <button onClick={() => handleUpdateStatus(order.id, 'COMPLETED')} className="w-full h-10 rounded-[12px] bg-green-100 border border-green-300 text-green-800 hover:bg-green-200 dark:bg-green-900/40 dark:border-green-800 dark:text-green-300 font-bold text-[13px] dark:hover:bg-green-900/60">{t('Mark Delivered')}</button>
                      )}
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setReceiptMode('kitchen');
                            setSelectedReceiptOrder(order);
                          }}
                          className="flex-1 min-w-[110px] h-9 rounded-[12px] border border-[var(--border)] text-[var(--text)] font-semibold text-[12px] hover:border-[var(--accent)] hover:text-[var(--accent)] flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <i className="ph ph-printer text-sm"></i>
                          <span>{t('Kitchen Ticket')}</span>
                        </button>
                        {isOrderPaid(order) ? (
                          <button
                            type="button"
                            onClick={() => {
                              setReceiptMode('receipt');
                              setSelectedReceiptOrder(order);
                            }}
                            className="flex-1 min-w-[110px] h-9 rounded-[12px] border border-[var(--border)] text-[var(--muted)] font-semibold text-[12px] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                          >
                            {t('View Receipt')}
                          </button>
                        ) : (
                          <span className="flex-1 min-w-[110px] h-9 rounded-[12px] border border-[var(--border)]/60 text-[var(--muted)] font-semibold text-[12px] flex items-center justify-center cursor-not-allowed" title={t('Receipts are issued only after payment')}>
                            {t('Receipt after payment')}
                          </span>
                        )}
                        {isOrderPaid(order) && !isOrderRefunded(order) && order.latest_payment?.id && (
                          <button
                            type="button"
                            onClick={() => {
                              setRefundReason('Customer requested refund');
                              setRefundOrder(order);
                            }}
                            className="h-9 px-3 rounded-[12px] border border-purple-500/40 bg-purple-500/10 text-purple-300 font-semibold text-[12px] hover:bg-purple-500/20 cursor-pointer"
                          >
                            {t('Refund')}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              /* ROW / TABLE VIEW ONE BY ONE */
              <div className="bg-surface-2 rounded-[18px] border border-[var(--border)] overflow-hidden shadow-sm">
                <div className="w-full overflow-hidden">
                  <table className="w-full text-left text-xs border-collapse table-fixed">
                    <thead>
                      <tr className="bg-surface-3/80 border-b border-[var(--border)] text-[var(--muted)] font-bold uppercase tracking-wider text-[10.5px]">
                        <th className="py-3 px-3 w-[15%]">{t('Order # & Time')}</th>
                        <th className="py-3 px-3 w-[17%]">{t('Customer & Type')}</th>
                        <th className="py-3 px-3 w-[18%]">{t('Items')}</th>
                        <th className="py-3 px-3.5 w-[21%]">{t('Total & Payment')}</th>
                        <th className="py-3 px-3 text-center w-[15%]">{t('Status')}</th>
                        <th className="py-3 px-3 text-right w-[14%]">{t('Actions')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]/50">
                      {filteredOrders.map(order => {
                        const isExpanded = expandedOrderIds.has(order.id);
                        const isPaid = isOrderPaid(order);
                        const isHighlighted = highlightOrder === order.order_number;
                        const bVerification = bankVerificationResults[order.id] || order.latest_payment?.bank_verification;
                        const isBankVerified = bVerification?.verified || order.latest_payment?.gateway_status === 'verified';
                        const hasReceipt = Boolean(order.latest_payment?.receipt_url || order.latest_payment?.receipt_data);
                        const receiptUrl = order.latest_payment?.receipt_url || order.latest_payment?.receipt_data || '';
                        const receiptType = order.latest_payment?.receipt_type === 'pdf' ? 'pdf' : 'image';
                        const itemsCount = order.items.reduce((s, i) => s + (i.quantity || 1), 0);

                        return (
                          <React.Fragment key={order.id}>
                            <tr
                              id={`order-${order.order_number}`}
                              className={`transition-colors ${
                                isHighlighted
                                  ? 'bg-[var(--accent-soft)]/50 border-l-4 border-l-[var(--accent)] font-semibold'
                                  : isExpanded
                                    ? 'bg-surface-3/40'
                                    : 'hover:bg-surface-3/30'
                              }`}
                            >
                              {/* 1. Order # & Time (with Caret Toggle) */}
                              <td className="py-3 px-3">
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => toggleRowExpanded(order.id)}
                                    className="w-6 h-6 rounded-md hover:bg-surface-3 flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] transition-colors cursor-pointer shrink-0"
                                    title={isExpanded ? t('Hide Details') : t('View Details')}
                                  >
                                    <i className={`ph ${isExpanded ? 'ph-caret-down' : 'ph-caret-right'} text-[13px]`}></i>
                                  </button>
                                  <div className="min-w-0">
                                    <span className="font-mono font-bold text-[12.5px] text-[var(--text)] block truncate">
                                      #{order.order_number}
                                    </span>
                                    <span className="text-[10px] text-[var(--muted)] flex items-center gap-1 mt-0.5 truncate">
                                      <i className="ph ph-clock text-[10px] shrink-0"></i>
                                      <span>
                                        {formatDateTimeForLanguage(order.created_at, language)}
                                      </span>
                                    </span>
                                  </div>
                                </div>
                              </td>

                              {/* 2. Customer & Type */}
                              <td className="py-3 px-3">
                                <div className="min-w-0">
                                  <span className="font-semibold text-[12px] text-[var(--text)] block truncate" title={order.contact_name}>
                                    {order.contact_name}
                                  </span>
                                  <div className="flex items-center gap-1.5 mt-0.5 text-[10.5px] text-[var(--muted)]">
                                    {order.contact_phone ? (
                                      <a
                                        href={`tel:${order.contact_phone}`}
                                        className="text-[var(--accent)] hover:underline truncate"
                                        title={order.contact_phone}
                                      >
                                        {order.contact_phone}
                                      </a>
                                    ) : (
                                      <span>{t('N/A')}</span>
                                    )}
                                    <span>·</span>
                                    <span className="font-medium text-[var(--text)] shrink-0">
                                      {formatOrderType(order.order_type, t)} {order.table_number ? `(${t('T-')}${order.table_number})` : ''}
                                    </span>
                                  </div>
                                </div>
                              </td>

                              {/* 3. Items */}
                              <td className="py-3 px-3">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="px-1.5 py-0.5 rounded bg-surface border border-[var(--border)] text-[10px] font-mono font-bold text-[var(--text)] shrink-0">
                                    {itemsCount} {t('items')}
                                  </span>
                                  <span
                                    className="text-[11px] text-[var(--muted)] truncate cursor-pointer hover:text-[var(--text)]"
                                    onClick={() => toggleRowExpanded(order.id)}
                                    title={order.items.map(i => `${i.quantity}x ${tItem(i.item_name)}`).join(', ')}
                                  >
                                    {order.items.map(i => `${i.quantity}x ${tItem(i.item_name)}`).join(', ')}
                                  </span>
                                </div>
                              </td>

                              {/* 4. Total & Payment (Includes Receipt Chip) */}
                              <td className="py-3 px-3.5 min-w-0">
                                <div className="flex items-center gap-1.5 font-mono font-bold text-[13px] text-[var(--accent)]">
                                  <span className="truncate">{order.total_amount_etb} {birr}</span>
                                  {hasReceipt && (
                                    <button
                                      type="button"
                                      onClick={() => setViewingReceipt({ order, url: receiptUrl, type: receiptType })}
                                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-bold bg-[var(--accent-soft)] text-[var(--accent)] hover:brightness-110 transition-all cursor-pointer border border-[var(--accent)]/30 shrink-0"
                                      title={receiptType === 'pdf' ? t('View PDF Receipt') : t('View Receipt Image')}
                                    >
                                      <i className={`ph ${receiptType === 'pdf' ? 'ph-file-pdf' : 'ph-image'} text-[11px]`}></i>
                                      <span>{receiptType === 'pdf' ? 'PDF' : t('IMG')}</span>
                                    </button>
                                  )}
                                </div>
                                <div className="mt-1 flex items-center">
                                  <span
                                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-tight max-w-full truncate ${
                                      isPaid
                                        ? 'bg-emerald-100 text-emerald-800 border border-emerald-300 dark:bg-emerald-900/50 dark:text-emerald-300 dark:border-emerald-800'
                                        : order.latest_payment?.payment_method === 'cash'
                                          ? 'bg-amber-100 text-amber-800 border border-amber-300 dark:bg-amber-950 dark:text-amber-300 dark:border-amber-800'
                                          : order.latest_payment?.transaction_reference
                                            ? 'bg-blue-100 text-blue-800 border border-blue-300 dark:bg-blue-950 dark:text-blue-300 dark:border-blue-800'
                                            : order.status === 'PENDING_PAYMENT'
                                              ? 'bg-red-100 text-red-800 border border-red-300 dark:bg-red-950 dark:text-red-300 dark:border-red-800'
                                              : 'bg-surface text-[var(--muted)] border border-[var(--border)]'
                                    }`}
                                  >
                                    <i className={`ph ${isPaid ? 'ph-check-circle' : order.latest_payment?.payment_method === 'cash' ? 'ph-hand-coins' : order.latest_payment?.transaction_reference ? 'ph-clock' : 'ph-warning'} text-[10px] shrink-0`}></i>
                                    <span className="truncate">
                                      {isPaid
                                        ? `${t('Paid')} (${t(PAYMENT_LABELS[order.latest_payment?.payment_method || ''] || order.latest_payment?.payment_method || '')})`
                                        : order.latest_payment?.payment_method === 'cash'
                                          ? t('Cash Pending')
                                          : order.latest_payment?.transaction_reference
                                            ? t('Transfer Verification')
                                            : order.status === 'PENDING_PAYMENT'
                                              ? t('Unpaid')
                                              : t('Unknown')}
                                    </span>
                                  </span>
                                </div>
                              </td>

                              {/* 5. Status */}
                              <td className="py-3 px-3 text-center min-w-0">
                                <span
                                  className={`px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider inline-flex items-center justify-center whitespace-nowrap ${
                                    STATUS_BADGE[order.status] || 'bg-surface text-[var(--muted)] border border-[var(--border)]'
                                  }`}
                                >
                                  {t(STATUS_LABELS[order.status] || order.status)}
                                </span>
                              </td>

                              {/* 6. Actions — icon-only in compact row; full labels in expanded row */}
                              <td className="py-3 px-3 text-right min-w-0">
                                <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
                                  {order.status === 'PENDING_PAYMENT' && (
                                    <>
                                      {order.latest_payment?.payment_method === 'cash' ? (
                                        <>
                                          <button
                                            type="button"
                                            disabled={isApprovingPayment === order.id}
                                            onClick={() => handleApprovePayment(order.latest_payment?.id, order.id, { payment_method: 'cash', notes: 'Cash collected by staff' })}
                                            className="h-8 w-8 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white flex items-center justify-center shadow-xs cursor-pointer disabled:opacity-50 transition-all shrink-0"
                                            title={t('Approve Cash Received')}
                                          >
                                            {isApprovingPayment === order.id ? (
                                              <i className="ph ph-spinner animate-spin text-sm"></i>
                                            ) : (
                                              <i className="ph ph-check-circle text-sm"></i>
                                            )}
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => openRejectPaymentModal(order)}
                                            className="h-8 w-8 rounded-lg border border-red-300 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center justify-center transition-all cursor-pointer shrink-0"
                                            title={t('Reject Payment')}
                                          >
                                            <i className="ph ph-x text-sm"></i>
                                          </button>
                                        </>
                                      ) : (order.latest_payment?.transaction_reference || ['telebirr', 'cbebirr', 'awashbirr', 'ebirr', 'mpesa'].includes(order.latest_payment?.payment_method || '')) ? (
                                        <>
                                          <button
                                            type="button"
                                            disabled={isVerifyingBank === order.id}
                                            onClick={() => handleVerifyBankPayment(order, false)}
                                            className="h-8 w-8 rounded-lg bg-sky-600 hover:bg-sky-700 text-white flex items-center justify-center shadow-xs cursor-pointer disabled:opacity-50 transition-all shrink-0"
                                            title={t('Verify with Bank')}
                                          >
                                            {isVerifyingBank === order.id ? (
                                              <i className="ph ph-spinner animate-spin text-sm"></i>
                                            ) : (
                                              <i className="ph ph-shield-check text-sm"></i>
                                            )}
                                          </button>
                                          <button
                                            type="button"
                                            disabled={isApprovingPayment === order.id}
                                            onClick={() => handleApprovePayment(order.latest_payment?.id, order.id, { notes: 'Payment verified by staff' })}
                                            className="h-8 w-8 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white flex items-center justify-center shadow-xs cursor-pointer disabled:opacity-50 transition-all shrink-0"
                                            title={t('Approve Payment')}
                                          >
                                            {isApprovingPayment === order.id ? (
                                              <i className="ph ph-spinner animate-spin text-sm"></i>
                                            ) : (
                                              <i className="ph ph-check-circle text-sm"></i>
                                            )}
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => openRejectPaymentModal(order)}
                                            className="h-8 w-8 rounded-lg border border-red-300 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center justify-center transition-all cursor-pointer shrink-0"
                                            title={t('Reject Payment')}
                                          >
                                            <i className="ph ph-x text-sm"></i>
                                          </button>
                                        </>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() => handleUpdateStatus(order.id, 'CANCELLED', 'Customer never completed payment.')}
                                          className="h-8 w-8 rounded-lg border border-red-300 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center justify-center transition-all cursor-pointer shrink-0"
                                          title={t('Cancel Order')}
                                        >
                                          <i className="ph ph-x-circle text-sm"></i>
                                        </button>
                                      )}
                                    </>
                                  )}

                                  {order.status === 'PLACED' && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => handleUpdateStatus(order.id, 'ACCEPTED')}
                                        className="h-8 w-8 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] hover:brightness-110 flex items-center justify-center shadow-xs transition-all cursor-pointer shrink-0"
                                        title={t('Accept Order')}
                                      >
                                        <i className="ph ph-check text-sm"></i>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleUpdateStatus(order.id, 'REJECTED', 'Rejected by manager.')}
                                        className="h-8 w-8 rounded-lg border border-red-300 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center justify-center transition-all cursor-pointer shrink-0"
                                        title={t('Reject')}
                                      >
                                        <i className="ph ph-x text-sm"></i>
                                      </button>
                                    </>
                                  )}

                                  {order.status === 'ACCEPTED' && (
                                    <button
                                      type="button"
                                      onClick={() => handleUpdateStatus(order.id, 'PREPARING')}
                                      className="h-8 w-8 rounded-lg bg-blue-600 hover:bg-blue-700 text-white flex items-center justify-center shadow-xs transition-all cursor-pointer shrink-0"
                                      title={t('Start Preparing')}
                                    >
                                      <i className="ph ph-fire text-sm"></i>
                                    </button>
                                  )}

                                  {order.status === 'PREPARING' && (
                                    <button
                                      type="button"
                                      onClick={() => handleUpdateStatus(order.id, 'READY')}
                                      className="h-8 w-8 rounded-lg bg-blue-600 hover:bg-blue-700 text-white flex items-center justify-center shadow-xs transition-all cursor-pointer shrink-0"
                                      title={t('Mark Ready')}
                                    >
                                      <i className="ph ph-bell-ringing text-sm"></i>
                                    </button>
                                  )}

                                  {order.status === 'READY' && order.order_type === 'DELIVERY' && (
                                    <button
                                      type="button"
                                      onClick={() => handleUpdateStatus(order.id, 'OUT_FOR_DELIVERY')}
                                      className="h-8 w-8 rounded-lg bg-purple-600 hover:bg-purple-700 text-white flex items-center justify-center shadow-xs transition-all cursor-pointer shrink-0"
                                      title={t('Send for Delivery')}
                                    >
                                      <i className="ph ph-moped text-sm"></i>
                                    </button>
                                  )}

                                  {order.status === 'READY' && (order.order_type === 'DINE_IN' || order.order_type === 'PICKUP') && (
                                    <button
                                      type="button"
                                      onClick={() => handleUpdateStatus(order.id, 'COMPLETED')}
                                      className="h-8 w-8 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white flex items-center justify-center shadow-xs transition-all cursor-pointer shrink-0"
                                      title={t('Complete Order')}
                                    >
                                      <i className="ph ph-check-circle text-sm"></i>
                                    </button>
                                  )}

                                  {order.status === 'OUT_FOR_DELIVERY' && (
                                    <button
                                      type="button"
                                      onClick={() => handleUpdateStatus(order.id, 'COMPLETED')}
                                      className="h-8 w-8 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white flex items-center justify-center shadow-xs transition-all cursor-pointer shrink-0"
                                      title={t('Mark Delivered')}
                                    >
                                      <i className="ph ph-check-circle text-sm"></i>
                                    </button>
                                  )}

                                  <button
                                    type="button"
                                    onClick={() => {
                                      setReceiptMode('kitchen');
                                      setSelectedReceiptOrder(order);
                                    }}
                                    className="h-8 w-8 rounded-lg border border-[var(--border)] bg-surface text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)] flex items-center justify-center transition-all cursor-pointer shrink-0"
                                    title={t('Print Kitchen Ticket')}
                                  >
                                    <i className="ph ph-printer text-sm"></i>
                                  </button>

                                  {isPaid && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setReceiptMode('receipt');
                                        setSelectedReceiptOrder(order);
                                      }}
                                      className="h-8 w-8 rounded-lg border border-[var(--border)] bg-surface text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)] flex items-center justify-center transition-all cursor-pointer shrink-0"
                                      title={t('View Customer Receipt')}
                                    >
                                      <i className="ph ph-receipt text-sm"></i>
                                    </button>
                                  )}

                                  {/* Expand / collapse toggle */}
                                  <button
                                    type="button"
                                    onClick={() => toggleRowExpanded(order.id)}
                                    className={`h-8 w-8 rounded-lg border flex items-center justify-center transition-all cursor-pointer shrink-0 ${
                                      isExpanded
                                        ? 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]'
                                        : 'bg-surface hover:bg-surface-3 border-[var(--border)] text-[var(--muted)] hover:text-[var(--text)]'
                                    }`}
                                    title={isExpanded ? t('Hide Details') : t('View Details')}
                                  >
                                    <i className={`ph ${isExpanded ? 'ph-caret-up' : 'ph-caret-down'} text-sm`}></i>
                                  </button>
                                </div>
                              </td>
                            </tr>

                            {/* EXPANDED ROW ACCORDION */}
                            {isExpanded && (
                              <tr className="bg-surface/60 border-b border-[var(--border)]">
                                <td colSpan={6} className="p-4 sm:p-5">
                                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
                                    {/* Order Items */}
                                    <div className="p-3.5 rounded-xl bg-surface-2 border border-[var(--border)] space-y-2">
                                      <div className="flex items-center justify-between font-bold text-[var(--text)] border-b border-[var(--border)] pb-1.5">
                                        <span className="flex items-center gap-1.5">
                                          <i className="ph ph-fork-knife text-[var(--accent)] text-sm"></i>
                                          {t('Order Items')} ({order.items.length})
                                        </span>
                                        <span className="font-mono text-[var(--accent)]">{order.total_amount_etb} {birr}</span>
                                      </div>
                                      <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                                        {order.items.map((item, idx) => (
                                          <div key={idx} className="flex justify-between gap-2 border-b border-[var(--border)]/40 pb-1.5 last:border-b-0">
                                            <div>
                                              <span className="font-semibold text-[var(--text)]">
                                                {item.quantity}x {tItem(item.item_name)}
                                              </span>
                                              {item.variant_name && (
                                                <span className="text-amber-600 dark:text-amber-400 text-[11px] ml-1">
                                                  ({item.variant_name})
                                                </span>
                                              )}
                                              {item.add_ons && item.add_ons.length > 0 && (
                                                <div className="text-[10px] text-[var(--muted)]">
                                                  + {item.add_ons.map(a => a.add_on_name).join(', ')}
                                                </div>
                                              )}
                                              {((item.temperature && item.temperature !== 'Hot') || (item.milk_choice && item.milk_choice !== 'None')) && (
                                                <div className="text-[10px] text-[var(--muted)]">
                                                  {[item.temperature !== 'Hot' ? item.temperature : '', item.milk_choice !== 'None' ? item.milk_choice : ''].filter(Boolean).join(' · ')}
                                                </div>
                                              )}
                                            </div>
                                            <span className="font-mono text-[var(--muted)] shrink-0">{item.subtotal_etb} {birr}</span>
                                          </div>
                                        ))}
                                      </div>
                                    </div>

                                    {/* Customer & Delivery / Dine-in Notes */}
                                    <div className="p-3.5 rounded-xl bg-surface-2 border border-[var(--border)] space-y-2">
                                      <div className="font-bold text-[var(--text)] border-b border-[var(--border)] pb-1.5 flex items-center gap-1.5">
                                        <i className="ph ph-user text-[var(--accent)] text-sm"></i>
                                        {t('Customer & Fulfillment Details')}
                                      </div>
                                      <div className="space-y-1.5 text-[11.5px]">
                                        <p><strong className="text-[var(--text)]">{t('Customer:')}</strong> {order.contact_name}</p>
                                        <p><strong className="text-[var(--text)]">{t('Phone:')}</strong> {order.contact_phone || t('N/A')}</p>
                                        <p>
                                          <strong className="text-[var(--text)]">{t('Order Type:')}</strong>{' '}
                                          <span className="font-semibold text-[var(--accent)]">{formatOrderType(order.order_type, t)}</span>
                                          {order.table_number && ` — ${t('Table')} ${order.table_number}`}
                                        </p>
                                        {order.delivery_address && (
                                          <p><strong className="text-[var(--text)]">{t('Delivery Address:')}</strong> {order.delivery_address}</p>
                                        )}
                                        {order.special_instructions && (
                                          <div className="p-2 rounded bg-surface border border-[var(--border)] text-[11px] text-[var(--text)] mt-1">
                                            <strong className="text-[var(--accent)] block text-[10px] uppercase font-bold">{t('Special Instructions:')}</strong>
                                            {order.special_instructions}
                                          </div>
                                        )}
                                        {['PLACED', 'ACCEPTED', 'PREPARING'].includes(order.status) && (
                                          <div className="pt-2 flex items-center gap-2">
                                            <label htmlFor={`prep-table-${order.id}`} className="text-[11px] text-[var(--muted)] shrink-0 font-medium flex items-center gap-1">
                                              <i className="ph ph-clock text-[var(--accent)]"></i>
                                              {t('Ready in')}
                                            </label>
                                            <div className="flex items-center gap-1">
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  const cur = order.estimated_prep_minutes ?? DEFAULT_PREP_MINUTES[order.order_type] ?? 20;
                                                  handleSetPrepTime(order.id, Math.max(1, cur - 5));
                                                }}
                                                className="w-6 h-6 rounded border border-[var(--border)] text-[var(--muted)] hover:text-[var(--accent)] hover:border-[var(--accent)] font-bold text-[10px] flex items-center justify-center cursor-pointer shrink-0"
                                                title={t('Subtract 5 minutes')}
                                              >-5</button>
                                              <input
                                                id={`prep-table-${order.id}`}
                                                type="number"
                                                min={1}
                                                max={240}
                                                value={order.estimated_prep_minutes ?? DEFAULT_PREP_MINUTES[order.order_type] ?? 20}
                                                onChange={(e) => {
                                                  const val = Number(e.target.value);
                                                  if (val >= 1 && val <= 240) {
                                                    setOrders(prev => prev.map(o => o.id === order.id ? { ...o, estimated_prep_minutes: val } : o));
                                                  }
                                                }}
                                                onBlur={(e) => handleSetPrepTime(order.id, Number(e.target.value))}
                                                onKeyDown={(e) => {
                                                  if (e.key === 'Enter') handleSetPrepTime(order.id, Number((e.target as HTMLInputElement).value));
                                                }}
                                                className="w-12 h-6 px-1 rounded bg-surface border border-[var(--border)] text-[var(--text)] text-xs text-center font-bold focus:border-[var(--accent)] focus:outline-none"
                                              />
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  const cur = order.estimated_prep_minutes ?? DEFAULT_PREP_MINUTES[order.order_type] ?? 20;
                                                  handleSetPrepTime(order.id, Math.min(240, cur + 5));
                                                }}
                                                className="w-6 h-6 rounded border border-[var(--border)] text-[var(--muted)] hover:text-[var(--accent)] hover:border-[var(--accent)] font-bold text-[10px] flex items-center justify-center cursor-pointer shrink-0"
                                                title={t('Add 5 minutes')}
                                              >+5</button>
                                              <span className="text-[11px] text-[var(--muted)]">{t('min')}</span>
                                            </div>
                                          </div>
                                        )}
                                      </div>
                                    </div>

                                    {/* Payment & Receipt Verification Details */}
                                    <div className="p-3.5 rounded-xl bg-surface-2 border border-[var(--border)] space-y-2">
                                      <div className="font-bold text-[var(--text)] border-b border-[var(--border)] pb-1.5 flex items-center justify-between">
                                        <span className="flex items-center gap-1.5">
                                          <i className="ph ph-credit-card text-[var(--accent)] text-sm"></i>
                                          {t('Payment & Verification')}
                                        </span>
                                        <span className="text-[10px] uppercase font-bold text-[var(--muted)]">
                                          {t(PAYMENT_LABELS[order.latest_payment?.payment_method || ''] || order.latest_payment?.payment_method || '')}
                                        </span>
                                      </div>
                                      <div className="space-y-1.5 text-[11.5px]">
                                        <div className="flex justify-between items-center">
                                          <span className="text-[var(--muted)]">{t('Transaction Ref:')}</span>
                                          <strong className="font-mono text-[var(--accent)] select-all truncate max-w-[170px]" title={order.latest_payment?.transaction_reference || order.latest_payment?.tx_ref || 'N/A'}>
                                            {order.latest_payment?.transaction_reference || order.latest_payment?.tx_ref || 'N/A'}
                                          </strong>
                                        </div>
                                        {order.latest_payment?.phone_number && (
                                          <div className="flex justify-between items-center">
                                            <span className="text-[var(--muted)]">{t('Sender Phone:')}</span>
                                            <span className="font-mono">{order.latest_payment.phone_number}</span>
                                          </div>
                                        )}
                                        {hasReceipt && (
                                          <div className="pt-1">
                                            <button
                                              type="button"
                                              onClick={() => setViewingReceipt({ order, url: receiptUrl, type: receiptType })}
                                              className="w-full py-1.5 px-3 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]/30 font-bold flex items-center justify-center gap-2 hover:brightness-110 transition-all cursor-pointer"
                                            >
                                              <i className={`ph ${receiptType === 'pdf' ? 'ph-file-pdf' : 'ph-image'} text-base`}></i>
                                              <span>{receiptType === 'pdf' ? t('Inspect PDF Receipt Document') : t('Inspect Receipt Screenshot')}</span>
                                            </button>
                                          </div>
                                        )}
                                        {isBankVerified && bVerification && (
                                          <div className="p-2 rounded bg-emerald-500/10 border border-emerald-500/20 text-[10.5px] text-emerald-800 dark:text-emerald-300">
                                            ✓ {t('Verified by Bank at Source')} ({bVerification.provider || 'Bank'})
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                  </div>

                                  {/* EXPANDED ROW MANAGEMENT ACTION FOOTER */}
                                  <div className="mt-4 pt-3.5 border-t border-[var(--border)] flex flex-col md:flex-row md:items-center justify-between gap-3 bg-surface-2 p-3.5 sm:p-4 rounded-xl border border-[var(--border)] shadow-xs">
                                    {/* Left: Status Context Badge & Help Text */}
                                    <div className="flex items-center gap-3">
                                      <div className={`w-10 h-10 rounded-xl flex items-center justify-center text-xl shrink-0 ${
                                        isPaid
                                          ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20'
                                          : order.latest_payment?.payment_method === 'cash'
                                            ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20'
                                            : order.status === 'PENDING_PAYMENT'
                                              ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20'
                                              : 'bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]/20'
                                      }`}>
                                        <i className={`ph ${
                                          isPaid
                                            ? 'ph-check-circle'
                                            : order.latest_payment?.payment_method === 'cash'
                                              ? 'ph-hand-coins'
                                              : order.latest_payment?.transaction_reference
                                                ? 'ph-bank'
                                                : order.status === 'PENDING_PAYMENT'
                                                  ? 'ph-clock'
                                                  : 'ph-lightning'
                                        }`}></i>
                                      </div>
                                      <div>
                                        <div className="flex items-center gap-2">
                                          <h4 className="font-bold text-[13.5px] text-[var(--text)]">
                                            {t('Manage Order')} #{order.order_number}
                                          </h4>
                                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${STATUS_BADGE[order.status] || 'bg-surface text-[var(--muted)]'}`}>
                                            {t(STATUS_LABELS[order.status] || order.status)}
                                          </span>
                                        </div>
                                        <p className="text-[11.5px] text-[var(--muted)] mt-0.5">
                                          {order.status === 'PENDING_PAYMENT' && order.latest_payment?.payment_method === 'cash'
                                            ? `${t('Cash payment on')} ${formatOrderType(order.order_type, t)} — ${t('collect')} ${order.total_amount_etb} ${birr} ${t('and approve below.')}`
                                            : order.status === 'PENDING_PAYMENT'
                                              ? `${t('Customer submitted transfer reference')} "${order.latest_payment?.transaction_reference || order.latest_payment?.tx_ref}". ${t('Check balance or verify with bank.')}`
                                              : order.status === 'PLACED'
                                                ? t('New incoming order. Accept to notify kitchen or reject if unavailable.')
                                                : order.status === 'ACCEPTED'
                                                  ? t('Order accepted. Start preparation when kitchen is ready.')
                                                  : order.status === 'PREPARING'
                                                    ? t('Order is currently in preparation. Mark ready when completed.')
                                                    : order.status === 'READY'
                                                      ? t('Order is ready for pickup or handover to courier.')
                                                      : order.status === 'OUT_FOR_DELIVERY'
                                                        ? t('Order is out for delivery. Mark delivered once received by customer.')
                                                        : t('Order is closed and completed.')}
                                        </p>
                                      </div>
                                    </div>

                                    {/* Right: Full, comfortable, high-visibility action buttons */}
                                    <div className="flex items-center gap-2 flex-wrap md:shrink-0">
                                      {order.status === 'PENDING_PAYMENT' && (
                                        <>
                                          {order.latest_payment?.payment_method === 'cash' ? (
                                            <>
                                              <button
                                                type="button"
                                                disabled={isApprovingPayment === order.id}
                                                onClick={() => handleApprovePayment(order.latest_payment?.id, order.id, { payment_method: 'cash', notes: 'Cash collected by staff' })}
                                                className="h-9 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs inline-flex items-center gap-2 shadow-sm transition-all cursor-pointer disabled:opacity-50"
                                                title={t('Approve Cash Received')}
                                              >
                                                {isApprovingPayment === order.id ? (
                                                  <i className="ph ph-spinner animate-spin text-base"></i>
                                                ) : (
                                                  <i className="ph ph-check-circle text-base"></i>
                                                )}
                                                <span>{t('Approve Cash Received')}</span>
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => openRejectPaymentModal(order)}
                                                className="h-9 px-3 rounded-xl border border-red-300 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 font-bold text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                                              >
                                                <i className="ph ph-x-circle text-base"></i>
                                                <span>{t('Reject Payment')}</span>
                                              </button>
                                            </>
                                          ) : (order.latest_payment?.transaction_reference || ['telebirr', 'cbebirr', 'awashbirr', 'ebirr', 'mpesa'].includes(order.latest_payment?.payment_method || '')) ? (
                                            <>
                                              <button
                                                type="button"
                                                disabled={isVerifyingBank === order.id}
                                                onClick={() => handleVerifyBankPayment(order, false)}
                                                className="h-9 px-3.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-bold text-xs inline-flex items-center gap-2 shadow-sm transition-all cursor-pointer disabled:opacity-50"
                                              >
                                                {isVerifyingBank === order.id ? (
                                                  <i className="ph ph-spinner animate-spin text-base"></i>
                                                ) : (
                                                  <i className="ph ph-shield-check text-base"></i>
                                                )}
                                                <span>{t('Verify with Bank')}</span>
                                              </button>
                                              <button
                                                type="button"
                                                disabled={isApprovingPayment === order.id}
                                                onClick={() => handleApprovePayment(order.latest_payment?.id, order.id, { notes: 'Transfer verified by staff' })}
                                                className="h-9 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs inline-flex items-center gap-2 shadow-sm transition-all cursor-pointer disabled:opacity-50"
                                                title={t('Approve Payment')}
                                              >
                                                {isApprovingPayment === order.id ? (
                                                  <i className="ph ph-spinner animate-spin text-base"></i>
                                                ) : (
                                                  <i className="ph ph-check-circle text-base"></i>
                                                )}
                                                <span>{t('Approve Payment')}</span>
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => openRejectPaymentModal(order)}
                                                className="h-9 px-3 rounded-xl border border-red-300 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 font-bold text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                                              >
                                                <i className="ph ph-x text-base"></i>
                                                <span>{t('Reject')}</span>
                                              </button>
                                            </>
                                          ) : (
                                            <div className="flex items-center gap-2">
                                              <button
                                                type="button"
                                                disabled={isApprovingPayment === order.id}
                                                onClick={() => handleApprovePayment(order.latest_payment?.id, order.id, { payment_method: 'cash', notes: 'Paid in cash at counter' })}
                                                className="h-9 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs inline-flex items-center gap-1.5 shadow-sm transition-all cursor-pointer disabled:opacity-50"
                                              >
                                                {isApprovingPayment === order.id ? (
                                                  <i className="ph ph-spinner animate-spin text-base"></i>
                                                ) : (
                                                  <i className="ph ph-money text-base"></i>
                                                )}
                                                <span>{t('Mark Paid in Cash')}</span>
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => handleUpdateStatus(order.id, 'CANCELLED', 'Customer never completed payment.')}
                                                className="h-9 px-3 rounded-xl border border-red-300 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 font-bold text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                                              >
                                                <i className="ph ph-x-circle text-base"></i>
                                                <span>{t('Cancel Order')}</span>
                                              </button>
                                            </div>
                                          )}
                                        </>
                                      )}

                                      {order.status === 'PLACED' && (
                                        <>
                                          <button
                                            type="button"
                                            onClick={() => handleUpdateStatus(order.id, 'ACCEPTED')}
                                            className="h-9 px-4 rounded-xl bg-[var(--accent)] text-[var(--accent-contrast)] hover:brightness-110 font-bold text-xs inline-flex items-center gap-2 shadow-sm transition-all cursor-pointer"
                                          >
                                            <i className="ph ph-check-circle text-base"></i>
                                            <span>{t('Accept Order')}</span>
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => handleUpdateStatus(order.id, 'REJECTED', 'Rejected by manager.')}
                                            className="h-9 px-3 rounded-xl border border-red-300 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 font-bold text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                                          >
                                            <i className="ph ph-x text-base"></i>
                                            <span>{t('Reject')}</span>
                                          </button>
                                        </>
                                      )}

                                      {order.status === 'ACCEPTED' && (
                                        <button
                                          type="button"
                                          onClick={() => handleUpdateStatus(order.id, 'PREPARING')}
                                          className="h-9 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs inline-flex items-center gap-2 shadow-sm transition-colors cursor-pointer"
                                        >
                                          <i className="ph ph-fire text-base"></i>
                                          <span>{t('Start Preparing')}</span>
                                        </button>
                                      )}

                                      {order.status === 'PREPARING' && (
                                        <button
                                          type="button"
                                          onClick={() => handleUpdateStatus(order.id, 'READY')}
                                          className="h-9 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs inline-flex items-center gap-2 shadow-sm transition-colors cursor-pointer"
                                        >
                                          <i className="ph ph-bell-ringing text-base"></i>
                                          <span>{t('Mark Ready')}</span>
                                        </button>
                                      )}

                                      {order.status === 'READY' && order.order_type === 'DELIVERY' && (
                                        <button
                                          type="button"
                                          onClick={() => handleUpdateStatus(order.id, 'OUT_FOR_DELIVERY')}
                                          className="h-9 px-4 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-bold text-xs inline-flex items-center gap-2 shadow-sm transition-colors cursor-pointer"
                                        >
                                          <i className="ph ph-moped text-base"></i>
                                          <span>{t('Send for Delivery')}</span>
                                        </button>
                                      )}

                                      {order.status === 'READY' && (order.order_type === 'DINE_IN' || order.order_type === 'PICKUP') && (
                                        <button
                                          type="button"
                                          onClick={() => handleUpdateStatus(order.id, 'COMPLETED')}
                                          className="h-9 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs inline-flex items-center gap-2 shadow-sm transition-colors cursor-pointer"
                                        >
                                          <i className="ph ph-check-circle text-base"></i>
                                          <span>{t('Complete Order')}</span>
                                        </button>
                                      )}

                                      {order.status === 'OUT_FOR_DELIVERY' && (
                                        <button
                                          type="button"
                                          onClick={() => handleUpdateStatus(order.id, 'COMPLETED')}
                                          className="h-9 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs inline-flex items-center gap-2 shadow-sm transition-colors cursor-pointer"
                                        >
                                          <i className="ph ph-check-circle text-base"></i>
                                          <span>{t('Mark Delivered')}</span>
                                        </button>
                                      )}

                                      <button
                                        type="button"
                                        onClick={() => {
                                          setReceiptMode('kitchen');
                                          setSelectedReceiptOrder(order);
                                        }}
                                        className="h-9 px-3.5 rounded-xl border border-[var(--border)] bg-surface text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)] font-semibold text-xs inline-flex items-center gap-2 shadow-xs transition-colors cursor-pointer"
                                      >
                                        <i className="ph ph-printer text-base text-[var(--accent)]"></i>
                                        <span>{t('Kitchen Ticket')}</span>
                                      </button>

                                      {isPaid && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setReceiptMode('receipt');
                                            setSelectedReceiptOrder(order);
                                          }}
                                          className="h-9 px-3.5 rounded-xl border border-[var(--border)] bg-surface text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)] font-semibold text-xs inline-flex items-center gap-2 shadow-xs transition-colors cursor-pointer"
                                        >
                                          <i className="ph ph-receipt text-base text-[var(--accent)]"></i>
                                          <span>{t('View Customer Receipt')}</span>
                                        </button>
                                      )}

                                      {isPaid && !isOrderRefunded(order) && order.latest_payment?.id && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setRefundReason('Customer requested refund');
                                            setRefundOrder(order);
                                          }}
                                          className="h-9 px-3.5 rounded-xl border border-purple-500/40 bg-purple-500/10 text-purple-300 font-semibold text-xs inline-flex items-center gap-2 hover:bg-purple-500/20 transition-colors cursor-pointer"
                                        >
                                          <i className="ph ph-arrow-u-up-left text-base"></i>
                                          <span>{t('Refund Payment')}</span>
                                        </button>
                                      )}

                                      {hasReceipt && (
                                        <button
                                          type="button"
                                          onClick={() => setViewingReceipt({ order, url: receiptUrl, type: receiptType })}
                                          className="h-9 px-3.5 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]/30 font-bold text-xs inline-flex items-center gap-2 hover:brightness-110 transition-all cursor-pointer shadow-xs"
                                        >
                                          <i className={`ph ${receiptType === 'pdf' ? 'ph-file-pdf' : 'ph-image'} text-base`}></i>
                                          <span>{receiptType === 'pdf' ? t('Inspect PDF Document') : t('Inspect Image')}</span>
                                        </button>
                                      )}

                                      <button
                                        type="button"
                                        onClick={() => toggleRowExpanded(order.id)}
                                        className="h-9 px-3 rounded-xl border border-[var(--border)] bg-surface-3 hover:bg-surface text-[var(--muted)] hover:text-[var(--text)] font-semibold text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                                      >
                                        <i className="ph ph-caret-up text-sm"></i>
                                        <span>{t('Collapse')}</span>
                                      </button>
                                    </div>
                                  </div>
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* MENU TAB */}
        {activeTab === 'menu' && (
          <div className="animate-fade-in space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-[var(--border)]">
              <div>
                <h2 className="font-display text-[26px] text-[var(--text)]">{t('Menu Management')}</h2>
                <p className="text-[13px] text-[var(--muted)] mt-0.5">
                  {t('Add, edit, change prices, photos, and availability of all items.', 'ሁሉንም የምርት ዝርዝሮች፣ ዋጋዎች፣ ፎቶዎች እና መገኘታቸውን ያስተዳድሩ።')}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowCategoryManager((prev) => !prev)}
                  className={`h-10 px-4 rounded-[12px] border font-bold text-[13px] flex items-center justify-center gap-2 transition-all cursor-pointer ${
                    showCategoryManager
                      ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]'
                      : 'bg-surface border-[var(--border)] text-[var(--text)] hover:border-[var(--accent)]'
                  }`}
                >
                  <i className="ph ph-folders text-lg"></i>
                  <span>{t('Manage Categories')} ({categories.length})</span>
                </button>
                <button
                  onClick={handleOpenAddItem}
                  className="h-10 px-5 rounded-[12px] bg-[var(--accent)] text-[var(--accent-contrast)] font-bold text-[13.5px] flex items-center justify-center gap-2 hover:brightness-110 transition-all shadow-sm shrink-0"
                >
                  <i className="ph ph-plus-circle text-lg"></i>
                  <span>{t('Add Menu Item')}</span>
                </button>
              </div>
            </div>

            {/* FR-M1: Category Management Panel */}
            {showCategoryManager && (
              <div className="bg-surface-2 border border-[var(--border)] rounded-[18px] p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--border)]">
                  <div>
                    <h3 className="font-display text-[18px] text-[var(--text)]">{t('Menu Categories')}</h3>
                    <p className="text-[12px] text-[var(--muted)]">
                      {t('Add, rename, reorder, or hide categories shown on the customer menu.')}
                    </p>
                  </div>
                  {editingCategory && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingCategory(null);
                        setCategoryForm({ name: '', icon: 'local_cafe', display_order: '0', is_active: true });
                      }}
                      className="text-xs font-semibold text-[var(--muted)] hover:text-[var(--accent)] cursor-pointer"
                    >
                      {t('Cancel Edit')}
                    </button>
                  )}
                </div>

                <form onSubmit={handleSaveCategory} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                  <div className="sm:col-span-5">
                    <label className="block text-[11px] font-bold uppercase text-[var(--muted)] mb-1">
                      {t('Category Name')} *
                    </label>
                    <input
                      type="text"
                      required
                      value={categoryForm.name}
                      onChange={(e) => setCategoryForm({ ...categoryForm, name: e.target.value })}
                      placeholder={t('e.g. Traditional Coffee, Fresh Juices')}
                      className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-sm focus:border-[var(--accent)] focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-bold uppercase text-[var(--muted)] mb-1">
                      {t('Icon')}
                    </label>
                    <select
                      value={categoryForm.icon}
                      onChange={(e) => setCategoryForm({ ...categoryForm, icon: e.target.value })}
                      className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-sm focus:border-[var(--accent)] focus:outline-none"
                    >
                      <option value="local_cafe">local_cafe (Coffee)</option>
                      <option value="coffee">coffee (Espresso)</option>
                      <option value="emoji_food_beverage">emoji_food_beverage (Tea / Drinks)</option>
                      <option value="lunch_dining">lunch_dining (Burgers / Fast Food)</option>
                      <option value="local_pizza">local_pizza (Pizza)</option>
                      <option value="bakery_dining">bakery_dining (Pastry)</option>
                      <option value="restaurant_menu">restaurant_menu (General Food)</option>
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-bold uppercase text-[var(--muted)] mb-1">
                      {t('Order')}
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={categoryForm.display_order}
                      onChange={(e) => setCategoryForm({ ...categoryForm, display_order: e.target.value })}
                      className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-sm font-mono focus:border-[var(--accent)] focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <button
                      type="submit"
                      disabled={isSavingCategory}
                      className="w-full h-10 px-4 rounded-[10px] bg-[var(--accent)] text-[var(--accent-contrast)] font-bold text-xs uppercase tracking-wider hover:brightness-110 disabled:opacity-50 cursor-pointer"
                    >
                      {isSavingCategory ? t('Saving...') : editingCategory ? t('Update') : t('Add')}
                    </button>
                  </div>
                </form>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {categories.map((cat) => {
                    const count = menuItems.filter(
                      (i) => i.category_slug === cat.slug || i.category?.id === cat.id
                    ).length;
                    const isActiveCat = cat.is_active ?? true;
                    return (
                      <div
                        key={cat.id}
                        className={`p-3 rounded-xl bg-surface border flex items-center justify-between gap-2 ${
                          isActiveCat ? 'border-[var(--border)]' : 'border-dashed border-[var(--border)] opacity-60'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="material-symbols-outlined text-base text-[var(--accent)]">
                              {cat.icon || 'local_cafe'}
                            </span>
                            <p className="font-semibold text-sm text-[var(--text)] truncate">{tCategory(cat.name)}</p>
                          </div>
                          <p className="text-[11px] text-[var(--muted)] font-mono mt-0.5">
                            #{cat.display_order ?? 0} · {count} {t('items')} · {isActiveCat ? t('Active') : t('Hidden')}
                          </p>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleToggleCategoryActive(cat)}
                            title={isActiveCat ? t('Hide Category') : t('Show Category')}
                            className="w-7 h-7 rounded-lg border border-[var(--border)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)] flex items-center justify-center cursor-pointer"
                          >
                            <i className={`ph ${isActiveCat ? 'ph-eye' : 'ph-eye-slash'} text-xs`}></i>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingCategory(cat);
                              setCategoryForm({
                                name: cat.name,
                                icon: cat.icon || 'local_cafe',
                                display_order: String(cat.display_order ?? 0),
                                is_active: isActiveCat,
                              });
                            }}
                            title={t('Edit Category')}
                            className="w-7 h-7 rounded-lg border border-[var(--border)] text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)] flex items-center justify-center cursor-pointer"
                          >
                            <i className="ph ph-pencil-simple text-xs"></i>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteCategory(cat)}
                            title={t('Delete Category')}
                            className="w-7 h-7 rounded-lg border border-red-500/30 text-red-500 hover:bg-red-500/10 flex items-center justify-center cursor-pointer"
                          >
                            <i className="ph ph-trash text-xs"></i>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Filter & Search Bar */}
            <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
              <div className="relative flex-1 max-w-md">
                <i className="ph ph-magnifying-glass absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--muted)] text-lg"></i>
                <input
                  type="text"
                  value={menuSearch}
                  onChange={(e) => setMenuSearch(e.target.value)}
                  placeholder={t('Search menu...')}
                  className="w-full h-10 pl-10 pr-4 rounded-[12px] bg-surface-2 border border-[var(--border)] text-[var(--text)] text-[14px] placeholder-[var(--muted)] focus:border-[var(--accent)] focus:outline-none transition-colors"
                />
                {menuSearch && (
                  <button
                    onClick={() => setMenuSearch('')}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--text)]"
                  >
                    <i className="ph ph-x text-sm"></i>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <span className="text-[12px] text-[var(--muted)] shrink-0 hidden md:inline">{t('Category')}:</span>
                <select
                  value={menuCategoryFilter}
                  onChange={(e) => setMenuCategoryFilter(e.target.value)}
                  className="h-10 px-3 rounded-[12px] bg-surface-2 border border-[var(--border)] text-[var(--text)] text-[13.5px] focus:border-[var(--accent)] focus:outline-none"
                >
                  <option value="ALL">{t('All Categories')}</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.slug}>
                      {tCategory(c.name)}
                    </option>
                  ))}
                </select>
                <span className="text-[12px] font-mono text-[var(--muted)] bg-surface px-2.5 py-1.5 rounded-lg border border-[var(--border)] shrink-0">
                  {menuItems.filter(item => {
                    const matchesCategory = menuCategoryFilter === 'ALL' || item.category_slug === menuCategoryFilter || (item.category && typeof item.category === 'object' && item.category.slug === menuCategoryFilter);
                    const matchesSearch = !menuSearch || item.name.toLowerCase().includes(menuSearch.toLowerCase()) || (item.description && item.description.toLowerCase().includes(menuSearch.toLowerCase()));
                    return matchesCategory && matchesSearch;
                  }).length} {t('Items')}
                </span>
              </div>
            </div>

            {/* Menu Items Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5 md:gap-5">
              {menuItems
                .filter(item => {
                  const matchesCategory = menuCategoryFilter === 'ALL' || item.category_slug === menuCategoryFilter || (item.category && typeof item.category === 'object' && item.category.slug === menuCategoryFilter);
                  const matchesSearch = !menuSearch || item.name.toLowerCase().includes(menuSearch.toLowerCase()) || (item.description && item.description.toLowerCase().includes(menuSearch.toLowerCase()));
                  return matchesCategory && matchesSearch;
                })
                .map(item => {
                  const itemImg = item.image_display || item.image_url;
                  return (
                    <div
                      key={item.id}
                      className={`bg-surface-2 border rounded-[16px] md:rounded-[20px] overflow-hidden flex flex-row md:flex-col justify-between transition-all hover:shadow-md ${
                        item.is_available ? 'border-[var(--border)]' : 'border-red-300 dark:border-red-900/50 opacity-90'
                      }`}
                    >
                      {/* Image: Clear thumbnail on mobile (< md), prominent visual header on desktop (md+) */}
                      <div className="relative w-24 h-24 md:w-full md:h-44 md:aspect-[16/10] bg-[var(--surface)] overflow-hidden shrink-0 flex items-center justify-center m-2.5 md:m-0 rounded-[14px] md:rounded-none">
                        {itemImg ? (
                          <img
                            src={itemImg}
                            alt={item.name}
                            onError={(e) => {
                              (e.currentTarget as HTMLImageElement).src = 'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?w=800';
                            }}
                            className="w-full h-full object-cover transition-transform duration-300 hover:scale-105"
                          />
                        ) : (
                          <div className="w-full h-full flex flex-col items-center justify-center text-[var(--muted)]/50 bg-[var(--accent-soft)]/20">
                            <i className="ph ph-coffee text-2xl md:text-4xl mb-0.5 md:mb-1"></i>
                            <span className="text-[9px] md:text-[11px] font-mono">No Image</span>
                          </div>
                        )}
                        {/* Desktop badges */}
                        <div className="absolute top-2.5 left-2.5 hidden md:flex flex-wrap gap-1.5">
                          <span className="px-2 py-0.5 rounded-full text-[10.5px] font-bold tracking-wide uppercase bg-black/60 text-white backdrop-blur-sm">
                            {tCategory(item.category_name || (item.category && typeof item.category === 'object' ? item.category.name : ''))}
                          </span>
                          {item.is_signature && (
                            <span className="px-2 py-0.5 rounded-full text-[10.5px] font-bold tracking-wide uppercase bg-amber-500/90 text-white backdrop-blur-sm flex items-center gap-1">
                              <i className="ph ph-star text-[9px]"></i> {t('Signature Item')}
                            </span>
                          )}
                        </div>
                        <div className="absolute top-2.5 right-2.5 hidden md:block">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10.5px] font-bold tracking-wide uppercase backdrop-blur-sm ${
                              item.is_available
                                ? 'bg-emerald-600/90 text-white'
                                : 'bg-red-600/90 text-white'
                            }`}
                          >
                            {item.is_available ? t('Available') : t('Sold Out')}
                          </span>
                        </div>
                        {/* Mobile signature star badge */}
                        {item.is_signature && (
                          <div className="absolute top-1 left-1 md:hidden bg-amber-500 text-white rounded-full p-1 shadow-sm">
                            <i className="ph ph-star text-[9px]"></i>
                          </div>
                        )}
                      </div>

                      {/* Content */}
                      <div className="p-2.5 md:p-4 flex-1 min-w-0 flex flex-col justify-between">
                        <div>
                          {/* Mobile Category & Status */}
                          <div className="flex items-center justify-between gap-1.5 md:hidden mb-1">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--muted)] truncate">
                              {tCategory(item.category_name || (item.category && typeof item.category === 'object' ? item.category.name : ''))}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[9.5px] font-bold uppercase shrink-0 ${
                                item.is_available
                                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                                  : 'bg-red-500/15 text-red-600 dark:text-red-400'
                              }`}
                            >
                              {item.is_available ? t('Available') : t('Sold Out')}
                            </span>
                          </div>

                          <div className="flex items-start justify-between gap-2 mb-1">
                            <h4 className="font-display text-[15px] md:text-[18px] text-[var(--text)] leading-snug line-clamp-2">
                              {tItem(item.name)}
                            </h4>
                            <span className="text-[14px] md:text-[16px] text-[var(--accent)] font-bold shrink-0 font-mono">
                              {Number(item.price ?? item.base_price_etb ?? 0).toFixed(2)} {birr}
                            </span>
                          </div>

                          {item.description && (
                            <p className="text-[12px] md:text-[12.5px] text-[var(--muted)] line-clamp-1 md:line-clamp-2 leading-relaxed mb-2 md:mb-3">
                              {tItemDescription(item.description)}
                            </p>
                          )}
                        </div>

                        {/* Actions */}
                        <div className="pt-2 md:pt-3 border-t border-[var(--border)]/60 flex items-center gap-1.5 md:gap-2 mt-auto">
                          <button
                            onClick={() => toggleMenuItemAvailability(item)}
                            className={`flex-1 h-8 md:h-9 rounded-[8px] md:rounded-[10px] text-[11px] md:text-[12px] font-bold border transition-colors ${
                              item.is_available
                                ? 'border-[var(--accent)] text-[var(--accent)] hover:bg-[var(--accent-soft)]'
                                : 'bg-red-100 border-red-300 text-red-700 hover:bg-red-200 dark:bg-red-950/40 dark:border-red-900/80 dark:text-red-400'
                            }`}
                            title={item.is_available ? 'Click to mark as Sold Out' : 'Click to mark as Available'}
                          >
                            {item.is_available ? t('Available') : t('Sold Out')}
                          </button>
                          <button
                            onClick={() => handleOpenEditItem(item)}
                            className="w-8 h-8 md:w-9 md:h-9 rounded-[8px] md:rounded-[10px] border border-[var(--border)] text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)] flex items-center justify-center transition-colors shrink-0"
                            title={t('Edit Menu Item')}
                          >
                            <i className="ph ph-pencil-simple text-[14px] md:text-[16px]"></i>
                          </button>
                          <button
                            onClick={() => setDeleteConfirmItem(item)}
                            className="w-8 h-8 md:w-9 md:h-9 rounded-[8px] md:rounded-[10px] border border-red-200 dark:border-red-900/50 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-950/50 flex items-center justify-center transition-colors shrink-0"
                            title={t('Delete Menu Item')}
                          >
                            <i className="ph ph-trash text-[14px] md:text-[16px]"></i>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
        )}

        {/* RESERVATIONS TAB */}
        {activeTab === 'reservations' && (
          <div className="animate-fade-in space-y-6">
            <h2 className="font-display text-[24px] text-[var(--text)] mb-6">{t('Table Reservations')}</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {reservations.length === 0 ? (
                <div className="col-span-full py-12 text-center text-[var(--muted)] bg-surface-2 border border-[var(--border)] rounded-[18px]">
                  {t('No table reservations found.')}
                </div>
              ) : (
                reservations.map(reservation => (
                  <div
                    key={reservation.id}
                    id={`res-${reservation.order_code || reservation.id}`}
                    className={`bg-surface-2 rounded-[18px] p-5 flex flex-col justify-between transition-all duration-500 ${
                      highlightRes && (highlightRes === reservation.order_code || highlightRes === String(reservation.id))
                        ? 'border-2 border-[var(--accent)] ring-4 ring-[var(--accent)]/30 shadow-2xl scale-[1.01]'
                        : 'border border-[var(--border)]'
                    }`}
                  >
                    <div>
                      <div className="flex justify-between items-start mb-3">
                        <div>
                          <span className="text-[20px] font-display font-bold text-[var(--text)]">{reservation.name}</span>
                          <span className="block text-[11px] font-mono text-[var(--muted)] mt-0.5 tracking-wide">{reservation.order_code || `#${reservation.id}`}</span>
                          <span className="block text-[12px] text-[var(--muted)] mt-1">
                            {t('Booked on')} {new Date(reservation.created_at).toLocaleDateString(locale, {
                              month: 'short',
                              day: 'numeric',
                              year: 'numeric',
                            })}
                          </span>
                        </div>
                        <span className={`px-2 py-1 rounded text-[11px] font-bold uppercase ${
                          reservation.status === 'PENDING' ? 'bg-amber-100 text-amber-800 border border-amber-300 dark:bg-yellow-900/50 dark:text-yellow-400 dark:border-yellow-800' :
                          reservation.status === 'CONFIRMED' ? 'bg-blue-100 text-blue-800 border border-blue-300 dark:bg-blue-900/50 dark:text-blue-400 dark:border-blue-800' :
                          reservation.status === 'COMPLETED' ? 'bg-green-100 text-green-800 border border-green-300 dark:bg-green-900/50 dark:text-green-400 dark:border-green-800' :
                          'bg-surface text-[var(--muted)] border border-[var(--border)]'
                        }`}>
                          {t(reservation.status)}
                        </span>
                      </div>
                      
                      <div className="text-[14px] text-[var(--muted)] mb-4 space-y-1.5">
                        <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-2">
                          <p>
                            <strong className="text-[var(--text)]">{t('Date & Time:')}</strong>{' '}
                            <span className="font-semibold text-[var(--text)]">
                              {formatDateTimeForLanguage(reservation.date_time, language, {
                                includeWeekday: true,
                                includeYear: true,
                              })}
                            </span>
                          </p>
                        </div>
                        <p><strong className="text-[var(--text)]">{t('Party Size:')}</strong> {reservation.party_size} {t('people')}</p>
                        <p><strong className="text-[var(--text)]">{t('Phone:')}</strong> {reservation.contact_phone ? <a href={`tel:${reservation.contact_phone}`} className="text-[var(--accent)] underline font-semibold ml-1">{reservation.contact_phone}</a> : t('N/A')}</p>
                      </div>
                    </div>

                    <div className="flex flex-col gap-2 mt-auto">
                      {reservation.status === 'PENDING' && (
                        <div className="flex gap-2">
                          <button onClick={() => handleUpdateReservationStatus(reservation.id, 'CONFIRMED')} className="flex-1 h-10 rounded-[12px] bg-[var(--accent-soft)] text-[var(--accent)] font-bold text-[13px] hover:brightness-110">{t('Confirm')}</button>
                          <button onClick={() => handleUpdateReservationStatus(reservation.id, 'CANCELLED')} className="flex-1 h-10 rounded-[12px] border border-red-300 text-red-700 hover:bg-red-100 dark:border-red-900 dark:text-red-400 font-bold text-[13px] dark:hover:bg-red-950">{t('Cancel')}</button>
                        </div>
                      )}
                      {reservation.status === 'CONFIRMED' && (
                        <button onClick={() => handleUpdateReservationStatus(reservation.id, 'COMPLETED')} className="w-full h-10 rounded-[12px] bg-green-100 border border-green-300 text-green-800 hover:bg-green-200 dark:bg-green-900/40 dark:border-green-800 dark:text-green-300 font-bold text-[13px] dark:hover:bg-green-900/60">{t('Mark Completed')}</button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* CUSTOMERS TAB (FR-D13) */}
        {activeTab === 'customers' && (
          <div className="animate-fade-in space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="font-display text-[24px] text-[var(--text)]">{t('Customer Directory', 'የደንበኞች ዝርዝር')}</h2>
                <p className="text-[13px] text-[var(--muted)] mt-0.5">
                  {t('Search registered customers, check loyalty points, and inspect per-customer order history.')}
                </p>
              </div>
              <div className="flex items-center gap-2 w-full sm:w-auto">
                <div className="relative flex-1 sm:w-64">
                  <i className="ph ph-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)]"></i>
                  <input
                    type="text"
                    value={customerSearch}
                    onChange={(e) => setCustomerSearch(e.target.value)}
                    placeholder={t('Search name, email, or phone...')}
                    className="w-full h-10 pl-9 pr-3 rounded-[12px] bg-surface-2 border border-[var(--border)] text-[13.5px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void fetchCustomers(customerSearch)}
                  className="h-10 px-4 rounded-[12px] border border-[var(--border)] bg-surface-2 text-[var(--text)] text-[13px] font-semibold hover:border-[var(--accent)] cursor-pointer"
                >
                  {t('Refresh')}
                </button>
              </div>
            </div>

            {isLoadingCustomers ? (
              <div className="py-12 text-center text-[var(--muted)] text-sm">{t('Loading customers...')}</div>
            ) : customersList.length === 0 ? (
              <div className="py-12 text-center bg-surface-2 border border-[var(--border)] rounded-[18px] text-[var(--muted)] text-sm">
                {t('No customers matched your search.')}
              </div>
            ) : (
              <div className="bg-surface-2 border border-[var(--border)] rounded-[18px] overflow-x-auto">
                <table className="w-full text-left text-[13px] border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--border)] text-[var(--muted)] text-[11px] uppercase tracking-wider">
                      <th className="py-3 px-4">{t('Customer')}</th>
                      <th className="py-3 px-4">{t('Contact')}</th>
                      <th className="py-3 px-4">{t('Orders')}</th>
                      <th className="py-3 px-4">{t('Total Spent')}</th>
                      <th className="py-3 px-4">{t('Loyalty Pts')}</th>
                      <th className="py-3 px-4 text-right">{t('History')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]/60">
                    {customersList.map((c) => {
                      const fullName = `${c.first_name || ''} ${c.last_name || ''}`.trim() || c.username;
                      return (
                        <tr key={c.id} className="hover:bg-surface/40">
                          <td className="py-3 px-4">
                            <p className="font-semibold text-[var(--text)]">{fullName}</p>
                            <p className="text-[11px] text-[var(--muted)] font-mono">@{c.username}</p>
                          </td>
                          <td className="py-3 px-4">
                            <p className="text-[var(--text)] text-[12px]">{c.email || '—'}</p>
                            <p className="text-[var(--muted)] text-[11.5px] font-mono">{c.phone || '—'}</p>
                          </td>
                          <td className="py-3 px-4 font-mono">
                            {c.orders_count} ({c.paid_orders_count} {t('paid')})
                          </td>
                          <td className="py-3 px-4 font-mono font-bold text-[var(--accent)]">
                            {Number(c.total_spent_etb || 0).toFixed(2)} {birr}
                          </td>
                          <td className="py-3 px-4">
                            <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-400 text-[11.5px] font-bold">
                              {c.loyalty_points} pts
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right">
                            <button
                              type="button"
                              onClick={() => void handleOpenCustomerHistory(c)}
                              className="h-8 px-3 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent)] text-[var(--accent)] text-xs font-bold hover:bg-[var(--accent)] hover:text-[var(--accent-contrast)] transition-colors cursor-pointer"
                            >
                              {t('View Orders')}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* REPORTS TAB */}
        {activeTab === 'reports' && (
          <div className="animate-fade-in space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="font-display text-[26px] text-[var(--text)] leading-tight">{t('Reports & Analytics')}</h2>
                <p className="text-[var(--muted)] text-[14px]">
                  {t('Comprehensive sales summaries, top sellers, peak hours, and order breakdowns.')}
                </p>
              </div>

              {/* Action Buttons: Filter & CSV */}
              <div className="flex flex-wrap items-center gap-3">
                {/* Range Selector */}
                <div className="flex items-center bg-surface-2 border border-[var(--border)] rounded-[12px] p-1 text-[13px]">
                  {(['7d', '30d', '90d', 'all'] as const).map(rng => (
                    <button
                      key={rng}
                      onClick={() => setReportRange(rng)}
                      className={`px-3 py-1.5 rounded-[8px] font-semibold transition-colors cursor-pointer ${
                        reportRange === rng ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {rng === 'all' ? t('All Time') : rng === '7d' ? t('Last 7 Days') : rng === '30d' ? t('Last 30 Days') : t('Last 90 Days')}
                    </button>
                  ))}
                </div>

                {/* Order Type Filter */}
                <select
                  value={reportOrderType}
                  onChange={(e) => setReportOrderType(e.target.value)}
                  className="bg-surface-2 border border-[var(--border)] rounded-[12px] px-3 py-2 text-[13.5px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                >
                  <option value="ALL">{t('All Types')}</option>
                  <option value="DELIVERY">{t('Delivery')}</option>
                  <option value="PICKUP">{t('Store Pickup')}</option>
                  <option value="DINE_IN">{t('Dine-In / Reserved Table')}</option>
                </select>

                {/* CSV Export Button */}
                <button
                  onClick={handleExportCsv}
                  className="h-10 px-4 rounded-[12px] bg-[var(--accent-soft)] border border-[var(--accent)] text-[var(--accent)] font-bold text-[13.5px] hover:brightness-110 flex items-center gap-2 transition-all shadow-sm"
                >
                  <i className="ph ph-download-simple text-lg"></i>
                  {t('Export CSV')}
                </button>
              </div>
            </div>

            {isLoadingReport ? (
              <div className="py-20 flex flex-col items-center justify-center text-[var(--muted)]">
                <div className="w-8 h-8 border-2 border-[var(--accent)] border-t-transparent rounded-full animate-spin mb-3" />
                <span>{t('Compiling report data…')}</span>
              </div>
            ) : !reportData ? (
              <div className="py-12 text-center text-[var(--muted)] bg-surface-2 border border-[var(--border)] rounded-[18px]">
                {t('No report data available.')}
              </div>
            ) : (
              <div className="space-y-6">
                {/* Summary KPI Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="bg-surface-2 border border-[var(--border)] rounded-[16px] p-5">
                    <span className="text-[13px] text-[var(--muted)] uppercase tracking-wider">{t('Total Revenue')}</span>
                    <div className="mt-2 text-[26px] font-display font-bold text-[var(--accent)]">
                      {reportData.summary.revenue.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {birr}
                    </div>
                    <span className="text-[12px] text-[var(--muted)] mt-1 block">
                      {reportData.summary.completed_orders} {t('completed')} / {reportData.summary.orders} {t('orders')}
                    </span>
                  </div>

                  <div className="bg-surface-2 border border-[var(--border)] rounded-[16px] p-5">
                    <span className="text-[13px] text-[var(--muted)] uppercase tracking-wider">{t('Total Orders')}</span>
                    <div className="mt-2 text-[26px] font-display font-bold text-[var(--text)]">
                      {reportData.summary.orders}
                    </div>
                    <span className="text-[12px] text-emerald-600 dark:text-emerald-400 mt-1 block">
                      {reportData.summary.completed_orders} {t('served to customers')}
                    </span>
                  </div>

                  <div className="bg-surface-2 border border-[var(--border)] rounded-[16px] p-5">
                    <span className="text-[13px] text-[var(--muted)] uppercase tracking-wider">{t('Average Order Value')}</span>
                    <div className="mt-2 text-[26px] font-display font-bold text-[var(--text)]">
                      {reportData.summary.average_order_value.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {birr}
                    </div>
                    <span className="text-[12px] text-[var(--muted)] mt-1 block">
                      {t('Per paid checkout')}
                    </span>
                  </div>

                  <div className="bg-surface-2 border border-[var(--border)] rounded-[16px] p-5">
                    <span className="text-[13px] text-[var(--muted)] uppercase tracking-wider">{t('Delivery Fees')}</span>
                    <div className="mt-2 text-[26px] font-display font-bold text-[var(--text)]">
                      {reportData.summary.delivery_fees.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {birr}
                    </div>
                    <span className="text-[12px] text-[var(--muted)] mt-1 block">
                      {t('Collected from zone deliveries')}
                    </span>
                  </div>
                </div>

                {/* Unpaid & Expired Metrics Bar */}
                <div className="bg-surface-2 border border-[var(--border)] rounded-[16px] p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
                  <div className="flex items-center gap-2">
                    <i className="ph ph-warning-circle text-amber-500 text-lg"></i>
                    <span className="text-[var(--muted)]">
                      <strong className="text-[var(--text)]">{t('Awaiting Payment:')}</strong> {reportData.unpaid.awaiting_payment} {t('orders')} ({reportData.unpaid.awaiting_payment_value.toFixed(2)} {birr})
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <i className="ph ph-clock-countdown text-red-500 text-lg"></i>
                    <span className="text-[var(--muted)]">
                      <strong className="text-[var(--text)]">{t('Expired Orders (30d):')}</strong> {reportData.unpaid.expired_last_30_days} {t('unpaid orders expired')}
                    </span>
                  </div>
                </div>

                {/* Two Column Layout: Top Items & Order Type Split */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  {/* Top Items */}
                  <div className="bg-surface-2 border border-[var(--border)] rounded-[18px] p-6">
                    <div className="flex items-center justify-between mb-4">
                      <h3 className="font-display text-[20px] text-[var(--text)] flex items-center gap-2">
                        <i className="ph ph-trophy text-[var(--accent)]"></i>
                        {t('Top Selling Items')}
                      </h3>
                      <span className="text-xs text-[var(--muted)]">{t('Ranked by revenue')}</span>
                    </div>
                    {reportData.top_items.length === 0 ? (
                      <p className="text-sm text-[var(--muted)] py-8 text-center">{t('No item sales in this period.')}</p>
                    ) : (
                      <div className="divide-y divide-[var(--border)]">
                        {reportData.top_items.map((item, idx) => (
                          <div key={idx} className="py-3 flex items-center justify-between gap-3 text-sm">
                            <div className="flex items-center gap-3">
                              <span className="w-6 text-center font-bold text-[var(--accent)] text-xs">#{idx + 1}</span>
                              <div>
                                <p className="font-semibold text-[var(--text)]">{tItem(item.item_name)}</p>
                                <p className="text-xs text-[var(--muted)]">
                                  {item.quantity} {t('sold')} • {item.orders} {t('orders')}
                                </p>
                              </div>
                            </div>
                            <span className="font-bold text-[var(--accent)]">
                              {item.revenue.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {birr}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Order Type Distribution */}
                  <div className="bg-surface-2 border border-[var(--border)] rounded-[18px] p-6 flex flex-col justify-between">
                    <div>
                      <div className="flex items-center justify-between mb-4">
                        <h3 className="font-display text-[20px] text-[var(--text)] flex items-center gap-2">
                          <i className="ph ph-chart-pie text-[var(--accent)]"></i>
                          {t('Order Type Split')}
                        </h3>
                        <span className="text-xs text-[var(--muted)]">{t('Volume & share')}</span>
                      </div>
                      <div className="space-y-4">
                        {reportData.order_types.map((ot) => (
                          <div key={ot.order_type} className="space-y-1">
                            <div className="flex justify-between text-sm">
                              <span className="font-semibold text-[var(--text)]">{formatOrderType(ot.order_type, t)}</span>
                              <span className="text-[var(--muted)]">
                                {ot.orders} {t('orders')} ({(ot.share * 100).toFixed(1)}%) • {ot.revenue.toFixed(2)} {birr}
                              </span>
                            </div>
                            <div className="w-full bg-surface border border-[var(--border)] h-2 rounded-full overflow-hidden">
                              <div
                                className="bg-[var(--accent)] h-full rounded-full transition-all duration-500"
                                style={{ width: `${Math.min(100, Math.max(0, ot.share * 100))}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Busiest Peak Hour Highlight */}
                    <div className="mt-6 pt-4 border-t border-[var(--border)] flex items-center justify-between">
                      <span className="text-sm text-[var(--muted)] flex items-center gap-2">
                        <i className="ph ph-clock text-amber-500 text-base"></i>
                        {t('Busiest Hour:')}
                      </span>
                      <span className="text-base font-bold text-amber-600 dark:text-amber-300">
                        {reportData.peak_hours.busiest_hour !== null
                          ? `${String(reportData.peak_hours.busiest_hour).padStart(2, '0')}:00 - ${String(
                              (reportData.peak_hours.busiest_hour + 1) % 24
                            ).padStart(2, '0')}:00`
                          : t('N/A')}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Peak Hours Hourly Chart */}
                <div className="bg-surface-2 border border-[var(--border)] rounded-[18px] p-6">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="font-display text-[20px] text-[var(--text)] flex items-center gap-2">
                      <i className="ph ph-sun-horizon text-[var(--accent)]"></i>
                      {t('Peak Hours')} (24h)
                    </h3>
                    <span className="text-xs text-[var(--muted)]">{t('Order frequency across hours')}</span>
                  </div>
                  <div className="grid grid-cols-12 md:grid-cols-24 gap-1 items-end h-32 pt-4">
                    {reportData.peak_hours.hours.map((h) => {
                      const maxOrders = Math.max(
                        1,
                        ...reportData.peak_hours.hours.map((x) => x.orders)
                      );
                      const heightPercent = Math.max(4, (h.orders / maxOrders) * 100);
                      const isBusiest = reportData.peak_hours.busiest_hour === h.hour && h.orders > 0;
                      return (
                        <div key={h.hour} className="flex flex-col items-center h-full justify-end group relative">
                          <div
                            className={`w-full rounded-t transition-all ${
                              isBusiest
                                ? 'bg-amber-400'
                                : h.orders > 0
                                ? 'bg-[var(--accent)] hover:brightness-110'
                                : 'bg-surface border border-[var(--border)]'
                            }`}
                            style={{ height: `${heightPercent}%` }}
                            title={`${h.hour}:00 - ${h.orders} orders (${h.revenue.toFixed(2)} ${birr})`}
                          />
                          <span className="text-[10px] text-[var(--muted)] mt-1 hidden md:block">
                            {h.hour % 3 === 0 ? h.hour : ''}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Daily Breakdown */}
                <div className="bg-surface-2 border border-[var(--border)] rounded-[18px] p-6">
                  <h3 className="font-display text-[20px] text-[var(--text)] mb-4 flex items-center gap-2">
                    <i className="ph ph-calendar text-[var(--accent)]"></i>
                    {t('Daily Sales Breakdown')}
                  </h3>
                  <div className="max-h-72 overflow-y-auto space-y-2 pr-2">
                    {reportData.summary.daily.slice().reverse().map((d) => (
                      <div
                        key={d.day}
                        className="flex items-center justify-between p-3 rounded-[12px] bg-surface border border-[var(--border)]/50 text-sm"
                      >
                        <span className="font-semibold text-[var(--text)]">{d.day}</span>
                        <div className="flex items-center gap-4">
                          <span className="text-xs text-[var(--muted)]">{d.orders} {t('orders')}</span>
                          <span className="font-bold text-[var(--accent)]">
                            {d.revenue.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {birr}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* §14 Staff Shift & Activity Summary */}
                <div className="bg-surface-2 border border-[var(--border)] rounded-[18px] p-6">
                  <h3 className="font-display text-[20px] text-[var(--text)] mb-4 flex items-center gap-2">
                    <i className="ph ph-identification-badge text-[var(--accent)]"></i>
                    {t('Staff Shift & Activity Summary')}
                  </h3>
                  {staffShifts.length === 0 ? (
                    <p className="text-sm text-[var(--muted)]">{t('No staff shift activity recorded for this range.')}</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-[13px] border-collapse">
                        <thead>
                          <tr className="border-b border-[var(--border)] text-[var(--muted)] text-[11px] uppercase">
                            <th className="py-2.5 px-3">{t('Staff')}</th>
                            <th className="py-2.5 px-3">{t('Role')}</th>
                            <th className="py-2.5 px-3">{t('Orders Handled')}</th>
                            <th className="py-2.5 px-3">{t('Payments Approved')}</th>
                            <th className="py-2.5 px-3">{t('Refunds')}</th>
                            <th className="py-2.5 px-3">{t('Last Activity')}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border)]/50">
                          {staffShifts.map((s) => (
                            <tr key={s.id}>
                              <td className="py-2.5 px-3 font-semibold text-[var(--text)]">
                                {s.full_name} <span className="text-xs text-[var(--muted)]">(@{s.username})</span>
                              </td>
                              <td className="py-2.5 px-3">{s.role}</td>
                              <td className="py-2.5 px-3 font-mono">{s.orders_handled_count}</td>
                              <td className="py-2.5 px-3 font-mono">{s.payments_approved_count}</td>
                              <td className="py-2.5 px-3 font-mono">{s.refunds_processed_count}</td>
                              <td className="py-2.5 px-3 text-xs text-[var(--muted)]">
                                {s.last_activity_at ? formatDateTimeForLanguage(s.last_activity_at, language) : '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* §10: Admin System Health Diagnostics */}
                <div className="bg-surface-2 border border-[var(--border)] rounded-[18px] p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="font-display text-[20px] text-[var(--text)] flex items-center gap-2">
                        <i className="ph ph-heartbeat text-[var(--accent)]"></i>
                        {t('System Health & Webhook Diagnostics')}
                      </h3>
                      <p className="text-[12.5px] text-[var(--muted)] mt-0.5">
                        {t('Database, Redis cache, failed payments, webhook errors, and stuck orders (last 24h).')}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {systemHealth && (
                        <span
                          className={`px-3 py-1 rounded-full text-[11px] font-bold uppercase ${
                            systemHealth.status === 'healthy'
                              ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/40'
                              : systemHealth.status === 'degraded'
                              ? 'bg-amber-500/15 text-amber-400 border border-amber-500/40'
                              : 'bg-red-500/15 text-red-400 border border-red-500/40'
                          }`}
                        >
                          {systemHealth.status}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => void fetchSystemHealth()}
                        disabled={isLoadingSystemHealth}
                        className="h-9 px-3 rounded-[10px] border border-[var(--border)] text-xs font-semibold text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                      >
                        {isLoadingSystemHealth ? t('Checking...') : t('Refresh')}
                      </button>
                    </div>
                  </div>
                  {systemHealth && (
                    <>
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                        <div className="p-3 rounded-xl bg-surface border border-[var(--border)]">
                          <p className="text-[10.5px] uppercase text-[var(--muted)] font-bold">{t('Primary DB')}</p>
                          <p className="text-sm font-mono font-bold text-emerald-400 mt-1">
                            {systemHealth.database.primary.status.toUpperCase()}
                          </p>
                        </div>
                        <div className="p-3 rounded-xl bg-surface border border-[var(--border)]">
                          <p className="text-[10.5px] uppercase text-[var(--muted)] font-bold">{t('Cache / Redis')}</p>
                          <p className="text-sm font-mono font-bold text-[var(--text)] mt-1">
                            {systemHealth.cache.status.toUpperCase()}
                          </p>
                        </div>
                        <div className="p-3 rounded-xl bg-surface border border-[var(--border)]">
                          <p className="text-[10.5px] uppercase text-[var(--muted)] font-bold">{t('Failed Pay (24h)')}</p>
                          <p className={`text-lg font-mono font-bold mt-0.5 ${systemHealth.metrics.failed_payments_24h > 0 ? 'text-red-400' : 'text-[var(--text)]'}`}>
                            {systemHealth.metrics.failed_payments_24h}
                          </p>
                        </div>
                        <div className="p-3 rounded-xl bg-surface border border-[var(--border)]">
                          <p className="text-[10.5px] uppercase text-[var(--muted)] font-bold">{t('Webhook Errors')}</p>
                          <p className={`text-lg font-mono font-bold mt-0.5 ${systemHealth.metrics.webhook_errors_24h > 0 ? 'text-amber-400' : 'text-[var(--text)]'}`}>
                            {systemHealth.metrics.webhook_errors_24h}
                          </p>
                        </div>
                        <div className="p-3 rounded-xl bg-surface border border-[var(--border)]">
                          <p className="text-[10.5px] uppercase text-[var(--muted)] font-bold">{t('Stale Pending')}</p>
                          <p className="text-lg font-mono font-bold text-[var(--text)] mt-0.5">
                            {systemHealth.metrics.stale_pending_payments}
                          </p>
                        </div>
                        <div className="p-3 rounded-xl bg-surface border border-[var(--border)]">
                          <p className="text-[10.5px] uppercase text-[var(--muted)] font-bold">{t('Stuck Orders')}</p>
                          <p className={`text-lg font-mono font-bold mt-0.5 ${systemHealth.metrics.stuck_orders_count > 0 ? 'text-amber-400' : 'text-[var(--text)]'}`}>
                            {systemHealth.metrics.stuck_orders_count}
                          </p>
                        </div>
                      </div>
                      {systemHealth.recent_payment_issues.length > 0 && (
                        <div className="overflow-x-auto max-h-56 overflow-y-auto border border-[var(--border)] rounded-xl">
                          <table className="w-full text-left text-[12px] border-collapse">
                            <thead>
                              <tr className="border-b border-[var(--border)] text-[var(--muted)] text-[10.5px] uppercase bg-surface">
                                <th className="py-2 px-3">{t('Tx Ref')}</th>
                                <th className="py-2 px-3">{t('Order')}</th>
                                <th className="py-2 px-3">{t('Method')}</th>
                                <th className="py-2 px-3">{t('Status')}</th>
                                <th className="py-2 px-3">{t('Reason')}</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[var(--border)]/50">
                              {systemHealth.recent_payment_issues.map((issue) => (
                                <tr key={issue.tx_ref}>
                                  <td className="py-2 px-3 font-mono text-[var(--text)]">{issue.tx_ref}</td>
                                  <td className="py-2 px-3 font-mono text-[var(--accent)]">{issue.order_number}</td>
                                  <td className="py-2 px-3">{issue.payment_method}</td>
                                  <td className="py-2 px-3 font-bold text-red-400">{issue.status}</td>
                                  <td className="py-2 px-3 text-[var(--muted)] truncate max-w-xs">{issue.failure_reason || '—'}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </>
                  )}
                </div>

                {/* FR-D11: Persistent Audit Log Viewer */}
                <div className="bg-surface-2 border border-[var(--border)] rounded-[18px] p-6 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h3 className="font-display text-[20px] text-[var(--text)] flex items-center gap-2">
                        <i className="ph ph-shield-check text-[var(--accent)]"></i>
                        {t('Audit Trail (Sensitive Actions)')}
                      </h3>
                      <p className="text-[12.5px] text-[var(--muted)] mt-0.5">
                        {t('Tracks price updates, payment approvals, refunds, delivery zone edits, and role changes.')}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={auditSearch}
                        onChange={(e) => setAuditSearch(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            void fetchAuditLogs(auditSearch);
      void fetchSystemHealth();
                          }
                        }}
                        placeholder={t('Filter by action, actor, or target...')}
                        className="h-9 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none w-52"
                      />
                      <button
                        type="button"
                        onClick={() => void fetchAuditLogs(auditSearch)}
                        disabled={isLoadingAuditLogs}
                        className="h-9 px-3 rounded-[10px] border border-[var(--border)] text-xs font-semibold text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                      >
                        {isLoadingAuditLogs ? t('Loading...') : t('Refresh')}
                      </button>
                    </div>
                  </div>
                  {auditLogs.length === 0 ? (
                    <p className="text-sm text-[var(--muted)]">{t('No audit events recorded yet.')}</p>
                  ) : (
                    <div className="overflow-x-auto max-h-80 overflow-y-auto">
                      <table className="w-full text-left text-[12.5px] border-collapse">
                        <thead>
                          <tr className="border-b border-[var(--border)] text-[var(--muted)] text-[11px] uppercase">
                            <th className="py-2 px-3">{t('When')}</th>
                            <th className="py-2 px-3">{t('Actor')}</th>
                            <th className="py-2 px-3">{t('Action')}</th>
                            <th className="py-2 px-3">{t('Target')}</th>
                            <th className="py-2 px-3">{t('Details')}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border)]/50">
                          {auditLogs.map((entry) => (
                            <tr key={entry.id}>
                              <td className="py-2 px-3 text-[11.5px] text-[var(--muted)] whitespace-nowrap">
                                {formatDateTimeForLanguage(entry.created_at, language, { includeYear: true })}
                              </td>
                              <td className="py-2 px-3 font-semibold text-[var(--text)] whitespace-nowrap">
                                {entry.actor_username || 'system'}
                                {entry.actor_role && (
                                  <span className="ml-1.5 text-[10px] font-mono text-[var(--muted)]">({entry.actor_role})</span>
                                )}
                              </td>
                              <td className="py-2 px-3 font-mono text-[11.5px] text-[var(--accent)] whitespace-nowrap">
                                {entry.action}
                              </td>
                              <td className="py-2 px-3 font-mono text-[11.5px] text-[var(--text)] whitespace-nowrap">
                                {entry.target_type}{entry.target_id ? ` #${entry.target_id}` : ''}
                              </td>
                              <td className="py-2 px-3 text-[11px] text-[var(--muted)] font-mono max-w-xs truncate">
                                {entry.details && Object.keys(entry.details).length > 0 ? JSON.stringify(entry.details) : '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* CAFE & BRANCHES TAB */}
        {activeTab === 'cafe' && (
          <div className="animate-fade-in space-y-8">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-[var(--border)]">
              <div>
                <h2 className="font-display text-[26px] text-[var(--text)]">{t('Cafe & Branches')}</h2>
                <p className="text-[13px] text-[var(--muted)] mt-0.5">
                  {t('Manage cafe brand identity, contact information, hours, and branch locations.', 'የካፌውን መጠሪያ፣ የመገናኛ መረጃዎችን፣ የሥራ ሰዓትና ቅርንጫፎችን ያስተዳድሩ።')}
                </p>
              </div>
              <button
                onClick={handleOpenAddBranch}
                className="h-10 px-5 rounded-[12px] bg-[var(--accent)] text-[var(--accent-contrast)] font-bold text-[13.5px] flex items-center justify-center gap-2 hover:brightness-110 transition-all shadow-sm shrink-0"
              >
                <i className="ph ph-plus-circle text-lg"></i>
                <span>{t('Add Branch')}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
              {/* BRAND SETTINGS FORM */}
              <div className="lg:col-span-5 bg-surface-2 border border-[var(--border)] rounded-[20px] p-6 shadow-sm">
                <div className="flex items-center gap-2.5 pb-4 border-b border-[var(--border)] mb-5">
                  <div className="w-8 h-8 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
                    <i className="ph ph-coffee-bean text-lg"></i>
                  </div>
                  <h3 className="font-display text-[19px] text-[var(--text)]">{t('Cafe Identity & Settings')}</h3>
                </div>

                <form onSubmit={handleSaveBrandSettings} className="space-y-4">
                  <div>
                    <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                      {t('Cafe Name')}
                    </label>
                    <input
                      type="text"
                      required
                      value={brandForm.cafe_name}
                      onChange={(e) => setBrandForm({ ...brandForm, cafe_name: e.target.value })}
                      placeholder="Buna Hub"
                      className="w-full h-11 px-4 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[14.5px] font-semibold focus:border-[var(--accent)] focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                      {t('Tagline')}
                    </label>
                    <input
                      type="text"
                      value={brandForm.tagline}
                      onChange={(e) => setBrandForm({ ...brandForm, tagline: e.target.value })}
                      placeholder="Coffee House"
                      className="w-full h-11 px-4 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[14px] focus:border-[var(--accent)] focus:outline-none"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                        {t('Primary Phone')}
                      </label>
                      <EthiopianPhoneInput
                        value={brandForm.primary_phone}
                        onChange={(val) => setBrandForm({ ...brandForm, primary_phone: val })}
                        className="h-11"
                      />
                    </div>
                    <div>
                      <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                        {t('Contact Email')}
                      </label>
                      <input
                        type="email"
                        value={brandForm.contact_email}
                        onChange={(e) => setBrandForm({ ...brandForm, contact_email: e.target.value })}
                        placeholder="selam@bunahub.et"
                        className="w-full h-11 px-4 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[14px] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                        {t('Opening Hours')}
                      </label>
                      <input
                        type="text"
                        value={brandForm.opening_hours}
                        onChange={(e) => setBrandForm({ ...brandForm, opening_hours: e.target.value })}
                        placeholder="7:00 AM – 9:00 PM"
                        className="w-full h-11 px-4 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[14px] font-mono focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                        {t('Ceremony Time')}
                      </label>
                      <input
                        type="text"
                        value={brandForm.ceremony_time}
                        onChange={(e) => setBrandForm({ ...brandForm, ceremony_time: e.target.value })}
                        placeholder="3:00 PM"
                        className="w-full h-11 px-4 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[14px] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                      {t('Cafe Description')}
                    </label>
                    <textarea
                      rows={3}
                      value={brandForm.description}
                      onChange={(e) => setBrandForm({ ...brandForm, description: e.target.value })}
                      placeholder="An Ethiopian coffee house in Piassa..."
                      className="w-full p-3.5 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[14px] leading-relaxed focus:border-[var(--accent)] focus:outline-none resize-none"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isSavingSettings}
                    className="w-full h-11 rounded-[12px] bg-[var(--accent)] text-[var(--accent-contrast)] font-bold text-[14px] flex items-center justify-center gap-2 hover:brightness-110 transition-all disabled:opacity-50"
                  >
                    {isSavingSettings ? (
                      <>
                        <i className="ph ph-spinner animate-spin"></i>
                        <span>{t('Saving...')}</span>
                      </>
                    ) : (
                      <>
                        <i className="ph ph-floppy-disk text-lg"></i>
                        <span>{t('Save Settings')}</span>
                      </>
                    )}
                  </button>
                </form>

                {/* FR-D7: Operational Settings (Default Prep Time, Tax Rate, Address) */}
                <div className="pt-6 mt-6 border-t border-[var(--border)]">
                  <div className="flex items-center gap-2.5 mb-4">
                    <div className="w-8 h-8 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
                      <i className="ph ph-sliders text-lg"></i>
                    </div>
                    <div>
                      <h4 className="font-display text-[17px] text-[var(--text)]">{t('Operational & Tax Settings')}</h4>
                      <p className="text-[11.5px] text-[var(--muted)]">
                        {t('Server-side checkout tax rate and default kitchen preparation time.')}
                      </p>
                    </div>
                  </div>
                  <form onSubmit={handleSaveOpsSettings} className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1">
                          {t('Default Prep Time (min)')}
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={240}
                          required
                          value={opsSettingsForm.default_prep_minutes}
                          onChange={(e) => setOpsSettingsForm({ ...opsSettingsForm, default_prep_minutes: e.target.value })}
                          className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-sm font-mono focus:border-[var(--accent)] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[11.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1">
                          {t('Tax / VAT Rate (%)')}
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={50}
                          step="0.01"
                          required
                          value={opsSettingsForm.tax_rate_percent}
                          onChange={(e) => setOpsSettingsForm({ ...opsSettingsForm, tax_rate_percent: e.target.value })}
                          className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-sm font-mono focus:border-[var(--accent)] focus:outline-none"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[11.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1">
                        {t('Primary Pickup Address')}
                      </label>
                      <input
                        type="text"
                        value={opsSettingsForm.address}
                        onChange={(e) => setOpsSettingsForm({ ...opsSettingsForm, address: e.target.value })}
                        className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-sm focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1">
                          {t('Min Order Subtotal')} ({birr})
                        </label>
                        <input
                          type="number"
                          min={0}
                          step="1"
                          value={opsSettingsForm.min_order_etb}
                          onChange={(e) => setOpsSettingsForm({ ...opsSettingsForm, min_order_etb: e.target.value })}
                          className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-sm font-mono focus:border-[var(--accent)] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[11.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1">
                          {t('Max Items / Order')}
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={200}
                          value={opsSettingsForm.max_items_per_order}
                          onChange={(e) => setOpsSettingsForm({ ...opsSettingsForm, max_items_per_order: e.target.value })}
                          className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-sm font-mono focus:border-[var(--accent)] focus:outline-none"
                        />
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-surface border border-[var(--border)] space-y-2.5">
                      <label className="flex items-center justify-between gap-2 text-xs font-semibold text-[var(--text)] cursor-pointer">
                        <span>{t('Allow Cash on Delivery / Pay at Cafe')}</span>
                        <input
                          type="checkbox"
                          checked={opsSettingsForm.allow_cash_on_delivery}
                          onChange={(e) => setOpsSettingsForm({ ...opsSettingsForm, allow_cash_on_delivery: e.target.checked })}
                          className="w-4 h-4 rounded text-[var(--accent)]"
                        />
                      </label>
                      <label className="flex items-center justify-between gap-2 text-xs font-semibold text-[var(--text)] cursor-pointer">
                        <span>{t('Busy Mode (add extra prep time)')}</span>
                        <input
                          type="checkbox"
                          checked={opsSettingsForm.busy_mode}
                          onChange={(e) => setOpsSettingsForm({ ...opsSettingsForm, busy_mode: e.target.checked })}
                          className="w-4 h-4 rounded text-[var(--accent)]"
                        />
                      </label>
                      {opsSettingsForm.busy_mode && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1 border-t border-[var(--border)]/60">
                          <div>
                            <label className="block text-[10.5px] font-bold uppercase text-[var(--muted)] mb-1">
                              {t('Extra Prep Buffer (min)')}
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={120}
                              value={opsSettingsForm.busy_extra_prep_minutes}
                              onChange={(e) => setOpsSettingsForm({ ...opsSettingsForm, busy_extra_prep_minutes: e.target.value })}
                              className="w-full h-9 px-2.5 rounded-lg bg-surface-2 border border-[var(--border)] text-xs font-mono text-[var(--text)]"
                            />
                          </div>
                          <label className="flex items-center gap-2 text-xs text-amber-400 font-semibold cursor-pointer self-end pb-1.5">
                            <input
                              type="checkbox"
                              checked={opsSettingsForm.busy_pause_orders}
                              onChange={(e) => setOpsSettingsForm({ ...opsSettingsForm, busy_pause_orders: e.target.checked })}
                              className="w-4 h-4 rounded text-amber-500"
                            />
                            <span>{t('Pause New Orders')}</span>
                          </label>
                        </div>
                      )}
                    </div>
                    <button
                      type="submit"
                      disabled={isSavingOpsSettings}
                      className="w-full h-10 rounded-[10px] border border-[var(--accent)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--accent-contrast)] font-bold text-xs uppercase tracking-wider transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      {isSavingOpsSettings ? t('Saving...') : t('Save Operational & Tax Settings')}
                    </button>
                  </form>
                </div>
              </div>

              {/* BRANCHES LIST */}
              <div className="lg:col-span-7 space-y-4">
                <div className="flex items-center justify-between pb-3 border-b border-[var(--border)]">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
                      <i className="ph ph-map-pin text-lg"></i>
                    </div>
                    <h3 className="font-display text-[19px] text-[var(--text)]">{t('Branches & Locations')}</h3>
                  </div>
                  <span className="text-[12px] font-mono text-[var(--muted)] bg-surface px-2.5 py-1 rounded-full border border-[var(--border)]">
                    {cafeLocations.length} {t('Locations')}
                  </span>
                </div>

                <div className="space-y-4">
                  {cafeLocations.map((loc) => (
                    <div
                      key={loc.id}
                      className={`bg-surface-2 border rounded-[18px] p-5 transition-all ${
                        loc.is_primary ? 'border-[var(--accent)] shadow-sm' : 'border-[var(--border)]'
                      }`}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h4 className="font-display text-[19px] text-[var(--text)]">{loc.name}</h4>
                          {loc.is_primary && (
                            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider bg-[var(--accent)] text-[var(--accent-contrast)]">
                              {t('Primary Location')}
                            </span>
                          )}
                          {!loc.is_active && (
                            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300 border border-red-300 dark:border-red-900">
                              Inactive
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          {!loc.is_primary && (
                            <button
                              onClick={() => handleSetPrimaryBranch(loc)}
                              className="h-8 px-3 rounded-[10px] border border-[var(--border)] text-[12px] font-bold text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors"
                            >
                              {t('Make Primary')}
                            </button>
                          )}
                          <button
                            onClick={() => handleOpenEditBranch(loc)}
                            className="w-8 h-8 rounded-[10px] border border-[var(--border)] text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)] flex items-center justify-center transition-colors"
                            title={t('Edit Branch')}
                          >
                            <i className="ph ph-pencil-simple text-sm"></i>
                          </button>
                          {cafeLocations.length > 1 && (
                            <button
                              onClick={() => setDeleteConfirmLocation(loc)}
                              className="w-8 h-8 rounded-[10px] border border-red-200 dark:border-red-900/50 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-950/50 flex items-center justify-center transition-colors"
                              title={t('Delete Branch')}
                            >
                              <i className="ph ph-trash text-sm"></i>
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[13.5px] text-[var(--muted)]">
                        <div className="flex items-center gap-2">
                          <i className="ph ph-map-pin text-[var(--accent)] text-[16px] shrink-0"></i>
                          <span>{loc.address}, {loc.city}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <i className="ph ph-clock text-[var(--accent)] text-[16px] shrink-0"></i>
                          <span className="font-mono">{formatOpeningHoursDisplay(loc.opening_hours || '7:00 AM – 9:00 PM', language)}</span>
                        </div>
                        {loc.phone && (
                          <div className="flex items-center gap-2">
                            <i className="ph ph-phone text-[var(--accent)] text-[16px] shrink-0"></i>
                            <span>{loc.phone}</span>
                          </div>
                        )}
                        {loc.email && (
                          <div className="flex items-center gap-2">
                            <i className="ph ph-envelope text-[var(--accent)] text-[16px] shrink-0"></i>
                            <span>{loc.email}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* EVENTS, ADS & DISCOUNTS */}
            <div className="bg-surface-2 border border-[var(--border)] rounded-[20px] p-6 shadow-sm space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[var(--border)]">
                <div>
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
                      <i className="ph ph-megaphone text-lg"></i>
                    </div>
                    <h3 className="font-display text-[20px] text-[var(--text)]">
                      {t('Events, Ads & Discounts', 'ዝግጅቶች፣ ማስታወቂያዎች እና ቅናሾች')}
                    </h3>
                  </div>
                  <p className="text-[13px] text-[var(--muted)] mt-1">
                    {t(
                      'Publish special events, cafe announcements, or percentage discounts (auto-applied or via promo code) as events happen.',
                      'ልዩ ዝግጅቶችን፣ የካፌ ማስታወቂያዎችን ወይም የፐርሰንት ቅናሾችን ይፍጠሩ እና ያስተዳድሩ።'
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleOpenAddEvent}
                  className="h-10 px-5 rounded-[12px] bg-[var(--accent)] text-[var(--accent-contrast)] font-bold text-[13.5px] flex items-center justify-center gap-2 hover:brightness-110 transition-all shadow-sm shrink-0 cursor-pointer"
                >
                  <i className="ph ph-plus-circle text-lg"></i>
                  <span>{t('Create Event / Discount', 'ዝግጅት / ቅናሽ ፍጠር')}</span>
                </button>
              </div>

              {eventsList.length === 0 ? (
                <div className="py-8 text-center text-[var(--muted)] bg-surface rounded-[14px] border border-[var(--border)]">
                  <p className="text-[13.5px]">
                    {t('No events or discount offers created yet. Click above to launch a holiday promo, happy hour, or announcement banner.')}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {eventsList.map((ev) => (
                    <div
                      key={ev.id}
                      className={`rounded-[16px] bg-surface border overflow-hidden flex flex-col justify-between transition-all ${
                        ev.is_live_now
                          ? 'border-[var(--accent)] shadow-xs'
                          : 'border-dashed border-[var(--border)] opacity-75'
                      }`}
                    >
                      {ev.image_url && (
                        <div className="h-32 w-full overflow-hidden border-b border-[var(--border)] bg-surface-2">
                          <img src={ev.image_url} alt={ev.title} className="w-full h-full object-cover" />
                        </div>
                      )}
                      <div className="p-4 space-y-2.5 flex-1 flex flex-col justify-between">
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="px-2 py-0.5 rounded-full text-[10.5px] font-bold uppercase tracking-wider bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]/30">
                              {ev.badge_text || (ev.discount_percent > 0 ? `${ev.discount_percent}% OFF` : ev.kind)}
                            </span>
                            <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-bold ${
                              ev.is_live_now
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : ev.is_active
                                ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                : 'bg-stone-500/15 text-[var(--muted)]'
                            }`}>
                              {ev.is_live_now ? t('Live Now') : ev.is_active ? t('Scheduled / Ended') : t('Paused')}
                            </span>
                          </div>
                          <h4 className="font-display text-[17px] text-[var(--text)] leading-snug">{ev.title}</h4>
                          {ev.subtitle && (
                            <p className="text-[12.5px] text-[var(--muted)] line-clamp-2">{ev.subtitle}</p>
                          )}
                          <div className="flex flex-wrap gap-1.5 pt-1 text-[11px] font-mono text-[var(--muted)]">
                            {ev.discount_percent > 0 && (
                              <span className="px-2 py-0.5 rounded bg-surface-2 border border-[var(--border)] text-emerald-600 dark:text-emerald-400 font-bold">
                                -{ev.discount_percent}% {ev.promo_code ? `(${ev.promo_code})` : `(${t('Auto')})`}
                              </span>
                            )}
                            {Number(ev.min_order_etb || 0) > 0 && (
                              <span className="px-2 py-0.5 rounded bg-surface-2 border border-[var(--border)]">
                                Min {Number(ev.min_order_etb).toFixed(0)} {birr}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-3 border-t border-[var(--border)]/60">
                          <button
                            type="button"
                            onClick={() => void handleToggleEventActive(ev)}
                            className={`px-2.5 py-1 rounded-lg text-[11.5px] font-semibold border cursor-pointer transition-colors ${
                              ev.is_active
                                ? 'border-amber-500/40 text-amber-600 dark:text-amber-300 hover:bg-amber-500/10'
                                : 'border-emerald-500/40 text-emerald-600 dark:text-emerald-300 hover:bg-emerald-500/10'
                            }`}
                          >
                            {ev.is_active ? t('Pause') : t('Activate')}
                          </button>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleOpenEditEvent(ev)}
                              className="px-2.5 py-1 rounded-lg border border-[var(--border)] text-[11.5px] font-semibold text-[var(--text)] hover:border-[var(--accent)] cursor-pointer"
                            >
                              {t('Edit')}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteEvent(ev)}
                              className="w-7 h-7 rounded-lg border border-red-500/30 text-red-500 hover:bg-red-500/10 flex items-center justify-center cursor-pointer"
                              aria-label="Delete event"
                            >
                              <i className="ph ph-trash text-xs"></i>
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* FR-D6: DELIVERY ZONES & FEES MANAGEMENT */}
            <div className="bg-surface-2 border border-[var(--border)] rounded-[20px] p-6 shadow-sm space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--border)]">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
                    <i className="ph ph-moped text-lg"></i>
                  </div>
                  <div>
                    <h3 className="font-display text-[20px] text-[var(--text)]">{t('Delivery Zones & Fees')}</h3>
                    <p className="text-[12.5px] text-[var(--muted)]">
                      {t('Add neighborhoods, adjust ETB delivery fees, or pause specific delivery zones.')}
                    </p>
                  </div>
                </div>
                {editingZone && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingZone(null);
                      setZoneForm({ name: '', delivery_fee_etb: '50.00', is_active: true });
                    }}
                    className="text-xs font-semibold text-[var(--muted)] hover:text-[var(--accent)] cursor-pointer"
                  >
                    {t('Cancel Edit')}
                  </button>
                )}
              </div>

              <form onSubmit={handleSaveZone} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                <div className="sm:col-span-5">
                  <label className="block text-[11px] font-bold uppercase text-[var(--muted)] mb-1">
                    {t('Zone Name')} *
                  </label>
                  <input
                    type="text"
                    required
                    value={zoneForm.name}
                    onChange={(e) => setZoneForm({ ...zoneForm, name: e.target.value })}
                    placeholder={t('e.g. Bole, Kazanchis, CMC')}
                    className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-sm focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-[11px] font-bold uppercase text-[var(--muted)] mb-1">
                    {t('Delivery Fee')} ({birr}) *
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    required
                    value={zoneForm.delivery_fee_etb}
                    onChange={(e) => setZoneForm({ ...zoneForm, delivery_fee_etb: e.target.value })}
                    className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-sm font-mono focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-2 flex items-center h-10">
                  <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={zoneForm.is_active}
                      onChange={(e) => setZoneForm({ ...zoneForm, is_active: e.target.checked })}
                      className="w-4 h-4 rounded text-[var(--accent)]"
                    />
                    <span>{t('Active')}</span>
                  </label>
                </div>
                <div className="sm:col-span-2">
                  <button
                    type="submit"
                    disabled={isSavingZone}
                    className="w-full h-10 px-4 rounded-[10px] bg-[var(--accent)] text-[var(--accent-contrast)] font-bold text-xs uppercase tracking-wider hover:brightness-110 disabled:opacity-50 cursor-pointer"
                  >
                    {isSavingZone ? t('Saving...') : editingZone ? t('Update') : t('Add Zone')}
                  </button>
                </div>
              </form>

              {deliveryZones.length === 0 ? (
                <p className="text-xs text-[var(--muted)] py-3">{t('No delivery zones configured yet.')}</p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {deliveryZones.map((zone) => (
                    <div
                      key={zone.id}
                      className={`p-3.5 rounded-xl bg-surface border flex items-center justify-between gap-2 ${
                        zone.is_active ? 'border-[var(--border)]' : 'border-dashed border-[var(--border)] opacity-60'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-sm text-[var(--text)] truncate">{zone.name}</p>
                        <p className="text-xs font-mono text-[var(--accent)] mt-0.5">
                          {Number(zone.delivery_fee_etb).toFixed(2)} {birr} · {zone.is_active ? t('Active') : t('Paused')}
                        </p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleToggleZoneActive(zone)}
                          title={zone.is_active ? t('Pause Zone') : t('Activate Zone')}
                          className="w-7 h-7 rounded-lg border border-[var(--border)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)] flex items-center justify-center cursor-pointer"
                        >
                          <i className={`ph ${zone.is_active ? 'ph-pause' : 'ph-play'} text-xs`}></i>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingZone(zone);
                            setZoneForm({
                              name: zone.name,
                              delivery_fee_etb: String(zone.delivery_fee_etb),
                              is_active: zone.is_active,
                            });
                          }}
                          title={t('Edit Zone')}
                          className="w-7 h-7 rounded-lg border border-[var(--border)] text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)] flex items-center justify-center cursor-pointer"
                        >
                          <i className="ph ph-pencil-simple text-xs"></i>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteZone(zone)}
                          title={t('Delete Zone')}
                          className="w-7 h-7 rounded-lg border border-red-500/30 text-red-500 hover:bg-red-500/10 flex items-center justify-center cursor-pointer"
                        >
                          <i className="ph ph-trash text-xs"></i>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* HOMEPAGE IMAGES & SLIDESHOWS */}
            <div className="bg-surface-2 border border-[var(--border)] rounded-[20px] p-6 shadow-sm space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[var(--border)]">
                <div>
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
                      <i className="ph ph-images text-lg"></i>
                    </div>
                    <h3 className="font-display text-[20px] text-[var(--text)]">
                      {t('Homepage Images & Slideshows', 'የመነሻ ገጽ ፎቶዎች')}
                    </h3>
                  </div>
                  <p className="text-[13px] text-[var(--muted)] mt-1">
                    {t(
                      'Upload or update the photographs displayed in the Home Hero and Cafe Story slideshows.',
                      'በመነሻ ገጹ እና በታሪክ ክፍሉ የሚታዩትን ፎቶዎች ይቀይሩ፣ ያክሉ ወይም ይሰርዙ።'
                    )}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleResetDefaultSlides}
                    disabled={isSavingSlides}
                    className="h-9.5 px-3.5 rounded-[12px] border border-[var(--border)] bg-surface text-[var(--muted)] hover:text-[var(--text)] hover:border-[var(--accent)] text-[12.5px] font-semibold transition-all cursor-pointer disabled:opacity-50"
                  >
                    {t('Reset Defaults', 'ወደ መነሻ መልስ')}
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveSlides}
                    disabled={isSavingSlides}
                    className="h-9.5 px-4.5 rounded-[12px] bg-[var(--accent)] text-[var(--accent-contrast)] font-bold text-[13px] flex items-center gap-1.5 hover:brightness-110 transition-all shadow-sm cursor-pointer disabled:opacity-50"
                  >
                    <i className={`ph ${isSavingSlides ? 'ph-spinner animate-spin' : 'ph-floppy-disk'} text-base`}></i>
                    <span>{isSavingSlides ? t('Saving...') : t('Save Homepage Images', 'ፎቶዎችን አስቀምጥ')}</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setSlidesTab('hero')}
                    className={`h-9 px-4 rounded-full text-[13px] font-semibold border transition-all cursor-pointer ${
                      slidesTab === 'hero'
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]'
                        : 'bg-surface text-[var(--muted)] border-[var(--border)] hover:border-[var(--accent)]'
                    }`}
                  >
                    {t('Hero Slideshow', 'ዋናው የመነሻ ስላይድ')} ({heroSlidesDraft.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setSlidesTab('dining')}
                    className={`h-9 px-4 rounded-full text-[13px] font-semibold border transition-all cursor-pointer ${
                      slidesTab === 'dining'
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]'
                        : 'bg-surface text-[var(--muted)] border-[var(--border)] hover:border-[var(--accent)]'
                    }`}
                  >
                    {t('Dining & Story Gallery', 'የካፌው ታሪክ ጋለሪ')} ({diningSlidesDraft.length})
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => handleAddSlide(slidesTab)}
                  disabled={(slidesTab === 'hero' ? heroSlidesDraft : diningSlidesDraft).length >= 12}
                  className="h-9 px-3.5 rounded-[10px] border border-[var(--accent)]/50 bg-[var(--accent-soft)]/50 text-[var(--accent)] text-[12.5px] font-bold flex items-center gap-1.5 hover:bg-[var(--accent-soft)] transition-all cursor-pointer disabled:opacity-40"
                >
                  <i className="ph ph-plus-circle text-base"></i>
                  <span>{t('Add Image Slide', 'አዲስ ፎቶ ጨምር')}</span>
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {(slidesTab === 'hero' ? heroSlidesDraft : diningSlidesDraft).map((slide, idx, arr) => (
                  <div
                    key={`${slidesTab}-${idx}`}
                    className="p-4 rounded-[16px] bg-surface border border-[var(--border)] space-y-3 flex flex-col justify-between"
                  >
                    <div className="flex gap-3.5">
                      <div className="w-28 h-20 rounded-[10px] overflow-hidden border border-[var(--border)] bg-surface-2 shrink-0">
                        {slide.src ? (
                          <img
                            src={slide.src}
                            alt={slide.alt || `Slide ${idx + 1}`}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-[var(--muted)]">
                            <i className="ph ph-image text-2xl"></i>
                          </div>
                        )}
                      </div>
                      <div className="flex-1 min-w-0 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-[var(--accent)]">
                            {t('Slide')} #{idx + 1}
                          </span>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleMoveSlide(slidesTab, idx, -1)}
                              disabled={idx === 0}
                              aria-label="Move slide up"
                              className="w-7 h-7 rounded-lg border border-[var(--border)] text-[var(--muted)] hover:text-[var(--text)] disabled:opacity-30 cursor-pointer flex items-center justify-center"
                            >
                              <i className="ph ph-arrow-up text-xs"></i>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMoveSlide(slidesTab, idx, 1)}
                              disabled={idx === arr.length - 1}
                              aria-label="Move slide down"
                              className="w-7 h-7 rounded-lg border border-[var(--border)] text-[var(--muted)] hover:text-[var(--text)] disabled:opacity-30 cursor-pointer flex items-center justify-center"
                            >
                              <i className="ph ph-arrow-down text-xs"></i>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveSlide(slidesTab, idx)}
                              disabled={arr.length <= 1}
                              aria-label="Remove slide"
                              className="w-7 h-7 rounded-lg border border-red-500/30 text-red-500 hover:bg-red-500/10 disabled:opacity-30 cursor-pointer flex items-center justify-center"
                            >
                              <i className="ph ph-trash text-xs"></i>
                            </button>
                          </div>
                        </div>
                        <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border)] bg-surface-2 hover:border-[var(--accent)] text-[12px] font-semibold text-[var(--text)] cursor-pointer transition-colors">
                          <i className="ph ph-upload-simple text-sm text-[var(--accent)]"></i>
                          <span>{t('Upload Photo', 'ፎቶ ጫን')}</span>
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              void handleSlideUpload(slidesTab, idx, file);
                              e.target.value = '';
                            }}
                          />
                        </label>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div>
                        <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--muted)] mb-1">
                          {t('Image URL / Path')}
                        </label>
                        <input
                          type="text"
                          value={slide.src.startsWith('data:image/') ? '' : slide.src}
                          onChange={(e) => handleSlideFieldChange(slidesTab, idx, 'src', e.target.value)}
                          placeholder={slide.src.startsWith('data:image/') ? t('Uploaded photo saved (paste URL to replace)') : '/images/ethiopian_ceremony.jpg or https://...'}
                          className="w-full h-9 px-3 rounded-[10px] bg-surface-2 border border-[var(--border)] text-[var(--text)] text-[12.5px] font-mono focus:border-[var(--accent)] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--muted)] mb-1">
                          {t('Caption')}
                        </label>
                        <input
                          type="text"
                          value={slide.caption || ''}
                          onChange={(e) => handleSlideFieldChange(slidesTab, idx, 'caption', e.target.value)}
                          placeholder={t('Optional caption shown on slide...')}
                          className="w-full h-9 px-3 rounded-[10px] bg-surface-2 border border-[var(--border)] text-[var(--text)] text-[12.5px] focus:border-[var(--accent)] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--muted)] mb-1">
                          {t('Alt Description')}
                        </label>
                        <input
                          type="text"
                          value={slide.alt || ''}
                          onChange={(e) => handleSlideFieldChange(slidesTab, idx, 'alt', e.target.value)}
                          placeholder={t('Describe the photo...')}
                          className="w-full h-9 px-3 rounded-[10px] bg-surface-2 border border-[var(--border)] text-[var(--text)] text-[12.5px] focus:border-[var(--accent)] focus:outline-none"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* §14 CUSTOM HOLIDAY & CLOSED DAYS */}
            <div className="bg-surface-2 border border-[var(--border)] rounded-[20px] p-6 shadow-sm space-y-5">
              <div className="pb-3 border-b border-[var(--border)]">
                <h3 className="font-display text-[20px] text-[var(--text)] flex items-center gap-2">
                  <i className="ph ph-calendar-x text-[var(--accent)]"></i>
                  {t('Holiday & Closed Days')}
                </h3>
                <p className="text-[13px] text-[var(--muted)] mt-1">
                  {t('Block specific calendar dates when the cafe is closed so customers see the holiday notice automatically.')}
                </p>
              </div>
              <form onSubmit={handleSaveHoliday} className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <div>
                  <label className="block text-xs font-bold uppercase text-[var(--muted)] mb-1">{t('Date')}</label>
                  <input
                    type="date"
                    required
                    value={holidayDate}
                    onChange={(e) => setHolidayDate(e.target.value)}
                    className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-[var(--muted)] mb-1">{t('Reason')}</label>
                  <input
                    type="text"
                    value={holidayReason}
                    onChange={(e) => setHolidayReason(e.target.value)}
                    placeholder={t('e.g. Meskel Holiday Closure')}
                    className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-sm"
                  />
                </div>
                <button
                  type="submit"
                  disabled={isSavingHoliday}
                  className="h-10 px-4 rounded-[10px] bg-[var(--accent)] text-[var(--accent-contrast)] font-bold text-sm hover:brightness-110 disabled:opacity-50 cursor-pointer"
                >
                  {isSavingHoliday ? t('Saving...') : t('Add Holiday Closure')}
                </button>
              </form>
              {holidays.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {holidays.map((h) => (
                    <div key={h.id} className="p-3 rounded-xl bg-surface border border-[var(--border)] flex items-center justify-between gap-2">
                      <div>
                        <p className="font-mono text-xs font-bold text-[var(--text)]">{h.date}</p>
                        <p className="text-xs text-[var(--muted)]">{h.reason}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDeleteHoliday(h.id)}
                        className="w-8 h-8 rounded-lg border border-red-500/30 text-red-400 hover:bg-red-500/15 flex items-center justify-center cursor-pointer"
                        title={t('Remove')}
                      >
                        <i className="ph ph-trash text-sm"></i>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* §14 PRINTABLE TABLE QR CODE GENERATOR */}
            <div className="bg-surface-2 border border-[var(--border)] rounded-[20px] p-6 shadow-sm space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[var(--border)]">
                <div>
                  <h3 className="font-display text-[20px] text-[var(--text)] flex items-center gap-2">
                    <i className="ph ph-qr-code text-[var(--accent)]"></i>
                    {t('Table QR Code Cards')}
                  </h3>
                  <p className="text-[13px] text-[var(--muted)] mt-1">
                    {t('Print table QR tent cards. Scanning opens the storefront with that table pre-selected for Dine-In.')}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <label className="text-xs text-[var(--muted)]">{t('Tables')}:</label>
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={qrTableCount}
                    onChange={(e) => setQrTableCount(Math.max(1, Math.min(30, Number(e.target.value) || 1)))}
                    className="w-16 h-9 px-2 rounded-lg bg-surface border border-[var(--border)] text-center text-sm font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="h-9 px-3.5 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <i className="ph ph-printer text-sm"></i>
                    <span>{t('Print QR Cards')}</span>
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                {Array.from({ length: qrTableCount }, (_, idx) => {
                  const tableNum = idx + 1;
                  const targetUrl = `${qrOrigin}/?table=${tableNum}`;
                  const matrix = generateQrMatrix(targetUrl);
                  const svgPath = qrMatrixToSvgPath(matrix);
                  const size = matrix.length;
                  return (
                    <div key={tableNum} className="p-4 rounded-2xl bg-white text-black border border-[var(--border)] flex flex-col items-center text-center gap-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-neutral-700">
                        {t('Table')} {tableNum}
                      </span>
                      <svg
                        viewBox={`-2 -2 ${size + 4} ${size + 4}`}
                        className="w-28 h-28"
                        role="img"
                        aria-label={`Table ${tableNum} QR code`}
                      >
                        <rect x={-2} y={-2} width={size + 4} height={size + 4} fill="#ffffff" />
                        <path d={svgPath} fill="#111111" />
                      </svg>
                      <span className="text-[10px] font-mono text-neutral-500 break-all">/?table={tableNum}</span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* PAYMENT ACCOUNTS (TELEBIRR, CBE, AWASH, E-BIRR) */}
            <div className="bg-surface-2 border border-[var(--border)] rounded-[20px] p-6 shadow-sm space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[var(--border)]">
                <div>
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
                      <i className="ph ph-wallet text-lg"></i>
                    </div>
                    <h3 className="font-display text-[20px] text-[var(--text)]">
                      {t('Payment Accounts (Customer Transfer Numbers)', 'የክፍያ ሂሳቦችና ስልክ ቁጥሮች')}
                    </h3>
                  </div>
                  <p className="text-[13px] text-[var(--muted)] mt-1">
                    {t(
                      'Manage designated account and phone numbers where customers transfer funds (Telebirr, CBE, Awash, E-Birr). Customers submit their transaction code for manager approval.',
                      'ደንበኞች ገንዘብ የሚያስተላልፉባቸውን የቴሌብር፣ ንግድ ባንክ፣ አዋሽ እና ኢ-ብር ሂሳቦችና ስልክ ቁጥሮች ያስተዳድሩ። ደንበኞች ከከፈሉ በኋላ የማረጋገጫ ኮድ ይልካሉ፣ እርስዎ ፈትሸው ያፀድቃሉ።'
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleOpenAddAccount}
                  className="h-10 px-5 rounded-[12px] bg-[var(--accent)] text-[var(--accent-contrast)] font-bold text-[13.5px] flex items-center justify-center gap-2 hover:brightness-110 transition-all shadow-sm shrink-0 cursor-pointer"
                >
                  <i className="ph ph-plus-circle text-lg"></i>
                  <span>{t('Add Payment Account', 'አዲስ የክፍያ ሂሳብ ጨምር')}</span>
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                {paymentAccounts.length === 0 ? (
                  <div className="col-span-full py-8 text-center text-[var(--muted)] bg-surface rounded-[14px] border border-[var(--border)]">
                    <p>{t('No payment accounts configured yet. Click above to add Telebirr, CBE, Awash, or E-Birr accounts.')}</p>
                  </div>
                ) : (
                  paymentAccounts.map((acc) => (
                    <div
                      key={acc.id}
                      className={`p-4 rounded-[16px] bg-surface border transition-all flex flex-col justify-between ${
                        acc.is_active ? 'border-[var(--border)] shadow-xs' : 'border-dashed border-[var(--border)] opacity-60'
                      }`}
                    >
                      <div className="space-y-3">
                        <div className="flex items-center justify-between">
                          <span className="px-2.5 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]/30">
                            {acc.method_display || acc.method}
                          </span>
                          <span
                            className={`w-2.5 h-2.5 rounded-full ${
                              acc.is_active ? 'bg-emerald-500 ring-2 ring-emerald-500/20' : 'bg-stone-400'
                            }`}
                            title={acc.is_active ? t('Active') : t('Inactive')}
                          />
                        </div>

                        <div>
                          <p className="text-[11px] text-[var(--muted)] uppercase tracking-wider">{acc.bank_name || t('Account Holder')}</p>
                          <h4 className="font-bold text-[15px] text-[var(--text)] truncate">{acc.account_name}</h4>
                        </div>

                        <div className="p-2.5 rounded-xl bg-surface-2 border border-[var(--border)] font-mono">
                          <p className="text-[10px] text-[var(--muted)] font-sans uppercase">{t('Account / Number')}</p>
                          <p className="text-[16px] font-bold text-[var(--accent)] tracking-wider select-all">{acc.account_number}</p>
                        </div>

                        {acc.instructions && (
                          <p className="text-[11px] text-[var(--muted)] line-clamp-2 italic">
                            {acc.instructions}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center justify-between pt-3 mt-3 border-t border-[var(--border)]/60">
                        <button
                          type="button"
                          onClick={() => handleToggleAccountActive(acc)}
                          className={`text-[11.5px] font-semibold cursor-pointer ${
                            acc.is_active ? 'text-amber-600 hover:underline' : 'text-emerald-600 hover:underline'
                          }`}
                        >
                          {acc.is_active ? t('Deactivate') : t('Activate')}
                        </button>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleOpenEditAccount(acc)}
                            className="w-8 h-8 rounded-[10px] border border-[var(--border)] text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)] flex items-center justify-center transition-colors cursor-pointer"
                            title={t('Edit Account')}
                          >
                            <i className="ph ph-pencil-simple text-sm"></i>
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteConfirmAccount(acc)}
                            className="w-8 h-8 rounded-[10px] border border-red-200 dark:border-red-900/50 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-950/50 flex items-center justify-center transition-colors cursor-pointer"
                            title={t('Delete Account')}
                          >
                            <i className="ph ph-trash text-sm"></i>
                          </button>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 7: STAFF & ROLES MANAGEMENT (ADMIN ONLY, SRS FR-D10) */}
        {activeTab === 'staff' && user.role === 'ADMIN' && (
          <div className="space-y-6 animate-fade-in">
            <div className="bg-surface-2 border border-[var(--border)] rounded-[20px] p-5 sm:p-6 shadow-sm space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[var(--border)]">
                <div>
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
                      <i className="ph ph-users-three text-xl"></i>
                    </div>
                    <h2 className="font-display text-[22px] sm:text-[26px] text-[var(--text)]">
                      {t('Staff Account Management', 'የሠራተኞች መለያ አስተዳደር')}
                    </h2>
                  </div>
                  <p className="text-[13.5px] text-[var(--muted)] mt-1">
                    {t(
                      'Create, update, assign roles (Admin / Manager), and activate or deactivate staff accounts without leaving the dashboard.',
                      'የሠራተኛ መለያዎችን ይፍጠሩ፣ ሚና (አስተዳዳሪ / ሥራ አስኪያጅ) ይመድቡ እና መዳረሻን ያስተዳድሩ።'
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleOpenAddStaff}
                  className="h-10 px-5 rounded-[12px] bg-[var(--accent)] text-[var(--accent-contrast)] font-bold text-[13.5px] flex items-center justify-center gap-2 hover:brightness-110 transition-all shadow-sm shrink-0 cursor-pointer"
                >
                  <i className="ph ph-user-plus text-lg"></i>
                  <span>{t('Add Staff Member', 'አዲስ ሠራተኛ ጨምር')}</span>
                </button>
              </div>

              {/* Search & Role Filter Bar */}
              <div className="flex flex-col lg:flex-row gap-3 items-stretch lg:items-center justify-between">
                <div className="relative flex-1 max-w-md">
                  <i className="ph ph-magnifying-glass absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--muted)]"></i>
                  <input
                    type="text"
                    value={staffSearch}
                    onChange={(e) => setStaffSearch(e.target.value)}
                    placeholder={t('Search by name, email, username, or phone...', 'በስም፣ ኢሜይል፣ የተጠቃሚ ስም ወይም ስልክ ይፈልጉ...')}
                    className="w-full h-10 pl-10 pr-4 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[13.5px] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap gap-2">
                  {([
                    { key: 'STAFF', label: t('Staff Only', 'ሠራተኞች ብቻ') },
                    { key: 'ADMIN', label: t('Admins', 'አስተዳዳሪዎች') },
                    { key: 'MANAGER', label: t('Managers', 'ሥራ አስኪያጆች') },
                    { key: 'ALL', label: t('All Users', 'ሁሉም ተጠቃሚዎች') },
                  ] as const).map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => setStaffRoleFilter(opt.key)}
                      className={`h-9 px-3.5 rounded-[10px] text-[12.5px] font-semibold transition-colors cursor-pointer ${
                        staffRoleFilter === opt.key
                          ? 'bg-[var(--accent)] text-[var(--accent-contrast)] shadow-xs'
                          : 'bg-surface border border-[var(--border)] text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Staff Table / Cards */}
              {isLoadingStaff ? (
                <div className="py-12 text-center text-[var(--muted)]">
                  <i className="ph ph-spinner animate-spin text-2xl text-[var(--accent)]"></i>
                  <p className="mt-2 text-sm">{t('Loading staff accounts...', 'የሠራተኛ መለያዎችን በመጫን ላይ...')}</p>
                </div>
              ) : staffMembers.length === 0 ? (
                <div className="py-12 text-center text-[var(--muted)] bg-surface rounded-[16px] border border-[var(--border)]">
                  <i className="ph ph-users text-3xl mb-2 block opacity-60"></i>
                  <p className="text-sm">{t('No matching accounts found.', 'ምንም ተዛማጅ መለያ አልተገኘም።')}</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                  {staffMembers.map((member) => {
                    const isSelf = member.id === user.id;
                    const displayName = [member.first_name, member.last_name].filter(Boolean).join(' ') || member.username;
                    const roleBadgeClass =
                      member.role === 'ADMIN'
                        ? 'bg-purple-100 text-purple-800 border-purple-300 dark:bg-purple-950/60 dark:text-purple-300 dark:border-purple-800'
                        : member.role === 'MANAGER'
                        ? 'bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800'
                        : 'bg-stone-100 text-stone-700 border-stone-300 dark:bg-stone-800 dark:text-stone-300 dark:border-stone-700';

                    return (
                      <div
                        key={member.id}
                        className={`p-4 rounded-[16px] bg-surface border transition-all flex flex-col justify-between gap-4 ${
                          member.is_active ? 'border-[var(--border)] shadow-xs' : 'border-dashed border-[var(--border)] opacity-70'
                        }`}
                      >
                        <div className="space-y-3">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <h3 className="font-bold text-[15.5px] text-[var(--text)] truncate">{displayName}</h3>
                                {isSelf && (
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--accent-soft)] text-[var(--accent)]">
                                    {t('You', 'እርስዎ')}
                                  </span>
                                )}
                              </div>
                              <p className="text-[12px] font-mono text-[var(--muted)] truncate">@{member.username}</p>
                            </div>
                            <span className={`px-2.5 py-0.5 rounded-full text-[10.5px] font-bold uppercase tracking-wider border shrink-0 ${roleBadgeClass}`}>
                              {member.role}
                            </span>
                          </div>

                          <div className="space-y-1.5 text-[12.5px] text-[var(--muted)]">
                            <p className="flex items-center gap-2 truncate">
                              <i className="ph ph-envelope text-sm text-[var(--accent)] shrink-0"></i>
                              <span className="truncate text-[var(--text)]">{member.email || '—'}</span>
                            </p>
                            <p className="flex items-center gap-2 truncate">
                              <i className="ph ph-phone text-sm text-[var(--accent)] shrink-0"></i>
                              <span className="font-mono">{member.phone || '—'}</span>
                            </p>
                            <p className="flex items-center gap-2">
                              <i className="ph ph-calendar text-sm text-[var(--accent)] shrink-0"></i>
                              <span>
                                {t('Joined', 'የተቀላቀለበት')}: {formatDateForLanguage(member.date_joined, language, { includeYear: true })}
                              </span>
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-3 border-t border-[var(--border)]">
                          <button
                            type="button"
                            disabled={isSelf}
                            onClick={() => handleToggleStaffActive(member)}
                            className={`h-8 px-3 rounded-[10px] text-[12px] font-semibold border transition-colors flex items-center gap-1.5 ${
                              isSelf
                                ? 'opacity-50 cursor-not-allowed border-[var(--border)] text-[var(--muted)]'
                                : member.is_active
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 cursor-pointer'
                                : 'border-stone-300 bg-stone-100 text-stone-700 hover:bg-stone-200 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300 cursor-pointer'
                            }`}
                          >
                            <span className={`w-2 h-2 rounded-full ${member.is_active ? 'bg-emerald-500' : 'bg-stone-400'}`}></span>
                            <span>{member.is_active ? t('Active') : t('Inactive')}</span>
                          </button>

                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleOpenEditStaff(member)}
                              className="h-8 px-2.5 rounded-[10px] border border-[var(--border)] text-[var(--muted)] hover:text-[var(--accent)] hover:border-[var(--accent)] flex items-center gap-1 text-[12px] font-semibold transition-colors cursor-pointer"
                              title={t('Edit Staff Member', 'ሠራተኛ አርትዕ')}
                            >
                              <i className="ph ph-pencil-simple text-sm"></i>
                              <span>{t('Edit', 'አርትዕ')}</span>
                            </button>
                            {!isSelf && (
                              <button
                                type="button"
                                onClick={() => setDeleteConfirmStaff(member)}
                                className="w-8 h-8 rounded-[10px] border border-red-200 dark:border-red-900/50 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-950/50 flex items-center justify-center transition-colors cursor-pointer"
                                title={t('Delete Account')}
                              >
                                <i className="ph ph-trash text-sm"></i>
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {/* MENU ITEM ADD / EDIT MODAL */}
      {isItemModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto overscroll-contain">
          <div className="bg-surface-2 border border-[var(--border)] rounded-[22px] max-w-lg w-full p-6 shadow-2xl space-y-4 my-auto max-h-[90vh] overflow-y-auto overscroll-contain text-[var(--text)] animate-fade-in">
            <div className="flex items-center justify-between pb-3 border-b border-[var(--border)]">
              <h3 className="font-display text-[20px] text-[var(--text)]">
                {editingItem ? t('Edit Menu Item') : t('Add Menu Item')}
              </h3>
              <button
                onClick={() => setIsItemModalOpen(false)}
                className="w-8 h-8 rounded-full border border-[var(--border)] flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] transition-colors"
              >
                <i className="ph ph-x"></i>
              </button>
            </div>

            <form onSubmit={handleSaveMenuItem} className="space-y-4">
              <div>
                <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                  {t('Item Name')} *
                </label>
                <input
                  type="text"
                  required
                  value={itemForm.name}
                  onChange={(e) => setItemForm({ ...itemForm, name: e.target.value })}
                  placeholder="e.g. Buna Spiced Latte"
                  className="w-full h-11 px-4 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[14.5px] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                    {t('Category')} *
                  </label>
                  <select
                    required
                    value={itemForm.category_id}
                    onChange={(e) => setItemForm({ ...itemForm, category_id: e.target.value })}
                    className="w-full h-11 px-3 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[14px] focus:border-[var(--accent)] focus:outline-none"
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {tCategory(c.name)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                    {t('Price (ETB)')} *
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    required
                    value={itemForm.price}
                    onChange={(e) => setItemForm({ ...itemForm, price: e.target.value })}
                    placeholder="120.00"
                    className="w-full h-11 px-4 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[14.5px] font-mono focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
              </div>

              {/* IMAGE SELECTION (File Upload or URL Link) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider">
                    {t('Item Image')}
                  </label>
                  {/* Mode Tabs */}
                  <div className="flex rounded-full bg-surface p-0.5 border border-[var(--border)] text-xs">
                    <button
                      type="button"
                      onClick={() => setImageInputMode('upload')}
                      className={`px-3 py-1 rounded-full font-medium transition-all flex items-center gap-1.5 ${
                        imageInputMode === 'upload'
                          ? 'bg-[var(--accent)] text-[var(--accent-contrast)] shadow-sm'
                          : 'text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      <i className="ph ph-upload-simple"></i>
                      <span>{t('Upload File')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setImageInputMode('url')}
                      className={`px-3 py-1 rounded-full font-medium transition-all flex items-center gap-1.5 ${
                        imageInputMode === 'url'
                          ? 'bg-[var(--accent)] text-[var(--accent-contrast)] shadow-sm'
                          : 'text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      <i className="ph ph-link"></i>
                      <span>{t('Image Link (URL)')}</span>
                    </button>
                  </div>
                </div>

                {/* Upload File Mode */}
                {imageInputMode === 'upload' && (
                  <div>
                    <input
                      type="file"
                      ref={fileInputRef}
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className="hidden"
                      onChange={handleImageFileChange}
                    />

                    {itemImagePreview && !clearExistingImage ? (
                      <div className="relative rounded-[14px] overflow-hidden border border-[var(--border)] bg-surface p-3 flex items-center gap-3">
                        <div className="w-16 h-16 rounded-[10px] overflow-hidden bg-black/20 shrink-0 border border-[var(--border)]">
                          <img
                            src={itemImagePreview}
                            alt="Preview"
                            className="w-full h-full object-cover"
                            onError={(e) => {
                              (e.target as HTMLImageElement).src = '/images/ethiopian_pizza_cafe_2.jpg';
                            }}
                          />
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-semibold text-[var(--text)] truncate">
                            {itemImageFile ? itemImageFile.name : (editingItem ? t('Current Item Photo') : t('Selected Photo'))}
                          </p>
                          {itemImageFile && (
                            <p className="text-[11px] text-[var(--muted)] mt-0.5">
                              {(itemImageFile.size / 1024).toFixed(1)} KB
                            </p>
                          )}
                          <div className="flex gap-2 mt-2">
                            <button
                              type="button"
                              onClick={() => fileInputRef.current?.click()}
                              className="px-2.5 py-1 rounded-lg border border-[var(--border)] text-[11.5px] font-medium text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors flex items-center gap-1"
                            >
                              <i className="ph ph-arrows-clockwise text-xs"></i>
                              <span>{t('Change Image')}</span>
                            </button>
                            <button
                              type="button"
                              onClick={handleRemoveImage}
                              className="px-2.5 py-1 rounded-lg border border-red-500/20 text-[11.5px] font-medium text-red-500 hover:bg-red-500/10 transition-colors flex items-center gap-1"
                            >
                              <i className="ph ph-trash text-xs"></i>
                              <span>{t('Remove Image')}</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div
                        onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
                        onDrop={handleDropImage}
                        onClick={() => fileInputRef.current?.click()}
                        className="rounded-[14px] border-2 border-dashed border-[var(--border)] hover:border-[var(--accent)] bg-surface/40 hover:bg-surface p-5 text-center cursor-pointer transition-all duration-200 group"
                      >
                        <div className="w-10 h-10 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center mx-auto mb-2 group-hover:scale-110 transition-transform">
                          <i className="ph ph-cloud-arrow-up text-xl"></i>
                        </div>
                        <p className="text-xs font-semibold text-[var(--text)] group-hover:text-[var(--accent)] transition-colors">
                          {t('Drop image here or click to browse')}
                        </p>
                        <p className="text-[11px] text-[var(--muted)] mt-1">
                          {t('Supports JPG, PNG, WEBP up to 5MB')}
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {/* URL Link Mode */}
                {imageInputMode === 'url' && (
                  <div className="space-y-2">
                    <div className="relative">
                      <i className="ph ph-link absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--muted)] text-[15px]"></i>
                      <input
                        type="url"
                        value={itemForm.image_url}
                        onChange={(e) => {
                          const val = e.target.value;
                          setItemForm({ ...itemForm, image_url: val });
                          setItemImagePreview(val || null);
                          setClearExistingImage(!val);
                        }}
                        placeholder="https://images.unsplash.com/photo-..."
                        className="w-full h-11 pl-9 pr-9 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[13.5px] focus:border-[var(--accent)] focus:outline-none"
                      />
                      {itemForm.image_url && (
                        <button
                          type="button"
                          onClick={() => {
                            setItemForm({ ...itemForm, image_url: '' });
                            setItemImagePreview(null);
                            setClearExistingImage(true);
                          }}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--text)] text-xs"
                        >
                          <i className="ph ph-x"></i>
                        </button>
                      )}
                    </div>
                    {itemForm.image_url && (
                      <div className="h-28 rounded-[12px] overflow-hidden border border-[var(--border)] bg-surface relative">
                        <img
                          src={itemForm.image_url}
                          alt="Preview"
                          className="w-full h-full object-cover"
                          onError={(e) => {
                            (e.target as HTMLImageElement).style.display = 'none';
                          }}
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div>
                <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                  {t('Description')}
                </label>
                <textarea
                  rows={3}
                  value={itemForm.description}
                  onChange={(e) => setItemForm({ ...itemForm, description: e.target.value })}
                  placeholder="Tasting notes, brewing method, ingredients..."
                  className="w-full p-3.5 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[14px] leading-relaxed focus:border-[var(--accent)] focus:outline-none resize-none"
                />
              </div>

              <div className="flex flex-wrap items-center gap-6 pt-2">
                <label className="flex items-center gap-2.5 cursor-pointer text-[14px] font-medium text-[var(--text)]">
                  <input
                    type="checkbox"
                    checked={itemForm.is_available}
                    onChange={(e) => setItemForm({ ...itemForm, is_available: e.target.checked })}
                    className="w-4 h-4 rounded text-[var(--accent)] focus:ring-0 cursor-pointer"
                  />
                  <span>{t('Is Available')}</span>
                </label>

                <label className="flex items-center gap-2.5 cursor-pointer text-[14px] font-medium text-[var(--text)]">
                  <input
                    type="checkbox"
                    checked={itemForm.is_signature}
                    onChange={(e) => setItemForm({ ...itemForm, is_signature: e.target.checked })}
                    className="w-4 h-4 rounded text-[var(--accent)] focus:ring-0 cursor-pointer"
                  />
                  <span className="flex items-center gap-1">
                    <i className="ph ph-star text-amber-500 text-sm"></i>
                    {t('Signature Item')}
                  </span>
                </label>

                <label className="flex items-center gap-2.5 cursor-pointer text-[14px] font-medium text-[var(--text)]">
                  <input
                    type="checkbox"
                    checked={itemForm.is_daily_special}
                    onChange={(e) => setItemForm({ ...itemForm, is_daily_special: e.target.checked })}
                    className="w-4 h-4 rounded text-[var(--accent)] focus:ring-0 cursor-pointer"
                  />
                  <span>{t('Daily Special')}</span>
                </label>

                <label className="flex items-center gap-2.5 cursor-pointer text-[14px] font-medium text-[var(--text)]">
                  <input
                    type="checkbox"
                    checked={itemForm.is_popular}
                    onChange={(e) => setItemForm({ ...itemForm, is_popular: e.target.checked })}
                    className="w-4 h-4 rounded text-[var(--accent)] focus:ring-0 cursor-pointer"
                  />
                  <span>{t('Popular')}</span>
                </label>

                <label className="flex items-center gap-2.5 cursor-pointer text-[14px] font-medium text-[var(--text)]">
                  <input
                    type="checkbox"
                    checked={itemForm.is_new}
                    onChange={(e) => setItemForm({ ...itemForm, is_new: e.target.checked })}
                    className="w-4 h-4 rounded text-[var(--accent)] focus:ring-0 cursor-pointer"
                  />
                  <span>{t('New')}</span>
                </label>
              </div>

              {/* Time-window availability (FR-M7) */}
              <div className="grid grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="block text-[11.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1">
                    {t('Available From')}
                  </label>
                  <input
                    type="time"
                    value={itemForm.available_from}
                    onChange={(e) => setItemForm({ ...itemForm, available_from: e.target.value })}
                    className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1">
                    {t('Available Until')}
                  </label>
                  <input
                    type="time"
                    value={itemForm.available_until}
                    onChange={(e) => setItemForm({ ...itemForm, available_until: e.target.value })}
                    className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-sm"
                  />
                </div>
              </div>

              {/* Dietary Tags & Allergens (FR-M8) */}
              <div className="space-y-2 pt-1">
                <p className="text-[11.5px] font-bold text-[var(--muted)] uppercase tracking-wider">{t('Dietary Tags')}</p>
                <div className="flex flex-wrap gap-1.5">
                  {['Vegan', 'Vegetarian', 'Gluten-Free', 'Dairy-Free', 'Nut-Free', 'Halal', 'Spicy'].map((tag) => {
                    const active = itemForm.dietary_tags.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        onClick={() =>
                          setItemForm((prev) => ({
                            ...prev,
                            dietary_tags: active
                              ? prev.dietary_tags.filter((x) => x !== tag)
                              : [...prev.dietary_tags, tag],
                          }))
                        }
                        className={`px-2.5 py-1 rounded-full text-xs font-semibold border cursor-pointer ${
                          active
                            ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300'
                            : 'bg-surface border-[var(--border)] text-[var(--muted)]'
                        }`}
                      >
                        {t(tag)}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2 pt-1">
                <p className="text-[11.5px] font-bold text-[var(--muted)] uppercase tracking-wider">{t('Allergens')}</p>
                <div className="flex flex-wrap gap-1.5">
                  {['Dairy', 'Gluten', 'Nuts', 'Soy', 'Eggs', 'Sesame'].map((allergen) => {
                    const active = itemForm.allergens.includes(allergen);
                    return (
                      <button
                        key={allergen}
                        type="button"
                        onClick={() =>
                          setItemForm((prev) => ({
                            ...prev,
                            allergens: active
                              ? prev.allergens.filter((x) => x !== allergen)
                              : [...prev.allergens, allergen],
                          }))
                        }
                        className={`px-2.5 py-1 rounded-full text-xs font-semibold border cursor-pointer ${
                          active
                            ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                            : 'bg-surface border-[var(--border)] text-[var(--muted)]'
                        }`}
                      >
                        {t(allergen)}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex gap-3 pt-4 border-t border-[var(--border)]">
                <button
                  type="button"
                  onClick={() => setIsItemModalOpen(false)}
                  className="flex-1 h-11 rounded-[12px] border border-[var(--border)] text-[var(--muted)] font-semibold text-[14px] hover:text-[var(--text)] transition-colors"
                >
                  {t('Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={isSavingItem}
                  className="flex-1 h-11 rounded-[12px] bg-[var(--accent)] text-[var(--accent-contrast)] font-bold text-[14px] flex items-center justify-center gap-2 hover:brightness-110 transition-all disabled:opacity-50"
                >
                  {isSavingItem ? (
                    <>
                      <i className="ph ph-spinner animate-spin"></i>
                      <span>{t('Saving...')}</span>
                    </>
                  ) : (
                    <span>{t('Save Item')}</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MENU ITEM DELETE CONFIRM MODAL */}
      {deleteConfirmItem && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overscroll-contain">
          <div className="bg-surface-2 border border-red-300 dark:border-red-900/60 rounded-[22px] max-w-sm w-full p-6 shadow-2xl space-y-4 text-center text-[var(--text)] animate-fade-in">
            <div className="w-12 h-12 rounded-full bg-red-100 dark:bg-red-950/70 text-red-600 dark:text-red-400 flex items-center justify-center mx-auto text-2xl">
              <i className="ph ph-warning-octagon"></i>
            </div>
            <div>
              <h3 className="font-display text-[20px] font-bold text-[var(--text)] mb-1">
                {t('Delete Menu Item')}
              </h3>
              <p className="text-[14px] text-[var(--muted)]">
                {t('Are you sure you want to delete this menu item?')}
              </p>
              <p className="font-display text-[17px] font-bold text-[var(--accent)] mt-2">
                {deleteConfirmItem.name}
              </p>
              <p className="text-[12px] text-red-500 dark:text-red-400 mt-1">
                {t('This action cannot be undone.')}
              </p>
            </div>
            <div className="flex gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setDeleteConfirmItem(null)}
                className="flex-1 h-10 rounded-[12px] border border-[var(--border)] text-[var(--muted)] font-semibold text-[13px] hover:text-[var(--text)] transition-colors"
              >
                {t('Cancel')}
              </button>
              <button
                type="button"
                disabled={isDeletingItem}
                onClick={handleDeleteMenuItem}
                className="flex-1 h-10 rounded-[12px] bg-red-600 text-white font-bold text-[13px] hover:bg-red-700 transition-colors disabled:opacity-50"
              >
                {isDeletingItem ? t('Saving...') : t('Delete')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* BRANCH ADD / EDIT MODAL */}
      {isLocationModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto overscroll-contain">
          <div className="bg-surface-2 border border-[var(--border)] rounded-[22px] max-w-lg w-full p-6 shadow-2xl space-y-4 my-auto max-h-[90vh] overflow-y-auto overscroll-contain text-[var(--text)] animate-fade-in">
            <div className="flex items-center justify-between pb-3 border-b border-[var(--border)]">
              <h3 className="font-display text-[20px] text-[var(--text)]">
                {editingLocation ? t('Edit Branch') : t('Add Branch')}
              </h3>
              <button
                onClick={() => setIsLocationModalOpen(false)}
                className="w-8 h-8 rounded-full border border-[var(--border)] flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] transition-colors"
              >
                <i className="ph ph-x"></i>
              </button>
            </div>

            <form onSubmit={handleSaveBranch} className="space-y-4">
              <div>
                <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                  {t('Branch Name')} *
                </label>
                <input
                  type="text"
                  required
                  value={locationForm.name}
                  onChange={(e) => setLocationForm({ ...locationForm, name: e.target.value })}
                  placeholder="e.g. Bole Medhanialem Branch"
                  className="w-full h-11 px-4 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[14.5px] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                  {t('Address')} *
                </label>
                <input
                  type="text"
                  required
                  value={locationForm.address}
                  onChange={(e) => setLocationForm({ ...locationForm, address: e.target.value })}
                  placeholder="e.g. Cameroon St, Next to Medhanialem Mall"
                  className="w-full h-11 px-4 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[14px] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                    {t('City')} *
                  </label>
                  <input
                    type="text"
                    required
                    value={locationForm.city}
                    onChange={(e) => setLocationForm({ ...locationForm, city: e.target.value })}
                    placeholder="Addis Ababa"
                    className="w-full h-11 px-4 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[14px] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                    {t('Opening Hours')}
                  </label>
                  <input
                    type="text"
                    value={locationForm.opening_hours}
                    onChange={(e) => setLocationForm({ ...locationForm, opening_hours: e.target.value })}
                    placeholder="7:00 AM – 9:00 PM"
                    className="w-full h-11 px-4 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[14px] font-mono focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                    {t('Phone')}
                  </label>
                  <EthiopianPhoneInput
                    value={locationForm.phone}
                    onChange={(val) => setLocationForm({ ...locationForm, phone: val })}
                    className="h-11"
                  />
                </div>
                <div>
                  <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                    {t('Email')}
                  </label>
                  <input
                    type="email"
                    value={locationForm.email}
                    onChange={(e) => setLocationForm({ ...locationForm, email: e.target.value })}
                    placeholder="bole@bunahub.et"
                    className="w-full h-11 px-4 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[14px] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-6 pt-2">
                <label className="flex items-center gap-2.5 cursor-pointer text-[14px] font-medium text-[var(--text)]">
                  <input
                    type="checkbox"
                    checked={locationForm.is_primary}
                    onChange={(e) => setLocationForm({ ...locationForm, is_primary: e.target.checked })}
                    className="w-4 h-4 rounded text-[var(--accent)] focus:ring-0 cursor-pointer"
                  />
                  <span>{t('Primary Branch')}</span>
                </label>

                <label className="flex items-center gap-2.5 cursor-pointer text-[14px] font-medium text-[var(--text)]">
                  <input
                    type="checkbox"
                    checked={locationForm.is_active}
                    onChange={(e) => setLocationForm({ ...locationForm, is_active: e.target.checked })}
                    className="w-4 h-4 rounded text-[var(--accent)] focus:ring-0 cursor-pointer"
                  />
                  <span>{t('Active Branch')}</span>
                </label>
              </div>

              <div className="flex gap-3 pt-4 border-t border-[var(--border)]">
                <button
                  type="button"
                  onClick={() => setIsLocationModalOpen(false)}
                  className="flex-1 h-11 rounded-[12px] border border-[var(--border)] text-[var(--muted)] font-semibold text-[14px] hover:text-[var(--text)] transition-colors"
                >
                  {t('Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={isSavingLocation}
                  className="flex-1 h-11 rounded-[12px] bg-[var(--accent)] text-[var(--accent-contrast)] font-bold text-[14px] flex items-center justify-center gap-2 hover:brightness-110 transition-all disabled:opacity-50"
                >
                  {isSavingLocation ? (
                    <>
                      <i className="ph ph-spinner animate-spin"></i>
                      <span>{t('Saving...')}</span>
                    </>
                  ) : (
                    <span>{t('Save Branch')}</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* BRANCH DELETE CONFIRM MODAL */}
      {deleteConfirmLocation && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overscroll-contain">
          <div className="bg-surface-2 border border-red-300 dark:border-red-900/60 rounded-[22px] max-w-sm w-full p-6 shadow-2xl space-y-4 text-center text-[var(--text)] animate-fade-in">
            <div className="w-12 h-12 rounded-full bg-red-100 dark:bg-red-950/70 text-red-600 dark:text-red-400 flex items-center justify-center mx-auto text-2xl">
              <i className="ph ph-warning-octagon"></i>
            </div>
            <div>
              <h3 className="font-display text-[20px] font-bold text-[var(--text)] mb-1">
                {t('Delete Branch')}
              </h3>
              <p className="text-[14px] text-[var(--muted)]">
                {t('Are you sure you want to delete this branch?')}
              </p>
              <p className="font-display text-[17px] font-bold text-[var(--accent)] mt-2">
                {deleteConfirmLocation.name}
              </p>
              <p className="text-[12px] text-red-500 dark:text-red-400 mt-1">
                {t('This action cannot be undone.')}
              </p>
            </div>
            <div className="flex gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setDeleteConfirmLocation(null)}
                className="flex-1 h-10 rounded-[12px] border border-[var(--border)] text-[var(--muted)] font-semibold text-[13px] hover:text-[var(--text)] transition-colors"
              >
                {t('Cancel')}
              </button>
              <button
                type="button"
                disabled={isDeletingLocation}
                onClick={handleDeleteBranch}
                className="flex-1 h-10 rounded-[12px] bg-red-600 text-white font-bold text-[13px] hover:bg-red-700 transition-colors disabled:opacity-50"
              >
                {isDeletingLocation ? t('Saving...') : t('Delete')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PAYMENT ACCOUNT DELETE CONFIRM MODAL */}
      {deleteConfirmAccount && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overscroll-contain">
          <div className="bg-surface-2 border border-red-300 dark:border-red-900/60 rounded-[22px] max-w-sm w-full p-6 shadow-2xl space-y-4 text-center text-[var(--text)] animate-fade-in">
            <div className="w-12 h-12 rounded-full bg-red-100 dark:bg-red-950/70 text-red-600 dark:text-red-400 flex items-center justify-center mx-auto text-2xl">
              <i className="ph ph-warning-octagon"></i>
            </div>
            <div>
              <h3 className="font-display text-[20px] font-bold text-[var(--text)] mb-1">
                {t('Delete Payment Account')}
              </h3>
              <p className="text-[14px] text-[var(--muted)]">
                {t('Are you sure you want to delete this payment account?')}
              </p>
              <p className="font-display text-[17px] font-bold text-[var(--accent)] mt-2">
                {deleteConfirmAccount.account_name} ({deleteConfirmAccount.account_number})
              </p>
              <p className="text-[12px] text-red-500 dark:text-red-400 mt-1">
                {t('This action cannot be undone.')}
              </p>
            </div>
            <div className="flex gap-2.5 pt-2">
              <button
                type="button"
                disabled={isDeletingAccount}
                onClick={() => setDeleteConfirmAccount(null)}
                className="flex-1 h-10 rounded-[12px] border border-[var(--border)] text-[var(--muted)] font-semibold text-[13px] hover:text-[var(--text)] transition-colors cursor-pointer"
              >
                {t('Cancel')}
              </button>
              <button
                type="button"
                disabled={isDeletingAccount}
                onClick={handleConfirmDeleteAccount}
                className="flex-1 h-10 rounded-[12px] bg-red-600 text-white font-bold text-[13px] hover:bg-red-700 transition-colors disabled:opacity-50 cursor-pointer"
              >
                {isDeletingAccount ? t('Saving...') : t('Delete')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PAYMENT ACCOUNT ADD / EDIT MODAL */}
      {isAccountModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto overscroll-contain">
          <div className="bg-surface-2 border border-[var(--border)] rounded-[22px] max-w-md w-full p-6 shadow-2xl space-y-4 my-auto max-h-[90vh] overflow-y-auto overscroll-contain text-[var(--text)] animate-fade-in">
            <div className="flex items-center justify-between pb-3 border-b border-[var(--border)]">
              <h3 className="font-display text-[20px] text-[var(--text)]">
                {editingAccount ? t('Edit Payment Account', 'የክፍያ ሂሳብ አርትዕ') : t('Add Payment Account', 'አዲስ የክፍያ ሂሳብ ጨምር')}
              </h3>
              <button
                type="button"
                onClick={() => setIsAccountModalOpen(false)}
                className="w-8 h-8 rounded-full border border-[var(--border)] flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] transition-colors cursor-pointer"
              >
                <i className="ph ph-x"></i>
              </button>
            </div>

            <form onSubmit={handleSaveAccount} className="space-y-4">
              <div>
                <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                  {t('Payment Method / Provider')} <span className="text-red-500">*</span>
                </label>
                <select
                  value={accountForm.method}
                  onChange={(e) => setAccountForm({ ...accountForm, method: e.target.value })}
                  className="w-full h-11 px-3.5 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[14px] focus:border-[var(--accent)] focus:outline-none"
                >
                  <option value="telebirr">Telebirr (ቴሌብር)</option>
                  <option value="cbebirr">Commercial Bank of Ethiopia / CBE Birr (ንግድ ባንክ)</option>
                  <option value="awashbirr">Awash Bank / Awash Birr (አዋሽ ባንክ)</option>
                  <option value="ebirr">E-Birr (ኢ-ብር)</option>
                  <option value="mpesa">M-Pesa</option>
                  <option value="other">{t('Other Bank / Wallet')}</option>
                </select>
              </div>

              <div>
                <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                  {t('Account / Business Name')} <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={accountForm.account_name}
                  onChange={(e) => setAccountForm({ ...accountForm, account_name: e.target.value })}
                  placeholder="e.g. Buna Hub Coffee PLC"
                  className="w-full h-11 px-4 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[14px] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                  {t('Account Number or Mobile Number')} <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={accountForm.account_number}
                  onChange={(e) => setAccountForm({ ...accountForm, account_number: e.target.value })}
                  placeholder="e.g. 100012345678 or 0911223344"
                  className="w-full h-11 px-4 rounded-[12px] bg-surface border border-[var(--border)] font-mono text-[14.5px] font-bold text-[var(--accent)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                  {t('Bank / Wallet Label (Optional)')}
                </label>
                <input
                  type="text"
                  value={accountForm.bank_name}
                  onChange={(e) => setAccountForm({ ...accountForm, bank_name: e.target.value })}
                  placeholder="e.g. Commercial Bank of Ethiopia"
                  className="w-full h-11 px-4 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[14px] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[12.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1.5">
                  {t('Payment Instructions for Customer')}
                </label>
                <textarea
                  rows={2}
                  value={accountForm.instructions}
                  onChange={(e) => setAccountForm({ ...accountForm, instructions: e.target.value })}
                  placeholder="e.g. Transfer the total amount via Telebirr and submit your confirmation code below."
                  className="w-full p-3 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[13px] focus:border-[var(--accent)] focus:outline-none resize-none"
                />
              </div>

              <div className="flex items-center gap-2 pt-1">
                <input
                  type="checkbox"
                  id="account_is_active"
                  checked={accountForm.is_active}
                  onChange={(e) => setAccountForm({ ...accountForm, is_active: e.target.checked })}
                  className="w-4 h-4 rounded text-[var(--accent)] focus:ring-[var(--accent)] cursor-pointer"
                />
                <label htmlFor="account_is_active" className="text-[13px] font-medium text-[var(--text)] cursor-pointer">
                  {t('Active (visible to customers during checkout)')}
                </label>
              </div>

              <div className="flex gap-3 pt-3 border-t border-[var(--border)]">
                <button
                  type="button"
                  onClick={() => setIsAccountModalOpen(false)}
                  className="flex-1 h-11 rounded-[12px] border border-[var(--border)] text-[var(--muted)] font-semibold text-[14px] hover:text-[var(--text)] transition-colors cursor-pointer"
                >
                  {t('Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={isSavingAccount}
                  className="flex-1 h-11 rounded-[12px] bg-[var(--accent)] text-[var(--accent-contrast)] font-bold text-[14px] flex items-center justify-center gap-2 hover:brightness-110 transition-all disabled:opacity-50 cursor-pointer shadow-sm"
                >
                  {isSavingAccount ? (
                    <>
                      <i className="ph ph-spinner animate-spin"></i>
                      <span>{t('Saving...')}</span>
                    </>
                  ) : (
                    <span>{editingAccount ? t('Save Changes') : t('Add Account')}</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* RECEIPT / KITCHEN TICKET MODAL */}
      {selectedReceiptOrder && (
        <ReceiptModal
          onClose={() => setSelectedReceiptOrder(null)}
          mode={receiptMode}
          order={{
            ...selectedReceiptOrder,
            estimated_prep_minutes: selectedReceiptOrder.estimated_prep_minutes ?? undefined,
          }}
        />
      )}

      {/* PAYMENT REFUND MODAL (FR-P8) */}
      {refundOrder && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overscroll-contain animate-fade-in"
          onClick={() => { if (!isRefundingPayment) setRefundOrder(null); }}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="bg-surface-2 border border-purple-500/35 rounded-[22px] max-w-md w-full p-5 sm:p-6 shadow-2xl space-y-4 text-[var(--text)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
              <h3 className="font-display text-lg font-bold">{t('Issue Refund')} · #{refundOrder.order_number}</h3>
              <button
                type="button"
                disabled={isRefundingPayment}
                onClick={() => setRefundOrder(null)}
                className="w-8 h-8 rounded-full border border-[var(--border)] flex items-center justify-center text-[var(--muted)] cursor-pointer"
              >
                <i className="ph ph-x"></i>
              </button>
            </div>
            <p className="text-xs text-[var(--muted)]">
              {t('Amount')}: <strong className="text-[var(--text)]">{refundOrder.total_amount_etb} {birr}</strong>
            </p>
            <div>
              <label className="block text-xs font-bold uppercase text-[var(--muted)] mb-1">{t('Refund Reason')}</label>
              <textarea
                rows={3}
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                className="w-full p-3 rounded-xl bg-surface border border-[var(--border)] text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
            <div className="flex gap-2.5 pt-2">
              <button
                type="button"
                disabled={isRefundingPayment}
                onClick={() => setRefundOrder(null)}
                className="flex-1 h-10 rounded-xl border border-[var(--border)] text-xs font-semibold text-[var(--muted)] cursor-pointer"
              >
                {t('Cancel')}
              </button>
              <button
                type="button"
                disabled={isRefundingPayment}
                onClick={() => void handleRefundPayment()}
                className="flex-1 h-10 rounded-xl bg-purple-600 text-white text-xs font-bold hover:bg-purple-700 disabled:opacity-50 cursor-pointer"
              >
                {isRefundingPayment ? t('Processing...') : t('Confirm Refund')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CUSTOMER ORDER HISTORY MODAL (FR-D13) */}
      {selectedCustomerHistory && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overscroll-contain animate-fade-in"
          onClick={() => setSelectedCustomerHistory(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="bg-surface-2 border border-[var(--border)] rounded-[22px] max-w-2xl w-full p-5 sm:p-6 shadow-2xl space-y-4 max-h-[85vh] overflow-y-auto text-[var(--text)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
              <div>
                <h3 className="font-display text-lg font-bold">
                  {selectedCustomerHistory.customer.first_name || selectedCustomerHistory.customer.username}
                </h3>
                <p className="text-xs text-[var(--muted)]">
                  {selectedCustomerHistory.customer.email} · {selectedCustomerHistory.customer.loyalty_points} pts
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedCustomerHistory(null)}
                className="w-8 h-8 rounded-full border border-[var(--border)] flex items-center justify-center text-[var(--muted)] cursor-pointer"
              >
                <i className="ph ph-x"></i>
              </button>
            </div>
            {isLoadingCustomerHistory ? (
              <p className="py-6 text-center text-sm text-[var(--muted)]">{t('Loading customer orders...')}</p>
            ) : selectedCustomerHistory.orders.length === 0 ? (
              <p className="py-6 text-center text-sm text-[var(--muted)]">{t('No orders placed yet.')}</p>
            ) : (
              <div className="space-y-2.5">
                {selectedCustomerHistory.orders.map((ord) => (
                  <div key={ord.id} className="p-3 rounded-xl bg-surface border border-[var(--border)] flex items-center justify-between gap-3 text-xs">
                    <div>
                      <p className="font-mono font-bold text-[var(--text)]">#{ord.order_number}</p>
                      <p className="text-[var(--muted)]">{formatDateTimeForLanguage(ord.created_at, language)} · {ord.status}</p>
                    </div>
                    <span className="font-mono font-bold text-[var(--accent)]">
                      {Number(ord.total_amount_etb).toFixed(2)} {birr}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* PAYMENT REJECTION MODAL */}
      {rejectOrder && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto overscroll-contain animate-fade-in"
          onClick={() => {
            if (!isRejectingPayment) setRejectOrder(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="bg-surface-2 border border-red-500/30 rounded-[22px] max-w-md w-full p-5 sm:p-6 shadow-2xl space-y-4 my-auto max-h-[90vh] overflow-y-auto overscroll-contain text-[var(--text)] relative"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-[var(--border)]">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-red-500/15 border border-red-500/30 text-red-600 dark:text-red-400 flex items-center justify-center shrink-0">
                  <i className="ph ph-x-circle text-2xl font-bold"></i>
                </div>
                <div>
                  <h3 className="font-display font-bold text-[18px] text-[var(--text)]">
                    {t('Reject Payment')}
                  </h3>
                  <p className="text-[12px] text-[var(--muted)]">
                    {t('Order')} #{rejectOrder.id} • <span className="font-semibold text-[var(--text)]">{rejectOrder.total_amount_etb} {birr}</span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isRejectingPayment}
                onClick={() => setRejectOrder(null)}
                className="w-8 h-8 rounded-full border border-[var(--border)] flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] hover:bg-surface-3 transition-colors cursor-pointer"
                title={t('Close')}
              >
                <i className="ph ph-x text-base"></i>
              </button>
            </div>

            {/* Order & Payment Summary Card */}
            <div className="p-3 rounded-xl bg-surface border border-[var(--border)] text-xs space-y-1.5">
              <div className="flex justify-between items-center">
                <span className="text-[var(--muted)]">{t('Customer:')}</span>
                <span className="font-semibold text-[var(--text)]">{rejectOrder.contact_name || t('Guest')}</span>
              </div>
              {rejectOrder.contact_phone && (
                <div className="flex justify-between items-center">
                  <span className="text-[var(--muted)]">{t('Phone:')}</span>
                  <span className="font-mono text-[var(--text)]">{rejectOrder.contact_phone}</span>
                </div>
              )}
              {rejectOrder.latest_payment?.payment_method && (
                <div className="flex justify-between items-center">
                  <span className="text-[var(--muted)]">{t('Payment Method:')}</span>
                  <span className="font-semibold uppercase text-[var(--accent)]">
                    {t(PAYMENT_LABELS[rejectOrder.latest_payment.payment_method] || rejectOrder.latest_payment.payment_method)}
                  </span>
                </div>
              )}
              {(rejectOrder.latest_payment?.transaction_reference || rejectOrder.latest_payment?.tx_ref) && (
                <div className="flex justify-between items-center pt-1 border-t border-[var(--border)]">
                  <span className="text-[var(--muted)]">{t('Submitted Reference:')}</span>
                  <span className="font-mono text-[11px] font-bold text-[var(--accent)] truncate max-w-[200px]" title={rejectOrder.latest_payment.transaction_reference || rejectOrder.latest_payment.tx_ref}>
                    {rejectOrder.latest_payment.transaction_reference || rejectOrder.latest_payment.tx_ref}
                  </span>
                </div>
              )}
            </div>

            {/* Quick Reason Chips */}
            <div className="space-y-1.5">
              <label className="block text-[11.5px] font-bold text-[var(--muted)] uppercase tracking-wider">
                {t('Select quick reason:')}
              </label>
              <div className="flex flex-wrap gap-1.5">
                {[
                  { label: t('Payment verification failed.'), text: t('Payment verification failed.') },
                  { label: t('Funds not received in account'), text: t('Funds not received in cafe account.') },
                  { label: t('Invalid transaction reference'), text: t('Invalid or unreadable transaction reference / receipt slip.') },
                  { label: t('Incorrect transfer amount'), text: t('Transfer amount does not match order total.') },
                  { label: t('Order cancelled by customer'), text: t('Customer requested order cancellation.') },
                ].map((item, idx) => {
                  const isSelected = rejectReason === item.text;
                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setRejectReason(item.text)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-all cursor-pointer border ${
                        isSelected
                          ? 'bg-red-500/20 text-red-700 dark:text-red-300 border-red-500/50 shadow-sm'
                          : 'bg-surface border-[var(--border)] text-[var(--muted)] hover:text-[var(--text)] hover:border-red-500/30'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Rejection Reason Textarea */}
            <div className="space-y-1.5">
              <label className="block text-[12px] font-bold text-[var(--text)]">
                {t('Enter rejection reason:')}{' '}
                <span className="text-red-500">*</span>
              </label>
              <textarea
                rows={3}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder={t('Enter rejection reason:')}
                className="w-full px-3.5 py-2.5 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[13px] focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500/30 resize-none transition-colors"
              />
              <p className="text-[11px] text-[var(--muted)] flex items-center gap-1.5">
                <i className="ph ph-info text-[13px] text-red-500/80"></i>
                <span>{t('This reason will be recorded and shown to the customer.')}</span>
              </p>
            </div>

            {/* Action Buttons */}
            <div className="flex gap-2.5 pt-2">
              <button
                type="button"
                disabled={isRejectingPayment}
                onClick={() => setRejectOrder(null)}
                className="flex-1 h-10 rounded-[12px] border border-[var(--border)] hover:bg-surface-3 text-[var(--text)] font-semibold text-[13px] transition-colors cursor-pointer disabled:opacity-50"
              >
                {t('Cancel')}
              </button>
              <button
                type="button"
                disabled={isRejectingPayment || !rejectReason.trim()}
                onClick={handleConfirmRejectPayment}
                className="flex-1 h-10 rounded-[12px] bg-red-600 hover:bg-red-700 text-white font-bold text-[13px] flex items-center justify-center gap-2 transition-all shadow-md cursor-pointer disabled:opacity-50"
              >
                {isRejectingPayment ? (
                  <>
                    <i className="ph ph-spinner animate-spin text-base"></i>
                    <span>{t('Rejecting...')}</span>
                  </>
                ) : (
                  <>
                    <i className="ph ph-x-circle text-base"></i>
                    <span>{t('Confirm Rejection')}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CUSTOMER PAYMENT RECEIPT VIEWER MODAL */}
      {viewingReceipt && (() => {
        const order = viewingReceipt.order;
        const bVerification = bankVerificationResults[order.id] || order.latest_payment?.bank_verification;
        const isBankVerified = bVerification?.verified || order.latest_payment?.gateway_status === 'verified';
        const isPdf = viewingReceipt.type === 'pdf';

        return (
          <div
            className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 overflow-y-auto overscroll-contain animate-fade-in"
            onClick={() => setViewingReceipt(null)}
          >
            <div
              role="dialog"
              aria-modal="true"
              className="bg-surface-2 border border-[var(--border)] rounded-[24px] max-w-2xl w-full p-4 sm:p-6 shadow-2xl text-[var(--text)] relative my-auto max-h-[92vh] flex flex-col space-y-4"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Header */}
              <div className="flex items-start justify-between gap-3 pb-3 border-b border-[var(--border)] shrink-0">
                <div className="flex items-center gap-3">
                  <div className={`w-11 h-11 rounded-2xl flex items-center justify-center text-2xl font-bold shrink-0 ${
                    isPdf ? 'bg-red-500/15 text-red-500 border border-red-500/30' : 'bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]/30'
                  }`}>
                    <i className={`ph ${isPdf ? 'ph-file-pdf' : 'ph-image'}`}></i>
                  </div>
                  <div>
                    <h3 className="font-display font-bold text-[18px] text-[var(--text)] flex items-center gap-2">
                      <span>{t('Customer Payment Receipt', 'የደንበኛ ክፍያ ደረሰኝ')}</span>
                      <span className="font-mono text-xs px-2 py-0.5 rounded-full bg-surface border border-[var(--border)]">
                        #{order.order_number}
                      </span>
                    </h3>
                    <p className="text-[12px] text-[var(--muted)] flex items-center gap-2 mt-0.5">
                      <span>{t(PAYMENT_LABELS[order.latest_payment?.payment_method || ''] || order.latest_payment?.payment_method || 'Transfer')}</span>
                      <span>•</span>
                      <strong className="text-[var(--accent)] font-bold">{order.total_amount_etb} {birr}</strong>
                      <span>•</span>
                      <span className="capitalize">{order.contact_name}</span>
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setViewingReceipt(null)}
                  className="w-8 h-8 rounded-full border border-[var(--border)] flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] hover:bg-surface-3 transition-colors cursor-pointer"
                  title={t('Close')}
                >
                  <i className="ph ph-x text-base"></i>
                </button>
              </div>

              {/* Bank Verification Badge / Details */}
              {isBankVerified && bVerification ? (
                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs shrink-0 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5 text-[12.5px]">
                      <i className="ph ph-shield-check text-base"></i>
                      {t('Verified by Bank at Source')} ({bVerification.provider || 'Bank'})
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-emerald-500/20 text-emerald-800 dark:text-emerald-300">
                      {t('Bank Verified')}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 font-mono text-[11px] pt-1 border-t border-emerald-500/20">
                    <div>
                      <span className="text-[var(--muted)] font-sans text-[10px] block">{t('Payer Name')}:</span>
                      <span className="font-semibold text-[var(--text)]">{bVerification.payer_name || 'N/A'}</span>
                    </div>
                    <div>
                      <span className="text-[var(--muted)] font-sans text-[10px] block">{t('Bank Reference')}:</span>
                      <span className="font-semibold text-[var(--accent)] truncate block">{bVerification.reference || 'N/A'}</span>
                    </div>
                    <div>
                      <span className="text-[var(--muted)] font-sans text-[10px] block">{t('Amount')}:</span>
                      <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                        {bVerification.amount_etb || order.total_amount_etb} {birr}
                        {bVerification.amount_matches && <span className="ml-1 font-sans text-[10px]">✓ {t('Matches Order')}</span>}
                      </span>
                    </div>
                    {bVerification.payment_date && (
                      <div>
                        <span className="text-[var(--muted)] font-sans text-[10px] block">{t('Date')}:</span>
                        <span className="text-[var(--text)] truncate block">{bVerification.payment_date}</span>
                      </div>
                    )}
                  </div>
                </div>
              ) : bVerification && !bVerification.verified ? (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs shrink-0 space-y-1">
                  <div className="flex items-center gap-1.5 font-bold text-amber-800 dark:text-amber-300 text-[12px]">
                    <i className="ph ph-warning-octagon text-base text-amber-600"></i>
                    <span>{t('Bank Verification Unconfirmed')}</span>
                  </div>
                  <p className="text-[11px] text-amber-900/90 dark:text-amber-200/90 font-sans">
                    {language === 'am' && bVerification.message_am ? bVerification.message_am : (bVerification.message || bVerification.error || t('Bank verification could not confirm receipt.'))}
                  </p>
                  <p className="text-[10.5px] text-[var(--muted)] pt-0.5">
                    {t('Please inspect the uploaded document below to manually verify and approve.')}
                  </p>
                </div>
              ) : null}

              {/* Document Reference Info */}
              <div className="p-2.5 rounded-xl bg-surface border border-[var(--border)] text-xs flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-1.5 font-mono text-[11.5px] truncate max-w-sm">
                  <span className="text-[var(--muted)] font-sans">{t('Transaction Ref:')}</span>
                  <strong className="text-[var(--accent)] select-all truncate">
                    {order.latest_payment?.transaction_reference || order.latest_payment?.tx_ref || 'N/A'}
                  </strong>
                </div>
                <a
                  href={viewingReceipt.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-3 py-1 rounded-lg text-xs font-bold bg-surface-3 border border-[var(--border)] hover:border-[var(--accent)] text-[var(--text)] transition-colors cursor-pointer shrink-0"
                >
                  <i className="ph ph-arrow-square-out text-sm"></i>
                  <span>{t('Open Full Screen / Download')}</span>
                </a>
              </div>

              {/* Receipt Preview Body (Image / PDF) */}
              <div className="flex-1 overflow-y-auto overscroll-contain rounded-xl border border-[var(--border)] bg-surface p-2 flex items-center justify-center min-h-[300px]">
                {isPdf ? (
                  <iframe
                    src={viewingReceipt.url}
                    className="w-full h-[52vh] rounded-lg border-0 bg-white"
                    title="PDF Receipt Document"
                  />
                ) : (
                  <div className="w-full flex items-center justify-center p-2">
                    <img
                      src={viewingReceipt.url}
                      alt="Customer Receipt Preview"
                      className="max-h-[52vh] max-w-full object-contain rounded-lg shadow-md cursor-zoom-in"
                      onClick={() => window.open(viewingReceipt.url, '_blank')}
                      title={t('Click to open in new tab')}
                    />
                  </div>
                )}
              </div>

              {/* Footer Actions */}
              <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-[var(--border)] shrink-0">
                <div className="flex items-center gap-2">
                  {order.status === 'PENDING_PAYMENT' && (
                    <>
                      <button
                        type="button"
                        disabled={isVerifyingBank === order.id}
                        onClick={() => handleVerifyBankPayment(order, false)}
                        className="h-9 px-3.5 rounded-[10px] bg-sky-600 hover:bg-sky-700 text-white font-bold text-[12px] flex items-center gap-1.5 transition-all shadow-sm cursor-pointer disabled:opacity-50"
                      >
                        {isVerifyingBank === order.id ? (
                          <i className="ph ph-spinner animate-spin text-base"></i>
                        ) : (
                          <i className="ph ph-shield-check text-base"></i>
                        )}
                        <span>{t('Verify with Bank')}</span>
                      </button>
                      <button
                        type="button"
                        disabled={isApprovingPayment === order.id}
                        onClick={async () => {
                          await handleApprovePayment(order.latest_payment?.id, order.id);
                          setViewingReceipt(null);
                        }}
                        className="h-9 px-4 rounded-[10px] bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[12px] flex items-center gap-1.5 transition-all shadow-sm cursor-pointer disabled:opacity-50"
                      >
                        {isApprovingPayment === order.id ? (
                          <i className="ph ph-spinner animate-spin text-base"></i>
                        ) : (
                          <i className="ph ph-check-circle text-base"></i>
                        )}
                        <span>{t('Approve Payment')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setViewingReceipt(null);
                          openRejectPaymentModal(order);
                        }}
                        className="h-9 px-3 rounded-[10px] border border-red-300 text-red-700 hover:bg-red-100 dark:border-red-900 dark:text-red-400 font-bold text-[12px] transition-colors cursor-pointer"
                      >
                        {t('Reject')}
                      </button>
                    </>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setViewingReceipt(null)}
                  className="h-9 px-4 rounded-[10px] border border-[var(--border)] text-[var(--muted)] hover:text-[var(--text)] font-semibold text-[13px] transition-colors cursor-pointer ml-auto"
                >
                  {t('Close')}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* STAFF ADD / EDIT MODAL */}
      {isStaffModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto overscroll-contain"
          onClick={() => { if (!isSavingStaff) setIsStaffModalOpen(false); }}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="bg-surface-2 border border-[var(--border)] rounded-[22px] max-w-lg w-full p-6 shadow-2xl space-y-4 my-auto max-h-[90vh] overflow-y-auto overscroll-contain text-[var(--text)] animate-fade-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-[var(--border)]">
              <h3 className="font-display text-[20px] text-[var(--text)]">
                {editingStaff
                  ? t('Edit Staff Member', 'የሠራተኛ መለያ አሻሽል')
                  : t('Add Staff Member', 'አዲስ ሠራተኛ ጨምር')}
              </h3>
              <button
                type="button"
                onClick={() => setIsStaffModalOpen(false)}
                className="w-8 h-8 rounded-full border border-[var(--border)] flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] transition-colors cursor-pointer"
              >
                <i className="ph ph-x"></i>
              </button>
            </div>

            {staffFormError && (
              <div className="p-3 rounded-[12px] bg-red-50 border border-red-300 text-red-800 dark:bg-red-950/70 dark:border-red-500/40 dark:text-red-200 text-[12.5px] flex items-start gap-2">
                <i className="ph ph-warning-circle text-base shrink-0 mt-0.5"></i>
                <span>{staffFormError}</span>
              </div>
            )}

            <form onSubmit={handleSaveStaff} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-[11.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1">
                    {t('First Name', 'የመጀመሪያ ስም')}
                  </label>
                  <input
                    type="text"
                    value={staffForm.first_name}
                    onChange={(e) => setStaffForm({ ...staffForm, first_name: e.target.value })}
                    placeholder={t('e.g. Selam', 'ለምሳሌ ሰላም')}
                    className="w-full h-10 px-3.5 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[13.5px] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1">
                    {t('Last Name', 'የአባት ስም')}
                  </label>
                  <input
                    type="text"
                    value={staffForm.last_name}
                    onChange={(e) => setStaffForm({ ...staffForm, last_name: e.target.value })}
                    placeholder={t('e.g. Tadesse', 'ለምሳሌ ታደሰ')}
                    className="w-full h-10 px-3.5 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[13.5px] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-[11.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1">
                    {t('Email')} <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="email"
                    required
                    value={staffForm.email}
                    onChange={(e) => setStaffForm({ ...staffForm, email: e.target.value })}
                    placeholder="staff@gmail.com"
                    className="w-full h-10 px-3.5 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[13.5px] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1">
                    {t('Phone Number')}
                  </label>
                  <input
                    type="tel"
                    value={staffForm.phone}
                    onChange={(e) => setStaffForm({ ...staffForm, phone: e.target.value })}
                    placeholder="+251911223344"
                    className="w-full h-10 px-3.5 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[13.5px] focus:border-[var(--accent)] focus:outline-none font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-[11.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1">
                    {t('Username')}
                  </label>
                  <input
                    type="text"
                    value={staffForm.username}
                    onChange={(e) => setStaffForm({ ...staffForm, username: e.target.value })}
                    placeholder={editingStaff ? staffForm.username : t('Auto from email if blank', 'ባዶ ከሆነ ከኢሜይል ይወሰዳል')}
                    className="w-full h-10 px-3.5 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[13.5px] focus:border-[var(--accent)] focus:outline-none font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1">
                    {t('Role')} <span className="text-red-500">*</span>
                  </label>
                  <select
                    value={staffForm.role}
                    disabled={Boolean(editingStaff && editingStaff.id === user.id)}
                    onChange={(e) => setStaffForm({ ...staffForm, role: e.target.value as 'ADMIN' | 'MANAGER' | 'CUSTOMER' })}
                    className="w-full h-10 px-3 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[13.5px] focus:border-[var(--accent)] focus:outline-none disabled:opacity-60"
                  >
                    <option value="MANAGER">{t('Manager / Staff', 'ሥራ አስኪያጅ / ሠራተኛ')}</option>
                    <option value="ADMIN">{t('System Administrator', 'ዋና አስተዳዳሪ')}</option>
                    {editingStaff && (
                      <option value="CUSTOMER">{t('Customer (Demote)', 'ደንበኛ (ዝቅ አድርግ)')}</option>
                    )}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11.5px] font-bold text-[var(--muted)] uppercase tracking-wider mb-1">
                  {t('Password')} {!editingStaff && <span className="text-red-500">*</span>}
                </label>
                <input
                  type="password"
                  required={!editingStaff}
                  minLength={6}
                  value={staffForm.password}
                  onChange={(e) => setStaffForm({ ...staffForm, password: e.target.value })}
                  placeholder={
                    editingStaff
                      ? t('Leave blank to keep current password', 'የአሁኑን የይለፍ ቃል ለመተው ባዶ ይተዉት')
                      : t('Minimum 6 characters', 'ቢያንስ 6 ፊደላት')
                  }
                  className="w-full h-10 px-3.5 rounded-[12px] bg-surface border border-[var(--border)] text-[var(--text)] text-[13.5px] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <label className="flex items-center gap-2.5 cursor-pointer text-[13.5px] font-medium text-[var(--text)] pt-1">
                <input
                  type="checkbox"
                  disabled={Boolean(editingStaff && editingStaff.id === user.id)}
                  checked={staffForm.is_active}
                  onChange={(e) => setStaffForm({ ...staffForm, is_active: e.target.checked })}
                  className="w-4 h-4 rounded text-[var(--accent)] focus:ring-0 cursor-pointer disabled:opacity-60"
                />
                <span>{t('Account Active (can sign in)', 'መለያው ንቁ ነው (መግባት ይችላል)')}</span>
              </label>

              <div className="flex gap-3 pt-3 border-t border-[var(--border)]">
                <button
                  type="button"
                  onClick={() => setIsStaffModalOpen(false)}
                  className="flex-1 h-11 rounded-[12px] border border-[var(--border)] text-[var(--muted)] font-semibold text-[14px] hover:text-[var(--text)] transition-colors cursor-pointer"
                >
                  {t('Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={isSavingStaff}
                  className="flex-1 h-11 rounded-[12px] bg-[var(--accent)] text-[var(--accent-contrast)] font-bold text-[14px] flex items-center justify-center gap-2 hover:brightness-110 transition-all disabled:opacity-50 cursor-pointer shadow-sm"
                >
                  {isSavingStaff ? (
                    <>
                      <i className="ph ph-spinner animate-spin"></i>
                      <span>{t('Saving...')}</span>
                    </>
                  ) : (
                    <span>{editingStaff ? t('Save Changes') : t('Create Staff Account', 'መለያ ፍጠር')}</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* STAFF DELETE CONFIRM MODAL */}
      {deleteConfirmStaff && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overscroll-contain"
          onClick={() => { if (!isDeletingStaff) setDeleteConfirmStaff(null); }}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="bg-surface-2 border border-red-300 dark:border-red-900/60 rounded-[22px] max-w-sm w-full p-6 shadow-2xl space-y-4 text-center text-[var(--text)] animate-fade-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-12 h-12 rounded-full bg-red-100 dark:bg-red-950/70 text-red-600 dark:text-red-400 flex items-center justify-center mx-auto text-2xl">
              <i className="ph ph-warning-octagon"></i>
            </div>
            <div>
              <h3 className="font-display text-[20px] font-bold text-[var(--text)] mb-1">
                {t('Delete Staff Account', 'የሠራተኛ መለያ ሰርዝ')}
              </h3>
              <p className="text-[13.5px] text-[var(--muted)]">
                {t(
                  'Are you sure you want to permanently delete this account? Consider deactivating instead to preserve login history.',
                  'ይህን መለያ በቋሚነት መሰረዝ ይፈልጋሉ? ከመሰረዝ ይልቅ ማገድን መምረጥ ይችላሉ።'
                )}
              </p>
              <p className="font-bold text-[15px] text-[var(--accent)] mt-2">
                {deleteConfirmStaff.email || deleteConfirmStaff.username}
              </p>
            </div>
            <div className="flex gap-3 pt-2">
              <button
                type="button"
                disabled={isDeletingStaff}
                onClick={() => setDeleteConfirmStaff(null)}
                className="flex-1 h-10 rounded-[12px] border border-[var(--border)] text-[var(--muted)] font-semibold text-[13.5px] hover:text-[var(--text)] cursor-pointer"
              >
                {t('Cancel')}
              </button>
              <button
                type="button"
                disabled={isDeletingStaff}
                onClick={handleConfirmDeleteStaff}
                className="flex-1 h-10 rounded-[12px] bg-red-600 hover:bg-red-700 text-white font-bold text-[13.5px] flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {isDeletingStaff ? <i className="ph ph-spinner animate-spin"></i> : <i className="ph ph-trash"></i>}
                <span>{t('Delete', 'ሰርዝ')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MOBILE STICKY BOTTOM NAVIGATION BAR */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-surface-2/95 backdrop-blur-md border-t border-[var(--border)] px-1 py-1.5 flex items-center justify-around shadow-2xl safe-area-inset-bottom">
        <button
          type="button"
          onClick={() => setActiveTab('dashboard')}
          className={`flex flex-col items-center justify-center flex-1 py-1 px-1 rounded-xl text-[10px] sm:text-[11px] font-semibold transition-all cursor-pointer ${
            activeTab === 'dashboard'
              ? 'text-[var(--accent)] bg-[var(--accent-soft)] font-bold'
              : 'text-[var(--muted)] hover:text-[var(--text)]'
          }`}
        >
          <i className="ph ph-chart-line-up text-[20px] mb-0.5"></i>
          <span>{t('Dashboard')}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab('orders');
            setFilterStatus('ALL');
            setOrderSearch('');
            setHighlightOrder(null);
          }}
          className={`relative flex flex-col items-center justify-center flex-1 py-1 px-1 rounded-xl text-[10px] sm:text-[11px] font-semibold transition-all cursor-pointer ${
            activeTab === 'orders'
              ? 'text-[var(--accent)] bg-[var(--accent-soft)] font-bold'
              : 'text-[var(--muted)] hover:text-[var(--text)]'
          }`}
        >
          <i className="ph ph-receipt text-[20px] mb-0.5"></i>
          <span>{t('Orders')}</span>
          {liveOrderCount > 0 && (
            <span className="absolute top-0.5 right-2 min-w-[17px] h-[17px] px-1 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-[9px] font-bold flex items-center justify-center shadow-sm">
              {liveOrderCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('menu')}
          className={`flex flex-col items-center justify-center flex-1 py-1 px-1 rounded-xl text-[10px] sm:text-[11px] font-semibold transition-all cursor-pointer ${
            activeTab === 'menu'
              ? 'text-[var(--accent)] bg-[var(--accent-soft)] font-bold'
              : 'text-[var(--muted)] hover:text-[var(--text)]'
          }`}
        >
          <i className="ph ph-list-dashes text-[20px] mb-0.5"></i>
          <span>{t('Menu')}</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('reservations')}
          className={`relative flex flex-col items-center justify-center flex-1 py-1 px-1 rounded-xl text-[10px] sm:text-[11px] font-semibold transition-all cursor-pointer ${
            activeTab === 'reservations'
              ? 'text-[var(--accent)] bg-[var(--accent-soft)] font-bold'
              : 'text-[var(--muted)] hover:text-[var(--text)]'
          }`}
        >
          <i className="ph ph-calendar-blank text-[20px] mb-0.5"></i>
          <span>{t('Tables')}</span>
          {reservations.filter(r => r.status === 'PENDING').length > 0 && (
            <span className="absolute top-0.5 right-2 min-w-[17px] h-[17px] px-1 rounded-full bg-blue-500 text-white text-[9px] font-bold flex items-center justify-center shadow-sm">
              {reservations.filter(r => r.status === 'PENDING').length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setIsMobileMoreOpen(true)}
          className={`flex flex-col items-center justify-center flex-1 py-1 px-1 rounded-xl text-[10px] sm:text-[11px] font-semibold transition-all cursor-pointer ${
            activeTab === 'customers' || activeTab === 'reports' || activeTab === 'cafe' || activeTab === 'staff' || isMobileMoreOpen
              ? 'text-[var(--accent)] bg-[var(--accent-soft)] font-bold'
              : 'text-[var(--muted)] hover:text-[var(--text)]'
          }`}
        >
          <i className="ph ph-dots-three-outline text-[20px] mb-0.5"></i>
          <span>{t('More')}</span>
        </button>
      </nav>

      {/* MOBILE "MORE" TOOLS BOTTOM SHEET MODAL */}
      {isMobileMoreOpen && (
        <div 
          className="fixed inset-0 z-50 flex flex-col justify-end bg-black/60 backdrop-blur-sm animate-fade-in md:hidden overscroll-contain"
          onClick={() => setIsMobileMoreOpen(false)}
        >
          <div 
            className="bg-surface-2 border-t border-[var(--border)] rounded-t-[24px] p-5 space-y-4 max-h-[85vh] overflow-y-auto overscroll-contain shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-[var(--border)]">
              <div className="flex items-center gap-2">
                <i className="ph ph-squares-four text-xl text-[var(--accent)]"></i>
                <h3 className="font-display text-[18px] font-bold text-[var(--text)]">{t('More Management Tools')}</h3>
              </div>
              <button 
                type="button"
                onClick={() => setIsMobileMoreOpen(false)} 
                className="w-8 h-8 rounded-full border border-[var(--border)] flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
              >
                <i className="ph ph-x text-base"></i>
              </button>
            </div>

            {/* Quick Navigation Items */}
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => { setActiveTab('customers'); setIsMobileMoreOpen(false); }}
                className={`w-full flex items-center gap-3 p-3 rounded-[14px] text-[15px] font-medium transition-colors cursor-pointer ${
                  activeTab === 'customers' ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-bold' : 'bg-surface border border-[var(--border)] text-[var(--text)]'
                }`}
              >
                <i className="ph ph-users text-xl text-[var(--accent)]"></i>
                <span>{t('Customers', 'ደንበኞች')}</span>
              </button>

              <button
                type="button"
                onClick={() => { setActiveTab('reports'); setIsMobileMoreOpen(false); }}
                className={`w-full flex items-center gap-3 p-3 rounded-[14px] text-[15px] font-medium transition-colors cursor-pointer ${
                  activeTab === 'reports' ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-bold' : 'bg-surface border border-[var(--border)] text-[var(--text)]'
                }`}
              >
                <i className="ph ph-chart-line-up text-xl text-[var(--accent)]"></i>
                <span>{t('Reports & Analytics')}</span>
              </button>

              <button
                type="button"
                onClick={() => { setActiveTab('cafe'); setIsMobileMoreOpen(false); }}
                className={`w-full flex items-center gap-3 p-3 rounded-[14px] text-[15px] font-medium transition-colors cursor-pointer ${
                  activeTab === 'cafe' ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-bold' : 'bg-surface border border-[var(--border)] text-[var(--text)]'
                }`}
              >
                <i className="ph ph-buildings text-xl text-[var(--accent)]"></i>
                <span>{t('Cafe & Branches')}</span>
              </button>

              {user.role === 'ADMIN' && (
                <button
                  type="button"
                  onClick={() => { setActiveTab('staff'); setIsMobileMoreOpen(false); }}
                  className={`w-full flex items-center gap-3 p-3 rounded-[14px] text-[15px] font-medium transition-colors cursor-pointer ${
                    activeTab === 'staff' ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-bold' : 'bg-surface border border-[var(--border)] text-[var(--text)]'
                  }`}
                >
                  <i className="ph ph-users-three text-xl text-[var(--accent)]"></i>
                  <span>{t('Staff & Roles', 'ሠራተኞች እና ሚናዎች')}</span>
                </button>
              )}
            </div>

            {/* Preferences (Language & Theme) & Store Link */}
            <div className="pt-2 border-t border-[var(--border)] space-y-3">
              <div className="flex items-center justify-between p-2.5 rounded-xl bg-surface border border-[var(--border)]">
                <span className="text-[13px] font-semibold text-[var(--muted)]">{t('Language & Theme')}</span>
                <div className="flex items-center gap-2">
                  <LanguageToggle className="h-9 px-3 rounded-full border border-[var(--border)] text-[13px] text-[var(--muted)]" />
                  <ThemeToggle className="h-9 w-9 shrink-0" />
                </div>
              </div>

              <Link
                href="/?welcome=1"
                className="w-full flex items-center justify-center gap-2 h-11 rounded-[14px] border border-[var(--border)] bg-surface text-[var(--text)] font-semibold text-[14px] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer"
              >
                <i className="ph ph-storefront text-lg"></i>
                <span>{t('View Customer Site')}</span>
              </Link>

              <div className="flex items-center gap-2 pt-1">
                <Link
                  href="/account?tab=profile"
                  onClick={() => setIsMobileMoreOpen(false)}
                  className="flex-1 flex items-center justify-center gap-2 h-11 rounded-[14px] border border-[var(--border)] bg-surface text-[var(--text)] font-semibold text-[13.5px] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer"
                >
                  <i className="ph ph-user-gear text-lg"></i>
                  <span>{t('Profile Settings')}</span>
                </Link>
                <button
                  type="button"
                  onClick={() => {
                    setIsMobileMoreOpen(false);
                    void logout();
                  }}
                  className="flex-1 flex items-center justify-center gap-2 h-11 rounded-[14px] border border-red-500/30 bg-red-500/10 text-red-500 dark:text-red-400 font-semibold text-[13.5px] hover:bg-red-500/20 transition-colors cursor-pointer"
                >
                  <i className="ph ph-sign-out text-lg"></i>
                  <span>{t('Sign Out')}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* EVENT / AD / DISCOUNT MODAL */}
      {isEventModalOpen && (
        <div
          className="fixed inset-0 z-[100] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto overscroll-contain"
          onClick={() => setIsEventModalOpen(false)}
        >
          <div
            className="bg-surface-2 border border-[var(--border)] rounded-[22px] max-w-lg w-full p-6 shadow-2xl space-y-4 my-auto max-h-[92vh] overflow-y-auto overscroll-contain"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-[var(--border)]">
              <h3 className="font-display text-[20px] text-[var(--text)]">
                {editingEvent ? t('Edit Event / Discount', 'ዝግጅት / ቅናሽ አርትዕ') : t('Create Event / Discount', 'አዲስ ዝግጅት / ቅናሽ ፍጠር')}
              </h3>
              <button
                type="button"
                onClick={() => setIsEventModalOpen(false)}
                className="w-8 h-8 rounded-full border border-[var(--border)] flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
              >
                <i className="ph ph-x text-base"></i>
              </button>
            </div>

            <form onSubmit={handleSaveEvent} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--muted)] mb-1">
                    {t('Type')}
                  </label>
                  <select
                    value={eventForm.kind}
                    onChange={(e) => setEventForm({ ...eventForm, kind: e.target.value as 'EVENT' | 'DISCOUNT' | 'AD' })}
                    className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-[13.5px]"
                  >
                    <option value="EVENT">{t('Event')}</option>
                    <option value="DISCOUNT">{t('Discount Offer')}</option>
                    <option value="AD">{t('Announcement / Ad')}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--muted)] mb-1">
                    {t('Badge Label')}
                  </label>
                  <input
                    type="text"
                    value={eventForm.badge_text}
                    onChange={(e) => setEventForm({ ...eventForm, badge_text: e.target.value })}
                    placeholder="e.g. 20% OFF, LIVE JAZZ"
                    className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-[13.5px]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--muted)] mb-1">
                  {t('Title')} *
                </label>
                <input
                  type="text"
                  required
                  value={eventForm.title}
                  onChange={(e) => setEventForm({ ...eventForm, title: e.target.value })}
                  placeholder="e.g. Weekend Buna Ceremony & 15% Off"
                  className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-[13.5px]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--muted)] mb-1">
                  {t('Description / Ad Copy')}
                </label>
                <textarea
                  rows={2}
                  value={eventForm.subtitle}
                  onChange={(e) => setEventForm({ ...eventForm, subtitle: e.target.value })}
                  placeholder="Details shown on homepage banner..."
                  className="w-full p-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-[13px] resize-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--muted)] mb-1">
                    {t('Discount %')}
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="90"
                    value={eventForm.discount_percent}
                    onChange={(e) => setEventForm({ ...eventForm, discount_percent: Number(e.target.value) || 0 })}
                    className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-[13.5px]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--muted)] mb-1">
                    {t('Promo Code')}
                  </label>
                  <input
                    type="text"
                    value={eventForm.promo_code}
                    onChange={(e) => setEventForm({ ...eventForm, promo_code: e.target.value.toUpperCase() })}
                    placeholder={t('Blank = auto-apply')}
                    className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-[13px] font-mono uppercase"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--muted)] mb-1">
                    {t('Min Order (ETB)')}
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={eventForm.min_order_etb}
                    onChange={(e) => setEventForm({ ...eventForm, min_order_etb: e.target.value })}
                    className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-[13.5px]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--muted)] mb-1">
                    {t('Starts At (Optional)')}
                  </label>
                  <input
                    type="datetime-local"
                    value={eventForm.starts_at}
                    onChange={(e) => setEventForm({ ...eventForm, starts_at: e.target.value })}
                    className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-[12.5px]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--muted)] mb-1">
                    {t('Ends At (Optional)')}
                  </label>
                  <input
                    type="datetime-local"
                    value={eventForm.ends_at}
                    onChange={(e) => setEventForm({ ...eventForm, ends_at: e.target.value })}
                    className="w-full h-10 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-[12.5px]"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--muted)]">
                    {t('Banner Image (Optional)')}
                  </label>
                  <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[var(--border)] bg-surface hover:border-[var(--accent)] text-[11.5px] font-semibold cursor-pointer">
                    <i className="ph ph-upload-simple text-sm text-[var(--accent)]"></i>
                    <span>{t('Upload Photo')}</span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        void handleEventBannerUpload(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>
                <input
                  type="text"
                  value={eventForm.image_url.startsWith('data:image/') ? '' : eventForm.image_url}
                  onChange={(e) => setEventForm({ ...eventForm, image_url: e.target.value })}
                  placeholder={eventForm.image_url.startsWith('data:image/') ? t('Uploaded banner saved (paste URL to replace)') : '/images/ethiopian_ceremony.jpg or https://...'}
                  className="w-full h-9 px-3 rounded-[10px] bg-surface border border-[var(--border)] text-[var(--text)] text-[12.5px] font-mono"
                />
              </div>

              <label className="flex items-center gap-2 text-[13px] font-medium text-[var(--text)] cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={eventForm.is_active}
                  onChange={(e) => setEventForm({ ...eventForm, is_active: e.target.checked })}
                  className="w-4 h-4 accent-[var(--accent)]"
                />
                <span>{t('Active (visible on storefront during schedule window)')}</span>
              </label>

              <div className="flex justify-end gap-2 pt-3 border-t border-[var(--border)]">
                <button
                  type="button"
                  onClick={() => setIsEventModalOpen(false)}
                  className="h-10 px-4 rounded-[10px] border border-[var(--border)] text-[13px] font-semibold cursor-pointer"
                >
                  {t('Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={isSavingEvent}
                  className="h-10 px-5 rounded-[10px] bg-[var(--accent)] text-[var(--accent-contrast)] text-[13px] font-bold hover:brightness-110 cursor-pointer disabled:opacity-50"
                >
                  {isSavingEvent ? t('Saving...') : t('Save')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ASK BUNA ASSISTANT */}
      <AssistantChat />
    </div>
  );
}
