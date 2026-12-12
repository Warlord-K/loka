"use client";

import { memo } from "react";
import { ArrowsIn, ArrowsOut, GearSix, House, MapPin, Scroll, SidebarSimple, X } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { cn } from "@/lib/utils";
import { AppHeader, AppRail, PHONE_HIDE, SHELL_LEFT, SHELL_TOP, TalkButton } from "../app-rail";
import { DesktopStatusButton } from "../desktop-devices";
import { areaName, districtOf } from "../districts";
import { BellButton, ProfileMenu } from "../hud";
import { Keycap } from "../keycap";
import { openWorldLink, WorldLinkButton } from "../message-links";
import { Minimap } from "../minimap";
import { AppTabBar } from "../mobile-shell";
import { BOTTOM_TOAST_MOTION, POPOVER_MOTION } from "../motion";
import { MusicDock } from "../music-ui";
import { LokaMark } from "../loka-mark";
import { BAR_CHIP, BAR_ICON, BTN_SECONDARY, HUD_GROUP, PIXEL } from "../styles";
import { TOAST_CARD, TOAST_INNER, TOAST_TILE } from "../toast-kit";
import { TopSearch } from "../top-search";
import { HEARTH } from "../world";
import { HUD_FADE } from "./types";
import { useWorldChromeSlice, useWorldDataSlice, useWorldEngineSlice, useWorldNavSlice } from "./world-shell-provider";

export const ShellChrome = memo(function ShellChrome() {
  const data = useWorldDataSlice();
  const nav = useWorldNavSlice();
  const engine = useWorldEngineSlice();
  const { talkSlot, railSlots, railActive, homeFront, bare, chromeHidden } = useWorldChromeSlice();
  const { me, canRead, canWrite, notes, controlPlane, record } = data;
  const stopExploring = () => {
    engine.setImmersive(false);
    engine.engineRef.current?.rest();
    engine.setStarted(false);
  };

  const exitButton = (
    <button
      type="button"
      onClick={stopExploring}
      aria-label="Stop exploring"
      title="Stop exploring"
      className={cn(BAR_CHIP, "flex h-8 shrink-0 items-center gap-1.5 px-2.5 text-w-sm font-semibold text-w-text")}
    >
      <ArrowsIn size={16} weight="bold" />
      Exit
    </button>
  );

  const orgPill = (
    <span className="flex h-9 items-center gap-2 px-1 text-w-strong">
      <LokaMark className="h-6 w-6 shrink-0" />
      <span className={cn(PIXEL, "text-w-lg leading-none")}>Loka</span>
    </span>
  );

  const bellButton = <BellButton unread={notes.unread} open={nav.notesOpen} onClick={nav.openNotes} />;
  const profileMenu = <ProfileMenu me={me} progress={record} onAction={nav.profileAction} popAvatar={engine.onboardingRevealing} />;

  return (
    <>
      <div aria-hidden className="fixed inset-0 bg-w-paper">
        <div className="absolute inset-0 bg-w-sand/50" />
      </div>
      <div className="pointer-events-none fixed inset-0 z-20 text-w-text *:pointer-events-auto">
        <AppHeader hidden={chromeHidden} floating={bare} boot={engine.shellBoot} org={orgPill} search={<TopSearch onSearch={nav.openPalette} />}>
          <AnimatePresence initial={false}>{bare && <motion.div key="exit-explore" {...POPOVER_MOTION} className="origin-right">{exitButton}</motion.div>}</AnimatePresence>
          {nav.worldLink?.kind === "place" && nav.linkedPlaceName && (
            <div className={cn(HUD_GROUP, "h-8")} role="group" aria-label={`Linked place ${nav.linkedPlaceName}`}>
              <button type="button" onClick={() => openWorldLink("place", nav.worldLink!.id)} className="flex max-w-48 items-center gap-1.5 px-2 text-w-sm font-semibold hover:bg-w-field">
                <MapPin size={14} weight="fill" />
                <span className="truncate">{nav.linkedPlaceName}</span>
              </button>
              <WorldLinkButton kind="place" id={nav.worldLink.id} label={nav.linkedPlaceName} className="grid w-8 place-items-center rounded-none p-0 hover:bg-w-field" />
              <button type="button" aria-label={`Close ${nav.linkedPlaceName} link`} onClick={nav.clearWorldLink} className="grid w-8 place-items-center hover:bg-w-field">
                <X size={13} weight="bold" />
              </button>
            </div>
          )}
          <div className={cn("flex items-center gap-1.5", PHONE_HIDE)}>
            {talkSlot && <TalkButton slot={talkSlot} />}
            {canWrite && <DesktopStatusButton key={me?.id ?? "guest"} controlPlane={controlPlane} onOpen={nav.openDevices} />}
            <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-w-line" />
          </div>
          {bellButton}
          <button type="button" onClick={() => nav.profileAction("settings")} aria-label="Settings" title="Settings (Y)" className={cn(BAR_ICON, PHONE_HIDE)}>
            <GearSix size={17} weight="bold" />
          </button>
          {profileMenu}
        </AppHeader>
        {canRead && (
          <AppRail
            slots={railSlots}
            hidden={chromeHidden}
            floating={bare}
            boot={engine.shellBoot}
            active={nav.windowOpen || nav.benchOver ? railActive : null}
            home={canWrite ? homeFront : !nav.windowOpen && !nav.benchOver}
            homeLabel={canWrite ? "Home" : "Loka"}
            homeIcon={canWrite ? House : undefined}
            onHome={canWrite ? () => nav.openHome(homeFront) : () => nav.shellHome(true)}
          />
        )}
        {canRead && (
          <AppTabBar
            slots={railSlots}
            active={nav.windowOpen || nav.benchOver ? railActive : null}
            home={canWrite ? homeFront : !nav.windowOpen && !nav.benchOver}
            homeLabel={canWrite ? "Home" : "Loka"}
            homeIcon={canWrite ? House : undefined}
            onHome={canWrite ? () => nav.openHome(homeFront) : () => nav.shellHome(false)}
            hidden={chromeHidden}
            extra={[{ key: "settings", label: "Settings", icon: GearSix, active: nav.windowKey === "you", onClick: () => nav.profileAction("settings") }]}
          />
        )}
      </div>
    </>
  );
});

export const ShellStageHud = memo(function ShellStageHud() {
  const data = useWorldDataSlice();
  const nav = useWorldNavSlice();
  const engine = useWorldEngineSlice();
  const { bare, hudHide } = useWorldChromeSlice();
  const { me, notes, regionId, regionDetail, feed } = data;
  const { started, pinned, setPinned, setImmersive, touch, focus, focusAgent, scene, sceneRoom, engineRef } = engine;

  const stopExploring = () => {
    setImmersive(false);
    engineRef.current?.rest();
    engine.setStarted(false);
  };

  const exitButton = (
    <button
      type="button"
      onClick={stopExploring}
      aria-label="Stop exploring"
      title="Stop exploring"
      className={cn(BAR_CHIP, "flex h-8 shrink-0 items-center gap-1.5 px-2.5 text-w-sm font-semibold text-w-text")}
    >
      <ArrowsIn size={16} weight="bold" />
      Exit
    </button>
  );

  const bellButton = <BellButton unread={notes.unread} open={nav.notesOpen} onClick={nav.openNotes} />;

  return (
    <>
      {started && !nav.windowOpen && (
        <div
          style={{ transform: bare && pinned ? `translate(${SHELL_LEFT}, ${SHELL_TOP})` : "translate(0px, 0px)" }}
          className={cn("absolute left-3 top-3 z-30 flex items-center gap-1.5 transition-[transform,opacity] duration-180 ease-w-out motion-reduce:transition-none", hudHide)}
        >
          <button
            type="button"
            onClick={() => (bare ? setPinned((v) => !v) : setImmersive(true))}
            aria-pressed={bare ? pinned : undefined}
            aria-label={!bare ? "Explore full screen" : pinned ? "Hide the sidebar and top bar" : "Show the sidebar and top bar"}
            title={!bare ? "Explore full screen (Cmd \\)" : pinned ? "Hide menu (Cmd \\)" : "Show menu (Cmd \\)"}
            className={cn(BAR_CHIP, "flex h-8 items-center gap-1.5 px-2.5 text-w-sm font-semibold text-w-text")}
          >
            <span className="grid">
              <ArrowsOut size={16} weight="bold" className={cn("col-start-1 row-start-1 transition-opacity duration-150", bare ? "opacity-0" : "opacity-100")} />
              <SidebarSimple size={16} weight={pinned ? "fill" : "bold"} className={cn("col-start-1 row-start-1 transition-opacity duration-150", bare ? "opacity-100" : "opacity-0")} />
            </span>
            <span className="grid">
              {(["Full screen", "Menu", "Hide menu"] as const).map((label) => (
                <span key={label} className={cn("col-start-1 row-start-1 transition-opacity duration-150", label === (!bare ? "Full screen" : pinned ? "Hide menu" : "Menu") ? "opacity-100" : "opacity-0")}>
                  {label}
                </span>
              ))}
            </span>
          </button>
          <AnimatePresence initial={false}>
            {!(bare && pinned) && (
              <motion.div key="explore-exit" {...POPOVER_MOTION} className="flex origin-left items-center gap-1.5">
                {exitButton}
              </motion.div>
            )}
          </AnimatePresence>
          <AnimatePresence initial={false}>
            {bare && !pinned && (
              <motion.div key="bare-tools" {...POPOVER_MOTION} className="flex origin-left items-center gap-1.5">
                {bellButton}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}

      {started && (
        <div aria-hidden={nav.overlay || undefined} className={cn("pointer-events-none absolute inset-x-0 flex p-3 sm:p-4", HUD_FADE, hudHide, touch && focus ? "bottom-24 justify-center sm:bottom-28" : "bottom-0 justify-start")}>
          {touch && focus ? (
            <button
              type="button"
              onClick={() => focus && engineRef.current?.interact(focus)}
              className={cn(PIXEL, "pointer-events-auto animate-w-rise rounded-lg border border-w-line2 bg-w-paper px-6 py-3 text-w-lg shadow-[0_8px_24px_-18px_rgb(var(--w-ink)/0.45)] transition-transform duration-150 active:scale-[0.98] motion-reduce:animate-none")}
            >
              {focusAgent ? `Talk to ${focusAgent.name}` : engineRef.current?.labelOf(focus) ?? "Take a look"}
            </button>
          ) : scene ? null : touch ? (
            <p className={cn(PIXEL, "rounded-lg bg-w-scrim/70 px-3 py-1.5 text-w-xs text-w-onscrim/85")}>Tap to walk. Tap someone to talk.</p>
          ) : (
            <p style={{ transform: bare && pinned ? `translateX(${SHELL_LEFT})` : "translateX(0px)" }} className="hidden items-center gap-3 rounded-md bg-w-scrim/78 px-2.5 py-1.5 text-w-xs text-w-onscrim/85 transition-transform duration-180 ease-w-out motion-reduce:transition-none xl:flex">
              <span className="flex items-center gap-1.5">
                <span className="flex gap-0.5">
                  {["W", "A", "S", "D"].map((k) => (
                    <Keycap key={k} tone="scrim" size="sm">
                      {k}
                    </Keycap>
                  ))}
                </span>
                walk
              </span>
              <span className="flex items-center gap-1.5">
                <Keycap tone="scrim" size="sm">E</Keycap>
                talk
              </span>
              <span className="flex items-center gap-1.5">
                <Keycap tone="scrim" size="sm">?</Keycap>
                shortcuts
              </span>
            </p>
          )}
        </div>
      )}

      <div className="pointer-events-none absolute right-3 top-3 z-40 flex flex-col items-end gap-2">
        <MusicDock open={nav.musicOpen && engine.inside} meId={me?.id ?? null} onClose={() => nav.setMusicOpen(false)} />
        {nav.mapShown && started && !scene && (
          <div aria-hidden={nav.overlay || undefined} className={cn(HUD_FADE, hudHide)}>
            <Minimap
              engine={engineRef}
              area={regionId === HEARTH || districtOf(regionId) ? areaName(regionId) : regionDetail?.region.name ?? "Loka"}
              open={nav.mapOpen}
              onToggle={() => nav.setMapOpen((o) => !o)}
              onTravel={nav.openTravelFromMap}
            />
          </div>
        )}
      </div>

      {started && scene && (
        <div aria-hidden={nav.overlay || undefined} className={cn("pointer-events-none absolute inset-x-0 top-3 z-20 flex justify-center px-3", HUD_FADE, hudHide)}>
          <div className="pointer-events-auto flex items-center gap-2 rounded-lg border-2 border-w-ink bg-w-paper/95 py-1 pl-3 pr-1 text-w-sm shadow-[0_3px_0_rgb(var(--w-ink))]">
            <span className={cn(PIXEL, "max-w-48 truncate")}>{sceneRoom?.spec.title ?? scene.title}</span>
            {!touch && <span className="hidden text-w-muted sm:inline">Esc or the door to leave</span>}
            <button type="button" onClick={() => engineRef.current?.leaveRoom()} className={BTN_SECONDARY}>
              Leave
            </button>
          </div>
        </div>
      )}

      <ul
        aria-hidden={nav.overlay || undefined}
        style={{ transform: bare && pinned ? `translateX(${SHELL_LEFT})` : "translateX(0px)" }}
        className={cn("pointer-events-none fixed bottom-[max(3rem,calc(2.75rem+env(safe-area-inset-bottom)))] left-[max(0.75rem,env(safe-area-inset-left))] z-20 flex max-w-[calc(100vw-1.5rem)] flex-col items-start gap-2 transition-transform duration-180 ease-w-out motion-reduce:transition-none sm:absolute sm:bottom-12 sm:left-3", HUD_FADE, hudHide)}
      >
        <AnimatePresence mode="popLayout" initial={false}>
          {feed.map((f) => (
            <motion.li key={f.id} layout="position" {...BOTTOM_TOAST_MOTION} className={cn(TOAST_CARD, "w-auto max-w-full")}>
              <div className={cn(TOAST_INNER, "flex items-center gap-2.5 p-2 pr-3 text-w-sm font-medium text-w-strong")}>
                <span aria-hidden className={cn(TOAST_TILE, "bg-w-lemon text-w-warn")}>
                  <Scroll size={15} weight="duotone" />
                </span>
                <span className="min-w-0 wrap-break-word">{f.text}</span>
                {f.count > 1 && <span className="shrink-0 whitespace-nowrap rounded-md bg-w-sand px-1.5 py-0.5 text-w-2xs font-semibold tabular-nums text-w-warn">x{f.count}</span>}
              </div>
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
    </>
  );
});
