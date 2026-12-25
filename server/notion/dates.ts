import type { DateValue } from "../../shared/database.ts";

export interface DateContext {
  /** Times in an export are those on the clock of the person who made it. */
  zone: string;
  /** When the export was made, for words such as “Today”. */
  exported: Date;
  /** Whether 03/04/2026 is in April. */
  dayFirst: boolean;
}

/** Exports have dates in the language of the person who made them, as words. */
const LANGUAGES = ["en-US", "en-GB", "de", "fr", "es", "pt-BR", "it", "nl", "da", "sv", "nb", "fi", "pl", "cs", "tr", "id", "ru", "uk"];
let months: Map<string, number> | undefined;
const plain = (word: string) => word.toLowerCase().replace(/\.$/, "").normalize("NFC");
function monthNamed(word: string): number | undefined {
  if (!months) {
    months = new Map([["sept", 9]]);
    for (const language of LANGUAGES) {
      for (const month of ["long", "short"] as const) {
        // Some languages write the month in another way next to a day.
        for (const day of [undefined, "numeric"] as const) {
          const format = new Intl.DateTimeFormat(language, { month, day, timeZone: "UTC" });
          for (let index = 0; index < 12; index++) {
            const name = format.formatToParts(new Date(Date.UTC(2026, index, 15))).find((part) => part.type === "month")?.value;
            if (name && !months.has(plain(name))) months.set(plain(name), index + 1);
          }
        }
      }
    }
  }
  return months.get(plain(word));
}

const pad = (value: number) => String(value).padStart(2, "0");
function day(year: number, month: number, date: number): string | null {
  const found = new Date(Date.UTC(year, month - 1, date));
  return year > 0 && found.getUTCMonth() === month - 1 && found.getUTCDate() === date ? `${String(year).padStart(4, "0")}-${pad(month)}-${pad(date)}` : null;
}

function readDay(text: string, ctx: DateContext): string | null {
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text) ?? /^(\d{4})\s*[年년]\s*(\d{1,2})\s*[月월]\s*(\d{1,2})\s*[日일]$/.exec(text);
  if (iso) return day(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const short = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})$/.exec(text);
  if (short) {
    const dayFirst = short[2] === "." || ctx.dayFirst;
    return day(Number(short[4]), Number(short[dayFirst ? 3 : 1]), Number(short[dayFirst ? 1 : 3]));
  }
  const shift = ({ today: 0, yesterday: -1, tomorrow: 1 } as Record<string, number>)[text.toLowerCase()];
  if (shift !== undefined) {
    const now = new Date(ctx.exported);
    now.setDate(now.getDate() + shift);
    return day(now.getFullYear(), now.getMonth() + 1, now.getDate());
  }
  const words = text.replace(/,/g, " ").replace(/ de /g, " ").trim().split(/\s+/);
  if (words.length !== 3) return null;
  const [first, second, year] = words as [string, string, string];
  if (!/^\d{4}$/.test(year)) return null;
  for (const [number, name] of [[first, second], [second, first]] as const) {
    const month = monthNamed(name);
    const date = /^(\d{1,2})\.?$/.exec(number)?.[1];
    if (month && date) return day(Number(year), month, Number(date));
  }
  return null;
}

/** How far the clocks of a zone are ahead at a moment, in minutes. */
function aheadAt(moment: number, zone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }).formatToParts(moment);
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)!.value);
  return (Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute")) - Math.floor(moment / 60_000) * 60_000) / 60_000;
}
function instant(date: string, time: string, ahead: number | null, zone: string): string {
  const wall = Date.parse(`${date}T${time}:00Z`);
  const first = wall - (ahead ?? aheadAt(wall, zone)) * 60_000;
  // The clocks may change between the two moments.
  return new Date(ahead === null ? wall - aheadAt(first, zone) * 60_000 : first).toISOString();
}

/** Read a date, a time or a range such as “March 1, 2026 10:00 AM → 11:30 AM”. Null when it cannot be understood for sure. */
export function readDate(source: string, ctx: DateContext): DateValue | null {
  const parts = source.replace(/@/g, "").replace(/\s+/g, " ").trim().split(/\s*→\s*/);
  if (parts.length > 2) return null;
  let last: string | null = null;
  const values = parts.map((part) => {
    // “(GMT+2)” says how far ahead the clock is. Names such as “(PDT)” do not say it for sure.
    const zone = /\s*\((?:(?:GMT|UTC)(?:([+-])(\d{1,2})(?::(\d{2}))?)?|[A-Z]{2,5})\)$/.exec(part);
    const ahead = zone && /GMT|UTC/.test(zone[0]) ? (zone[1] === "-" ? -1 : 1) * (Number(zone[2] ?? 0) * 60 + Number(zone[3] ?? 0)) : null;
    const text = zone ? part.slice(0, zone.index) : part;
    const clock = /(?:^|[\s,]+)(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]\.?m\.?)?$/i.exec(text);
    const date: string | null = clock?.index === 0 ? last : readDay((clock ? text.slice(0, clock.index) : text).trim(), ctx);
    last = date;
    if (!date || !clock) return date;
    const hour = clock[3] ? (Number(clock[1]) % 12) + (/^p/i.test(clock[3]) ? 12 : 0) : Number(clock[1]);
    return hour < 24 && Number(clock[2]) < 60 ? instant(date, `${pad(hour)}:${clock[2]}`, ahead, ctx.zone) : null;
  });
  if (values.some((value) => !value)) return null;
  return { start: values[0]!, ...(values[1] ? { end: values[1] } : {}) };
}

/** Whether days come before months in dates such as 25/12/2026. Null when none of them tells. */
export function daysComeFirst(texts: Iterable<string>): boolean | null {
  for (const text of texts) {
    for (const [, first, second] of text.matchAll(/(?<!\d)(\d{1,2})\/(\d{1,2})\/\d{4}/g)) {
      if (Number(first) > 12) return true;
      if (Number(second) > 12) return false;
    }
  }
  return null;
}
