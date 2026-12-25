import path from "node:path";
import { isTag, isText, type ChildNode, type Element } from "domhandler";

export const classes = (element: Element): string[] => (element.attribs.class ?? "").split(/\s+/).filter(Boolean);
export const has = (node: ChildNode | null | undefined, name: string): boolean => Boolean(node && isTag(node) && classes(node).includes(name));
export const elements = (nodes: ChildNode[]): Element[] => nodes.filter(isTag);

/** Only for looks, or the code behind equations. */
const isSilent = (element: Element) => ["style", "script", "svg", "title"].includes(element.name) || classes(element).includes("icon") || classes(element).includes("katex-html");

/** The words in there, without icons. Dates and people lose their @. */
export function textOf(nodes: ChildNode[] | Element): string {
  if (!Array.isArray(nodes)) return isSilent(nodes) ? "" : nodes.name === "br" ? "\n" : classes(nodes).includes("user") || nodes.name === "time" ? textOf(nodes.children).replace(/@/g, "").trim() : textOf(nodes.children);
  return nodes.map((node) => (isText(node) ? node.data : isTag(node) ? textOf(node) : "")).join("");
}

export function find(nodes: ChildNode[], test: (element: Element) => boolean): Element | undefined {
  for (const element of elements(nodes)) {
    const found = test(element) ? element : find(element.children, test);
    if (found) return found;
  }
  return undefined;
}
/** All that match, but none inside another match. */
export const findAll = (nodes: ChildNode[], test: (element: Element) => boolean): Element[] => elements(nodes).flatMap((element) => (test(element) ? [element] : findAll(element.children, test)));

/** What a link leads to: something in the export, a page in Notion, or another website. */
export interface Ref {
  path?: string;
  notionId?: string;
  url?: string;
}

/** File names end with the id of the page, and so do addresses. */
export const idIn = (name: string): string | null => /[0-9a-f]{32}$/i.exec(name.replaceAll("-", ""))?.[0]?.toLowerCase() ?? null;

const decode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

export function refOf(folder: string, href: string): Ref {
  const link = href.trim();
  if (!link || link.startsWith("#")) return {};
  if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(link)) {
    const url = URL.canParse(link) ? new URL(link) : null;
    const isNotion = url && /(^|\.)notion\.(so|site|com)$/.test(url.hostname);
    const notionId = isNotion ? idIn(url.searchParams.get("p") ?? path.posix.basename(url.pathname)) : null;
    return { url: link, ...(notionId ? { notionId } : {}) };
  }
  // Addresses without a host lead to pages in Notion, all others to files next to this one.
  if (link.startsWith("/")) return { notionId: idIn(path.posix.basename(link.replace(/[?#].*$/, ""))) ?? undefined };
  const file = decode(link.replace(/[?#].*$/, "")).normalize("NFC");
  return { path: path.posix.join(folder, file), notionId: /\.html$/i.test(file) ? (idIn(file.slice(0, -5)) ?? undefined) : undefined };
}
