import { format, isSameDay, isSameYear, subDays } from "date-fns";
import { dayOf, type DateValue } from "../../../shared/database.ts";

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

export function timeAgo(value: string | Date): string {
  const date = new Date(value);
  const seconds = (Date.now() - date.getTime()) / 1000;
  if (seconds < 60) return "just now";
  if (seconds < 3600) return relative.format(-Math.floor(seconds / 60), "minute");
  if (seconds < 86_400) return relative.format(-Math.floor(seconds / 3600), "hour");
  if (seconds < 7 * 86_400) return relative.format(-Math.floor(seconds / 86_400), "day");
  return format(date, isSameYear(date, new Date()) ? "MMM d" : "MMM d, yyyy");
}

/** Stored days have no time zone, so they are read as local days. */
export const parseDay = (value: string) => {
  const [year, month, day] = dayOf(value).split("-").map(Number);
  return new Date(year!, month! - 1, day!);
};

function dayText(value: string): string {
  const date = parseDay(value);
  const today = new Date();
  if (isSameDay(date, today)) return "Today";
  if (isSameDay(date, subDays(today, 1))) return "Yesterday";
  if (isSameDay(date, subDays(today, -1))) return "Tomorrow";
  return format(date, isSameYear(date, today) ? "MMM d" : "MMM d, yyyy");
}

export function dateText({ start, end }: DateValue): string {
  const part = (value: string) => (value.length > 10 ? `${dayText(value)}, ${format(new Date(value), "HH:mm")}` : dayText(value));
  return end ? `${part(start)} – ${part(end)}` : part(start);
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

export const titleOf = (page: { title: string } | null | undefined) => page?.title || "Untitled";

/** How the shortcut key is written on this machine. */
export const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl ";
