import { z } from "zod";

const flag = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((value) => (value === undefined || value === "" ? fallback : /^(1|true|yes|on)$/i.test(value)));
const list = z
  .string()
  .optional()
  .transform((value) => (value ?? "").split(",").map((entry) => entry.trim()).filter(Boolean));
const optional = z
  .string()
  .optional()
  .transform((value) => value || undefined);

const schema = z.object({
  APP_URL: z.url().default("http://localhost:3000"),
  PORT: z.coerce.number().default(3000),
  HOST: z.string().default("0.0.0.0"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required, for example postgres://user:password@localhost:5432/mindframe"),
  DATA_DIR: z.string().default("./data"),
  S3_ENDPOINT: optional.pipe(z.url().optional()),
  S3_BUCKET: optional,
  S3_REGION: z.string().default("garage"),
  S3_ACCESS_KEY: optional,
  S3_SECRET_KEY: optional,
  MAX_UPLOAD_MB: z.coerce.number().positive().default(50),
  MAX_IMPORT_MB: z.coerce.number().positive().default(5000),
  TRUST_PROXY: flag(false),
  SESSION_DAYS: z.coerce.number().positive().default(30),

  PASSWORD_LOGIN: flag(true),

  OIDC_ISSUER: optional,
  OIDC_CLIENT_ID: optional,
  OIDC_CLIENT_SECRET: optional,
  OIDC_NAME: z.string().default("single sign-on"),
  OIDC_SCOPES: z.string().default("openid profile email"),
  OIDC_AUTO_PROVISION: flag(true),
  OIDC_ALLOWED_DOMAINS: list,
  OIDC_TRUST_EMAIL: flag(false),
  OIDC_ROLE_CLAIM: optional,
  OIDC_ADMIN_VALUES: list,
  OIDC_REQUIRED_VALUES: list,

  SMTP_URL: optional,
  SMTP_FROM: z.string().default("Mindframe <mindframe@localhost>"),
});

export type Env = z.infer<typeof schema>;

export function loadEnv(source: NodeJS.ProcessEnv): Env {
  const result = schema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  ${issue.path.join(".")}: ${issue.message}`);
    throw new Error(`The configuration is not complete:\n${problems.join("\n")}`);
  }
  const env = { ...result.data, APP_URL: result.data.APP_URL.replace(/\/+$/, "") };
  const s3 = [env.S3_ENDPOINT, env.S3_BUCKET, env.S3_ACCESS_KEY, env.S3_SECRET_KEY].filter(Boolean).length;
  if (s3 > 0 && s3 < 4) throw new Error("Set S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY and S3_SECRET_KEY, or none of them.");
  const oidc = [env.OIDC_ISSUER, env.OIDC_CLIENT_ID].filter(Boolean).length;
  if (oidc === 1) throw new Error("Set both OIDC_ISSUER and OIDC_CLIENT_ID, or neither.");
  if (!env.PASSWORD_LOGIN && !oidc) throw new Error("PASSWORD_LOGIN is off and OIDC is not configured, so nobody could sign in.");
  if (env.OIDC_REQUIRED_VALUES.length && !env.OIDC_ROLE_CLAIM) throw new Error("OIDC_REQUIRED_VALUES needs OIDC_ROLE_CLAIM.");
  if (env.OIDC_ADMIN_VALUES.length && !env.OIDC_ROLE_CLAIM) throw new Error("OIDC_ADMIN_VALUES needs OIDC_ROLE_CLAIM.");
  return env;
}
