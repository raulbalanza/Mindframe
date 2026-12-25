import { randomUUID } from "node:crypto";
import { getSchema } from "@tiptap/core";
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import { Hocuspocus } from "@hocuspocus/server";
import { and, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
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

/** A block of a page that is being rewritten. `kept` is its place in the old text, if it was there already. */
export interface Piece {
  node: JsonNode;
  kept?: number;
}

export interface DocContext {
  user: Actor;
  sessionId?: string;
  /** Whether an app does this for them, over MCP. */
  mcp?: boolean;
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
        await this.store(documentName, document, lastContext?.user, lastContext?.mcp);
      },
    });
  }

  private async openable(id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
    const [page] = await this.db.select().from(pages).where(eq(pages.id, id));
    return page && !page.trashedAt && page.kind === "page" && !page.isIndex ? page : undefined;
  }

  private async store(pageId: string, document: Y.Doc, author: Actor | undefined, mcp = false): Promise<void> {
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
      await tx.insert(pageContent).values({ pageId, state, text, mcp }).onConflictDoUpdate({ target: pageContent.pageId, set: { state, text, mcp } });
      await syncLinks(tx, pageId, json);
      await this.addRevision(tx, page.id, page.title, state, author?.id, { mcp });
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

  private async lastRevision(db: Db, pageId: string) {
    const [last] = await db
      .select({ createdAt: revisions.createdAt, authorId: revisions.authorId, mcp: revisions.mcp, state: revisions.state })
      .from(revisions)
      .where(eq(revisions.pageId, pageId))
      .orderBy(desc(revisions.createdAt))
      .limit(1);
    return last;
  }

  private async addRevision(db: Db, pageId: string, title: string, state: Uint8Array, authorId: string | null | undefined, { mcp = false, force = false } = {}) {
    const last = await this.lastRevision(db, pageId);
    // The first change by an app gets a version of its own, so that it can be told apart from what people wrote.
    const isFirst = mcp && !(last?.mcp && last.authorId === authorId);
    if (!force && last && !isFirst && Date.now() - last.createdAt.getTime() < REVISION_INTERVAL) return;
    // Always after the last one, also when both are saved at the same moment.
    const createdAt = sql`greatest(now(), (select max(created_at) from revisions where page_id = ${pageId}) + interval '1 microsecond')`;
    await db.insert(revisions).values({ pageId, title, state, authorId, mcp, createdAt });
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
    if (page) await this.addRevision(this.db, pageId, page.title, encodeDoc(await this.read(pageId)), user.id, { force: true });
  }

  /** Save the current version before an app changes it, unless it is by an app of the same person already. */
  async snapshotForMcp(pageId: string, user: Actor): Promise<void> {
    // What somebody is typing right now has to be saved first, so that it is known whose it is.
    await this.hocuspocus.debouncer.executeNow(`onStoreDocument-${pageId}`);
    await this.hocuspocus.documents.get(pageId)?.saveMutex.waitForUnlock();
    const [current] = await this.db
      .select({ title: pages.title, author: pages.updatedBy, mcp: pageContent.mcp })
      .from(pages)
      .leftJoin(pageContent, eq(pageContent.pageId, pages.id))
      .where(eq(pages.id, pageId));
    if (!current) return;
    const mcp = Boolean(current.mcp);
    const last = await this.lastRevision(this.db, pageId);
    if (mcp && last?.mcp && last.authorId === user.id) return;
    const body = await this.read(pageId);
    if (last && JSON.stringify(decodeDoc(last.state)) === JSON.stringify(body)) return;
    await this.addRevision(this.db, pageId, current.title, encodeDoc(body), current.author, { mcp, force: true });
  }

  /** Change a body from the server. People who have the page open see it happen. */
  async edit(pageId: string, user: Actor, change: (fragment: Y.XmlFragment) => void, mcp = false): Promise<void> {
    const connection = await this.hocuspocus.openDirectConnection(pageId, { user, mcp });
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

  /** For apps over MCP: replace only the blocks that changed. The others stay as they are, also for people who are writing in them. */
  async rewrite(pageId: string, user: Actor, change: (old: JsonNode) => Piece[]): Promise<void> {
    const plan = (old: JsonNode) => {
      const pieces = change(old);
      return { pieces, clean: sanitize({ type: "doc", content: pieces.map((piece) => piece.node) }) };
    };
    // Fail before the page counts as edited.
    plan(await this.read(pageId));
    await this.edit(pageId, user, (fragment) => {
      const old = yXmlFragmentToProsemirrorJSON(fragment) as JsonNode;
      const { pieces, clean } = plan(old.content?.length ? old : EMPTY_DOC);
      // Yjs cannot move blocks, so those that changed places are written again.
      const staying = new Map<number, number>();
      let last = -1;
      pieces.forEach(({ kept }, index) => {
        if (kept === undefined || kept <= last || kept >= fragment.length) return;
        staying.set(index, kept);
        last = kept;
      });
      const kept = new Set(staying.values());
      for (let index = fragment.length - 1; index >= 0; index--) if (!kept.has(index)) fragment.delete(index, 1);
      const source = new Y.Doc();
      const written = prosemirrorJSONToYXmlFragment(schema, clean, source.getXmlFragment(FIELD)).toArray();
      written.forEach((block, index) => {
        if (!staying.has(index)) fragment.insert(index, [(block as Y.XmlElement).clone() as Y.XmlElement]);
      });
    }, true);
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
export async function writeInitial(db: Db, pageId: string, json: JsonNode, mcp = false): Promise<void> {
  await db.insert(pageContent).values({ pageId, state: encodeDoc(json), text: plainText(json), mcp });
  await syncLinks(db, pageId, json);
}
