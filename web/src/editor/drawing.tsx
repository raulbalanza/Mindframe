import type { Editor } from "@tiptap/react";
import { lazy, Suspense, useEffect, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { DrawingRequest } from "./context.tsx";

export interface DrawingScreenProps {
  pageId: string;
  request: DrawingRequest;
  editable: boolean;
  /** The text the drawing belongs to. It can be replaced while the drawing is open. */
  editor: RefObject<Editor | null>;
  onClose: () => void;
}

const Canvas = lazy(() => {
  // Excalidraw would load its fonts from a public server otherwise.
  Object.assign(window, { EXCALIDRAW_ASSET_PATH: "/assets/excalidraw/" });
  return import("./canvas.tsx");
});

/** A drawing on the whole screen, to look at or to edit. */
export function DrawingScreen(props: DrawingScreenProps) {
  useEffect(() => {
    // Nothing behind it can be reached with the keyboard.
    const root = document.getElementById("root")!;
    const before = document.activeElement as HTMLElement | null;
    root.inert = true;
    return () => {
      root.inert = false;
      before?.focus({ preventScroll: true });
    };
  }, []);
  return createPortal(
    // The shortcuts of the app do not work here: many of them mean something else in a drawing.
    <div className="drawing-screen" role="dialog" aria-modal="true" aria-label="Drawing" onKeyDown={(event) => event.stopPropagation()}>
      <Suspense fallback={<div className="center"><div className="spinner" /></div>}>
        <Canvas {...props} />
      </Suspense>
    </div>,
    document.body,
  );
}
