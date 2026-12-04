'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { useBodyScrollLock } from '../utils/useBodyScrollLock';

interface PhoneVerificationModalProps {
  isOpen: boolean;
  onClose: () => void;
  phone: string;
  name?: string;
  subtitle?: string;
  submitLabel?: string;
  initialDebugOtp?: string | null;
  initialSmsNote?: string | null;
  onVerified: (user: any) => Promise<void> | void;
  onChangePhone?: () => void;
}

export default function PhoneVerificationModal({
  isOpen,
  onClose,
  phone,
  name,
  subtitle,
  submitLabel,
  initialDebugOtp,
  initialSmsNote,
  onVerified,
  onChangePhone,
}: PhoneVerificationModalProps) {
  const { sendPhoneOTP, verifyPhoneOTP } = useAuth();
  const { t, language } = useLanguage();

  const [otpCode, setOtpCode] = useState('');
  const [isVerifying, setIsVerifying] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [countdown, setCountdown] = useState(45);
  const [debugOtp, setDebugOtp] = useState<string | null>(initialDebugOtp || null);
  const [smsNote, setSmsNote] = useState<string | null>(initialSmsNote || null);

  const inputRef = useRef<HTMLInputElement>(null);

  useBodyScrollLock(isOpen);

  // Sync initial debug hints when modal opens
  useEffect(() => {
    if (isOpen) {
      setOtpCode('');
      setError(null);
      setSuccess(null);
      setCountdown(45);
      if (initialDebugOtp) setDebugOtp(initialDebugOtp);
      if (initialSmsNote) setSmsNote(initialSmsNote);
      setTimeout(() => {
        inputRef.current?.focus();
      }, 100);
    }
  }, [isOpen, initialDebugOtp, initialSmsNote]);

  // Countdown timer for resending OTP
  useEffect(() => {
    if (!isOpen || countdown <= 0) return;
    const timer = setInterval(() => {
      setCountdown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [isOpen, countdown]);

  const handleVerify = async (codeToVerify?: string) => {
    const code = (codeToVerify || otpCode).trim();
    if (!code || code.length !== 6) {
      setError(
        language === 'am'
          ? 'እባክዎ ባለ 6-አሃዝ የማረጋገጫ ኮድ ያስገቡ።'
          : t('Please enter the 6-digit verification code.')
      );
      return;
    }

    setIsVerifying(true);
    setError(null);

    try {
      const verifiedUser = await verifyPhoneOTP(phone, code, name?.trim() || undefined);
      setSuccess(
        language === 'am'
          ? 'ስልክ ቁጥርዎ በተሳካ ሁኔታ ተረጋግጧል!'
          : t('Phone number verified successfully!')
      );
      await onVerified(verifiedUser);
    } catch (err: any) {
      setError(
        err.message ||
          (language === 'am'
            ? 'የማረጋገጫ ኮዱ ትክክል አይደለም ወይም ጊዜው አልፎበታል። እባክዎ እንደገና ይሞክሩ።'
            : t('Invalid or expired verification code. Please check your SMS and try again.'))
      );
    } finally {
      setIsVerifying(false);
    }
  };

  const handleResend = async () => {
    if (countdown > 0 || isResending) return;
    setIsResending(true);
    setError(null);
    setSuccess(null);

    try {
      const res = await sendPhoneOTP(phone, name?.trim() || undefined);
      setCountdown(45);
      if (res.debug_otp) {
        setDebugOtp(res.debug_otp);
      }
      if (res.sms_note) {
        setSmsNote(res.sms_note);
      }
      setSuccess(
        language === 'am'
          ? 'አዲስ ባለ 6-አሃዝ የማረጋገጫ ኮድ በ SMS ተልኳል።'
          : t('A new 6-digit verification code has been sent via SMS.')
      );
    } catch (err: any) {
      setError(err.message || t('Failed to resend code. Please try again.'));
    } finally {
      setIsResending(false);
    }
  };

  const handleUseDebugCode = () => {
    if (!debugOtp) return;
    setOtpCode(debugOtp);
    handleVerify(debugOtp);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[105] flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-sm animate-fade-in overscroll-contain">
      <div className="relative w-[95%] sm:w-full max-w-md my-auto bg-surface-2 border border-[var(--border)] rounded-2xl shadow-2xl p-5 sm:p-6 text-[var(--text)]">
        {/* Header */}
        <div className="flex items-center justify-between pb-3.5 border-b border-[var(--border)]">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-full bg-[var(--accent-soft)] flex items-center justify-center text-[var(--accent)] shrink-0">
              <i className="ph ph-shield-check text-2xl"></i>
            </div>
            <div>
              <h3 className="font-display text-lg font-bold text-[var(--text)]">
                {language === 'am' ? 'ስልክ ቁጥርዎን ያረጋግጡ' : t('Verify Phone Number')}
              </h3>
              <p className="text-xs text-[var(--muted)]">
                {subtitle ||
                  (language === 'am' ? 'ከመክፈልዎ በፊት ስልክዎን ያረጋግጡ' : t('Verify your phone to proceed to payment'))}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 flex items-center justify-center rounded-full text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--border)]/20 transition-colors"
          >
            <i className="ph ph-x text-lg"></i>
          </button>
        </div>

        {/* Content Body */}
        <div className="py-4 space-y-4">
          <div className="p-3 rounded-xl bg-surface border border-[var(--border)] text-xs text-[var(--muted)] space-y-1.5">
            <p className="leading-relaxed">
              {language === 'am'
                ? 'ባለ 6-አሃዝ የማረጋገጫ ኮድ (OTP) ወደሚከተለው ስልክ ቁጥር ተልኳል፦'
                : t('A 6-digit SMS verification code was sent to:')}
            </p>
            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="font-mono text-sm font-bold text-[var(--accent)] tracking-wider">
                {phone}
              </span>
              {onChangePhone && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onChangePhone();
                  }}
                  className="text-[11px] font-semibold text-[var(--accent)] hover:underline flex items-center gap-1 cursor-pointer"
                >
                  <i className="ph ph-pencil-simple text-xs"></i>
                  <span>{language === 'am' ? 'ስልክ ቀይር' : t('Change Phone')}</span>
                </button>
              )}
            </div>
          </div>

          {/* Verification Code Input */}
          <div className="space-y-1.5">
            <label
              htmlFor="checkout-otp-input"
              className="block text-xs font-semibold text-[var(--muted)] uppercase tracking-wider"
            >
              {language === 'am'
                ? 'ባለ 6-አሃዝ የኤስኤምኤስ ማረጋገጫ ኮድ (OTP)'
                : t('6-Digit SMS Verification Code (OTP)')}
            </label>
            <input
              ref={inputRef}
              id="checkout-otp-input"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="one-time-code"
              maxLength={6}
              value={otpCode}
              onChange={(e) => {
                const clean = e.target.value.replace(/\D/g, '').slice(0, 6);
                setOtpCode(clean);
                if (error) setError(null);
                if (clean.length === 6) {
                  handleVerify(clean);
                }
              }}
              placeholder="••••••"
              className="w-full py-3 px-3 sm:px-4 rounded-xl bg-surface border border-[var(--border)] text-[var(--text)] text-center text-xl sm:text-2xl font-mono font-bold tracking-[0.26em] sm:tracking-[0.35em] placeholder:text-[var(--muted)]/40 focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none transition-all"
            />
          </div>

          {/* Debug OTP Banner (for development / sandbox / SMS gateway pending) */}
          {debugOtp && (
            <div className="p-3 rounded-xl bg-[var(--accent-soft)]/20 border border-[var(--accent)]/30 text-xs text-[var(--text)] flex items-center justify-between gap-2 animate-fade-in">
              <div className="flex items-center gap-2 min-w-0">
                <i className="ph ph-info text-base text-[var(--accent)] shrink-0"></i>
                <span className="truncate">
                  {language === 'am' ? 'የማረጋገጫ ኮድ፦ ' : 'Verification code: '}
                  <strong className="font-mono text-sm text-[var(--accent)]">{debugOtp}</strong>
                </span>
              </div>
              <button
                type="button"
                onClick={handleUseDebugCode}
                className="px-2.5 py-1 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] text-[11px] font-bold shrink-0 hover:brightness-110 cursor-pointer"
              >
                {language === 'am' ? 'ኮዱን ተጠቀም' : 'Use Code'}
              </button>
            </div>
          )}

          {/* Fallback notice when SMS failed without an inline debug code */}
          {!debugOtp && smsNote && (
            <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-[11px] text-amber-600 dark:text-amber-400 leading-relaxed flex items-start gap-2">
              <i className="ph ph-warning-circle text-sm mt-0.5 shrink-0"></i>
              <span>{t('SMS delivery is temporarily unavailable. Please try resending in a moment.')}</span>
            </div>
          )}

          {/* Success Banner */}
          {success && (
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 text-xs flex items-center gap-2 animate-fade-in font-medium">
              <i className="ph ph-check-circle text-base shrink-0"></i>
              <span>{success}</span>
            </div>
          )}

          {/* Error Banner */}
          {error && (
            <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-500 dark:text-red-400 text-xs flex items-start gap-2 animate-fade-in font-medium">
              <i className="ph ph-warning-circle text-base mt-0.5 shrink-0"></i>
              <span className="leading-relaxed">{error}</span>
            </div>
          )}

          {/* Resend OTP */}
          <div className="text-center pt-1">
            {countdown > 0 ? (
              <p className="text-xs text-[var(--muted)]">
                {language === 'am'
                  ? `ኮዱን በ ${countdown} ሰከንድ ውስጥ እንደገና መላክ ይቻላል`
                  : `${t('Resend code in')} ${countdown}s`}
              </p>
            ) : (
              <button
                type="button"
                onClick={handleResend}
                disabled={isResending}
                className="text-xs font-semibold text-[var(--accent)] hover:underline inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                <i className={`ph ph-arrows-clockwise text-sm ${isResending ? 'animate-spin' : ''}`}></i>
                <span>{language === 'am' ? 'ኮዱ አልደረሰዎትም? በድጋሚ ላክ' : t("Didn't receive code? Resend OTP")}</span>
              </button>
            )}
          </div>
        </div>

        {/* Action Buttons */}
        <div className="pt-2 border-t border-[var(--border)] flex flex-col sm:flex-row gap-2">
          <button
            type="button"
            onClick={onClose}
            className="w-full sm:w-1/3 py-2.5 px-4 rounded-xl bg-surface border border-[var(--border)] text-xs font-semibold text-[var(--muted)] hover:text-[var(--text)] transition-colors cursor-pointer"
          >
            {language === 'am' ? 'ተመለስ' : t('Cancel')}
          </button>
          <button
            type="button"
            onClick={() => handleVerify()}
            disabled={isVerifying || otpCode.trim().length !== 6}
            className="w-full sm:w-2/3 min-h-[42px] h-auto py-2.5 px-4 rounded-xl bg-[var(--accent)] hover:brightness-110 text-[var(--accent-contrast)] font-bold text-xs uppercase tracking-wider shadow flex items-center justify-center gap-2 text-center leading-tight transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            {isVerifying ? (
              <>
                <i className="ph ph-spinner animate-spin text-base"></i>
                <span>{language === 'am' ? 'በማረጋገጥ ላይ...' : t('Verifying...')}</span>
              </>
            ) : (
              <>
                <span>
                  {submitLabel ||
                    (language === 'am' ? 'አረጋግጥና ወደ ክፍያ ቀጥል' : t('Verify & Continue to Payment'))}
                </span>
                <i className="ph ph-arrow-right text-base"></i>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
