import { createCaller, router } from "../trpc.ts";
import { authRouter } from "./auth.ts";
import { commentsRouter, notificationsRouter } from "./comments.ts";
import { databasesRouter } from "./databases.ts";
import { importsRouter } from "./imports.ts";
import { membersRouter } from "./members.ts";
import { pagesRouter } from "./pages.ts";
import { sectionsRouter } from "./sections.ts";
import { publicRouter, sharingRouter } from "./sharing.ts";

export const appRouter = router({
  auth: authRouter,
  members: membersRouter,
  pages: pagesRouter,
  sections: sectionsRouter,
  databases: databasesRouter,
  sharing: sharingRouter,
  comments: commentsRouter,
  notifications: notificationsRouter,
  imports: importsRouter,
  public: publicRouter,
});
export type AppRouter = typeof appRouter;
export const callerFactory = createCaller(appRouter);
