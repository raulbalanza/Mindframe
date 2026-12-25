import type { Readable } from "node:stream";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { App } from "./app.ts";
import { levelFor, requirePage, requireShared } from "./access.ts";
import { readSession, SESSION_COOKIE } from "./auth/sessions.ts";
import { files } from "./db/index.ts";
import { MissingFileError, removeFiles } from "./lib/storage.ts";

/** Types a browser may show directly. Anything else is offered as a download. */
const INLINE = /^(image\/(png|jpeg|gif|webp|avif|svg\+xml)|video\/(mp4|webm|quicktime)|audio\/[\w.+-]+|application\/pdf)$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function registerFiles(server: FastifyInstance, app: App): void {
  const { db, env, storage } = app;

  server.post("/files", async (request, reply) => {
    const session = await readSession(db, env, request.cookies[SESSION_COOKIE], reply);
    if (!session) return reply.code(401).send({ message: "Sign in to continue." });
    const { pageId } = request.query as { pageId?: string };
    if (pageId) {
      if (!UUID.test(pageId)) return reply.code(400).send({ message: "Unknown page." });
      const page = await requirePage(db, session.user, pageId, "edit").catch(() => null);
      if (!page) return reply.code(403).send({ message: "You cannot add files to this page." });
    }
    const part = await request.file();
    if (!part) return reply.code(400).send({ message: "Choose a file to upload." });
    const tooLarge = () => reply.code(413).send({ message: `Files can be up to ${env.MAX_UPLOAD_MB} MB.` });
    // Files outside a page are visible to everyone who can sign in: avatars and the icon of the workspace only.
    // Logos are often SVG files, but only administrators need those.
    const admin = session.user.role === "admin";
    if (!pageId && !/^image\/(png|jpeg|gif|webp|avif)$/.test(part.mimetype) && !(admin && part.mimetype === "image/svg+xml")) {
      part.file.resume();
      return reply.code(400).send({ message: `Choose a PNG, JPEG, GIF, WebP${admin ? ", AVIF or SVG" : " or AVIF"} image.` });
    }
    let saved: { key: string; size: number };
    try {
      saved = await storage.write(part.file);
    } catch (error) {
      part.file.resume();
      if (part.file.truncated) return tooLarge();
      request.log.error(error, "Saving a file failed");
      return reply.code(502).send({ message: "The file could not be saved, because the file storage does not answer. Try again later." });
    }
    const { key, size } = saved;
    if (part.file.truncated) {
      await removeFiles(storage, [key]);
      return tooLarge();
    }
    const [file] = await db
      .insert(files)
      .values({ pageId: pageId ?? null, name: part.filename.slice(0, 300) || "file", mime: part.mimetype.slice(0, 200), size, storageKey: key, createdBy: session.user.id })
      .returning();
    return { id: file!.id, name: file!.name, mime: file!.mime, size: file!.size };
  });

  server.get<{ Params: { id: string }; Querystring: { share?: string; download?: string } }>("/files/:id", async (request, reply) => {
    const missing = () => reply.code(404).type("text/plain").send("This file does not exist, or you do not have access to it.");
    if (!UUID.test(request.params.id)) return missing();
    const [file] = await db.select().from(files).where(eq(files.id, request.params.id));
    if (!file) return missing();

    let allowed = false;
    if (request.query.share && file.pageId) {
      allowed = await requireShared(db, request.query.share, file.pageId).then(() => true, () => false);
    }
    if (!allowed) {
      const session = await readSession(db, env, request.cookies[SESSION_COOKIE]);
      allowed = Boolean(session && (!file.pageId || (await levelFor(db, session.user, file.pageId))));
    }
    if (!allowed) return missing();

    // Video players ask for parts of a file.
    let part: { start: number; end: number } | undefined;
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? "");
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, file.size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), file.size - 1) : file.size - 1;
      if (start > end || start >= file.size) return reply.code(416).header("Content-Range", `bytes */${file.size}`).send();
      part = { start, end };
    }
    let content: Readable;
    try {
      content = await storage.read(file.storageKey, part);
    } catch (error) {
      if (error instanceof MissingFileError) return missing();
      request.log.error(error, "Opening a file failed");
      return reply.code(502).type("text/plain").send("The file storage does not answer. Try again later.");
    }

    const inline = INLINE.test(file.mime) && !request.query.download;
    reply
      .header("Content-Type", INLINE.test(file.mime) ? file.mime : "application/octet-stream")
      .header("Content-Disposition", `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`)
      .header("X-Content-Type-Options", "nosniff")
      // An uploaded SVG or PDF must not run scripts on this origin.
      .header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'self'; sandbox")
      .header("Cache-Control", "private, max-age=3600")
      .header("Accept-Ranges", "bytes");

    if (part) reply.code(206).header("Content-Range", `bytes ${part.start}-${part.end}/${file.size}`);
    return reply.header("Content-Length", part ? part.end - part.start + 1 : file.size).send(content);
  });
}
