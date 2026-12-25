/** Named colors. The stylesheet maps them to values for light and dark. */
export const COLORS = ["gray", "clay", "ochre", "moss", "pine", "sky", "indigo", "plum", "rose"] as const;
export type Color = (typeof COLORS)[number];

export const COLOR_LABELS: Record<Color, string> = {
  gray: "Gray",
  clay: "Clay",
  ochre: "Ochre",
  moss: "Moss",
  pine: "Pine",
  sky: "Sky",
  indigo: "Indigo",
  plum: "Plum",
  rose: "Rose",
};

/** Color schemes a workspace can have. `tokens.css` has the values. */
export const SCHEMES = ["pine", "lake", "dusk", "heather", "walnut", "graphite"] as const;
export type Scheme = (typeof SCHEMES)[number];

export const SCHEME_LABELS: Record<Scheme, string> = {
  pine: "Pine",
  lake: "Lake",
  dusk: "Dusk",
  heather: "Heather",
  walnut: "Walnut",
  graphite: "Graphite",
};

export function isColor(value: unknown): value is Color {
  return typeof value === "string" && (COLORS as readonly string[]).includes(value);
}

export function colorFor(seed: string): Color {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return COLORS[1 + (hash % (COLORS.length - 1))]!;
}
