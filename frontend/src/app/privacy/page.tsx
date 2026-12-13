'use client';

import Link from 'next/link';
import { useCafe } from '../../context/CafeContext';
import { useLanguage } from '../../context/LanguageContext';

export default function PrivacyPage() {
  const { settings: cafeSettings } = useCafe();
  const { language, t } = useLanguage();
  const isAm = language === 'am';
  const brand = t(cafeSettings.cafe_name || 'Buna Hub');

  return (
    <main className="min-h-screen bg-[var(--bg)] text-[var(--text)] px-4 py-12">
      <div className="max-w-3xl mx-auto">
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-sm text-[var(--muted)] hover:text-[var(--accent)] transition-colors"
        >
          <i className="ph ph-arrow-left"></i>
          <span>{isAm ? 'ወደ ዋናው ሜኑ ተመለስ' : 'Back to Menu'}</span>
        </Link>

        <header className="mt-6 pb-6 border-b border-[var(--border)]">
          <p className="text-xs uppercase tracking-[0.2em] text-[var(--gold)] font-semibold">{brand}</p>
          <h1 className="mt-2 font-display text-3xl sm:text-4xl">
            {isAm ? 'የግላዊነት ፖሊሲ' : 'Privacy Policy'}
          </h1>
          <p className="mt-2 text-xs text-[var(--muted)]">
            {isAm ? 'የመጨረሻ ዝመና፡ 2026' : 'Last updated: 2026'}
          </p>
        </header>

        <div className="mt-8 space-y-6 text-sm sm:text-base leading-relaxed text-[var(--muted)]">
          <section className="rounded-[18px] bg-[var(--surface)] border border-[var(--border)] p-6 space-y-2">
            <h2 className="font-display text-xl text-[var(--text)]">
              {isAm ? '1. የምንሰበስበው መረጃ' : '1. Information We Collect'}
            </h2>
            <p>
              {isAm
                ? 'ትዕዛዞችን ለማድረስ እና ለማረጋገጥ ስምዎን፣ የኢትዮጵያ ስልክ ቁጥርዎን (+251)፣ ኢሜይልዎን (ካለ) እና የማድረሻ አድራሻዎን ብቻ እንሰበስባለን።'
                : 'We collect only the information needed to verify and fulfill your orders and table bookings: your name, Ethiopian phone number, optional email address, delivery address, and uploaded payment receipt if you pay by bank transfer.'}
            </p>
          </section>

          <section className="rounded-[18px] bg-[var(--surface)] border border-[var(--border)] p-6 space-y-2">
            <h2 className="font-display text-xl text-[var(--text)]">
              {isAm ? '2. ኩኪዎች እና ደህንነት' : '2. Sessions, Cookies & Security'}
            </h2>
            <p>
              {isAm
                ? 'የመግቢያ መረጃዎች በደህንነቱ የተጠበቀ httpOnly ኩኪ ውስጥ ይቀመጣሉ። ለሶስተኛ ወገን ማስታወቂያ መረጃዎን አንሸጥም ወይም አናጋራም።'
                : 'Authentication uses httpOnly cookies protected against client-side script access. Payment processing is handled via Chapa or verified manual transfer records; card credentials are never stored on our servers.'}
            </p>
          </section>

          <section className="rounded-[18px] bg-[var(--surface)] border border-[var(--border)] p-6 space-y-2">
            <h2 className="font-display text-xl text-[var(--text)]">
              {isAm ? '3. መብቶችዎ' : '3. Data Retention & Deletion'}
            </h2>
            <p>
              {isAm
                ? 'ስለ መረጃዎ ጥያቄ ካለዎት ወይም መለያዎን ለመሰረዝ ከፈለጉ በድጋፍ ገጻችን በኩል ያግኙን።'
                : 'Order records are retained for accounting and receipt history. To request account updates or deletion, please reach out through our Customer Support page.'}
            </p>
          </section>
        </div>

        <div className="mt-8 flex gap-4 text-sm">
          <Link href="/terms" className="text-[var(--accent)] hover:underline">
            {isAm ? 'የአገልግሎት ውል' : 'Terms of Service'}
          </Link>
          <Link href="/support" className="text-[var(--accent)] hover:underline">
            {isAm ? 'የደንበኞች ድጋፍ' : 'Customer Support'}
          </Link>
        </div>
      </div>
    </main>
  );
}
