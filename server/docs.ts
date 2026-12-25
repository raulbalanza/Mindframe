import { randomUUID } from "node:crypto";
import { getSchema } from "@tiptap/core";
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import { Hocuspocus } from "@hocuspocus/server";
import { and, desc, eq, inArray, notInArray } from "drizzle-orm";
import * as Y from "yjs";
import { atLeast } from "../shared/access.ts";
import { EMPTY_DOC, linkedPages, mentionedUsers, plainText, walk, type JsonNode } from "../shared/editor/json.ts";
import { BLOCKS_WITH_ID, schemaExtensions } from "../shared/editor/schema.ts";
import { levelFor, type Actor } from "./access.ts";
import { pageContent, pageLinks, pages, revisions, type Db } from "./db/index.ts";
import type { Events } from "./events.ts";
import { notify } from "./notify.ts";

export const schema = getSchema(schemaExtensions);
/** The Yjs type that Tiptap's collaboration extension binds to. */
const FIELD = "default";
const REVISION_INTERVAL = 10 * 60 * 1000;
const REVISIONS_KEPT = 100;

export interface DocContext {
  user: Actor;
  sessionId?: string;
}

/**
 * Check a body against the schema and complete it the way the editor would:
 * block ids and an empty line at the end. Otherwise merely opening the page
 * would count as an edit.
 */
function sanitize(node: JsonNode): JsonNode {
  const doc = schema.nodeFromJSON(node);
  doc.check();
  const json = doc.toJSON() as JsonNode;
  if (json.content?.at(-1)?.type !== "paragraph") json.content = [...(json.content ?? []), { type: "paragraph" }];
  walk(json, (child) => {
    if (BLOCKS_WITH_ID.includes(child.type) && !child.attrs?.id) child.attrs = { ...child.attrs, id: randomUUID() };
  });
  return json;
}

export function encodeDoc(json: JsonNode): Uint8Array {
  const ydoc = new Y.Doc();
  prosemirrorJSONToYXmlFragment(schema, sanitize(json), ydoc.getXmlFragment(FIELD));
  return Y.encodeStateAsUpdate(ydoc);
}

export function readFragment(ydoc: Y.Doc): JsonNode {
  const json = yXmlFragmentToProsemirrorJSON(ydoc.getXmlFragment(FIELD)) as JsonNode;
  return json.content?.length ? json : EMPTY_DOC;
}

export function decodeDoc(state: Uint8Array | null | undefined): JsonNode {
  if (!state) return EMPTY_DOC;
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, state);
  return readFragment(ydoc);
}

/** Page bodies: live collaboration, storage, and edits made by the server. */
export class Docs {
  readonly hocuspocus: Hocuspocus<DocContext>;

  constructor(
    private db: Db,
    private events: Events,
    debounce = 1500,
  ) {
    this.hocuspocus = new Hocuspocus<DocContext>({
      quiet: true,
      debounce,
      maxDebounce: 10_000,
      onAuthenticate: async ({ context, documentName, connectionConfig }) => {
        const page = await this.openable(documentName);
        const level = page && context.user ? await levelFor(db, context.user, documentName) : null;
        if (!page || !level) throw new Error("No access");
        connectionConfig.readOnly = page.locked || Boolean(page.archivedAt) || !atLeast(level, "edit");
      },
      onLoadDocument: async ({ document, documentName }) => {
        const [content] = await db.select().from(pageContent).where(eq(pageContent.pageId, documentName));
        if (content) Y.applyUpdate(document, content.state);
      },
      onStoreDocument: async ({ document, documentName, lastContext }) => {
        await this.store(documentName, document, lastContext?.user);
      },
    });
  }

  private async openable(id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
    const [page] = await this.db.select().from(pages).where(eq(pages.id, id));
    return page && !page.trashedAt && page.kind === "page" ? page : undefined;
  }

  private async store(pageId: string, document: Y.Doc, author: Actor | undefined): Promise<void> {
    const state = Y.encodeStateAsUpdate(document);
    const json = readFragment(document);
    const text = plainText(json);
    const stored = await this.db.transaction(async (tx) => {
      const [page] = await tx
        .update(pages)
        .set({ updatedAt: new Date(), ...(author ? { updatedBy: author.id } : {}) })
        .where(eq(pages.id, pageId))
        .returning();
      // Deleted for good while someone still had it open.
      if (!page) return null;
      await tx.insert(pageContent).values({ pageId, state, text }).onConflictDoUpdate({ target: pageContent.pageId, set: { state, text } });
      await syncLinks(tx, pageId, json);
      await this.addRevision(tx, page.id, page.title, state, author);
      return page;
    });
    if (!stored) return;
    const mentions = mentionedUsers(json);
    if (author && mentions.length) {
      await notify(
        this.db,
        this.events,
        mentions.map(({ userId, key }) => ({
          userId,
          actorId: author.id,
          type: "mention" as const,
          pageId,
          dedupeKey: `mention:${pageId}:${key}`,
        })),
      );
    }
    this.events.broadcast({ type: "page", id: pageId });
  }

  private async addRevision(db: Db, pageId: string, title: string, state: Uint8Array, author: Actor | undefined, force = false) {
    const [last] = await db
      .select({ createdAt: revisions.createdAt })
      .from(revisions)
      .where(eq(revisions.pageId, pageId))
      .orderBy(desc(revisions.createdAt))
      .limit(1);
    if (!force && last && Date.now() - last.createdAt.getTime() < REVISION_INTERVAL) return;
    await db.insert(revisions).values({ pageId, title, state, authorId: author?.id });
    const keep = db
      .select({ id: revisions.id })
      .from(revisions)
      .where(eq(revisions.pageId, pageId))
      .orderBy(desc(revisions.createdAt))
      .limit(REVISIONS_KEPT);
    await db.delete(revisions).where(and(eq(revisions.pageId, pageId), notInArray(revisions.id, keep)));
  }

  /** The current body, including changes that have not been saved yet. */
  async read(pageId: string): Promise<JsonNode> {
    const live = this.hocuspocus.documents.get(pageId);
    if (live && !live.isLoading) return readFragment(live);
    const [content] = await this.db.select().from(pageContent).where(eq(pageContent.pageId, pageId));
    return decodeDoc(content?.state);
  }

  /** Save the current version now, so that it can be returned to. */
  async snapshot(pageId: string, user: Actor): Promise<void> {
    const [page] = await this.db.select().from(pages).where(eq(pages.id, pageId));
    if (page) await this.addRevision(this.db, pageId, page.title, encodeDoc(await this.read(pageId)), user, true);
  }

  /** Change a body from the server. People who have the page open see it happen. */
  async edit(pageId: string, user: Actor, change: (fragment: Y.XmlFragment) => void): Promise<void> {
    const connection = await this.hocuspocus.openDirectConnection(pageId, { user });
    try {
      await connection.transact((document) => change(document.getXmlFragment(FIELD)));
    } finally {
      await connection.disconnect();
    }
  }

  async replace(pageId: string, user: Actor, json: JsonNode): Promise<void> {
    const clean = sanitize(json);
    await this.edit(pageId, user, (fragment) => {
      fragment.delete(0, fragment.length);
      prosemirrorJSONToYXmlFragment(schema, clean, fragment);
    });
  }

  /** Add a block at the end, in front of a trailing empty paragraph. */
  async append(pageId: string, user: Actor, type: string, attributes: Record<string, string>): Promise<void> {
    await this.edit(pageId, user, (fragment) => {
      const element = new Y.XmlElement(type);
      for (const [name, value] of Object.entries({ id: randomUUID(), ...attributes })) element.setAttribute(name, value);
      const last = fragment.length ? fragment.get(fragment.length - 1) : null;
      const trailing = last instanceof Y.XmlElement && last.nodeName === "paragraph" && last.toString().replace(/<[^>]*>/g, "") === "";
      fragment.insert(trailing ? fragment.length - 1 : fragment.length, [element]);
    });
  }

  /** Drop live connections so that they come back with their current permissions. */
  recheck(pageIds: string[]): void {
    for (const id of pageIds) if (this.hocuspocus.documents.has(id)) this.hocuspocus.closeConnections(id);
  }

  disconnect(match: (context: DocContext) => boolean): void {
    for (const document of this.hocuspocus.documents.values()) {
      for (const connection of document.getConnections()) {
        if (match(connection.context as DocContext)) connection.close({ code: 4401, reason: "Signed out" } as CloseEvent);
      }
    }
  }
}

export async function syncLinks(db: Db, pageId: string, json: JsonNode): Promise<void> {
  const wanted = linkedPages(json).filter((id) => id !== pageId && /^[0-9a-f-]{36}$/i.test(id));
  const existing = wanted.length ? await db.select({ id: pages.id }).from(pages).where(inArray(pages.id, wanted)) : [];
  await db.delete(pageLinks).where(eq(pageLinks.sourceId, pageId));
  if (existing.length) {
    await db
      .insert(pageLinks)
      .values(existing.map(({ id }) => ({ sourceId: pageId, targetId: id })))
      .onConflictDoNothing();
  }
}

/** Store a body for a page nobody has open yet. */
export async function writeInitial(db: Db, pageId: string, json: JsonNode): Promise<void> {
  await db.insert(pageContent).values({ pageId, state: encodeDoc(json), text: plainText(json) });
  await syncLinks(db, pageId, json);
}
