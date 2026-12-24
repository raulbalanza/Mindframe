import { Extension, type Editor, type Range } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import { ReactRenderer } from "@tiptap/react";
import { Suggestion, type SuggestionKeyDownProps, type SuggestionProps } from "@tiptap/suggestion";
import { addDays, format, nextMonday } from "date-fns";
import { CalendarDays } from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";
import { dayKey } from "../../../shared/database.ts";
import { api, client, queryClient } from "../lib/api.ts";
import { titleOf } from "../lib/format.ts";
import { Avatar, PageIcon } from "../ui/kit.tsx";
import { searchSlash, type EditorActions, type SlashItem } from "./commands.ts";

interface ListHandle {
  onKeyDown: (event: KeyboardEvent) => boolean;
}
interface ListItem {
  id: string;
  group?: string;
}

/** A keyboard-driven list that opens at the cursor while typing. */
function SuggestionList<T extends ListItem>({ items, command, render, empty, ref }: { items: T[]; command: (item: T) => void; render: (item: T) => ReactNode; empty: string; ref?: Ref<ListHandle> }) {
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => setIndex(0), [items]);
  useEffect(() => {
    list.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index]);
  useImperativeHandle(ref, () => ({
    onKeyDown: (event) => {
      if (!items.length) return false;
      if (event.key === "ArrowDown") setIndex((index + 1) % items.length);
      else if (event.key === "ArrowUp") setIndex((index + items.length - 1) % items.length);
      else if (event.key === "Enter" || event.key === "Tab") command(items[index] ?? items[0]!);
      else return false;
      return true;
    },
  }));
  if (!items.length && !empty) return null;
  return (
    <div className="menu suggestion" ref={list} role="listbox">
      {items.length === 0 && <div className="menu-title">{empty}</div>}
      {items.map((item, position) => (
        <div key={item.id}>
          {item.group && item.group !== items[position - 1]?.group && <div className="menu-title">{item.group}</div>}
          <button
            type="button"
            role="option"
            aria-selected={position === index}
            data-selected={position === index}
            className="menu-item"
            onMouseEnter={() => setIndex(position)}
            onMouseDown={(event) => {
              event.preventDefault();
              command(item);
            }}
          >
            {render(item)}
          </button>
        </div>
      ))}
    </div>
  );
}

function suggestionMenu<T extends ListItem>(options: { render: (item: T) => ReactNode; empty: string }) {
  return () => {
    let renderer: ReactRenderer<ListHandle> | undefined;
    let unmount: (() => void) | undefined;
    const props = (current: SuggestionProps<T, T>) => ({ items: current.items, command: current.command, ...options });
    return {
      onStart: (current: SuggestionProps<T, T>) => {
        renderer = new ReactRenderer(SuggestionList as never, { editor: current.editor, props: props(current) });
        (renderer.element as HTMLElement).style.zIndex = "70";
        unmount = current.mount(renderer.element as HTMLElement);
      },
      onUpdate: (current: SuggestionProps<T, T>) => renderer?.updateProps(props(current)),
      onKeyDown: ({ event }: SuggestionKeyDownProps) => renderer?.ref?.onKeyDown(event) ?? false,
      onExit: () => {
        unmount?.();
        renderer?.destroy();
        renderer = undefined;
      },
    };
  };
}

export const slashKey = new PluginKey("slash");
export const mentionKey = new PluginKey("mention");

export function SlashMenu(actions: () => EditorActions) {
  return Extension.create({
    name: "slashMenu",
    addProseMirrorPlugins() {
      return [
        Suggestion<SlashItem, SlashItem>({
          editor: this.editor,
          pluginKey: slashKey,
          char: "/",
          // "/2 columns" is one search. A slash followed by a space is just a slash.
          allowSpaces: true,
          allow: ({ state, range }) => !state.doc.resolve(range.from).parent.type.spec.code,
          items: ({ query }) => (/^\s/.test(query) ? [] : searchSlash(query)),
          command: ({ editor, range, props }) => props.run(editor, range, actions()),
          render: suggestionMenu<SlashItem>({
            empty: "",
            render: ({ icon: Icon, label, hint }) => (
              <>
                <Icon size={17} strokeWidth={1.75} />
                <span className="grow">{label}</span>
                {hint && <span className="end">{hint}</span>}
              </>
            ),
          }),
        }),
      ];
    },
  });
}

interface MentionItem extends ListItem {
  kind: "user" | "page" | "date";
  target: string;
  label: string;
  view: ReactNode;
}

async function searchMentions(query: string): Promise<MentionItem[]> {
  const wanted = query.toLowerCase().trim();
  const members = await queryClient.ensureQueryData(api.members.list.queryOptions());
  const people = members
    .filter((member) => !member.deactivated && member.name.toLowerCase().includes(wanted))
    .slice(0, 5)
    .map((member): MentionItem => ({ id: member.id, group: "People", kind: "user", target: member.id, label: member.name, view: <><Avatar person={member} size={20} /><span className="grow">{member.name}</span></> }));
  const now = new Date();
  const dates = [
    ["Today", now],
    ["Tomorrow", addDays(now, 1)],
    ["Next Monday", nextMonday(now)],
  ] as const;
  const days = dates
    .filter(([name]) => name.toLowerCase().startsWith(wanted))
    .map(([name, date]): MentionItem => ({ id: name, group: "Dates", kind: "date", target: dayKey(date), label: dayKey(date), view: <><CalendarDays size={17} strokeWidth={1.75} /><span className="grow">{name}</span><span className="end">{format(date, "EEE, MMM d")}</span></> }));
  const found = wanted ? await client.pages.search.query({ query: wanted, limit: 7 }) : (await client.pages.recent.query()).slice(0, 6);
  const pages = found.map((page): MentionItem => ({ id: page.id, group: "Pages", kind: "page", target: page.id, label: titleOf(page), view: <><PageIcon page={page} /><span className="grow">{titleOf(page)}</span></> }));
  return [...people, ...(wanted ? [] : days.slice(0, 2)), ...pages, ...(wanted ? days : [])];
}

export const MentionMenu = Extension.create({
  name: "mentionMenu",
  addProseMirrorPlugins() {
    return [
      Suggestion<MentionItem, MentionItem>({
        editor: this.editor,
        pluginKey: mentionKey,
        char: "@",
        allowSpaces: true,
        debounce: 80,
        allow: ({ state, range }) => !state.doc.resolve(range.from).parent.type.spec.code,
        // After a few words without a match the "@" was just text.
        shouldShow: ({ query }) => query.split(" ").length <= 3,
        items: ({ query }) => searchMentions(query).catch(() => []),
        command: ({ editor, range, props }) => insertMention(editor, range, props),
        render: suggestionMenu<MentionItem>({ empty: "Nobody and nothing by that name", render: (item) => item.view }),
      }),
    ];
  },
});

function insertMention(editor: Editor, range: Range, { kind, target, label }: MentionItem): void {
  editor
    .chain()
    .focus()
    .insertContentAt(range, [
      { type: "mention", attrs: { kind, target, label, key: crypto.randomUUID().slice(0, 8) } },
      { type: "text", text: " " },
    ])
    .run();
}
