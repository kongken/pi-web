"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import {
  parseWebCardFrameMessage,
  WEB_CARD_INLINE_MAX_HEIGHT,
  WEB_CARD_MAX_HEIGHT,
  WEB_CARD_READY_TIMEOUT_MS,
  WEB_CARD_THEME_VARIABLES,
  webCardShellHtml,
  type WebCardHostMessage,
  type WebCardSnapshot,
} from "@/lib/web-card-shell";

// One web plugin's card (ADR 0008). The module runs in a sandboxed `srcDoc` frame; the page
// fetches it (same origin, with the web password's cookie) and hands it over as text. A card
// that fails, or does not start in time, reports it once, and a request it was to answer goes
// back to the extension's own panel.

const moduleRequests = new Map<string, Promise<string>>();

/** `GET /api/web-plugins` with these params: one card's module, shared by the cards that mount at once. */
export function loadWebCardModule(params: Record<string, string>): Promise<string> {
  const search = new URLSearchParams(params);
  const key = search.toString();
  let request = moduleRequests.get(key);
  if (!request) {
    request = fetch(`/api/web-plugins?${search}`, { cache: "no-store" }).then(async (response) => {
      if (!response.ok) throw new Error(`Card module: HTTP ${response.status}`);
      return response.text();
    });
    // A failed or edited module is fetched again by the next card that mounts.
    request.then(() => setTimeout(() => moduleRequests.delete(key), 2000), () => moduleRequests.delete(key));
    moduleRequests.set(key, request);
  }
  return request;
}

function readTheme(): { theme: Record<string, string>; colorScheme: "light" | "dark" } {
  const style = getComputedStyle(document.documentElement);
  const theme: Record<string, string> = {};
  for (const name of WEB_CARD_THEME_VARIABLES) {
    const value = style.getPropertyValue(name).trim();
    if (value) theme[name] = value;
  }
  const colorScheme = style.colorScheme.includes("dark") ? "dark" : "light";
  return { theme, colorScheme };
}

function useAppTheme() {
  const [theme, setTheme] = useState(readTheme);
  useEffect(() => {
    const refresh = () => setTheme((previous) => {
      const next = readTheme();
      return JSON.stringify(next) === JSON.stringify(previous) ? previous : next;
    });
    const observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", refresh);
    return () => {
      observer.disconnect();
      media.removeEventListener("change", refresh);
    };
  }, []);
  return theme;
}

/**
 * Whether the person is using this card right now. A module can post anything, so the page asks
 * the browser: a click in a frame activates its ancestors too (for about 5 s in Chrome) and
 * focuses the frame, and the frame can do neither itself. A browser without `userActivation`
 * (Safari before 16.4) leaves only the focus.
 */
function cardWasJustUsed(frame: HTMLIFrameElement | null): boolean {
  return frame !== null && document.activeElement === frame && (navigator.userActivation?.isActive ?? true);
}

/** The shell's own padding: what a card measures before it has drawn anything. */
const EMPTY_CARD_HEIGHT = 16;
/** A card that is ready but draws nothing gives up its held height after this. */
const HOLD_HEIGHT_MS = 500;

export function WebCardFrame({ title, loadModule, tool, props, requestId, fill = false, inline = false, initialHeight = 0, onAnswer, onMessage, onCallMessage, onHeight, onFallBack, onFailed }: {
  /** The frame's accessible name: the tool's or the command card's. */
  title: string;
  /** Fetches the module; a new function loads it again. */
  loadModule: () => Promise<string>;
  tool?: WebCardSnapshot["tool"];
  props?: unknown;
  /** The open request this card answers, or null. */
  requestId: string | null;
  /** Fill the container's height (a tab) instead of growing with the card. */
  fill?: boolean;
  /** An inline card: its own row, as tall as its content. */
  inline?: boolean;
  /** Its height when it was last shown, held until it draws. */
  initialHeight?: number;
  /** What the card sends while nothing waits; without it, that is dropped. */
  onCallMessage?: (message: unknown) => void;
  onHeight?: (height: number) => void;
  onAnswer: (requestId: string, value: unknown) => void;
  onMessage?: (requestId: string, message: unknown) => void;
  onFallBack: (requestId: string) => void;
  /** The card could not run: its host shows what it would without it. */
  onFailed: () => void;
}) {
  const { locale } = useI18n();
  const appTheme = useAppTheme();
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [height, setHeight] = useState(initialHeight);
  const [frameLoaded, setFrameLoaded] = useState(false);
  // A module is ready before a React card commits its first render. Dropping the held height for
  // those frames moved everything below, and the clamped scroll read as the person scrolling up.
  const [holding, setHolding] = useState(initialHeight > 0);
  if (holding && ready && height > EMPTY_CARD_HEIGHT) setHolding(false);
  useEffect(() => {
    if (!holding || !ready) return;
    const timer = window.setTimeout(() => setHolding(false), HOLD_HEIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [holding, ready]);
  const failedRef = useRef(false);
  const initSentRef = useRef(false);
  const shell = useMemo(() => webCardShellHtml({ fill }), [fill]);

  const snapshot: WebCardSnapshot = useMemo(() => ({
    ...(tool ? { tool } : {}),
    ...(props !== undefined ? { props } : {}),
    theme: appTheme.theme,
    colorScheme: appTheme.colorScheme,
    locale,
    waiting: requestId !== null,
    ...(onCallMessage ? { interactive: true as const } : {}),
  }), [tool, props, appTheme, locale, requestId, onCallMessage]);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const requestIdRef = useRef(requestId);
  requestIdRef.current = requestId;

  const fail = useCallback((reason: string) => {
    if (failedRef.current) return;
    failedRef.current = true;
    console.warn(`[pi-web] web card ${title} failed: ${reason}`);
    if (requestIdRef.current) onFallBack(requestIdRef.current);
    onFailed();
  }, [onFailed, onFallBack, title]);

  useEffect(() => {
    let cancelled = false;
    loadModule().then(
      (text) => { if (!cancelled) setCode(text); },
      (error: unknown) => { if (!cancelled) fail(error instanceof Error ? error.message : String(error)); },
    );
    return () => { cancelled = true; };
  }, [fail, loadModule]);

  const post = useCallback((message: WebCardHostMessage) => {
    frameRef.current?.contentWindow?.postMessage(message, "*");
  }, []);

  // The frame's load and the module's arrival can come in either order; a message posted
  // before the shell loaded would reach the frame's blank first document and be lost.
  useEffect(() => {
    if (code === null || !frameLoaded || initSentRef.current) return;
    initSentRef.current = true;
    post({ type: "pi-web-card:init", code, card: snapshotRef.current });
  }, [code, frameLoaded, post]);

  useEffect(() => {
    // From when the card is handed over: a busy page may take a while to load the frame itself.
    if (ready || code === null || !frameLoaded) return;
    const timer = window.setTimeout(() => fail("did not start in time"), WEB_CARD_READY_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [code, fail, frameLoaded, ready]);

  useEffect(() => {
    const onFrameMessage = (event: MessageEvent) => {
      if (!frameRef.current || event.source !== frameRef.current.contentWindow) return;
      const message = parseWebCardFrameMessage(event.data);
      if (!message) return;
      switch (message.type) {
        case "pi-web-card:ready":
          setReady(true);
          break;
        case "pi-web-card:error":
          fail(message.message);
          break;
        case "pi-web-card:resize":
          setHeight(Math.min(message.height, inline ? WEB_CARD_INLINE_MAX_HEIGHT : WEB_CARD_MAX_HEIGHT));
          break;
        case "pi-web-card:answer": {
          const id = requestIdRef.current;
          if (id) onAnswer(id, message.cancelled ? undefined : message.value);
          break;
        }
        case "pi-web-card:message": {
          const id = requestIdRef.current;
          if (id) onMessage?.(id, message.message);
          else if (onCallMessage && cardWasJustUsed(frameRef.current)) onCallMessage(message.message);
          break;
        }
      }
    };
    window.addEventListener("message", onFrameMessage);
    return () => window.removeEventListener("message", onFrameMessage);
  }, [fail, inline, onAnswer, onMessage, onCallMessage]);

  // After the frame took its height, so a follow of the tail reads the new one.
  useEffect(() => {
    if (ready && !holding) onHeight?.(height);
  }, [height, holding, onHeight, ready]);

  useEffect(() => {
    if (ready) post({ type: "pi-web-card:update", card: snapshot });
  }, [post, ready, snapshot]);

  // A card that waits on the person takes the keyboard, as the extension's panel would.
  useEffect(() => {
    if (ready && requestId) frameRef.current?.focus();
  }, [ready, requestId]);

  return (
    <iframe
      ref={frameRef}
      title={title}
      srcDoc={shell}
      sandbox="allow-scripts"
      onLoad={() => setFrameLoaded(true)}
      data-web-card={title}
      style={{
        display: "block",
        width: "100%",
        height: ready && !holding ? (fill ? "100%" : height) : initialHeight,
        border: "none",
        background: "transparent",
        colorScheme: appTheme.colorScheme,
      }}
    />
  );
}
