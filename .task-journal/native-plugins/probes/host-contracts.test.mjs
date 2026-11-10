import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import {
  createAgentSession,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { tool } from "@opencode-ai/plugin";
import { loadExtensions } from "./node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js";

const probeRoot = path.dirname(fileURLToPath(import.meta.url));
const dshRoot = process.env.DSH_PROBE_SOURCE ?? "/Users/u0047928/Codes/deepseek-harness-master";
const shell = code => `rtk proxy node -e '${code}'`;

test("Pi installed TypeScript loader, commands, native nested bash hooks, denial, mutation, cancellation", async t => {
  const state = { commands: [], calls: [], results: [], executionEnds: [] };
  globalThis[Symbol.for("cronus.host-contract.pi")] = state;
  const agentDir = path.join(probeRoot, "isolated-home/pi");
  await mkdir(agentDir, { recursive: true });
  const extensions = await loadExtensions([
    path.join(probeRoot, "pi-extension.ts"),
    path.join(probeRoot, "pi-later-mutator.ts"),
  ], probeRoot);
  assert.deepEqual(extensions.errors, []);
  assert.equal(extensions.extensions.length, 2);
  const empty = () => ({ diagnostics: [] });
  const loader = {
    getExtensions: () => extensions,
    getSkills: () => ({ ...empty(), skills: [] }),
    getPrompts: () => ({ ...empty(), prompts: [] }),
    getThemes: () => ({ ...empty(), themes: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => "Keyless contract probe. No model calls.",
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources() {},
    async reload() {},
  };
  const { session } = await createAgentSession({
    cwd: probeRoot,
    agentDir,
    resourceLoader: loader,
    settingsManager: SettingsManager.inMemory({ compaction: { enabled: false } }),
    sessionManager: SessionManager.inMemory(probeRoot),
    tools: ["bash", "cronus_probe"],
  });
  t.after(() => {
    session.dispose();
    delete globalThis[Symbol.for("cronus.host-contract.pi")];
  });
  await session.bindExtensions({ mode: "print" });
  const runner = session.extensionRunner;
  assert.ok(runner.getToolDefinition("cronus_probe"));
  await runner.getCommand("cronus-probe").handler("status", runner.createCommandContext());
  assert.equal(state.commands[0].cwd, probeRoot);
  session.agent.state.messages = [{
    role: "assistant",
    content: [{ type: "toolCall", id: "cronus-parent", name: "cronus_probe", arguments: {} }],
    api: "openai-completions",
    provider: "keyless-fixture",
    model: "keyless-fixture",
    stopReason: "toolUse",
    timestamp: Date.now(),
    usage: {
      input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  }];

  const ctx = runner.createToolContext("cronus-parent", new AbortController().signal);
  const ok = await ctx.executeTool("bash", { command: shell('process.stdout.write("keyless-ok")') });
  assert.equal(ok.isError, false, JSON.stringify(ok));
  assert.equal(ok.result.structuredContent.exit_code, 0);
  assert.equal(state.executionEnds.at(-1).result.structuredContent.exit_code, 0);
  assert.equal(ok.result.structuredContent.output, "keyless-ok");
  assert.equal(state.calls[0].parentToolCallId, "cronus-parent");
  assert.equal(state.calls[0].toolCallId, "cronus-parent/1");

  const failed = await ctx.executeTool("bash", { command: shell("process.exit(7)") });
  assert.equal(failed.isError, true);
  assert.equal(failed.result.structuredContent.exit_code, 7);
  const denied = await ctx.executeTool("bash", { command: shell('throw Error("PROBE_DENY")') });
  assert.equal(denied.isError, true);
  assert.equal(denied.result.structuredContent, undefined);
  assert.match(JSON.stringify(denied.result.content), /host-contract denial/);
  assert.ok(state.executionEnds.some(event => event.toolCallId === "cronus-parent/3" && event.isError));
  assert.equal(state.results.some(event => event.toolCallId === "cronus-parent/3"), false);

  const mutated = await ctx.executeTool("bash", { command: shell('process.stdout.write("PROBE_MUTATE")') });
  assert.equal(mutated.isError, true);
  assert.equal(mutated.result.structuredContent.exit_code, 9);
  assert.match(state.calls.at(-1).input.command, /PROBE_MUTATE/);
  assert.equal(state.results.at(-1).input.command, shell("process.exit(9)"));
  const abort = new AbortController();
  abort.abort();
  const cancelled = await ctx.executeTool("bash", { command: shell("process.exit(0)") }, { signal: abort.signal });
  assert.equal(cancelled.isError, true);
  assert.equal(cancelled.result.structuredContent, undefined);
  const timedOut = await ctx.executeTool("bash", {
    command: shell("setInterval(()=>{},1000)"), timeout: 0.02,
  });
  assert.equal(timedOut.isError, true);
  assert.equal(timedOut.result.structuredContent, undefined);
  t.diagnostic(JSON.stringify({
    package: "@earendil-works/pi-coding-agent@1.5.1",
    realInstalledLoader: true,
    nativeNestedDispatcher: true,
    successfulExit: ok.result.structuredContent.exit_code,
    failedExit: failed.result.structuredContent.exit_code,
    deniedIsError: denied.isError,
    denialToolResultHookObserved: state.results.some(event => event.toolCallId === "cronus-parent/3"),
    denialExecutionEndObserved: true,
    laterMutationExit: mutated.result.structuredContent.exit_code,
    preAbortedIsError: cancelled.isError,
    timedOutIsError: timedOut.isError,
  }));
});

test("DSH built native Cordis loader, monotonic guards, missing-approval denial, worker-thread nested guards", async t => {
  const requireDsh = createRequire(path.join(dshRoot, "packages/core/tools/package.json"));
  const dsh = name => import(pathToFileURL(requireDsh.resolve(name)).href);
  const { Context } = await dsh("@deepseek-ai/cordis");
  const { default: SystemPrompt } = await dsh("@deepseek-ai/dsh-system-prompt");
  const { default: ToolRuntime, defineTool } = await dsh("@deepseek-ai/dsh-tools");
  const workerModule = path.join(dshRoot, "packages/code-runtime/code-runtime-worker-thread/lib/index.js");
  const { default: WorkerThreadCodeRuntime } = await import(pathToFileURL(workerModule).href);
  const ctx = new Context();
  const fibers = [];
  t.after(async () => {
    for (const fiber of fibers.reverse()) await fiber.dispose();
  });
  for (const [plugin, config] of [
    [SystemPrompt, undefined],
    [ToolRuntime, { mode: "both" }],
    [WorkerThreadCodeRuntime, { computeMs: 2000, maxWallMs: 5000 }],
  ]) {
    const fiber = ctx.plugin(plugin, config);
    fibers.push(fiber);
    await fiber;
  }
  let bodies = 0;
  const observed = [];
  const guards = [];
  const fork = ctx.plugin({
    name: "cronus-contract-probe",
    inject: ["tools"],
    apply(inner) {
      inner.tools.register(defineTool({
        name: "cronus_probe",
        description: "Keyless canonical output probe",
        parameters: { text: { type: "string", required: true } },
        output: {
          schema: { type: "string" },
          render: (_args, value) => [{ type: "text", text: value }],
        },
        async execute(args) {
          bodies++;
          return args.text;
        },
      }));
      inner.tools.guard(exec => {
        guards.push({ name: exec.name, callId: exec.callId, nested: exec.parent !== undefined });
        return exec.name === "cronus_probe" && exec.arguments.text === "deny"
          ? "host-contract guard denial"
          : undefined;
      });
      inner.on("tools/result", (exec, result) => {
        observed.push({ exec, result });
        assert.ok(Object.isFrozen(result));
        if (!result.isError && typeof result.value === "object" && result.value !== null) {
          assert.ok(Object.isFrozen(result.value));
        }
      });
    },
  });
  await fork;
  ctx.on("tools/pre-execute", async (exec, next) => exec.arguments.text === "ask"
    ? { kind: "ask", reason: "contract probe approval" }
    : next());
  ctx.on("tools/pre-execute", async (exec, next) =>
    exec.arguments.text === "deny" || exec.arguments.command?.includes("PROBE_DENY")
      ? { kind: "allow" }
      : next());
  const exec = (args, name = "cronus_probe") => ctx.tools.execute({
    callId: `probe-${observed.length}`,
    name,
    arguments: args,
    signal: new AbortController().signal,
  });
  const ok = await exec({ text: "ok" });
  assert.equal(ok.isError, false);
  assert.equal(ok.value, "ok");
  const denied = await exec({ text: "deny" });
  assert.equal(denied.isError, true);
  assert.equal(bodies, 1);
  const unavailable = await exec({ text: "ask" });
  assert.equal(unavailable.isError, true);
  assert.equal(bodies, 1);
  const nested = await exec({
    code: 'return await tools.cronus_probe({text:"deny"})',
    description: "Probe nested tool policy",
  }, "run_code");
  assert.equal(nested.isError, true);
  assert.ok(guards.some(event => event.name === "cronus_probe" && event.nested));
  assert.equal(bodies, 1);
  const nestedOk = await exec({
    code: 'return await tools.cronus_probe({text:"nested-ok"})',
    description: "Probe successful nested execution",
  }, "run_code");
  assert.equal(nestedOk.isError, false);
  assert.match(JSON.stringify(nestedOk.value), /nested-ok/);
  assert.equal(bodies, 2);
  for (const [module, config] of [
    ["packages/subprocess/subprocess-local/lib/index.js", undefined],
    ["packages/shell/bash-local/lib/index.js", { cwd: probeRoot, graceMs: 100 }],
    ["packages/shell/shell-env/lib/index.js", { dshHome: path.join(probeRoot, "isolated-home/dsh") }],
    ["packages/shell/tool-bash/lib/index.js", { enableRunInBackground: false }],
  ]) {
    const loaded = await import(pathToFileURL(path.join(dshRoot, module)).href);
    const fiber = ctx.plugin(loaded.default ?? loaded, config);
    fibers.push(fiber);
    await fiber;
    if (ctx.get("subprocess")) {
      ctx.subprocess.internals = { spillDir: path.join(probeRoot, "isolated-home/dsh") };
    }
  }
  await mkdir(path.join(probeRoot, "isolated-home/dsh"), { recursive: true });
  const shellGuard = ctx.tools.guard(execution => execution.name === "bash"
    && execution.arguments.command.includes("PROBE_DENY") ? "shell denied" : undefined);
  const bashExec = (command, extra = {}) => ctx.tools.execute({
    callId: `bash-${observed.length}`,
    name: "bash",
    arguments: { command, description: "Probe exact native shell result", workdir: probeRoot, ...extra.arguments },
    signal: extra.signal ?? new AbortController().signal,
  });
  const bashOk = await bashExec(shell('process.stdout.write("keyless-dsh")'));
  assert.equal(bashOk.isError, false, JSON.stringify(bashOk));
  assert.equal(bashOk.value.exitCode, 0);
  assert.equal(bashOk.value.kind, "foreground");
  assert.equal(bashOk.value.stdout.text, "keyless-dsh");
  const bashFailed = await bashExec(shell("process.exit(7)"));
  assert.equal(bashFailed.isError, false);
  assert.equal(bashFailed.value.exitCode, 7);
  const bashDenied = await bashExec(shell('throw Error("PROBE_DENY")'));
  assert.equal(bashDenied.isError, true);
  assert.equal("value" in bashDenied, false);
  const nestedBashDenied = await exec({
    code: `return await tools.bash(${JSON.stringify({
      command: shell('throw Error("PROBE_DENY")'),
      description: "Probe nested native shell guard",
      workdir: probeRoot,
    })})`,
    description: "Probe worker shell guard",
  }, "run_code");
  assert.equal(nestedBashDenied.isError, true);
  assert.ok(guards.some(event => event.name === "bash" && event.nested));
  const bashTimedOut = await bashExec(shell("setInterval(()=>{},1000)"), { arguments: { timeoutMs: 20 } });
  assert.equal(bashTimedOut.isError, false);
  assert.equal(bashTimedOut.value.timedOut, true);
  assert.equal(bashTimedOut.value.exitCode, null);
  const abort = new AbortController();
  abort.abort();
  const bashCancelled = await bashExec(shell("process.exit(0)"), { signal: abort.signal });
  assert.equal(bashCancelled.isError, true);
  assert.equal(bashCancelled.error.info.code, "ABORTED_BEFORE_DISPATCH");
  const runningAbort = new AbortController();
  const timer = setTimeout(() => runningAbort.abort(), 50);
  let runningCancelled;
  try {
    runningCancelled = await bashExec(shell("setInterval(()=>{},1000)"), { signal: runningAbort.signal });
  } finally {
    clearTimeout(timer);
  }
  assert.equal(runningCancelled.isError, true);
  assert.equal(runningCancelled.error.info.code, "ABORTED");
  shellGuard();
  await fork.dispose();
  assert.equal(ctx.tools.get("cronus_probe"), undefined);
  t.diagnostic(JSON.stringify({
    source: dshRoot,
    snapshot: "4c9eaa77503855e92f8ec0fc0da15548ee396ce7",
    buildVersion: "0.1.0-rc.5",
    loader: "real Cordis ctx.plugin() against built local packages",
    codeRuntime: "real worker-thread (not fake binding)",
    nestedGuardDenied: nested.isError,
    missingApprovalDenied: unavailable.isError,
    nativeShellExit: bashOk.value.exitCode,
    nonzeroShellExit: bashFailed.value.exitCode,
    nonzeroShellIsError: bashFailed.isError,
    timedOutShellIsError: bashTimedOut.isError,
    timedOut: bashTimedOut.value.timedOut,
    preAbortedCode: bashCancelled.error.info.code,
    runningAbortedCode: runningCancelled.error.info.code,
    nestedNativeShellGuardDenied: nestedBashDenied.isError,
    frozenResults: observed.length,
    disposalUnregistersTool: true,
  }));
});

test("OpenCode published tool factory smoke (not host loader or permission integration)", async () => {
  const definition = tool({
    description: "Keyless shape probe",
    args: { operation: tool.schema.enum(["status"]) },
    async execute(args, ctx) {
      await ctx.ask({ permission: "bash", patterns: ["exact-check"], always: [], metadata: {} });
      return { output: args.operation, metadata: { exit: 0 } };
    },
  });
  assert.equal(definition.args.operation.parse("status"), "status");
  let asked = false;
  const result = await definition.execute({ operation: "status" }, {
    ask: async () => { asked = true; },
  });
  assert.equal(asked, true);
  assert.equal(result.metadata.exit, 0);
});

test("DSH isolated native bundle/profile loader and direct human command registry", async t => {
  const home = path.join(probeRoot, "isolated-home/dsh-profile");
  const profileDir = path.join(home, "profiles/contract");
  await mkdir(path.join(profileDir, "node_modules"), { recursive: true });
  await symlink(path.join(probeRoot, "dsh-bundle"),
    path.join(profileDir, "node_modules/cronus-host-contract-dsh-fixture"), "dir")
    .catch(error => { if (error.code !== "EEXIST") throw error; });
  await writeFile(path.join(profileDir, "package.json"), JSON.stringify({
    name: "dsh-profile-contract",
    private: true,
    dsh: { profile: { bundles: ["cronus-host-contract-dsh-fixture"] } },
  }));
  const providers = [
    ["system-prompt", "packages/core/system-prompt/lib/index.js"],
    ["tools", "packages/core/tools/lib/index.js"],
    ["commands", "packages/interaction/commands/lib/index.js"],
  ].map(([id, name]) => ({ id, name: path.join(dshRoot, name) }));
  await writeFile(path.join(profileDir, "cordis.patch.yml"), JSON.stringify([{ insert: providers }]));
  const rootConfig = path.join(profileDir, "cordis.yml");
  await writeFile(rootConfig, "[]\n");
  const { boot, loadProfile, composeEntries } = await import(
    pathToFileURL(path.join(dshRoot, "packages/boot/app-boot/lib/index.js")).href
  );
  const profile = loadProfile("contract-probe", "contract", path.join(dshRoot, "apps/cli/package.json"), home);
  assert.equal(profile.layers[0].packageName, "cronus-host-contract-dsh-fixture");
  const layers = [...profile.layers.map(layer => layer.patches), profile.patches];
  assert.equal(composeEntries(layers).length, 4);
  const ctx = await boot("contract-probe", rootConfig, layers.flat());
  t.after(() => ctx.fiber.dispose());
  assert.ok(ctx.tools.get("cronus_profile_probe"));
  const toolResult = await ctx.tools.execute({
    callId: "profile-call",
    name: "cronus_profile_probe",
    arguments: {},
    signal: new AbortController().signal,
  });
  assert.equal(toolResult.value, "profile-loaded");
  const log = [];
  const agent = {
    session: {
      header: { id: "profile-contract-session", cwd: probeRoot },
      append(type, data) { log.push({ type, data }); },
    },
  };
  const commandResult = await ctx.commands.execute(agent, "/cronus-probe status", new AbortController().signal);
  assert.equal(commandResult.result.kind, "success");
  assert.equal(commandResult.result.text, "status");
  assert.deepEqual(log.map(event => event.type), ["command/run", "command/done"]);
  t.diagnostic(JSON.stringify({
    profileLoader: "real loadProfile() + app-boot boot() + native Loader",
    bundleManifest: "dsh.bundle.patch",
    profileManifest: "dsh.profile.bundles",
    nativeCommand: "/cronus-probe status",
    commandResult: commandResult.result,
    modelCalls: 0,
    isolation: "explicit repo-local home; no user profile reads",
  }));
});
