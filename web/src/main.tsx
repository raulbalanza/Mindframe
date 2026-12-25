import "@fontsource-variable/hanken-grotesk";
import "@fontsource-variable/familjen-grotesk";
import "@fontsource-variable/jetbrains-mono";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/shell.css";
import "./styles/page.css";
import "./styles/editor.css";
import "./styles/database.css";
import { QueryClientProvider } from "@tanstack/react-query";
import { Tooltip } from "radix-ui";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "./app.tsx";
import { queryClient } from "./lib/api.ts";
import { applyScheme, applyTheme } from "./lib/store.ts";
import { CrashScreen } from "./ui/crash.tsx";
import { Toasts } from "./ui/toast.tsx";

applyTheme();
applyScheme();
// Browsers have it on https and localhost only. While developing it would get in the way.
if (import.meta.env.PROD) navigator.serviceWorker?.register("/sw.js").catch(() => {});

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <Tooltip.Provider delayDuration={450}>
      <BrowserRouter>
        <CrashScreen>
          <App />
        </CrashScreen>
      </BrowserRouter>
      <Toasts />
    </Tooltip.Provider>
  </QueryClientProvider>,
);
