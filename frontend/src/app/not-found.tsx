'use client';

import Link from 'next/link';
import { useLanguage } from '../context/LanguageContext';

export default function NotFoundPage() {
  const { language } = useLanguage();
  const isAm = language === 'am';

  return (
    <main className="min-h-screen bg-[var(--bg)] text-[var(--text)] flex items-center justify-center px-4 py-16">
      <div className="max-w-md w-full rounded-[24px] bg-[var(--surface)] border border-[var(--border)] p-8 text-center shadow-xl">
        <div className="w-14 h-14 mx-auto rounded-full bg-[var(--accent-soft)] border border-[var(--accent)] flex items-center justify-center text-[var(--accent)] text-2xl">
          <i className="ph ph-coffee"></i>
        </div>
        <p className="mt-5 text-xs uppercase tracking-[0.2em] text-[var(--gold)] font-semibold">404</p>
        <h1 className="mt-2 font-display text-3xl text-[var(--text)]">
          {isAm ? 'ገጹ አልተገኘም' : 'Page not found'}
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-[var(--muted)]">
          {isAm
            ? 'የፈለጉት ገጽ ተንቀሳቅሷል ወይም አልተገኘም። ወደ ዋናው ሜኑ ይመለሱ።'
            : 'The page you are looking for does not exist or has moved. Head back to the menu or check your orders.'}
        </p>
        <div className="mt-7 flex flex-col sm:flex-row gap-3 justify-center">
          <Link
            href="/"
            className="h-11 px-6 rounded-full bg-[var(--accent)] text-white font-semibold text-sm inline-flex items-center justify-center gap-2 hover:brightness-110 transition-all"
          >
            <i className="ph ph-house"></i>
            <span>{isAm ? 'ወደ ሜኑ ተመለስ' : 'Back to Menu'}</span>
          </Link>
          <Link
            href="/support"
            className="h-11 px-6 rounded-full border border-[var(--border)] text-[var(--text)] font-semibold text-sm inline-flex items-center justify-center gap-2 hover:border-[var(--accent)] transition-colors"
          >
            <span>{isAm ? 'ድጋፍ' : 'Support'}</span>
          </Link>
        </div>
      </div>
    </main>
  );
}
