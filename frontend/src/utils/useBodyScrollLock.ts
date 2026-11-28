'use client';

import { useEffect } from 'react';

interface SavedScrollStyles {
  htmlOverflowY: string;
  htmlOverscrollY: string;
  bodyOverflowY: string;
  bodyOverscrollY: string;
  bodyPaddingRight: string;
}

let activeLockCount = 0;
let savedStyles: SavedScrollStyles | null = null;

function acquireBodyScrollLock() {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;

  if (activeLockCount === 0) {
    const html = document.documentElement;
    const body = document.body;

    savedStyles = {
      htmlOverflowY: html.style.overflowY,
      htmlOverscrollY: html.style.overscrollBehaviorY,
      bodyOverflowY: body.style.overflowY,
      bodyOverscrollY: body.style.overscrollBehaviorY,
      bodyPaddingRight: body.style.paddingRight,
    };

    const scrollbarWidth = Math.max(0, window.innerWidth - html.clientWidth);
    if (scrollbarWidth > 0) {
      const computedPadding = parseFloat(window.getComputedStyle(body).paddingRight || '0') || 0;
      body.style.paddingRight = `${computedPadding + scrollbarWidth}px`;
    }

    html.style.overflowY = 'hidden';
    html.style.overscrollBehaviorY = 'none';
    body.style.overflowY = 'hidden';
    body.style.overscrollBehaviorY = 'none';
  }

  activeLockCount += 1;
}

function releaseBodyScrollLock() {
  if (typeof document === 'undefined') return;
  if (activeLockCount <= 0) {
    activeLockCount = 0;
    return;
  }

  activeLockCount -= 1;

  if (activeLockCount === 0 && savedStyles) {
    const html = document.documentElement;
    const body = document.body;

    html.style.overflowY = savedStyles.htmlOverflowY;
    html.style.overscrollBehaviorY = savedStyles.htmlOverscrollY;
    body.style.overflowY = savedStyles.bodyOverflowY;
    body.style.overscrollBehaviorY = savedStyles.bodyOverscrollY;
    body.style.paddingRight = savedStyles.bodyPaddingRight;
    savedStyles = null;
  }
}

/**
 * Reference-counted scroll lock for modals and drawers so stacked popups
 * keep the underlying page stationary without losing scroll position or
 * causing layout jump, and only unlock once the last popup closes.
 */
export function useBodyScrollLock(locked: boolean) {
  useEffect(() => {
    if (!locked) return;
    acquireBodyScrollLock();
    return () => {
      releaseBodyScrollLock();
    };
  }, [locked]);
}
