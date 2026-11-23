"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { WorldSplash } from "./world-splash";
import type { Me } from "./hud";
import { startWorldSnapshot, type WorldStartupSnapshot } from "@/lib/world-startup";

const loadWorldGame = () => import("./world-game");

const WorldGame = dynamic(loadWorldGame, {
  ssr: false,
  loading: () => <WorldSplash />,
});

export function WorldLoader() {
  const requestStarted = useRef(false);
  const [bootstrap, setBootstrap] = useState<{ me: Promise<Me | null>; world: Promise<WorldStartupSnapshot | null> } | null>(null);
  const client = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const eligible = client;
  useEffect(() => {
    if (!eligible || requestStarted.current) return;
    requestStarted.current = true;
    const request = fetch("/api/world/me", { cache: "no-store" })
      .then((response) => (response.ok ? (response.json() as Promise<Me>) : null))
      .catch(() => null);
    setBootstrap({ me: request, world: request.then(startWorldSnapshot) });
    void loadWorldGame();
  }, [eligible]);
  if (!client) return <WorldSplash />;
  if (!bootstrap) return <WorldSplash />;
  return <WorldGame initialMe={bootstrap.me} initialWorld={bootstrap.world} />;
}
