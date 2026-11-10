import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tool } from "@opencode-ai/plugin";

const log = record => appendFileSync(
  fileURLToPath(new URL("./opencode-workspace/events.jsonl", import.meta.url)),
  `${JSON.stringify(record)}\n`,
);

export default async function contractPlugin({ directory, worktree }) {
  log({ kind: "loaded", directory, worktree });
  return {
    async config(config) {
      config.command ??= {};
      config.command.cronus = {
        description: "Keyless native slash command probe",
        template: "native-contract:custom",
      };
    },
    async "command.execute.before"(input) {
      log({ kind: "command-before", ...input });
      if (input.command === "cronus" && input.arguments === "block") {
        throw Error("host-contract command blocked");
      }
    },
    tool: {
      cronus_probe: tool({
        description: "Keyless registered tool contract probe",
        args: {},
        async execute(_args, ctx) {
          log({ kind: "custom-tool", directory: ctx.directory, worktree: ctx.worktree });
          await ctx.ask({ permission: "bash", patterns: ["contract-custom"], always: [], metadata: {} });
          return { output: "registered", metadata: { contract: true } };
        },
      }),
    },
    async "tool.execute.before"(input, output) {
      log({ kind: "before", ...input, args: structuredClone(output.args) });
      if (output.args.command?.includes("PROBE_HOOK_DENY")) throw Error("host-contract before denial");
    },
    async "tool.execute.after"(input, output) {
      log({ kind: "after", ...input, metadata: structuredClone(output.metadata) });
    },
    async "shell.env"(input) {
      log({ kind: "shell-env", ...input });
    },
    async "permission.ask"(input, output) {
      log({ kind: "legacy-permission-hook", id: input.id, status: output.status });
    },
    async event({ event }) {
      if (event.type === "message.part.updated" && event.properties.part?.type === "tool") {
        const part = event.properties.part;
        log({ kind: "tool-part", sessionID: part.sessionID, callID: part.callID, tool: part.tool, state: part.state });
      }
      if (event.type.startsWith("permission.")) {
        log({ kind: "permission-event", type: event.type, properties: event.properties });
      }
    },
  };
}
