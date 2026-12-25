import { build } from "esbuild";
import { cpSync, rmSync } from "node:fs";

rmSync("dist/server", { recursive: true, force: true });
await build({
  entryPoints: ["server/index.ts"],
  outdir: "dist/server",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: true,
  // Dependencies stay in node_modules; PGlite is only used by the tests.
  packages: "external",
});
cpSync("server/db/migrations", "dist/server/migrations", { recursive: true });
// Goes into every export of the workspace.
cpSync("docs/export-format.md", "dist/server/export-format.md");
