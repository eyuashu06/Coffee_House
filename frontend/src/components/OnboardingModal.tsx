'use client';

import React, { useEffect, useState } from 'react';
import { useLanguage } from '../context/LanguageContext';
import { useBodyScrollLock } from '../utils/useBodyScrollLock';

const ONBOARDING_STORAGE_KEY = 'buna-hub:onboarding-seen';

interface OnboardingModalProps {
  forceOpen?: boolean;
  onClose?: () => void;
}

export default function OnboardingModal({ forceOpen = false, onClose }: OnboardingModalProps) {
  const { language, t } = useLanguage();
  const isAm = language === 'am';
  const [isOpen, setIsOpen] = useState(false);
  const [step, setStep] = useState(0);

  useEffect(() => {
    if (forceOpen) {
      setStep(0);
      setIsOpen(true);
      return;
    }
    if (typeof window === 'undefined') return;
    try {
      const seen = localStorage.getItem(ONBOARDING_STORAGE_KEY);
      if (!seen) {
        const timer = window.setTimeout(() => setIsOpen(true), 600);
        return () => window.clearTimeout(timer);
      }
    } catch {}
  }, [forceOpen]);

  useBodyScrollLock(isOpen);

  const handleDismiss = () => {
    setIsOpen(false);
    try {
      localStorage.setItem(ONBOARDING_STORAGE_KEY, '1');
    } catch {}
    onClose?.();
  };

  if (!isOpen) return null;

  const slides = [
    {
      icon: 'ph-coffee',
      badge: isAm ? 'ደረጃ 1 ከ 3' : 'Step 1 of 3',
      title: isAm ? 'ሜኑውን ይመልከቱ እና ይምረጡ' : 'Browse & Customize Your Order',
      body: isAm
        ? 'ቡና፣ ሻይ፣ በርገር፣ ፒዛ እና ሌሎችንም በምድብ፣ በምግብ ምርጫ ወይም በፍለጋ ያግኙ። መጠን፣ ሙቀት እና ተጨማሪ ነገሮችን ይምረጡ።'
        : 'Explore coffee, tea, burgers, pizza, and daily specials by category or dietary filter. Pick size, milk, temperature, and add-ons—or scan a table QR code for Dine-In.',
    },
    {
      icon: 'ph-credit-card',
      badge: isAm ? 'ደረጃ 2 ከ 3' : 'Step 2 of 3',
      title: isAm ? 'በቻፓ ወይም በሞባይል ይክፈሉ' : 'Checkout & Pay Effortlessly',
      body: isAm
        ? 'ወደ ቤት ማድረስ፣ ከካፌ መውሰድ ወይም በጠረጴዛ መመገብ ይምረጡ። በቻፓ፣ በቴሌብር፣ በንግድ ባንክ ወይም በጥሬ ገንዘብ (ሲፈቀድ) ይክፈሉ።'
        : 'Choose Delivery, Store Pickup, or Dine-In Table service, schedule for later if you like, and pay securely via Chapa, Telebirr, or CBE.',
    },
    {
      icon: 'ph-map-pin-line',
      badge: isAm ? 'ደረጃ 3 ከ 3' : 'Step 3 of 3',
      title: isAm ? 'ትዕዛዝዎን በቀጥታ ይከታተሉ' : 'Track Live & Reorder Anytime',
      body: isAm
        ? 'ትዕዛዝዎ ከተከፈለበት ሰዓት ጀምሮ እስከ ዝግጅትና መድረስ ድረስ በቀጥታ ይከታተሉ፤ ደረሰኝ ያውርዱ እና በአንድ ንኪት እንደገና ይዘዙ።'
        : 'Follow your live status timeline from Placed to Preparing to Ready, download your receipt, rate your order, and reorder favorites in one tap.',
    },
  ];

  const current = slides[step];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label={t('Welcome Guide')}
    >
      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-[24px] max-w-md w-full p-6 sm:p-7 shadow-2xl space-y-5 relative">
        <button
          type="button"
          onClick={handleDismiss}
          aria-label={t('Skip')}
          className="absolute top-4 right-4 text-xs font-semibold text-[var(--muted)] hover:text-[var(--accent)] cursor-pointer"
        >
          {t('Skip')}
        </button>

        <div className="flex flex-col items-center text-center space-y-3 pt-2">
          <div className="w-16 h-16 rounded-2xl bg-[var(--accent-soft)] border border-[var(--accent)]/40 text-[var(--accent)] flex items-center justify-center">
            <i className={`ph ${current.icon} text-3xl`}></i>
          </div>
          <span className="px-3 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider bg-[var(--surface-2)] text-[var(--accent)] border border-[var(--border)]">
            {current.badge}
          </span>
          <h3 className="font-display text-2xl text-[var(--text)] font-bold leading-snug">
            {current.title}
          </h3>
          <p className="text-sm text-[var(--muted)] leading-relaxed">
            {current.body}
          </p>
        </div>

        {/* Dots */}
        <div className="flex items-center justify-center gap-2">
          {slides.map((_, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => setStep(idx)}
              aria-label={`Slide ${idx + 1}`}
              className={`h-2 rounded-full transition-all cursor-pointer ${
                idx === step ? 'w-7 bg-[var(--accent)]' : 'w-2 bg-[var(--border)]'
              }`}
            />
          ))}
        </div>

        <div className="flex items-center justify-between gap-3 pt-2">
          <button
            type="button"
            disabled={step === 0}
            onClick={() => setStep((s) => Math.max(0, s - 1))}
            className="h-10 px-4 rounded-full border border-[var(--border)] text-xs font-bold text-[var(--muted)] hover:text-[var(--text)] disabled:opacity-30 cursor-pointer"
          >
            {isAm ? 'ቀዳሚ' : 'Back'}
          </button>
          {step < slides.length - 1 ? (
            <button
              type="button"
              onClick={() => setStep((s) => Math.min(slides.length - 1, s + 1))}
              className="flex-1 h-10 px-5 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-bold uppercase tracking-wider hover:brightness-110 cursor-pointer"
            >
              {isAm ? 'ቀጣይ' : 'Next'}
            </button>
          ) : (
            <button
              type="button"
              onClick={handleDismiss}
              className="flex-1 h-10 px-5 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-bold uppercase tracking-wider hover:brightness-110 cursor-pointer"
            >
              {isAm ? 'መዘዝ ይጀምሩ' : 'Start Ordering'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
