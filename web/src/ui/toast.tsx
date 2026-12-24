import { useSyncExternalStore } from "react";

interface Toast {
  id: number;
  text: string;
  bad?: boolean;
  action?: { label: string; run: () => void };
}
let toasts: Toast[] = [];
let counter = 0;
const listeners = new Set<() => void>();
const publish = (next: Toast[]) => {
  toasts = next;
  listeners.forEach((listener) => listener());
};
const dismiss = (id: number) => publish(toasts.filter((entry) => entry.id !== id));

export function toast(text: string, options: Omit<Toast, "id" | "text"> = {}): void {
  const id = ++counter;
  publish([...toasts.filter((entry) => entry.text !== text).slice(-2), { id, text, ...options }]);
  setTimeout(() => dismiss(id), options.action || options.bad ? 7000 : 3500);
}

export function Toasts() {
  const current = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => toasts,
  );
  return (
    <div className="toasts" role="status" aria-live="polite">
      {current.map((entry) => (
        <div key={entry.id} className={`toast ${entry.bad ? "bad" : ""}`}>
          {entry.text}
          {entry.action && (
            <button
              onClick={() => {
                entry.action!.run();
                dismiss(entry.id);
              }}
            >
              {entry.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
