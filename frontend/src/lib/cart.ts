/**
 * Server-side cart, kept in step with the browser cart.
 *
 * The cart used to live only in React state on the home page, which meant a refresh,
 * a closed tab or a second device threw the order away, and signing in did nothing to
 * it. Signed-in customers now have a cart in the database; guests browse with a local
 * cart kept strictly on the guest session and never auto-merged into an account cart.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from './api';

export const MAX_CART_ITEM_QUANTITY = 15;

export interface CartLineOption {
  id: number;
  name: string;
  price_modifier_etb?: string;
  price_etb?: string;
}

/** One line, as the API returns it. Prices are the server's, never ours. */
export interface ServerCartLine {
  id: number;
  menu_item: number;
  menu_item_id?: number;
  menu_item_name: string;
  menu_item_available: boolean;
  variant: number | null;
  variant_label: string | null;
  add_on_labels: string[];
  quantity: number;
  temperature: string;
  milk_choice: string;
  notes: string;
  unit_price_etb: string;
  subtotal_etb: string;
}

export interface ServerCart {
  id: number;
  items: ServerCartLine[];
  total_etb: string;
  item_count: number;
  updated_at: string;
}

/** What the home page keeps for a guest in the active tab session only. */
export interface LocalCartLine {
  /** Stable client id so quantity changes can find the line again. */
  lineKey: string;
  coffee: { id: number; name: string; price: string | number; image_url?: string };
  quantity: number;
  temperature: string;
  milk: string;
  variant?: CartLineOption | null;
  addOns?: CartLineOption[];
}

const LEGACY_LOCAL_CART_KEY = 'artisanal-reserve:guest-cart';
const SESSION_CART_KEY = 'artisanal-reserve:guest-cart-session';

function purgeLegacyLocalCart(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(LEGACY_LOCAL_CART_KEY);
  } catch {
    // ignore storage access errors
  }
}

export function localCartKey(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(SESSION_CART_KEY);
  } catch {
    return null;
  }
}

export function saveLocalCart(lines: LocalCartLine[]): void {
  if (typeof window === 'undefined') return;
  purgeLegacyLocalCart();
  try {
    window.sessionStorage.setItem(SESSION_CART_KEY, JSON.stringify(lines));
  } catch {
    // Private mode / quota: the cart simply stays in memory for this page.
  }
}

export function readLocalCart(): LocalCartLine[] {
  if (typeof window === 'undefined') return [];
  // Always clear any stale guest-cart left in persistent localStorage so old items
  // never reappear by default on unsigned-in visits.
  purgeLegacyLocalCart();
  try {
    const raw = window.sessionStorage.getItem(SESSION_CART_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as LocalCartLine[]) : [];
  } catch {
    return [];
  }
}

export function clearLocalCart(): void {
  if (typeof window === 'undefined') return;
  purgeLegacyLocalCart();
  try {
    window.sessionStorage.removeItem(SESSION_CART_KEY);
  } catch {
    // ignore
  }
}

export interface UseCartResult {
  cart: ServerCart | null;
  isLoading: boolean;
  error: string | null;
  isSignedIn: boolean;
  reload: () => Promise<void>;
  addLine: (line: Omit<LocalCartLine, 'lineKey'>) => Promise<boolean>;
  setQuantity: (lineId: number, quantity: number) => Promise<boolean>;
  removeLine: (lineId: number) => Promise<boolean>;
  clearCart: () => Promise<void>;
  /** Push the guest's local cart into the account cart and drop the local copy. */
  syncGuestCart: () => Promise<void>;
}

export function useCart(isSignedIn: boolean): UseCartResult {
  const [cart, setCart] = useState<ServerCart | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const isSignedInRef = useRef(isSignedIn);
  isSignedInRef.current = isSignedIn;

  const reload = useCallback(async () => {
    if (!isSignedIn) {
      setCart(null);
      return;
    }
    // A poll landing on top of a write would render stale lines over fresh ones.
    if (inFlight.current) return;
    inFlight.current = true;
    setIsLoading(true);
    try {
      const res = await apiFetch('/api/v1/cart/');
      if (!res.ok) throw new Error(`cart ${res.status}`);
      setCart((await res.json()) as ServerCart);
      setError(null);
    } catch {
      setError('We could not load your saved cart.');
    } finally {
      inFlight.current = false;
      setIsLoading(false);
    }
  }, [isSignedIn]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const addLine = useCallback(
    async (line: Omit<LocalCartLine, 'lineKey'>) => {
      if (!isSignedIn) return false;
      const res = await apiFetch('/api/v1/cart/items/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          menu_item_id: line.coffee.id,
          quantity: line.quantity,
          variant_name: line.variant?.name || '',
          add_on_names: (line.addOns || []).map((addon) => addon.name),
          temperature: line.temperature,
          milk_choice: line.milk,
        }),
      });
      if (!res.ok) return false;
      setCart((await res.json()) as ServerCart);
      return true;
    },
    [isSignedIn]
  );

  const setQuantity = useCallback(async (lineId: number, quantity: number) => {
    const res = await apiFetch(`/api/v1/cart/items/${lineId}/`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ quantity }),
    });
    if (!res.ok) return false;
    setCart((await res.json()) as ServerCart);
    return true;
  }, []);

  const removeLine = useCallback(async (lineId: number) => {
    const res = await apiFetch(`/api/v1/cart/items/${lineId}/`, { method: 'DELETE' });
    if (!res.ok) return false;
    setCart((await res.json()) as ServerCart);
    return true;
  }, []);

  const clearCart = useCallback(async () => {
    clearLocalCart();
    setCart(null);
    if (!isSignedInRef.current) return;
    try {
      const res = await apiFetch('/api/v1/cart/merge/', { method: 'DELETE' });
      if (res.ok) setCart((await res.json()) as ServerCart);
    } catch {
      // ignore
    }
  }, []);

  const syncGuestCart = useCallback(async () => {
    // Never automatically push leftover browser guest-cart items into a customer's
    // account cart on sign-in; clear the guest copy and load only what this account
    // explicitly added itself.
    clearLocalCart();
    if (!isSignedInRef.current) return;
    await reload();
  }, [reload]);

  return {
    cart,
    isLoading,
    error,
    isSignedIn,
    reload,
    addLine,
    setQuantity,
    removeLine,
    clearCart,
    syncGuestCart,
  };
}