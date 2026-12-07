const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function formatTime(input: string | Date): string {
  const d = typeof input === 'string' ? new Date(input) : input;
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "7 Dec" */
export function formatDayMonth(input: string | Date): string {
  const d = typeof input === 'string' ? new Date(input) : input;
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
}

/** "7 Dec 2026" */
export function formatDate(input: string | Date): string {
  const d = typeof input === 'string' ? new Date(input) : input;
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]} ${d.getFullYear()}`;
}

/** "7 Dec, 18:14" */
export function formatDateTimeShort(input: string | Date): string {
  return `${formatDayMonth(input)}, ${formatTime(input)}`;
}

/** "7 Dec 2026, 18:14" */
export function formatDateTime(input: string | Date): string {
  return `${formatDate(input)}, ${formatTime(input)}`;
}

/** "1 – 7 Dec" */
export function formatPeriod(start: string, end: string): string {
  const s = new Date(start);
  const e = new Date(end);
  if (s.getMonth() === e.getMonth()) {
    return `${s.getDate()} – ${e.getDate()} ${MONTHS_SHORT[e.getMonth()]}`;
  }
  return `${formatDayMonth(s)} – ${formatDayMonth(e)}`;
}

export function greetingForHour(hour: number): string {
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

export function relativeTime(input: string | Date, now: Date = new Date()): string {
  const d = typeof input === 'string' ? new Date(input) : input;
  const diffMin = Math.round((now.getTime() - d.getTime()) / 60000);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffH = Math.round(diffMin / 60);
  if (diffH < 24) return `${diffH} h ago`;
  const diffD = Math.round(diffH / 24);
  if (diffD === 1) return 'yesterday';
  if (diffD < 7) return `${diffD} days ago`;
  return formatDate(d);
}

export function mergeDateAndTime(date: Date, time: Date): Date {
  const merged = new Date(date);
  merged.setHours(time.getHours(), time.getMinutes(), 0, 0);
  return merged;
}
