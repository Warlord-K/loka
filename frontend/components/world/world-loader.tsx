"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { WorldSplash } from "./world-splash";
import { SignedOut, StartupError } from "./world-error";
import { AUTH_LOST_EVENT } from "@/lib/world";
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
  const [unreachable, setUnreachable] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  useEffect(() => {
    (window as unknown as { __worldTheme?: () => void }).__worldTheme?.();
    let checking = false;
    const recheck = () => {
      if (checking) return;
      checking = true;
      void fetch("/api/world/me", { cache: "no-store" })
        .then((response) => response.status === 401 && setSignedOut(true))
        .catch(() => {})
        .finally(() => {
          checking = false;
        });
    };
    window.addEventListener(AUTH_LOST_EVENT, recheck);
    return () => window.removeEventListener(AUTH_LOST_EVENT, recheck);
  }, []);
  const client = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  useEffect(() => {
    if (!client || requestStarted.current) return;
    requestStarted.current = true;
    const request = fetch("/api/world/me", { cache: "no-store" })
      .then((response) => {
        if (response.ok) return response.json() as Promise<Me>;
        if (response.status === 401) setSignedOut(true);
        else if (response.status >= 500) setUnreachable(true);
        return null;
      })
      .catch(() => {
        setUnreachable(true);
        return null;
      });
    setBootstrap({ me: request, world: request.then(startWorldSnapshot) });
    void loadWorldGame();
  }, [client]);
  if (signedOut) return <SignedOut />;
  if (unreachable) return <StartupError />;
  if (!client || !bootstrap) return <WorldSplash />;
  return <WorldGame initialMe={bootstrap.me} initialWorld={bootstrap.world} />;
}
