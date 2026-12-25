import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { AccessMode, Level, McpAccess, Role } from "../../shared/access.ts";
import type { Scheme } from "../../shared/colors.ts";
import type { PropertyConfig, PropertyType, PropertyValue, ViewConfig, ViewType } from "../../shared/database.ts";

const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({ dataType: () => "bytea" });
const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });
const time = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => time("created_at").notNull().defaultNow();

/** The one workspace of this deployment. The check keeps it to a single row. */
export const workspace = pgTable(
  "workspace",
  {
    id: integer("id").primaryKey().default(1),
    name: text("name").notNull(),
    /** An emoji. Instead of it, there can be a picture. */
    icon: text("icon"),
    iconFileId: uuid("icon_file_id"),
    /** Whether apps can connect to `/mcp`, with the keys that people made. */
    mcpEnabled: boolean("mcp_enabled").notNull().default(false),
    openSignup: boolean("open_signup").notNull().default(false),
    /** Whether people can keep pages of their own at the top level. Existing ones stay when this is turned off. */
    privateSpace: boolean("private_space").notNull().default(true),
    /** Whether a favorite can be unfolded in the sidebar to show the pages inside it. */
    favoriteSubpages: boolean("favorite_subpages").notNull().default(true),
    /** Whether the archive lists pages below their parent pages, even when those are not archived. */
    archiveHierarchy: boolean("archive_hierarchy").notNull().default(true),
    colorScheme: text("color_scheme").$type<Scheme>().notNull().default("pine"),
    createdAt: createdAt(),
  },
  (table) => [check("workspace_single_row", sql`${table.id} = 1`)],
);

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Always stored in lower case. */
    email: text("email").notNull(),
    emailVerified: boolean("email_verified").notNull().default(false),
    name: text("name").notNull(),
    avatarFileId: uuid("avatar_file_id"),
    role: text("role").$type<Role>().notNull().default("member"),
    passwordHash: text("password_hash"),
    deactivatedAt: time("deactivated_at"),
    lastSeenAt: time("last_seen_at"),
    createdAt: createdAt(),
  },
  (table) => [uniqueIndex("users_email").on(table.email)],
);

export const identities = pgTable(
  "identities",
  {
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.issuer, table.subject] }), index("identities_user").on(table.userId)],
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** SHA-256 of the cookie, so a database leak does not leak sessions. */
    tokenHash: text("token_hash").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    method: text("method").$type<"password" | "oidc">().notNull(),
    /** Needed to sign out at the identity provider too. */
    idToken: text("id_token"),
    userAgent: text("user_agent"),
    ip: text("ip"),
    createdAt: createdAt(),
    lastUsedAt: time("last_used_at").notNull().defaultNow(),
    expiresAt: time("expires_at").notNull(),
  },
  (table) => [uniqueIndex("sessions_token").on(table.tokenHash), index("sessions_user").on(table.userId)],
);

export const invites = pgTable(
  "invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tokenHash: text("token_hash").notNull(),
    email: text("email").notNull(),
    role: text("role").$type<Role>().notNull(),
    invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
    /** A page to share with the person once they join. */
    pageId: uuid("page_id").references((): AnyPgColumn => pages.id, { onDelete: "set null" }),
    pageLevel: text("page_level").$type<Level>(),
    createdAt: createdAt(),
    expiresAt: time("expires_at").notNull(),
  },
  (table) => [uniqueIndex("invites_token").on(table.tokenHash), uniqueIndex("invites_email").on(table.email)],
);

export const passwordResets = pgTable("password_resets", {
  tokenHash: text("token_hash").primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expiresAt: time("expires_at").notNull(),
});

/** Keys for apps that connect over MCP. An app acts for the person who made its key. */
export const mcpKeys = pgTable(
  "mcp_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** SHA-256 of the key. */
    tokenHash: text("token_hash").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** What the app may do with the private pages of this person. For all others, the section decides. */
    privateAccess: text("private_access").$type<McpAccess>().notNull().default("none"),
    createdAt: createdAt(),
    lastUsedAt: time("last_used_at"),
  },
  (table) => [uniqueIndex("mcp_keys_token").on(table.tokenHash), index("mcp_keys_user").on(table.userId)],
);

/** The groups of pages in the sidebar, all open to every member. Private pages are not in one of these. */
export const sections = pgTable("sections", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  position: text("position").notNull(),
  /** What apps connected over MCP may do with the pages in it. */
  mcpAccess: text("mcp_access").$type<McpAccess>().notNull().default("none"),
  createdAt: createdAt(),
});

export const pages = pgTable(
  "pages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    parentId: uuid("parent_id").references((): AnyPgColumn => pages.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"page" | "database">().notNull().default("page"),
    title: text("title").notNull().default(""),
    icon: text("icon"),
    /** A gradient name such as "wash:pine", or "file:<id>". */
    cover: text("cover"),
    position: text("position").notNull(),
    fullWidth: boolean("full_width").notNull().default(false),
    smallText: boolean("small_text").notNull().default(false),
    locked: boolean("locked").notNull().default(false),
    /** Shows the tree of the pages inside it instead of a text. */
    isIndex: boolean("is_index").notNull().default(false),
    isTemplate: boolean("is_template").notNull().default(false),
    /** Property values, when the parent is a database. */
    properties: jsonb("properties").$type<Record<string, PropertyValue>>().notNull().default({}),
    access: text("access").$type<AccessMode>().notNull().default("inherit"),
    /** Counts only at the top level, and while the page is open to the workspace. Without one it is in the first section. */
    sectionId: uuid("section_id").references(() => sections.id, { onDelete: "set null" }),
    workspaceLevel: text("workspace_level").$type<Level>().notNull().default("full"),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: time("updated_at").notNull().defaultNow(),
    trashedAt: time("trashed_at"),
    trashedBy: uuid("trashed_by").references(() => users.id, { onDelete: "set null" }),
    /** The page that was moved to the trash and took this one along. */
    trashRootId: uuid("trash_root_id"),
    archivedAt: time("archived_at"),
    archivedBy: uuid("archived_by").references(() => users.id, { onDelete: "set null" }),
    /** The page that was archived and took this one along. */
    archiveRootId: uuid("archive_root_id"),
  },
  (table) => [
    index("pages_parent").on(table.parentId),
    index("pages_trash_root").on(table.trashRootId),
    index("pages_archive_root").on(table.archiveRootId),
    index("pages_updated").on(table.updatedAt),
  ],
);

export const pageContent = pgTable(
  "page_content",
  {
    pageId: uuid("page_id")
      .primaryKey()
      .references(() => pages.id, { onDelete: "cascade" }),
    /** The Yjs document. This is the source of truth for the body. */
    state: bytea("state").notNull(),
    text: text("text").notNull().default(""),
    /** Whether an app connected over MCP wrote this version. */
    mcp: boolean("mcp").notNull().default(false),
    search: tsvector("search").generatedAlwaysAs(sql`to_tsvector('simple', left("text", 500000))`),
  },
  (table) => [index("page_content_search").using("gin", table.search)],
);

export const pageLinks = pgTable(
  "page_links",
  {
    sourceId: uuid("source_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    targetId: uuid("target_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.sourceId, table.targetId] }), index("page_links_target").on(table.targetId)],
);

export const pageGrants = pgTable(
  "page_grants",
  {
    pageId: uuid("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    level: text("level").$type<Level>().notNull(),
  },
  (table) => [primaryKey({ columns: [table.pageId, table.userId] }), index("page_grants_user").on(table.userId)],
);

/** A public, read-only link. */
export const shares = pgTable("shares", {
  id: text("id").primaryKey(),
  pageId: uuid("page_id")
    .notNull()
    .unique()
    .references(() => pages.id, { onDelete: "cascade" }),
  includeSubpages: boolean("include_subpages").notNull().default(true),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

export const databaseProperties = pgTable(
  "database_properties",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    databaseId: uuid("database_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: text("type").$type<PropertyType>().notNull(),
    config: jsonb("config").$type<PropertyConfig>().notNull().default({}),
    position: text("position").notNull(),
  },
  (table) => [index("database_properties_database").on(table.databaseId)],
);

export const databaseViews = pgTable(
  "database_views",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    databaseId: uuid("database_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: text("type").$type<ViewType>().notNull(),
    config: jsonb("config").$type<ViewConfig>().notNull().default({}),
    position: text("position").notNull(),
  },
  (table) => [index("database_views_database").on(table.databaseId)],
);

export const favorites = pgTable(
  "favorites",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    pageId: uuid("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    position: text("position").notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.pageId] })],
);

export const visits = pgTable(
  "visits",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    pageId: uuid("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    visitedAt: time("visited_at").notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.pageId] })],
);

export interface CommentAnchor {
  /** Yjs relative positions, so the anchor follows the text as it moves. */
  from: unknown;
  to: unknown;
}

export const comments = pgTable(
  "comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pageId: uuid("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    /** Null for the first comment of a thread. */
    threadId: uuid("thread_id").references((): AnyPgColumn => comments.id, { onDelete: "cascade" }),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    body: text("body").notNull(),
    anchor: jsonb("anchor").$type<CommentAnchor>(),
    quote: text("quote"),
    resolvedAt: time("resolved_at"),
    resolvedBy: uuid("resolved_by").references(() => users.id, { onDelete: "set null" }),
    editedAt: time("edited_at"),
    createdAt: createdAt(),
  },
  (table) => [index("comments_page").on(table.pageId), index("comments_thread").on(table.threadId)],
);

export const NOTIFICATION_TYPES = ["mention", "comment", "reply", "share", "assigned"] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    type: text("type").$type<NotificationType>().notNull(),
    pageId: uuid("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    commentId: uuid("comment_id").references(() => comments.id, { onDelete: "cascade" }),
    excerpt: text("excerpt"),
    /** Prevents telling someone about the same thing twice. */
    dedupeKey: text("dedupe_key"),
    readAt: time("read_at"),
    createdAt: createdAt(),
  },
  (table) => [
    index("notifications_user").on(table.userId, table.createdAt),
    uniqueIndex("notifications_dedupe").on(table.userId, table.dedupeKey),
  ],
);

export const revisions = pgTable(
  "revisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pageId: uuid("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    state: bytea("state").notNull(),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    /** Written by an app connected over MCP. */
    mcp: boolean("mcp").notNull().default(false),
    createdAt: createdAt(),
  },
  (table) => [index("revisions_page").on(table.pageId, table.createdAt)],
);

export const files = pgTable(
  "files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Null for avatars, the icon of the workspace and other files every member may see. */
    pageId: uuid("page_id").references(() => pages.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    mime: text("mime").notNull(),
    size: bigint("size", { mode: "number" }).notNull(),
    /** Copies of a page share the stored object. */
    storageKey: text("storage_key").notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (table) => [index("files_page").on(table.pageId), index("files_storage").on(table.storageKey)],
);
