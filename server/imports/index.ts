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
import { openArchive } from "../mindframe/archive.ts";
import { importArchive } from "../mindframe/import.ts";
import { openExport } from "../notion/archive.ts";
import { importNotion } from "../notion/import.ts";
import { openBackup } from "../outline/backup.ts";
import { importBackup } from "../outline/import.ts";
import { hasPrivateSpace, placeFor } from "../sections.ts";
import { PRIVATE_CHOICES, type ImportChoices, type ImportResult, type Progress } from "./write.ts";

type Run = (app: App, actor: Actor, choices: ImportChoices, progress: Progress) => Promise<ImportResult>;
interface Source {
  /** What may have been private there. */
  secrets: string;
  /** Whether pages can go to the sections they were in. */
  sections?: boolean;
  /** Open the file, and fail with an explanation when it is not the right one. The folder is for what has to be unpacked. */
  open: (file: string, folder: string) => Promise<{ run: Run; close: () => void }>;
}
const SOURCES = {
  mindframe: {
    secrets: "private pages",
    sections: true,
    open: async (file) => {
      const archive = await openArchive(file);
      return { run: (app, actor, choices, progress) => importArchive(app, actor, archive, choices, progress), close: archive.close };
    },
  },
  outline: {
    secrets: "private collections",
    open: async (file) => {
      const backup = await openBackup(file);
      return { run: (app, actor, choices, progress) => importBackup(app, actor, backup, choices, progress), close: backup.close };
    },
  },
  notion: {
    secrets: "private pages",
    open: async (file, folder) => {
      const found = await openExport(file, folder);
      return { run: (app, actor, choices, progress) => importNotion(app, actor, found, choices, progress), close: found.close };
    },
  },
} satisfies Record<string, Source>;
export type SourceName = keyof typeof SOURCES;

export type ImportState =
  | { state: "none" }
  | { state: "running"; source: SourceName; phase: "pages" | "files" | "saving"; done: number; total: number }
  | { state: "done"; source: SourceName; result: ImportResult }
  | { state: "failed"; source: SourceName; message: string };

/** Imports run one at a time, and go on when the person leaves the page. */
export class Importer {
  private state: ImportState = { state: "none" };
  private startedBy: string | null = null;
  private receiving = false;

  /** How it went is for the person who imported only, because the names of private pages are in there. */
  stateFor(actor: Actor): ImportState {
    return this.state.state === "running" || this.startedBy === actor.id ? this.state : { state: "none" };
  }

  get busy(): boolean {
    return this.receiving || this.state.state === "running";
  }

  /** Take in a file and start importing it. Fails right away when it is not the right kind. */
  async start(app: App, actor: Actor, source: SourceName, choices: ImportChoices, receive: (file: string) => Promise<void>, log: (error: unknown) => void): Promise<void> {
    this.receiving = true;
    const folder = await mkdtemp(path.join(tmpdir(), "mindframe-import-"));
    const tidy = () => rm(folder, { recursive: true, force: true });
    try {
      const file = path.join(folder, "backup.zip");
      await receive(file);
      const { run, close } = await SOURCES[source].open(file, folder);
      this.startedBy = actor.id;
      this.state = { state: "running", source, phase: "pages", done: 0, total: 0 };
      run(app, actor, choices, (phase, done, total) => (this.state = { state: "running", source, phase, done, total }))
        .then(
          (result) => {
            this.state = { state: "done", source, result };
            app.events.broadcast({ type: "sections" }, { type: "tree" });
          },
          (error) => {
            log(error);
            this.state = { state: "failed", source, message: "The import did not work, and nothing was added. The server log has the details." };
          },
        )
        .finally(() => {
          close();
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

const isZone = (zone: string) => {
  try {
    return Boolean(new Intl.DateTimeFormat("en", { timeZone: zone }));
  } catch {
    return false;
  }
};

export function registerImports(server: FastifyInstance, app: App): void {
  server.post<{ Params: { source: string } }>("/import/:source", async (request, reply) => {
    const session = await readSession(app.db, app.env, request.cookies[SESSION_COOKIE], reply);
    if (session?.user.role !== "admin") return reply.code(403).send({ message: "Only administrators can do that." });
    if (!Object.hasOwn(SOURCES, request.params.source)) return reply.code(404).send({ message: "There is no import of this kind." });
    const source = request.params.source as SourceName;
    const { secrets, sections = false }: Source = SOURCES[source];
    if (app.importer.busy) return reply.code(409).send({ message: "Another import is still running. Wait until it is done." });
    const allowed = await hasPrivateSpace(app.db);
    const { private: wish, section, zone = "" } = request.query as { private?: string; section?: string; zone?: string };
    // Without a choice, nothing that was private becomes visible to others.
    const choice = wish === undefined ? (allowed ? "private" : "skip") : PRIVATE_CHOICES.find((entry) => entry === wish);
    if (!choice) return reply.code(400).send({ message: `Choose what to do with ${secrets}.` });
    if (choice === "private" && !allowed) return reply.code(400).send({ message: `Private pages are turned off in this workspace. Choose something else for ${secrets}.` });
    const sameSections = sections && section === "same";
    const place = await placeFor(app.db, session.user, sameSections ? "workspace" : section || "workspace").catch((error: Error) => error);
    if (place instanceof Error) return reply.code(400).send({ message: place.message });
    if (place.access === "private" && choice === "workspace") return reply.code(400).send({ message: `In your private section nothing is open to the workspace. Choose something else for ${secrets}.` });
    const part = await request.file({ limits: { fileSize: app.env.MAX_IMPORT_MB * 1024 * 1024 } });
    if (!part) return reply.code(400).send({ message: "Choose a file to import." });
    const tooLarge = () => reply.code(413).send({ message: `Files to import can be up to ${app.env.MAX_IMPORT_MB} MB. MAX_IMPORT_MB in the server configuration changes that.` });
    try {
      const choices = { private: choice, place, sameSections, zone: zone && isZone(zone) ? zone : "UTC" };
      await app.importer.start(app, session.user, source, choices, (file) => pipeline(part.file, createWriteStream(file)), (error) => request.log.error(error, "Import failed"));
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
