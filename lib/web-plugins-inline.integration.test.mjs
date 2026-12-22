// An inline tool card's messages (ADR 0008), through pi-web's session wrapper: which call a
// message is from, what is refused, and what a running agent does with one.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  createEventBus,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
const { WebPluginHost } = await jiti.import("./web-plugins.ts");
const { createPiWebBuiltinExtensions } = await jiti.import("./builtin-extensions.ts");

const MCP_SERVER = fileURLToPath(new URL("./__fixtures__/mcp-env-server.mjs", import.meta.url));
// The MCP host reads pi's agent dir: never the real one.
const agentDir = await mkdtemp(join(tmpdir(), "pi-web-inline-agent-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
test.after(() => rm(agentDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }));

const EXTENSION = `export default function (pi) {
  for (const name of ["draw", "quiet"]) pi.registerTool({
    name, label: name, description: name,
    parameters: { type: "object", properties: { ui: { type: "string" } } },
    async execute(id, params) {
      return { content: [{ type: "text", text: "Drawn" }], details: { ui: params.ui } };
    },
  });
  pi.events.emit("pi-web/v1/tool-card", { tool: "quiet", entry: "./card.js", display: "inline" });
  pi.events.emit("pi-web/v1/tool-card", {
    tool: "draw", entry: "./card.js", display: "inline", streaming: true,
    onMessage(message, call) {
      pi.sendUserMessage("Pressed " + message.name + " in " + call.toolCallId + " (" + call.details.ui + ")", { deliverAs: "followUp" });
    },
  });
}`;

async function waitFor(condition, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await delay(20);
  }
}

/** `mcp`: with a server whose tools the model gets directly. `history`: puts entries in the session first. */
async function start(t, { mcp = false, history } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-inline-card-"));
  const extension = join(dir, "extension");
  await mkdir(extension);
  await writeFile(join(extension, "index.js"), EXTENSION);
  await writeFile(join(extension, "card.js"), "export default () => {};");
  const faux = fauxProvider({ models: [{ id: "faux-inline" }] });
  const modelRuntime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false });
  modelRuntime.registerNativeProvider(faux.provider);
  if (mcp) {
    await writeFile(join(agentDir, "mcp.json"), JSON.stringify({
      mcpServers: { fixture: { command: process.execPath, args: [MCP_SERVER], exposure: "direct" } },
    }));
    t.after(() => rm(join(agentDir, "mcp.json"), { force: true }));
  }
  const builtin = mcp ? await createPiWebBuiltinExtensions({ agentDir }) : { extensions: [], mcpHost: undefined };
  const settingsManager = SettingsManager.inMemory({});
  const eventBus = createEventBus();
  const webPlugins = new WebPluginHost(eventBus);
  const resourceLoader = new DefaultResourceLoader({
    cwd: dir,
    agentDir: dir,
    settingsManager,
    eventBus,
    extensionFactories: builtin.extensions,
    additionalExtensionPaths: [extension],
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await resourceLoader.reload();
  const sessionManager = SessionManager.inMemory(dir);
  const model = faux.getModel("faux-inline");
  history?.(sessionManager, model);
  const { session } = await createAgentSession({
    cwd: dir,
    agentDir: dir,
    modelRuntime,
    model,
    sessionManager,
    settingsManager,
    resourceLoader,
  });
  const wrapper = new AgentSessionWrapper(session, { webPlugins, mcpHost: builtin.mcpHost });
  wrapper.start();
  t.after(async () => {
    wrapper.destroy();
    await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  });
  wrapper.beginExtensionBinding();
  await wrapper.waitUntilReady();
  const users = () => wrapper.inner.messages
    .filter((message) => message.role === "user")
    .map((message) => typeof message.content === "string" ? message.content : message.content.map((block) => block.text).join(""));
  const press = (toolCallId, message) => wrapper.send({ type: "web_card_message", toolCallId, message });
  return { wrapper, faux, users, press, extension, sessionManager };
}

const call = (name, id, ui) => fauxAssistantMessage([fauxToolCall(name, { ui }, { id })], { stopReason: "toolUse" });
const answer = (text) => fauxAssistantMessage([fauxText(text)]);

test("a finished card's message reaches its extension with the call it came from", async (t) => {
  const { wrapper, faux, users, press } = await start(t);
  const { inline, streaming, interactive } = wrapper.ui.getWebCards().get("draw");
  assert.deepEqual({ inline, streaming, interactive }, { inline: true, streaming: true, interactive: true });
  faux.setResponses([call("draw", "c1", "one"), call("draw", "c2", "two"), answer("done"), answer("ok")]);
  await wrapper.send({ type: "prompt", message: "go" });
  await waitFor(() => !wrapper.isRunning() && wrapper.inner.messages.length >= 6);
  // The older card, and a text that would be a command if it were typed.
  await press("c1", { name: "/compact" });
  await waitFor(() => users().length === 2 && !wrapper.isRunning());
  assert.equal(users()[1], "Pressed /compact in c1 (one)");
});

test("a message from no card, to a card that takes none, or too big is refused", async (t) => {
  const { wrapper, faux, users, press } = await start(t);
  faux.setResponses([call("draw", "c1", "one"), call("quiet", "c2", "two"), answer("done")]);
  await wrapper.send({ type: "prompt", message: "go" });
  await waitFor(() => !wrapper.isRunning() && wrapper.inner.messages.length >= 6);
  await assert.rejects(press("nope", {}), /No card for this call/);
  await assert.rejects(press(undefined, {}), /No card for this call/);
  await assert.rejects(press("c2", {}), /takes no messages/);
  await assert.rejects(press("c1", "x".repeat(70_000)), /64 KiB/);
  assert.equal(users().length, 1);
});

test("a message sent while the agent runs waits as a follow-up", async (t) => {
  const { wrapper, faux, users, press } = await start(t);
  const held = Promise.withResolvers();
  faux.setResponses([
    call("draw", "c1", "one"),
    async () => {
      await held.promise;
      return answer("slow");
    },
    answer("ok"),
  ]);
  await wrapper.send({ type: "prompt", message: "go" });
  await waitFor(() => wrapper.inner.messages.some((message) => message.role === "toolResult"));
  await press("c1", { name: "Go" });
  await waitFor(() => wrapper.inner.pendingMessageCount === 1);
  assert.equal(users().length, 1);
  held.resolve();
  await waitFor(() => users().length === 2 && !wrapper.isRunning());
});

/** A finished call, as a session opened again holds it. */
const pastCall = (manager, model) => {
  manager.appendModelChange("elsewhere", "older");
  manager.appendMessage({ role: "user", content: "draw", timestamp: 1 });
  manager.appendMessage({ ...call("draw", "c1", "one"), api: model.api, provider: model.provider, model: model.id, timestamp: 2 });
  manager.appendMessage({
    role: "toolResult", toolCallId: "c1", toolName: "draw", content: [{ type: "text", text: "Drawn" }], details: { ui: "one" }, isError: false, timestamp: 3,
  });
};

test("a run a button starts has the MCP tools and the model record a typed prompt has", async (t) => {
  const { wrapper, faux, press, sessionManager } = await start(t, { mcp: true, history: pastCall });
  let tools;
  faux.setResponses([(context) => {
    tools = new Set(context.messages.flatMap((message) => message.toolsAdded ?? []).map((tool) => tool.name));
    return answer("ok");
  }]);
  await press("c1", { name: "Go" });
  await waitFor(() => tools !== undefined && !wrapper.isRunning());
  assert.ok([...tools].some((name) => name.startsWith("mcp__fixture__")), [...tools].join(", "));
  const changes = sessionManager.getBranch().filter((entry) => entry.type === "model_change").map((entry) => entry.modelId);
  assert.deepEqual(changes, ["older", "faux-inline"]);
});

test("a reload that no longer registers the card ends its messages", async (t) => {
  const { wrapper, press, extension, users } = await start(t, { history: pastCall });
  assert.ok(wrapper.ui.getWebCards().has("draw"));
  await writeFile(join(extension, "index.js"), EXTENSION.replaceAll("pi-web/v1/tool-card", "nothing"));
  await wrapper.send({ type: "reload" });
  assert.deepEqual([...wrapper.ui.getWebCards().keys()], []);
  await assert.rejects(press("c1", { name: "Go" }), /No card for this call/);
  assert.equal(users().length, 1);
});
