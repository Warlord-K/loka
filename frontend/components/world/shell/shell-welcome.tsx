"use client";

import { memo } from "react";
import { ArrowRight, BellSimple, Scroll, SignOut, UsersThree } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { cn } from "@/lib/utils";
import { PlayerAvatar } from "../channel-ui";
import { Keycap } from "../keycap";
import { EASE_SMOOTH } from "../motion";
import { OnboardingFlow } from "../onboarding-flow";
import { BTN_PRIMARY, BTN_SECONDARY, FOCUS, INPUT, PANEL, PIXEL } from "../styles";
import { HUD_FADE } from "./types";
import { useWorldChromeSlice, useWorldDataSlice, useWorldEngineSlice, useWorldNavSlice, useWorldWelcomeSlice } from "./world-shell-provider";

export const ShellWelcome = memo(function ShellWelcome() {
  const data = useWorldDataSlice();
  const nav = useWorldNavSlice();
  const engine = useWorldEngineSlice();
  const { desktopApp, hudHide } = useWorldChromeSlice();
  const {
    returning,
    callMe,
    setCallMe,
    naming,
    nameProblem,
    setNameProblem,
    startNamed,
    openWelcomeMain,
    welcomeMain,
    assistantLook,
    onboardingStarted,
    playerPortrait,
  } = useWorldWelcomeSlice();

  const { me, agents, allAgents, notes, refreshSnapshot, reloadMe, rename } = data;
  return (
    <AnimatePresence>
      {engine.onboardingActive ? (
        <OnboardingFlow
          key="onboarding"
          me={me!}
          assistantLook={assistantLook}
          desktop={desktopApp}
          agentName={(id) => (id ? allAgents.find((a) => a.id === id)?.name ?? null : null)}
          onRename={rename}
          onStarted={() => {
            onboardingStarted.current = true;
            void refreshSnapshot();
          }}
          onReveal={() => {
            engine.setOnboardingRevealing(true);
            engine.onboardingSyncRef.current = Promise.all([refreshSnapshot(), reloadMe()]);
          }}
          onPrepare={(agentId, skipped) => {
            engine.onboardingFinishing.current = true;
            if (!skipped && agentId) nav.openAgent(agentId);
            else nav.openHomeDefault();
          }}
          onStageIn={() => engine.setOnboardingStageIn(true)}
          onFinish={(agentId, skipped) => {
            engine.onboardingFinishing.current = true;
            engine.setOnboardingStageIn(true);
            const pending = engine.onboardingSyncRef.current ?? Promise.all([refreshSnapshot(), reloadMe()]);
            engine.onboardingSyncRef.current = null;
            void pending.then(async ([list]) => {
              const agent = agentId ? list?.find((item) => item.id === agentId) : undefined;
              if (agent && !skipped && !nav.windowOpen) await nav.navigate({ kind: "agent", id: agent.id, agent });
              engine.setOnboardingDone(true);
              engine.setOnboardingRevealing(false);
              engine.enterLoka();
              window.setTimeout(() => {
                engine.onboardingFinishing.current = false;
              }, 100);
            });
          }}
        />
      ) : (
        !engine.started && (
          <motion.div
            key="welcome"
            initial={false}
            exit={{ opacity: 0, transition: { duration: 0.25, ease: EASE_SMOOTH } }}
            aria-hidden={nav.overlay || undefined}
            className={cn(HUD_FADE, hudHide, "absolute inset-0 z-10 flex items-center justify-center bg-w-scrim/35 p-4 max-md:p-3 sm:p-8")}
          >
            <motion.section
              aria-labelledby="welcome-title"
              initial={{ opacity: 0, y: 16, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1, transition: { type: "spring", bounce: 0, visualDuration: 0.4, delay: 0.15 } }}
              exit={{ opacity: 0, y: 8, scale: 0.985, transition: { duration: 0.16, ease: EASE_SMOOTH } }}
              className={cn(PANEL, "@container w-full max-w-xl overflow-hidden")}
            >
              <div className="p-4 max-sm:@md:p-5 sm:p-6">
                <div className="flex items-center gap-3.5">
                  <span className="shrink-0 rounded-lg border-2 border-w-ink bg-w-aqua p-0.5 shadow-[0_2px_0_rgb(var(--w-ink))]">
                    <PlayerAvatar userId={me?.id} name={me?.name ?? me?.email} portrait={playerPortrait} size="2.5rem" tall />
                  </span>
                  <div className="min-w-0">
                    <h1 id="welcome-title" className={cn(PIXEL, "text-balance text-w-xl leading-tight text-w-strong")}>
                      {(() => {
                        const first = me?.name ? me.name.split(" ")[0] : "";
                        if (!returning || me?.onboarding) return first ? `Welcome to Loka, ${first}` : "Welcome to Loka";
                        const hour = new Date().getHours();
                        const part = hour < 5 ? "evening" : hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
                        return first ? `Good ${part}, ${first}` : `Good ${part}`;
                      })()}
                    </h1>
                    <p className="mt-1 text-pretty text-w-sm leading-snug text-w-text2">
                      {me?.onboarding
                        ? "Your AI teammates live here. Give them a task and they write the code, open the pull request and tell you how it went."
                        : !agents.length
                          ? "Nobody lives here yet. Summon your main agent and ask it to bring in a few agents."
                          : agents.some((a) => a.jobs?.length)
                            ? "Your agents are hard at work. Step outside to catch up with them."
                            : "Everyone is home. Step outside and say hi."}
                    </p>
                  </div>
                </div>
                {!me?.onboarding && agents.length > 0 && (
                  <div className="mt-5 grid grid-cols-3 gap-2">
                    {([
                      { icon: UsersThree, value: agents.length, label: agents.length === 1 ? "agent" : "agents", warm: false, onClick: undefined },
                      { icon: Scroll, value: agents.filter((a) => a.jobs?.length).length, label: "on tasks", warm: false, onClick: undefined },
                      { icon: BellSimple, value: notes.unread, label: "need you", warm: notes.unread > 0, onClick: notes.unread > 0 ? nav.openNotes : undefined },
                    ] as const).map((stat) => {
                      const body = (
                        <>
                          <stat.icon size={16} weight="duotone" className={cn("shrink-0", stat.warm ? "text-w-warn" : "text-w-muted")} />
                          <span className="min-w-0">
                            <span className={cn(PIXEL, "block text-w-lg leading-none tabular-nums text-w-strong")}>{stat.value}</span>
                            <span className="mt-1 block whitespace-nowrap text-w-2xs leading-none text-w-muted @md:truncate">{stat.label}</span>
                          </span>
                        </>
                      );
                      const tile = cn(
                        "flex min-w-0 flex-col items-start gap-2 rounded-lg border-2 px-3 py-2.5 text-left @md:flex-row @md:items-center @md:gap-2.5",
                        stat.warm ? "border-w-warn/45 bg-w-lemon/60" : "border-w-line bg-w-field/70",
                      );
                      return stat.onClick ? (
                        <button key={stat.label} type="button" onClick={stat.onClick} className={cn(tile, "transition-colors duration-150 hover:bg-w-lemon", FOCUS, "focus-visible:ring-offset-0")}>
                          {body}
                        </button>
                      ) : (
                        <div key={stat.label} className={tile}>
                          {body}
                        </div>
                      );
                    })}
                  </div>
                )}
                {engine.touch ? (
                  <p className="mt-4 text-w-xs text-w-muted">Tap to walk. Tap someone to talk.</p>
                ) : (
                  <ul className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 text-w-xs text-w-muted" aria-label="Controls">
                    <li className="flex items-center gap-1.5">
                      <span className="flex gap-1">
                        <Keycap size="sm">⌘</Keycap>
                        <Keycap size="sm">K</Keycap>
                      </span>
                      <span>open anything</span>
                    </li>
                    <li className="flex items-center gap-1.5">
                      <span className="flex gap-1">
                        {["W", "A", "S", "D"].map((k) => (
                          <Keycap key={k} size="sm">
                            {k}
                          </Keycap>
                        ))}
                      </span>
                      <span>walk</span>
                    </li>
                    <li className="flex items-center gap-1.5">
                      <Keycap size="sm">Shift</Keycap>
                      <span>run</span>
                    </li>
                    <li className="flex items-center gap-1.5">
                      <Keycap size="sm">E</Keycap>
                      <span>talk</span>
                    </li>
                    <li className="flex items-center gap-1.5">
                      <Keycap size="sm">?</Keycap>
                      <span>all shortcuts</span>
                    </li>
                  </ul>
                )}
                {me && !me.name && (
                  <form onSubmit={(e) => void startNamed(e)} className="mt-5">
                    <label htmlFor="call-me" className="block text-w-sm font-semibold text-w-strong">
                      What should your agents call you?
                    </label>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <input
                        id="call-me"
                        autoFocus
                        value={callMe}
                        maxLength={40}
                        onChange={(e) => {
                          setCallMe(e.target.value);
                          setNameProblem(null);
                        }}
                        placeholder="Your name"
                        className={cn(INPUT, "h-10 py-0")}
                      />
                      <button type="submit" disabled={!callMe.trim() || naming} className={BTN_PRIMARY}>
                        Continue
                        <ArrowRight size={15} weight="bold" />
                      </button>
                    </div>
                    {nameProblem && (
                      <p role="alert" className="mt-2 text-w-sm text-w-danger">
                        {nameProblem}
                      </p>
                    )}
                  </form>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-3 border-t-2 border-w-line bg-w-sand/40 px-4 py-3 max-sm:@md:px-5 sm:px-6">
                <span className="flex-1" />
                {!(me && !me.name) && (
                  <>
                    <button type="button" onClick={engine.begin} className="ml-auto shrink-0 px-1 text-w-xs font-medium text-w-text2 underline decoration-w-text2/30 underline-offset-4 transition-[color,text-decoration-color] duration-150 hover:text-w-strong hover:decoration-w-strong">
                      Explore the town
                    </button>
                    <div className="flex w-full items-center gap-2 @lg:w-auto">
                      <button type="button" onClick={() => engine.enterLoka(nav.openPalette)} className={cn(BTN_SECONDARY, "flex-1 justify-center @lg:flex-none")}>
                        Search
                        {!engine.touch && (
                          <span className="flex gap-0.5">
                            <Keycap size="sm">⌘</Keycap>
                            <Keycap size="sm">K</Keycap>
                          </span>
                        )}
                      </button>
                      <button type="button" onClick={openWelcomeMain} autoFocus={!engine.touch} className={cn(BTN_PRIMARY, "min-w-0 flex-[1.4] justify-center @lg:flex-none")}>
                        <span className="truncate">{welcomeMain ? `Open ${welcomeMain.name}` : "Open Loka"}</span>
                        <ArrowRight size={15} weight="bold" />
                      </button>
                    </div>
                  </>
                )}
              </div>
            </motion.section>
          </motion.div>
        )
      )}
    </AnimatePresence>
  );
});
