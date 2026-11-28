export type FocusGuardSnapshot = {
  isConnected: boolean;
  hasRects: boolean;
  targetContainsActive: boolean;
  isBodyOrCanvas: boolean;
  sameCompanionPane: boolean;
  differentCompanionPane: boolean;
  inOverlay: boolean;
  inFormControl: boolean;
};

export function shouldAutoFocusComposer(snapshot: FocusGuardSnapshot): boolean {
  if (!snapshot.isConnected || !snapshot.hasRects) return false;
  if (snapshot.targetContainsActive) return true;
  if (snapshot.differentCompanionPane) return false;
  if (snapshot.inOverlay) return false;
  if (snapshot.isBodyOrCanvas) return true;
  if (snapshot.inFormControl) return false;
  return true;
}

export function canAutoFocusComposer(target: HTMLElement | null): boolean {
  if (!target || !target.isConnected || target.getClientRects().length === 0) return false;
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement)) return true;
  if (target.contains(focused)) return true;
  const targetPane = target.closest("[data-companion-pane]");
  const focusedPane = focused.closest("[data-companion-pane]");
  const differentCompanionPane = Boolean(focusedPane && (!targetPane || focusedPane !== targetPane));
  const sameCompanionPane = Boolean(focusedPane && targetPane && focusedPane === targetPane);
  const overlay = focused.closest("[cmdk-root], [role='menu'], [role='listbox'], [role='dialog'][aria-modal='true'], [data-radix-popper-content-wrapper]");
  const inOverlay = Boolean(overlay && !overlay.contains(target));
  const tag = focused.tagName;
  const role = focused.getAttribute("role");
  const inFormControl =
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    focused.isContentEditable ||
    role === "textbox" ||
    role === "combobox" ||
    role === "searchbox";
  return shouldAutoFocusComposer({
    isConnected: true,
    hasRects: true,
    targetContainsActive: false,
    isBodyOrCanvas: focused === document.body || tag === "CANVAS",
    sameCompanionPane,
    differentCompanionPane,
    inOverlay,
    inFormControl,
  });
}
