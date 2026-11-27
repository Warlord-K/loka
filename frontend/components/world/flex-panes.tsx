"use client";

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useReducedMotion } from "framer-motion";
import { cn } from "@/lib/utils";

export type FlexPane = { key: string; grow: number; className?: string; before?: ReactNode; node: ReactNode };

const CLOSE_MS = 320;

function GrowIn({ grow, fresh, className, children }: { grow: number; fresh: boolean; className?: string; children: ReactNode }) {
  const reduce = useReducedMotion();
  const [ready, setReady] = useState(() => !fresh || Boolean(reduce));
  useEffect(() => {
    if (ready) return;
    let second = 0;
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(() => setReady(true));
    });
    return () => {
      window.cancelAnimationFrame(first);
      window.cancelAnimationFrame(second);
    };
  }, [ready]);
  return (
    <div style={{ flexGrow: ready ? grow : 0.0001, flexBasis: 0 }} className={cn("transition-[flex-grow,opacity] duration-300 ease-w-drawer motion-reduce:transition-none", !ready && "opacity-0", className)}>
      {children}
    </div>
  );
}

function Leaving({ grow, className, onGone }: { grow: number; className?: string; onGone: () => void }) {
  const [shrunk, setShrunk] = useState(false);
  const gone = useRef(onGone);
  gone.current = onGone;
  useEffect(() => {
    let second = 0;
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(() => setShrunk(true));
    });
    const timer = window.setTimeout(() => gone.current(), CLOSE_MS + 40);
    return () => {
      window.cancelAnimationFrame(first);
      window.cancelAnimationFrame(second);
      window.clearTimeout(timer);
    };
  }, []);
  return <div aria-hidden style={{ flexGrow: shrunk ? 0.0001 : grow, flexBasis: 0 }} className={cn("min-h-0 min-w-0 bg-w-sand/40 transition-[flex-grow,opacity] duration-300 ease-w-drawer", shrunk && "opacity-0", className)} />;
}

export function FlexPanes({ panes, className }: { panes: FlexPane[]; className?: string }) {
  const reduce = useReducedMotion();
  const previous = useRef<FlexPane[]>(panes);
  const seen = useRef(new Set(panes.map((pane) => pane.key)));
  const [leaving, setLeaving] = useState<{ key: string; grow: number; className?: string; at: number }[]>([]);
  useLayoutEffect(() => {
    const now = new Set(panes.map((pane) => pane.key));
    const gone = previous.current.flatMap((pane, at) => (now.has(pane.key) ? [] : [{ key: pane.key, grow: pane.grow, className: pane.className, at }]));
    previous.current = panes;
    if (!gone.length || reduce || panes.length === 0) return;
    setLeaving((current) => [...current.filter((ghost) => !now.has(ghost.key) && !gone.some((g) => g.key === ghost.key)), ...gone]);
  }, [panes, reduce]);
  useEffect(() => {
    for (const pane of panes) seen.current.add(pane.key);
  }, [panes]);
  const rows: ReactNode[] = [];
  const ghosts = leaving.filter((ghost) => !panes.some((pane) => pane.key === ghost.key));
  const drop = (key: string) => setLeaving((current) => current.filter((ghost) => ghost.key !== key));
  panes.forEach((pane, index) => {
    for (const ghost of ghosts.filter((g) => g.at === index)) rows.push(<Leaving key={`gone:${ghost.key}`} grow={ghost.grow} className={ghost.className} onGone={() => drop(ghost.key)} />);
    const fresh = !seen.current.has(pane.key);
    rows.push(
      <Fragment key={pane.key}>
        {pane.before}
        <GrowIn grow={pane.grow} fresh={fresh} className={pane.className}>
          {pane.node}
        </GrowIn>
      </Fragment>,
    );
  });
  for (const ghost of ghosts.filter((g) => g.at >= panes.length)) rows.push(<Leaving key={`gone:${ghost.key}`} grow={ghost.grow} className={ghost.className} onGone={() => drop(ghost.key)} />);
  return <div className={className}>{rows}</div>;
}
