import { z } from "zod";
import { createSection, loadSections, moveSection, removeSection, renameSection } from "../sections.ts";
import type { Context } from "../trpc.ts";
import { adminOnly, authed, router } from "../trpc.ts";

const name = z.string().trim().min(1, "Give the section a name.").max(100);
const changed = ({ events }: Context) => events.broadcast({ type: "sections" });

export const sectionsRouter = router({
  /** The sections that are open to all members. Guests see only what was shared with them, so they get none. */
  list: authed.query(async ({ ctx }) =>
    ctx.user.role === "guest" ? [] : (await loadSections(ctx.db)).map((section) => ({ id: section.id, name: section.name })),
  ),

  create: adminOnly.input(z.object({ name })).mutation(async ({ ctx, input }) => {
    const id = await createSection(ctx.db, input.name);
    changed(ctx);
    return { id };
  }),

  rename: adminOnly.input(z.object({ id: z.uuid(), name })).mutation(async ({ ctx, input }) => {
    await renameSection(ctx.db, input.id, input.name);
    changed(ctx);
  }),

  move: adminOnly.input(z.object({ id: z.uuid(), afterId: z.uuid().nullable() })).mutation(async ({ ctx, input }) => {
    await moveSection(ctx.db, input.id, input.afterId);
    changed(ctx);
  }),

  remove: adminOnly.input(z.object({ id: z.uuid(), moveTo: z.uuid() })).mutation(async ({ ctx, input }) => {
    await removeSection(ctx.db, input.id, input.moveTo);
    changed(ctx);
  }),
});
