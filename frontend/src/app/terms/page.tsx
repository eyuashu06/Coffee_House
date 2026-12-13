'use client';

import Link from 'next/link';
import { useCafe } from '../../context/CafeContext';
import { useLanguage } from '../../context/LanguageContext';

export default function TermsPage() {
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
            {isAm ? 'የአገልግሎት ውል እና የተመላሽ ፖሊሲ' : 'Terms of Service & Refund Policy'}
          </h1>
          <p className="mt-2 text-xs text-[var(--muted)]">
            {isAm ? 'የመጨረሻ ዝመና፡ 2026' : 'Last updated: 2026'}
          </p>
        </header>

        <div className="mt-8 space-y-6 text-sm sm:text-base leading-relaxed text-[var(--muted)]">
          <section className="rounded-[18px] bg-[var(--surface)] border border-[var(--border)] p-6 space-y-2">
            <h2 className="font-display text-xl text-[var(--text)]">
              {isAm ? '1. ትዕዛዝ እና ዋጋ' : '1. Orders, Pricing & Availability'}
            </h2>
            <p>
              {isAm
                ? 'ሁሉም የምናሌ ዋጋዎች እና የማድረሻ ክፍያዎች በኢትዮጵያ ብር (ETB) በሰርቨር በኩል ይሰላሉ። ትዕዛዞች የሚቀበሉት በስራ ሰዓታችን ውስጥ ብቻ ነው።'
                : 'All item prices, add-ons, delivery zone fees, and taxes are calculated in Ethiopian Birr (ETB) server-side at checkout. Orders are accepted during active store operating hours.'}
            </p>
          </section>

          <section className="rounded-[18px] bg-[var(--surface)] border border-[var(--border)] p-6 space-y-2">
            <h2 className="font-display text-xl text-[var(--text)]">
              {isAm ? '2. ክፍያ እና ጊዜ ገደብ' : '2. Payments & Checkout Window'}
            </h2>
            <p>
              {isAm
                ? 'በቻፓ ወይም በባንክ/ሞባይል ገንዘብ የተጀመሩ ያልተከፈሉ ትዕዛዞች ከ30 ደቂቃ በኋላ በራስ-ሰር ይዘጋሉ። የባንክ ዝውውሮች በአስተዳዳሪ ሲረጋገጡ ወደ ኩሽና ይላካሉ።'
                : 'Unpaid orders expire automatically after 30 minutes. Online Chapa payments are confirmed via gateway verification, and manual bank or mobile money transfers enter preparation after staff verification.'}
            </p>
          </section>

          <section className="rounded-[18px] bg-[var(--surface)] border border-[var(--border)] p-6 space-y-2">
            <h2 className="font-display text-xl text-[var(--text)]">
              {isAm ? '3. ስረዛ እና የተመላሽ ገንዘብ ፖሊሲ' : '3. Cancellations & Refunds'}
            </h2>
            <p>
              {isAm
                ? 'ትዕዛዝዎ ወደ ዝግጅት ከመግባቱ በፊት ከመለያዎ በቀጥታ መሰረዝ ይችላሉ። ዝግጅት ከተጀመረ በኋላ እባክዎ የድጋፍ ገጻችንን በመጠቀም ይደውሉልን።'
                : 'Customers may cancel an order online before staff accept and start preparation. Once preparation has begun, please contact our support team to request assistance or a manager-reviewed refund.'}
            </p>
          </section>

          <section className="rounded-[18px] bg-[var(--surface)] border border-[var(--border)] p-6 space-y-2">
            <h2 className="font-display text-xl text-[var(--text)]">
              {isAm ? '4. የጠረጴዛ ማስያዣ' : '4. Table Reservations'}
            </h2>
            <p>
              {isAm
                ? 'የጠረጴዛ ማስያዣ እስከ 28 ቀናት ቀደም ብሎ እና በአንድ ጠረጴዛ እስከ 6 እንግዶች ድረስ በስልክ OTP ማረጋገጫ ይከናወናል።'
                : 'Table reservations require verified Ethiopian phone OTP and can be booked up to 28 days in advance for up to 6 guests per table. Larger groups should contact the cafe directly.'}
            </p>
          </section>
        </div>

        <div className="mt-8 flex gap-4 text-sm">
          <Link href="/privacy" className="text-[var(--accent)] hover:underline">
            {isAm ? 'የግላዊነት ፖሊሲ' : 'Privacy Policy'}
          </Link>
          <Link href="/support" className="text-[var(--accent)] hover:underline">
            {isAm ? 'የደንበኞች ድጋፍ' : 'Customer Support'}
          </Link>
        </div>
      </div>
    </main>
  );
}
