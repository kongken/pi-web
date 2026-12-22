"use client";

import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { parseStreamingJson } from "@earendil-works/pi-ai/utils/json-parse";
import { scrollParent } from "@/hooks/useSkipOffscreenRows";
import { useStreamingSelector } from "@/hooks/useStreamingSelector";
import type { StreamingState, StreamingStore } from "@/lib/streaming-message";
import type { ToolCallContent, ToolResultMessage } from "@/lib/types";
import type { WebCardTool } from "@/lib/web-card-shell";
import { loadWebCardModule, WebCardFrame } from "./WebCardFrame";
import { WebCardContext } from "./web-card-context";

// An inline web card: a row of the transcript, open and outside Process details, from the
// call's first arguments on. A frame that moves in the DOM loads again and loses what was typed
// in it, so this row is the one place its frame lives: ChatWindow keeps it under one key, in one
// parent, while the reply streams, once it is stored, when the turn folds and after a re-read.

/** Arguments still streaming reach the card at most this often. */
const PARTIAL_ARGS_INTERVAL_MS = 80;
/**
 * One message at a time, and never faster than this. A click counts as the person's for about
 * 5 s in Chrome (`cardWasJustUsed()`): with a shorter wait, one click let a card send several.
 */
export const CARD_MESSAGE_INTERVAL_MS = 5000;
/** A card this near the screen (a share of the scroller's height) loads its frame. */
const LOAD_MARGIN = "100% 0px";
/**
 * What a card not loaded yet holds open, until its real height is known: about a chart's. Much
 * less, and a long chat's cards all fit the band above and load at once.
 */
const UNLOADED_HEIGHT = 400;
/** A card's last height by call, so its row keeps its place when the chat mounts again. */
const lastHeights = new Map<string, number>();

export const InlineCardRow = memo(function InlineCardRow({ toolCallId, toolName, store, block, result, onHeight }: {
  toolCallId: string;
  toolName: string;
  store: StreamingStore;
  /** The stored call; none while its message still streams. */
  block?: ToolCallContent;
  result?: ToolResultMessage;
  /** The row changed height: follow the tail, unless the person is using this card; keep the prompt anchored. */
  onHeight: (inUse: boolean) => void;
}) {
  const context = useContext(WebCardContext);
  const select = useCallback((state: StreamingState) => streamingCall(state, toolCallId), [toolCallId]);
  const live = useStreamingSelector(store, select);
  // The stream ends a render before or after the stored message lands: keep the last one shown.
  const lastRef = useRef<ToolCallContent | null>(null);
  const call = block ?? live ?? lastRef.current;
  lastRef.current = call;

  const streaming = context?.cards.get(toolName)?.streaming === true;
  // Only a finished call: until its result, the extension has not accepted what the card shows.
  const interactive = context?.cards.get(toolName)?.interactive === true && result !== undefined;
  const partial = call?.rawInput !== undefined;
  const rawInput = useLatestEvery(call?.rawInput, PARTIAL_ARGS_INTERVAL_MS);
  const input = call?.input;
  const args = useMemo(() => partial ? parseStreamingJson(rawInput) : input, [input, partial, rawInput]);
  const status: WebCardTool["status"] = result ? (result.isError ? "error" : "done") : "running";
  const tool = useMemo<WebCardTool>(() => ({
    toolCallId,
    name: toolName,
    args,
    status,
    ...(partial ? { partial: true as const } : {}),
    ...(result ? { result: { content: result.content, details: result.details } } : {}),
  }), [args, partial, result, status, toolCallId, toolName]);

  const [failed, setFailed] = useState(false);
  const onFailed = useCallback(() => setFailed(true), []);
  const sessionId = context?.sessionId;
  const cwd = context?.cwd;
  const loadModule = useCallback(
    () => loadWebCardModule({ session: sessionId ?? "", cwd: cwd ?? "", tool: toolName }),
    [cwd, sessionId, toolName],
  );
  const send = context?.send;
  // The ref drops what the card posts in the same tick; the state tells the card, whose `send()`
  // then returns false.
  const [cooling, setCooling] = useState(false);
  const coolingRef = useRef(false);
  const onCallMessage = useMemo(() => interactive && send && !cooling ? (message: unknown) => {
    if (coolingRef.current) return;
    coolingRef.current = true;
    setCooling(true);
    const release = () => {
      coolingRef.current = false;
      setCooling(false);
    };
    void Promise.all([send(toolCallId, message), new Promise((resolve) => setTimeout(resolve, CARD_MESSAGE_INTERVAL_MS))]).then(release, release);
  } : undefined, [cooling, interactive, send, toolCallId]);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const keepHeight = useCallback((height: number) => {
    lastHeights.set(toolCallId, height);
    onHeight(rowRef.current?.contains(document.activeElement) ?? false);
  }, [onHeight, toolCallId]);

  // Every frame runs the whole module, so a long chat loads only the cards near the screen. One
  // that streams or waits loads at once, and a loaded card stays: its frame holds what was typed.
  const waiting = context?.waits.has(toolCallId) === true;
  const atOnce = block === undefined || waiting;
  const [loaded, setLoaded] = useState(atOnce);
  if (atOnce && !loaded) setLoaded(true);
  const heldRef = useRef(!atOnce);
  const shown = context !== null && call !== null && !failed && result?.isError !== true && (!partial || streaming);
  useEffect(() => {
    const row = rowRef.current;
    if (loaded || !shown || !row) return;
    if (typeof IntersectionObserver === "undefined") {
      setLoaded(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setLoaded(true);
    }, { root: scrollParent(row), rootMargin: LOAD_MARGIN });
    observer.observe(row);
    return () => observer.disconnect();
  }, [loaded, shown]);
  // The row itself is new height, before its card reports any: the cards' list comes after the
  // messages, and a reader at the tail stays there.
  useLayoutEffect(() => {
    if (shown) onHeight(false);
  }, [onHeight, shown]);
  const heldHeight = lastHeights.get(toolCallId) ?? (heldRef.current ? UNLOADED_HEIGHT : 0);

  // A refused program goes back to the model as an error: its card would only show it broken.
  if (!context || !shown) return null;
  if (!loaded) return <div ref={rowRef} data-inline-card={toolCallId} data-unloaded="" style={{ height: heldHeight, marginBottom: 16 }} />;
  return (
    <div ref={rowRef} data-inline-card={toolCallId} style={{ marginBottom: 16 }}>
      <WebCardFrame
        title={toolName}
        loadModule={loadModule}
        tool={tool}
        requestId={context.waits.get(toolCallId) ?? null}
        inline
        initialHeight={heldHeight}
        onAnswer={context.answer}
        onCallMessage={onCallMessage}
        onHeight={keepHeight}
        onFallBack={context.fallBack}
        onFailed={onFailed}
      />
    </div>
  );
});

function streamingCall(state: StreamingState, toolCallId: string): ToolCallContent | null {
  for (const block of state.streamingMessage?.content ?? []) {
    if (block?.type === "toolCall" && block.toolCallId === toolCallId) return block;
  }
  return null;
}

/** `value`, at most one change per `interval`; the last one always lands. */
function useLatestEvery<T>(value: T, interval: number): T {
  const [shown, setShown] = useState(value);
  const latestRef = useRef(value);
  latestRef.current = value;
  const timerRef = useRef<number | null>(null);
  useEffect(() => {
    if (value === shown || timerRef.current !== null) return;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setShown(latestRef.current);
    }, interval);
  }, [interval, shown, value]);
  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);
  return shown;
}
