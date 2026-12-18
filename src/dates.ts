import type { Span } from "./schema.ts";

const RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function parseDate(date: string): Date {
  const m = RE.exec(date);
  if (!m) throw new Error(`bad date ${date}`);
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) throw new Error(`bad date ${date}`);
  return d;
}

export function isValidDate(date: string): boolean {
  try {
    parseDate(date);
    return true;
  } catch {
    return false;
  }
}

const fmt = (d: Date) => d.toISOString().slice(0, 10).padStart(10, "0");

export function addDays(date: string, n: number): string {
  const d = parseDate(date);
  d.setUTCDate(d.getUTCDate() + n);
  return fmt(d);
}

/** Calendar months, the day clamped to the target month's last day (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(date: string, n: number): string {
  const d = parseDate(date);
  const day = d.getUTCDate();
  const total = d.getUTCFullYear() * 12 + d.getUTCMonth() + n;
  const y = Math.floor(total / 12);
  const mo = total - y * 12;
  const last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  return fmt(new Date(Date.UTC(y, mo, Math.min(day, last))));
}

/** Calendar years in UTC, the day clamped to the target month's last day (29 Feb + 1 year = 28 Feb). */
export function addYears(date: string, n: number): string {
  return addMonths(date, n * 12);
}

export function advanceDate(date: string, span: Span): string {
  switch (span) {
    case "week":
      return addDays(date, 7);
    case "fortnight":
      return addDays(date, 14);
    case "month":
      return addMonths(date, 1);
    case "quarter":
      return addMonths(date, 3);
  }
}

export function daysBetween(a: string, b: string): number {
  return Math.round((parseDate(b).getTime() - parseDate(a).getTime()) / 86_400_000);
}

export const SPAN_LABEL: Record<Span, string> = { week: "one week", fortnight: "two weeks", month: "one month", quarter: "three months" };

export function dateLabel(date: string): string {
  const [y, m, d] = date.split("-");
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? m} ${y}`;
}
