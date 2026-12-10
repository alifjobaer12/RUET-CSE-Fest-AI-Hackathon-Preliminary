const TS_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parse YYYY-MM-DDTHH:MM:SS+06:00 into epoch seconds, or null if invalid. */
export function parseDhakaTsSeconds(ts: unknown): number | null {
  if (typeof ts !== "string") return null;
  const m = TS_RE.exec(ts);
  if (!m) return null;
  const [, yS, moS, dS, hS, miS, sS] = m;
  const y = Number(yS), mo = Number(moS), d = Number(dS);
  const h = Number(hS), mi = Number(miS), s = Number(sS);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== mo - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return Math.floor(dt.getTime() / 1000) - 6 * 3600;
}

/** Parse YYYY-MM-DD into UTC-midnight day number (for calendar day diff in Dhaka), or null. */
export function parseDateDays(dateStr: unknown): number | null {
  if (typeof dateStr !== "string") return null;
  const m = DATE_RE.exec(dateStr);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return Math.floor(dt.getTime() / 86400000);
}

/** Dhaka hour (0-23) from validated YYYY-MM-DDTHH:MM:SS+06:00 string. */
export function getDhakaHour(ts: string): number {
  return Number(ts.slice(11, 13));
}

/** Dhaka calendar day number from validated YYYY-MM-DDTHH:MM:SS+06:00 string. */
export function getDhakaCalendarDay(ts: string): number {
  return parseDateDays(ts.slice(0, 10))!;
}
