'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { useLanguage } from '../context/LanguageContext';
import { formatTimeForLanguage } from '../utils/ethiopianTime';

interface Notification {
  id: string;
  title: string;
  message: string;
  link: string;
  is_read: boolean;
  created_at: string;
}

export function resolveNotificationTarget(notification: Notification, userRole?: string): string {
  const isManagerPath = typeof window !== 'undefined' && window.location.pathname.startsWith('/manager');
  const isStaff = userRole === 'ADMIN' || userRole === 'MANAGER' || isManagerPath;
  const fullText = `${notification.title || ''} ${notification.message || ''} ${notification.link || ''}`;

  // Extract order code e.g. ORD-20261017-8479
  const orderMatch = fullText.match(/ORD-[\w-]+/i);
  // Extract reservation code e.g. RES-20261017-8479
  const resMatch = fullText.match(/RES-[\w-]+/i);

  if (orderMatch) {
    const code = orderMatch[0];
    return isStaff
      ? `/manager?tab=orders&order=${encodeURIComponent(code)}`
      : `/account?tab=orders&highlight=${encodeURIComponent(code)}`;
  }

  if (resMatch || /reserv|table|booking|ማስያዝ|መጠባበቂያ/i.test(fullText)) {
    const code = resMatch ? resMatch[0] : '';
    return isStaff
      ? (code ? `/manager?tab=reservations&highlight=${encodeURIComponent(code)}` : `/manager?tab=reservations`)
      : (code ? `/account?tab=reservations&highlight=${encodeURIComponent(code)}` : `/account?tab=reservations`);
  }

  if (/menu|item|dish|price|ምግብ|መጠጥ/i.test(fullText)) {
    return isStaff ? `/manager?tab=menu` : `/#menu`;
  }

  if (notification.link && notification.link.trim()) {
    let rawLink = notification.link.trim();
    if (isStaff) {
      if (rawLink.startsWith('/account')) {
        rawLink = '/manager?tab=orders';
      }
      if (rawLink === '/manager' || rawLink.startsWith('/manager?order=')) {
        rawLink = rawLink.replace('/manager?order=', '/manager?tab=orders&order=');
      }
    } else {
      if (rawLink.startsWith('/manager')) {
        rawLink = '/account?tab=orders';
      }
    }
    return rawLink;
  }

  return isStaff ? '/manager?tab=orders' : '/account?tab=orders';
}

export default function NotificationsDropdown({ buttonClassName = '' }: { buttonClassName?: string }) {
  const { user } = useAuth();
  const { t, language } = useLanguage();
  const router = useRouter();
  const [isOpen, setIsOpen] = useState(false);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const fetchNotifications = useCallback(async () => {
    if (!user) return;
    try {
      const response = await apiFetch('/api/v1/auth/notifications/', {
        headers: { 'Cache-Control': 'no-cache' },
      });
      if (response.ok) {
        const data = await response.json();
        setNotifications(Array.isArray(data) ? data : (data.results || []));
      }
    } catch (err) {
      console.error('Failed to fetch notifications', err);
    }
  }, [user]);

  useEffect(() => {
    if (user) {
      fetchNotifications();
      const interval = setInterval(fetchNotifications, 60000); // Gentle 60s background check
      return () => clearInterval(interval);
    }
  }, [user, fetchNotifications]);

  // Close dropdown when clicking outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent | TouchEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
    };
  }, []);

  const markAllAsRead = async () => {
    try {
      const response = await apiFetch('/api/v1/auth/notifications/mark_all_read/', {
        method: 'POST',
      });
      if (response.ok) {
        setNotifications(notifications.map(n => ({ ...n, is_read: true })));
      }
    } catch (err) {
      console.error('Failed to mark notifications as read', err);
    }
  };

  const markOneAsRead = async (id: string) => {
    try {
      await apiFetch(`/api/v1/auth/notifications/${id}/mark_read/`, {
        method: 'POST',
      });
    } catch {
      // Non-critical: just update local state
    }
    setNotifications(prev => prev.map(n => n.id === id ? { ...n, is_read: true } : n));
  };

  const handleNotificationClick = async (notification: Notification) => {
    setIsOpen(false);
    // Mark as read immediately in background
    markOneAsRead(notification.id);

    // Actively redirect the user directly to the exact target where the event happened
    const targetUrl = resolveNotificationTarget(notification, user?.role);
    if (!targetUrl) return;

    if (typeof window !== 'undefined') {
      const currentPath = window.location.pathname;
      const targetPath = targetUrl.split('?')[0];

      if (currentPath === targetPath) {
        // Same page: update browser URL and dispatch event for instant in-page tab/item switch
        window.history.pushState({}, '', targetUrl);
        window.dispatchEvent(new CustomEvent('notification-navigate', { detail: { targetUrl, notification } }));
        router.push(targetUrl);
      } else {
        // Different page: use router.push, with fallback
        router.push(targetUrl);
        setTimeout(() => {
          if (window.location.pathname !== targetPath) {
            window.location.href = targetUrl;
          }
        }, 350);
      }
    }
  };

  const unreadCount = notifications.filter(n => !n.is_read).length;

  if (!user) return null;

  const getNotificationIconPh = (title: string, message: string) => {
    const text = `${title} ${message}`.toLowerCase();
    if (text.includes('payment') || text.includes('awaiting') || text.includes('ክፍያ')) return 'ph ph-credit-card';
    if (text.includes('completed') || text.includes('ready') || text.includes('ተጠናቋል')) return 'ph ph-check-circle';
    if (text.includes('rejected') || text.includes('cancelled') || text.includes('ተሰርዟል')) return 'ph ph-x-circle';
    if (text.includes('order') || text.includes('received') || text.includes('ትዕዛዝ')) return 'ph ph-receipt';
    if (text.includes('reserv') || text.includes('table') || text.includes('ማስያዝ')) return 'ph ph-calendar-check';
    if (text.includes('menu') || text.includes('brew') || text.includes('ቡና')) return 'ph ph-coffee';
    return 'ph ph-bell';
  };

  return (
    <div className="relative shrink-0" ref={dropdownRef}>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setIsOpen((prev) => !prev);
        }}
        aria-label={t('Notifications')}
        aria-expanded={isOpen}
        className={`relative flex items-center justify-center rounded-full transition-all border cursor-pointer shrink-0 ${
          buttonClassName || 'w-9.5 h-9.5'
        } ${
          isOpen
            ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)] shadow-md'
            : 'bg-surface-2 border-[var(--border)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)]'
        }`}
      >
        <i className="ph ph-bell text-[17px]"></i>
        {unreadCount > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center shadow-[0_2px_8px_rgba(239,68,68,0.5)] animate-pulse">
            {unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <>
          {/* Mobile backdrop for easy dismissal */}
          <div
            className="fixed inset-0 bg-black/60 z-[9998] sm:hidden overscroll-contain touch-none"
            onClick={(e) => {
              e.stopPropagation();
              setIsOpen(false);
            }}
          />
          <div className="fixed inset-x-2.5 top-16 sm:inset-auto sm:absolute sm:right-0 sm:top-full sm:mt-2 w-auto sm:w-96 max-h-[80vh] sm:max-h-[480px] overflow-y-auto overscroll-contain bg-surface-2 border border-[var(--border)] rounded-2xl shadow-2xl py-2 z-[9999] animate-fade-in backdrop-blur-xl">
            {/* Header */}
            <div className="px-4 py-2.5 border-b border-[var(--border)] flex justify-between items-center sticky top-0 bg-surface-2/95 backdrop-blur-sm z-10">
              <div className="flex items-center gap-2">
                <span className="font-bold text-[var(--text)] text-sm">{t('Notifications')}</span>
                {unreadCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-red-500/20 text-red-500 border border-red-500/30 text-[10px] font-bold">
                    {unreadCount} {t('unread')}
                  </span>
                )}
              </div>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    markAllAsRead();
                  }}
                  className="text-xs text-[var(--accent)] hover:underline font-semibold cursor-pointer"
                >
                  {t('Mark all read')}
                </button>
              )}
            </div>

            <div className="flex flex-col divide-y divide-[var(--border)]">
              {!user ? (
                <div className="px-4 py-8 text-center space-y-2">
                  <div className="w-10 h-10 rounded-full bg-surface border border-[var(--border)] flex items-center justify-center mx-auto text-[var(--accent)]">
                    <i className="ph ph-bell text-xl"></i>
                  </div>
                  <p className="text-[var(--text)] text-xs font-bold">{language === 'am' ? 'ማሳወቂያዎች' : 'Live Notifications'}</p>
                  <p className="text-[var(--muted)] text-[11px] leading-relaxed max-w-[250px] mx-auto">
                    {language === 'am'
                      ? 'ትዕዛዝ ሲያዙ ወይም በስልክ ቁጥርዎ ሲገቡ የቀጥታ የሂደት ማሳወቂያዎች እዚህ ይደርሳሉ።'
                      : 'Live order tracking and updates will appear here once you place an order.'}
                  </p>
                </div>
              ) : notifications.length === 0 ? (
                <div className="px-4 py-8 text-center space-y-2">
                  <div className="w-10 h-10 rounded-full bg-surface border border-[var(--border)] flex items-center justify-center mx-auto text-[var(--muted)]">
                    <i className="ph ph-bell-slash text-xl"></i>
                  </div>
                  <p className="text-[var(--muted)] text-xs">{t('No notifications yet')}.</p>
                </div>
              ) : (
              notifications.map((notification) => {
                const target = resolveNotificationTarget(notification, user?.role);
                const orderCode = (`${notification.title} ${notification.message}`).match(/ORD-[\w-]+/i)?.[0];
                const resCode = (`${notification.title} ${notification.message}`).match(/RES-[\w-]+/i)?.[0];

                return (
                  <button
                    key={notification.id}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleNotificationClick(notification);
                    }}
                    className={`w-full text-left p-2.5 sm:p-3 hover:bg-[var(--accent-soft)]/30 transition-all flex items-start gap-2.5 group relative cursor-pointer ${
                      !notification.is_read ? 'bg-[var(--accent-soft)]/20' : ''
                    }`}
                  >
                    {/* Unread Indicator Bar */}
                    {!notification.is_read && (
                      <span className="absolute left-0 top-2.5 bottom-2.5 w-1 bg-[var(--accent)] rounded-r-full" />
                    )}

                    {/* Icon */}
                    <span
                      className={`mt-0.5 w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border ${
                        !notification.is_read
                          ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]'
                          : 'bg-surface border-[var(--border)] text-[var(--muted)]'
                      }`}
                    >
                      <i className={`${getNotificationIconPh(notification.title, notification.message)} text-base`}></i>
                    </span>

                    {/* Content */}
                    <div className="flex-1 min-w-0 pr-1">
                      <div className="flex justify-between items-start gap-1 mb-0.5">
                        <h4
                          className={`text-xs sm:text-[13px] font-bold leading-tight group-hover:text-[var(--accent)] transition-colors truncate ${
                            !notification.is_read ? 'text-[var(--accent)]' : 'text-[var(--text)]'
                          }`}
                        >
                          {notification.title}
                        </h4>
                        <span className="text-[10px] text-[var(--muted)] shrink-0 font-mono">
                          {formatTimeForLanguage(notification.created_at, language)}
                        </span>
                      </div>

                      <p className="text-[11.5px] text-[var(--muted)] line-clamp-1 leading-snug">
                        {notification.message}
                      </p>

                      {/* Interactive Link Action Indicator */}
                      <div className="mt-1 flex items-center justify-between text-[10.5px]">
                        <span
                          role="button"
                          tabIndex={0}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleNotificationClick(notification);
                          }}
                          className="inline-flex items-center gap-1 font-semibold text-[var(--accent)] hover:underline cursor-pointer"
                        >
                          <span>
                            {orderCode
                              ? `${t('View Order')} #${orderCode}`
                              : resCode
                              ? `${t('View Reservation')} #${resCode}`
                              : target.includes('/manager')
                              ? t('Open in Dashboard')
                              : t('View Details')}
                          </span>
                          <i className="ph ph-arrow-up-right text-[10px] group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform"></i>
                        </span>

                        {!notification.is_read && (
                          <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shadow-sm shrink-0"></span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </>
    )}
  </div>
);
}
