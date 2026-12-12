import type { UiPreferences } from '../../../packages/contracts/preferences';

export type TimeFormat = UiPreferences['timeFormat'];

/** One hour-cycle rule for displayed absolute local clock times (T07/R10).
 * Schedules, explicitly labelled UTC logs, source timestamps and relative "ago"
 * values keep their own semantics and must not route through this helper. */
export function localTimeOptions(timeFormat: TimeFormat, base: Intl.DateTimeFormatOptions = {}): Intl.DateTimeFormatOptions {
  return timeFormat === 'system' ? base : { ...base, hour12: timeFormat === '12h' };
}

/** Clock-only display (last checked, device expiry): minute precision by default. */
export function formatLocalClock(value: string | number | Date, timeFormat: TimeFormat, locale?: string, options: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }): string {
  return new Date(value).toLocaleTimeString(locale, localTimeOptions(timeFormat, options));
}

/** Date+time display (captured/checked stamps): caller keeps its date/time semantics. */
export function formatLocalDateTime(value: string | number | Date, timeFormat: TimeFormat, locale?: string, options: Intl.DateTimeFormatOptions = {}): string {
  return new Date(value).toLocaleString(locale, localTimeOptions(timeFormat, options));
}



/** Relative "ago" display for past timestamps (stash ages, server uptime). */
export function formatRelative(value: string | number | Date, now: number | Date = Date.now()): string {
  const seconds = Math.max(0, Math.round(((typeof now === 'number' ? now : now.getTime()) - new Date(value).getTime()) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60); if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60); if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24); if (days < 7) return `${days} day${days === 1 ? '' : 's'} ago`;
  const weeks = Math.floor(days / 7); if (weeks < 52) return `${weeks} wk ago`;
  return `${Math.floor(weeks / 52)} yr ago`;
}

const validDayValue = (value: string | number | Date) => !Number.isNaN(new Date(value).getTime());

/** Local calendar day key 'YYYY-MM-DD' in the runtime zone; null when invalid. */
export function localDayKey(value: string | number | Date): string | null {
  if (!validDayValue(value)) return null;
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function dayOfKey(dayKey: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey);
  if (!match) return null;
  const day = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(day.getTime()) ? null : day;
}

/** Date header label relative to `now`. */
export function formatDayLabel(dayKey: string, now: Date, locale?: string): string {
  const day = dayOfKey(dayKey), todayKey = localDayKey(now);
  if (!day || !todayKey) return '';
  const today = dayOfKey(todayKey)!;
  const diffDays = Math.round((Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) - Date.UTC(day.getFullYear(), day.getMonth(), day.getDate())) / 86400000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  const options: Intl.DateTimeFormatOptions = diffDays >= 2 && diffDays <= 6 ? { weekday: 'long' } : day.getFullYear() === now.getFullYear() ? { month: 'long', day: 'numeric' } : { month: 'long', day: 'numeric', year: 'numeric' };
  return day.toLocaleDateString(locale, options);
}

/** Full local date for a day separator accessible name. */
export function formatDayFull(dayKey: string, locale?: string): string {
  const day = dayOfKey(dayKey);
  return day ? day.toLocaleDateString(locale, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }) : '';
}

/** Whole-seconds run duration for the transcript ("Worked for 1m 12s"): fixed
 * English unit letters; once a higher unit appears every lower unit is shown;
 * hours never roll into days. Negative/non-finite input reads as 0. */
export function formatTurnDuration(ms: number): string {
  const total = Math.floor(Math.max(0, Number.isFinite(ms) ? ms : 0) / 1000);
  if (total < 1) return '<1s';
  const seconds = total % 60, minutes = Math.floor(total / 60) % 60, hours = Math.floor(total / 3600);
  if (hours) return `${hours}h ${minutes}m ${seconds}s`;
  if (minutes) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

/** ISO 8601 duration for `<time dateTime>` matching formatTurnDuration. */
export function isoDuration(ms: number): string {
  const total = Math.floor(Math.max(0, Number.isFinite(ms) ? ms : 0) / 1000);
  const seconds = total % 60, minutes = Math.floor(total / 60) % 60, hours = Math.floor(total / 3600);
  return `PT${hours ? hours + 'H' : ''}${minutes ? minutes + 'M' : ''}${seconds}S`;
}
