import type { Transition } from "framer-motion";

export const EASE_SMOOTH = [0.22, 1, 0.36, 1] as const;
export const EASE_SNAP = [0.23, 1, 0.32, 1] as const;

const OPEN: Transition = { type: "spring", bounce: 0, visualDuration: 0.26 };
const CLOSE: Transition = { duration: 0.2, ease: EASE_SMOOTH };

const DIALOG_MOTION = {
  initial: { opacity: 0, transform: "translateY(10px) scale(0.97)" },
  animate: { opacity: 1, transform: "translateY(0px) scale(1)", transition: { ...OPEN, opacity: { duration: 0.14, ease: "linear" } } },
  exit: { opacity: 0, transform: "translateY(6px) scale(0.975)", transition: { ...CLOSE, opacity: { duration: 0.16, ease: EASE_SMOOTH } } },
};
const SHEET_EASE = [0.32, 0.72, 0, 1] as const;
export const SHEET_MOTION = {
  initial: { opacity: 1, transform: "translateY(100%) scale(1)" },
  animate: { opacity: 1, transform: "translateY(0%) scale(1)", transition: { duration: 0.36, ease: SHEET_EASE } },
  exit: { opacity: 1, transform: "translateY(100%) scale(1)", transition: { duration: 0.24, ease: EASE_SMOOTH } },
};

export function isPhone(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches;
}

export const MODAL_MOTION = Object.defineProperties({} as typeof DIALOG_MOTION, {
  initial: { enumerable: true, get: () => (isPhone() ? SHEET_MOTION : DIALOG_MOTION).initial },
  animate: { enumerable: true, get: () => (isPhone() ? SHEET_MOTION : DIALOG_MOTION).animate },
  exit: { enumerable: true, get: () => (isPhone() ? SHEET_MOTION : DIALOG_MOTION).exit },
});

export const VIEW_MOTION = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: { duration: 0.16, ease: EASE_SMOOTH } },
  exit: { opacity: 0, transition: CLOSE },
};

export const REVEAL_MOTION = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: { duration: 0.18, ease: EASE_SMOOTH } },
  exit: { opacity: 0, transition: { duration: 0.1, ease: EASE_SNAP } },
};

export function scrimMotion(blur = 2) {
  const off = { opacity: 0, backdropFilter: "blur(0px)" };
  const on = { opacity: 1, backdropFilter: `blur(${blur}px)` };
  return {
    initial: off,
    animate: { ...on, transition: OPEN },
    exit: { ...off, transition: CLOSE },
  };
}

export const SCRIM_MOTION = scrimMotion(2);

export const SPRING_SNAPPY: Transition = { type: "spring", stiffness: 420, damping: 34, mass: 0.9 };

export const NOTICE_MOTION = {
  initial: { opacity: 0, y: -16, scale: 0.94 },
  animate: { opacity: 1, y: 0, scale: 1, transition: { ...SPRING_SNAPPY, opacity: { duration: 0.18 } } },
  exit: { opacity: 0, y: -8, scale: 0.97, transition: { duration: 0.14, ease: EASE_SNAP } },
  transition: { layout: SPRING_SNAPPY },
};

const DRAWER: Transition = { type: "spring", bounce: 0, visualDuration: 0.36 };
const DRAWER_OUT: Transition = { duration: 0.26 };

export const SIDE_PANE_MOTION = {
  initial: { opacity: 1 },
  animate: { opacity: 1 },
  exit: { opacity: 1, transition: DRAWER_OUT },
};

export const SIDE_CONTENT_MOTION = {
  initial: { opacity: 0, transform: "translateX(48px)" },
  animate: { opacity: 1, transform: "translateX(0px)", transition: { ...DRAWER, opacity: { duration: 0.18 } } },
  exit: { opacity: 0, transform: "translateX(64px)", transition: { duration: 0.26, ease: EASE_SMOOTH, opacity: { duration: 0.2, ease: EASE_SMOOTH } } },
};

export const SWAP_MOTION = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: { duration: 0.2, ease: EASE_SMOOTH } },
  exit: { opacity: 0, transition: { duration: 0.12, ease: EASE_SMOOTH } },
};

const POP_IN: Transition = { type: "spring", bounce: 0, visualDuration: 0.16, opacity: { duration: 0.1, ease: "linear" } };

export const POPOVER_MOTION = {
  initial: { opacity: 0, transform: "translateY(-4px) scale(0.96)" },
  animate: { opacity: 1, transform: "translateY(0px) scale(1)", transition: POP_IN },
  exit: { opacity: 0, transform: "translateY(-2px) scale(0.98)", transition: { duration: 0.14, ease: EASE_SMOOTH } },
};

export const POPOVER_LAYOUT_MOTION = {
  initial: { opacity: 0, scale: 0.96, y: -4 },
  animate: { opacity: 1, scale: 1, y: 0, transition: POP_IN },
  exit: { opacity: 0, scale: 0.98, transition: { duration: 0.14, ease: EASE_SMOOTH } },
};

export const CARD_LAYOUT: Transition = { layout: { type: "spring", bounce: 0, visualDuration: 0.3 } };

export const SIDE_OVERLAY_MOTION = {
  initial: { transform: "translateX(100%)" },
  animate: { transform: "translateX(0%)", transition: { type: "spring", bounce: 0, visualDuration: 0.34 } },
  exit: { transform: "translateX(100%)", transition: { type: "spring", bounce: 0, visualDuration: 0.26 } },
} as const;
