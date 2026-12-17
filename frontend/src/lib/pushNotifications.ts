import { apiFetch } from './api';

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window
  );
}

export async function subscribeToWebPush(): Promise<{
  ok: boolean;
  mode: 'webpush' | 'browser_notifications';
  message: string;
}> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return { ok: false, mode: 'browser_notifications', message: 'Notifications are not supported in this browser.' };
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return { ok: false, mode: 'browser_notifications', message: 'Notification permission was denied.' };
  }

  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return { ok: true, mode: 'browser_notifications', message: 'Browser notifications enabled.' };
  }

  try {
    const keyRes = await apiFetch('/api/v1/push/vapid-public-key/');
    const keyData = keyRes.ok ? await keyRes.json() : { configured: false, public_key: '' };
    if (!keyData.configured || !keyData.public_key) {
      return {
        ok: true,
        mode: 'browser_notifications',
        message: 'Browser notifications enabled (VAPID push server key not configured yet).',
      };
    }

    const registration = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    const existing = await registration.pushManager.getSubscription();
    const subscription =
      existing ||
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(keyData.public_key) as BufferSource,
      }));

    const json = subscription.toJSON();
    const subRes = await apiFetch('/api/v1/push/subscribe/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        endpoint: json.endpoint,
        keys: json.keys,
        user_agent: navigator.userAgent,
      }),
    });

    if (!subRes.ok) {
      return { ok: false, mode: 'webpush', message: 'Could not save push subscription on server.' };
    }
    return { ok: true, mode: 'webpush', message: 'Push notifications enabled for this device!' };
  } catch {
    return { ok: true, mode: 'browser_notifications', message: 'Browser notifications enabled.' };
  }
}

export async function unsubscribeFromWebPush(): Promise<void> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration('/sw.js');
    const sub = registration ? await registration.pushManager.getSubscription() : null;
    const endpoint = sub?.endpoint || '';
    if (sub) {
      await sub.unsubscribe();
    }
    await apiFetch('/api/v1/push/unsubscribe/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint }),
    });
  } catch {}
}
