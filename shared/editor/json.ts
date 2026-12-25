export interface JsonMark {
  type: string;
  attrs?: Record<string, unknown>;
}
export interface JsonNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: JsonNode[];
  marks?: JsonMark[];
  text?: string;
}

export const EMPTY_DOC: JsonNode = { type: "doc", content: [{ type: "paragraph" }] };

export function walk(node: JsonNode, visit: (node: JsonNode) => void): void {
  visit(node);
  node.content?.forEach((child) => walk(child, visit));
}

const INLINE_PARENTS = new Set(["paragraph", "heading", "codeBlock", "detailsSummary"]);

/** Plain text of a document, one line per block. Feeds search. */
export function plainText(node: JsonNode): string {
  const lines: string[] = [];
  const inline = (child: JsonNode): string => {
    if (child.type === "text") return child.text ?? "";
    if (child.type === "hardBreak") return " ";
    if (child.type === "mention") return String(child.attrs?.label ?? "");
    if (child.type === "inlineMath") return String(child.attrs?.latex ?? "");
    return (child.content ?? []).map(inline).join("");
  };
  walk(node, (child) => {
    if (INLINE_PARENTS.has(child.type)) lines.push(inline(child));
    if (child.type === "imageBlock" && child.attrs?.caption) lines.push(String(child.attrs.caption));
    if (child.type === "drawing") lines.push(String(child.attrs?.caption ?? ""), String(child.attrs?.text ?? ""));
    if (child.type === "fileBlock") lines.push(String(child.attrs?.name ?? ""));
    if (child.type === "blockMath") lines.push(String(child.attrs?.latex ?? ""));
  });
  return lines.filter((line) => line.trim()).join("\n");
}

/** Pages this document points to, for backlinks. */
export function linkedPages(node: JsonNode): string[] {
  const ids = new Set<string>();
  walk(node, (child) => {
    if (child.type === "mention" && child.attrs?.kind === "page" && child.attrs.target) ids.add(String(child.attrs.target));
    if ((child.type === "subpage" || child.type === "databaseBlock") && child.attrs?.pageid) ids.add(String(child.attrs.pageid));
  });
  return [...ids];
}

export function mentionedUsers(node: JsonNode): { userId: string; key: string }[] {
  const found: { userId: string; key: string }[] = [];
  walk(node, (child) => {
    if (child.type === "mention" && child.attrs?.kind === "user" && child.attrs.target && child.attrs.key) {
      found.push({ userId: String(child.attrs.target), key: String(child.attrs.key) });
    }
  });
  return found;
}
