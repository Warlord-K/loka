export type ErrorKind = "update" | "offline" | "unknown";

const CHUNK = /ChunkLoadError|Loading (CSS )?chunk [\w-]+ failed|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i;

export function errorKind(error: unknown, online = true): ErrorKind {
  if (!online) return "offline";
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (CHUNK.test(name) || CHUNK.test(message)) return "update";
  return "unknown";
}

export const ERROR_COPY: Record<ErrorKind, { title: string; body: string; greeting: string }> = {
  update: {
    title: "Loka was just updated.",
    body: "A newer version is ready. Reload to pick it up, nothing you were doing is lost.",
    greeting: "Fresh paint on the town.",
  },
  offline: {
    title: "You are offline.",
    body: "This page needs a connection. Your agents keep working, and it loads again once you are back.",
    greeting: "The road out is closed for now.",
  },
  unknown: {
    title: "Something broke on this page.",
    body: "Loka hit an unexpected error. Try again, and if it keeps happening, reload the page.",
    greeting: "Oops, I tripped over something.",
  },
};
