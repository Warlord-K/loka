"use client";

import { useEffect, useState } from "react";
import { MotionConfig } from "motion/react";
import { installRefusalBackoff } from "@/lib/refusals";
import { installTextScaleKeys } from "@/lib/text-scale";
import { cn } from "@/lib/utils";
import type { WorldStartupSnapshot } from "@/lib/world-startup";
import type { Me } from "./hud";
import { LiveQuestsProvider } from "./live-quests";
import { PIXEL } from "./styles";
import { WorldSplash } from "./world-splash";
import { stageInset } from "./shell/helpers";
import { ShellChrome, ShellStageHud } from "./shell/shell-chrome";
import { ShellGlobalOverlays, ShellOverlays } from "./shell/shell-overlays";
import { ShellWelcome } from "./shell/shell-welcome";
import { SurfaceHost } from "./shell/surface-host";
import { useWorldChromeSlice, useWorldDataSlice, useWorldEngineSlice, WorldShellProvider } from "./shell/world-shell-provider";

type Gate = { checked: boolean; me: Me | null };

export default function WorldGame({
  initialMe,
  initialWorld,
}: {
  initialMe?: Promise<Me | null>;
  initialWorld?: Promise<WorldStartupSnapshot | null>;
}) {
  const [gate, setGate] = useState<Gate>({ checked: false, me: null });
  useEffect(() => installTextScaleKeys(), []);
  useEffect(() => {
    installRefusalBackoff();
    let live = true;
    (initialMe ?? fetch("/api/world/me", { cache: "no-store" }).then((r) => (r.ok ? (r.json() as Promise<Me>) : null)))
      .catch(() => null)
      .then((me) => {
        if (live) setGate({ checked: true, me });
      });
    return () => {
      live = false;
    };
  }, [initialMe]);
  if (!gate.checked) return <WorldSplash />;
  return <LokaGame initialMe={gate.me} initialWorld={initialWorld} />;
}

function LokaGame({
  initialMe,
  initialWorld,
}: {
  initialMe: Me | null;
  initialWorld?: Promise<WorldStartupSnapshot | null>;
}) {
  return (
    <WorldShellProvider initialMe={initialMe} initialWorld={initialWorld}>
      <LokaShellView />
    </WorldShellProvider>
  );
}

function LokaShellView() {
  const { me, canRead } = useWorldDataSlice();
  const engine = useWorldEngineSlice();
  const { stageFull, questIdentity } = useWorldChromeSlice();

  return (
    <MotionConfig reducedMotion="user">
      <LiveQuestsProvider identity={questIdentity}>
        <>
          <ShellChrome />
          <div
            ref={engine.rootRef}
            style={stageInset(stageFull, canRead)}
            className={cn(
              "fixed inset-0 overflow-clip bg-[#17361f] text-w-text select-none",
              stageFull
                ? "z-10 rounded-none"
                : canRead
                  ? "z-30 rounded-tl-2xl [clip-path:inset(0_round_1rem_0_0_0)] max-lg:rounded-none max-lg:[clip-path:none] [html[data-pane-resizing]_&]:[clip-path:none]"
                  : "z-30 border-t-2 border-w-line",
            )}
          >
            {!stageFull && canRead && (
              <div aria-hidden className="pointer-events-none absolute inset-0 z-90 rounded-tl-2xl border-l-2 border-t-2 border-w-line max-lg:rounded-none max-lg:border-t-0 max-md:border-l-0" />
            )}
            <canvas
              ref={engine.canvasRef}
              tabIndex={0}
              aria-label="Loka, where your agents live and work. Open Chat or the task board to reach everyone without walking."
              className={cn(PIXEL, "absolute inset-0 h-full w-full touch-none outline-hidden")}
            />
            <ShellStageHud />
            <ShellWelcome />
            <SurfaceHost />
            <ShellOverlays />
          </div>
          <ShellGlobalOverlays />
        </>
      </LiveQuestsProvider>
    </MotionConfig>
  );
}
