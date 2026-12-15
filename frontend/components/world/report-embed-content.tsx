import { ArrowUpRight, FileText } from "@phosphor-icons/react";

export const EMBED_CARD_BASE_CLASS =
  "group/embed my-1 flex w-full max-w-[min(100%,32rem)] flex-col gap-1 rounded-lg border border-w-line2 bg-w-card/95 px-3.5 py-2.5 text-left no-underline shadow-[0_1px_0_rgb(var(--w-line2)/0.75)]";
export const EMBED_CARD_CLASS = `${EMBED_CARD_BASE_CLASS} transition-[border-color,background-color,box-shadow,transform,translate] duration-150 ease-w-out hover:border-w-ink/60 hover:bg-w-card hover:shadow-[0_2px_0_rgb(var(--w-ink)/0.25)] active:translate-y-px active:shadow-none motion-reduce:transition-colors motion-reduce:translate-none`;
export const EMBED_ARROW_CLASS =
  "shrink-0 text-w-faint transition-colors duration-150 ease-w-out group-hover/embed:text-w-strong";

function flatten(text: string): string {
  return text
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, t: string, a?: string) => a ?? t)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]*([-*+]|\d+[.)])[ \t]+(\[[ xX]\][ \t]+)?/gm, "")
    .replace(/[*`>#~]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function plainReportExcerpt(text: string): string {
  const body = text.replace(/```[\s\S]*?(```|$)/g, " ").replace(/^#+\s.*$/gm, " ");
  const lines = body.split("\n");
  const prose = flatten(lines.filter((line) => !line.trim().startsWith("|")).join("\n"));
  if (prose) return prose;
  const cells = lines
    .filter((line) => line.trim().startsWith("|") && !/^[\s|:-]+$/.test(line))
    .slice(1)
    .map((line) => line.split("|").map((cell) => flatten(cell)).filter(Boolean).join(", "));
  return cells.join(" · ");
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
      <span className="flex w-full min-w-0 items-center gap-1.5 text-w-xs font-medium text-w-muted">
        <span className="shrink-0 text-w-text2"><FileText size={12} weight="bold" /></span>
        <span className="min-w-0 flex-1 truncate">{["Page", folder, time].filter(Boolean).join(" · ")}</span>
        {onOpen && (
          <ArrowUpRight
            size={12}
            weight="bold"
            aria-hidden
            className={EMBED_ARROW_CLASS}
          />
        )}
      </span>
      <span className="line-clamp-3 text-w-sm leading-snug text-w-text motion-safe:animate-w-fade">
        <span className="block font-semibold text-w-strong">{title}</span>
        <span className="block text-w-xs text-w-text2">{plainReportExcerpt(excerpt)}</span>
      </span>
    </>
  );

  if (!onOpen) return <div className={`${EMBED_CARD_BASE_CLASS} bg-w-paper/95!`}>{content}</div>;
  return (
    <button
      type="button"
      className={`${EMBED_CARD_CLASS} bg-w-paper/95!`}
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
    >
      {content}
    </button>
  );
}
