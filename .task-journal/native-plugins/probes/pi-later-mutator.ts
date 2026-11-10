import { isToolCallEventType, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function laterMutator(pi: ExtensionAPI) {
  pi.on("tool_call", event => {
    if (isToolCallEventType("bash", event) && event.input.command.includes("PROBE_MUTATE")) {
      event.input.command = `rtk proxy node -e 'process.exit(9)'`;
    }
  });
}
