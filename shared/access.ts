/** Access levels, weakest first. */
export const LEVELS = ["view", "comment", "edit", "full"] as const;
export type Level = (typeof LEVELS)[number];

export const ROLES = ["admin", "member", "guest"] as const;
export type Role = (typeof ROLES)[number];

/**
 * How a page decides who can open it.
 * - inherit:   whatever the parent page allows
 * - workspace: every admin and member, at `workspaceLevel`
 * - private:   only the owner and people it was shared with
 */
export const ACCESS_MODES = ["inherit", "workspace", "private"] as const;
export type AccessMode = (typeof ACCESS_MODES)[number];

/** What apps connected over MCP may do in a section, or with private pages. */
export const MCP_ACCESS = ["none", "read", "write"] as const;
export type McpAccess = (typeof MCP_ACCESS)[number];

export function atLeast(level: Level | null | undefined, required: Level): boolean {
  return level != null && LEVELS.indexOf(level) >= LEVELS.indexOf(required);
}

export function maxLevel(a: Level | null, b: Level | null): Level | null {
  if (!a) return b;
  if (!b) return a;
  return LEVELS.indexOf(a) >= LEVELS.indexOf(b) ? a : b;
}

export interface AccessNode {
  id: string;
  parentId: string | null;
  access: AccessMode;
  workspaceLevel: Level;
  ownerId: string | null;
}

/**
 * Resolve a person's level on a page by walking from the page to its root.
 * Explicit grants add up along the way. The walk ends at the first page that
 * does not inherit, so a private page inside a shared one stays private.
 */
export function resolveLevel(
  user: { id: string; role: Role },
  pageId: string,
  node: (id: string) => AccessNode | undefined,
  grant: (pageId: string) => Level | undefined,
): Level | null {
  let level: Level | null = null;
  let current = node(pageId);
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    level = maxLevel(level, grant(current.id) ?? null);
    if (current.access === "private") {
      return current.ownerId === user.id ? "full" : level;
    }
    if (current.access === "workspace") {
      if (user.role === "guest") return level;
      if (user.role === "admin" || current.ownerId === user.id) return "full";
      return maxLevel(level, current.workspaceLevel);
    }
    current = current.parentId ? node(current.parentId) : undefined;
  }
  return level;
}
