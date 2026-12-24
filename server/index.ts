import { loadEnv } from "./env.ts";
import { cleanUp, createServer } from "./server.ts";

try {
  const env = loadEnv(process.env);
  const running = await createServer(env, { logger: true });
  await running.server.listen({ port: env.PORT, host: env.HOST });
  console.log(`Mindframe is running at ${env.APP_URL}`);
  running.app.storage.check().then(
    () => console.log(`Files are kept in ${running.app.storage.place}`),
    (error) => console.error(`Files cannot be saved or opened: ${running.app.storage.place} does not answer as expected.`, error),
  );
  cleanUp(running.app).catch((error) => console.error("Clean-up failed:", error));

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    const force = setTimeout(() => process.exit(1), 10_000);
    await running.close();
    clearTimeout(force);
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
