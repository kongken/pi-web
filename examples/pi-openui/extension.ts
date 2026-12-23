// pi-openui: the agent writes OpenUI Lang (https://www.openui.com) and Pi Web draws it with
// OpenUI's own components in a web card (ADR 0008). The pi CLI loads the same file and shows
// each program in words; the `pi-web/v1` messages are the only part that knows about Pi Web.

import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { type Answer, describeAnswer, readAnswer } from "./answer";
import { check, loadLang, outline, type Program } from "./lang";
import { AskInTerminal, PanelInTerminal } from "./terminal";

const CARD = "./dist/card.mjs";
const ASK = "ask_openui";
const RENDER = "render_openui";
const REFERENCE = "openui_reference";

export const DECLINED = "The user closed the form without answering. Stop and wait for them; do not ask again or guess.";
export const NOT_SHOWN = "The form was not shown: this session has no interactive UI. Ask in words instead.";

type AskDetails = { answer: Answer | null };
type RenderDetails = { ui: string };

const Parameters = Type.Object({
  // First, so Pi Web heads the tool card with it and not with the program.
  title: Type.String({ description: "What it is, in a few words, in the user's language" }),
  ui: Type.String({ description: "An OpenUI Lang program: `root = Stack([...])` first, then one statement per line" }),
});

const heading = (tool: string, title: string | undefined, theme: Theme) =>
  new Text(`${theme.fg("toolTitle", theme.bold(tool))}${title ? ` ${theme.fg("accent", title)}` : ""}`, 0, 0);

async function read(source: string, asks: boolean): Promise<Program> {
  const result = check(await loadLang(), source, asks);
  if (result.ok) return result.program;
  throw new Error(`The program was not shown. Fix these and send it again whole:\n- ${result.problems.join("\n- ")}\nSignatures: ${REFERENCE}.`);
}

export default function openui(pi: ExtensionAPI) {
  /** What the panel shows: the last program render_openui drew on this branch. */
  let panel: { ui: string; lines: string[] } | null = null;
  /** The open panel's redraw, or null while it is closed. */
  let redraw: (() => void) | null = null;

  pi.registerTool({
    name: REFERENCE,
    label: "OpenUI reference",
    description: `The OpenUI Lang syntax and component signatures that ${ASK} and ${RENDER} take.`,
    parameters: Type.Object({}),
    async execute() {
      return { content: [{ type: "text", text: (await loadLang()).reference }], details: undefined };
    },
    renderResult: (_result, _options, theme) => new Text(theme.fg("dim", "Reference read"), 0, 0),
  });

  pi.registerTool({
    name: ASK,
    label: "Ask with a form",
    description:
      "Show the user a form written in OpenUI Lang and wait for the button they press. Returns the button's message and every "
      + "field's value. Use it when you need several related inputs at once, or a choice that is easier to make beside a table "
      + "or chart. It needs at least one Button.",
    promptSnippet: "Ask the user with an interactive form (inputs, choices, tables, charts) and wait for the answer",
    promptGuidelines: [
      `Before the first ${ASK} or ${RENDER} call in a session, call ${REFERENCE}; never guess a component's signature.`,
      `Write ${ASK}'s and ${RENDER}'s texts in the user's language, and never ask for passwords or other secrets in a form.`,
    ],
    parameters: Parameters,
    // It waits for a person: a codemode script's nested call would have no card to answer in.
    exposure: "model-only",
    async execute(toolCallId, params, _signal, _onUpdate, ctx) {
      const program = await read(params.ui, true);
      const result = (text: string, answer: Answer | null) => ({ content: [{ type: "text" as const, text }], details: { answer } satisfies AskDetails });
      if (!ctx.hasUI || ctx.mode !== "tui") return result(NOT_SHOWN, null);
      const value = await ctx.ui.custom<unknown>(
        (tui, theme, _keybindings, done) => {
          // Pi Web: this request is answered by the card. Sent before the factory's first await.
          pi.events.emit("pi-web/v1/claim-ui", { toolCallId });
          return new AskInTerminal(tui, theme, outline(program.root), program.buttons, done);
        },
        { blocked: { kind: "question", message: "Waiting for your answer" } },
      );
      const answer = readAnswer(value);
      if (answer?.terminal && program.fields.length === 0) delete answer.terminal;
      return answer ? result(describeAnswer(answer), answer) : result(DECLINED, null);
    },
    renderCall: (args, theme) => heading(ASK, args.title, theme),
    renderResult: (result, _options, theme) => {
      const answer = (result.details as AskDetails | undefined)?.answer;
      return new Text(answer ? answer.message : theme.fg("warning", "Not answered"), 0, 0);
    },
  });

  pi.registerTool({
    name: RENDER,
    label: "Draw with OpenUI",
    description:
      "Draw charts, tables and dashboards written in OpenUI Lang in the chat, without waiting. A button pressed there, now or "
      + "later, comes back as the user's next message.",
    promptSnippet: "Draw a chart, table or dashboard for the user",
    promptGuidelines: [
      `After ${RENDER}, say in a sentence or two, in the user's language, what it shows; do not repeat its data.`,
      `Each ${RENDER} call adds a card and changes none, so work out totals and averages before the call.`,
      "OpenUI has no arrows: write a flowchart or another diagram as a mermaid code block in the reply instead.",
    ],
    parameters: Parameters,
    exposure: "model-only",
    async execute(_toolCallId, params) {
      const program = await read(params.ui, false);
      panel = { ui: params.ui, lines: outline(program.root) };
      redraw?.();
      const where = redraw ? "Shown to the user in the chat and in the open OpenUI panel." : "Shown to the user in the chat.";
      return { content: [{ type: "text", text: where }], details: { ui: params.ui } satisfies RenderDetails };
    },
    renderCall: (args, theme) => heading(RENDER, args.title, theme),
    renderResult: (result, _options, theme) =>
      new Text(panel && (result.details as RenderDetails | undefined)?.ui === panel.ui ? panel.lines.join("\n") : theme.fg("dim", "Drawn"), 0, 0),
  });

  pi.registerCommand("openui", {
    description: "Open the panel that shows what the agent draws with OpenUI; words after it are sent to the agent",
    handler: async (args, ctx) => {
      const request = args.trim();
      const ask = () => {
        if (request) pi.sendUserMessage(request, { deliverAs: "followUp" });
      };
      if (ctx.mode !== "tui") {
        ctx.ui.notify("The OpenUI panel needs an interactive session.", "warning");
        return;
      }
      if (redraw) {
        if (request) ask();
        else ctx.ui.notify("The OpenUI panel is already open.", "info");
        return;
      }
      try {
        const closed = ctx.ui.custom<void>((tui, theme, _keybindings, done) => {
          redraw = () => tui.requestRender();
          pi.events.emit("pi-web/v1/claim-ui", {
            entry: CARD,
            placement: "panel",
            props: () => ({ ui: panel?.ui ?? "" }),
            onMessage: (message: unknown) => {
              const answer = readAnswer((message as { event?: unknown } | null)?.event);
              if (answer) pi.sendUserMessage(describeAnswer(answer, "From the OpenUI panel"), { deliverAs: "followUp" });
            },
          });
          return new PanelInTerminal(theme, () => panel?.lines ?? [], () => done());
        });
        ask();
        await closed;
      } finally {
        redraw = null;
      }
    },
  });

  // The panel follows the session: what this branch drew last, also after a reload or a jump.
  const restore = async (ctx: ExtensionContext) => {
    let ui: string | undefined;
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "message" || entry.message.role !== "toolResult") continue;
      if (entry.message.toolName !== RENDER || entry.message.isError) continue;
      const details = entry.message.details as RenderDetails | undefined;
      if (typeof details?.ui === "string") ui = details.ui;
    }
    panel = null;
    if (ui !== undefined) {
      const result = check(await loadLang(), ui, false);
      if (result.ok) panel = { ui, lines: outline(result.program.root) };
    }
    redraw?.();
  };
  pi.on("session_tree", (_event, ctx) => restore(ctx));
  pi.on("session_start", async (_event, ctx) => {
    // Pi Web turns a command's status into a button; the terminal shows the label.
    if (ctx.hasUI && ctx.mode === "tui") ctx.ui.setStatus("command:/openui", "OpenUI");
    await restore(ctx);
  });

  // In the transcript itself, drawn while the program is written. A Pi Web without inline cards
  // reads `tool` and `entry` alone and folds the card under its call.
  pi.events.emit("pi-web/v1/tool-card", { tool: ASK, entry: CARD, display: "inline", streaming: true });
  pi.events.emit("pi-web/v1/tool-card", {
    tool: RENDER,
    entry: CARD,
    display: "inline",
    streaming: true,
    onMessage: (message: unknown, call: { args?: { title?: unknown } | null }) => {
      const answer = readAnswer((message as { event?: unknown } | null)?.event);
      if (!answer) return;
      const title = typeof call.args?.title === "string" ? ` ${JSON.stringify(call.args.title)}` : "";
      pi.sendUserMessage(describeAnswer(answer, `From the card${title}`), { deliverAs: "followUp" });
    },
  });
}
