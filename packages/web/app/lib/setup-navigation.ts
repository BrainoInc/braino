import { useEffect } from "react";
import { useRevalidator } from "react-router";

// The same URL serves different steps as the owner advances. History must
// never replay the HTML (or loader data) that first populated that URL.
export function setupHeaders({ parentHeaders }: { parentHeaders: Headers }) {
  const headers = new Headers(parentHeaders);
  headers.set("Cache-Control", "private, no-store");
  return headers;
}

// A browser can also resume a frozen page without making an HTTP request.
// Read the saved step again without repeating the last form action.
export function useRefreshOnRestore() {
  const { revalidate } = useRevalidator();
  useEffect(() => {
    function restore(event: PageTransitionEvent) {
      if (event.persisted) void revalidate();
    }
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, [revalidate]);
}
