import { z } from "zod";

/** Trimmed and in lower case, the way addresses are stored. */
export const emailInput = z.string().trim().toLowerCase().max(320).pipe(z.email("Enter a valid email address."));
