import type { Db } from "./db/index.ts";
import type { Docs } from "./docs.ts";
import type { Env } from "./env.ts";
import type { Events } from "./events.ts";
import type { Mailer } from "./lib/mail.ts";
import type { RateLimiter } from "./lib/rate-limit.ts";
import type { Storage } from "./lib/storage.ts";
import type { Oidc } from "./auth/oidc.ts";
import type { Importer } from "./outline/index.ts";

/** Everything a request handler may need. */
export interface App {
  env: Env;
  db: Db;
  events: Events;
  docs: Docs;
  mailer: Mailer;
  storage: Storage;
  oidc: Oidc;
  limiter: RateLimiter;
  importer: Importer;
}
