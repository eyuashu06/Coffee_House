/**
 * Ethiopian Traditional Time Converter.
 *
 * In Ethiopia, the 12-hour day cycle begins at dawn (6:00 AM Gregorian is 12:00 sunrise).
 * The 1st hour of daytime is 7:00 AM (ጠዋት 1:00).
 * The 1st hour of nighttime is 7:00 PM (ምሽት 1:00).
 * 9:00 PM (21:00) is 3:00 Night (ምሽት 3:00).
 * 10:00 PM (22:00) is 4:00 Night (ምሽት 4:00).
 */

export interface EthiopianTimeResult {
  ethHour: number;
  minute: number;
  minuteStr: string;
  periodAm: string;
  periodEn: string;
  formattedAm: string;
  formattedEn: string;
}

export function convertToEthiopianTime(hour24: number, minute: number): EthiopianTimeResult {
  const ethHour = ((hour24 - 6 + 12) % 12) || 12;
  const minuteStr = minute < 10 ? `0${minute}` : String(minute);

  let periodAm = 'ከጠዋቱ';
  let periodEn = 'Morning';

  if (hour24 >= 6 && hour24 < 12) {
    periodAm = 'ከጠዋቱ';
    periodEn = 'Morning';
  } else if (hour24 >= 12 && hour24 < 18) {
    periodAm = 'ከሰዓት';
    periodEn = 'Afternoon';
  } else if (hour24 >= 18 && hour24 < 24) {
    periodAm = 'ከምሽቱ';
    periodEn = 'Night';
  } else {
    periodAm = 'ከሌሊቱ';
    periodEn = 'Dawn';
  }

  return {
    ethHour,
    minute,
    minuteStr,
    periodAm,
    periodEn,
    formattedAm: `${periodAm} ${ethHour}:${minuteStr}`,
    formattedEn: `${ethHour}:${minuteStr} ${periodEn}`,
  };
}

/**
 * Format any ISO date/time string (e.g. "2026-10-21T13:00" or Date object) into Ethiopian time.
 */
export function formatEthiopianTime(
  dateOrStr: string | Date | null | undefined,
  lang: 'en' | 'am' = 'en'
): string {
  if (!dateOrStr) return '';
  const d = typeof dateOrStr === 'string' ? new Date(dateOrStr) : dateOrStr;
  if (isNaN(d.getTime())) return '';

  const res = convertToEthiopianTime(d.getHours(), d.getMinutes());
  return lang === 'am' ? res.formattedAm : res.formattedEn;
}

/**
 * Operating Hours check for Artisanal Reserve / Buna Hub:
 * - Sunday - Thursday: Closes at 3:00 Night Ethiopian (21:00 / 9:00 PM EAT)
 *   (Mon - Thu opens at 1:00 morning / 7:00 AM EAT, Sun opens at 2:00 morning / 8:00 AM EAT)
 * - Friday & Saturday: Closes at 4:00 Night Ethiopian (22:00 / 10:00 PM EAT)
 *   (Fri - Sat opens at 1:00 morning / 7:00 AM EAT)
 */
export function isWithinEthiopianOperatingHours(date: Date = new Date()): boolean {
  // Convert instant directly to East Africa Time (EAT = UTC+3, no DST) without
  // relying on the browser's local timezone or DST rules.
  const eatTime = new Date(date.getTime() + 3 * 3600000);
  const day = eatTime.getUTCDay(); // 0 is Sunday, 5 is Friday, 6 is Saturday
  const mins = eatTime.getUTCHours() * 60 + eatTime.getUTCMinutes();

  if (day === 5 || day === 6) {
    // Friday & Saturday: 07:00 (1:00 morning) to 22:00 (4:00 night)
    return mins >= 7 * 60 && mins < 22 * 60;
  } else if (day === 0) {
    // Sunday: 08:00 (2:00 morning) to 21:00 (3:00 night)
    return mins >= 8 * 60 && mins < 21 * 60;
  } else {
    // Monday - Thursday: 07:00 (1:00 morning) to 21:00 (3:00 night)
    return mins >= 7 * 60 && mins < 21 * 60;
  }
}

/**
 * Format a 24-hour clock into standard 12-hour English AM/PM string (e.g. 7:00 AM, 9:00 PM).
 */
export function formatStandardTime(hour24: number, minute: number): string {
  const period = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  const minuteStr = minute < 10 ? `0${minute}` : String(minute);
  return `${hour12}:${minuteStr} ${period}`;
}

/**
 * Format any Date/ISO timestamp strictly for the active UI language:
 * - English ('en'): worldwide 12-hour standard time (e.g. "3:33 PM", "10:30 AM")
 * - Amharic ('am'): traditional Ethiopian 12-hour clock (e.g. "ከሰዓት 9:33", "ከጠዋቱ 4:30")
 */
export function formatTimeForLanguage(
  dateOrStr: string | Date | null | undefined,
  language: 'en' | 'am' = 'en'
): string {
  if (!dateOrStr) return '';
  const d = typeof dateOrStr === 'string' ? new Date(dateOrStr) : dateOrStr;
  if (isNaN(d.getTime())) return '';
  if (language === 'am') {
    return convertToEthiopianTime(d.getHours(), d.getMinutes()).formattedAm;
  }
  return formatStandardTime(d.getHours(), d.getMinutes());
}

/**
 * Format only the calendar date for the active language (no clock time, preventing
 * browser `am-ET` locales from rendering western AM/PM hours beside Ethiopian time).
 */
export function formatDateForLanguage(
  dateOrStr: string | Date | null | undefined,
  language: 'en' | 'am' = 'en',
  options?: { includeWeekday?: boolean; includeYear?: boolean }
): string {
  if (!dateOrStr) return '';
  const d = typeof dateOrStr === 'string' ? new Date(dateOrStr) : dateOrStr;
  if (isNaN(d.getTime())) return '';
  const locale = language === 'am' ? 'am-ET' : 'en-ET';
  const fmtOptions: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
  };
  if (options?.includeWeekday) fmtOptions.weekday = 'short';
  if (options?.includeYear) fmtOptions.year = 'numeric';
  return d.toLocaleDateString(locale, fmtOptions);
}

/**
 * Format a full date + time in a single consistent timeline for the active UI language:
 * - English ('en'): localized date + standard 12-hour AM/PM time (e.g. "Sat, Dec 5, 2026 · 10:30 AM")
 * - Amharic ('am'): localized date + Ethiopian traditional clock (e.g. "ቅዳሜ፣ ዲሴም 5 2026 · ከጠዋቱ 4:30")
 */
export function formatDateTimeForLanguage(
  dateOrStr: string | Date | null | undefined,
  language: 'en' | 'am' = 'en',
  options?: { includeWeekday?: boolean; includeYear?: boolean }
): string {
  const datePart = formatDateForLanguage(dateOrStr, language, options);
  const timePart = formatTimeForLanguage(dateOrStr, language);
  if (datePart && timePart) return `${datePart} · ${timePart}`;
  return datePart || timePart;
}

/**
 * Convert an Ethiopian daytime opening hour (1..5 -> 7 AM..11 AM, 12 -> 6 AM) to 24-hour clock.
 */
function ethiopianOpenTo24Hour(ethHour: number): number {
  if (ethHour === 12) return 6;
  if (ethHour >= 1 && ethHour <= 5) return ethHour + 6;
  return ethHour + 6;
}

/**
 * Convert an Ethiopian closing hour (1..5 night -> 7 PM..11 PM, 12 dusk -> 6 PM, 7..11 afternoon -> 1 PM..5 PM) to 24-hour clock.
 */
function ethiopianCloseTo24Hour(ethHour: number, isAfternoon = false): number {
  if (isAfternoon && ethHour >= 7 && ethHour <= 11) return ethHour + 6;
  if (ethHour === 12) return 18;
  if (ethHour >= 1 && ethHour <= 5) return ethHour + 18;
  if (ethHour >= 7 && ethHour <= 11) return ethHour + 6;
  if (ethHour === 6) return 12;
  return ethHour;
}

/**
 * Format cafe opening hours consistently for the selected language:
 * - English (`en`): Standard time (e.g. "7:00 AM – 9:00 PM")
 * - Amharic (`am`): Ethiopian local time (e.g. "ከጠዋቱ 1:00 – ከምሽቱ 3:00")
 */
export function formatOpeningHoursDisplay(
  rawHours: string | null | undefined,
  language: 'en' | 'am' = 'en'
): string {
  let text = (rawHours || '').trim();
  if (!text) {
    return language === 'am' ? 'ከጠዋቱ 1:00 – ከምሽቱ 3:00' : '7:00 AM – 9:00 PM';
  }

  // Normalize stale legacy seeded schedule "7:00 AM – 11:00 PM" -> "7:00 AM – 9:00 PM"
  if (/^7:00\s*AM\s*[-–]\s*11:00\s*PM$/i.test(text)) {
    text = '7:00 AM – 9:00 PM';
  }

  const hasAmPm = /\b(AM|PM)\b/i.test(text);

  if (hasAmPm) {
    if (language === 'en') {
      return text.replace(/\s*[-–]\s*/g, (m) => (m.includes('–') || m.includes(' - ') ? ' – ' : '-'))
        .replace(/Mon\s*–\s*Thu/gi, 'Mon – Thu')
        .replace(/Fri\s*–\s*Sat/gi, 'Fri – Sat');
    }

    // Convert standard AM/PM times and day names to Amharic Ethiopian time
    let am = text.replace(/\b(\d{1,2}):(\d{2})\s*(AM|PM)\b/gi, (_, hStr, mStr, ap) => {
      let hour = parseInt(hStr, 10);
      const minute = parseInt(mStr, 10);
      const period = ap.toUpperCase();
      if (period === 'PM' && hour !== 12) hour += 12;
      if (period === 'AM' && hour === 12) hour = 0;
      return convertToEthiopianTime(hour, minute).formattedAm;
    });

    const dayReplacements: [RegExp, string][] = [
      [/\bMon\s*[-–]\s*Thu\b/gi, 'ሰኞ – ሐሙስ'],
      [/\bFri\s*[-–]\s*Sat\b/gi, 'ዓርብ – ቅዳሜ'],
      [/\bMon\s*[-–]\s*Sun\b/gi, 'ሰኞ – እሁድ'],
      [/\bMonday\b/gi, 'ሰኞ'],
      [/\bTuesday\b/gi, 'ማክሰኞ'],
      [/\bWednesday\b/gi, 'ረቡዕ'],
      [/\bThursday\b/gi, 'ሐሙስ'],
      [/\bFriday\b/gi, 'ዓርብ'],
      [/\bSaturday\b/gi, 'ቅዳሜ'],
      [/\bSunday\b/gi, 'እሁድ'],
      [/\bMon\b/gi, 'ሰኞ'],
      [/\bTue\b/gi, 'ማክሰኞ'],
      [/\bWed\b/gi, 'ረቡዕ'],
      [/\bThu\b/gi, 'ሐሙስ'],
      [/\bFri\b/gi, 'ዓርብ'],
      [/\bSat\b/gi, 'ቅዳሜ'],
      [/\bSun\b/gi, 'እሁድ'],
    ];
    for (const [pattern, repl] of dayReplacements) {
      am = am.replace(pattern, repl);
    }
    return am.replace(/,\s*/g, '፣ ');
  }

  // Handle Ethiopian range format without AM/PM (e.g. "1:00 – 3:00", "2:00 – 4:00", "ከጠዋቱ 1:00 – ከምሽቱ 3:00")
  const rangeMatch = text.match(/(\d{1,2}):(\d{2})\s*[-–]\s*(?:ከ[^\d]*\s*)?(\d{1,2}):(\d{2})/);
  if (rangeMatch) {
    const openEthH = parseInt(rangeMatch[1], 10);
    const openM = parseInt(rangeMatch[2], 10);
    const closeEthH = parseInt(rangeMatch[3], 10);
    const closeM = parseInt(rangeMatch[4], 10);

    const open24 = ethiopianOpenTo24Hour(openEthH);
    const close24 = ethiopianCloseTo24Hour(closeEthH, text.includes('ከሰዓት') || text.includes('ከቀኑ'));

    if (language === 'en') {
      return `${formatStandardTime(open24, openM)} – ${formatStandardTime(close24, closeM)}`;
    }
    return `${convertToEthiopianTime(open24, openM).formattedAm} – ${convertToEthiopianTime(close24, closeM).formattedAm}`;
  }

  return text;
}

/**
 * Format afternoon coffee ceremony time cleanly in Standard (EN) or Ethiopian (AM) format.
 */
export function formatCeremonyTimeDisplay(
  rawCeremony: string | null | undefined,
  language: 'en' | 'am' = 'en'
): string {
  const text = (rawCeremony || '').trim();
  if (!text) {
    return language === 'am' ? 'ከቀኑ 9:00' : '3:00 PM';
  }

  const ampmMatch = text.match(/\b(\d{1,2}):(\d{2})\s*(AM|PM)\b/i);
  if (ampmMatch) {
    let hour = parseInt(ampmMatch[1], 10);
    const minute = parseInt(ampmMatch[2], 10);
    const period = ampmMatch[3].toUpperCase();
    if (period === 'PM' && hour !== 12) hour += 12;
    if (period === 'AM' && hour === 12) hour = 0;
    if (language === 'en') return formatStandardTime(hour, minute);
    const eth = convertToEthiopianTime(hour, minute);
    return hour >= 12 && hour < 18 ? `ከቀኑ ${eth.ethHour}:${eth.minuteStr}` : eth.formattedAm;
  }

  const numMatch = text.match(/(\d{1,2}):(\d{2})/);
  if (numMatch) {
    const ethH = parseInt(numMatch[1], 10);
    const minute = parseInt(numMatch[2], 10);
    // Ceremony is afternoon (6..11 Ethiopian -> 12..17 / 12 PM..5 PM)
    const hour24 = ethH === 12 ? 18 : ethH >= 6 ? ethH + 6 : ethH + 12;
    if (language === 'en') {
      return formatStandardTime(hour24, minute);
    }
    const minStr = minute < 10 ? `0${minute}` : String(minute);
    return `ከቀኑ ${ethH}:${minStr}`;
  }

  return text;
}
