import { FileText } from "@phosphor-icons/react";

export const EMBED_CARD_BASE_CLASS =
  "my-1 flex w-full max-w-lg flex-col gap-1 rounded-lg border-2 border-l-[6px] border-w-ink bg-w-card px-3 py-2 text-left no-underline shadow-[0_2px_0_rgb(var(--w-ink))]";
export const EMBED_CARD_CLASS = `${EMBED_CARD_BASE_CLASS} transition-[transform,translate,scale,rotate,background-color] duration-100 hover:bg-w-field active:translate-y-px`;

export function plainReportExcerpt(text: string): string {
  return text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/^#+\s.*$/gm, " ")
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, t: string, a?: string) => a ?? t)
    .replace(/[*`>|#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function ReportEmbedContent({
  title,
  excerpt,
  folder,
  time,
  onOpen,
}: {
  title: string;
  excerpt: string;
  folder?: string | null;
  time: string;
  onOpen?: () => void;
}) {
  const content = (
    <>
      <span className="flex min-w-0 items-center gap-1.5 text-w-xs font-semibold text-w-muted">
        <span className="shrink-0"><FileText size={12} weight="bold" /></span>
        <span className="min-w-0 truncate">{["Page", folder, time].filter(Boolean).join(" · ")}</span>
      </span>
      <span className="line-clamp-3 text-w-sm leading-snug text-w-text motion-safe:animate-w-fade">
        <span className="block font-semibold">{title}</span>
        <span className="block text-w-text2">{plainReportExcerpt(excerpt)}</span>
      </span>
    </>
  );

  if (!onOpen) return <div className={EMBED_CARD_BASE_CLASS}>{content}</div>;
  return (
    <button
      type="button"
      className={EMBED_CARD_CLASS}
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
    >
      {content}
    </button>
  );
}
