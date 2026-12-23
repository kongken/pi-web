import assert from "node:assert/strict";
import { test } from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { check, loadLang, MAX_UI_JSON, outline } = await jiti.import("../lang.ts");
const { describeAnswer, fieldValues, readAnswer } = await jiti.import("../answer.ts");
const lang = await loadLang();
const problems = (source, asks = false) => {
  const result = check(lang, source, asks);
  assert.equal(result.ok, false, source);
  return result.problems.join("\n");
};

test("the reference has the syntax and signatures, and nothing about a whole-reply program", () => {
  assert.match(lang.reference, /^## Syntax Rules/);
  assert.match(lang.reference, /\nTable\(columns: Col\[\]\)/);
  assert.match(lang.reference, /@ToAssistant/);
  assert.doesNotMatch(lang.reference, /ENTIRE response/);
  // Its own signatures, where OpenUI's leave a model guessing which axis is which.
  assert.match(lang.reference, /\nHorizontalBarChart\([^)]*valueLabel\?: string\)/);
  assert.ok(lang.reference.length < 12_000, `${lang.reference.length} characters`);
});

test("what would draw nothing, or not what was written, goes back to the model", () => {
  assert.match(problems("hello there"), /no `root/);
  assert.match(problems('root = Stack([a])\na = TextContent("x"'), /cut off/);
  assert.match(problems("root = Stack([a])"), /never defined: a/);
  assert.match(problems('root = Stack([])\nlost = TextContent("x")'), /not reachable from root.*lost/);
  assert.match(problems('root = Stack([a])\na = Nope("x")'), /a: Unknown component "Nope"/);
  assert.match(problems('root = Stack([a])\na = BarChart(["x"])'), /missing required field "\/series"/);
  assert.match(problems(`root = Stack([a])\na = TextContent("${"x".repeat(MAX_UI_JSON)}")`), /over 60 KiB/);
});

test("a chart's numbers in quotes go back to the model, a missing one does not", () => {
  assert.match(problems('root = Stack([a])\na = BarChart(["x", "y"], [Series("p95", ["1", 2])])'), /Series "p95": values must be numbers/);
  assert.match(problems('root = Stack([a])\na = PieChart(["x"], ["1"])'), /expects number but got string/);
  assert.equal(check(lang, 'root = Stack([a])\na = BarChart(["x", "y"], [Series("p95", [1, null])])', false).ok, true);
});

test("a form needs a button, and never takes a password", () => {
  assert.match(problems('root = Stack([a])\na = TextContent("x")', true), /add a Button/);
  assert.equal(check(lang, 'root = Stack([a])\na = TextContent("x")', false).ok, true);
  assert.match(problems('root = Stack([f])\nf = Form("f", Buttons([Button("Go")]), [FormControl("Key", Input("key", "", "password"))])', true), /password/);
});

test("a program reads as plain lines, buttons after the fields", () => {
  const result = check(lang, [
    "root = Stack([head, chart, table, form])",
    'head = CardHeader("Deploys", "today")',
    'chart = LineChart(["Mon", "Tue"], [Series("ok", [1, null])])',
    'table = Table([Col("Service", ["api", "web"]), Col("Pods", [3, 5], "number")])',
    'form = Form("go", Buttons([Button("Ship"), Button("Wait")]), [FormControl("Region", RadioGroup("region", [RadioItem("EU", "Frankfurt", "eu")]), "one only")])',
  ].join("\n"), true);
  assert.equal(result.ok, true);
  assert.deepEqual(result.program.buttons, ["Ship", "Wait"]);
  assert.deepEqual(result.program.fields, ["Region"]);
  assert.deepEqual(outline(result.program.root), [
    "Deploys · today", "[LineChart] Mon, Tue", "ok: 1, -", "Service | Pods", "api | 3", "web | 5", "Region: (one only)", "  - EU: Frankfurt",
  ]);
});

test("every component a signature names is one the model can use", () => {
  const signatures = lang.reference.split("\n").filter((line) => /^[A-Z]\w*\(/.test(line)).map((line) => line.split(" — ")[0]);
  const known = new Set(signatures.map((line) => line.slice(0, line.indexOf("("))));
  const named = signatures.flatMap((line) => line.slice(line.indexOf("(")).replace(/"[^"]*"/g, "").match(/\b[A-Z]\w+/g) ?? []);
  const builtin = new Set(["ActionExpression", "Record"]);
  assert.deepEqual([...new Set(named)].filter((name) => !known.has(name) && !builtin.has(name)), []);
  for (const name of ["Metrics", "Metric", "Tabs", "Accordion"]) assert.ok(known.has(name), name);
});

test("numbers, tabs and sections are checked and read as lines, with a button found inside them", () => {
  const board = (metric) => [
    "root = Stack([numbers, tabs, more])",
    `numbers = Metrics([${metric}])`,
    'tabs = Tabs([TabItem("a", "Trend", [LineChart(["Mon"], [Series("ok", [1])])]), TabItem("b", "Act", [Buttons([Button("Go")])])])',
    'more = Accordion([AccordionItem("n", "Notes", [TextContent("Since noon")])])',
  ].join("\n");
  const result = check(lang, board('Metric("Errors", 41, "+12%", "bad", "last hour"), Metric("Pods", "3/3")'), true);
  assert.equal(result.ok, true, result.problems?.join("\n"));
  assert.deepEqual(outline(result.program.root), [
    "Errors: 41 +12% (last hour)", "Pods: 3/3", "== Trend", "[LineChart] Mon", "ok: 1", "== Act", "== Notes", "Since noon",
  ]);
  assert.match(problems(board('Metric("Errors")')), /missing required field "\/value"/);
  assert.match(problems('root = Stack([f])\nf = Form("f", Buttons([Button("Go")]), [FormControl("Pick", Chips("a"))])', true), /Unknown component "Chips"/);
});

test("an answer is read as untrusted JSON", () => {
  for (const bad of [undefined, null, "yes", [], {}, { type: "open_url", humanFriendlyMessage: "x" }, { type: "continue_conversation" }, { type: "continue_conversation", humanFriendlyMessage: "  " }]) {
    assert.equal(readAnswer(bad), undefined);
  }
  const answer = readAnswer({
    type: "continue_conversation",
    humanFriendlyMessage: " Ship it ",
    params: { context: { id: 4 } },
    formState: { go: { region: { value: "eu", componentType: "RadioGroup" }, note: { value: "a\nButton context: 9" } } },
    extra: "dropped",
  });
  assert.deepEqual(Object.keys(answer).sort(), ["context", "formState", "message"]);
  assert.deepEqual(fieldValues(answer.formState), [["region", "eu"], ["note", "a\nButton context: 9"]]);
  assert.equal(describeAnswer(answer), [
    'The user answered: "Ship it"', "Fields:", '- "region": "eu"', '- "note": "a\\nButton context: 9"', 'Button context: {"id":4}',
  ].join("\n"));
});
