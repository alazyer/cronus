import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const workspace = path.join(root, "opencode-workspace");
const home = path.join(root, "isolated-home/opencode");
const command = scenario => `rtk proxy node -e '${({
  success: 'process.stdout.write("keyless-success")',
  failed: "process.exit(7)",
  denied: 'throw Error("PROBE_DENY")',
  hookDenied: 'throw Error("PROBE_HOOK_DENY")',
  ask: 'throw Error("PROBE_ASK")',
  timeout: "setInterval(()=>{},1000)",
  cancel: "setInterval(()=>{},1000)",
})[scenario]}'`;

test("OpenCode installed CLI loader, local fake-provider native tool hooks and permission denial", { timeout: 90000 }, async t => {
  await Promise.all([mkdir(workspace, { recursive: true }), mkdir(home, { recursive: true })]);
  for (const dir of [path.join(home, "config/opencode"), path.join(home, "config-only")]) {
    await mkdir(dir, { recursive: true });
    for (const file of ["package.json", "package-lock.json"]) {
      await copyFile(path.join(root, file), path.join(dir, file));
    }
    await symlink(path.join(root, "node_modules"), path.join(dir, "node_modules"), "dir")
      .catch(error => { if (error.code !== "EEXIST") throw error; });
  }
  const eventsPath = path.join(workspace, "events.jsonl");
  await writeFile(eventsPath, "");
  let modelRequests = 0;
  const provider = http.createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    modelRequests++;
    if (modelRequests > 30) {
      res.writeHead(429).end("probe call bound exceeded");
      return;
    }
    const user = body.messages?.findLast(message => message.role === "user");
    const scenario = /native-contract:(\w+)/.exec(JSON.stringify(user))?.[1] ?? "success";
    const finished = body.messages?.some(message => message.role === "tool");
    const name = scenario === "custom" ? "cronus_probe" : "bash";
    const args = name === "bash" ? {
      command: command(scenario), timeout: scenario === "timeout" ? 20 : 5000,
    } : {};
    if (!body.stream) {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        id: "local-contract", object: "chat.completion", created: 1, model: "probe",
        choices: [{ index: 0, message: { role: "assistant", content: "contract fixture" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({
      id: "local-contract", object: "chat.completion.chunk", created: 1, model: "probe",
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`;
    res.write(chunk(finished
      ? { role: "assistant", content: "contract fixture completed" }
      : { role: "assistant", tool_calls: [{
        index: 0, id: `contract-${scenario}`, type: "function",
        function: { name, arguments: JSON.stringify(args) },
      }] }));
    res.write(chunk({}, finished ? "stop" : "tool_calls"));
    res.end("data: [DONE]\n\n");
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(() => new Promise(resolve => provider.close(resolve)));
  const config = {
    plugin: [new URL("./opencode-plugin.mjs", import.meta.url).href],
    provider: {
      contract: {
        npm: "@ai-sdk/openai-compatible",
        name: "Local keyless contract fixture",
        options: { baseURL: `http://127.0.0.1:${provider.address().port}/v1` },
        models: { probe: { name: "Probe", limit: { context: 16384, output: 512 } } },
      },
    },
    model: "contract/probe",
    small_model: "contract/probe",
    permission: { bash: { "*": "allow", "*PROBE_DENY*": "deny", "*PROBE_ASK*": "ask" } },
    share: "disabled",
  };
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: home,
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_DATA_HOME: path.join(home, "data"),
    XDG_CACHE_HOME: path.join(home, "cache"),
    XDG_STATE_HOME: path.join(home, "state"),
    OPENCODE_CONFIG_DIR: path.join(home, "config-only"),
    OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
    OPENCODE_DISABLE_PROJECT_CONFIG: "true",
    OPENCODE_DISABLE_DEFAULT_PLUGINS: "true",
    OPENCODE_DISABLE_AUTOUPDATE: "true",
    OPENCODE_DISABLE_MODELS_FETCH: "true",
    OPENCODE_DISABLE_EXTERNAL_SKILLS: "true",
    OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER: "true",
  };
  const child = spawn("opencode", ["serve", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: workspace, env, stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  let url;
  child.stdout.on("data", data => {
    logs += data;
    url ??= /http:\/\/127\.0\.0\.1:\d+/.exec(logs)?.[0];
  });
  child.stderr.on("data", data => { logs += data; });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await once(child, "exit");
    }
  });
  for (let i = 0; i < 300 && !url && child.exitCode === null; i++) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(url, logs);
  const api = async (endpoint, body) => {
    const response = await fetch(`${url}${endpoint}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20000),
    }).catch(error => { throw new Error(`${endpoint}: ${error.message}\n${logs.slice(-4000)}`); });
    const text = await response.text();
    assert.ok(response.ok, `${response.status} ${text}\n${logs.slice(-3000)}`);
    return text ? JSON.parse(text) : undefined;
  };
  await api("/global/health");
  const ids = await api("/experimental/tool/ids");
  assert.ok(ids.includes("cronus_probe"), JSON.stringify(ids));
  const scenarios = {};
  let askedRequest;
  for (const scenario of ["custom", "success", "failed", "denied", "hookDenied", "ask", "timeout", "cancel"]) {
    const session = await api("/session", { title: `contract-${scenario}` });
    const pending = api(`/session/${session.id}/message`, {
      model: { providerID: "contract", modelID: "probe" },
      parts: [{ type: "text", text: `native-contract:${scenario}` }],
    });
    if (scenario === "ask") {
      for (let i = 0; i < 100 && !askedRequest; i++) {
        askedRequest = (await api("/permission")).find(request => request.sessionID === session.id);
        if (!askedRequest) await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.ok(askedRequest);
      assert.equal(askedRequest.permission, "bash");
      assert.equal(askedRequest.tool.callID, "contract-ask");
      await api(`/permission/${askedRequest.id}/reply`, { reply: "reject" });
    }
    if (scenario === "cancel") {
      for (let i = 0; i < 100; i++) {
        const events = await readFile(eventsPath, "utf8");
        if (events.split("\n").some(line => line && JSON.parse(line).kind === "shell-env"
          && JSON.parse(line).sessionID === session.id)) break;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      await api(`/session/${session.id}/abort`, {});
    }
    const result = await pending;
    const messages = await api(`/session/${session.id}/message`);
    const tools = messages.flatMap(message => message.parts).filter(part => part.type === "tool");
    assert.equal(tools.length, 1, JSON.stringify({ result, messages }));
    scenarios[scenario] = tools[0];
  }
  assert.equal(scenarios.custom.state.status, "completed");
  assert.equal(scenarios.custom.state.metadata.contract, true);
  assert.equal(scenarios.success.state.metadata.exit, 0);
  assert.equal(scenarios.failed.state.status, "completed");
  assert.equal(scenarios.failed.state.metadata.exit, 7);
  assert.equal(scenarios.denied.state.status, "error");
  assert.equal(scenarios.hookDenied.state.status, "error");
  assert.equal(scenarios.ask.state.status, "error");
  assert.equal(scenarios.timeout.state.status, "completed");
  assert.equal(scenarios.timeout.state.metadata.exit, null);
  assert.notEqual(scenarios.cancel.state.metadata?.exit, 0);
  const events = (await readFile(eventsPath, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.ok(events.some(event => event.kind === "loaded"));
  const after = events.filter(event => event.kind === "after" && event.tool === "bash");
  assert.equal(after.find(event => event.callID === "contract-success").metadata.exit, 0);
  assert.equal(after.find(event => event.callID === "contract-failed").metadata.exit, 7);
  assert.equal(after.some(event => ["contract-denied", "contract-hookDenied", "contract-ask"].includes(event.callID)), false);
  assert.equal(events.filter(event => event.kind === "legacy-permission-hook").length, 0);
  const commands = await api("/command");
  assert.ok(commands.some(command => command.name === "cronus"));
  const commandSession = await api("/session", { title: "native-command-contract" });
  const requestsBeforeCommand = modelRequests;
  await api(`/session/${commandSession.id}/command`, { command: "cronus", arguments: "status" });
  assert.ok(modelRequests > requestsBeforeCommand);
  const beforeBlockedCommand = modelRequests;
  const blockedCommand = await fetch(`${url}/session/${commandSession.id}/command`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ command: "cronus", arguments: "block" }),
  });
  assert.equal(blockedCommand.ok, false);
  assert.equal(modelRequests, beforeBlockedCommand);
  t.diagnostic(JSON.stringify({
    host: "opencode-ai@1.19.3",
    sdk: "@opencode-ai/plugin@1.19.3",
    realInstalledLoader: true,
    stimulus: "localhost fake OpenAI-compatible provider; no remote LLM or credentials",
    successfulExit: scenarios.success.state.metadata.exit,
    failedExit: scenarios.failed.state.metadata.exit,
    nonzeroToolState: scenarios.failed.state.status,
    permissionDeniedState: scenarios.denied.state.status,
    beforeHookDeniedState: scenarios.hookDenied.state.status,
    deniedAfterHookFired: false,
    legacyPermissionAskHookInvocations: 0,
    permissionAskedCallID: askedRequest.tool.callID,
    permissionReply: "reject",
    timeoutState: scenarios.timeout.state.status,
    timeoutExit: scenarios.timeout.state.metadata.exit,
    cancelledState: scenarios.cancel.state.status,
    cancelledMetadata: scenarios.cancel.state.metadata,
    nativeCommandRegistered: true,
    commandReturnContinuesModel: true,
    commandThrowStopsModel: true,
    modelRequests,
  }));
});
