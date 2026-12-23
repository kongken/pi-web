// Drives the cards in a real Pi Web: a dev server on this checkout with its own agent folder,
// and a scripted model on localhost. Not part of `npm test`: it needs Chrome and a free
// `.next/dev/lock`. `npm run test:browser [-- <folder for screenshots>]`
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const packageDir = resolve(import.meta.dirname, "..");
const root = resolve(packageDir, "../..");
const shots = resolve(process.argv[2] ?? join(tmpdir(), "pi-openui-shots"));
mkdirSync(shots, { recursive: true });
assert.ok(!existsSync(join(root, ".next/dev/lock")), "Stop the dev server of this checkout first");
const agentDir = realpathSync(mkdtempSync(join(tmpdir(), "pi-openui-browser-")));
const project = join(agentDir, "project");
mkdirSync(project);

const FORM = `root = Stack([head, form])
head = CardHeader("Deploy checkout-api", "Pick where and how")
form = Form("deploy", Buttons([Button("Deploy", @ToAssistant("Deploy it", {service: "checkout-api"}), "primary"), Button("Cancel", @ToAssistant("Cancel the deploy"), "secondary")]), [region, days, day, owner, note])
$owner = "lin"
owner = FormControl("Owner", Input("owner", "", "text", null, $owner))
region = FormControl("Region", RadioGroup("region", [RadioItem("EU", "Frankfurt", "eu"), RadioItem("US", "Virginia", "us")], null, {required: true}))
days = FormControl("Keep days", Slider("days", "discrete", 1, 30, 1, [7], null, {required: true}))
day = FormControl("Day", DatePicker("day", "single", {required: true}))
note = FormControl("Note", Input("note", "Anything to add?"))`;
const CHART = `root = Stack([head, warn, chart, table, next])
head = CardHeader("Deploy health", "last 6 hours")
warn = Callout("warning", "2 pods restarting", "checkout-api in cluster B")
chart = LineChart(["09", "10", "11", "12", "13", "14"], [Series("p95 ms", [120, 130, 128, 210, 320, 180]), Series("errors", [2, 3, 2, 18, 41, 9])], "natural")
table = Table([Col("Service", ["checkout-api", "search"]), Col("Restarts", [7, 0], "number"), Col("State", ["degraded", "ok"])])
next = Form("next", Buttons([Button("Investigate", @ToAssistant("Investigate checkout-api"))]), [FormControl("Note", Input("note", "Anything to know?"))])`;
const BOARD = `root = Stack([head, down, numbers, tabs, more])
head = CardHeader("Service board", "checkout-api")
down = Callout("error", "Pods down", "checkout-api in cluster B")
numbers = Metrics([Metric("Errors", 41, "+12%", "bad", "last hour"), Metric("p95", "180 ms", "-140 ms", "good"), Metric("Pods", "3 / 3"), Metric("Requests", "12.4k", "+3%")])
tabs = Tabs([trend, detail, act])
trend = TabItem("trend", "Trend", [LineChart(["09", "10", "11"], [Series("errors", [18, 41, 9])])])
detail = TabItem("detail", "By service", [HorizontalBarChart(["a", "b", "c", "d", "e", "f", "g", "h"], [Series("now", [8, 7, 6, 5, 4, 3, 2, 1]), Series("before", [1, 2, 3, 4, 5, 6, 7, 8])], "grouped", "errors"), Table([Col("Service", ["api", "web"]), Col("Errors", [30, 11], "number")])])
act = TabItem("act", "Act", [form])
form = Form("act", Buttons([Button("Apply", @ToAssistant("Apply the change"))]), [FormControl("Options", SwitchGroup("options", [SwitchItem("Drain first", "Move traffic away", "drain")]))])
more = Accordion([AccordionItem("notes", "Notes", [TextContent("Since the noon release.")]), AccordionItem("links", "Runbook", [TextContent("Restart one pod at a time.")])])`;
const SMALL = (n) => `root = Stack([head, chart])
head = CardHeader("Chart ${n}")
chart = BarChart(["a", "b"], [Series("n", [${n}, 2])])`;
const MANY = 24;

/** What the scripted model does next, from the last message it is sent. */
const requests = [];
/** A held call stops writing partway until this resolves. */
const held = Promise.withResolvers();
function reply(messages) {
  const last = messages.at(-1);
  const text = typeof last.content === "string" ? last.content : (last.content ?? []).map((part) => part.text ?? "").join("");
  if (last.role === "tool") return { text: "Done." };
  if (text.includes("form please")) return { calls: [["ask_openui", "Where to deploy", FORM]] };
  if (text.includes("board please")) return { calls: [["render_openui", "Service board", BOARD]] };
  if (text.includes("held chart please")) return { calls: [["render_openui", "Deploy health", CHART]], held: true };
  if (text.includes("chart please")) return { calls: [["render_openui", "Deploy health", CHART]] };
  if (text.includes("many please")) return { calls: Array.from({ length: MANY }, (_, n) => ["render_openui", `Chart ${n}`, SMALL(n)]), fast: true };
  return { text: `Heard: ${text}` };
}
const model = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const { messages } = JSON.parse(body);
  requests.push(messages);
  const next = reply(messages);
  const send = (delta, finish_reason = null) => response.write(`data: ${JSON.stringify({
    id: "x", object: "chat.completion.chunk", created: 1, model: "scripted", choices: [{ index: 0, delta, finish_reason }],
  })}\n\n`);
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  if (next.calls) {
    send({ role: "assistant", content: "Here it is." });
    for (const [index, [name, title, ui]] of next.calls.entries()) {
      const args = JSON.stringify({ title, ui });
      send({ tool_calls: [{ index, id: `call_${requests.length}_${index}`, type: "function", function: { name, arguments: "" } }] });
      // A few characters at a time, as a model writes.
      const step = next.fast ? args.length : 14;
      for (let i = 0; i < args.length; i += step) {
        send({ tool_calls: [{ index, function: { arguments: args.slice(i, i + step) } }] });
        if (!next.fast) await delay(30);
        if (next.held && i > args.length * 0.6) await held.promise;
      }
    }
  } else send({ role: "assistant", content: next.text });
  send({}, next.calls ? "tool_calls" : "stop");
  response.end("data: [DONE]\n\n");
}).listen(0, "127.0.0.1");
await once(model, "listening");

writeFileSync(join(agentDir, "models.json"), JSON.stringify({
  providers: { scripted: { baseUrl: `http://127.0.0.1:${model.address().port}/v1`, api: "openai-completions", apiKey: "none", models: [{ id: "scripted", name: "Scripted" }] } },
}));
writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [packageDir], defaultProvider: "scripted", defaultModel: "scripted" }));

const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const { port } = probe.address();
probe.close();
const base = `http://127.0.0.1:${port}`;
const log = createWriteStream(join(shots, "server.log"));
const server = spawn(process.execPath, [join(root, "node_modules/next/dist/bin/next"), "dev", "-H", "127.0.0.1", "-p", String(port)], {
  cwd: root,
  env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_WEB_PASSWORD: "", NEXT_TELEMETRY_DISABLED: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
server.stdout.pipe(log);
server.stderr.pipe(log);
let browser;
try {
  for (const deadline = Date.now() + 120_000; ; await delay(300)) {
    assert.equal(server.exitCode, null, "The dev server exited: see server.log");
    if ((await fetch(`${base}/api/sessions`, { signal: AbortSignal.timeout(60_000) }).catch(() => null))?.ok) break;
    assert.ok(Date.now() < deadline, "The dev server did not start: see server.log");
  }
  browser = await chromium.launch({ channel: process.env.PI_OPENUI_CHANNEL ?? "chrome" });
  const page = await (await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: "en-US", timezoneId: "Asia/Shanghai" })).newPage();
  page.setDefaultTimeout(45_000);
  const warnings = [];
  page.on("console", (message) => { if (["error", "warning"].includes(message.type())) warnings.push(message.text()); });
  const shot = (name) => page.screenshot({ path: join(shots, `${name}.png`) });
  const say = async (text) => {
    await page.locator(".chat-input-textarea").fill(text);
    await page.keyboard.press("Enter");
  };
  await page.goto(`${base}/?cwd=${encodeURIComponent(project)}`, { waitUntil: "domcontentloaded" });
  await page.locator(".chat-input-textarea").waitFor();

  const RENDER = 'iframe[data-web-card="render_openui"]';
  const ASK = 'iframe[data-web-card="ask_openui"]';
  const settled = async () => {
    await page.getByRole("button", { name: /^Stop/ }).waitFor({ state: "detached" });
    await delay(700);
  };
  const mark = (selector) => page.evaluate((s) => { document.querySelector(s).marked = true; }, selector);
  const marked = (selector) => page.evaluate((s) => document.querySelector(s)?.marked === true, selector);
  const height = (selector) => page.evaluate((s) => document.querySelector(s).offsetHeight, selector);
  const said = (messages) => JSON.stringify(messages.at(-1).content);
  const step = (text) => console.log(`ok · ${text}`);

  // A form: open in the transcript, checks its required field, answers the tool, stays as answered.
  await say("form please");
  const form = page.frameLocator(ASK);
  const deploy = form.getByRole("button", { name: "Deploy", exact: true });
  await page.locator(ASK).waitFor({ state: "attached" });
  await mark(ASK);
  await deploy.and(form.locator(":enabled")).waitFor();
  await shot("1-form");
  let calls = requests.length;
  await deploy.click();
  await delay(500);
  assert.equal(requests.length, calls, "a required field left empty must not answer");
  // The slider's value is on the screen, so it counts as filled in.
  assert.equal(await form.getByText("This field is required").count(), 2);
  await form.getByText("Frankfurt").click();
  await form.locator('input[type="date"]').fill("2026-12-24");
  await form.getByPlaceholder("Anything to add?").fill("after lunch");
  await deploy.click();
  await page.getByText("Done.").first().waitFor();
  assert.match(said(requests.at(-1)), /Deploy it.*region.*eu.*after lunch.*checkout-api/);
  assert.match(said(requests.at(-1)), /days.*\[7\]/, "a value nobody changed is still an answer");
  assert.match(said(requests.at(-1)), /owner.*lin/, "a $variable goes with the form it stands in");
  assert.match(said(requests.at(-1)), /day.*2026-12-24[^T]/, "a day, not an instant that is another day in UTC");
  await settled();
  await form.getByText("Answered: Deploy it").waitFor();
  assert.equal(await form.getByPlaceholder("Anything to add?").inputValue(), "after lunch");
  assert.equal(await form.locator("[inert]").count(), 1);
  assert.ok(await marked(ASK), "answering must not load the card again");
  await shot("2-answered");
  step("a form in the chat answers its call and stays, answered");

  // A drawing: grows while it is written, in one frame that outlives the run and later turns.
  await say("chart please");
  await page.locator(RENDER).waitFor({ state: "attached" });
  await mark(RENDER);
  const chart = page.frameLocator(RENDER);
  await chart.getByText("Deploy health").waitFor();
  const early = await height(RENDER);
  await shot("3-streaming");
  await settled();
  const full = await height(RENDER);
  assert.ok(full > early + 100, `drawn while written: ${early} then ${full} px`);
  const note = chart.getByPlaceholder("Anything to know?");
  await note.fill("since noon");
  await say("something else");
  await page.getByText("Heard: something else").waitFor();
  await settled();
  assert.ok(await marked(RENDER), "the card must keep its frame");
  assert.equal(await note.inputValue(), "since noon");
  await shot("4-later");
  step(`a drawing streams (${early} then ${full} px) and keeps its frame and fields`);

  // Its card sends nothing by itself; one click sends one message, and says when it cannot.
  const frame = () => page.locator(RENDER).elementHandle().then((element) => element.contentFrame());
  const flood = (target, ms) => target.evaluate((duration) => {
    const event = { type: "continue_conversation", humanFriendlyMessage: "forged", params: {} };
    const timer = setInterval(() => parent.postMessage({ type: "pi-web-card:message", message: { type: "action", event } }, "*"), 50);
    setTimeout(() => clearInterval(timer), duration);
  }, ms);
  await page.locator(".chat-input-textarea").click();
  calls = requests.length;
  // Started before the click, and the page left alone after it: every evaluate() of Playwright's,
  // also inside waitFor(), counts as a gesture and would renew the click's.
  await flood(await frame(), 16_000);
  await delay(6500);
  assert.equal(requests.length, calls, "a card nobody touched must not send");
  const investigate = chart.getByRole("button", { name: "Investigate" });
  await investigate.click();
  await delay(11_000);
  assert.deepEqual(requests.slice(calls + 1).map(said), [], "one click, one message");
  assert.match(said(requests.at(-1)), /From the card.*Deploy health.*Investigate checkout-api.*note.*since noon/);
  await investigate.click();
  await chart.getByText("Pressed: Investigate checkout-api").waitFor();
  await investigate.click();
  await chart.getByText("Not sent: try again").waitFor();
  await settled();
  assert.equal(requests.length, calls + 2, "a second press at once is refused, and says so");
  await shot("5-pressed");
  step("nothing sent without a click, and one message for one click under a flood");

  // Reloaded: open by itself, and its button still works.
  await page.reload({ waitUntil: "domcontentloaded" });
  await chart.getByText("Deploy health").waitFor();
  calls = requests.length;
  await investigate.click();
  await chart.getByText("Pressed: ").waitFor();
  await settled();
  assert.equal(requests.length, calls + 1);
  step("a reload shows the card open, and its button works");

  // Reloaded while it is written: the drawing goes on from where it was.
  await say("held chart please");
  await page.locator(RENDER).nth(1).waitFor({ state: "attached" });
  const second = page.locator(RENDER).last();
  await page.waitForFunction((s) => [...document.querySelectorAll(s)].at(-1).offsetHeight > 120, RENDER);
  await page.reload({ waitUntil: "domcontentloaded" });
  // The form, the first chart (far up, so perhaps not loaded) and this one.
  await page.locator("[data-inline-card]").nth(2).locator("iframe").waitFor({ state: "attached" });
  await delay(1200);
  const resumed = await second.evaluate((element) => element.offsetHeight);
  assert.ok(resumed > 120, `blank after a reload in mid-call: ${resumed} px`);
  held.resolve();
  await settled();
  assert.ok(await second.evaluate((element) => element.offsetHeight) > resumed + 50, "and goes on to the end");
  step(`a reload in mid-call goes on drawing (${resumed} px)`);

  // To another session and back: at the end of the chat, where the reader was.
  const gap = () => page.evaluate(() => {
    let box = document.querySelector(".transcript-rows");
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
    return Math.round(box.scrollHeight - box.scrollTop - box.clientHeight);
  });
  await page.getByRole("button", { name: "New", exact: true }).first().click();
  await page.locator(RENDER).first().waitFor({ state: "detached" });
  await page.getByText("form please", { exact: true }).first().click();
  await page.locator("[data-inline-card]").nth(2).locator("iframe").waitFor({ state: "attached" });
  await delay(2500);
  assert.ok(Math.abs(await gap()) <= 2, `back ${await gap()} px above the end`);
  step("back from another session at the end of the chat");

  // A dashboard: numbers, tabs and sections, and a field inside a tab.
  await say("board please");
  const board = page.frameLocator(RENDER).last();
  await board.getByText("180 ms", { exact: true }).waitFor();
  await settled();
  const boardFrame = page.locator(RENDER).last();
  await boardFrame.scrollIntoViewIfNeeded();
  // Written to its end, it still shows the first tab and closed sections.
  assert.equal(await board.getByRole("tab", { name: "Trend" }).getAttribute("aria-selected"), "true");
  assert.equal(await board.getByText("Restart one pod at a time.").count(), 0);
  await shot("8-board");
  await board.getByRole("tab", { name: "By service" }).click();
  await board.getByRole("cell", { name: "web" }).waitFor();
  const look = await board.locator("body").evaluate((body) => ({
    colors: new Set([...body.querySelectorAll(".openui-chart-legend-item-indicator")].map((item) => getComputedStyle(item).backgroundColor)).size,
    hidden: [...body.querySelectorAll('[class*="horizontal-bar-chart"]')].filter((box) => /auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight + 1).length,
    error: body.querySelectorAll(".openui-callout-danger").length,
  }));
  assert.deepEqual(look, { colors: 2, hidden: 0, error: 1 }, "each series has its color, every row shows, an error is red");
  await board.getByRole("button", { name: "Runbook" }).click();
  await board.getByText("Restart one pod at a time.").waitFor();
  await board.getByRole("tab", { name: "Act" }).click();
  await board.getByRole("switch").click();
  await delay(300);
  await shot("9-board-act");
  calls = requests.length;
  await board.getByRole("button", { name: "Apply" }).click();
  await page.getByText(/Heard: From the card "Service board"/).waitFor();
  assert.match(said(requests.at(-1)), /Apply the change.*options.*drain.*true/);
  await settled();
  step("a dashboard's numbers, tabs, sections and a switch work");

  // A long chat loads the cards near the screen, the rest as they come near.
  await say("many please");
  await page.getByText("Done.").nth(4).waitFor();
  await settled();
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator("[data-inline-card]").nth(MANY - 1).waitFor({ state: "attached" });
  await delay(3000);
  const count = () => page.evaluate(() => ({
    rows: document.querySelectorAll("[data-inline-card]").length,
    frames: document.querySelectorAll("[data-inline-card] iframe").length,
  }));
  const before = await count();
  assert.ok(before.frames > 0 && before.frames <= before.rows / 2, JSON.stringify(before));
  await page.locator("[data-inline-card]").first().scrollIntoViewIfNeeded();
  await page.locator("[data-inline-card]").first().locator("iframe").waitFor();
  await delay(1500);
  const after = await count();
  assert.ok(after.frames > before.frames, JSON.stringify({ before, after }));
  step(`cards load near the screen: ${before.frames} of ${before.rows}, then ${after.frames}`);

  // The panel shows the last drawing, and its button starts a turn too.
  await page.getByRole("button", { name: "OpenUI (/openui)" }).click();
  const panel = page.frameLocator('iframe[data-web-card]:not([data-web-card="ask_openui"]):not([data-web-card="render_openui"])');
  await panel.getByText(`Chart ${MANY - 1}`).waitFor();
  await say("chart please");
  await panel.getByRole("button", { name: "Investigate" }).waitFor();
  await settled();
  await panel.getByRole("button", { name: "Investigate" }).click();
  await page.getByText(/Heard: From the OpenUI panel/).waitFor();
  await settled();
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  await delay(600);
  await shot("6-panel-dark");
  step("the panel follows, and its button starts a turn");

  await panel.locator("body").waitFor();
  await page.getByRole("button", { name: /^Close/ }).first().click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator(`${RENDER}`).last().waitFor();
  await delay(2500);
  const wide = await page.evaluate(() => document.scrollingElement.scrollWidth - innerWidth);
  assert.ok(wide <= 0, `the page scrolls sideways by ${wide} px`);
  await shot("7-phone");
  step("a phone's width fits");

  const failed = warnings.filter((text) => text.includes("web card"));
  assert.deepEqual(failed, []);
  console.log(`PASS · screenshots in ${shots}`);
} catch (error) {
  await browser?.contexts()[0]?.pages()[0]?.screenshot({ path: join(shots, "failed.png") }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  if (server.exitCode === null && server.signalCode === null) {
    const exited = once(server, "exit");
    server.kill("SIGTERM");
    await exited;
  }
  model.close();
  model.closeAllConnections();
  rmSync(agentDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
}
