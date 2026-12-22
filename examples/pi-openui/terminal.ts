// The pi TUI components: what the pi CLI shows, and what Pi Web shows when a card cannot load.

import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Component, Editor, Key, matchesKey, type TUI, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

/** The program in words, its buttons to pick from, and a row for the person's own words. */
export class AskInTerminal implements Component {
  private cursor = 0;
  private editing = false;
  private readonly editor: Editor;

  constructor(
    private readonly tui: TUI,
    private readonly theme: Theme,
    private readonly lines: readonly string[],
    private readonly buttons: readonly string[],
    private readonly done: (value: unknown) => void,
  ) {
    this.editor = new Editor(tui, {
      borderColor: (text) => theme.fg("borderMuted", text),
      selectList: {
        selectedPrefix: (text) => theme.fg("accent", text),
        selectedText: (text) => theme.fg("accent", text),
        description: (text) => theme.fg("muted", text),
        scrollInfo: (text) => theme.fg("dim", text),
        noMatch: (text) => theme.fg("warning", text),
      },
    });
    this.editor.onSubmit = (value) => {
      if (value.trim()) this.answer(value);
    };
  }

  private answer(message: string): void {
    this.done({ type: "continue_conversation", humanFriendlyMessage: message, terminal: true });
  }

  handleInput(data: string): void {
    if (this.editing) {
      if (matchesKey(data, Key.escape)) this.editing = false;
      else this.editor.handleInput(data);
    } else if (matchesKey(data, Key.escape)) {
      this.done(undefined);
      return;
    } else if (matchesKey(data, Key.up)) this.cursor = Math.max(0, this.cursor - 1);
    else if (matchesKey(data, Key.down)) this.cursor = Math.min(this.buttons.length, this.cursor + 1);
    else if (matchesKey(data, Key.enter)) {
      if (this.cursor < this.buttons.length) {
        this.answer(this.buttons[this.cursor]);
        return;
      }
      this.editing = true;
      this.editor.focused = true;
    } else return;
    this.tui.requestRender();
  }

  render(width: number): string[] {
    const { theme } = this;
    const row = (label: string, index: number) =>
      truncateToWidth(index === this.cursor ? theme.fg("accent", `> ${label}`) : `  ${label}`, width);
    return [
      ...this.lines.flatMap((line) => wrapTextWithAnsi(line, width)),
      "",
      ...this.buttons.map(row),
      row("Answer in my own words", this.buttons.length),
      ...(this.editing ? this.editor.render(width) : []),
      truncateToWidth(theme.fg("dim", this.editing ? "enter sends · esc back" : "arrows move · enter picks · esc declines"), width),
    ];
  }

  invalidate(): void {
    this.editor.invalidate();
  }
}

/** The /openui panel in words. */
export class PanelInTerminal implements Component {
  constructor(
    private readonly theme: Theme,
    private readonly lines: () => readonly string[],
    private readonly close: () => void,
  ) {}

  handleInput(data: string): void {
    if (matchesKey(data, Key.escape)) this.close();
  }

  render(width: number): string[] {
    const lines = this.lines();
    return [
      // The first line names Pi Web's tab.
      this.theme.bold("OpenUI"),
      ...(lines.length > 0 ? lines.flatMap((line) => wrapTextWithAnsi(line, width)) : [this.theme.fg("muted", "Nothing drawn yet.")]),
      truncateToWidth(this.theme.fg("dim", "esc closes"), width),
    ];
  }

  invalidate(): void {}
}
