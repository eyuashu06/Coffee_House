'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { useLanguage } from '../context/LanguageContext';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { language } = useLanguage();
  const isAm = language === 'am';

  useEffect(() => {
    console.error('Unhandled application error:', error);
  }, [error]);

  return (
    <main className="min-h-screen bg-[var(--bg)] text-[var(--text)] flex items-center justify-center px-4 py-16">
      <div className="max-w-md w-full rounded-[24px] bg-[var(--surface)] border border-[var(--border)] p-8 text-center shadow-xl">
        <div className="w-14 h-14 mx-auto rounded-full bg-amber-500/15 border border-amber-500/40 flex items-center justify-center text-amber-500 text-2xl">
          <i className="ph ph-warning-circle"></i>
        </div>
        <h1 className="mt-5 font-display text-3xl text-[var(--text)]">
          {isAm ? 'ችግር ተፈጥሯል' : 'Something went wrong'}
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-[var(--muted)]">
          {isAm
            ? 'ገጹን በመጫን ላይ ያልተጠበቀ ስህተት አጋጥሟል። እባክዎ እንደገና ይሞክሩ።'
            : 'An unexpected error occurred while loading this view. You can retry or return to the storefront.'}
        </p>
        <div className="mt-7 flex flex-col sm:flex-row gap-3 justify-center">
          <button
            type="button"
            onClick={() => reset()}
            className="h-11 px-6 rounded-full bg-[var(--accent)] text-white font-semibold text-sm inline-flex items-center justify-center gap-2 hover:brightness-110 transition-all cursor-pointer"
          >
            <i className="ph ph-arrow-clockwise"></i>
            <span>{isAm ? 'እንደገና ሞክር' : 'Try Again'}</span>
          </button>
          <Link
            href="/"
            className="h-11 px-6 rounded-full border border-[var(--border)] text-[var(--text)] font-semibold text-sm inline-flex items-center justify-center gap-2 hover:border-[var(--accent)] transition-colors"
          >
            <span>{isAm ? 'ወደ ዋናው ገጽ' : 'Back to Storefront'}</span>
          </Link>
        </div>
      </div>
    </main>
  );
}
