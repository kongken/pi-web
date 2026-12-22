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
form = Form("deploy", Buttons([Button("Deploy", @ToAssistant("Deploy it", {service: "checkout-api"}), "primary"), Button("Cancel", @ToAssistant("Cancel the deploy"), "secondary")]), [region, note])
region = FormControl("Region", RadioGroup("region", [RadioItem("EU", "Frankfurt", "eu"), RadioItem("US", "Virginia", "us")], null, {required: true}))
note = FormControl("Note", Input("note", "Anything to add?"))`;
const CHART = `root = Stack([head, warn, chart, table, next])
head = CardHeader("Deploy health", "last 6 hours")
warn = Callout("warning", "2 pods restarting", "checkout-api in cluster B")
chart = LineChart(["09", "10", "11", "12", "13", "14"], [Series("p95 ms", [120, 130, 128, 210, 320, 180]), Series("errors", [2, 3, 2, 18, 41, 9])], "natural")
table = Table([Col("Service", ["checkout-api", "search"]), Col("Restarts", [7, 0], "number"), Col("State", ["degraded", "ok"])])
next = Buttons([Button("Investigate", @ToAssistant("Investigate checkout-api"))])`;

/** What the scripted model does next, from the last message it is sent. */
const requests = [];
function reply(messages) {
  const last = messages.at(-1);
  const text = typeof last.content === "string" ? last.content : (last.content ?? []).map((part) => part.text ?? "").join("");
  if (last.role === "tool") return { text: "Done." };
  if (text.includes("form please")) return { tool: "ask_openui", title: "Where to deploy", ui: FORM };
  if (text.includes("chart please")) return { tool: "render_openui", title: "Deploy health", ui: CHART };
  return { text: `Heard: ${text}` };
}
const model = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const { messages } = JSON.parse(body);
  requests.push(messages);
  const next = reply(messages);
  const delta = next.tool
    ? { role: "assistant", tool_calls: [{ index: 0, id: `call_${requests.length}`, type: "function", function: { name: next.tool, arguments: JSON.stringify({ title: next.title, ui: next.ui }) } }] }
    : { role: "assistant", content: next.text };
  const event = (choice) => `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: "scripted", choices: [{ index: 0, ...choice }] })}\n\n`;
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.end(`${event({ delta, finish_reason: null })}${event({ delta: {}, finish_reason: next.tool ? "tool_calls" : "stop" })}data: [DONE]\n\n`);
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
  const page = await (await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: "en-US" })).newPage();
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

  // The form opens by itself, checks its required field, and answers the tool.
  await say("form please");
  const form = page.frameLocator('iframe[data-web-card="ask_openui"]');
  await form.getByText("Deploy checkout-api").waitFor();
  await shot("1-form");
  const calls = requests.length;
  await form.getByRole("button", { name: "Deploy", exact: true }).click();
  await delay(500);
  assert.equal(requests.length, calls, "a required field left empty must not answer");
  await form.getByText("Frankfurt").click();
  await form.getByPlaceholder("Anything to add?").fill("after lunch");
  await form.getByRole("button", { name: "Deploy", exact: true }).click();
  await page.getByText("Done.").first().waitFor();
  const answer = requests.at(-1).at(-1);
  console.log("tool result:", JSON.stringify(answer.content));
  assert.match(JSON.stringify(answer.content), /Deploy it.*region.*eu.*after lunch.*checkout-api/);
  // Folded with the turn's steps; opened, it shows what was answered and takes no more input.
  await page.getByRole("button", { name: /^Process details/ }).click();
  await page.getByRole("button", { name: /^ask_openui/ }).click();
  await form.getByText("Answered: Deploy it").waitFor();
  assert.equal(await form.getByPlaceholder("Anything to add?").inputValue(), "after lunch");
  assert.equal(await form.locator("[inert]").count(), 1);
  await shot("2-answered");
  await page.getByRole("button", { name: /^Process details/ }).click();

  // The panel opens from its button and shows the chart; its button starts a turn.
  await page.getByRole("button", { name: "OpenUI (/openui)" }).click();
  const panel = page.frameLocator('iframe[data-web-card]:not([data-web-card="ask_openui"]):not([data-web-card="render_openui"])');
  await panel.getByText("Nothing drawn yet").waitFor();
  await say("chart please");
  await panel.getByText("Deploy health").waitFor();
  await panel.locator("svg").first().waitFor();
  await delay(600);
  await shot("3-panel");
  await panel.getByRole("button", { name: "Investigate" }).click();
  await page.getByText(/Heard: From the OpenUI panel/).waitFor();
  await shot("4-panel-pressed");

  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  await delay(600);
  await shot("5-dark");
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
