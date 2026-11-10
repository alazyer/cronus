import { isToolCallEventType, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export default function probe(pi: ExtensionAPI) {
  const state = (globalThis as any)[Symbol.for("cronus.host-contract.pi")];
  pi.registerCommand("cronus-probe", {
    description: "Keyless host-contract command",
    async handler(args, ctx) {
      state.commands.push({ args, cwd: ctx.cwd, hasUI: ctx.hasUI });
    },
  });
  pi.registerTool({
    name: "cronus_probe",
    label: "Cronus probe",
    description: "Keyless native tool registration",
    parameters: Type.Object({ command: Type.String() }),
    async execute(_id, args, signal, _update, ctx) {
      const outcome = await ctx.executeTool("bash", args, { signal });
      return { ...outcome.result, isError: outcome.isError };
    },
  });
  pi.on("tool_call", (event, ctx) => {
    state.calls.push({
      toolName: event.toolName,
      toolCallId: event.toolCallId,
      parentToolCallId: event.parentToolCallId,
      input: structuredClone(event.input),
      cwd: ctx.cwd,
    });
    if (isToolCallEventType("bash", event) && event.input.command.includes("PROBE_DENY")) {
      return { block: true, reason: "host-contract denial" };
    }
  });
  pi.on("tool_result", event => {
    state.results.push(structuredClone(event));
  });
  pi.on("tool_execution_end", event => {
    state.executionEnds.push(structuredClone(event));
  });
}
