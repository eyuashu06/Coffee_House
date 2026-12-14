'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLanguage } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import AuthModal from './AuthModal';
import CopyCodeButton from './CopyCodeButton';
import LanguageToggle from './LanguageToggle';

interface AssistantItem {
  id: number;
  name: string;
  category: string;
  price: string;
  description?: string;
  available: boolean;
  image_url?: string;
}

interface QuickAction {
  id: string;
  label_en: string;
  label_am: string;
  icon: string;
  query_en: string;
  query_am: string;
}

interface AssistantAction {
  action?: string;
  /** Set when the assistant needs an account before it can continue. */
  reason_en?: string;
  reason_am?: string;
  /** Which conversation to resume once the customer has signed in. */
  resume_intent?: string;
  order_number?: string;
  order?: { order_number?: string; total_etb?: number };
}

interface AssistantOrder {
  order_number: string;
  status_label?: string;
  total_etb: number;
  item_count: number;
}

interface ChatMessage {
  id: string;
  from: 'user' | 'assistant';
  en?: string;
  am?: string;
  queryLang?: string;
  error?: boolean;
  items?: AssistantItem[];
  reservations?: Record<string, unknown>[];
  orders?: AssistantOrder[];
  action?: AssistantAction;
}

const FALLBACK_QUICK_ACTIONS: QuickAction[] = [
  { id: 'menu', label_en: 'View Menu', label_am: 'ሜኑ ይመልከቱ', icon: '☕', query_en: 'Show me the menu', query_am: 'ሜኑውን አሳይኝ' },
  { id: 'food', label_en: 'Food', label_am: 'ምግብ', icon: '🍰', query_en: 'What food do you have?', query_am: 'ምን አይነት ምግብ አላችሁ?' },
  { id: 'drinks', label_en: 'Drinks', label_am: 'መጠጦች', icon: '🥤', query_en: 'What drinks are available?', query_am: 'ምን አይነት መጠጥ አላችሁ?' },
  { id: 'reservation', label_en: 'Make Reservation', label_am: 'ቦታ ማስያዝ', icon: '📅', query_en: 'I want to reserve a table', query_am: 'ቦታ ማስያዝ እፈልጋለሁ' },
  { id: 'order', label_en: 'Start an Order', label_am: 'ትዕዛዝ ጀምር', icon: '🧾', query_en: 'I would like to place an order', query_am: 'ትዕዛዝ ለመስጠት እፈልጋለሁ' },
  { id: 'prices', label_en: 'Check Prices', label_am: 'ዋጋ ይመልከቱ', icon: '💰', query_en: 'How much is Masala Chai Latte?', query_am: 'Masala Chai Latte ዋጋው ስንት ነው?' },
  { id: 'about', label_en: 'About Buna Hub', label_am: 'ስለ ቡና ሀብ', icon: 'ℹ️', query_en: 'What is Buna Hub?', query_am: 'ቡና ሀብ ምንድነው?' },
];

const GENERIC_ERROR = {
  en: "Sorry, I'm having trouble retrieving that information right now. Please try again shortly.",
  am: 'ይቅርታ፣ ያንን መረጃ አሁን ማግኘት አልቻልኩም። እባክዎን ትንሽ ቆይተው እንደገና ይሞክሩ።',
};

/** How long to wait for one attempt before giving up on it. */
const REQUEST_TIMEOUT_MS = 18000;
/** After this long the reply is probably a cold backend, so say so. */
const SLOW_HINT_MS = 3500;

/**
 * One assistant turn, with a timeout and a single retry for gateway wakeups.
 */
async function askAssistant(query: string, sessionId: string, language: 'en' | 'am'): Promise<Response> {
  let lastError: unknown = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await apiFetch('/api/v1/assistant/message/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, session_id: sessionId, language }),
        signal: controller.signal,
      });
      // A 502/503/504 is the proxy failing to reach a sleeping backend, which is
      // worth one more try; a real 4xx is not.
      if ([502, 503, 504].includes(res.status) && attempt === 0) {
        lastError = new Error(`upstream ${res.status}`);
        continue;
      }
      return res;
    } catch (err) {
      lastError = err;
    } finally {
      clearTimeout(timer);
    }
    // Small pause: the backend needs a moment to finish waking up.
    if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 1000));
  }

  throw lastError instanceof Error ? lastError : new Error('assistant request failed');
}

/**
 * What to say once the customer has signed in, to pick the interrupted
 * conversation back up. The backend still holds what they already told us, so
 * these do not repeat any details back to them.
 */
const RESUME_PROMPTS: Record<string, string> = {
  reservation_create: 'I am signed in now, please continue with my reservation',
  reservation_cancel: 'I am signed in now, please continue with cancelling',
  reservation_status: 'I am signed in now, please show my reservations',
  order_create: "I am signed in now, please place my order",
  order_status: 'I am signed in now, please show my orders',
  default: 'I am signed in now, please continue',
};

const RESUME_PROMPTS_AM: Record<string, string> = {
  reservation_create: 'አሁን በመለያዬ ገብቻለሁ፣ እባክዎን የቦታ ማስያዣዬን ይቀጥሉ።',
  reservation_cancel: 'አሁን በመለያዬ ገብቻለሁ፣ እባክዎን ማሰረዙን ይቀጥሉ።',
  reservation_status: 'አሁን በመለያዬ ገብቻለሁ፣ እባክዎን የቦታ ማስያዣዎቼን ያሳዩኝ።',
  order_create: 'አሁን በመለያዬ ገብቻለሁ፣ እባክዎን ትዕዛዜን ያስገቡ።',
  order_status: 'አሁን በመለያዬ ገብቻለሁ፣ እባክዎን ትዕዛዞቼን ያሳዩኝ።',
  default: 'አሁን በመለያዬ ገብቻለሁ፣ እባክዎን ይቀጥሉ።',
};

let messageCounter = 0;
const nextId = () => `m${Date.now()}-${messageCounter++}`;

export interface AssistantChatProps {
  onAddToCart?: (item: AssistantItem) => void;
  onOpenCart?: () => void;
}

const TRANSLITERATED_AMHARIC_WORDS = new Set([
  'tadiya', 'tadiyas', 'kemey', 'endet', 'endiet', 'endemin', 'dehina', 'dehna',
  'tena', 'minden', 'mindin', 'minder', 'mindenew', 'mindinew', 'menew',
  'sint', 'sintu', 'sintnew', 'yetew', 'yetnew', 'manew', 'lemin',
  'naw', 'nat', 'nech', 'nachehu', 'nachu', 'nen', 'neber', 'nebere',
  'alle', 'alew', 'aleh', 'alesh', 'alachu', 'alachehu', 'alachun', 'yelem',
  'feleku', 'felegi', 'felegie', 'felegu', 'efelegalehu', 'ifelegalehu',
  'asayegn', 'asayugn', 'asayun', 'nageregn', 'astawisegn', 'masyaz', 'asyaz',
  'mazaz', 'tizaz', 'ametalign', 'asgebalign',
  'eshi', 'ishi', 'betam', 'ameseginalew', 'ameseginalehu', 'amesegnalew',
  'megeb', 'migib', 'metet', 'waga', 'bota',
  'adrasha', 'kift', 'zig', 'tarik', 'tarikachehu', 'trapeza'
]);

const ENGLISH_QUERY_WORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'what', 'which', 'who', 'where',
  'when', 'why', 'how', 'much', 'many', 'do', 'does', 'did', 'can', 'could',
  'would', 'should', 'will', 'have', 'has', 'had', 'you', 'your', 'me', 'my',
  'we', 'our', 'for', 'of', 'to', 'in', 'on', 'at', 'with', 'about', 'show',
  'tell', 'want', 'need', 'order', 'reserve', 'book', 'table', 'menu', 'price',
  'prices', 'drink', 'drinks', 'food', 'coffee', 'tea', 'hours', 'open',
  'available', 'please', 'thanks', 'thank', 'hello', 'hi', 'hey', 'tomorrow',
  'today', 'name', 'people', 'guests', 'status', 'cancel', 'check', 'new', 'seat'
]);

function detectQueryLanguageClient(text: string, fallbackLang: 'en' | 'am'): 'en' | 'am' {
  if (!text) return fallbackLang;
  if (/[\u1200-\u137F]/.test(text)) return 'am';
  const tokens = text.toLowerCase().match(/[a-z]+/g) || [];
  if (tokens.length === 0) return fallbackLang;
  if (tokens.length === 1 && tokens[0] === 'selam') return 'am';
  const strongAm = tokens.filter(w => TRANSLITERATED_AMHARIC_WORDS.has(w)).length;
  const enHits = tokens.filter(w => ENGLISH_QUERY_WORDS.has(w)).length;
  if (strongAm >= 1 && enHits === 0) return 'am';
  if (strongAm >= 2 && strongAm > enHits) return 'am';
  if (enHits >= 1) return 'en';
  return fallbackLang;
}

export default function AssistantChat({ onAddToCart, onOpenCart }: AssistantChatProps = {}) {
  // The assistant answers in ONE language at a time. Showing English and Amharic
  // stacked for every reply doubled the height of every message and, for a
  // customer who reads only one of them, buried the part they needed.
  const { language, t, tItem } = useLanguage();
  const { user, checkAuth } = useAuth();
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [quickActions, setQuickActions] = useState<QuickAction[]>(FALLBACK_QUICK_ACTIONS);
  const [lastFailed, setLastFailed] = useState<string | null>(null);
  const [isSlow, setIsSlow] = useState(false);
  const [unread, setUnread] = useState(0);
  const [addedItemId, setAddedItemId] = useState<number | null>(null);

  const handleItemAddToCart = useCallback((e: React.MouseEvent, item: AssistantItem) => {
    e.stopPropagation();
    e.preventDefault();
    if (onAddToCart) {
      onAddToCart(item);
      setAddedItemId(item.id);
      setTimeout(() => {
        setAddedItemId(prev => prev === item.id ? null : prev);
      }, 1500);
    }
  }, [onAddToCart]);

  // Sign-in flow. The assistant asks for an account when the customer wants to
  // reserve a table or check their own orders; the modal opens from the message
  // that asked for it, and the interrupted conversation resumes on success.
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authMode, setAuthMode] = useState<'LOGIN' | 'REGISTER'>('LOGIN');
  const [authPrompt, setAuthPrompt] = useState<string | null>(null);
  const [pendingResume, setPendingResume] = useState<string | null>(null);

  const sessionIdRef = useRef<string>('');
  const scrollRef = useRef<HTMLDivElement>(null);

  // Draggable launcher & chat panel state (touch + mouse via Pointer Events).
  const POS_STORAGE_KEY = 'buna_assistant_pos';
  const EDGE_PADDING = 12;
  const DRAG_THRESHOLD_PX = 6;
  const [buttonPos, setButtonPos] = useState<{ x: number; y: number } | null>(null);
  const [panelPos, setPanelPos] = useState<{ x: number; y: number } | null>(null);
  const [viewport, setViewport] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [isDraggingLauncher, setIsDraggingLauncher] = useState(false);
  const [isDraggingPanel, setIsDraggingPanel] = useState(false);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const launcherDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const panelDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);
  const suppressClickRef = useRef(false);

  const getViewportSize = useCallback(() => {
    const w = window.innerWidth;
    const h = window.visualViewport?.height ?? window.innerHeight;
    return { w, h };
  }, []);

  const clampToViewport = useCallback(
    (x: number, y: number, el: HTMLElement | null, fallbackW: number, fallbackH: number) => {
      const { w: vw, h: vh } = getViewportSize();
      const w = el?.offsetWidth || fallbackW;
      const h = el?.offsetHeight || fallbackH;
      return {
        x: Math.max(EDGE_PADDING, Math.min(x, Math.max(EDGE_PADDING, vw - w - EDGE_PADDING))),
        y: Math.max(EDGE_PADDING, Math.min(y, Math.max(EDGE_PADDING, vh - h - EDGE_PADDING))),
      };
    },
    [getViewportSize]
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    setViewport(getViewportSize());
    try {
      const saved = window.localStorage.getItem(POS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (typeof parsed?.x === 'number' && typeof parsed?.y === 'number') {
          setButtonPos(clampToViewport(parsed.x, parsed.y, launcherRef.current, 150, 46));
        }
      }
    } catch {
      // ignore malformed saved coordinates
    }

    const handleResize = () => {
      setViewport(getViewportSize());
      setButtonPos(prev => (prev ? clampToViewport(prev.x, prev.y, launcherRef.current, 150, 46) : prev));
      setPanelPos(prev => (prev ? clampToViewport(prev.x, prev.y, panelRef.current, 360, 420) : prev));
    };

    window.addEventListener('resize', handleResize);
    window.visualViewport?.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      window.visualViewport?.removeEventListener('resize', handleResize);
    };
  }, [clampToViewport, getViewportSize]);

  const handleLauncherPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    launcherDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: rect.left,
      originY: rect.top,
      moved: false,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture is unsupported
    }
  };

  const handleLauncherPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = launcherDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      drag.moved = true;
      setIsDraggingLauncher(true);
    }
    const next = clampToViewport(drag.originX + dx, drag.originY + dy, launcherRef.current, 150, 46);
    setButtonPos(next);
  };

  const finishLauncherDrag = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = launcherDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (drag.moved) {
      suppressClickRef.current = true;
      setTimeout(() => {
        suppressClickRef.current = false;
      }, 120);
      setButtonPos(current => {
        if (current && typeof window !== 'undefined') {
          try {
            window.localStorage.setItem(POS_STORAGE_KEY, JSON.stringify(current));
          } catch {
            // ignore storage errors
          }
        }
        return current;
      });
    }
    launcherDragRef.current = null;
    setIsDraggingLauncher(false);
  };

  const handlePanelPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, a, input, select, textarea')) return;
    const panelEl = panelRef.current;
    if (!panelEl) return;
    const rect = panelEl.getBoundingClientRect();
    panelDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: rect.left,
      originY: rect.top,
    };
    setIsDraggingPanel(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handlePanelPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = panelDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    const next = clampToViewport(drag.originX + dx, drag.originY + dy, panelRef.current, 360, 420);
    setPanelPos(next);
  };

  const finishPanelDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = panelDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    panelDragRef.current = null;
    setIsDraggingPanel(false);
  };

  const computedPanelStyle: React.CSSProperties | undefined = (() => {
    if (panelPos) {
      return { left: panelPos.x, top: panelPos.y, right: 'auto', bottom: 'auto' };
    }
    if (!buttonPos || viewport.w === 0 || viewport.h === 0) return undefined;

    const btnW = launcherRef.current?.offsetWidth || 150;
    const btnH = launcherRef.current?.offsetHeight || 46;
    const isMobile = viewport.w < 640;
    const openAbove = buttonPos.y + btnH / 2 > viewport.h / 2;
    const gap = 10;

    const verticalStyle: React.CSSProperties = openAbove
      ? {
          bottom: Math.max(EDGE_PADDING, viewport.h - buttonPos.y + gap),
          top: 'auto',
          maxHeight: Math.min(600, Math.max(240, buttonPos.y - gap - EDGE_PADDING)),
        }
      : {
          top: Math.max(EDGE_PADDING, buttonPos.y + btnH + gap),
          bottom: 'auto',
          maxHeight: Math.min(600, Math.max(240, viewport.h - (buttonPos.y + btnH + gap) - EDGE_PADDING)),
        };

    if (isMobile) {
      return {
        left: EDGE_PADDING,
        right: EDGE_PADDING,
        ...verticalStyle,
      };
    }

    const panelWidth = 420;
    const left = Math.max(16, Math.min(buttonPos.x, viewport.w - panelWidth - 16));
    return {
      left,
      right: 'auto',
      ...verticalStyle,
    };
  })();

  useEffect(() => {
    // Stable conversation id so the assistant keeps short-term context
    if (typeof window !== 'undefined') {
      const stored = window.localStorage.getItem('buna_assistant_session');
      if (stored) {
        sessionIdRef.current = stored;
      } else {
        const fresh = `web-${Math.random().toString(36).slice(2)}`;
        window.localStorage.setItem('buna_assistant_session', fresh);
        sessionIdRef.current = fresh;
      }
    }

    apiFetch('/api/v1/assistant/quick-actions/')
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (data?.quick_actions?.length) setQuickActions(data.quick_actions);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isLoading]);

  const send = useCallback(async (text: string) => {
    const query = text.trim();
    if (!query || isLoading) return;

    setInput('');
    setLastFailed(null);
    setMessages(prev => [...prev, { id: nextId(), from: 'user', en: query }]);

    if (!isOpen) setUnread(0);

    setIsLoading(true);
    setIsSlow(false);
    const slowTimer = setTimeout(() => setIsSlow(true), SLOW_HINT_MS);
    try {
      // apiFetch, not raw fetch: an expired access cookie is refreshed and the
      // request replayed. Otherwise a signed-in customer silently drops back to
      // a guest mid-conversation and the assistant starts asking them to sign in
      // while they are already signed in.
      const res = await askAssistant(query, sessionIdRef.current, language);

      if (!res.ok) throw new Error('request failed');

      const data = await res.json();
      const action: AssistantAction = data.action || {};
      const clientLang = detectQueryLanguageClient(query, language);
      const detectedQueryLang =
        data.language === 'am' || data.language === 'en' ? data.language : clientLang;
      setMessages(prev => [
        ...prev,
        {
          id: nextId(),
          from: 'assistant',
          en: data.answer_en || data.answer || '',
          am: data.answer_am || '',
          queryLang: detectedQueryLang,
          items: data.items || [],
          reservations: data.reservations || [],
          orders: data.orders || [],
          action,
        },
      ]);

      // Remember what the customer was trying to do so it can be picked up
      // after they sign in.
      if (action.action === 'auth_required') {
        setPendingResume(action.resume_intent || null);
      } else {
        setPendingResume(null);
      }
    } catch {
      setLastFailed(query);
      setMessages(prev => [
        ...prev,
        { id: nextId(), from: 'assistant', error: true, en: GENERIC_ERROR.en, am: GENERIC_ERROR.am },
      ]);
    } finally {
      clearTimeout(slowTimer);
      setIsSlow(false);
      setIsLoading(false);
    }
  }, [isLoading, isOpen, language]);

  const openAuth = useCallback((mode: 'LOGIN' | 'REGISTER', reason?: string) => {
    setAuthMode(mode);
    setAuthPrompt(reason ?? null);
    setAuthModalOpen(true);
  }, []);

  const handleAuthSuccess = useCallback(async () => {
    setAuthModalOpen(false);
    // The cookie is already set by the auth endpoint; re-read the profile so the
    // assistant sees an authenticated customer on the next turn.
    await checkAuth();
    if (pendingResume) {
      const prompts = language === 'am' ? RESUME_PROMPTS_AM : RESUME_PROMPTS;
      const resumeQuery = prompts[pendingResume] ?? prompts.default;
      setPendingResume(null);
      // Short delay lets the auth cookie settle before the follow-up goes out.
      setTimeout(() => send(resumeQuery), 250);
    }
  }, [checkAuth, language, pendingResume, send]);

  const handleQuickAction = (action: QuickAction) => {
    // Send the prompt in the language the customer is actually reading.
    send(language === 'am' ? action.query_am : action.query_en);
  };

  const startFresh = async () => {
    setMessages([]);
    setLastFailed(null);
    try {
      await fetch('/api/v1/assistant/reset/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ session_id: sessionIdRef.current }),
      });
    } catch {
      /* memory reset is best-effort */
    }
    const fresh = `web-${Math.random().toString(36).slice(2)}`;
    if (typeof window !== 'undefined') window.localStorage.setItem('buna_assistant_session', fresh);
    sessionIdRef.current = fresh;
  };

  return (
    <>
      {/* Launcher */}
      <button
        ref={launcherRef}
        type="button"
        onPointerDown={handleLauncherPointerDown}
        onPointerMove={handleLauncherPointerMove}
        onPointerUp={finishLauncherDrag}
        onPointerCancel={finishLauncherDrag}
        onClick={() => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false;
            return;
          }
          setPanelPos(null);
          setIsOpen(v => !v);
          setUnread(0);
        }}
        style={buttonPos ? { left: buttonPos.x, top: buttonPos.y, right: 'auto', bottom: 'auto' } : undefined}
        title={t('Drag to move')}
        aria-label={t('Buna Hub Assistant')}
        className={`fixed ${buttonPos ? '' : 'bottom-20 sm:bottom-6 left-4 sm:left-6'} z-40 flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2.5 sm:py-3 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] font-bold text-xs sm:text-sm shadow-[0_10px_30px_rgba(0,0,0,0.3)] hover:brightness-110 active:scale-95 touch-none select-none ${isDraggingLauncher ? 'cursor-grabbing scale-105 transition-none' : 'cursor-grab transition-all'}`}
      >
        <i className="ph ph-dots-six-vertical text-sm opacity-75 -ml-0.5" aria-hidden="true"></i>
        <i className={`ph ${isOpen ? 'ph-x' : 'ph-chat-circle-dots'} text-xl`}></i>
        <span className="inline">{isOpen ? t('Close') : t('Ask Assistant')}</span>
        {unread > 0 && !isOpen && (
          <span className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center">
            {unread}
          </span>
        )}
      </button>

      {isOpen && (
        <div
          ref={panelRef}
          style={computedPanelStyle}
          className={`fixed ${computedPanelStyle ? '' : 'bottom-32 sm:bottom-24 left-3 right-3 sm:left-6 sm:right-auto'} z-40 sm:w-[420px] h-[min(70dvh,calc(100dvh-13rem))] sm:h-[70vh] max-h-[600px] bg-surface border border-[var(--border)] rounded-2xl shadow-2xl flex flex-col overflow-hidden overscroll-contain ${isDraggingPanel ? 'select-none' : ''}`}
        >
          {/* Header (drag handle) */}
          <div
            onPointerDown={handlePanelPointerDown}
            onPointerMove={handlePanelPointerMove}
            onPointerUp={finishPanelDrag}
            onPointerCancel={finishPanelDrag}
            title={t('Drag to move')}
            className={`px-4 py-3 bg-surface-2 border-b border-[var(--border)] flex items-center justify-between touch-none select-none ${isDraggingPanel ? 'cursor-grabbing' : 'cursor-grab'}`}
          >
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-9 h-9 rounded-full bg-[var(--accent-soft)] border border-[var(--accent)] flex items-center justify-center text-[var(--accent)]">
                <i className="ph ph-coffee-bean text-lg"></i>
              </span>
              <div className="min-w-0">
                <p className="font-display text-[15px] font-bold text-[var(--text)] truncate">{t('Buna Hub Assistant')}</p>
                <p className="text-[11px] text-[var(--muted)] truncate">
                  {language === 'am'
                    ? 'ስለ ሜኑ እና ቦታ ማስያዝ እርዳታ'
                    : 'Menu & reservations help'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1">
              <LanguageToggle
                className="h-7 px-2 rounded-full text-[var(--muted)] hover:text-[var(--accent)] hover:bg-[var(--accent-soft)] transition-colors flex items-center gap-1 text-[11px] font-semibold border border-[var(--border)] hover:border-[var(--accent)]"
              />
              <button
                onClick={startFresh}
                title={language === 'am' ? 'አዲስ ውይይት ጀምር' : 'Start a new conversation'}
                className="w-8 h-8 rounded-full text-[var(--muted)] hover:text-[var(--accent)] hover:bg-[var(--accent-soft)] transition-colors"
              >
                <i className="ph ph-arrow-counter-clockwise text-base"></i>
              </button>
              <button
                onClick={() => setIsOpen(false)}
                title={t('Close')}
                className="w-8 h-8 rounded-full text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--accent-soft)] transition-colors"
              >
                <i className="ph ph-x text-base"></i>
              </button>
            </div>
          </div>

          {/* Messages */}
          <div ref={scrollRef} className="flex-1 overflow-y-auto overscroll-contain px-4 py-4 space-y-4 bg-[var(--bg)]">
            {messages.length === 0 && (
              <div className="rounded-2xl rounded-tl-sm bg-surface border border-[var(--border)] p-4 text-sm space-y-2">
                <p className="text-[var(--text)] leading-relaxed">
                  {language === 'am'
                    ? 'ሰላም! ስለ ሜኑአችን፣ ዋጋዎች፣ የምርቶች መገኘት፣ የመክፈቻ ሰዓታት እና ቦታ ማስያዝ ልረዳዎ እችላለሁ።'
                    : 'Hello! I can help with our menu, prices, availability, opening hours and table reservations. Every answer comes from our live menu database.'}
                </p>
              </div>
            )}

            {messages.map(msg => {
              const useAmharic = (msg.queryLang || language) === 'am';
              return (
              <div key={msg.id} className={`flex flex-col ${msg.from === 'user' ? 'items-end' : 'items-start'}`}>
                {msg.from === 'user' ? (
                  <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-[var(--accent)] text-[var(--accent-contrast)] px-4 py-2.5 text-sm font-medium">
                    {msg.en}
                  </div>
                ) : (
                  <div
                    className={`max-w-[95%] sm:max-w-[92%] rounded-2xl rounded-tl-sm px-3 py-2.5 sm:px-4 sm:py-3 space-y-2.5 sm:space-y-3 border ${
                      msg.error
                        ? 'bg-red-50 text-red-900 border-red-300 dark:bg-red-950/60 dark:border-red-800 dark:text-red-200'
                        : 'bg-surface border-[var(--border)] text-[var(--text)]'
                    }`}
                  >
                    {/* One language per bubble, matching question language or customer selection. */}
                    <div className="space-y-1">
                      <p className="text-[var(--text)] text-sm leading-relaxed whitespace-pre-line">
                        {useAmharic ? (msg.am || msg.en) : (msg.en || msg.am)}
                      </p>
                    </div>
                    {msg.items && msg.items.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 border-t border-[var(--border)] pt-3">
                        {msg.items.slice(0, 6).map(item => {
                          const isJustAdded = addedItemId === item.id;
                          return (
                            <div
                              key={item.id}
                              className="flex flex-col justify-between p-2.5 rounded-xl bg-surface-2 border border-[var(--border)] hover:border-[var(--accent)] transition-all gap-2"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                {item.image_url && (
                                  <img
                                    src={item.image_url}
                                    alt={tItem(item.name)}
                                    onError={(e) => {
                                      (e.currentTarget as HTMLImageElement).src = 'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?w=800';
                                    }}
                                    className="w-10 h-10 rounded-lg object-cover shrink-0 shadow-sm"
                                  />
                                )}
                                <div className="min-w-0 flex-1">
                                  <span className="block text-[12px] font-bold text-[var(--text)] truncate">{tItem(item.name)}</span>
                                  <span className="block text-[11px] text-[var(--accent)] font-semibold">
                                    {Number(item.price).toFixed(0)} {useAmharic ? 'ብር' : 'ETB'}
                                    {!item.available && <span className="text-red-600 dark:text-red-400"> · {useAmharic ? 'አይገኝም' : t('Unavailable')}</span>}
                                  </span>
                                </div>
                              </div>
                              {onAddToCart && item.available && (
                                <button
                                  type="button"
                                  onClick={(e) => handleItemAddToCart(e, item)}
                                  className={`w-full py-1.5 px-2 rounded-lg text-[11px] font-bold transition-all flex items-center justify-center gap-1.5 shadow-sm active:scale-95 ${
                                    isJustAdded
                                      ? 'bg-emerald-600 text-white'
                                      : 'bg-[var(--accent)] text-[var(--accent-contrast)] hover:brightness-110'
                                  }`}
                                >
                                  <i className={`ph ${isJustAdded ? 'ph-check' : 'ph-shopping-bag'} text-sm`}></i>
                                  <span>{isJustAdded ? (useAmharic ? 'ተጨምሯል! ✓' : 'Added! ✓') : (useAmharic ? 'ወደ ቅርጫት ጨምር' : 'Add to Cart')}</span>
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {msg.reservations && msg.reservations.length > 0 && (
                      <div className="border-t border-[var(--border)] pt-2 text-[11px] text-[var(--muted)]">
                        <i className="ph ph-calendar-check text-[var(--accent)]"></i>{' '}
                        {msg.reservations.length} {t('reservation records saved')}
                      </div>
                    )}

                    {msg.orders && msg.orders.length > 0 && (
                      <div className="border-t border-[var(--border)] pt-2 text-[11px] text-[var(--muted)] space-y-1">
                        {msg.orders.map(order => (
                          <p key={order.order_number} className="flex flex-wrap items-center gap-1.5">
                            <i className="ph ph-receipt text-[var(--accent)]"></i>
                            <span className="font-mono font-semibold text-[var(--text)]">{order.order_number}</span>
                            <CopyCodeButton value={order.order_number} compact />
                            {order.status_label && <span>· {order.status_label}</span>}
                            <span>· {Number(order.total_etb).toFixed(0)} {useAmharic ? 'ብር' : 'ETB'}</span>
                          </p>
                        ))}
                      </div>
                    )}

                    {/* Sign-in / sign-up, shown only when the assistant says it
                        needs an account. The customer has already been told what
                        we were about to do for them, so these buttons just get
                        them there. */}
                    {msg.action?.action === 'auth_required' && !user && (
                      <div className="border-t border-[var(--border)] pt-3 flex flex-wrap gap-2">
                        <button
                          onClick={() => openAuth('LOGIN', language === 'am' ? msg.action?.reason_am : msg.action?.reason_en)}
                          className="px-3 py-1.5 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-[12px] font-bold hover:brightness-110 transition-all"
                        >
                          <i className="ph ph-sign-in mr-1"></i>
                          {t('Sign In')}
                        </button>
                        <button
                          onClick={() => openAuth('REGISTER', language === 'am' ? msg.action?.reason_am : msg.action?.reason_en)}
                          className="px-3 py-1.5 rounded-full bg-transparent border border-[var(--accent)] text-[var(--accent)] text-[12px] font-bold hover:bg-[var(--accent-soft)] transition-colors"
                        >
                          <i className="ph ph-user-plus mr-1"></i>
                          {t('Sign Up')}
                        </button>
                      </div>
                    )}

                    {msg.action?.action === 'order_placed' && (
                      <div className="mt-3 pt-3 border-t border-[var(--border)] flex flex-col gap-2">
                        <a
                          href={`/account?tab=orders&order=${msg.action?.order_number || ''}&pay=1`}
                          className="w-full h-10 rounded-[12px] bg-[var(--accent)] text-[var(--accent-contrast)] font-bold text-[13px] flex items-center justify-center gap-2 shadow-md hover:opacity-95 active:scale-[0.98] transition-all"
                        >
                          <i className="ph ph-credit-card text-[16px]"></i>
                          <span>{language === 'am' ? 'ወደ ክፍያ ገጽ ይሂዱ (ክፍያ ይፈጽሙ)' : 'Proceed to Payment (Pay Now)'}</span>
                        </a>
                        <a
                          href="/account?tab=orders"
                          className="text-center text-[11.5px] font-medium text-[var(--muted)] hover:text-[var(--accent)] transition-colors py-0.5"
                        >
                          {language === 'am' ? 'የትዕዛዝ ሁኔታን ይከታተሉ' : 'View order details & receipt'}
                        </a>
                      </div>
                    )}

                    {msg.action?.action === 'reservation_created' && (
                      <div className="mt-3 pt-3 border-t border-[var(--border)] flex flex-col gap-2">
                        <a
                          href="/account?tab=reservations"
                          className="w-full h-10 rounded-[12px] bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)] font-bold text-[13px] flex items-center justify-center gap-2 hover:bg-[var(--accent)] hover:text-[var(--accent-contrast)] active:scale-[0.98] transition-all"
                        >
                          <i className="ph ph-calendar-check text-[16px]"></i>
                          <span>{language === 'am' ? 'የተያዙ ጠረጴዛዎችን ይመልከቱ' : 'View My Reservations'}</span>
                        </a>
                      </div>
                    )}

                    {msg.error && lastFailed && (
                      <button
                        onClick={() => send(lastFailed)}
                        className="flex items-center gap-1.5 text-[12px] font-bold text-[var(--accent)] hover:underline"
                      >
                        <i className="ph ph-arrow-clockwise"></i> {t('Retry')}
                      </button>
                    )}
                  </div>
                )}
              </div>
              );
            })}

            {isLoading && (
              <div className="flex items-center gap-2 text-[var(--muted)] text-xs bg-surface border border-[var(--border)] rounded-xl px-3 py-2 max-w-full">
                <i className="ph ph-circle-notch animate-spin shrink-0"></i>
                <span>
                  {isSlow
                    ? (language === 'am'
                        ? 'ረዳቱ እየተነሳ ነው፣ እባክዎ ጥቂት ሰከንዶች ይጠብቁ…'
                        : 'Waking the assistant up — this can take a few seconds…')
                    : (language === 'am' ? 'መረጃ በመፈለግ ላይ…' : 'Checking the menu…')}
                </span>
              </div>
            )}
          </div>

          {/* Quick actions */}
          <div className="px-3 py-2 bg-surface-2 border-t border-[var(--border)] flex gap-2 overflow-x-auto">
            {quickActions.map(action => (
              <button
                key={action.id}
                onClick={() => handleQuickAction(action)}
                disabled={isLoading}
                title={language === 'am' ? action.label_am : action.label_en}
                className="shrink-0 px-3 py-1.5 rounded-full bg-surface border border-[var(--border)] text-[11px] font-semibold text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors disabled:opacity-50"
              >
                <span className="mr-1">{action.icon}</span>
                {language === 'am' ? action.label_am : action.label_en}
              </button>
            ))}
          </div>

          {/* Input */}
          <form
            onSubmit={e => {
              e.preventDefault();
              send(input);
            }}
            className="px-3 py-3 bg-surface-2 border-t border-[var(--border)] flex items-center gap-2"
          >
            <input
              value={input}
              onChange={e => setInput(e.target.value)}
              placeholder={language === 'am' ? 'ስለ ሜኑ ይጠይቁ…' : 'Ask about the menu…'}
              className="flex-1 bg-surface border border-[var(--border)] rounded-xl px-3 py-2.5 text-sm text-[var(--text)] placeholder:text-[var(--muted)] focus:outline-none focus:border-[var(--accent)]"
            />
            <button
              type="submit"
              disabled={isLoading || !input.trim()}
              aria-label={t('Send')}
              className="w-11 h-11 rounded-xl bg-[var(--accent)] text-[var(--accent-contrast)] flex items-center justify-center hover:brightness-110 transition-all disabled:opacity-40"
            >
              <i className="ph ph-paper-plane-tilt text-lg"></i>
            </button>
          </form>
        </div>
      )}

      {/* Sign-in / sign-up, opened from the assistant's own request. On success
          the interrupted conversation resumes on its own. */}
      <AuthModal
        isOpen={authModalOpen}
        initialMode={authMode}
        promptMessage={authPrompt}
        onClose={() => setAuthModalOpen(false)}
        onSuccessCallback={handleAuthSuccess}
      />
    </>
  );
}