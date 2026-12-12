let timeFmt: Intl.DateTimeFormat | null = null;
let shortDateFmt: Intl.DateTimeFormat | null = null;
let weekdayFmt: Intl.DateTimeFormat | null = null;
let dayThisYearFmt: Intl.DateTimeFormat | null = null;
let dayWithYearFmt: Intl.DateTimeFormat | null = null;
let dateTimeFmt: Intl.DateTimeFormat | null = null;
let monthDayFmt: Intl.DateTimeFormat | null = null;
let monthDayYearFmt: Intl.DateTimeFormat | null = null;
let mediumDateTimeFmt: Intl.DateTimeFormat | null = null;

function cachedFmt(
  current: Intl.DateTimeFormat | null,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  return current ?? new Intl.DateTimeFormat(undefined, options);
}

export function formatDateTime(iso: string): string {
  dateTimeFmt = cachedFmt(dateTimeFmt, {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
  return dateTimeFmt.format(new Date(iso));
}

export function formatMonthDay(date: Date, includeYear = false): string {
  if (includeYear) {
    monthDayYearFmt = cachedFmt(monthDayYearFmt, { month: "short", day: "numeric", year: "numeric" });
    return monthDayYearFmt.format(date);
  }
  monthDayFmt = cachedFmt(monthDayFmt, { month: "short", day: "numeric" });
  return monthDayFmt.format(date);
}

export function formatMediumDateTime(date: Date): string {
  mediumDateTimeFmt = cachedFmt(mediumDateTimeFmt, { dateStyle: "medium", timeStyle: "short" });
  return mediumDateTimeFmt.format(date);
}

export function messageTime(iso: string): string {
  timeFmt = cachedFmt(timeFmt, { hour: "numeric", minute: "2-digit" });
  return timeFmt.format(new Date(iso));
}

export function messageStamp(iso: string, now = new Date()): string {
  const d = new Date(iso);
  timeFmt = cachedFmt(timeFmt, { hour: "numeric", minute: "2-digit" });
  const time = timeFmt.format(d);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const daysAgo = Math.round((today - day) / 86_400_000);
  if (daysAgo <= 0) return time;
  if (daysAgo === 1) return `Yesterday at ${time}`;
  shortDateFmt = cachedFmt(shortDateFmt, { day: "numeric", month: "numeric", year: "2-digit" });
  return `${shortDateFmt.format(d)}, ${time}`;
}

export function sameDay(a: string, b: string): boolean {
  const da = new Date(a);
  const db = new Date(b);
  return da.getFullYear() === db.getFullYear() && da.getMonth() === db.getMonth() && da.getDate() === db.getDate();
}

export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const daysAgo = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (daysAgo === 0) return "Today";
  if (daysAgo === 1) return "Yesterday";
  if (daysAgo > 1 && daysAgo < 7) {
    weekdayFmt = cachedFmt(weekdayFmt, { weekday: "long" });
    return weekdayFmt.format(d);
  }
  if (d.getFullYear() === now.getFullYear()) {
    dayThisYearFmt = cachedFmt(dayThisYearFmt, { weekday: "short", month: "short", day: "numeric" });
    return dayThisYearFmt.format(d);
  }
  dayWithYearFmt = cachedFmt(dayWithYearFmt, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
  return dayWithYearFmt.format(d);
}
