import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { TRPCError } from "@trpc/server";
import type { FastifyInstance } from "fastify";
import type { Actor } from "../access.ts";
import type { App } from "../app.ts";
import { readSession, SESSION_COOKIE } from "../auth/sessions.ts";
import { hasPrivateSpace, placeFor } from "../sections.ts";
import { openBackup } from "./backup.ts";
import { importBackup, PRIVATE_CHOICES, type ImportChoices, type ImportResult } from "./import.ts";

export type ImportState =
  | { state: "none" }
  | { state: "running"; phase: "pages" | "files" | "saving"; done: number; total: number }
  | { state: "done"; result: ImportResult }
  | { state: "failed"; message: string };

/** Imports run one at a time, and go on when the person leaves the page. */
export class Importer {
  private state: ImportState = { state: "none" };
  private startedBy: string | null = null;
  private receiving = false;

  /** How it went is for the person who imported only, because the names of private collections are in there. */
  stateFor(actor: Actor): ImportState {
    return this.state.state === "running" || this.startedBy === actor.id ? this.state : { state: "none" };
  }

  get busy(): boolean {
    return this.receiving || this.state.state === "running";
  }

  /** Take in a file and start importing it. Fails right away when it is not a backup. */
  async start(app: App, actor: Actor, choices: ImportChoices, receive: (file: string) => Promise<void>, log: (error: unknown) => void): Promise<void> {
    this.receiving = true;
    const folder = await mkdtemp(path.join(tmpdir(), "mindframe-import-"));
    const tidy = () => rm(folder, { recursive: true, force: true });
    try {
      const file = path.join(folder, "backup.zip");
      await receive(file);
      const backup = await openBackup(file);
      this.startedBy = actor.id;
      this.state = { state: "running", phase: "pages", done: 0, total: 0 };
      importBackup(app, actor, backup, choices, (phase, done, total) => (this.state = { state: "running", phase, done, total }))
        .then(
          (result) => {
            this.state = { state: "done", result };
            app.events.broadcast({ type: "tree" });
          },
          (error) => {
            log(error);
            this.state = { state: "failed", message: "The import did not work, and nothing was added. The server log has the details." };
          },
        )
        .finally(() => {
          backup.close();
          return tidy();
        })
        .catch(log);
    } catch (error) {
      await tidy();
      throw error;
    } finally {
      this.receiving = false;
    }
  }
}

export function registerOutlineImport(server: FastifyInstance, app: App): void {
  server.post("/import/outline", async (request, reply) => {
    const session = await readSession(app.db, app.env, request.cookies[SESSION_COOKIE], reply);
    if (session?.user.role !== "admin") return reply.code(403).send({ message: "Only administrators can do that." });
    if (app.importer.busy) return reply.code(409).send({ message: "Another import is still running. Wait until it is done." });
    const allowed = await hasPrivateSpace(app.db);
    const { private: wish, section } = request.query as { private?: string; section?: string };
    // Without a choice, nothing that was private becomes visible to others.
    const choice = wish === undefined ? (allowed ? "private" : "skip") : PRIVATE_CHOICES.find((entry) => entry === wish);
    if (!choice) return reply.code(400).send({ message: "Choose what to do with private collections." });
    if (choice === "private" && !allowed) return reply.code(400).send({ message: "Private pages are turned off in this workspace. Choose something else for private collections." });
    const place = await placeFor(app.db, session.user, section || "workspace").catch((error: Error) => error);
    if (place instanceof Error) return reply.code(400).send({ message: place.message });
    if (place.access === "private" && choice === "workspace") return reply.code(400).send({ message: "In your private section nothing is open to the workspace. Choose something else for private collections." });
    const part = await request.file({ limits: { fileSize: app.env.MAX_IMPORT_MB * 1024 * 1024 } });
    if (!part) return reply.code(400).send({ message: "Choose a file to import." });
    const tooLarge = () => reply.code(413).send({ message: `Backups can be up to ${app.env.MAX_IMPORT_MB} MB. MAX_IMPORT_MB in the server configuration changes that.` });
    try {
      await app.importer.start(app, session.user, { private: choice, place }, (file) => pipeline(part.file, createWriteStream(file)), (error) => request.log.error(error, "Import failed"));
    } catch (error) {
      part.file.resume();
      if (part.file.truncated) return tooLarge();
      if (error instanceof TRPCError) return reply.code(400).send({ message: error.message });
      request.log.error(error, "Import failed");
      return reply.code(500).send({ message: "The file could not be read. The server log has the details." });
    }
    return reply.code(202).send({});
  });
}
