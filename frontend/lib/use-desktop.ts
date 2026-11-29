"use client";

import { useSyncExternalStore } from "react";
import { isDesktopApp } from "./desktop";

const subscribe = () => () => {};

export function useDesktopApp(): boolean {
  return useSyncExternalStore(subscribe, isDesktopApp, () => false);
}
