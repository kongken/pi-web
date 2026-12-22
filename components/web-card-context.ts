"use client";

import { createContext, useContext } from "react";
import type { WebCards } from "@/hooks/useWebCards";

/**
 * What a chat's tool cards need to draw a web plugin (ADR 0008): which tools have a card in
 * this session, which calls wait on one, and how a card answers or gives up.
 */
export type WebCardContextValue = {
  sessionId: string;
  cwd: string;
  /** The tools with a card in this session, and how each shows. */
  cards: WebCards;
  /** Claimed custom requests the cards answer: tool call id → request id. */
  waits: ReadonlyMap<string, string>;
  answer: (requestId: string, value: unknown) => void;
  /** An inline card's message while nothing waits; resolves once it was taken or refused. */
  send: (toolCallId: string, message: unknown) => Promise<void>;
  /** The card could not take the request: show the extension's panel instead. */
  fallBack: (requestId: string) => void;
};

export const WebCardContext = createContext<WebCardContextValue | null>(null);

export type WebCardForCall = {
  sessionId: string;
  cwd: string;
  /** The open request this call's card answers, if any. */
  requestId: string | null;
  answer: (requestId: string, value: unknown) => void;
  fallBack: (requestId: string) => void;
};

export function useWebCardForCall(toolName: string, toolCallId: string): WebCardForCall | null {
  const context = useContext(WebCardContext);
  // An inline card is a row of the transcript (InlineCardRow), not this tool card's body.
  if (!context || !context.cards.has(toolName) || context.cards.get(toolName)?.inline) return null;
  return {
    sessionId: context.sessionId,
    cwd: context.cwd,
    requestId: context.waits.get(toolCallId) ?? null,
    answer: context.answer,
    fallBack: context.fallBack,
  };
}
