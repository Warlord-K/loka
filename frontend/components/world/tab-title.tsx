"use client";

import { createContext, useContext, useLayoutEffect } from "react";

export const TabTitleContext = createContext<((title: string) => void) | null>(null);

export function useTabTitle(title: string | null | undefined) {
  const report = useContext(TabTitleContext);
  useLayoutEffect(() => {
    if (!report || title === undefined) return;
    report(title ?? "");
  }, [report, title]);
}
