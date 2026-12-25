import { strToU8, zipSync, type Zippable } from "fflate";

/** Written by hand in the shape of what Notion exports as HTML. */
export const id = (n: number) => n.toString(16).padStart(32, "a");
const href = (path: string) => path.split("/").map(encodeURIComponent).join("/");
export const link = (path: string, text: string, icon = "") => `<a href="${href(path)}">${icon && `<span class="icon">${icon}</span>`}${text}</a>`;
const svg = (type: string) => `<span class="icon property-icon"><svg viewBox="0 0 16 16" class="types${type}"><title>x</title><path d="M1 1"></path></svg></span>`;
export const time = (text: string) => `<time>@${text}</time>`;
export const user = (name: string) => `<span class="user"><span class="icon user-icon">X</span>${name}</span>`;
export const tag = (name: string, color = "blue") => `<span class="selected-value select-value-color-${color}">${name}</span>`;
export const status = (name: string, color: string) => `<span class="status-value select-value-color-${color}"><div class="status-dot status-dot-color-${color}"></div>${name}</span>`;
export const box = (checked: boolean) => `<div class="checkbox checkbox-${checked ? "on" : "off"}"></div>`;

export interface PageOptions {
  icon?: string;
  cover?: string;
  description?: string;
  /** Type, name, value */
  properties?: [string, string, string][];
}
export const page = (n: number, title: string, body: string, { icon, cover, description = "", properties }: PageOptions = {}) =>
  strToU8(
    `<html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"/><title>${title}</title><style>.page { padding: 0 }</style></head><body><article id="${id(n)}" class="page sans"><header>` +
      (cover ? `<img class="page-cover-image" src="${href(cover)}" style="object-position:center 50%"/>` : "") +
      (icon ? `<div class="page-header-icon undefined">${icon.startsWith("<") ? icon : `<span class="icon">${icon}</span>`}</div>` : "") +
      `<h1 class="page-title">${title}</h1><p class="page-description">${description}</p>` +
      (properties ? `<table class="properties"><tbody>${properties.map(([type, name, value]) => `<tr class="property-row property-row-${type}"><th>${svg("X")}${name}</th><td>${value}</td></tr>`).join("")}</tbody></table>` : "") +
      `</header><div class="page-body">${body}</div></article><span class="sans" style="font-size:14px;padding-top:2em"></span></body></html>`,
  );
/** The first column holds the names. */
export const table = (head: [string, string][], rows: string[][]) =>
  `<table class="collection-content"><thead><tr>${head.map(([type, name]) => `<th>${svg(type)}${name}</th>`).join("")}</tr></thead><tbody>` +
  `${rows.map((row) => `<tr>${row.map((cell, index) => `<td class="${index ? "cell-x" : "cell-title"}">${cell}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
export const inline = (title: string, content: string) => `<div class="collection-content"><h4 class="collection-title">${title}</h4>${content}</div>`;

export const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGNgYPiPB41KDwJpAMeCY51HlzXsAAAAAElFTkSuQmCC", "base64");

const handbook = `Handbook ${id(1)}`;
const tasks = `${handbook}/Tasks ${id(2)}`;
const blocks =
  '<h1 id="1">First</h1><h2 id="2" class="block-color-red">Second</h2><h4 id="3">Fourth</h4>' +
  `<p id="4">Some <strong>bold</strong>, <em>italic</em>, <span style="border-bottom:0.05em solid">under</span>, <del>gone</del>, <code>code</code>, <mark class="highlight-blue">blue</mark> and <mark class="highlight-yellow_background">marked</mark>, <a href="https://example.com/">site</a>.<div class="indented"><p id="5">Below it</p></div></p>` +
  '<p id="6"></p>' +
  `<p id="7">Ask ${user("@Bob")} or ${user("@Nobody Known")} on ${time("March 1, 2026")} at ${time("March 1, 2026 10:00 AM")}. See ${link(`${handbook}/Guide ${id(3)}.html`, "Guide")} and ${link(`${handbook}/Guide ${id(3)}.html`, "how")}, <a href="https://www.notion.so/Call-${id(21)}">Write the plan</a>, <a href="https://www.notion.so/Gone-${id(99)}">elsewhere</a> and <a href="Gone%20${id(98)}.html">lost</a>.</p>` +
  '<ul class="bulleted-list"><li style="list-style-type:disc" id="8">One<ul class="bulleted-list"><li id="9">Inside</li></ul></li></ul><ul class="bulleted-list"><li id="10">Two</li></ul>' +
  '<ol type="1" class="numbered-list" start="1"><li>Eins</li></ol><ol type="1" class="numbered-list" start="2"><li>Zwei</li></ol>' +
  `<ul class="to-do-list"><li>${box(true)} <span class="to-do-children-checked">Done it</span><div class="indented"><ul class="to-do-list"><li>${box(false)} <span>Open</span><div class="indented"></div></li></ul></div></li></ul>` +
  '<ul class="toggle"><li><details open=""><summary>Unfold</summary><p id="11">Hidden words</p></details></li></ul>' +
  '<details open=""><summary style="font-weight:600;font-size:1.5em">Big one</summary><div class="indented"><p id="12">More</p></div></details>' +
  '<blockquote>Quoted</blockquote>' +
  '<figure class="block-color-green_background callout" style="white-space:pre-wrap;display:flex"><div style="font-size:1.5em"><span class="icon">🌱</span></div><div style="width:100%"><p id="13">Mind this.</p></div></figure>' +
  `<figure class="image"><a href="${href(`${handbook}/desk.png`)}"><img style="width:240px" src="${href(`${handbook}/desk.png`)}"/></a><figcaption>The desk</figcaption></figure>` +
  `<figure><div class="source"><a href="${href(`${handbook}/plan.pdf`)}">plan.pdf</a></div></figure>` +
  `<figure><div class="source"><a href="${href(`${handbook}/missing.zip`)}">missing.zip</a></div></figure>` +
  '<figure><div class="source"><a href="https://www.youtube.com/watch?v=dQw4w9WgXcQ">https://www.youtube.com/watch?v=dQw4w9WgXcQ</a></div></figure>' +
  '<figure><a href="https://example.org/guide" class="bookmark source"><div class="bookmark-info"><div class="bookmark-text"><div class="bookmark-title">Front desk guide</div><div class="bookmark-description">How we work</div></div><div class="bookmark-href"><img src="https://example.org/favicon.ico" class="icon bookmark-icon"/>https://example.org/guide</div></div></a></figure>' +
  '<figure class="equation"><style>@import url(katex.css)</style><div class="equation-container"><span class="katex-display"><span class="katex"><span class="katex-mathml"><math><semantics><mi>a</mi><annotation encoding="application/x-tex">a^2</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">a2</span></span></span></div></figure>' +
  '<p id="14">Rate <style>@import url(katex.css)</style><span data-token-index="1" contenteditable="false" class="notion-text-equation-token"><span></span><span><span class="katex"><span class="katex-mathml"><math><annotation encoding="application/x-tex">x_1</annotation></math></span><span class="katex-html" aria-hidden="true">x1</span></span></span></span> each</p>' +
  '<pre id="15" class="code"><code class="language-JavaScript" style="white-space:pre-wrap">const a = 1;\n\nlet b;</code></pre>' +
  '<table id="16" class="simple-table"><tbody><tr><th class="simple-table-header">Name</th><th>Size</th></tr><tr><td style="width:120px">Desk</td><td>2<br/>m</td></tr></tbody></table>' +
  `<div id="17" class="column-list">${["A", "B", "C", "D", "E", "F"].map((name) => `<div style="width:16%" class="column"><p>Column ${name}</p></div>`).join("")}</div>` +
  '<div style="display:contents" dir="ltr"><p id="18">Wrapped</p></div><hr id="19"/>' +
  '<nav class="block-color-gray table_of_contents"><div class="table_of_contents-item"><a class="table_of_contents-link" href="#1">First</a></div></nav>' +
  `<figure class="link-to-page">${link(`${handbook}/Guide ${id(3)}.html`, "Guide", "🧭")}</figure>`;

const people = `${handbook}/People ${id(4)}`;
const taskHead: [string, string][] = [
  ["Title", "Name"], ["Status", "State"], ["MultipleSelect", "Tags"], ["Number", "Cost"], ["Number", "Share"], ["Date", "Due"], ["Person", "Owner"], ["Checkbox", "Ready"], ["Relation", "With"], ["Formula", "Total"],
  ["CreatedTime", "Added"], ["File", "Papers"], ["Url", "Site"], ["Select", "Size"], ["Person", "Guests"], ["Button", "Press"],
];
const writeRow = [
  status("In progress", "blue"), tag("Red one", "red") + tag("Plain", "default"), "$1,234.50", "15%", time("March 1, 2026 10:00 AM → 11:30 AM"), user("Bob"), box(true),
  link(`${people}/Kim ${id(31)}.html`, "Kim", "📄"), "42", time("January 5, 2026 9:15 AM"), link(`${tasks}/Write/notes.pdf`, "notes.pdf"), '<a href="https://example.com/a" class="url-value">example.com/a</a>', tag("Large", "green"), `${user("Bob")}, ${user("Stranger")}`, "",
];
const shipRow = [status("Done", "green"), "", "$5.00", "", time("March 2, 2026"), "", box(false), "", "7", time("January 6, 2026 9:15 AM"), "", "", "", "", ""];
const TYPES = ["status", "multi_select", "number", "number", "date", "person", "checkbox", "relation", "formula", "created_time", "file", "url", "select", "person", "button"];
const asProperties = (cells: string[]): [string, string, string][] => cells.flatMap((cell, index) => (cell ? [[TYPES[index]!, taskHead[index + 1]![1], cell] as [string, string, string]] : []));

export const EXPORT: Record<string, Uint8Array> = {
  "index.html": strToU8(`<html><head><title>Workspace sitemap</title></head><body><h1>Export</h1><ul><li>${link(`${handbook}.html`, "Handbook")}</li><li>${link(`Private & Shared/Diary ${id(5)}.html`, "Diary")}</li></ul></body></html>`),
  [`${handbook}.html`]: page(1, "Handbook", `<p>Welcome.</p>${blocks}<p>Our people:</p>${inline("People", table([["Title", "Name"], ["Email", "Mail"]], [[link(`${people}/Kim ${id(31)}.html`, "Kim"), '<a href="mailto:kim@example.com" class="url-value">kim@example.com</a>'], [link(`${people}/Avery ${id(32)}.html`, "Avery"), ""]]))}`, { icon: "📘", cover: `${handbook}/desk.png` }),
  [`${handbook}/desk.png`]: PNG,
  [`${handbook}/plan.pdf`]: strToU8("%PDF-1.4 plan"),
  [`${handbook}/Guide ${id(3)}.html`]: page(3, "Guide to a very long name", `<p>Back to ${link(`../${handbook}.html`, "Handbook")}.</p>${inline("Open tasks", table(taskHead.slice(0, 2), [[link(`Tasks ${id(2)}/Ship it ${id(22)}.html`, "Ship it"), status("Done", "green")]]))}`, { icon: '<img class="icon" src="https://www.notion.so/icons/compass.svg"/>' }),
  [`${tasks}.html`]: page(2, "Tasks", `${table(taskHead, [[link(`Tasks ${id(2)}/Write the plan ${id(21)}.html`, "Write the plan"), ...writeRow], [link(`Tasks ${id(2)}/Ship it ${id(22)}.html`, "Ship it"), ...shipRow]])}<br/><br/>`, { icon: "✅" }),
  [`${tasks}/Write the plan ${id(21)}.html`]: page(21, "Write the plan", "<p>Start early.</p>", { properties: asProperties(writeRow.map((cell) => cell.replace(/href="Handbook/, 'href="../../Handbook').replace(/href="([^".]*)notes.pdf/, 'href="Write/notes.pdf'))) }),
  [`${tasks}/Write/notes.pdf`]: strToU8("%PDF-1.4 notes"),
  [`${tasks}/Ship it ${id(22)}.html`]: page(22, "Ship it", "", { properties: asProperties(shipRow) }),
  [`${tasks}/Filtered out ${id(23)}.html`]: page(23, "Filtered out", "<p>Not in the table.</p>", { properties: [["status", "State", status("Later", "default")], ["text", "Remark", "Only here"]] }),
  [`${people}/Kim ${id(31)}.html`]: page(31, "Kim", "<p>About Kim.</p>", { properties: [["email", "Mail", '<a href="mailto:kim@example.com" class="url-value">kim@example.com</a>']] }),
  [`${people}/Avery ${id(32)}.html`]: page(32, "Avery", ""),
  [`Private & Shared/Diary ${id(5)}.html`]: page(5, "Diary", "<p>Dear diary.</p>"),
  [`Private & Shared/Diary ${id(5)}/Monday ${id(6)}.html`]: page(6, "Monday", "<p>Tired.</p>"),
};

export const pack = (entries: Zippable) => zipSync(entries);
/** Larger exports come as parts inside another zip. */
export const inParts = (...parts: Zippable[]) => zipSync(Object.fromEntries(parts.map((part, index) => [`Export-0000-Part-${index + 1}.zip`, zipSync(part)])));
