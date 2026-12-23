// OpenUI Lang on the extension's side: a program is checked here before anyone sees it, so its
// mistakes go back to the model, and read as plain text where there is no browser to draw it.

type Element = { type: "element"; typeName: string; props: Record<string, unknown> };
type ParseError = { code: string; message: string; statementId?: string };
type ParseResult = {
  root: Element | null;
  meta: { incomplete: boolean; unresolved: string[]; orphaned: string[]; errors: ParseError[] };
  queryStatements: unknown[];
  mutationStatements: unknown[];
};
type Lang = { reference: string; parse(source: string): ParseResult };

/** Pi Web sends a card at most 64 KiB of JSON; this leaves room for what travels beside it. */
export const MAX_UI_JSON = 60 * 1024;

let loaded: Promise<Lang> | undefined;

/** The bundled parser, loaded by the first call that needs it. */
export function loadLang(): Promise<Lang> {
  loaded ??= import(new URL("./dist/lang.mjs", import.meta.url).href).catch((error: unknown) => {
    loaded = undefined;
    throw new Error("pi-openui is not built: run `npm ci --ignore-scripts && npm run bundle` in its folder.", { cause: error });
  }) as Promise<Lang>;
  return loaded;
}

function isElement(value: unknown): value is Element {
  return typeof value === "object" && value !== null && (value as Element).type === "element";
}

/** Every element of the tree, parents first, in reading order. */
function* elements(value: unknown): Generator<Element> {
  if (Array.isArray(value)) {
    for (const item of value) yield* elements(item);
  } else if (isElement(value)) {
    yield value;
    // A form lists its buttons before its fields; people read them after.
    const { buttons, ...rest } = value.props;
    yield* elements(Object.values(rest));
    yield* elements(buttons);
  }
}

export type Program = { root: Element; buttons: string[]; fields: string[] };

/** A checked program, or what the model has to fix. */
export function check(lang: Lang, source: string, asks: boolean): { ok: true; program: Program } | { ok: false; problems: string[] } {
  if (JSON.stringify(source).length > MAX_UI_JSON) {
    return { ok: false, problems: [`the program is over ${MAX_UI_JSON / 1024} KiB: aggregate the data or show fewer rows`] };
  }
  const { root, meta, queryStatements, mutationStatements } = lang.parse(source);
  const problems = meta.errors.map((error) => `${error.statementId ? `${error.statementId}: ` : ""}${error.message}`);
  if (!root) problems.push("no `root = Stack([...])` statement was found");
  if (meta.incomplete) problems.push("the program is cut off: a string, bracket or parenthesis is not closed");
  if (meta.unresolved.length > 0) problems.push(`used but never defined: ${meta.unresolved.join(", ")}`);
  if (meta.orphaned.length > 0) problems.push(`defined but not reachable from root, so not drawn: ${meta.orphaned.join(", ")}`);
  if (queryStatements.length + mutationStatements.length > 0) problems.push("Query and Mutation are not available: put the data in the program");

  const buttons: string[] = [];
  const fields: string[] = [];
  for (const { typeName, props } of elements(root)) {
    if (typeName === "Button") buttons.push(typeof props.label === "string" ? props.label : "Button");
    if (typeName === "FormControl") fields.push(typeof props.label === "string" ? props.label : "Field");
    // The parser lets a nested Series pass with its numbers in quotes, which a chart cannot draw.
    if (typeName === "Series" && list(props.values).some((value) => typeof value === "string" || typeof value === "boolean")) {
      problems.push(`Series ${JSON.stringify(props.category)}: values must be numbers, not text`);
    }
    if (typeName === "Input" && props.type === "password") problems.push("password inputs are not allowed: answers are saved in the session");
  }
  if (asks && root && buttons.length === 0) problems.push("nothing can be answered: add a Button (a Form takes Buttons)");
  if (problems.length > 0 || !root) return { ok: false, problems };
  return { ok: true, program: { root, buttons, fields } };
}

const text = (value: unknown): string => (typeof value === "string" || typeof value === "number" ? String(value) : "");
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim();

/** What a program says, as plain lines: for the pi CLI, and for a card that could not load. */
export function outline(root: unknown): string[] {
  const lines: string[] = [];
  for (const { typeName, props } of elements(root)) {
    switch (typeName) {
      case "CardHeader":
        lines.push([props.title, props.subtitle].map(text).filter(Boolean).join(" · "));
        break;
      case "TextContent":
        lines.push(...text(props.text).split("\n"));
        break;
      case "MarkDownRenderer":
        lines.push(...text(props.textMarkdown).split("\n"));
        break;
      case "Metric":
        lines.push(`${text(props.label)}: ${[props.value, props.change].map(text).filter(Boolean).join(" ")}${text(props.hint) ? ` (${text(props.hint)})` : ""}`);
        break;
      case "TabItem":
      case "AccordionItem":
        lines.push(`== ${text(props.trigger)}`);
        break;
      case "Callout":
        lines.push(`! ${text(props.title)}: ${text(props.description)}`);
        break;
      case "TagBlock":
        lines.push(list(props.tags).map(text).join(" · "));
        break;
      case "StepsItem":
        lines.push(`- ${text(props.title)}: ${text(props.details)}`);
        break;
      case "Table": {
        const columns = list(props.columns).filter(isElement).map((column) => [text(column.props.label), ...list(column.props.data).map(text)]);
        const rows = Math.max(0, ...columns.map((column) => column.length));
        for (let row = 0; row < rows; row++) lines.push(columns.map((column) => oneLine(column[row] ?? "")).join(" | "));
        break;
      }
      case "Series":
        lines.push(`${text(props.category)}: ${list(props.values).map((value) => text(value) || "-").join(", ")}`);
        break;
      case "BarChart":
      case "HorizontalBarChart":
      case "LineChart":
      case "AreaChart":
        lines.push(`[${typeName}] ${list(props.labels).map(text).join(", ")}`);
        break;
      case "PieChart":
        lines.push(`[PieChart] ${list(props.labels).map((label, i) => `${text(label)}: ${text(list(props.values)[i])}`).join(", ")}`);
        break;
      case "FormControl":
        lines.push(`${text(props.label)}:${text(props.hint) ? ` (${text(props.hint)})` : ""}`);
        break;
      case "SelectItem":
      case "CheckBoxItem":
      case "RadioItem":
      case "SwitchItem":
        lines.push(`  - ${[props.label, props.description].map(text).filter(Boolean).join(": ")}`);
        break;
      default:
        break;
    }
  }
  return lines;
}
