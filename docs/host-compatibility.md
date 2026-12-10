# Native host compatibility

## Implemented adapter evidence

The T0 contracts below are historical probes, not the whole product claim.
Subsequent checks use the emitted self-contained Cronus adapters:

| Host | Product integration exercised | Remaining boundary |
| --- | --- | --- |
| Pi `1.5.1` | Actual autodiscovery in CommonJS/ESM projects and SDK native dispatch: human controls, denied activation guard, real Git inventory in whitespace-suffixed worktrees, TypeScript edit, denied shell, actual bash, L1 completion and L2 with three human review receipts | Synthetic assistant stimulus, no provider/model call; arbitrary permission extensions/user shell not certified |
| DSH local rc.5 | CLI-owned native named-profile install, unchanged YAML through `loadProfile`/composition/Loader, commands, denied activation guard, real Git inventory, guarded TypeScript edit, actual bash, L1/L2 human-review completion and owned uninstall | Minimal agent/session fixture; no full model/approval UI turn; rc.5 publishing gap remains |
| OpenCode `1.19.3` | Emitted `.js` autodiscovery; real tool loop with denied activation guard, actual Git inventory, TypeScript edit, denied shell, actual bash and L1/L2 completion; two/five matching native allow-once receipts; native inventory permission-denial negative case | Fourteen/seventeen localhost scripted-provider requests for L1/L2; permission API replies, not real-human UI clicks; no remote LLM |
| OpenCode `2.5.1` | Packaged `/server` plugin in a real CLI tool loop; L1/L2 completion, guard and inventory probes, shell checks, manual-once controls, permission denial and session recovery; CLI-installed project plugin autodiscovery | Local workspace and scripted localhost provider; permission API replies, not real-human UI clicks; Code Mode is blocked during managed runs |
| Copilot CLI `1.0.106` | Direct extension-surface tests against the emitted `extension.mjs` factory: tool registration, `/cronus` prompt interception via `onUserPromptSubmitted`, denied/claimed activation guard and inventory probes, scoped edit, real child-process bash verification check, denied/failed shell paths through `onPreToolUse`/`onPostToolUseFailure`, full L1 completion and `onSessionEnd` ownership release | No live `copilot` CLI process or interactive permission UI; `tool.execution_complete` correlation is driven by a fake session event emitter, not the real SDK transport; `cronus_knowledge` accept/deprecate not separately exercised |

Adapter boundary cases also cover nonzero/null exits, denial/error events,
command/cwd mutation or missing proof, cancelled/mismatched/automatic/permanent
permissions, revision changes, ownership and disposal. Native L2 uses human
reviews; independent-agent reviewer dispatch, L3+ remote delivery and hostile
plugin containment are not implemented. Supported pins are exact, not ranges.
The OpenCode `2.5.1` adapter correlates the final shell command, working
directory and exit events with the native invocation; missing or ambiguous
evidence cannot pass. Doctor does not probe live hooks.

The installer owns new autodiscovery files or a new DSH profile patch. It never
merges existing user JSONC/YAML. Explicit overlay mode is an opt-in launch flag,
not automatic profile registration. Doctor is filesystem/version diagnostics,
not a live-hook capability probe.

## Optional knowledge branch evidence

Verified 2026-11-12 against the same exact host pins. The new
`cronus_knowledge` tool is separate from the six delivery-transition tools;
knowledge policy is off unless explicitly enabled. None of these checks
certifies model judgment, semantic usefulness, complete secret detection,
host-wide isolation, global memory, or automatic documentation changes.

| Host | Knowledge flow exercised | Evidence limits |
| --- | --- | --- |
| Pi `1.5.1` | Emitted extension autodiscovery and actual SDK L1/L2 dispatch in whitespace-suffixed worktrees; proposal, forged/premature acceptance denial, terminal write-authority denial, human acceptance, explicit maintenance, scoped lookup and deprecation | Synthetic assistant stimulus; no provider/model call |
| DSH local rc.5 | `scripts/smoke-dsh.js --knowledge` with and without `--l2`: native profile installation, actual guard/shell checks, proposal, premature/agent acceptance denial, human decisions, maintenance, lookup and deprecation | Minimal native agent fixture; rc.5 publishing gap unchanged |
| OpenCode `1.19.3` | `scripts/smoke-opencode.js --knowledge` with and without `--l2`: actual CLI tool loop, six/nine matching manual-once permission receipts, proposal, terminal write denial, acceptance, maintenance, applicable lookup and deprecation | 22/25 localhost scripted-provider requests; permission API replies, not human UI clicks; no remote model |
| OpenCode `2.5.1` | `scripts/smoke-opencode-v2.js`: L1/L2 native tool loops and knowledge flow | Localhost scripted provider and permission API replies; no remote model or human UI clicks |
| Copilot CLI `1.0.106` | `cronus_knowledge` is registered with `skipPermission: true` alongside the six delivery tools and dispatches through the same shared `NativeSession.knowledgeTool()` already covered by core knowledge tests | Not separately driven end to end (propose/accept/lookup/deprecate) through the Copilot extension surface itself |

Adapter tests also reject permanent knowledge approval and target changes
during the OpenCode permission prompt. Core tests cover zero-candidate
completion, immutable final evidence, corrupt/fabricated source artifacts,
source-bound human previews, original-request replay, storage faults and writer
contention, historical sources after owner replacement, stale applicability
renewal, and resumed-host original inventory provenance.

Rebuild emitted adapters before host tests. `pnpm run pack` exercises clean
packaged imports and Pi discovery; knowledge smoke flags exercise the shipped
native tool branch rather than treating successful packaging as runtime proof.

Managed activation is now a live capability probe: no plan/edit can advance
until actual native guard denial and shell inventory results bind to the current
host/session, invocation, command, root and frozen inputs. Initial staged and
untracked user metadata is preserved separately from Cronus-generated evidence.
Recovery re-probes the new bridge without replacing that original inventory.
Unavailable reviewer/containment backends and host-owned cancellation are
recorded explicitly; this is not a host-wide capability catalogue.

Reproduction and workflow:
[`native-plugins.md`](native-plugins.md), `scripts/smoke-dsh.js`,
`scripts/smoke-opencode.js`, and `pnpm run pack`. Source-only journal/probe
links below are not shipped in the npm distribution.

## T0 contract observations

Observed 2026-11-10, macOS, Node `24.14.0`, pnpm `10.30.3`.
These are exact-version contracts, not a certified version range or hostile-plugin
containment claim. Probe code lives in
[`../.task-journal/native-plugins/probes/`](../.task-journal/native-plugins/probes/);
machine-readable results:
[`host-probes.json`](../.task-journal/native-plugins/host-probes.json).

## Pins and evidence levels

| Host | Exact target | Evidence |
| --- | --- | --- |
| Pi | `@earendil-works/pi-coding-agent@1.5.1`, `typebox@1.3.27` | Published package's real TS loader, SDK session, native nested bash dispatcher, command registration, hooks, denial, mutation, timeout and pre-abort. |
| OpenCode | Installed `opencode-ai@1.19.3`, `@opencode-ai/plugin@1.19.3`, SDK `1.19.3`, Zod `4.1.8` | Real installed CLI server loads plugin, registers tool/command, executes native bash, denies permission, rejects ask, times out and cancels. Local fake-provider HTTP/SSE responses supply tool-call stimuli; no remote LLM or credentials. |
| DSH | Installed source-backed CLI `0.1.0-rc.5`; checkout `4c9eaa77503855e92f8ec0fc0da15548ee396ce7`; local `@deepseek-ai/dsh-tools@0.1.0-rc.5`, `@deepseek-ai/dsh-commands@0.1.0-rc.5`, `@deepseek-ai/cordis@4.0.1` | Real built Cordis/tool packages, native bundle/profile loader, native command registry, actual local shell and actual worker-thread Code Mode. Source checkout read-only. |

**DSH publishing gap:** npm returns E404 for `@deepseek-ai/dsh@0.1.0-rc.5`
and `@deepseek-ai/dsh-tools@0.1.0-rc.5`. Do not publish a clean-install claim
based on this local host. The actual published `dsh-tools@0.1.0-rc.7` tarball
was inspected: it exports `defineTool`, mandatory canonical `output`, synchronous
`guard`, `tools/pre-execute`, `tools/result`, and `execute`. Its peers reference
`^0.1.0-rc.7`; it also adds fields beyond the local snapshot. **rc.7 runtime
integration was not tested.** Do not silently substitute it or accept a broad
host peer range. Built-file SHA-256 values bind the local evidence in JSON;
the checkout was not rebuilt to prove source/build identity.

Pi requires Node `>=22.19.0`. Its package root exports types, `ExtensionRunner`,
`createAgentSession`, `SessionManager`, etc.; `loadExtensions` itself is an
internal installed-file export, not an exported package subpath. Probes use that
real loader directly to avoid discovering user configuration.

## Shell observation: code-ready mapping

No verification success comes from model text, tool completion alone, or
`isError === false` alone. Match the frozen command, resolved cwd, native call
identity, session, and current input revision; require a numeric zero exit.

| Contract | Pi 1.5.1 | DSH local rc.5 | OpenCode 1.19.3 |
| --- | --- | --- | --- |
| Canonical tool | `bash` | `bash` | `bash` (even when configured shell is PowerShell/cmd) |
| Arguments | `{command: string, timeout?: number}`; timeout **seconds** | `{command: string, description: string, workdir?: string, timeoutMs?: number, run_in_background?: boolean, sandbox_permissions?: string, justification?: string}` | `{command: string, workdir?: string, timeout?: number}`; timeout **milliseconds**; no required description |
| Pre-hook ID | `event.toolCallId`; optional `parentToolCallId` | `exec.callId`; opaque `exec.token`; optional parent token | `{sessionID, callID, tool}` |
| Post arguments | `tool_result.input` reflects later pre-hook mutations | `exec.arguments` is deep-frozen | `tool.execute.after` input has final `args` |
| Numeric exit | `event.structuredContent.exit_code` | `result.value.exitCode` when `!result.isError` and value is foreground bash result | after-hook `output.metadata.exit`; persisted tool part `state.metadata.exit` |
| Failure semantics | Exit 7 → `isError:true`, structured exit 7 | Exit 7 → **`isError:false`**, value exit 7 | Exit 7 → **`state.status:"completed"`**, metadata exit 7 |
| Denied | `tool_execution_end.isError:true`, no structured exit; **no `tool_result` hook** | `isError:true`, **no `value`** | Tool part `state.status:"error"`; **no after-hook** |
| Timeout | `isError:true`, no structured exit | May be `isError:false`, `value.timedOut:true`, exit null | May be `status:"completed"`, `metadata.exit:null` |
| Cancellation | AbortSignal; error result, no usable exit | `ABORTED_BEFORE_DISPATCH` or `ABORTED` error code; async work is joined cooperatively | `ctx.abort` for custom tools; host session abort; native bash observed `status:"completed"`, exit null |

DSH foreground canonical value additionally contains
`{kind:"foreground", signal, timedOut, aborted, timeoutMs, stdout:{text,truncated,spillPath?}, stderr:{...}, sandbox?:{mode,denied,enforcement?,runnerFailed?}}`.
A foreground result requires exit zero **and** no timeout, abort, signal,
sandbox denial or runner failure. `{kind:"background",jobId}` is not check
completion; reject background mode for verification.

Pi's `details` contains truncation/spill presentation, **not exit code**.
Its `structuredContent` includes
`{output,truncated,full_output_path?,exit_code,wall_time_seconds}`.
Use exported `isToolCallEventType("bash", event)` to narrow Pi arguments;
`event.toolName === "bash"` alone does not narrow the overlapping custom-tool
union. Runtime-check structured JSON fields before consuming them.
Pi denial **skips `tool_result`**. Always reconcile native
`tool_execution_end`:
`{toolCallId,toolName,result,isError,durationMs?,parentToolCallId?}`.
Its `result.structuredContent.exit_code` contains the numeric exit for actual
completed bash execution. `durationMs` is absent when the tool did not run.
Correlate cached pre/final input by call ID; do not double-complete from both
result and terminal hooks.
OpenCode has no boolean `isError` in the v1 after-hook output. Never infer
numeric exit from either host's rendered text.

### Cwd identity

- **Pi:** stock bash resolves from tool context `ctx.cwd` (fallback: factory
  cwd). Bash accepts no `cwd` argument. A trusted `spawnHook`, command prefix,
  overridden bash tool, or command-internal `cd` can change this; the event
  alone is not proof against an overridden tool implementation.
- **DSH:** relative `workdir` resolves against canonical
  `exec.agent.session.header.cwd`; a resolved sandbox-policy `workspaceRoot`
  wins as base. Without explicit workdir, use that session root, then executor
  configured cwd / process cwd as fallback. Prefer an explicit absolute workdir
  for queued checks and reject unknown resolution/provider compositions.
- **OpenCode:** `workdir` resolves against plugin/instance `directory`, not
  `process.cwd()` or necessarily worktree root. `shell.env` receives
  `{cwd,sessionID?,callID?}` immediately before native spawn: correlate it to
  the call to confirm actual resolved cwd. Permission rejection occurs before
  this event. Hooks may throw to prevent dispatch.

### Native dispatch versus bypasses

- **Pi:** `ExtensionToolContext.executeTool(name,args,{signal?,onUpdate?})`
  returns `Promise<AgentToolCallOutcome>` with `{result,isError,...}` and uses
  the same validation/hooks/permission path. It exists **only in registered
  tool execution contexts**, not slash-command/event contexts; an active
  assistant-message context is required. Nested IDs are `<parent>/<n>`.
  The probe supplies a synthetic assistant message, then uses the real session
  dispatcher. `pi.exec()` and raw `createBashTool().execute()` are not safe
  substitutes.
- **DSH:** public
  `ctx.tools.execute({callId: CallId(...),name:"bash",arguments,signal,agent?,parent?})`
  runs the native pipeline. Forward the real agent and signal. Approval `ask`
  without an agent cannot be granted. **Do not call `ctx.shell.run()` directly**
  as a verifier dispatch bridge; that skips tool policy.
- **OpenCode:** no permission-preserving v1 plugin shell-dispatch API was
  established. `$` is raw shell execution. `client.session.shell()` is the
  *user shell* API, not the model tool pipeline: tagged source shows no tool
  pre/post hooks or permission request, and it discards numeric exit metadata.
  Do not use it to run a verifier. Schedule exact work and observe genuine
  model-issued native bash instead.

## Pi adapter surface

Use the **`typebox`** package at this pin, not `@sinclair/typebox`.

```ts
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export default function cronus(pi: ExtensionAPI) {
  pi.registerCommand("cronus", {
    description: "Human Cronus controls",
    async handler(raw, ctx) {
      // Parse start/approve/review here; never expose them as model tools.
      // ctx.sessionManager.getSessionId(), ctx.cwd, ctx.hasUI are available.
    },
  });
  pi.registerTool({
    name: "cronus_status",
    label: "Cronus status",
    description: "Read managed delivery status",
    parameters: Type.Object({}),
    async execute(toolCallId, args, signal, onUpdate, ctx) {
      return { content: [{ type: "text", text: "status" }], details: {} };
    },
  });
  pi.on("tool_call", (event, ctx) => {
    // event: {type,toolName,toolCallId,parentToolCallId?,input}
    // Return {block:true,reason:"..."} on denial; otherwise undefined.
  });
  pi.on("tool_result", (event, ctx) => {
    // event: {toolName,toolCallId,input,content,details,structuredContent?,isError}
  });
  pi.on("tool_execution_end", (event, ctx) => {
    // Includes denied calls omitted from tool_result; result is nested here.
    // {toolName,toolCallId,result,isError,durationMs?,parentToolCallId?}
  });
}
```

`pi.on` returns a disposer; `registerTool`/`registerCommand` return void.
`ctx.ui.confirm(title,message,opts?)` returns `Promise<boolean>`; inspect
`ctx.hasUI` first and fail closed in headless mode. No built-in universal
permission service is exported; permission extensions participate in tool
hooks. Model-issued tools and native nested tools share them.

**Mutation constraint:** `tool_call.input` is mutable, later handlers see earlier
mutations, and input is **not revalidated** afterward. The probe observes an
initial command requesting exit zero replaced by a later extension with exit 9.
Snapshot pre-input and match final `tool_result.input` before accepting check
evidence. `tool_result` itself is transformable, not an immutable final audit
notification. Trusted extension composition remains an assumption. User `!`
shell uses separate `user_bash` surface; it was not certified by these tests.

## DSH adapter surface

DSH's scoped Cordis is **not Cronus's unscoped `cordis`**. Keep host contexts
inside the adapter. Importing tool/command augmentation types is necessary
when TypeScript needs their context properties.

```ts
import type { Context } from "@deepseek-ai/cordis";
import { defineTool } from "@deepseek-ai/dsh-tools";
import type {} from "@deepseek-ai/dsh-commands";

export const name = "cronus";
export const inject = ["tools", "commands"];
export function apply(ctx: Context) {
  ctx.commands.register({
    name: "cronus",
    description: "Human Cronus controls",
    handler({ commandId, agent, rawInput, signal }) {
      return { kind: "success", text: "status" };
    },
  });
  ctx.tools.register(defineTool({
    name: "cronus_status",
    description: "Read managed delivery status",
    parameters: {},
    output: {
      schema: { type: "string" },
      render: (_args, value) => [{ type: "text", text: value }],
    },
    async execute(args, exec) { return "status"; },
  }));
  ctx.tools.guard(exec => {
    // SYNCHRONOUS string reason denies; undefined preserves permission.
    return undefined;
  });
  ctx.on("tools/pre-execute", async (exec, next) => {
    // Async policy may return {kind:"deny",reason}, {kind:"ask",reason?},
    // or {kind:"allow"}. Observe exec.signal and delegate when unowned.
    return next();
  });
  ctx.on("tools/result", (exec, result) => {
    // Deep-frozen final outcome; result.value exists only on success.
  });
}
```

`register`, `guard`, and `commands.register` return effect-scoped disposers;
plugin-fiber unload removes registrations. Raw tool registration requires
`parameters` JSON Schema plus mandatory `output:{schema,render}`. `defineTool`
uses the native parameter DSL; explicit object DSL schemas must declare
`additionalProperties`. A body returns **canonical JSON**, not a Pi-style
`{content,details}` envelope.

`guard: (Readonly<ToolExecution>) => string | undefined` runs **after**
reorderable async pre-execute approvals; an async function is not a guard.
Input and call identity are frozen. Monotonic guard denial cannot be undone by
a later pre-policy listener. Actual worker-thread `run_code` nested calls to
both custom tool and native bash hit the same guards. Parent correlation is an
opaque token, not a string call ID.

Approval API:
`ctx.approval.request({agent,toolName,callId?,reason?,signal?})` returns
`"allowed-once" | "rejected" | "cancelled" | "unavailable"`.
It requires an **open agent turn** and records asked/decided audit events.
Missing service/channel or missing agent fails closed. Answerers use
`ctx.on("approval/request", async (request,next) => outcome)`.
The probe tests missing-service denial, not an actual human approval UI.
`tools/result` listeners are observe-only and asynchronous promises are **not
awaited**; queue durable evidence updates and await reconciliation before final
delivery. Canonical `value` is execution-local, not automatically durable
transcript evidence.

### Native DSH packaging/profile format

The adapter package must declare a **bundle**, otherwise `dsh plugin add`
installs it only as a library and activates nothing:

```json
{
  "name": "@cronus/dsh",
  "type": "module",
  "main": "./dist/index.js",
  "files": ["dist", "cordis.patch.yml"],
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } }
}
```

```yaml
# cordis.patch.yml inside adapter package
- insert:
    - id: cronus
      name: "@cronus/dsh"
```

`dsh plugin --profile NAME add PACKAGE` initializes/maintains
`$DSH_HOME/profiles/NAME/package.json` with ordered
`dsh.profile.bundles`; `@deepseek-ai/dsh-base` comes first. The profile's own
`cordis.patch.yml` follows bundle layers, then the home-level patch, then
explicit `--patch` overlays. A patch replaces an entire row `config` value,
not a deep merge. Bare package rows resolve from the profile's module context;
the launcher maintains installation-owned fallback links. Local standalone
`--patch` rows may name an **absolute module path**.

The real probe constructs only a repository-local profile, resolves its
`dsh.bundle.patch`, boots native Loader with `app-boot.boot()`, registers a tool
and `/cronus-probe`, invokes the command through `ctx.commands.execute`, and
observes paired `command/run` / `command/done`. It does **not** run the user's
CLI wrapper, dump any composed config, or exercise the pnpm-forwarding
`dsh plugin add` command. Profile installation itself still needs an adapter
tarball clean-install test.

## OpenCode adapter surface

```ts
import { tool, type Plugin } from "@opencode-ai/plugin";

const Cronus: Plugin = async ({ client, directory, worktree }) => ({
  tool: {
    cronus_status: tool({
      description: "Read managed delivery status",
      args: { operation: tool.schema.enum(["status"]) },
      async execute(args, ctx) {
        // ctx: sessionID,messageID,agent,directory,worktree,abort,metadata,ask
        // await ctx.ask({permission,patterns,always,metadata}) rejects on denial.
        return { output: "status", metadata: { managed: true } };
      },
    }),
  },
  async config(config) {
    config.command ??= {};
    config.command.cronus ??= {
      description: "Human Cronus controls",
      template: "Cronus command: $ARGUMENTS",
    };
  },
  async "command.execute.before"({ command, sessionID, arguments: raw }, output) {
    // output.parts is mutable. No handled/cancel return value exists.
  },
  async "tool.execute.before"({ tool, sessionID, callID }, { args }) {
    // Throw on denial. args is mutable; later plugins may change it.
  },
  async "tool.execute.after"({ tool, sessionID, callID, args }, output) {
    // output: {title:string,output:string,metadata:any}; no isError field.
  },
  async "shell.env"({ cwd, sessionID, callID }, output) {
    // Actual resolved cwd immediately before spawn.
  },
  async event({ event }) {
    // Reconcile error/cancelled native tool parts here.
  },
});
export default Cronus;
```

`tool()` takes a Zod **raw shape**, not JSON Schema or a pre-wrapped Zod object.
`execute` returns a string or `{output,title?,metadata?,attachments?}`.
Context `ask({permission,patterns,always,metadata}):Promise<void>` is the
permission bridge for a custom tool; a denial throws.

`PluginModule={id?,server:Plugin}` is also exported at this pin; plain default
async factory remains accepted. Legacy module loading iterates exported
values as plugins: do not export unrelated helper constants/functions from
the entry module. `.`, `./tool` are public runtime exports; `Plugin` is a type.

**Command limitation:** `config.command` registers template commands and
`command.execute.before` observes their invocation. The real probe confirms
that returning normally continues to a model prompt; throwing stops it with
an error. There is **no v1 handled-result API**. The hook has no human-origin
field. Do not equate its existence with a clean model-free, human-authenticated
approval channel. Human control routing needs an explicit supported UI path,
or an honestly labeled command interception/error strategy. Do not make a
model tool approve/start to work around this limitation.

**Permission/error observation:** the declared legacy `"permission.ask"` hook
does not run in the tested modern permission path, even for an actual ask and
rejection. Observe `permission.asked` / `permission.replied` events instead;
`permission.asked.properties.tool` identifies `{messageID,callID}`.
Tool errors/denials skip `tool.execute.after`; observe
`message.part.updated` tool parts and correlate `part.sessionID`,
`part.callID`, `part.tool`, `part.state.input`. Error state carries `error`,
not a numeric exit. Reconcile outstanding claimed checks on session abort,
idle, disposal and missing terminal observations.

## Copilot adapter surface

```ts
import { joinSession } from "@github/copilot-sdk/extension";
import type { Tool, SessionHooks } from "@github/copilot-sdk";

const tools: Tool[] = [
  {
    name: "cronus_status",
    description: "Read managed delivery status",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    skipPermission: true, // Delivery tools never prompt; governance is a hook, not a permission.
    handler: (args, invocation) => {
      // invocation: {sessionId, toolCallId, toolName, arguments}
    },
  },
];

const hooks: SessionHooks = {
  onUserPromptSubmitted(input) {
    // input: {sessionId,timestamp,workingDirectory,prompt}
    // Return {decision:"block",reason} to consume "/cronus ..." before the model/persistence see it.
  },
  onPreToolUse(input) {
    // input: {sessionId,toolCallId?,toolName,toolArgs,workingDirectory,...}
    // Return {permissionDecision:"deny",permissionDecisionReason} to block.
  },
  onPostToolUseFailure(input) {
    // Fires only for a "failure" result; "rejected"/"denied"/"timeout" never reach this hook.
  },
  onSessionEnd(input) {
    // input: {sessionId,reason,finalMessage?,error?}; release ownership here.
  },
};

const session = await joinSession({ tools, hooks });
session.on("tool.execution_complete", (event) => {
  // event.data: {toolCallId,success,shellExecution?:{exitCode},result?,error?}
  // No sessionId/toolName on this event; correlate via toolCallId captured in onPreToolUse.
});
```

`CopilotSession`, `Tool`, `SessionHooks` and related handler/input/output types
come from the **main** `@github/copilot-sdk` entry (`import type` only, so
esbuild strips them); only `joinSession`/`JoinSessionConfig` are exported from
the lighter `@github/copilot-sdk/extension` subpath actually imported at
runtime. Individual hook handler types (e.g. `PreToolUseHandler`) are not
re-exported from the public barrel; derive them with
`NonNullable<SessionHooks["onPreToolUse"]>` if needed.

**Permission-denial observation gap:** unlike Pi/OpenCode, whose hosts still
deliver a terminal tool-result event for a blocked call, Copilot's SDK
documents that `"rejected"`, `"denied"` and `"timeout"` results never reach
`onPostToolUseFailure`, and `onPostToolUse` only fires for successes — so a
denied tool call produces **no further event at all**. The adapter therefore
settles the activation guard probe's expected denial synchronously inside
`onPreToolUse`, using the denial reason text itself as the probe's recorded
output, instead of waiting on a host event that will never arrive.

**Exit-code location:** `onPostToolUse`'s result object carries no exit code;
only the session event `tool.execution_complete` has
`shellExecution.exitCode`. That event has no `sessionId`/`toolName`, so
correlating it back to the authorizing `onPreToolUse` call requires capturing
`{sessionId, command}` keyed by `toolCallId` when the command is claimed, and
consuming it either from this event (success path) or from
`onPostToolUseFailure` (spawn/crash path).

**Human channel:** `onUserPromptSubmitted` returning `{decision:"block"}`
refuses the prompt entirely, pre-model and pre-persistence — the direct
analog of Pi's `registerCommand`, and unlike OpenCode, which has no verified
human-only slash-command channel at all.

**Dual-scope tool-name clash (confirmed live):** installing both project and
user scope for the same repository forks two extension subprocesses that
both register the identical tool set. The second to connect to the running
Copilot process is rejected outright —
`External tool name clash: cronus_status, cronus_plan, ... already registered
by another connection` (`code: -32603`) — and exits with
`disposition: startup-failure`; the CLI's extension listing shows it as
`failed` while the first stays `running`. There is no automatic project-
shadows-user resolution for already-forked subprocesses at this pin; the
fix is uninstalling one scope, not reinstalling the other.

## Autodiscovery and reproducibility

- Pi scans `.pi/extensions/*.{ts,js}` and extension subdirectory entry points
  (`index.ts`, `index.js`, or a Pi manifest).
- OpenCode scans `.opencode/{plugin,plugins}/*.{ts,js}`.
- **Neither autodiscovers `.mjs`** at these pins. The OpenCode probe's `.mjs`
  fixture loads through an explicit file URL, not autodiscovery.
- Copilot CLI forks `.github/extensions/<name>/extension.mjs` (project) or
  `<config-dir>/extensions/<name>/extension.mjs` (user) as a child process
  that calls `joinSession`; `.mjs` is the expected entry point here, the
  opposite of Pi/OpenCode's autodiscovery filters above.
- Bundling an adapter into a self-contained `.js`/`.ts` module avoids editing
  existing JSONC files. Do not bundle a second host runtime.

```sh
rtk proxy npm install --prefix .task-journal/native-plugins/probes \
  --workspaces=false --ignore-scripts --no-audit --no-fund
rtk proxy npm --prefix .task-journal/native-plugins/probes run probe
rtk proxy pnpm exec tsc --noEmit --skipLibCheck --module NodeNext \
  --target ES2022 --types node \
  .task-journal/native-plugins/probes/pi-extension.ts \
  .task-journal/native-plugins/probes/pi-later-mutator.ts
```

Five tests pass, zero skipped: three real host runtime/loader tests, one real
DSH profile/command test, one separately labeled OpenCode factory smoke.
The installed OpenCode CLI must be `1.19.3`; DSH requires the named source
checkout (override `DSH_PROBE_SOURCE` for its path). Pi/OpenCode dependencies
are pinned in the disposable package, not the root workspace.

All scratch state stays under ignored probe directories. OpenCode receives a
fresh HOME/XDG/TMPDIR and a minimal environment, starts only on loopback,
preseeds its config dependency directories from installed probe SDKs, uses
only a localhost fake provider, then terminates. Initial OpenCode startup
timed out while attempting implicit SDK installation without network/proxy
environment; preseeding eliminated that unrelated dependency download.

The original T0 probes alone did not certify product adapters or tarball
installs; later product evidence is recorded above. Still not certified: real
human UI clicks; arbitrary tool overrides or hostile plugin composition; all
MCP/subagent/alternate/user-shell routes; arbitrary host crash/reload and
parallel-batch behavior; DSH published rc.7 runtime; portable version ranges.

## Primary sources

- Installed Pi `dist/core/extensions/{types,loader,runner}.d.ts` / `.js`,
  `dist/core/{agent-session,nested-tool-calls}.js`, `dist/core/tools/bash.js`.
  [Official npm pin](https://registry.npmjs.org/@earendil-works/pi-coding-agent/1.5.1).
- Installed `@opencode-ai/plugin@1.19.3/dist/{index,tool}.d.ts`;
  [official npm pin](https://registry.npmjs.org/@opencode-ai/plugin/1.19.3).
- OpenCode tag `v1.19.3`:
  [plugin loader](https://github.com/anomalyco/opencode/blob/v1.19.3/packages/opencode/src/plugin/index.ts),
  [native model tool hooks](https://github.com/anomalyco/opencode/blob/v1.19.3/packages/opencode/src/session/tools.ts),
  [shell tool](https://github.com/anomalyco/opencode/blob/v1.19.3/packages/opencode/src/tool/shell.ts),
  [shell ID](https://github.com/anomalyco/opencode/blob/v1.19.3/packages/opencode/src/tool/shell/id.ts),
  [user shell and commands](https://github.com/anomalyco/opencode/blob/v1.19.3/packages/opencode/src/session/prompt.ts),
  [modern permissions](https://github.com/anomalyco/opencode/blob/v1.19.3/packages/opencode/src/permission/index.ts),
  [autodiscovery](https://github.com/anomalyco/opencode/blob/v1.19.3/packages/opencode/src/config/plugin.ts).
  `packages/core/src/tool/bash.ts` is a separate V2 surface, **not** the v1
  plugin/model tool runtime exercised here.
- DSH snapshot `4c9eaa77503855e92f8ec0fc0da15548ee396ce7`:
  [tool API](https://github.com/deepseek-ai/deepseek-harness/blob/4c9eaa77503855e92f8ec0fc0da15548ee396ce7/packages/core/tools/src/index.ts),
  [native bash](https://github.com/deepseek-ai/deepseek-harness/blob/4c9eaa77503855e92f8ec0fc0da15548ee396ce7/packages/shell/tool-bash/src/index.ts),
  [commands](https://github.com/deepseek-ai/deepseek-harness/blob/4c9eaa77503855e92f8ec0fc0da15548ee396ce7/packages/interaction/commands/src/index.ts),
  [approval](https://github.com/deepseek-ai/deepseek-harness/blob/4c9eaa77503855e92f8ec0fc0da15548ee396ce7/packages/interaction/user-approval/src/index.ts),
  [bundle/profile installation](https://github.com/deepseek-ai/deepseek-harness/blob/4c9eaa77503855e92f8ec0fc0da15548ee396ce7/docs/user/develop/basic/publish.md).
