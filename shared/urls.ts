/** Returns the URL when it is safe to put in an href or src, otherwise null. */
export function safeUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.startsWith("/\\")) return trimmed;
  if (trimmed.startsWith("#")) return trimmed;
  try {
    const url = new URL(trimmed);
    return ["http:", "https:", "mailto:", "tel:"].includes(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Accepts "example.com" as well as a full address. */
export function normalizeUrl(value: string): string | null {
  const trimmed = value.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith("/")) return safeUrl(trimmed);
  return /^[^\s/]+\.[^\s]+$/.test(trimmed) ? safeUrl(`https://${trimmed}`) : null;
}

/** Turn a link to a known service into the address that can be framed. */
export function embedUrl(value: string): string | null {
  const safe = safeUrl(value);
  if (!safe || !/^https?:/.test(safe)) return null;
  const url = new URL(safe);
  const host = url.hostname.replace(/^www\./, "");
  if (host === "youtube.com" || host === "m.youtube.com") {
    const id = url.searchParams.get("v") ?? url.pathname.match(/^\/(?:shorts|live)\/([\w-]+)/)?.[1];
    return id ? `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}` : safe;
  }
  if (host === "youtu.be") return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(url.pathname.slice(1))}`;
  if (host === "vimeo.com" && /^\/\d+/.test(url.pathname)) return `https://player.vimeo.com/video${url.pathname}`;
  if (host === "loom.com") return safe.replace("/share/", "/embed/");
  if (host === "figma.com" && !url.pathname.startsWith("/embed")) {
    return `https://www.figma.com/embed?embed_host=mindframe&url=${encodeURIComponent(safe)}`;
  }
  if (host === "docs.google.com") return safe.replace(/\/edit.*$/, "/preview");
  return safe;
}
