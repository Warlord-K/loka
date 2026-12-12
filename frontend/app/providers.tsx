'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { TooltipLayer } from '@/components/tooltip-layer';
import { UpdateCard } from '@/components/world/update-card';
import { SheetDragLayer } from '@/components/world/mobile-shell';
import { installScrollReveal } from '@/lib/scroll-reveal';

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            gcTime: 10 * 60_000,
            refetchOnWindowFocus: false,
            retry: 1,
          },
        },
      })
  );

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const active = document.activeElement;
      if (!(active instanceof HTMLElement)) return;
      const isField = active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable;
      if (!isField) return;
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (active.contains(target)) return;
      const el = target instanceof Element ? target : target.parentElement;
      if (el?.closest('input, textarea, select, [contenteditable="true"], [role="listbox"], [role="menu"], [data-radix-popper-content-wrapper], [data-composer-bar]')) {
        const activeShell = active.closest('[data-composer-shell]');
        const targetShell = el.closest('[data-composer-shell]');
        if (activeShell && activeShell === targetShell) return;
        if (el.closest('[data-radix-popper-content-wrapper], [role="listbox"], [role="menu"]')) return;
        if (el.closest('input, textarea, select, [contenteditable="true"]')) return;
      }
      if (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA') {
        const label = active.closest('label');
        const id = active.getAttribute('id');
        if (label && label.contains(target)) return;
        if (id && el?.closest(`label[for="${CSS.escape(id)}"]`)) return;
      }
      active.blur();
      if (active.isContentEditable) {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && sel.anchorNode && active.contains(sel.anchorNode)) {
          sel.removeAllRanges();
        }
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    const stopScrollReveal = installScrollReveal();
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      stopScrollReveal();
    };
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      {children}
      <TooltipLayer />
      <SheetDragLayer />
      <UpdateCard />
    </QueryClientProvider>
  );
}
