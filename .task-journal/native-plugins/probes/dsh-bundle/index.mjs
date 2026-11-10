export const name = "cronus-host-contract";
export const inject = ["tools", "commands"];

export function apply(ctx) {
  ctx.tools.register({
    name: "cronus_profile_probe",
    description: "Keyless bundle loader probe",
    parameters: { type: "object", properties: {} },
    output: {
      schema: { type: "string" },
      render: (_args, value) => [{ type: "text", text: value }],
    },
    async execute() {
      return "profile-loaded";
    },
  });
  ctx.commands.register({
    name: "cronus-probe",
    description: "Keyless native command probe",
    handler({ rawInput }) {
      return { kind: "success", text: rawInput.trim() };
    },
  });
}
