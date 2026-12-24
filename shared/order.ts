import { generateKeyBetween } from "fractional-indexing";

/**
 * A sort key between two neighbours. Two people inserting at the same spot can
 * produce equal neighbours, which the library rejects; in that case fall back
 * to placing the item right after the first one.
 */
export function keyBetween(before: string | null | undefined, after: string | null | undefined): string {
  const a = before ?? null;
  const b = after ?? null;
  if (a !== null && b !== null && a >= b) return generateKeyBetween(a, null);
  return generateKeyBetween(a, b);
}

export function byPosition(a: { position: string; id: string }, b: { position: string; id: string }): number {
  if (a.position !== b.position) return a.position < b.position ? -1 : 1;
  return a.id < b.id ? -1 : 1;
}
