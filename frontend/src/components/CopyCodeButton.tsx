'use client';

import React, { useEffect, useState } from 'react';
import { useLanguage } from '../context/LanguageContext';

interface CopyCodeButtonProps {
  value: string;
  label?: string;
  compact?: boolean;
  className?: string;
}

export default function CopyCodeButton({
  value,
  label,
  compact = false,
  className = '',
}: CopyCodeButtonProps) {
  const { t } = useLanguage();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  if (!value) return null;

  const handleCopy = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        const el = document.createElement('textarea');
        el.value = value;
        el.setAttribute('readonly', '');
        el.style.position = 'fixed';
        el.style.opacity = '0';
        document.body.appendChild(el);
        el.select();
        document.execCommand('copy');
        document.body.removeChild(el);
      }
      setCopied(true);
    } catch {
      // Fallback copy failed gracefully
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      aria-label={`${t('Copy')} ${value}`}
      title={`${t('Copy')} ${value}`}
      className={`inline-flex items-center gap-1 rounded-lg border transition-all cursor-pointer shrink-0 font-semibold ${
        copied
          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-600 dark:text-emerald-400'
          : 'bg-surface border-[var(--border)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)]'
      } ${compact ? 'px-1.5 py-0.5 text-[10.5px]' : 'px-2.5 py-1 text-[11px]'} ${className}`}
    >
      <i className={`ph ${copied ? 'ph-check-bold' : 'ph-copy'} text-xs`}></i>
      <span>{copied ? t('Copied!') : label || t('Copy')}</span>
    </button>
  );
}
