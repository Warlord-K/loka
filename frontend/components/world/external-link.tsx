"use client";

import type { AnchorHTMLAttributes, MouseEvent } from "react";
import { isDesktopApp } from "@/lib/desktop";
import { openBrowser } from "./in-app-browser";

export function openExternalLink(e: MouseEvent<HTMLAnchorElement>, href: string | undefined) {
  if (!href || !/^https?:\/\//i.test(href) || !isDesktopApp() || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  openBrowser(href);
}

export function ExternalLink({ href, onClick, title, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a
      {...rest}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => {
        onClick?.(e);
        if (!e.defaultPrevented) openExternalLink(e, href);
      }}
      title={title ?? (isDesktopApp() ? "Opens in the Loka browser. Cmd-click for your default browser" : undefined)}
    />
  );
}
