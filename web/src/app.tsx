import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useLayoutEffect } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import { Forgot, Invitation, Login, Reset, Setup, Signup } from "./auth/gate.tsx";
import { api, errorText } from "./lib/api.ts";
import { SessionProvider } from "./lib/session.tsx";
import { applyScheme } from "./lib/store.ts";
import { Shell } from "./shell/shell.tsx";

const PublicPage = lazy(() => import("./page/public.tsx"));

export function Loading() {
  return (
    <div className="center">
      <div className="spinner" role="status" aria-label="Loading" />
    </div>
  );
}

export function App() {
  const location = useLocation();
  const { data: status, error, refetch } = useQuery(api.auth.status.queryOptions());
  const scheme = status?.workspace?.colorScheme;
  useLayoutEffect(() => {
    if (scheme) applyScheme(scheme);
  }, [scheme]);
  if (error && !status) {
    return (
      <div className="gate">
        <div className="frame">
          <h1>Mindframe is not answering</h1>
          <p>{errorText(error)}</p>
          <button className="button primary" onClick={() => refetch()}>
            Try again
          </button>
        </div>
      </div>
    );
  }
  if (!status) return <Loading />;
  if (status.needsSetup) return <Setup status={status} />;
  return (
    <Suspense fallback={<Loading />}>
      <Routes>
        <Route path="/login" element={<Login status={status} />} />
        <Route path="/signup" element={<Signup status={status} />} />
        <Route path="/forgot" element={<Forgot status={status} />} />
        <Route path="/reset/:token" element={<Reset status={status} />} />
        <Route path="/invite/:token" element={<Invitation status={status} />} />
        <Route path="/s/:shareId/:pageId?" element={<PublicPage />} />
        <Route
          path="*"
          element={
            status.user ? (
              <SessionProvider me={status.user}>
                <Shell status={status} />
              </SessionProvider>
            ) : (
              <Navigate to={`/login${location.pathname === "/" ? "" : `?returnTo=${encodeURIComponent(location.pathname + location.search)}`}`} replace />
            )
          }
        />
      </Routes>
    </Suspense>
  );
}
