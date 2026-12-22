// The package installed as pi installs a local one, run through Pi Web's real session wrapper
// with a scripted model and no network.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, createEventBus, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const PACKAGE_DIR = resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false, tsconfigPaths: true });
const { AgentSessionWrapper } = await jiti.import("../../../lib/rpc-manager.ts");
const { WebPluginHost, readWebCardModule } = await jiti.import("../../../lib/web-plugins.ts");

const FORM = 'root = Stack([form])\nform = Form("deploy", Buttons([Button("Ship", @ToAssistant("Ship it", {id: 4}))]), [FormControl("Region", Input("region"))])';
const CHART = 'root = Stack([chart])\nchart = BarChart(["a", "b"], [Series("n", [1, 2])])';
const PRESS = { type: "continue_conversation", humanFriendlyMessage: "Ship it", params: { context: { id: 4 } }, formState: { deploy: { region: { value: "eu" } } } };

async function waitFor(condition, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await delay(20);
  }
}

async function start(t, sessionManager) {
  const dir = await mkdtemp(join(tmpdir(), "pi-openui-"));
  const faux = fauxProvider({ models: [{ id: "faux-openui" }] });
  const modelRuntime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false });
  modelRuntime.registerNativeProvider(faux.provider);
  const settingsManager = SettingsManager.inMemory({ packages: [PACKAGE_DIR] });
  const eventBus = createEventBus();
  const webPlugins = new WebPluginHost(eventBus);
  const resourceLoader = new DefaultResourceLoader({
    cwd: dir, agentDir: dir, settingsManager, eventBus, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    cwd: dir, agentDir: dir, modelRuntime, model: faux.getModel("faux-openui"),
    sessionManager: sessionManager ?? SessionManager.inMemory(dir), settingsManager, resourceLoader,
  });
  const wrapper = new AgentSessionWrapper(session, { webPlugins, startupIssues: [] });
  wrapper.start();
  t.after(async () => {
    wrapper.destroy();
    await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  });
  wrapper.beginExtensionBinding();
  await wrapper.waitUntilReady();
  const requests = [];
  wrapper.onEvent((event) => {
    if (event.type === "extension_ui_request" && event.method === "custom") requests.push(event);
  });
  const call = (name, ui, id = "call-1") => fauxAssistantMessage([fauxToolCall(name, { title: "Deploy", ui }, { id })], { stopReason: "toolUse" });
  const results = () => wrapper.inner.messages.filter((message) => message.role === "toolResult");
  const text = (message) => (typeof message.content === "string" ? message.content : message.content.map((block) => block.text).join(""));
  return { wrapper, faux, requests, call, results, text };
}

test("both tools have the card, and Pi Web takes the module", async (t) => {
  const { wrapper } = await start(t);
  const cards = wrapper.ui.getWebCards();
  assert.deepEqual([...cards.keys()].sort(), ["ask_openui", "render_openui"]);
  const display = ({ inline, streaming, interactive }) => ({ inline, streaming, interactive });
  assert.deepEqual(display(cards.get("ask_openui")), { inline: true, streaming: true, interactive: undefined }, "it answers through its own request");
  assert.deepEqual(display(cards.get("render_openui")), { inline: true, streaming: true, interactive: true });
  const loaded = readWebCardModule(cards.get("ask_openui"));
  assert.equal(loaded.ok, true, loaded.error);
});

test("a form's card answers with the button, the fields and the context", async (t) => {
  const { wrapper, faux, requests, call, results, text } = await start(t);
  faux.setResponses([call("ask_openui", FORM), fauxAssistantMessage([fauxText("ok")])]);
  await wrapper.send({ type: "prompt", message: "deploy" });
  await waitFor(() => requests.length > 0);
  assert.deepEqual(requests[0].webCard, { toolCallId: "call-1" });
  assert.ok(wrapper.isAwaitingInput());
  await wrapper.send({ type: "custom_ui_result", id: requests[0].id, value: PRESS });
  await waitFor(() => !wrapper.isRunning());
  assert.equal(text(results()[0]), 'The user answered: "Ship it"\nFields:\n- "region": "eu"\nButton context: {"id":4}');
  assert.deepEqual(results()[0].details.answer.formState, PRESS.formState);
});

test("a forged answer, or none, counts as declined", async (t) => {
  for (const value of [undefined, { approved: true }]) {
    const { wrapper, faux, requests, call, results, text } = await start(t);
    faux.setResponses([call("ask_openui", FORM), fauxAssistantMessage([fauxText("ok")])]);
    await wrapper.send({ type: "prompt", message: "deploy" });
    await waitFor(() => requests.length > 0);
    await wrapper.send({ type: "custom_ui_result", id: requests[0].id, value });
    await waitFor(() => !wrapper.isRunning());
    assert.match(text(results()[0]), /closed the form without answering/);
  }
});

test("without the card, the terminal fallback picks a button and says the fields are empty", async (t) => {
  const { wrapper, faux, requests, call, results, text } = await start(t);
  faux.setResponses([call("ask_openui", FORM), fauxAssistantMessage([fauxText("ok")])]);
  await wrapper.send({ type: "prompt", message: "deploy" });
  await waitFor(() => requests.length > 0);
  assert.ok(requests[0].lines.some((line) => line.includes("Region")));
  await wrapper.send({ type: "extension_ui_input", id: requests[0].id, data: "\r" });
  await waitFor(() => !wrapper.isRunning());
  assert.match(text(results()[0]), /answered: "Ship"\nThey answered in a terminal/);
});

test("a broken program is an error for the model and shows the user nothing", async (t) => {
  const { wrapper, faux, requests, call, results, text } = await start(t);
  faux.setResponses([call("ask_openui", 'root = Stack([a])\na = Nope("x")'), fauxAssistantMessage([fauxText("ok")])]);
  await wrapper.send({ type: "prompt", message: "deploy" });
  await waitFor(() => results().length > 0 && !wrapper.isRunning());
  assert.equal(results()[0].isError, true);
  assert.match(text(results()[0]), /Unknown component "Nope"/);
  assert.equal(requests.length, 0);
});

test("a button in a drawing says which card it was, however long after", async (t) => {
  const { wrapper, faux, call, results, text } = await start(t);
  const done = fauxAssistantMessage([fauxText("ok")]);
  faux.setResponses([call("render_openui", CHART), done, done, done]);
  await wrapper.send({ type: "prompt", message: "chart" });
  await waitFor(() => results().length > 0 && !wrapper.isRunning());
  await wrapper.send({ type: "prompt", message: "something else" });
  await waitFor(() => !wrapper.isRunning());

  const users = () => wrapper.inner.messages.filter((message) => message.role === "user").map(text);
  await wrapper.send({ type: "web_card_message", toolCallId: "call-1", message: { type: "action", event: PRESS } });
  await waitFor(() => users().length === 3 && !wrapper.isRunning());
  assert.match(users()[2], /^From the card "Deploy": "Ship it"\nFields:\n- "region": "eu"/);
  await wrapper.send({ type: "web_card_message", toolCallId: "call-1", message: { type: "action", event: { type: "nope" } } });
  assert.equal(wrapper.isRunning(), false);
  assert.equal(users().length, 3);
});

test("the panel follows what is drawn, and its button starts a turn", async (t) => {
  const { wrapper, faux, requests, call, results, text } = await start(t);
  await wrapper.send({ type: "prompt", message: "/openui" });
  assert.deepEqual(requests[0].webCard, { placement: "panel", props: { ui: "" } });
  assert.equal(wrapper.isAwaitingInput(), false);

  faux.setResponses([call("render_openui", CHART), fauxAssistantMessage([fauxText("done")]), fauxAssistantMessage([fauxText("shipping")])]);
  await wrapper.send({ type: "prompt", message: "chart" });
  await waitFor(() => requests.at(-1).webCard?.props?.ui === CHART);
  await waitFor(() => !wrapper.isRunning());
  assert.match(text(results()[0]), /in the open OpenUI panel/);

  await wrapper.send({ type: "custom_ui_message", id: requests[0].id, message: { type: "action", event: PRESS } });
  await waitFor(() => wrapper.inner.messages.filter((message) => message.role === "assistant").length === 3 && !wrapper.isRunning());
  const user = wrapper.inner.messages.filter((message) => message.role === "user").at(-1);
  assert.match(text(user), /^From the OpenUI panel: "Ship it"\nFields:/);
  await wrapper.send({ type: "custom_ui_message", id: requests[0].id, message: { type: "action", event: { type: "nope" } } });
  assert.equal(wrapper.isRunning(), false);

  await wrapper.send({ type: "custom_ui_result", id: requests[0].id });
  await waitFor(() => requests.at(-1).closed);
});

test("/openui with words opens the panel and sends them, also when it is open", async (t) => {
  const { wrapper, faux, requests, call, results, text } = await start(t);
  const users = () => wrapper.inner.messages.filter((message) => message.role === "user").map(text);
  faux.setResponses([call("render_openui", CHART), fauxAssistantMessage([fauxText("done")]), fauxAssistantMessage([fauxText("again")])]);
  await wrapper.send({ type: "prompt", message: "/openui chart the commits" });
  await waitFor(() => requests.at(-1)?.webCard?.props?.ui === CHART && !wrapper.isRunning());
  assert.deepEqual(users(), ["chart the commits"]);
  assert.match(text(results()[0]), /in the open OpenUI panel/);

  await wrapper.send({ type: "prompt", message: "/openui once more" });
  await waitFor(() => users().length === 2 && !wrapper.isRunning());
  assert.equal(users()[1], "once more");
  assert.equal(new Set(requests.map((request) => request.id)).size, 1, "one panel");
  await wrapper.send({ type: "custom_ui_result", id: requests[0].id });
});

test("a session opened again has its last drawing in the panel", async (t) => {
  const manager = SessionManager.inMemory(tmpdir());
  const first = await start(t, manager);
  first.faux.setResponses([first.call("render_openui", CHART), fauxAssistantMessage([fauxText("done")])]);
  await first.wrapper.send({ type: "prompt", message: "chart" });
  await waitFor(() => first.results().length > 0 && !first.wrapper.isRunning());
  assert.match(first.text(first.results()[0]), /^Shown to the user in the chat\.$/);

  const second = await start(t, manager);
  await second.wrapper.send({ type: "prompt", message: "/openui" });
  assert.equal(second.requests[0].webCard.props.ui, CHART);
  await second.wrapper.send({ type: "custom_ui_result", id: second.requests[0].id });
});
