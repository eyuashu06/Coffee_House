'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useCafe } from '../../context/CafeContext';
import { useLanguage } from '../../context/LanguageContext';

export default function SupportPage() {
  const { settings: cafeSettings, locations: cafeLocations, primaryLocation } = useCafe();
  const { language, t } = useLanguage();
  const isAm = language === 'am';
  const [openFaqIdx, setOpenFaqIdx] = useState<number | null>(0);
  const faqs = isAm
    ? [
        {
          q: 'ትዕዛዝ እንዴት ማዘዝ እችላለሁ?',
          a: 'ከሜኑው የፈለጉትን ይምረጡ፣ ወደ ቅርጫት ያስገቡ እና ወደ ቤት ማድረስ፣ ከካፌ መውሰድ ወይም በጠረጴዛ መመገብ (QR ኮድ ወይም የጠረጴዛ ቁጥር) ይምረጡ።',
        },
        {
          q: 'ምን የክፍያ ዘዴዎች አሉ?',
          a: 'በቻፓ (ካርድና ባንክ)፣ በቴሌብር፣ በንግድ ባንክ (CBE)፣ በአዋሽ ወይም (ሲፈቀድ) በጥሬ ገንዘብ መክፈል ይችላሉ።',
        },
        {
          q: 'ትዕዛዜን መሰረዝ ወይም ተመላሽ መጠየቅ እችላለሁ?',
          a: 'ካፌው ትዕዛዝዎን ከመቀበሉ በፊት ከ«መለያዬ» ገጽ በቀጥታ መሰረዝ ይችላሉ። ዝግጅቱ ከተጀመረ በኋላ እባክዎ ከላይ ባለው ስልክ ይደውሉልን።',
        },
        {
          q: 'የጠረጴዛ ቦታ ማስያዝ እንዴት ይሰራል?',
          a: 'እስከ 28 ቀናት ድረስ አስቀድመው እስከ 6 ሰዎች ድረስ ማስያዝ ይችላሉ። ከ6 በላይ ለሆነ ቡድን በስልክ ያግኙን።',
        },
        {
          q: 'ይህን ድረ-ገጽ እንደ አፕ (PWA) መጫን እችላለሁ?',
          a: 'አዎ። በስልክዎ አሳሽ ምናሌ «Add to Home Screen» ወይም «Install App» የሚለውን በመጫን እንደ መተግበሪያ መጠቀም ይችላሉ።',
        },
      ]
    : [
        {
          q: 'How do I place an order or use a Dine-In table QR?',
          a: 'Browse the menu, customize size/milk/add-ons, open your cart, and choose Delivery, Store Pickup, or Dine-In. Scanning a table QR code automatically selects Dine-In and fills your table number.',
        },
        {
          q: 'Which payment methods are accepted?',
          a: 'You can pay online via Chapa (cards/bank), submit a mobile transfer (Telebirr, CBE Birr, Awash, E-Birr), or choose Cash on Delivery / Pay at Cafe when enabled by the cafe.',
        },
        {
          q: 'Can I cancel my order or request a refund?',
          a: 'You can cancel directly from My Orders before staff accept the order. Once preparation starts, call us immediately so a manager can assist or record a reviewed refund.',
        },
        {
          q: 'How far in advance can I reserve a table?',
          a: 'Table reservations are available up to 28 days in advance for parties up to 6 guests. For larger groups, please call our branch directly.',
        },
        {
          q: 'How do I install Coffee House as a phone app?',
          a: 'Open the site in Chrome or Safari on your phone and choose "Add to Home Screen" or "Install App" from the browser menu.',
        },
      ];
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

        {/* §5.3 Interactive FAQ Accordion */}
        <section className="mt-6 rounded-[18px] bg-[var(--surface)] border border-[var(--border)] p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-xl text-[var(--text)]">
              {isAm ? 'ተደጋጋሚ ጥያቄዎች (FAQ)' : 'Frequently Asked Questions'}
            </h2>
            <Link
              href="/terms"
              className="text-xs font-semibold text-[var(--accent)] hover:underline"
            >
              {isAm ? 'ውሎች እና የተመላሽ ፖሊሲ →' : 'Terms & Refund Policy →'}
            </Link>
          </div>
          <div className="divide-y divide-[var(--border)]">
            {faqs.map((item, idx) => {
              const isOpenFaq = openFaqIdx === idx;
              return (
                <div key={idx} className="py-3 first:pt-1 last:pb-1">
                  <button
                    type="button"
                    onClick={() => setOpenFaqIdx(isOpenFaq ? null : idx)}
                    aria-expanded={isOpenFaq}
                    className="w-full flex items-center justify-between gap-3 text-left text-sm font-semibold text-[var(--text)] hover:text-[var(--accent)] transition-colors cursor-pointer"
                  >
                    <span>{item.q}</span>
                    <i className={`ph ${isOpenFaq ? 'ph-caret-up' : 'ph-caret-down'} text-base shrink-0 text-[var(--accent)]`}></i>
                  </button>
                  {isOpenFaq && (
                    <p className="mt-2 text-xs sm:text-sm text-[var(--muted)] leading-relaxed">
                      {item.a}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </main>
  );
}
