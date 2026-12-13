'use client';

import Link from 'next/link';
import { useCafe } from '../../context/CafeContext';
import { useLanguage } from '../../context/LanguageContext';

export default function SupportPage() {
  const { settings: cafeSettings, locations: cafeLocations, primaryLocation } = useCafe();
  const { language, t } = useLanguage();
  const isAm = language === 'am';
  const primary = primaryLocation || cafeLocations.find((loc) => loc.is_primary && loc.is_active) || cafeLocations[0];
  const phone = primary?.phone || cafeSettings.primary_phone || '+251 11 555 0148';
  const email = primary?.email || cafeSettings.contact_email || 'selam@bunahub.et';
  const telHref = `tel:${phone.replace(/[^+\d]/g, '')}`;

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
          <p className="text-xs uppercase tracking-[0.2em] text-[var(--gold)] font-semibold">
            {t(cafeSettings.cafe_name || 'Buna Hub')}
          </p>
          <h1 className="mt-2 font-display text-3xl sm:text-4xl">
            {isAm ? 'የደንበኞች ድጋፍ እና መገኛ' : 'Customer Support & Contact'}
          </h1>
          <p className="mt-3 text-sm sm:text-base text-[var(--muted)]">
            {isAm
              ? 'ስለ ትዕዛዝዎ፣ ክፍያዎ ወይም የጠረጴዛ ማስያዣዎ እገዛ ይፈልጋሉ? ከታች ባሉት አድራሻዎች ያግኙን።'
              : 'Need help with an order, payment verification, cancellation, or large-party table reservation? Reach our team directly.'}
          </p>
        </header>

        <section className="mt-8 grid gap-4 sm:grid-cols-2">
          <div className="rounded-[18px] bg-[var(--surface)] border border-[var(--border)] p-6">
            <div className="flex items-center gap-2.5 text-[var(--accent)] font-semibold">
              <i className="ph ph-phone text-xl"></i>
              <h2>{isAm ? 'በስልክ ይደውሉ' : 'Call the Cafe'}</h2>
            </div>
            <p className="mt-3 font-mono text-lg text-[var(--text)]">{phone}</p>
            <p className="mt-2 text-xs text-[var(--muted)]">
              {isAm
                ? 'በዝግጅት ላይ ያለ ትዕዛዝ ለመሰረዝ ወይም ከ6 ሰዎች በላይ ለሆነ ቦታ ማስያዣ ይደውሉ።'
                : 'Call for urgent order changes once preparation has started, or for groups over 6 guests.'}
            </p>
            <a
              href={telHref}
              className="mt-4 inline-flex items-center gap-2 h-10 px-5 rounded-full bg-[var(--accent)] text-white text-sm font-semibold hover:brightness-110 transition-all"
            >
              <i className="ph ph-phone-call"></i>
              <span>{isAm ? 'አሁን ይደውሉ' : 'Call Now'}</span>
            </a>
          </div>

          <div className="rounded-[18px] bg-[var(--surface)] border border-[var(--border)] p-6">
            <div className="flex items-center gap-2.5 text-[var(--accent)] font-semibold">
              <i className="ph ph-envelope text-xl"></i>
              <h2>{isAm ? 'ኢሜይል እና መከታተያ' : 'Email & Live Tracking'}</h2>
            </div>
            <p className="mt-3 text-base text-[var(--text)] break-all">{email}</p>
            <p className="mt-2 text-xs text-[var(--muted)]">
              {isAm
                ? 'ለክፍያ ደረሰኝ ወይም ተመላሽ ጥያቄዎች የትዕዛዝ ቁጥርዎን (ORD-...) ያካትቱ።'
                : 'Include your order code (ORD-...) or reservation code (RES-...) for faster help.'}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Link
                href="/#track"
                className="inline-flex items-center gap-1.5 h-10 px-4 rounded-full border border-[var(--border)] text-sm font-semibold hover:border-[var(--accent)] transition-colors"
              >
                <i className="ph ph-magnifying-glass"></i>
                <span>{isAm ? 'ትዕዛዝ ይከታተሉ' : 'Track Order'}</span>
              </Link>
              <Link
                href="/account"
                className="inline-flex items-center gap-1.5 h-10 px-4 rounded-full border border-[var(--border)] text-sm font-semibold hover:border-[var(--accent)] transition-colors"
              >
                <span>{isAm ? 'የእኔ ትዕዛዞች' : 'My Orders'}</span>
              </Link>
            </div>
          </div>
        </section>

        <section className="mt-6 rounded-[18px] bg-[var(--surface)] border border-[var(--border)] p-6 space-y-3 text-sm text-[var(--muted)]">
          <h2 className="font-display text-xl text-[var(--text)]">
            {isAm ? 'የስራ ሰዓት እና ቅርንጫፎች' : 'Opening Hours & Branch'}
          </h2>
          <p>
            {primary
              ? `${t(primary.name)} — ${t(primary.address)}, ${t(primary.city)}`
              : 'Piassa, Addis Ababa'}
          </p>
          <p className="font-mono text-[var(--text)]">
            {isAm
              ? 'ሰኞ – ሐሙስ: ከጠዋቱ 1:00 – ከምሽቱ 3:00 | አርብ – ቅዳሜ: ከጠዋቱ 1:00 – ከምሽቱ 4:00 | እሁድ: ከጠዋቱ 2:00 – ከምሽቱ 3:00'
              : 'Mon–Thu: 7:00 AM – 9:00 PM | Fri–Sat: 7:00 AM – 10:00 PM | Sun: 8:00 AM – 9:00 PM (EAT)'}
          </p>
        </section>
      </div>
    </main>
  );
}
