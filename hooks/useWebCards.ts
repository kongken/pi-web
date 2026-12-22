"use client";

import { useEffect, useState } from "react";
import type { WebCardDisplay } from "@/lib/web-plugins";

/** Tool name → how its card shows. */
export type WebCards = ReadonlyMap<string, WebCardDisplay>;
export const NO_CARDS: WebCards = new Map();

/**
 * The tool names with a web card in this session (ADR 0008, `GET /api/web-plugins`). Asked
 * again when `revision` moves: the event stream reconnected, so the runtime may be new. Null
 * until the first answer for this session: inline cards may still be missing from the rows.
 */
export function useWebCards(sessionId: string | undefined, cwd: string | undefined, revision: number): WebCards | null {
  const [cards, setCards] = useState<{ key: string; signature: string; names: WebCards } | null>(null);
  const key = sessionId && cwd ? `${sessionId}\u0000${cwd}` : null;
  useEffect(() => {
    if (!sessionId || !cwd) return;
    const requestKey = `${sessionId}\u0000${cwd}`;
    const controller = new AbortController();
    const params = new URLSearchParams({ session: sessionId, cwd });
    fetch(`/api/web-plugins?${params}`, { cache: "no-store", signal: controller.signal })
      .then((response) => response.ok ? response.json() as Promise<{ cards?: unknown; display?: Record<string, WebCardDisplay> }> : { cards: [] })
      .then((body) => {
        const names = Array.isArray(body.cards) ? body.cards.filter((name): name is string => typeof name === "string") : [];
        const next = names.map((name): [string, WebCardDisplay] => [name, ("display" in body && body.display?.[name]) || {}]);
        const signature = JSON.stringify(next);
        setCards((previous) => previous?.key === requestKey && previous.signature === signature
          ? previous
          : { key: requestKey, signature, names: new Map(next) });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setCards((previous) => previous?.key === requestKey ? previous : { key: requestKey, signature: "", names: NO_CARDS });
      });
    return () => controller.abort();
  }, [cwd, revision, sessionId]);
  if (key === null) return NO_CARDS;
  return cards?.key === key ? cards.names : null;
}
