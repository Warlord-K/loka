export interface TitleObserverLike {
  observe(target: unknown, options: MutationObserverInit): void;
  disconnect(): void;
}

export type TitleObserverConstructor = new (callback: () => void) => TitleObserverLike;

export interface TitleDocumentLike {
  title: string;
  head: unknown;
  querySelector(selector: string): unknown;
}

export function normalizeDocumentTitle(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function formatDocumentTitle(titleName: string | null | undefined, unread: number): string {
  const clean = titleName ? normalizeDocumentTitle(titleName) : "";
  const base = clean || "Loka";
  return unread > 0 ? `(${unread > 99 ? "99+" : unread}) ${base}` : base;
}

export function keepDocumentTitle(
  doc: TitleDocumentLike,
  wanted: string,
  ObserverCtor: TitleObserverConstructor | undefined = typeof MutationObserver === "undefined" ? undefined : MutationObserver,
): () => void {
  const target = normalizeDocumentTitle(wanted);
  let writing = false;
  let lastWritten: string | null = null;
  let lastObserved: string | null = null;
  let observedTitle: unknown = null;

  const apply = () => {
    if (writing) return;
    const current = normalizeDocumentTitle(doc.title);
    if (current === target) return;
    if (lastWritten === target && current === lastObserved) return;
    writing = true;
    try {
      doc.title = target;
      lastWritten = target;
      lastObserved = normalizeDocumentTitle(doc.title);
    } finally {
      writing = false;
    }
  };

  apply();
  if (!ObserverCtor) return () => {};

  const titleObserver = new ObserverCtor(() => {
    apply();
  });

  const bindTitle = () => {
    const titleEl = doc.querySelector("title");
    if (titleEl === observedTitle) return false;
    titleObserver.disconnect();
    observedTitle = titleEl;
    if (titleEl) {
      titleObserver.observe(titleEl, { childList: true, characterData: true, subtree: true });
    }
    return true;
  };

  bindTitle();

  let headObserver: TitleObserverLike | null = null;
  if (doc.head) {
    headObserver = new ObserverCtor(() => {
      if (bindTitle()) apply();
    });
    headObserver.observe(doc.head, { childList: true });
  }

  return () => {
    titleObserver.disconnect();
    headObserver?.disconnect();
  };
}
