import { adminOnly, router } from "../trpc.ts";

export const importsRouter = router({
  /** The import that is running, or how this person's last one ended. */
  status: adminOnly.query(({ ctx }) => ctx.importer.stateFor(ctx.user)),
});
