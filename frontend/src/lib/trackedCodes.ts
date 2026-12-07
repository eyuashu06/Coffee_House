/**
 * User-scoped recent order and reservation codes for the homepage tracker.
 *
 * Previously these were stored in global `localStorage` keys
 * (`last_tracked_order`, `last_tracked_reservation`), which caused stale IDs
 * from previous visitors to appear as defaults for signed-out visitors and
 * across different accounts. We purge those legacy keys on every access and
 * store recent IDs in `sessionStorage` scoped strictly to the signed-in user.
 */

export interface TrackedCodes {
  order?: string;
  reservation?: string;
}

const LEGACY_ORDER_KEY = 'last_tracked_order';
const LEGACY_RESERVATION_KEY = 'last_tracked_reservation';
const SESSION_TRACKED_PREFIX = 'bunahub:tracked-codes:';
export const TRACKED_CODES_EVENT = 'bunahub:recent-codes-updated';

function sessionKeyForUser(userId: number): string {
  return `${SESSION_TRACKED_PREFIX}${userId}`;
}

export function purgeLegacyTrackedCodes(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(LEGACY_ORDER_KEY);
    window.localStorage.removeItem(LEGACY_RESERVATION_KEY);
  } catch {
    // ignore storage access errors
  }
}

export function readTrackedCodes(userId?: number | null): TrackedCodes {
  if (typeof window === 'undefined') return {};
  purgeLegacyTrackedCodes();
  if (!userId) return {};
  try {
    const raw = window.sessionStorage.getItem(sessionKeyForUser(userId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<TrackedCodes>;
    const order = typeof parsed?.order === 'string' && parsed.order.trim() ? parsed.order.trim() : undefined;
    const reservation =
      typeof parsed?.reservation === 'string' && parsed.reservation.trim()
        ? parsed.reservation.trim()
        : undefined;
    return { order, reservation };
  } catch {
    return {};
  }
}

function writeTrackedCode(
  userId: number | null | undefined,
  field: keyof TrackedCodes,
  code: string | null | undefined
): void {
  if (typeof window === 'undefined') return;
  purgeLegacyTrackedCodes();
  const clean = (code || '').trim();
  if (!userId || !clean) return;
  try {
    const current = readTrackedCodes(userId);
    const next: TrackedCodes = { ...current, [field]: clean };
    window.sessionStorage.setItem(sessionKeyForUser(userId), JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(TRACKED_CODES_EVENT));
  } catch {
    // ignore storage access errors
  }
}

export function saveTrackedOrderCode(userId: number | null | undefined, code: string | null | undefined): void {
  writeTrackedCode(userId, 'order', code);
}

export function saveTrackedReservationCode(
  userId: number | null | undefined,
  code: string | null | undefined
): void {
  writeTrackedCode(userId, 'reservation', code);
}

export function clearTrackedCodes(userId?: number | null): void {
  if (typeof window === 'undefined') return;
  purgeLegacyTrackedCodes();
  try {
    if (userId) {
      window.sessionStorage.removeItem(sessionKeyForUser(userId));
    }
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i += 1) {
      const key = window.sessionStorage.key(i);
      if (key && key.startsWith(SESSION_TRACKED_PREFIX)) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      window.sessionStorage.removeItem(key);
    }
    window.dispatchEvent(new CustomEvent(TRACKED_CODES_EVENT));
  } catch {
    // ignore storage access errors
  }
}
