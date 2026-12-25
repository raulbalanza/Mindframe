import { cpSync, createReadStream, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const server = process.env.SERVER_URL ?? "http://localhost:3000";

/** The commit that is checked out. Read without git, which the image for the build does not have. */
function commit(): string | null {
  const read = (name: string) => {
    const file = fileURLToPath(new URL(`.git/${name}`, import.meta.url));
    return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  };
  const head = read("HEAD");
  const branch = /^ref: (.+)$/.exec(head)?.[1];
  // Git moves the branches it has not touched for a while into one file.
  const found = branch ? read(branch) || read("packed-refs").split("\n").find((line) => line.endsWith(` ${branch}`))?.split(" ")[0] : head;
  return /^[0-9a-f]{40,64}$/.test(found ?? "") ? found! : null;
}

/**
 * Excalidraw fetches its fonts while it runs, so they have to be served next to the app. It also names a
 * public server as a second source for each of them, which a self-hosted app should never turn to.
 */
function drawingFonts(): Plugin {
  const fallback = "`https://esm.sh/${";
  let replaced = false;
  const fonts = fileURLToPath(new URL("node_modules/@excalidraw/excalidraw/dist/prod/fonts", import.meta.url));
  return {
    name: "drawing-fonts",
    configureServer: ({ middlewares }) => {
      middlewares.use("/assets/excalidraw/fonts", (request, response, next) => {
        const file = path.join(fonts, path.normalize(decodeURIComponent(request.url!.split("?")[0]!)));
        if (!file.startsWith(fonts + path.sep) || !file.endsWith(".woff2") || !existsSync(file)) return next();
        response.setHeader("Content-Type", "font/woff2");
        createReadStream(file).pipe(response);
      });
    },
    transform: (code, id) => {
      if (!id.includes("@excalidraw/excalidraw/dist/") || !code.includes(fallback)) return null;
      replaced = true;
      // Whatever follows becomes a query, which is dropped when the name of a font is resolved against it.
      return { code: code.replace(fallback, "`${location.origin}/assets/excalidraw/?${"), map: null };
    },
    buildEnd: (error) => {
      if (!error && !replaced) throw new Error("Excalidraw no longer names its public font server the way it did. Adapt drawingFonts.");
    },
    writeBundle: ({ dir }) => cpSync(fonts, path.join(dir!, "assets/excalidraw/fonts"), { recursive: true }),
  };
}

export default defineConfig(({ command }) => ({
  root: "web",
  plugins: [react(), drawingFonts()],
  define: { "process.env.IS_PREACT": JSON.stringify("false"), __COMMIT__: JSON.stringify(command === "build" ? commit() : "development") },
  build: { outDir: "../dist/web", emptyOutDir: true, chunkSizeWarningLimit: 1500 },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/trpc": server,
      "/files": server,
      "/auth": server,
      "/export": server,
      "/import": server,
      "/mcp": server,
      "/manifest.webmanifest": server,
      "/.well-known": server,
      "/live": { target: server, ws: true },
    },
  },
}));
