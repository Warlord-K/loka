"use client";

import "./globals.css";
import { WorldError } from "@/components/world/world-error";

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body>
        <WorldError error={error} reset={reset} />
      </body>
    </html>
  );
}
