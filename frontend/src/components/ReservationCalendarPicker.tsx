'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLanguage } from '../context/LanguageContext';
import { convertToEthiopianTime, formatStandardTime } from '../utils/ethiopianTime';

export interface ReservationCalendarPickerProps {
  selectedDate: string; // YYYY-MM-DD or ''
  selectedTime: string; // HH:MM or ''
  onChange: (dateStr: string, timeStr: string) => void;
  maxDays?: number;
}

const WEEKDAYS_EN = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const WEEKDAYS_AM = ['እሁ', 'ሰኞ', 'ማክ', 'ረቡ', 'ሐሙ', 'ዓር', 'ቅዳ'];
const WEEKDAYS_SHORT_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAYS_FULL_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEKDAYS_FULL_AM = ['እሁድ', 'ሰኞ', 'ማክሰኞ', 'ረቡዕ', 'ሐሙስ', 'ዓርብ', 'ቅዳሜ'];
const MONTHS_EN = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const MONTHS_SHORT_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_AM = [
  'ጃንዋሪ', 'ፌብሩዋሪ', 'ማርች', 'ኤፕሪል', 'ሜይ', 'ጁን',
  'ጁላይ', 'ኦገስት', 'ሴፕቴምበር', 'ኦክቶበር', 'ኖቬምበር', 'ዲሴምበር',
];

/** Format a YYYY-MM-DD (or ISO) date consistently with the calendar grid in English or Amharic. */
export function formatReservationDateDisplay(dateOrIso: string, language: 'en' | 'am'): string {
  const ymd = dateOrIso.includes('T') ? dateOrIso.split('T')[0] : dateOrIso;
  const parsed = parseYMD(ymd);
  if (!parsed) return '';
  if (language === 'am') {
    return `${WEEKDAYS_FULL_AM[parsed.getDay()]}፣ ${MONTHS_AM[parsed.getMonth()]} ${parsed.getDate()}፣ ${parsed.getFullYear()}`;
  }
  return `${WEEKDAYS_SHORT_EN[parsed.getDay()]}, ${MONTHS_SHORT_EN[parsed.getMonth()]} ${parsed.getDate()}, ${parsed.getFullYear()}`;
}

function toYMD(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function parseYMD(ymd: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return dt;
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function getOpeningWindowForDate(selectedDate: string): { openHour: number; closeHour: number } {
  const now = new Date();
  const parsed = selectedDate ? parseYMD(selectedDate) : null;
  const targetDay = parsed || startOfDay(now);
  const weekday = targetDay.getDay(); // 0=Sun, 5=Fri, 6=Sat

  if (weekday === 5 || weekday === 6) {
    return { openHour: 7, closeHour: 22 }; // Fri-Sat 07:00-22:00
  }
  if (weekday === 0) {
    return { openHour: 8, closeHour: 21 }; // Sun 08:00-21:00
  }
  return { openHour: 7, closeHour: 21 }; // Mon-Thu 07:00-21:00
}

type TimeCheckStatus = 'ok' | 'outside_hours' | 'past';

function validateTimeForDate(selectedDate: string, hour24: number, minute: number): TimeCheckStatus {
  const { openHour, closeHour } = getOpeningWindowForDate(selectedDate);
  if (hour24 < openHour || hour24 >= closeHour || minute < 0 || minute > 59) {
    return 'outside_hours';
  }
  const now = new Date();
  const parsed = selectedDate ? parseYMD(selectedDate) : null;
  const isToday = parsed ? toYMD(parsed) === toYMD(now) : false;
  if (isToday && hour24 * 60 + minute <= now.getHours() * 60 + now.getMinutes()) {
    return 'past';
  }
  return 'ok';
}

function buildTimeSlotsForDate(selectedDate: string): Array<{ value: string; hour24: number; minute: number; disabled: boolean }> {
  const now = new Date();
  const parsed = selectedDate ? parseYMD(selectedDate) : null;
  const { openHour, closeHour } = getOpeningWindowForDate(selectedDate);

  const isToday = parsed ? toYMD(parsed) === toYMD(now) : false;
  const nowMins = now.getHours() * 60 + now.getMinutes();

  const slots: Array<{ value: string; hour24: number; minute: number; disabled: boolean }> = [];
  for (let h = openHour; h < closeHour; h++) {
    for (const m of [0, 30]) {
      const slotMins = h * 60 + m;
      const pad = (n: number) => String(n).padStart(2, '0');
      const value = `${pad(h)}:${pad(m)}`;
      const disabled = isToday && slotMins <= nowMins + 5;
      slots.push({ value, hour24: h, minute: m, disabled });
    }
  }
  return slots;
}

type EnPeriod = 'AM' | 'PM';
type AmPeriod = 'ከጠዋቱ' | 'ከሰዓት' | 'ከምሽቱ';

function splitHour24ForDisplay(hour24: number, minute: number): {
  enText: string;
  enPeriod: EnPeriod;
  amText: string;
  amPeriod: AmPeriod;
} {
  const minStr = minute < 10 ? `0${minute}` : String(minute);
  const enHour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  const enPeriod: EnPeriod = hour24 >= 12 ? 'PM' : 'AM';
  const eth = convertToEthiopianTime(hour24, minute);
  const amPeriod: AmPeriod =
    hour24 >= 6 && hour24 < 12
      ? 'ከጠዋቱ'
      : hour24 >= 12 && hour24 < 18
      ? 'ከሰዓት'
      : 'ከምሽቱ';
  return {
    enText: `${enHour12}:${minStr}`,
    enPeriod,
    amText: `${eth.ethHour}:${minStr}`,
    amPeriod,
  };
}

function parseCustomTimeInput(
  rawInput: string,
  enPeriod: EnPeriod,
  amPeriod: AmPeriod,
  language: 'en' | 'am'
): {
  hour24?: number;
  minute?: number;
  nextEnPeriod?: EnPeriod;
  nextAmPeriod?: AmPeriod;
  errorKey?: string;
} {
  const trimmed = rawInput.trim();
  if (!trimmed) return {};

  const ampmMatch = trimmed.match(/\b(am|pm)\s*$/i);
  const explicitAmPm = ampmMatch ? (ampmMatch[1].toUpperCase() as EnPeriod) : null;
  const cleaned = trimmed.replace(/\s*(am|pm)\s*$/i, '').trim();

  let hRaw: number;
  let mRaw: number;

  const colonMatch = cleaned.match(/^(\d{1,2})\s*[:.\s]\s*(\d{1,2})$/);
  if (colonMatch) {
    hRaw = parseInt(colonMatch[1], 10);
    mRaw = parseInt(colonMatch[2], 10);
  } else if (/^\d{3,4}$/.test(cleaned)) {
    const splitAt = cleaned.length - 2;
    hRaw = parseInt(cleaned.slice(0, splitAt), 10);
    mRaw = parseInt(cleaned.slice(splitAt), 10);
  } else if (/^\d{1,2}$/.test(cleaned)) {
    hRaw = parseInt(cleaned, 10);
    mRaw = 0;
  } else {
    return {
      errorKey:
        language === 'am'
          ? 'Use Ethiopian time 1:00–12:59 (e.g. 4:15)'
          : 'Use format H:MM (e.g. 10:15)',
    };
  }

  if (Number.isNaN(hRaw) || Number.isNaN(mRaw) || mRaw < 0 || mRaw > 59) {
    return {
      errorKey:
        language === 'am'
          ? 'Use Ethiopian time 1:00–12:59 (e.g. 4:15)'
          : 'Use format H:MM (e.g. 10:15)',
    };
  }

  if (language === 'am') {
    if (hRaw < 1 || hRaw > 12) {
      return { errorKey: 'Use Ethiopian time 1:00–12:59 (e.g. 4:15)' };
    }
    let effectivePeriod = amPeriod;
    let hour24: number;
    if (hRaw >= 6 && hRaw <= 11) {
      effectivePeriod = 'ከሰዓት';
      hour24 = hRaw + 6; // 12:00..17:59
    } else if (hRaw === 12) {
      if (effectivePeriod === 'ከጠዋቱ') {
        hour24 = 6;
      } else {
        effectivePeriod = 'ከምሽቱ';
        hour24 = 18;
      }
    } else {
      // 1..5
      if (effectivePeriod === 'ከጠዋቱ') {
        hour24 = hRaw + 6; // 07:00..11:59
      } else if (effectivePeriod === 'ከምሽቱ') {
        hour24 = hRaw + 18; // 19:00..23:59
      } else {
        return { errorKey: 'Afternoon in Ethiopian time uses 6:00–11:59 (or pick Morning/Night).' };
      }
    }
    return { hour24, minute: mRaw, nextAmPeriod: effectivePeriod };
  }

  // English mode: standard 12h AM/PM or 24h auto-detect
  if (hRaw > 23) {
    return { errorKey: 'Use format H:MM (e.g. 10:15)' };
  }
  if (hRaw === 0 || hRaw >= 13) {
    const nextEnPeriod: EnPeriod = hRaw >= 12 ? 'PM' : 'AM';
    return { hour24: hRaw, minute: mRaw, nextEnPeriod };
  }
  const effectivePeriod = explicitAmPm || enPeriod;
  const hour24 =
    effectivePeriod === 'AM'
      ? hRaw === 12
        ? 0
        : hRaw
      : hRaw === 12
      ? 12
      : hRaw + 12;
  return { hour24, minute: mRaw, nextEnPeriod: effectivePeriod };
}

export default function ReservationCalendarPicker({
  selectedDate,
  selectedTime,
  onChange,
  maxDays = 28,
}: ReservationCalendarPickerProps) {
  const { t, language } = useLanguage();
  const [isOpen, setIsOpen] = useState(false);
  const [timeMode, setTimeMode] = useState<'select' | 'custom'>('select');
  const [customTimeText, setCustomTimeText] = useState('');
  const [enPeriod, setEnPeriod] = useState<EnPeriod>('AM');
  const [amPeriod, setAmPeriod] = useState<AmPeriod>('ከጠዋቱ');
  const [customTimeError, setCustomTimeError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const today = useMemo(() => startOfDay(new Date()), []);
  const maxDate = useMemo(() => {
    const d = new Date(today);
    d.setDate(d.getDate() + maxDays);
    return startOfDay(d);
  }, [today, maxDays]);

  const [viewMonth, setViewMonth] = useState<{ year: number; month: number }>(() => {
    const parsed = selectedDate ? parseYMD(selectedDate) : null;
    const base = parsed && parsed >= today && parsed <= maxDate ? parsed : today;
    return { year: base.getFullYear(), month: base.getMonth() };
  });

  // Sync viewMonth if selectedDate changes externally into valid range
  useEffect(() => {
    const parsed = selectedDate ? parseYMD(selectedDate) : null;
    if (parsed && parsed >= today && parsed <= maxDate) {
      setViewMonth({ year: parsed.getFullYear(), month: parsed.getMonth() });
    }
  }, [selectedDate, today, maxDate]);

  // Close calendar when clicking outside or pressing Escape
  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  // Calendar grid for viewMonth
  const firstOfMonth = new Date(viewMonth.year, viewMonth.month, 1);
  const daysInMonth = new Date(viewMonth.year, viewMonth.month + 1, 0).getDate();
  const startWeekday = firstOfMonth.getDay();

  // Only allow navigating to adjacent month if it actually contains valid days
  const canGoPrevMonth = useMemo(() => {
    const prevMonthLastDay = new Date(viewMonth.year, viewMonth.month, 0);
    return startOfDay(prevMonthLastDay) >= today;
  }, [viewMonth, today]);

  const canGoNextMonth = useMemo(() => {
    const nextMonthFirstDay = new Date(viewMonth.year, viewMonth.month + 1, 1);
    return startOfDay(nextMonthFirstDay) <= maxDate;
  }, [viewMonth, maxDate]);

  const goPrevMonth = () => {
    if (!canGoPrevMonth) return;
    setViewMonth((prev) => {
      const d = new Date(prev.year, prev.month - 1, 1);
      return { year: d.getFullYear(), month: d.getMonth() };
    });
  };

  const goNextMonth = () => {
    if (!canGoNextMonth) return;
    setViewMonth((prev) => {
      const d = new Date(prev.year, prev.month + 1, 1);
      return { year: d.getFullYear(), month: d.getMonth() };
    });
  };

  const handleSelectDay = (dayNum: number) => {
    const clicked = new Date(viewMonth.year, viewMonth.month, dayNum);
    if (clicked < today || clicked > maxDate) return;
    const ymd = toYMD(clicked);
    let nextTime = selectedTime;
    if (nextTime) {
      const parts = nextTime.split(':').map(Number);
      const h = parts[0];
      const m = parts[1];
      if (
        parts.length !== 2 ||
        Number.isNaN(h) ||
        Number.isNaN(m) ||
        validateTimeForDate(ymd, h, m) !== 'ok'
      ) {
        nextTime = '';
      }
    }
    setCustomTimeError(null);
    onChange(ymd, nextTime);
    // Close calendar automatically once the user picks a day
    setIsOpen(false);
  };

  // Keep custom input text & period aligned whenever selectedTime or language changes externally.
  useEffect(() => {
    if (!selectedTime || !/^\d{2}:\d{2}$/.test(selectedTime)) return;
    const [h, m] = selectedTime.split(':').map(Number);
    const display = splitHour24ForDisplay(h, m);
    if (language === 'am') {
      setCustomTimeText(display.amText);
      setAmPeriod(display.amPeriod);
    } else {
      setCustomTimeText(display.enText);
      setEnPeriod(display.enPeriod);
    }
    setCustomTimeError(null);
  }, [selectedTime, language]);

  const applyCustomTime = (rawText: string, nextEnPeriod: EnPeriod, nextAmPeriod: AmPeriod) => {
    const trimmed = rawText.trim();
    if (!trimmed) {
      setCustomTimeError(null);
      if (selectedTime) onChange(selectedDate, '');
      return;
    }
    const parsed = parseCustomTimeInput(trimmed, nextEnPeriod, nextAmPeriod, language);
    if (parsed.errorKey || parsed.hour24 === undefined || parsed.minute === undefined) {
      setCustomTimeError(t(parsed.errorKey || 'Use format H:MM (e.g. 10:15)'));
      if (selectedTime) onChange(selectedDate, '');
      return;
    }
    if (parsed.nextEnPeriod && parsed.nextEnPeriod !== nextEnPeriod) {
      setEnPeriod(parsed.nextEnPeriod);
    }
    if (parsed.nextAmPeriod && parsed.nextAmPeriod !== nextAmPeriod) {
      setAmPeriod(parsed.nextAmPeriod);
    }
    const status = validateTimeForDate(selectedDate, parsed.hour24, parsed.minute);
    if (status === 'outside_hours') {
      setCustomTimeError(t('Selected time is outside our opening hours.'));
      if (selectedTime) onChange(selectedDate, '');
      return;
    }
    if (status === 'past') {
      setCustomTimeError(t('Selected time has already passed today.'));
      if (selectedTime) onChange(selectedDate, '');
      return;
    }
    const pad = (n: number) => String(n).padStart(2, '0');
    const canonical = `${pad(parsed.hour24)}:${pad(parsed.minute)}`;
    setCustomTimeError(null);
    onChange(selectedDate, canonical);
  };

  const switchToTimeMode = (mode: 'select' | 'custom') => {
    setTimeMode(mode);
    setCustomTimeError(null);
    if (mode === 'custom') {
      if (selectedTime && /^\d{2}:\d{2}$/.test(selectedTime)) {
        const [h, m] = selectedTime.split(':').map(Number);
        const display = splitHour24ForDisplay(h, m);
        if (language === 'am') {
          setCustomTimeText(display.amText);
          setAmPeriod(display.amPeriod);
        } else {
          setCustomTimeText(display.enText);
          setEnPeriod(display.enPeriod);
        }
      }
    }
  };

  const displayDateValue = useMemo(() => {
    if (!selectedDate) return '';
    return formatReservationDateDisplay(selectedDate, language);
  }, [selectedDate, language]);

  const monthHeading = useMemo(() => {
    const monthName = language === 'am' ? MONTHS_AM[viewMonth.month] : MONTHS_EN[viewMonth.month];
    return `${monthName} ${viewMonth.year}`;
  }, [viewMonth, language]);

  const timeSlots = useMemo(() => buildTimeSlotsForDate(selectedDate), [selectedDate]);
  const availableTimeSlots = useMemo(() => timeSlots.filter((s) => !s.disabled), [timeSlots]);
  const weekdays = language === 'am' ? WEEKDAYS_AM : WEEKDAYS_EN;
  const todayYmd = toYMD(today);

  return (
    <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-4">
      {/* Date input + custom normal calendar popover */}
      <div ref={containerRef} className="relative">
        <label htmlFor="bk-date" className="block text-[14.5px] text-[var(--muted)] mb-2">
          {t('Date')}
        </label>
        <div className="relative">
          <input
            id="bk-date"
            type="text"
            readOnly
            value={displayDateValue}
            onClick={() => setIsOpen((prev) => !prev)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setIsOpen((prev) => !prev);
              }
            }}
            placeholder={t('Select date')}
            className="field w-full h-12 pl-4 pr-11 text-[15px] cursor-pointer select-none"
          />
          <button
            type="button"
            onClick={() => setIsOpen((prev) => !prev)}
            aria-label={t('Open calendar')}
            aria-expanded={isOpen}
            aria-haspopup="dialog"
            className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-[var(--muted)] hover:text-[var(--accent)] hover:bg-[var(--accent-soft)]/60 transition-colors cursor-pointer"
          >
            <i className="ph ph-calendar-blank text-[18px]"></i>
          </button>
        </div>

        {isOpen && (
          <div
            role="dialog"
            aria-label={t('Reservation calendar')}
            className="absolute left-0 top-full mt-2 z-50 w-full sm:w-[336px] max-w-full sm:max-w-[calc(100vw-2rem)] rounded-[16px] bg-[var(--surface)] border border-[var(--border)] shadow-[var(--shadow)] p-3 sm:p-4 animate-fade-in"
          >
            {/* Header: locked to valid months/year — no year switcher */}
            <div className="flex items-center justify-between gap-2 mb-3 pb-2.5 border-b border-[var(--border)]">
              <button
                type="button"
                onClick={goPrevMonth}
                disabled={!canGoPrevMonth}
                aria-label={t('Previous month')}
                className="w-8 h-8 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] flex items-center justify-center text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0"
              >
                <i className="ph ph-caret-left text-sm font-bold"></i>
              </button>

              <span className="font-display text-[15.5px] font-bold text-[var(--text)] select-none text-center truncate px-1">
                {monthHeading}
              </span>

              <button
                type="button"
                onClick={goNextMonth}
                disabled={!canGoNextMonth}
                aria-label={t('Next month')}
                className="w-8 h-8 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] flex items-center justify-center text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0"
              >
                <i className="ph ph-caret-right text-sm font-bold"></i>
              </button>
            </div>

            {/* Weekday header row */}
            <div className="grid grid-cols-7 gap-1 sm:gap-1.5 mb-1.5 text-center">
              {weekdays.map((wd) => (
                <div
                  key={wd}
                  className={`h-7 flex items-center justify-center text-[11.5px] font-semibold text-[var(--muted)] select-none whitespace-nowrap ${
                    language === 'am' ? '' : 'uppercase tracking-wider'
                  }`}
                >
                  {wd}
                </div>
              ))}
            </div>

            {/* Day cells */}
            <div className="grid grid-cols-7 gap-1 sm:gap-1.5">
              {Array.from({ length: startWeekday }).map((_, idx) => (
                <div key={`empty-${idx}`} className="h-9" />
              ))}

              {Array.from({ length: daysInMonth }).map((_, idx) => {
                const dayNum = idx + 1;
                const cellDate = new Date(viewMonth.year, viewMonth.month, dayNum);
                const cellYmd = toYMD(cellDate);
                const isDisabled = cellDate < today || cellDate > maxDate;
                const isToday = cellYmd === todayYmd;
                const isSelected = cellYmd === selectedDate;
                const cellAriaLabel =
                  language === 'am'
                    ? `${WEEKDAYS_FULL_AM[cellDate.getDay()]}፣ ${MONTHS_AM[cellDate.getMonth()]} ${dayNum}፣ ${cellDate.getFullYear()}`
                    : `${WEEKDAYS_FULL_EN[cellDate.getDay()]}, ${MONTHS_EN[cellDate.getMonth()]} ${dayNum}, ${cellDate.getFullYear()}`;

                return (
                  <button
                    key={cellYmd}
                    type="button"
                    disabled={isDisabled}
                    onClick={() => handleSelectDay(dayNum)}
                    aria-label={cellAriaLabel}
                    aria-pressed={isSelected}
                    className={`h-9 w-full rounded-[10px] text-[13.5px] font-medium transition-all flex items-center justify-center ${
                      isSelected
                        ? 'bg-[var(--accent)] text-[var(--accent-contrast)] font-bold shadow-sm cursor-pointer'
                        : isDisabled
                        ? 'text-[var(--muted)] opacity-25 cursor-not-allowed'
                        : isToday
                        ? 'border border-[var(--accent)]/60 text-[var(--accent)] font-bold hover:bg-[var(--accent-soft)] cursor-pointer'
                        : 'text-[var(--text)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] cursor-pointer'
                    }`}
                  >
                    {dayNum}
                  </button>
                );
              })}
            </div>

            <div className="mt-3 pt-2.5 border-t border-[var(--border)] flex items-center justify-between gap-3 text-[11.5px] text-[var(--muted)]">
              <span className="leading-snug">{t('Bookings open up to 28 days ahead')}</span>
              <span className="font-mono text-[var(--accent)] font-semibold shrink-0">{viewMonth.year}</span>
            </div>
          </div>
        )}
      </div>

      {/* Time selector: supports both preset slots & exact custom time entry */}
      <div>
        <div className="flex items-center justify-between gap-2 mb-2">
          <label htmlFor="bk-time" className="block text-[14.5px] text-[var(--muted)]">
            {t('Time')}
          </label>
          <div className="inline-flex rounded-full p-0.5 bg-[var(--surface-2,var(--surface))] border border-[var(--border)]">
            <button
              type="button"
              onClick={() => switchToTimeMode('select')}
              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition-all cursor-pointer ${
                timeMode === 'select'
                  ? 'bg-[var(--accent)] text-[var(--accent-contrast)] shadow-sm'
                  : 'text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              {t('Select')}
            </button>
            <button
              type="button"
              onClick={() => switchToTimeMode('custom')}
              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition-all cursor-pointer ${
                timeMode === 'custom'
                  ? 'bg-[var(--accent)] text-[var(--accent-contrast)] shadow-sm'
                  : 'text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              {t('Custom')}
            </button>
          </div>
        </div>

        {timeMode === 'select' ? (
          <div className="relative">
            <select
              id="bk-time"
              value={selectedTime}
              onChange={(e) => {
                if (e.target.value === '__custom__') {
                  switchToTimeMode('custom');
                  return;
                }
                setCustomTimeError(null);
                onChange(selectedDate, e.target.value);
              }}
              disabled={availableTimeSlots.length === 0}
              className="field w-full h-12 pl-4 pr-10 text-[15px] appearance-none cursor-pointer disabled:opacity-50"
            >
              <option value="">
                {availableTimeSlots.length === 0
                  ? t('No times left today — pick another date')
                  : t('Select time')}
              </option>
              {selectedTime &&
                !availableTimeSlots.some((s) => s.value === selectedTime) &&
                /^\d{2}:\d{2}$/.test(selectedTime) && (() => {
                  const [ch, cm] = selectedTime.split(':').map(Number);
                  const customLabel =
                    language === 'am'
                      ? convertToEthiopianTime(ch, cm).formattedAm
                      : formatStandardTime(ch, cm);
                  return (
                    <option value={selectedTime}>
                      {customLabel}
                    </option>
                  );
                })()}
              {availableTimeSlots.map((slot) => {
                const std = formatStandardTime(slot.hour24, slot.minute);
                const eth = convertToEthiopianTime(slot.hour24, slot.minute);
                const label = language === 'am' ? eth.formattedAm : std;
                return (
                  <option key={slot.value} value={slot.value}>
                    {label}
                  </option>
                );
              })}
              <option value="__custom__">{t('Enter exact time...')}</option>
            </select>
            <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-[var(--muted)]">
              <i className="ph ph-clock text-[18px]"></i>
            </span>
          </div>
        ) : (
          <div>
            <div className="flex items-stretch gap-2">
              <input
                id="bk-time"
                type="text"
                inputMode="numeric"
                value={customTimeText}
                onChange={(e) => {
                  const val = e.target.value;
                  setCustomTimeText(val);
                  applyCustomTime(val, enPeriod, amPeriod);
                }}
                onBlur={() => {
                  if (selectedTime && /^\d{2}:\d{2}$/.test(selectedTime)) {
                    const [h, m] = selectedTime.split(':').map(Number);
                    const display = splitHour24ForDisplay(h, m);
                    setCustomTimeText(language === 'am' ? display.amText : display.enText);
                  }
                }}
                placeholder={language === 'am' ? 'ምሳሌ 4:15' : 'e.g. 10:15'}
                aria-label={t('Enter exact time...')}
                className="field flex-1 min-w-0 h-12 px-3.5 text-[15px] font-mono"
              />
              {language === 'am' ? (
                <select
                  aria-label={t('Period')}
                  value={amPeriod}
                  onChange={(e) => {
                    const nextP = e.target.value as AmPeriod;
                    setAmPeriod(nextP);
                    if (customTimeText.trim()) {
                      applyCustomTime(customTimeText, enPeriod, nextP);
                    }
                  }}
                  className="field h-12 px-3 text-[13.5px] font-semibold shrink-0 cursor-pointer"
                >
                  <option value="ከጠዋቱ">ከጠዋቱ</option>
                  <option value="ከሰዓት">ከሰዓት</option>
                  <option value="ከምሽቱ">ከምሽቱ</option>
                </select>
              ) : (
                <select
                  aria-label={t('Period')}
                  value={enPeriod}
                  onChange={(e) => {
                    const nextP = e.target.value as EnPeriod;
                    setEnPeriod(nextP);
                    if (customTimeText.trim()) {
                      applyCustomTime(customTimeText, nextP, amPeriod);
                    }
                  }}
                  className="field h-12 px-3 text-[13.5px] font-semibold shrink-0 cursor-pointer"
                >
                  <option value="AM">AM</option>
                  <option value="PM">PM</option>
                </select>
              )}
            </div>
            {customTimeError ? (
              <p className="mt-1.5 text-[11.5px] text-amber-500 dark:text-amber-400 font-medium leading-snug">
                {customTimeError}
              </p>
            ) : (
              <p className="mt-1 text-[11px] text-[var(--muted)] leading-snug">
                {language === 'am'
                  ? 'ምሳሌ፡ ከጠዋቱ 4:15 ወይም ከሰዓት 9:33'
                  : 'e.g. 10:15 AM or 3:33 PM'}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
