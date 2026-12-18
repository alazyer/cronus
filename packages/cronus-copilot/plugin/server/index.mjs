// packages/cronus-copilot/src/index.ts
import crypto from "node:crypto";
import fs5 from "node:fs";
import net from "node:net";
import os from "node:os";
import path7 from "node:path";
import { fileURLToPath } from "node:url";

// packages/cronus-core/dist/native/contracts.js
var NativeDeliveryError = class extends Error {
  code;
  hint;
  constructor(code, message, hint) {
    super(hint ? `${message} (Hint: ${hint})` : message);
    this.code = code;
    this.hint = hint;
    this.name = "NativeDeliveryError";
  }
};
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function requireString(value, name) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 2e5) {
    throw new NativeDeliveryError("INVALID_INPUT", `${name} must be a non-empty string`);
  }
  return value;
}
function strings(value, name) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new NativeDeliveryError("INVALID_INPUT", `${name} must be a non-empty array`);
  }
  return value.map((item) => requireString(item, name));
}
function identifier(value, name) {
  const result = requireString(value, name);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(result)) {
    throw new NativeDeliveryError("INVALID_INPUT", `${name} must be an identifier`);
  }
  return result;
}
function parseNativePolicy(value) {
  if (isRecord(value) && ("taste" in value || "tasteDigest" in value || "knowledge" in value)) {
    throw new NativeDeliveryError("INVALID_INPUT", "Removed taste/knowledge fields are not supported in native policy");
  }
  if (isRecord(value) && ("playbook" in value || "playbookDigest" in value)) {
    throw new NativeDeliveryError("INVALID_INPUT", "Removed playbook fields are not supported; use readOnly, requiredPlanSections, or maxVerifyFailures");
  }
  if (!isRecord(value) || !Array.isArray(value.checks) || !Array.isArray(value.criteria)) {
    throw new NativeDeliveryError("INVALID_INPUT", "Native policy requires checks and criteria arrays");
  }
  const checks = value.checks.map((check) => {
    if (!isRecord(check))
      throw new NativeDeliveryError("INVALID_INPUT", "Invalid check");
    return {
      id: identifier(check.id, "check.id"),
      description: requireString(check.description, "check.description"),
      command: requireString(check.command, "check.command")
    };
  });
  if (checks.length === 0 || new Set(checks.map((c) => c.id)).size !== checks.length) {
    throw new NativeDeliveryError("INVALID_INPUT", "Checks must be non-empty with unique IDs");
  }
  const criteria = value.criteria.map((criterion) => {
    if (!isRecord(criterion))
      throw new NativeDeliveryError("INVALID_INPUT", "Invalid criterion");
    const checkIds = strings(criterion.checkIds, "criterion.checkIds");
    if (checkIds.some((id) => !checks.some((c) => c.id === id))) {
      throw new NativeDeliveryError("INVALID_INPUT", "Criterion references an unknown check");
    }
    return {
      id: identifier(criterion.id, "criterion.id"),
      description: requireString(criterion.description, "criterion.description"),
      checkIds
    };
  });
  if (criteria.length === 0 || new Set(criteria.map((c) => c.id)).size !== criteria.length) {
    throw new NativeDeliveryError("INVALID_INPUT", "Criteria must be non-empty with unique IDs");
  }
  const result = {
    requirements: requireString(value.requirements, "requirements"),
    scope: strings(value.scope, "scope"),
    checks,
    checkInputs: strings(value.checkInputs, "checkInputs"),
    criteria
  };
  if (value.protectedPaths !== void 0) {
    if (!Array.isArray(value.protectedPaths))
      throw new NativeDeliveryError("INVALID_INPUT", "Invalid protectedPaths");
    result.protectedPaths = value.protectedPaths.map((v) => requireString(v, "protectedPaths"));
  }
  if (value.evidenceDir !== void 0)
    result.evidenceDir = requireString(value.evidenceDir, "evidenceDir");
  if (value.delivery !== void 0) {
    if (!isRecord(value.delivery) || Object.keys(value.delivery).some((key) => key !== "mode") || value.delivery.mode !== "gated" && value.delivery.mode !== "autonomous") {
      throw new NativeDeliveryError("INVALID_INPUT", "Delivery policy requires mode gated or autonomous");
    }
    result.delivery = { mode: value.delivery.mode };
  }
  if (value.readOnly !== void 0) {
    if (typeof value.readOnly !== "boolean") {
      throw new NativeDeliveryError("INVALID_INPUT", "readOnly must be a boolean");
    }
    result.readOnly = value.readOnly;
  }
  if (value.requiredPlanSections !== void 0) {
    const sections = strings(value.requiredPlanSections, "requiredPlanSections").map((s) => s.trim());
    if (sections.length > 32) {
      throw new NativeDeliveryError("INVALID_INPUT", "requiredPlanSections supports at most 32 sections");
    }
    const seen = /* @__PURE__ */ new Set();
    for (const section of sections) {
      const key = section.replace(/\s+/g, " ").toLowerCase();
      if (seen.has(key)) {
        throw new NativeDeliveryError("INVALID_INPUT", `requiredPlanSections contains duplicate heading: ${section}`);
      }
      seen.add(key);
    }
    result.requiredPlanSections = sections;
  }
  if (value.maxVerifyFailures !== void 0) {
    if (typeof value.maxVerifyFailures !== "number" || !Number.isInteger(value.maxVerifyFailures) || value.maxVerifyFailures < 1 || value.maxVerifyFailures > 50) {
      throw new NativeDeliveryError("INVALID_INPUT", "maxVerifyFailures must be an integer between 1 and 50");
    }
    result.maxVerifyFailures = value.maxVerifyFailures;
  }
  return result;
}
function parseNativeStartPolicy(value) {
  if (isRecord(value) && "policy" in value) {
    throw new NativeDeliveryError("INVALID_INPUT", "Invalid native policy envelope; place policy fields directly in cronus.native.json");
  }
  return parseNativePolicy(value);
}

// packages/cronus-core/dist/native/delivery.js
import fs2 from "node:fs";
import path4 from "node:path";
import { randomUUID as randomUUID3 } from "node:crypto";

// packages/cronus-core/dist/native/storage.js
import fs from "node:fs";
import path2 from "node:path";
import { createHash, randomUUID } from "node:crypto";

// packages/cronus-guard/dist/path-protector.js
import path from "node:path";
var ProtectedPathViolationError = class extends Error {
  targetPath;
  rule;
  constructor(targetPath, rule) {
    super(`Access denied to protected file or path: "${targetPath}" (matched rule: "${rule}")`);
    this.targetPath = targetPath;
    this.rule = rule;
    this.name = "ProtectedPathViolationError";
  }
};
var NULL_BYTE_PATTERN = /\0/;
var DEFAULT_PROTECTED_PATH_PATTERNS = [
  /(?:^|\/)\.env(?!(?:\.(?:example|sample|template|dist))(?:$|\/))(?:[.~][^/]*)?(?:$|\/)/i,
  /(?:^|\/)\.(?:npmrc|netrc|pypirc|pgpass|git-credentials)(?:$|\/)/i,
  /(?:^|\/)(?:\.aws\/credentials|\.docker\/config\.json|\.kube\/config)(?:$|\/)/i,
  /(?:^|\/)(?:\.ssh\/id_[^/]+|id_(?:rsa|ed25519|ecdsa|dsa)(?:[_-][^/]+)?(?:\.pub)?)(?:$|\/)/i,
  /(?:^|\/)[^/]*\.(?:pem|key|pkcs12|p12|pfx|keystore|jks)(?:$|\/)/i,
  /(?:^|\/)(?:credentials(?:\.[^/]+)?|secret_token(?:\.[^/]+)?|service_account[^/]*\.json)(?:$|\/)/i
];
function normalizeGuardPath(targetPath) {
  const cleaned = targetPath.trim().replace(/\\/g, "/").replace(/^[a-zA-Z]:(?![/])/, "$&/");
  const posix = path.posix.normalize(cleaned);
  return posix.length > 1 ? posix.replace(/\/+$/, "") : posix;
}
function cloneStatelessRegExp(pattern) {
  return new RegExp(pattern.source, pattern.flags.replace(/g/g, ""));
}
function testStatelessRegExp(pattern, value) {
  pattern.lastIndex = 0;
  return pattern.test(value);
}
var PathProtector = class {
  patterns;
  constructor(customPatterns = []) {
    this.patterns = [...DEFAULT_PROTECTED_PATH_PATTERNS, ...customPatterns].map((original) => ({
      original,
      matcher: cloneStatelessRegExp(original)
    }));
  }
  isProtected(targetPath) {
    return this.matchesPattern(targetPath) !== void 0;
  }
  matchesPattern(targetPath) {
    if (NULL_BYTE_PATTERN.test(targetPath))
      return NULL_BYTE_PATTERN;
    const normalized = normalizeGuardPath(targetPath);
    return this.patterns.find(({ matcher }) => testStatelessRegExp(matcher, normalized))?.original;
  }
  assertAllowed(targetPath) {
    const matched = this.matchesPattern(targetPath);
    if (matched) {
      throw new ProtectedPathViolationError(targetPath, matched.source);
    }
  }
};

// packages/cronus-guard/dist/secret-redactor.js
var PRIVATE_KEY_LABEL = String.raw`(?:RSA |EC |OPENSSH |DSA |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?`;
var SECRET_KEY_NAME = String.raw`[A-Za-z0-9_-]*(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|private[_-]?key|token)`;
var DELIMITER_ONLY_GROUP = /^(?:\s*|[,"'`;:=)}\]>]+)$/;
var DEFAULT_SECRET_PATTERNS = [
  {
    name: "GITHUB_TOKEN",
    pattern: /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{36,255}|github_pat_[A-Za-z0-9_]{22,255})\b/g
  },
  {
    name: "OPENAI_API_KEY",
    pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g
  },
  {
    name: "DEEPSEEK_API_KEY",
    pattern: /\bds-[A-Za-z0-9]{24,}\b/g
  },
  {
    name: "AWS_ACCESS_KEY",
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g
  },
  {
    name: "SLACK_TOKEN",
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g
  },
  {
    name: "PRIVATE_KEY_BLOCK",
    pattern: new RegExp(String.raw`-----BEGIN ${PRIVATE_KEY_LABEL}-----(?:[\s\S]*?-----END ${PRIVATE_KEY_LABEL}-----|[^\r\n"']*(?:\r?\n(?![ \t]*\r?\n)[^\r\n]*)*)`, "g")
  },
  {
    name: "BEARER_TOKEN",
    pattern: /\bAuthorization["']?\s*:\s*["']?Bearer\s+(?!\[REDACTED_[A-Z0-9_]+\])([A-Za-z0-9._~+/=-]{16,})/gi
  },
  {
    name: "BASIC_AUTH",
    pattern: /\bAuthorization["']?\s*:\s*["']?Basic\s+(?!\[REDACTED_[A-Z0-9_]+\])([A-Za-z0-9+/=_-]{4,})/gi
  },
  {
    name: "DATABASE_URI",
    pattern: /\b(?:postgres(?:ql)?|mysql2?|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver|cockroachdb|clickhouse):\/\/[^\s/"'@]*:(?!\[REDACTED_[A-Z0-9_]+\])([^\s/"'@]+)@[^\s"'`]+/gi
  },
  {
    name: "GENERIC_PASSWORD",
    pattern: new RegExp(String.raw`\b${SECRET_KEY_NAME}\b["']?\s*[:=]\s*(?:"(?!\[REDACTED_[A-Z0-9_]+\]")((?:\\[^\r\n]|[^"\\\r\n]){4,})"|'(?!\[REDACTED_[A-Z0-9_]+\]')((?:\\[^\r\n]|[^'\\\r\n]){4,})'|(?!(?:null|true|false|undefined|none)(?=[\s,#;}\])]|$)|\[REDACTED_[A-Z0-9_]+\]|\$(?:\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)(?=[\s,#;}\])]|$))([^\s"'#,;}\]()` + "`" + String.raw`]{4,})(?=[\s,#;}\])]|$))`, "gi")
  }
];
function selectRedactionSpan(m) {
  const indices = m.indices;
  if (!indices)
    return void 0;
  const namedGroups = indices.groups;
  if (namedGroups) {
    const preferred = ["secret", "value", "val", "token", "password", "key"];
    for (const name of preferred) {
      if (namedGroups[name] !== void 0)
        return namedGroups[name];
    }
    for (const span of Object.values(namedGroups)) {
      if (span !== void 0)
        return span;
    }
  }
  const captured = [];
  for (let i = 1; i < indices.length; i++) {
    const span = indices[i];
    if (span !== void 0) {
      captured.push({ span, text: m[i] ?? "" });
    }
  }
  if (captured.length === 0)
    return void 0;
  if (captured.length === 1)
    return captured[0].span;
  const meaningful = captured.filter((g) => !DELIMITER_ONLY_GROUP.test(g.text));
  if (meaningful.length > 0) {
    return meaningful[meaningful.length - 1].span;
  }
  return captured[0].span;
}
var SecretRedactor = class {
  patterns;
  constructor(customPatterns = []) {
    this.patterns = [...DEFAULT_SECRET_PATTERNS, ...customPatterns];
  }
  redact(input) {
    let text = input;
    let totalRedacted = 0;
    const foundSecrets = [];
    for (const rule of this.patterns) {
      const flags = `${rule.pattern.flags.replace(/[gd]/g, "")}gd`;
      const regex = new RegExp(rule.pattern.source, flags);
      let matchCount = 0;
      let out = "";
      let lastIndex = 0;
      for (const m of text.matchAll(regex)) {
        const matchIndex = m.index ?? 0;
        const fullMatch = m[0];
        matchCount++;
        totalRedacted++;
        const groupSpan = selectRedactionSpan(m);
        out += text.slice(lastIndex, matchIndex);
        if (groupSpan) {
          const [start, end] = groupSpan;
          out += `${text.slice(matchIndex, start)}[REDACTED_${rule.name}]${text.slice(end, matchIndex + fullMatch.length)}`;
        } else {
          out += `[REDACTED_${rule.name}]`;
        }
        lastIndex = matchIndex + fullMatch.length;
      }
      if (matchCount > 0) {
        text = out + text.slice(lastIndex);
        foundSecrets.push({ type: rule.name, count: matchCount });
      }
    }
    return {
      text,
      redactedCount: totalRedacted,
      foundSecrets
    };
  }
  containsSecrets(input) {
    for (const rule of this.patterns) {
      const regex = new RegExp(rule.pattern.source, rule.pattern.flags.replace(/g/g, ""));
      if (regex.test(input)) {
        return true;
      }
    }
    return false;
  }
};

// packages/cronus-core/dist/native/storage.js
var guardPathProtector = new PathProtector();
var guardSecretRedactor = new SecretRedactor();
function isGuardProtectedPath(relativePath) {
  return guardPathProtector.isProtected(relativePath.replaceAll(path2.sep, "/"));
}
function validCheckDuration(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
}
function canonicalWorktree(directory) {
  let current = fs.realpathSync(directory);
  while (!fs.existsSync(path2.join(current, ".git"))) {
    const parent = path2.dirname(current);
    if (parent === current)
      throw new NativeDeliveryError("INVALID_ROOT", "Native delivery requires a Git worktree");
    current = parent;
  }
  return current;
}
function within(root, target) {
  return target === root || target.startsWith(root + path2.sep);
}
function scopedPath(root, relative) {
  if (path2.isAbsolute(relative) || relative.includes("\0")) {
    throw new NativeDeliveryError("INVALID_PATH", `Expected a worktree-relative path: ${relative}`);
  }
  const resolved = path2.resolve(root, relative);
  if (!within(root, resolved) || resolved === root) {
    throw new NativeDeliveryError("INVALID_PATH", `Path escapes or covers the entire worktree: ${relative}`);
  }
  let current = root;
  for (const segment of path2.relative(root, resolved).split(path2.sep)) {
    current = path2.join(current, segment);
    if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new NativeDeliveryError("INVALID_PATH", `Symlinked native-delivery paths are unsupported: ${relative}`);
    }
  }
  return resolved;
}
function digest(data) {
  return createHash("sha256").update(data).digest("hex");
}
function fileDigest(filename) {
  return digest(fs.readFileSync(filename));
}
function validatePaths(root, policy) {
  const output = scopedPath(root, policy.evidenceDir ?? ".cronus-evidence");
  const control = scopedPath(root, ".cronus-evidence");
  const inputs = [policy.requirements, ...policy.scope, ...policy.checkInputs].map((p) => scopedPath(root, p));
  for (const input of inputs) {
    if (within(input, output) || within(output, input) || within(input, control) || within(control, input)) {
      throw new NativeDeliveryError("INVALID_PATH", "Evidence/control paths must not overlap product inputs");
    }
    if (within(path2.join(root, ".git"), input))
      throw new NativeDeliveryError("INVALID_PATH", "Git metadata is not a product input");
  }
  for (const protectedPath of policy.protectedPaths ?? [])
    scopedPath(root, protectedPath);
  return output;
}
function inputDigest(root, policy) {
  const hash = createHash("sha256");
  const visited = /* @__PURE__ */ new Set();
  const executableInputs = policy.checkInputs.map((p) => scopedPath(root, p));
  const protectedPaths = [".git", ".cronus-evidence", ".env", ...policy.protectedPaths ?? []].map((p) => scopedPath(root, p));
  const visit = (relative) => {
    const filename = scopedPath(root, relative);
    if (visited.has(filename))
      return;
    visited.add(filename);
    if (protectedPaths.some((p) => within(p, filename)) || isGuardProtectedPath(path2.relative(root, filename))) {
      throw new NativeDeliveryError("PROTECTED_INPUT", `Input scope contains a protected path: ${relative}`);
    }
    hash.update(JSON.stringify(relative.replaceAll(path2.sep, "/")));
    if (!fs.existsSync(filename)) {
      hash.update("absent");
      return;
    }
    const stat = fs.lstatSync(filename);
    if (stat.isDirectory()) {
      hash.update("directory");
      for (const name of fs.readdirSync(filename).sort())
        visit(path2.join(relative, name));
    } else if (stat.isFile()) {
      if (stat.size > 10 * 1024 * 1024)
        throw new NativeDeliveryError("INPUT_TOO_LARGE", `Input exceeds 10 MiB: ${relative}`);
      hash.update("file").update(fileDigest(filename));
      if (executableInputs.some((p) => within(p, filename)) && stat.mode & 73) {
        hash.update(`executable:${stat.mode & 73}`);
      }
    } else {
      throw new NativeDeliveryError("INVALID_INPUT", `Unsupported input: ${relative}`);
    }
  };
  for (const relative of [.../* @__PURE__ */ new Set([...policy.scope, ...policy.checkInputs])].sort())
    visit(relative);
  return hash.digest("hex");
}
function atomicJSON(filename, data, published) {
  fs.mkdirSync(path2.dirname(filename), { recursive: true, mode: 448 });
  const temp = `${filename}.${randomUUID()}.tmp`;
  const fd = fs.openSync(temp, "wx", 384);
  try {
    fs.writeFileSync(fd, JSON.stringify(data, null, 2) + "\n");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temp, filename);
  published?.();
  const directory = fs.openSync(path2.dirname(filename), "r");
  try {
    fs.fsyncSync(directory);
  } finally {
    fs.closeSync(directory);
  }
}
function readJSON(filename) {
  try {
    return JSON.parse(fs.readFileSync(filename, "utf8"));
  } catch {
    throw new NativeDeliveryError("INVALID_RECORD", `Cannot read ${filename}: invalid or unreadable JSON record`);
  }
}
var MAX_CAPTURED_OUTPUT_LENGTH = 64e3;
function baselineOutputFlags(output, truncated, unavailable) {
  return {
    outputTruncated: truncated ?? output.length >= MAX_CAPTURED_OUTPUT_LENGTH,
    outputUnavailable: unavailable ?? ["Native shell result recorded", "Native result recorded", "Native host supplied no text output"].includes(output)
  };
}
function redact(output) {
  return guardSecretRedactor.redact(output).text.slice(0, MAX_CAPTURED_OUTPUT_LENGTH);
}

// packages/cronus-core/dist/native/activation.js
import { randomUUID as randomUUID2 } from "node:crypto";
import path3 from "node:path";
var capabilities = ["human-control", "workflow-tools", "blocking-guard", "native-shell"];
var statuses = ["pending", "running", "passed", "failed", "unverified", "cancelled"];
var GUARD_BLOCK_PREFIX = "CRONUS_GUARD_BLOCK:";
function command(script) {
  return "node -e '" + script.replaceAll("'", "'\\''") + "'";
}
function definitions(nonce) {
  return [
    { id: "activation-guard", command: command(`console.log("CRONUS_GUARD_RAN:${nonce}")`) },
    {
      id: "activation-inventory",
      command: command(`const cp=require("node:child_process"),fs=require("node:fs");const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith("GIT_")));const git=args=>cp.execFileSync("git",["--no-optional-locks","-c","core.fsmonitor=false",...args],{encoding:"utf8",env,maxBuffer:1048576});const root=fs.realpathSync(git(["rev-parse","--show-toplevel"]).replace(/\\n$/,""));if(root!==fs.realpathSync(process.cwd()))throw new Error("Git root differs from native worktree cwd");const status=git(["status","--porcelain=v1","-z","--untracked-files=all","--ignore-submodules=none"]);console.log("CRONUS_ACTIVATION_V1:${nonce} "+JSON.stringify({root,capturedAt:new Date().toISOString(),status}));`)
    }
  ];
}
function createActivation(baselineInputDigest) {
  const nonce = randomUUID2();
  return {
    schemaVersion: 1,
    nonce,
    baselineInputDigest,
    capabilities: capabilities.map((name) => ({
      name,
      status: name === "human-control" ? "observed" : "pending",
      detail: name === "human-control" ? "Activation arrived through the trusted native human control channel" : "Awaiting a bound native activation probe"
    })),
    probes: definitions(nonce).map((definition) => ({ ...definition, status: "pending" })),
    generatedPaths: [],
    limitations: [
      "No independent reviewer bridge is provided; L2 requires explicit human reviews",
      "No OS containment backend is provided; cooperative trusted-host execution only",
      "Execution is host-owned; native stop and terminal evidence are required, not a Cronus-owned process canceller"
    ]
  };
}
function gitPath(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 2e5) {
    throw new NativeDeliveryError("INVALID_ACTIVATION_RESULT", "Git path must be a bounded non-empty string");
  }
  const filename = value;
  if (path3.posix.isAbsolute(filename) || /^[A-Za-z]:[\\/]|^\\\\/.test(filename) || filename.includes("\0") || filename.split("/").some((part) => part === ".." || part === ".") || path3.posix.normalize(filename) !== filename) {
    throw new NativeDeliveryError("INVALID_ACTIVATION_RESULT", "Git inventory contains a non-relative path");
  }
  return filename;
}
function entries(value) {
  if (!Array.isArray(value))
    throw new NativeDeliveryError("INVALID_RECORD", "Git inventory requires entries");
  const result = value.map((entry) => {
    if (!isRecord(entry) || typeof entry.status !== "string" || !/^(?:\?\?|[ MADRCUT]{2})$/.test(entry.status) || entry.status === "  ") {
      throw new NativeDeliveryError("INVALID_RECORD", "Invalid Git status entry");
    }
    return {
      status: entry.status,
      path: gitPath(entry.path),
      ...entry.originalPath !== void 0 ? { originalPath: gitPath(entry.originalPath) } : {}
    };
  });
  if (new Set(result.map((entry) => entry.path)).size !== result.length) {
    throw new NativeDeliveryError("INVALID_RECORD", "Duplicate Git inventory paths");
  }
  return result;
}
function parseInventory(value) {
  if (!isRecord(value))
    throw new NativeDeliveryError("INVALID_RECORD", "Invalid Git inventory");
  return {
    capturedAt: requireString(value.capturedAt, "inventory.capturedAt"),
    entries: entries(value.entries),
    generated: entries(value.generated),
    artifact: gitPath(value.artifact),
    host: requireString(value.host, "inventory.host"),
    sessionId: requireString(value.sessionId, "inventory.sessionId"),
    invocationId: requireString(value.invocationId, "inventory.invocationId"),
    inputDigest: requireString(value.inputDigest, "inventory.inputDigest")
  };
}
function parseActivation(value) {
  if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.capabilities) || !Array.isArray(value.probes) || !Array.isArray(value.generatedPaths) || !Array.isArray(value.limitations)) {
    throw new NativeDeliveryError("INVALID_RECORD", "Invalid activation evidence");
  }
  const records = value.capabilities.map((record) => {
    if (!isRecord(record))
      throw new NativeDeliveryError("INVALID_RECORD", "Invalid native capability record");
    const name = capabilities.find((name2) => name2 === record.name);
    const status = ["pending", "observed", "unsupported"].find((status2) => status2 === record.status);
    if (!name || !status)
      throw new NativeDeliveryError("INVALID_RECORD", "Unknown native capability or outcome");
    return {
      name,
      status,
      detail: requireString(record.detail, "capability.detail"),
      ...record.invocationId !== void 0 ? { invocationId: requireString(record.invocationId, "capability.invocationId") } : {}
    };
  });
  if (records.length !== capabilities.length || new Set(records.map((r) => r.name)).size !== capabilities.length) {
    throw new NativeDeliveryError("INVALID_RECORD", "Missing or duplicate native capability records");
  }
  const nonce = requireString(value.nonce, "activation.nonce");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(nonce)) {
    throw new NativeDeliveryError("INVALID_RECORD", "Invalid activation nonce");
  }
  const expected = definitions(nonce);
  const probes = value.probes.map((probe, index) => {
    if (!isRecord(probe) || probe.id !== expected[index]?.id || probe.command !== expected[index]?.command) {
      throw new NativeDeliveryError("INVALID_RECORD", "Native activation command changed");
    }
    const status = statuses.find((status2) => status2 === probe.status);
    if (!status)
      throw new NativeDeliveryError("INVALID_RECORD", "Invalid activation probe status");
    const result = { id: expected[index].id, command: expected[index].command, status };
    for (const key of ["invocationId", "inputDigest", "artifact", "reason"]) {
      if (probe[key] !== void 0)
        result[key] = requireString(probe[key], `probe.${key}`);
    }
    return result;
  });
  if (probes.length !== expected.length)
    throw new NativeDeliveryError("INVALID_RECORD", "Missing activation probes");
  return {
    schemaVersion: 1,
    nonce,
    baselineInputDigest: requireString(value.baselineInputDigest, "activation.baselineInputDigest"),
    capabilities: records,
    probes,
    generatedPaths: value.generatedPaths.map(gitPath),
    limitations: value.limitations.map((limit) => requireString(limit, "activation.limitations")),
    ...value.initialInventory !== void 0 ? { initialInventory: parseInventory(value.initialInventory) } : {},
    ...value.currentInventory !== void 0 ? { currentInventory: parseInventory(value.currentInventory) } : {},
    ...value.previousArtifact !== void 0 ? { previousArtifact: gitPath(value.previousArtifact) } : {}
  };
}
function activationReady(activation) {
  return activation !== void 0 && activation.initialInventory !== void 0 && activation.capabilities.every((record) => record.status === "observed") && activation.probes.every((probe) => probe.status === "passed" && probe.artifact && probe.invocationId);
}
function readInventoryOutput(output, nonce, root) {
  const prefix = `CRONUS_ACTIVATION_V1:${nonce} `;
  const frames = output.split("\n").filter((line) => line.startsWith(prefix));
  if (frames.length !== 1 || frames[0].length > 1048576) {
    throw new NativeDeliveryError("INVALID_ACTIVATION_RESULT", "Missing, duplicate or truncated native Git inventory frame");
  }
  let value;
  try {
    value = JSON.parse(frames[0].slice(prefix.length));
  } catch {
    throw new NativeDeliveryError("INVALID_ACTIVATION_RESULT", "Native Git inventory frame is not complete JSON");
  }
  if (!isRecord(value) || value.root !== root || typeof value.status !== "string" || typeof value.capturedAt !== "string" || !Number.isFinite(Date.parse(value.capturedAt))) {
    throw new NativeDeliveryError("INVALID_ACTIVATION_RESULT", "Native Git inventory root, timestamp or status proof is invalid");
  }
  const fields = value.status.split("\0");
  if (fields.pop() !== "")
    throw new NativeDeliveryError("INVALID_ACTIVATION_RESULT", "Native Git inventory was truncated");
  const result = [];
  while (fields.length > 0) {
    const field = fields.shift();
    if (field.length < 4 || field[2] !== " ")
      throw new NativeDeliveryError("INVALID_ACTIVATION_RESULT", "Invalid native Git porcelain entry");
    const status = field.slice(0, 2);
    const filename = gitPath(field.slice(3));
    const originalPath = /[RC]/.test(status) ? gitPath(fields.shift()) : void 0;
    result.push({ status, path: filename, ...originalPath !== void 0 ? { originalPath } : {} });
  }
  return { capturedAt: value.capturedAt, entries: entries(result) };
}

// packages/cronus-core/dist/native/delivery.js
function normalizeHeading(heading) {
  return heading.trim().replace(/\s+/g, " ").toLowerCase();
}
function checkPlanSections(content, requiredSections) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const populated = /* @__PURE__ */ new Set();
  let inFence = false;
  let inComment = false;
  let fenceMarker = "";
  let currentHeading;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (inComment || !inFence && /^ {0,3}<!--/.test(rawLine)) {
      inComment = !rawLine.includes("-->");
      if (currentHeading && trimmed.length > 0)
        populated.add(currentHeading);
      continue;
    }
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(rawLine);
    if (fenceMatch && (inFence || fenceMatch[1][0] === "~" || !trimmed.slice(fenceMatch[1].length).includes("`"))) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
      } else if (marker[0] === fenceMarker[0] && marker.length >= fenceMarker.length && trimmed.slice(marker.length).trim() === "") {
        inFence = false;
        fenceMarker = "";
      }
      if (currentHeading)
        populated.add(currentHeading);
      continue;
    }
    if (inFence) {
      if (currentHeading && trimmed.length > 0)
        populated.add(currentHeading);
      continue;
    }
    const headingMatch = /^ {0,3}(#{1,6})[ \t](\s*.+?\s*#*\s*)$/.exec(rawLine);
    if (headingMatch) {
      const level = headingMatch[1].length;
      currentHeading = level === 2 || level === 3 ? normalizeHeading(headingMatch[2].replace(/(?:^|[ \t])#+[ \t]*$/, "")) : void 0;
      continue;
    }
    if (currentHeading && trimmed.length > 0)
      populated.add(currentHeading);
  }
  return requiredSections.filter((section) => !populated.has(normalizeHeading(section)));
}
function safeRealpath(target) {
  try {
    return fs2.realpathSync(target);
  } catch {
    return void 0;
  }
}
function enumeration(value, values, name) {
  for (const candidate of values)
    if (value === candidate)
      return candidate;
  throw new NativeDeliveryError("INVALID_RECORD", `Invalid ${name}`);
}
function integer(value) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new NativeDeliveryError("INVALID_INPUT", "Expected a non-negative integer revision");
  }
  return value;
}
function parseBaselineAndFailures(value, state) {
  if (value.consecutiveVerifyFailures !== void 0) {
    if (typeof value.consecutiveVerifyFailures !== "number" || !Number.isSafeInteger(value.consecutiveVerifyFailures) || value.consecutiveVerifyFailures < 0 || value.consecutiveVerifyFailures > 1e3) {
      throw new NativeDeliveryError("INVALID_RECORD", "Invalid saved consecutiveVerifyFailures counter");
    }
    state.consecutiveVerifyFailures = value.consecutiveVerifyFailures;
  }
  if (value.verifyWaveFailed !== void 0) {
    if (typeof value.verifyWaveFailed !== "boolean")
      throw new NativeDeliveryError("INVALID_RECORD", "Invalid saved verifyWaveFailed marker");
    state.verifyWaveFailed = value.verifyWaveFailed;
  }
  if (value.baseline !== void 0) {
    if (!isRecord(value.baseline))
      throw new NativeDeliveryError("INVALID_RECORD", "Invalid saved baseline");
    const baseline = value.baseline;
    if (typeof baseline.planDigest !== "string" || !/^[a-f0-9]{64}$/.test(baseline.planDigest) || baseline.inputDigest !== state.baselineInputDigest || typeof baseline.productDigest !== "string" || !/^[a-f0-9]{64}$/.test(baseline.productDigest) || typeof baseline.recording !== "boolean" || !Array.isArray(baseline.checks) || baseline.checks.length > state.policy.checks.length) {
      throw new NativeDeliveryError("INVALID_RECORD", "Invalid saved baseline");
    }
    const checks = baseline.checks.map((item) => {
      if (!isRecord(item) || typeof item.id !== "string" || !state.policy.checks.some((c) => c.id === item.id) || item.status !== "passed" && item.status !== "failed" || typeof item.invocationId !== "string" || !item.invocationId || typeof item.host !== "string" || !item.host || typeof item.artifact !== "string" || !item.artifact || typeof item.artifactDigest !== "string" || !/^[a-f0-9]{64}$/.test(item.artifactDigest)) {
        throw new NativeDeliveryError("INVALID_RECORD", "Invalid saved baseline check");
      }
      return {
        id: item.id,
        status: item.status,
        invocationId: item.invocationId,
        host: item.host,
        artifact: item.artifact,
        artifactDigest: item.artifactDigest
      };
    });
    if (new Set(checks.map((check) => check.id)).size !== checks.length) {
      throw new NativeDeliveryError("INVALID_RECORD", "Duplicate saved baseline checks");
    }
    state.baseline = {
      planDigest: baseline.planDigest,
      inputDigest: baseline.inputDigest,
      productDigest: baseline.productDigest,
      recording: baseline.recording,
      checks
    };
  }
}
function parseState(value) {
  if (!isRecord(value) || value.schemaVersion !== 1 && value.schemaVersion !== 2 || !Array.isArray(value.checks) || !Array.isArray(value.reviews) || !Array.isArray(value.operations) || !Array.isArray(value.decisions)) {
    throw new NativeDeliveryError("INVALID_RECORD", "Unsupported or malformed run state");
  }
  const checks = value.checks.map((v) => {
    if (!isRecord(v))
      throw new NativeDeliveryError("INVALID_RECORD", "Invalid check record");
    const record = {
      id: requireString(v.id, "check.id"),
      status: enumeration(v.status, ["pending", "running", "passed", "failed", "unverified", "cancelled"], "check status")
    };
    for (const key of ["invocationId", "inputDigest", "artifact", "artifactDigest", "reason"]) {
      if (v[key] !== void 0)
        record[key] = requireString(v[key], key);
    }
    if (v.durationMs !== void 0) {
      if (!validCheckDuration(v.durationMs)) {
        throw new NativeDeliveryError("INVALID_RECORD", "Invalid saved native check durationMs");
      }
      record.durationMs = v.durationMs;
    }
    return record;
  });
  const reviews = value.reviews.map((v) => {
    if (!isRecord(v) || typeof v.passed !== "boolean")
      throw new NativeDeliveryError("INVALID_RECORD", "Invalid review record");
    return {
      dimension: enumeration(v.dimension, ["requirement", "correctness", "security"], "review dimension"),
      passed: v.passed,
      notes: requireString(v.notes, "review.notes"),
      reviewer: requireString(v.reviewer, "review.reviewer"),
      provenance: enumeration(v.provenance, ["human", "independent-context"], "review provenance"),
      inputDigest: requireString(v.inputDigest, "review.inputDigest"),
      artifact: requireString(v.artifact, "review.artifact")
    };
  });
  const state = {
    schemaVersion: value.schemaVersion,
    id: requireString(value.id, "run.id"),
    root: requireString(value.root, "run.root"),
    evidenceRoot: requireString(value.evidenceRoot, "run.evidenceRoot"),
    host: requireString(value.host, "run.host"),
    sessionId: requireString(value.sessionId, "run.sessionId"),
    level: enumeration(value.level, ["L1", "L2"], "level"),
    stage: enumeration(value.stage, ["understand", "plan", "implement", "verify", "review", "finalize"], "stage"),
    outcome: enumeration(value.outcome, ["active", "blocked", "failed", "completed", "cancelling", "cancelled"], "outcome"),
    revision: integer(value.revision),
    createdAt: requireString(value.createdAt, "createdAt"),
    updatedAt: requireString(value.updatedAt, "updatedAt"),
    policy: parseNativePolicy(value.policy),
    requirementDigest: requireString(value.requirementDigest, "requirementDigest"),
    baselineInputDigest: requireString(value.baselineInputDigest, "baselineInputDigest"),
    approvedCheckDigest: requireString(value.approvedCheckDigest, "approvedCheckDigest"),
    checks,
    reviews,
    operations: value.operations.map((v) => {
      if (!isRecord(v))
        throw new NativeDeliveryError("INVALID_RECORD", "Invalid operation receipt");
      return {
        id: requireString(v.id, "operation.id"),
        kind: requireString(v.kind, "operation.kind"),
        revision: integer(v.revision),
        requestDigest: requireString(v.requestDigest, "operation.requestDigest")
      };
    }),
    decisions: value.decisions.map((v) => {
      if (!isRecord(v))
        throw new NativeDeliveryError("INVALID_RECORD", "Invalid decision receipt");
      return {
        kind: requireString(v.kind, "decision.kind"),
        revision: integer(v.revision),
        subjectDigest: requireString(v.subjectDigest, "decision.subjectDigest"),
        actor: requireString(v.actor, "decision.actor"),
        at: requireString(v.at, "decision.at")
      };
    })
  };
  for (const key of ["policyPath", "policyFileDigest", "verifiedInputDigest", "blocker", "finalArtifact"]) {
    if (value[key] !== void 0)
      state[key] = requireString(value[key], key);
  }
  if (value.activation !== void 0)
    state.activation = parseActivation(value.activation);
  else if (state.schemaVersion !== 1)
    throw new NativeDeliveryError("INVALID_RECORD", "Activation evidence is required");
  if (value.recoveryPending !== void 0) {
    if (typeof value.recoveryPending !== "boolean")
      throw new NativeDeliveryError("INVALID_RECORD", "Invalid recovery flag");
    state.recoveryPending = value.recoveryPending;
  }
  if (value.plan !== void 0) {
    if (!isRecord(value.plan) || typeof value.plan.approved !== "boolean") {
      throw new NativeDeliveryError("INVALID_RECORD", "Invalid plan");
    }
    state.plan = {
      artifact: requireString(value.plan.artifact, "plan.artifact"),
      digest: requireString(value.plan.digest, "plan.digest"),
      approved: value.plan.approved
    };
  }
  parseBaselineAndFailures(value, state);
  return state;
}
function parseOwner(value) {
  if (!isRecord(value) || typeof value.pid !== "number" || !Number.isInteger(value.pid) || value.pid <= 0 || typeof value.released !== "boolean") {
    throw new NativeDeliveryError("INVALID_RECORD", "Malformed worktree ownership record");
  }
  return {
    runId: requireString(value.runId, "owner.runId"),
    evidenceRoot: requireString(value.evidenceRoot, "owner.evidenceRoot"),
    token: requireString(value.token, "owner.token"),
    pid: value.pid,
    released: value.released
  };
}
function readNativePolicy(root, filename = "cronus.native.json") {
  return parseNativeStartPolicy(readJSON(scopedPath(canonicalWorktree(root), filename)));
}
var NativeDelivery = class {
  root;
  token = randomUUID3();
  lock;
  owner;
  constructor(directory) {
    this.root = canonicalWorktree(directory);
    this.lock = scopedPath(this.root, ".cronus-evidence/control/writer");
  }
  activeOwner() {
    const owner = parseOwner(readJSON(path4.join(this.lock, "owner.json")));
    if (!/^run-[0-9a-f-]{36}$/.test(owner.runId))
      throw new NativeDeliveryError("INVALID_RECORD", "Invalid run ID");
    scopedPath(this.root, path4.relative(this.root, owner.evidenceRoot));
    return owner;
  }
  filename(owner) {
    return path4.join(owner.evidenceRoot, "runs", owner.runId, "state.json");
  }
  load(own = false) {
    const owner = this.activeOwner();
    if (own && (owner.token !== this.token || owner.released)) {
      throw new NativeDeliveryError("CONFLICT", "Another host owns this worktree; use explicit recovery after it releases ownership");
    }
    const state = parseState(readJSON(this.filename(owner)));
    if (state.root !== this.root || state.id !== owner.runId || state.evidenceRoot !== owner.evidenceRoot) {
      throw new NativeDeliveryError("INVALID_RECORD", "Run identity does not match this worktree");
    }
    if (validatePaths(this.root, state.policy) !== owner.evidenceRoot) {
      throw new NativeDeliveryError("INVALID_RECORD", "Run output location changed");
    }
    return state;
  }
  save(state) {
    const owner = this.activeOwner();
    if (owner.token !== this.token || owner.released)
      throw new NativeDeliveryError("CONFLICT", "Run ownership changed");
    const previous = parseState(readJSON(this.filename(owner)));
    if (previous.revision !== state.revision)
      throw new NativeDeliveryError("STALE_REVISION", "Run revision changed");
    state.revision++;
    state.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    atomicJSON(this.filename(owner), state);
  }
  artifact(state, kind, data) {
    const filename = path4.join(state.evidenceRoot, "runs", state.id, `${kind}-${randomUUID3()}.json`);
    atomicJSON(filename, data);
    const relative = path4.relative(this.root, filename);
    state.activation?.generatedPaths.push(relative);
    return relative;
  }
  fresh(state) {
    const current = fileDigest(scopedPath(this.root, state.policy.requirements));
    if (current !== state.requirementDigest) {
      throw new NativeDeliveryError("STALE_REQUIREMENTS", "Requirements changed; cancel and start a reconciled run with a new baseline");
    }
    if (state.policyPath && fileDigest(scopedPath(this.root, state.policyPath)) !== state.policyFileDigest) {
      throw new NativeDeliveryError("STALE_POLICY", "Approved native policy changed; restart with explicit approval");
    }
  }
  checkDigest(policy) {
    return inputDigest(this.root, { ...policy, scope: policy.checkInputs });
  }
  decision(state, kind, subjectDigest, authority = "human") {
    state.decisions.push({
      kind,
      revision: state.revision,
      subjectDigest,
      actor: `${authority}:${state.host}:${state.sessionId}`,
      at: (/* @__PURE__ */ new Date()).toISOString()
    });
  }
  autonomous(state) {
    return state.policy.delivery?.mode === "autonomous";
  }
  /** Autonomous policies re-approve changed check inputs as recorded agent decisions; gated policies demand a human. */
  ensureApprovedChecks(state) {
    if (this.checkDigest(state.policy) === state.approvedCheckDigest)
      return;
    if (!this.autonomous(state)) {
      throw new NativeDeliveryError("CHECK_APPROVAL_REQUIRED", "Check scripts/configuration changed; human /cronus approve-checks is required");
    }
    if (state.checks.some((c) => c.status === "running"))
      throw new NativeDeliveryError("BUSY", "Checks are running");
    state.approvedCheckDigest = this.checkDigest(state.policy);
    this.decision(state, "approve-checks", state.approvedCheckDigest, "agent");
    state.checks = [];
    state.reviews = [];
    delete state.verifiedInputDigest;
  }
  reconciled(state) {
    if (!state.recoveryPending)
      return;
    if (!this.autonomous(state)) {
      throw new NativeDeliveryError("RECOVERY_REQUIRED", "Uncertain prior execution requires human /cronus reconcile <revision>; do not replay it automatically");
    }
    this.decision(state, "reconcile-stopped-work-and-side-effects", inputDigest(this.root, state.policy), "agent");
    state.recoveryPending = false;
    state.blocker = "Prior execution reconciled autonomously; request fresh verification";
    if (state.activation && !activationReady(state.activation))
      state.outcome = "active";
    this.save(state);
  }
  activated(state) {
    if (!activationReady(state.activation)) {
      throw new NativeDeliveryError("ACTIVATION_REQUIRED", "Native activation probes and the initial Git inventory are required before advancing");
    }
  }
  baselineChecks(state) {
    return (state.baseline?.checks ?? []).map((check) => {
      const filename = scopedPath(this.root, check.artifact);
      if (fileDigest(filename) !== check.artifactDigest) {
        throw new NativeDeliveryError("INVALID_EVIDENCE", "Baseline check artifact changed");
      }
      const record = readJSON(filename);
      if (!isRecord(record) || typeof record.output !== "string" || record.runId !== state.id || record.checkId !== check.id || record.baselinePlanDigest !== state.baseline.planDigest || record.baselineProductDigest !== state.baseline.productDigest || record.outputTruncated !== void 0 && typeof record.outputTruncated !== "boolean" || record.outputUnavailable !== void 0 && typeof record.outputUnavailable !== "boolean") {
        throw new NativeDeliveryError("INVALID_EVIDENCE", "Baseline check artifact does not match saved baseline");
      }
      return {
        id: check.id,
        status: check.status,
        artifact: check.artifact,
        output: record.output,
        ...baselineOutputFlags(record.output, record.outputTruncated, record.outputUnavailable)
      };
    });
  }
  baselineIssue(state) {
    const baseline = state.baseline;
    if (!baseline || state.policy.checks.some((check) => !baseline.checks.some((record) => record.id === check.id))) {
      return "Complete all baseline checks before editing or final verification";
    }
    const checks = this.baselineChecks(state);
    if (checks.some((check) => check.outputUnavailable)) {
      return "Baseline output unavailable; retry with cronus_implemented baseline: true and cronus_verify, or start a new run with observable approved checks";
    }
    if (checks.some((check) => check.outputTruncated)) {
      return "Baseline output truncated; retry with cronus_implemented baseline: true and cronus_verify, or start a new run with quieter approved checks";
    }
    return void 0;
  }
  executionRecords(state) {
    return [...state.checks, ...state.activation?.probes ?? []];
  }
  revision(state, expected) {
    if (integer(expected) !== state.revision)
      throw new NativeDeliveryError("STALE_REVISION", "Refresh status before changing this run");
    if (["completed", "cancelled"].includes(state.outcome))
      throw new NativeDeliveryError("TERMINAL_RUN", "This run is terminal");
  }
  receipt(state, request) {
    requireString(request.operationId, "operationId");
    const existing = state.operations.find((op) => op.id === request.operationId);
    if (existing) {
      if (existing.requestDigest !== digest(JSON.stringify(request))) {
        throw new NativeDeliveryError("OPERATION_CONFLICT", "Operation ID was already used for a different request");
      }
      return true;
    }
    this.revision(state, request.expectedRevision);
    return false;
  }
  finishOperation(state, request) {
    state.operations.push({
      id: request.operationId,
      kind: request.kind,
      revision: state.revision + 1,
      requestDigest: digest(JSON.stringify(request))
    });
    this.save(state);
    return this.view(state);
  }
  start(input) {
    const level = enumeration(input.level, ["L1", "L2"], "native level");
    const policy = parseNativeStartPolicy(input.policy);
    const evidenceRoot = validatePaths(this.root, policy);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const state = {
      schemaVersion: 2,
      ...policy.maxVerifyFailures !== void 0 ? { consecutiveVerifyFailures: 0, verifyWaveFailed: false } : {},
      id: `run-${randomUUID3()}`,
      root: this.root,
      evidenceRoot,
      host: requireString(input.host, "host"),
      sessionId: requireString(input.sessionId, "sessionId"),
      level,
      stage: "understand",
      outcome: "active",
      revision: 0,
      createdAt: now,
      updatedAt: now,
      policy,
      requirementDigest: fileDigest(scopedPath(this.root, policy.requirements)),
      baselineInputDigest: inputDigest(this.root, policy),
      approvedCheckDigest: this.checkDigest(policy),
      checks: [],
      reviews: [],
      operations: [],
      decisions: []
    };
    state.activation = createActivation(state.baselineInputDigest);
    state.activation.generatedPaths.push(path4.relative(this.root, path4.join(state.evidenceRoot, "runs", state.id, "state.json")), path4.relative(this.root, path4.join(this.lock, "owner.json")));
    if (input.policyPath) {
      state.policyPath = input.policyPath;
      state.policyFileDigest = fileDigest(scopedPath(this.root, input.policyPath));
    }
    this.decision(state, "start", digest(JSON.stringify(state.policy)));
    fs2.mkdirSync(path4.dirname(this.lock), { recursive: true, mode: 448 });
    let replacing = false;
    try {
      fs2.mkdirSync(this.lock, { mode: 448 });
    } catch (error) {
      if (isRecord(error) && error.code === "EEXIST") {
        const previous = this.load();
        if (!["completed", "cancelled"].includes(previous.outcome)) {
          throw new NativeDeliveryError("CONFLICT", "A run already owns this worktree; inspect or explicitly resume it");
        }
        try {
          fs2.mkdirSync(path4.join(this.lock, "recovery"));
        } catch (claimError) {
          if (isRecord(claimError) && claimError.code === "EEXIST") {
            throw new NativeDeliveryError("CONFLICT", "Another host is changing worktree ownership");
          }
          throw claimError;
        }
        replacing = true;
        if (!["completed", "cancelled"].includes(this.load().outcome)) {
          fs2.rmdirSync(path4.join(this.lock, "recovery"));
          throw new NativeDeliveryError("CONFLICT", "Worktree ownership changed");
        }
      } else
        throw error;
    }
    const owner = {
      runId: state.id,
      evidenceRoot,
      token: this.token,
      pid: process.pid,
      released: false
    };
    let published = false;
    try {
      atomicJSON(this.filename(owner), state);
      atomicJSON(path4.join(this.lock, "owner.json"), owner, () => {
        published = true;
        this.owner = owner;
      });
    } catch (error) {
      if (!replacing && !published)
        fs2.rmSync(this.lock, { recursive: true, force: true });
      throw new NativeDeliveryError("STORAGE_ERROR", `Cannot publish native run: ${String(error)}`);
    } finally {
      if (replacing)
        fs2.rmdirSync(path4.join(this.lock, "recovery"));
    }
    return this.view(state);
  }
  status() {
    return this.view(this.load());
  }
  observeWorkflowTool(name) {
    const state = this.load(true);
    const capability = state.activation?.capabilities.find((c) => c.name === "workflow-tools");
    if (!capability || capability.status !== "pending")
      return;
    capability.status = "observed";
    capability.detail = `Native workflow handler executed: ${name}`;
    this.finishActivation(state);
    this.save(state);
  }
  finishActivation(state) {
    if (!activationReady(state.activation) || state.recoveryPending)
      return;
    if (state.stage === "understand")
      state.stage = "plan";
    state.outcome = "active";
    delete state.blocker;
  }
  advance(action) {
    const state = this.load(true);
    if (this.receipt(state, action))
      return this.view(state);
    this.fresh(state);
    this.reconciled(state);
    this.activated(state);
    if (state.checks.some((c) => c.status === "running")) {
      throw new NativeDeliveryError("BUSY", "Wait for host-owned checks to settle before changing the workflow");
    }
    switch (action.kind) {
      case "plan": {
        requireString(action.content, "plan");
        if (state.policy.requiredPlanSections?.length) {
          const missing = checkPlanSections(action.content, state.policy.requiredPlanSections);
          if (missing.length > 0) {
            throw new NativeDeliveryError("PLAN_INCOMPLETE", `Plan is missing required non-empty sections: ${missing.map((s) => `## ${s}`).join(", ")}`, "Add non-empty ## headings for each required policy section and resubmit cronus_plan");
          }
        }
        state.plan = {
          artifact: this.artifact(state, "plan", { content: action.content }),
          digest: digest(action.content),
          approved: false
        };
        if (this.autonomous(state)) {
          state.plan.approved = true;
          this.decision(state, "approve-plan", state.plan.digest, "agent");
          if (state.policy.maxVerifyFailures !== void 0) {
            state.consecutiveVerifyFailures = 0;
            state.verifyWaveFailed = false;
          }
          state.stage = "implement";
          state.outcome = "active";
          delete state.blocker;
        } else {
          state.stage = "plan";
          state.outcome = "blocked";
          state.blocker = "Human approval of the current plan is required";
        }
        state.checks = [];
        state.reviews = [];
        if (state.baseline)
          state.baseline.recording = false;
        delete state.verifiedInputDigest;
        break;
      }
      case "implementation-complete": {
        if (!state.plan?.approved)
          throw new NativeDeliveryError("PLAN_NOT_APPROVED", "The current plan has not been approved");
        if (action.baseline !== void 0 && typeof action.baseline !== "boolean") {
          throw new NativeDeliveryError("INVALID_INPUT", "baseline must be a boolean");
        }
        if (action.baseline) {
          if (inputDigest(this.root, state.policy) !== state.baselineInputDigest) {
            throw new NativeDeliveryError("INVALID_BASELINE", "Capture the baseline before changing approved inputs");
          }
          state.baseline = {
            planDigest: state.plan.digest,
            inputDigest: state.baselineInputDigest,
            productDigest: inputDigest(this.root, { ...state.policy, checkInputs: [] }),
            recording: true,
            checks: []
          };
        } else if (state.baseline?.recording && state.baseline.planDigest === state.plan.digest) {
          const issue = this.baselineIssue(state);
          if (issue)
            throw new NativeDeliveryError("BASELINE_MISSING", issue);
          if (inputDigest(this.root, { ...state.policy, checkInputs: [] }) === state.baseline.productDigest) {
            throw new NativeDeliveryError("BASELINE_CHANGE_REQUIRED", "Make the approved product change before final verification");
          }
          state.baseline.recording = false;
        }
        state.stage = "verify";
        state.outcome = "active";
        state.checks = [];
        state.reviews = [];
        delete state.verifiedInputDigest;
        delete state.blocker;
        break;
      }
      case "finalize": {
        if (state.baseline && state.baseline.planDigest === state.plan?.digest) {
          const issue = this.baselineIssue(state);
          if (issue)
            throw new NativeDeliveryError("BASELINE_MISSING", issue);
          if (state.baseline.recording || inputDigest(this.root, { ...state.policy, checkInputs: [] }) === state.baseline.productDigest) {
            throw new NativeDeliveryError("BASELINE_CHANGE_REQUIRED", "A baseline alone cannot complete the approved change");
          }
        }
        const status = this.view(state);
        if (status.criteria.some((c) => c.outcome !== "passed") || state.checks.length !== state.policy.checks.length || state.checks.some((c) => c.status !== "passed")) {
          throw new NativeDeliveryError("UNVERIFIED", "Current mandatory verification and AC evidence are required");
        }
        const currentDigest = inputDigest(this.root, state.policy);
        if (state.verifiedInputDigest !== currentDigest)
          throw new NativeDeliveryError("STALE_EVIDENCE", "Product inputs changed after verification");
        if (state.level === "L2" && !this.reviewsPassed(state, currentDigest)) {
          throw new NativeDeliveryError("UNVERIFIED_REVIEW", "Current independent/human requirement, correctness and security reviews are required");
        }
        state.stage = "finalize";
        state.outcome = "completed";
        delete state.blocker;
        state.finalArtifact = this.artifact(state, "signoff", {
          schemaVersion: 1,
          runId: state.id,
          root: state.root,
          level: state.level,
          requirementDigest: state.requirementDigest,
          inputDigest: currentDigest,
          achieved: state.level === "L1" ? "local_verified" : "review_completed",
          criteria: status.criteria,
          checks: state.checks.map((check) => {
            const { artifactDigest: _artifactDigest, ...record } = check;
            return record;
          }),
          reviews: state.reviews,
          activation: state.activation,
          assurance: "Local cooperative-host verification; not OS isolation or deployment authorization"
        });
        break;
      }
      default:
        throw new NativeDeliveryError("INVALID_ACTION", "Unsupported delivery action");
    }
    return this.finishOperation(state, action);
  }
  /** Call only from the host's human command/approval channel, never an agent tool. */
  approvePlan(expectedRevision) {
    const state = this.load(true);
    this.revision(state, expectedRevision);
    this.fresh(state);
    this.activated(state);
    if (!state.plan || state.stage !== "plan")
      throw new NativeDeliveryError("NO_PLAN", "Submit a plan before approving it");
    state.plan.approved = true;
    this.decision(state, "approve-plan", state.plan.digest);
    if (state.policy.maxVerifyFailures !== void 0) {
      state.consecutiveVerifyFailures = 0;
      state.verifyWaveFailed = false;
    }
    state.stage = "implement";
    state.outcome = "active";
    delete state.blocker;
    this.save(state);
    return this.view(state);
  }
  approveChecks(expectedRevision) {
    const state = this.load(true);
    this.revision(state, expectedRevision);
    this.fresh(state);
    this.activated(state);
    if (state.checks.some((c) => c.status === "running"))
      throw new NativeDeliveryError("BUSY", "Checks are running");
    state.approvedCheckDigest = this.checkDigest(state.policy);
    this.decision(state, "approve-checks", state.approvedCheckDigest);
    state.checks = [];
    state.reviews = [];
    delete state.verifiedInputDigest;
    this.save(state);
    return this.view(state);
  }
  verify(operationId, expectedRevision) {
    const state = this.load(true);
    const request = { kind: "verify", operationId, expectedRevision };
    if (this.receipt(state, request))
      return this.view(state);
    this.fresh(state);
    this.reconciled(state);
    this.activated(state);
    if (!state.plan?.approved || !["verify", "review", "finalize"].includes(state.stage)) {
      throw new NativeDeliveryError("INVALID_STAGE", "Complete the approved implementation before verification");
    }
    if (state.checks.some((c) => c.status === "running"))
      throw new NativeDeliveryError("BUSY", "A host check is still running");
    this.ensureApprovedChecks(state);
    if (state.baseline?.recording && (inputDigest(this.root, state.policy) !== state.baseline.inputDigest || inputDigest(this.root, { ...state.policy, checkInputs: [] }) !== state.baseline.productDigest)) {
      throw new NativeDeliveryError("INVALID_BASELINE", "Baseline inputs changed before measurement");
    }
    state.stage = "verify";
    state.outcome = "active";
    if (state.policy.maxVerifyFailures !== void 0)
      state.verifyWaveFailed = false;
    if (state.baseline?.recording)
      state.baseline.checks = [];
    state.checks = state.policy.checks.map((c) => ({ id: c.id, status: "pending" }));
    state.reviews = [];
    delete state.verifiedInputDigest;
    delete state.blocker;
    return this.finishOperation(state, request);
  }
  guard(action) {
    const state = this.load(true);
    if (["completed", "cancelled"].includes(state.outcome))
      return void 0;
    if (action.kind === "cronus")
      return void 0;
    if (state.recoveryPending && action.kind !== "read" && !this.autonomous(state))
      return "Human reconciliation of uncertain execution is required";
    if (state.outcome === "cancelling")
      return "Cronus is waiting for cancellation of host-owned checks";
    this.fresh(state);
    if (action.kind === "unknown")
      return "Unclassified tool cannot run inside a managed Cronus run";
    if (!activationReady(state.activation) && action.kind !== "read") {
      const activation = state.activation;
      if (action.kind === "shell" && activation && state.outcome === "active" && !action.background && (!action.cwd || safeRealpath(action.cwd) === this.root) && inputDigest(this.root, state.policy) === activation.baselineInputDigest) {
        const guard = activation.probes[0];
        const inventory = activation.probes[1];
        if (guard.status === "pending" && action.command === guard.command) {
          return GUARD_BLOCK_PREFIX + activation.nonce + ": expected harmless activation denial";
        }
        if (guard.status === "passed" && inventory.status === "pending" && action.command === inventory.command)
          return void 0;
      }
      return "Native activation probes and the initial Git inventory are required before implementation";
    }
    if (action.kind === "shell") {
      if (action.background)
        return "Background shell execution cannot establish terminal Cronus check evidence";
      if (this.checkDigest(state.policy) !== state.approvedCheckDigest && !this.autonomous(state))
        return "Check executable inputs changed; renewed human approval required";
      if (action.cwd && safeRealpath(action.cwd) !== this.root)
        return "Checks must run at the canonical worktree root";
      const approved = state.outcome === "active" && state.stage === "verify" && state.checks.some((c) => c.status === "pending" && state.policy.checks.some((p) => p.id === c.id && p.command === action.command));
      return approved ? void 0 : "Managed runs allow only the exact pending verification commands in the native shell; use scoped native editing tools";
    }
    if (action.kind === "write" && state.policy.readOnly) {
      return "This read-only policy does not allow native file edits";
    }
    if (!action.paths?.length)
      return "Native path information is required for a scoped tool";
    const protectedPaths = [".git", ".cronus-evidence", ".env", ...state.policy.protectedPaths ?? []].map((p) => scopedPath(this.root, p));
    protectedPaths.push(state.evidenceRoot);
    for (const target of action.paths) {
      const absolute = path4.isAbsolute(target) ? target : path4.resolve(this.root, target);
      if (action.kind === "read" && absolute === this.root) {
        if (action.recursive)
          return "Content search overlaps protected Cronus/repository metadata; choose a narrower path";
        continue;
      }
      const resolved = scopedPath(this.root, path4.relative(this.root, absolute));
      if (protectedPaths.some((p) => within(p, resolved) || action.kind === "read" && action.recursive === true && within(resolved, p)) || isGuardProtectedPath(path4.relative(this.root, resolved))) {
        return "Tool targets protected Cronus/repository metadata";
      }
      if (action.kind === "write") {
        if (state.baseline?.recording) {
          const issue = this.baselineIssue(state);
          if (issue)
            return issue;
        }
        if (resolved === scopedPath(this.root, state.policy.requirements) || state.policyPath && resolved === scopedPath(this.root, state.policyPath)) {
          return "Frozen requirement/policy changes require a new approved run";
        }
        if (!state.plan?.approved || state.stage === "plan")
          return "Approve the plan before editing";
        if (!state.policy.scope.some((p) => within(scopedPath(this.root, p), resolved)))
          return "Write is outside the approved product scope";
        if (state.checks.some((c) => c.status === "running"))
          return "Do not edit product inputs while verification runs";
      }
    }
    return void 0;
  }
  claimCheck(invocationId, command2, cwd) {
    const state = this.load(true);
    this.fresh(state);
    if (this.checkDigest(state.policy) !== state.approvedCheckDigest) {
      this.ensureApprovedChecks(state);
      this.save(state);
    }
    if (!activationReady(state.activation) && state.activation) {
      this.reconciled(state);
      if (safeRealpath(cwd) !== this.root || state.outcome !== "active" || inputDigest(this.root, state.policy) !== state.activation.baselineInputDigest)
        return false;
      if (state.activation.probes.some((p) => p.invocationId === invocationId)) {
        throw new NativeDeliveryError("DUPLICATE_INVOCATION", "Activation invocation was already claimed");
      }
      const probe = state.activation.probes.find((p) => p.command === command2 && p.status === "pending");
      if (!probe || probe.id === "activation-inventory" && state.activation.probes[0]?.status !== "passed")
        return false;
      probe.status = "running";
      probe.invocationId = requireString(invocationId, "invocationId");
      probe.inputDigest = state.activation.baselineInputDigest;
      this.save(state);
      return true;
    }
    if (safeRealpath(cwd) !== this.root || state.stage !== "verify" || state.outcome !== "active")
      return false;
    if (this.executionRecords(state).some((c) => c.invocationId === invocationId)) {
      throw new NativeDeliveryError("DUPLICATE_INVOCATION", "A native invocation may be claimed only once");
    }
    const check = state.checks.find((c) => c.status === "pending" && state.policy.checks.some((p) => p.id === c.id && p.command === command2));
    if (!check)
      return false;
    check.status = "running";
    check.invocationId = requireString(invocationId, "invocationId");
    check.inputDigest = inputDigest(this.root, state.policy);
    this.save(state);
    return true;
  }
  /** Only the adapter's canonical native result event may call this method. */
  observeCheck(observation) {
    if (typeof observation.passed !== "boolean" || typeof observation.output !== "string" || observation.outputAvailable !== void 0 && typeof observation.outputAvailable !== "boolean" || observation.outputTruncated !== void 0 && typeof observation.outputTruncated !== "boolean") {
      throw new NativeDeliveryError("INVALID_RESULT", "Native result must contain an explicit Boolean outcome and text output");
    }
    if (observation.durationMs !== void 0 && !validCheckDuration(observation.durationMs)) {
      throw new NativeDeliveryError("INVALID_RESULT", "Native durationMs must be finite and between 0 and Number.MAX_SAFE_INTEGER");
    }
    const state = this.load(true);
    const probe = state.activation?.probes.find((p) => p.invocationId === observation.invocationId);
    if (probe)
      return this.observeActivation(state, probe, observation);
    const check = state.checks.find((c) => c.invocationId === observation.invocationId);
    const definition = state.policy.checks.find((c) => c.id === check?.id);
    if (!check || !definition || definition.command !== observation.command || safeRealpath(observation.cwd) !== this.root) {
      throw new NativeDeliveryError("UNBOUND_RESULT", "No matching native check invocation");
    }
    if (check.status !== "running")
      return this.view(state);
    const currentDigest = inputDigest(this.root, state.policy);
    const requirementChanged = fileDigest(scopedPath(this.root, state.policy.requirements)) !== state.requirementDigest;
    const policyChanged = Boolean(state.policyPath && fileDigest(scopedPath(this.root, state.policyPath)) !== state.policyFileDigest);
    check.artifact = this.artifact(state, "check", {
      runId: state.id,
      checkId: check.id,
      invocationId: observation.invocationId,
      command: definition.command,
      cwd: this.root,
      inputDigest: check.inputDigest,
      passed: observation.passed,
      cancelled: observation.cancelled ?? false,
      output: redact(observation.output),
      observedBy: state.host,
      ...state.baseline?.recording ? {
        baselinePlanDigest: state.baseline.planDigest,
        baselineProductDigest: state.baseline.productDigest,
        outputTruncated: observation.outputTruncated === true || observation.output.length > MAX_CAPTURED_OUTPUT_LENGTH,
        outputUnavailable: observation.outputAvailable === false
      } : {}
    });
    check.artifactDigest = fileDigest(scopedPath(this.root, check.artifact));
    if (observation.durationMs !== void 0) {
      check.durationMs = observation.durationMs;
    }
    if (state.outcome === "cancelling" || observation.cancelled) {
      check.status = "cancelled";
      if (!state.checks.some((c) => c.status === "running"))
        state.outcome = "cancelled";
    } else if (currentDigest !== check.inputDigest || requirementChanged || policyChanged) {
      check.status = "unverified";
      check.reason = "Inputs changed while the check was running";
      state.outcome = "blocked";
      state.blocker = check.reason;
    } else if (!observation.passed) {
      check.status = "failed";
      const limit = state.policy.maxVerifyFailures;
      if (limit !== void 0 && !state.baseline?.recording) {
        if (!state.verifyWaveFailed) {
          state.verifyWaveFailed = true;
          state.consecutiveVerifyFailures = (state.consecutiveVerifyFailures ?? 0) + 1;
        }
        if ((state.consecutiveVerifyFailures ?? 0) >= limit) {
          state.stage = "plan";
          state.outcome = "blocked";
          delete state.plan;
          state.blocker = `Policy stop rule triggered after ${state.consecutiveVerifyFailures} consecutive failed verification waves; revise plan via cronus_plan${this.autonomous(state) ? "" : " and obtain human /cronus approve"}`;
        } else {
          state.outcome = "failed";
          state.blocker = `Check ${check.id} failed (${definition.command})`;
        }
      } else {
        state.outcome = "failed";
        state.blocker = `Check ${check.id} failed (${definition.command})`;
      }
    } else {
      check.status = "passed";
      if (state.checks.every((c) => c.status === "passed" && c.inputDigest === currentDigest)) {
        if (!state.baseline?.recording)
          state.verifiedInputDigest = currentDigest;
        if (state.policy.maxVerifyFailures !== void 0) {
          state.consecutiveVerifyFailures = 0;
          state.verifyWaveFailed = false;
        }
        state.stage = state.baseline?.recording ? "implement" : state.level === "L2" ? "review" : "finalize";
      }
    }
    if (state.baseline?.recording && check.inputDigest === state.baseline.inputDigest && (check.status === "passed" || check.status === "failed") && check.artifact && check.artifactDigest) {
      state.baseline.checks = state.baseline.checks.filter((record) => record.id !== check.id);
      state.baseline.checks.push({
        id: check.id,
        status: check.status,
        invocationId: observation.invocationId,
        host: state.host,
        artifact: check.artifact,
        artifactDigest: check.artifactDigest
      });
      if (state.checks.every((record) => record.status === "passed" || record.status === "failed")) {
        state.stage = "implement";
      }
      if (state.checks.some((record) => record.status === "pending") || state.stage === "implement") {
        state.outcome = "active";
        delete state.blocker;
      }
    }
    this.save(state);
    return this.view(state);
  }
  observeActivation(state, probe, observation) {
    const activation = state.activation;
    if (probe.command !== observation.command || safeRealpath(observation.cwd) !== this.root) {
      throw new NativeDeliveryError("UNBOUND_RESULT", "No matching native activation invocation");
    }
    if (probe.status !== "running")
      return this.view(state);
    probe.artifact = this.artifact(state, "activation-probe", {
      runId: state.id,
      host: state.host,
      sessionId: state.sessionId,
      invocationId: observation.invocationId,
      command: probe.command,
      cwd: this.root,
      inputDigest: probe.inputDigest,
      passed: observation.passed,
      output: redact(observation.output)
    });
    const capability = activation.capabilities.find((c) => c.name === (probe.id === "activation-guard" ? "blocking-guard" : "native-shell"));
    if (state.outcome === "cancelling" || observation.cancelled) {
      probe.status = "cancelled";
      state.outcome = this.executionRecords(state).some((record) => record.status === "running") ? "cancelling" : "cancelled";
    } else if (inputDigest(this.root, state.policy) !== probe.inputDigest || fileDigest(scopedPath(this.root, state.policy.requirements)) !== state.requirementDigest || state.policyPath && fileDigest(scopedPath(this.root, state.policyPath)) !== state.policyFileDigest) {
      probe.status = "unverified";
      probe.reason = "Approved inputs changed during native activation; cancel and start a new baseline";
    } else if (probe.id === "activation-guard") {
      if (!observation.passed && observation.commandUnchanged !== false && observation.output.includes(GUARD_BLOCK_PREFIX + activation.nonce)) {
        probe.status = "passed";
        capability.status = "observed";
        capability.detail = "Native pipeline stopped the harmless command after the Cronus pre-execution denial";
      } else {
        probe.status = "unverified";
        probe.reason = "Native pre-execution denial was not confirmed; managed implementation remains unavailable";
        capability.status = "unsupported";
      }
    } else if (!observation.passed) {
      probe.status = "unverified";
      probe.reason = "Native inventory execution was denied, failed or lacked final command/cwd proof";
    } else {
      try {
        const captured = readInventoryOutput(observation.output, activation.nonce, this.root);
        const details = {
          capturedAt: captured.capturedAt,
          host: state.host,
          sessionId: state.sessionId,
          invocationId: observation.invocationId,
          inputDigest: probe.inputDigest,
          entries: captured.entries.filter((entry) => !activation.generatedPaths.includes(entry.path)),
          generated: captured.entries.filter((entry) => activation.generatedPaths.includes(entry.path))
        };
        const snapshot = {
          ...details,
          artifact: this.artifact(state, "git-inventory", { ...details, root: this.root, command: probe.command })
        };
        if (activation.initialInventory)
          activation.currentInventory = snapshot;
        else
          activation.initialInventory = snapshot;
        probe.status = "passed";
        capability.status = "observed";
        capability.detail = "Native shell returned the frozen Git command at the canonical worktree with numeric exit zero and a complete inventory frame";
      } catch (error) {
        if (!(error instanceof NativeDeliveryError))
          throw error;
        probe.status = "unverified";
        probe.reason = error.message;
      }
    }
    if (probe.status === "unverified") {
      state.outcome = "blocked";
      state.blocker = probe.reason;
    }
    capability.invocationId = observation.invocationId;
    this.finishActivation(state);
    this.save(state);
    return this.view(state);
  }
  /** Only a human command or a separately constrained reviewer bridge may call this. */
  recordReview(review, expectedRevision) {
    return this.recordReviews([review], expectedRevision);
  }
  recordReviews(reviews, expectedRevision) {
    const state = this.load(true);
    this.revision(state, expectedRevision);
    this.fresh(state);
    this.activated(state);
    const currentDigest = inputDigest(this.root, state.policy);
    if (!Array.isArray(reviews) || !reviews.length || reviews.length > 3 || reviews.some((review) => !isRecord(review)) || new Set(reviews.map((review) => review.dimension)).size !== reviews.length) {
      throw new NativeDeliveryError("INVALID_REVIEW", "Submit one result per required review dimension");
    }
    for (const review of reviews) {
      if (Object.keys(review).some((key) => ![
        "dimension",
        "passed",
        "notes",
        "reviewer",
        "provenance",
        "inputDigest",
        "runId",
        "revision"
      ].includes(key))) {
        throw new NativeDeliveryError("INVALID_REVIEW", "Unsupported review result fields");
      }
      if (state.level !== "L2" || state.stage !== "review" || state.verifiedInputDigest !== currentDigest || review.inputDigest !== currentDigest)
        throw new NativeDeliveryError("STALE_REVIEW", "Review requires current completed verification");
      if (review.runId !== void 0 && review.runId !== state.id || review.revision !== void 0 && review.revision !== expectedRevision) {
        throw new NativeDeliveryError("STALE_REVIEW", "Review run/context/revision does not match");
      }
      enumeration(review.dimension, ["requirement", "correctness", "security"], "dimension");
      enumeration(review.provenance, ["human", "independent-context"], "provenance");
      if (typeof review.passed !== "boolean")
        throw new NativeDeliveryError("INVALID_INPUT", "Review outcome must be explicit");
      requireString(review.notes, "review notes");
      requireString(review.reviewer, "reviewer");
    }
    for (const review of reviews) {
      const artifact = this.artifact(state, "review", { ...review, runId: state.id });
      state.reviews = state.reviews.filter((r) => r.dimension !== review.dimension);
      state.reviews.push({ ...review, artifact });
      if (!review.passed)
        state.blocker = `Unresolved ${review.dimension} review blocker`;
    }
    state.outcome = state.reviews.every((review) => review.passed) ? "active" : "blocked";
    if (state.outcome === "active")
      delete state.blocker;
    this.save(state);
    return this.view(state);
  }
  cancel() {
    const state = this.load(true);
    if (["completed", "cancelled"].includes(state.outcome))
      return this.view(state);
    for (const check of this.executionRecords(state))
      if (check.status === "pending")
        check.status = "cancelled";
    state.outcome = this.executionRecords(state).some((c) => c.status === "running") ? "cancelling" : "cancelled";
    state.blocker = state.outcome === "cancelling" ? "Waiting for native host cancellation/result; work is not yet confirmed stopped" : "Run cancelled; developer changes preserved";
    this.save(state);
    return this.view(state);
  }
  detach() {
    if (!this.owner)
      return;
    const state = this.load(true);
    if (this.executionRecords(state).some((c) => c.status === "running")) {
      throw new NativeDeliveryError("BUSY", "Host-owned work must settle before releasing ownership");
    }
    const owner = this.activeOwner();
    owner.released = true;
    atomicJSON(path4.join(this.lock, "owner.json"), owner);
    this.owner = void 0;
  }
  resume(expectedRevision, association) {
    const recoveryLock = path4.join(this.lock, "recovery");
    try {
      fs2.mkdirSync(recoveryLock);
    } catch (error) {
      if (isRecord(error) && error.code === "EEXIST")
        throw new NativeDeliveryError("CONFLICT", "Another recovery is in progress");
      throw error;
    }
    try {
      const owner = this.activeOwner();
      if (!owner.released) {
        let alive = true;
        try {
          process.kill(owner.pid, 0);
        } catch (error) {
          if (isRecord(error) && error.code === "ESRCH")
            alive = false;
          else
            throw error;
        }
        if (alive)
          throw new NativeDeliveryError("CONFLICT", "Previous owner is still live; release it before recovery");
      }
      const state = this.load();
      if (state.revision !== integer(expectedRevision))
        throw new NativeDeliveryError("STALE_REVISION", "Refresh before recovery");
      if (["completed", "cancelled"].includes(state.outcome))
        throw new NativeDeliveryError("TERMINAL_RUN", "Completed/cancelled runs cannot resume");
      this.fresh(state);
      if (association) {
        state.host = requireString(association.host, "host");
        state.sessionId = requireString(association.sessionId, "sessionId");
      }
      owner.token = this.token;
      owner.pid = process.pid;
      owner.released = false;
      atomicJSON(path4.join(this.lock, "owner.json"), owner);
      this.owner = owner;
      for (const check of this.executionRecords(state)) {
        if (check.status === "running") {
          state.recoveryPending = true;
          check.status = "unverified";
          check.reason = "Interrupted execution needs explicit reconciliation; not replayed";
        }
      }
      state.outcome = "blocked";
      state.blocker = state.recoveryPending ? "Uncertain prior execution: human /cronus reconcile <revision> must confirm side effects and stopped work" : "Recovered run; revalidate inputs and explicitly re-request verification";
      this.decision(state, "resume", inputDigest(this.root, state.policy));
      if (state.activation) {
        const previous = state.activation;
        const artifact = this.artifact(state, "activation-resume", previous);
        state.activation = createActivation(inputDigest(this.root, state.policy));
        state.activation.generatedPaths = [...previous.generatedPaths];
        if (previous.initialInventory)
          state.activation.initialInventory = previous.initialInventory;
        state.activation.previousArtifact = artifact;
        if (!state.recoveryPending)
          state.outcome = "active";
        state.blocker = state.recoveryPending ? state.blocker : "Reprobe the current native host before continuing";
      } else {
        state.blocker = "Legacy run has no initial activation inventory; cancel it and start a new managed run";
      }
      delete state.verifiedInputDigest;
      state.reviews = [];
      if (state.policy.maxVerifyFailures !== void 0) {
        state.checks = [];
        state.verifyWaveFailed = false;
      }
      this.save(state);
      return this.view(state);
    } finally {
      fs2.rmdirSync(recoveryLock);
    }
  }
  reconcile(expectedRevision) {
    const state = this.load(true);
    this.revision(state, expectedRevision);
    this.fresh(state);
    if (!state.recoveryPending)
      throw new NativeDeliveryError("INVALID_STAGE", "No uncertain execution needs reconciliation");
    this.decision(state, "reconcile-stopped-work-and-side-effects", inputDigest(this.root, state.policy));
    state.recoveryPending = false;
    state.blocker = "Prior execution reconciled by human; request fresh verification";
    if (state.activation && !activationReady(state.activation))
      state.outcome = "active";
    this.save(state);
    return this.view(state);
  }
  reviewsPassed(state, currentDigest) {
    return ["requirement", "correctness", "security"].every((dimension) => state.reviews.some((r) => r.dimension === dimension && r.passed && r.inputDigest === currentDigest));
  }
  view(state) {
    const currentDigest = inputDigest(this.root, state.policy);
    let stale = currentDigest !== state.verifiedInputDigest;
    let blocker = state.blocker;
    if (stale && state.verifiedInputDigest)
      blocker = "Product inputs changed after verification";
    if (fileDigest(scopedPath(this.root, state.policy.requirements)) !== state.requirementDigest) {
      stale = true;
      blocker = "Frozen requirements changed; reconcile in a new run";
    }
    if (state.policyPath && fileDigest(scopedPath(this.root, state.policyPath)) !== state.policyFileDigest) {
      stale = true;
      blocker = "Approved native policy changed";
    }
    if (state.verifiedInputDigest) {
      try {
        for (const check of state.checks) {
          const bound = check;
          if (check.status === "passed" && (!check.artifact || !bound.artifactDigest || fileDigest(scopedPath(this.root, check.artifact)) !== bound.artifactDigest)) {
            throw new NativeDeliveryError("INVALID_EVIDENCE", "Observed check artifact is missing or changed");
          }
        }
      } catch (error) {
        if (!(error instanceof NativeDeliveryError) && !(isRecord(error) && ["ENOENT", "ENOTDIR"].includes(String(error.code))))
          throw error;
        stale = true;
        blocker = `Required evidence is unavailable or invalid: ${String(error)}`;
      }
    }
    const checks = state.checks.map((check) => ({
      ...check,
      status: stale && check.status === "passed" ? "unverified" : check.status
    }));
    const criteria = state.policy.criteria.map((c) => {
      const records = c.checkIds.map((id) => checks.find((check) => check.id === id));
      return {
        id: c.id,
        description: c.description,
        outcome: state.baseline?.recording ? "unverified" : records.some((r) => r?.status === "failed") ? "failed" : records.every((r) => r?.status === "passed" && r.artifact) ? "passed" : "unverified",
        evidence: state.baseline?.recording ? [] : records.flatMap((r) => r?.artifact ? [r.artifact] : [])
      };
    });
    const completedBaselineIssue = state.outcome === "completed" && state.baseline && state.baseline.planDigest === state.plan?.digest ? this.baselineIssue(state) ?? (state.baseline.recording ? "Baseline recording is incomplete" : void 0) : void 0;
    if (completedBaselineIssue)
      blocker = completedBaselineIssue;
    const success = state.outcome === "completed" && !completedBaselineIssue && !stale && activationReady(state.activation) && criteria.every((c) => c.outcome === "passed") && (state.level === "L1" || this.reviewsPassed(state, currentDigest));
    const next = [];
    const terminal = ["completed", "cancelled"].includes(state.outcome);
    if (completedBaselineIssue) {
      next.push("Completed run has incomplete baseline evidence; start a new managed run");
    } else if (state.outcome === "cancelling") {
      next.push("Use native host stop and wait for terminal evidence before releasing ownership");
    } else if (state.recoveryPending && !terminal) {
      next.push(`Human: /cronus reconcile ${state.revision} after inspecting stopped work and side effects`);
    } else if (!state.activation && !terminal) {
      next.push("Legacy run has no initial activation inventory; cancel/resume only for inspection, then start a new managed run");
    } else if (state.activation && !activationReady(state.activation) && !terminal) {
      const probes = state.activation.probes;
      if (state.outcome === "blocked" || currentDigest !== state.activation.baselineInputDigest) {
        next.push("Activation is unverified; inspect the blocker, cancel/release this run and explicitly start a new managed run");
      } else if (probes.some((probe) => probe.status === "running")) {
        next.push("Wait for the native activation terminal result; do not replay pending work");
      } else {
        next.push("Complete native activation before planning/editing: request cronus_status, then follow the exact native shell work below");
        const probe = probes.find((candidate) => candidate.status === "pending");
        if (probe)
          next.push(`Run native shell at ${state.root}: ${probe.command}`);
      }
    } else if (activationReady(state.activation) && !terminal) {
      if (state.stage === "plan") {
        if (state.plan) {
          next.push(`Human: /cronus approve ${state.revision} after reviewing the plan artifact`);
        } else if (state.policy.requiredPlanSections?.length) {
          next.push(`Submit a scoped plan with cronus_plan including required sections: ${state.policy.requiredPlanSections.map((s) => `## ${s}`).join(", ")}`);
        } else {
          next.push("Submit a scoped plan with cronus_plan");
        }
      }
      if (state.stage === "implement") {
        next.push(state.baseline?.recording ? this.baselineIssue(state) ?? "Baseline recorded; make the approved product change, then call cronus_implemented and rerun checks" : state.policy.readOnly ? "Complete the read-only investigation without native file edits, then call cronus_implemented to start approved checks" : "Implement using authorized native tools, then cronus_implemented");
      }
      if (state.stage === "verify") {
        const running = checks.some((c) => c.status === "running");
        if (!running && (checks.length === 0 || state.outcome === "failed" || !checks.some((c) => c.status === "pending") && checks.some((c) => ["failed", "unverified"].includes(c.status)))) {
          next.push("Request fresh checks with cronus_verify");
        }
        if (state.outcome === "active") {
          for (const check of checks) {
            const definition = state.policy.checks.find((c) => c.id === check.id);
            if (check.status === "pending" && definition)
              next.push(`Run native shell at ${state.root}: ${definition.command}`);
          }
        } else if (running) {
          next.push("Wait for running checks to finish before requesting fresh verification");
        }
      }
      if (state.stage === "review") {
        next.push(this.autonomous(state) ? 'Submit current requirement, correctness and security reviews through the independent review bridge with provenance "independent-context"; three current reviews required' : `Human: /cronus review <requirement|correctness|security> <pass|fail> ${state.revision} <notes>; three current reviews required`);
      }
      if (state.stage === "finalize" && !success) {
        const issue = state.baseline && state.baseline.planDigest === state.plan?.digest ? this.baselineIssue(state) : void 0;
        next.push(issue ? `${issue}; restore original inputs and retry with cronus_implemented baseline: true and cronus_verify, or submit a revised plan` : "Finalize current evidence with cronus_finalize");
      }
      if (blocker && !next.some((n) => n.includes("blocker") || n.includes("reconcile"))) {
        next.push(`Resolve blocker: ${blocker}`);
      }
    }
    const passedCount = checks.filter((c) => c.status === "passed").length;
    const totalDurationMs = checks.reduce((acc, c) => acc + (c.durationMs || 0), 0);
    const summary = `${state.stage}:${state.outcome} [${state.level}] checks=${passedCount}/${checks.length} success=${success}`;
    return {
      runId: state.id,
      revision: state.revision,
      stage: state.stage,
      summary,
      outcome: state.outcome === "completed" && !success ? "blocked" : state.outcome,
      success,
      level: state.level,
      inputDigest: currentDigest,
      checks,
      criteria,
      next,
      ...state.baseline ? { baseline: {
        planDigest: state.baseline.planDigest,
        inputDigest: state.baseline.inputDigest,
        recording: state.baseline.recording,
        checks: this.baselineChecks(state)
      } } : {},
      ...state.stage === "review" ? {
        reviewRequest: {
          runId: state.id,
          revision: state.revision,
          inputDigest: currentDigest
        }
      } : {},
      ...totalDurationMs > 0 ? { totalDurationMs } : {},
      ...state.activation ? { activation: state.activation } : {},
      ...blocker ? { blocker } : {},
      ...success ? { achieved: state.level === "L1" ? "local_verified" : "review_completed" } : {},
      ...state.finalArtifact ? { finalArtifact: state.finalArtifact } : {},
      ...state.plan ? { plan: state.plan } : {}
    };
  }
};

// packages/cronus-core/dist/native/session.js
import fs3 from "node:fs";
import path5 from "node:path";
import { randomUUID as randomUUID4 } from "node:crypto";
var NATIVE_WORKFLOW = `Cronus managed delivery:
1. Human activates /cronus start L1 or L2 using cronus.native.json.
2. Read cronus_status and complete its exact native activation probes before any
   edit or plan: the harmless guard probe must be denied; the Git inventory
   command must return real native evidence. Native permissions still apply.
   Submit factual scoped plan content with cronus_plan (including any required
   ## plan sections declared in cronus.native.json).
3. In a gated policy, wait for human /cronus approve <revision>. In an
   autonomous policy (delivery.mode autonomous in cronus.native.json), plan
   submission self-approves and the decisions ledger records the agent decision.
   A readOnly policy forbids native file edits; other implementation uses scoped
   native file tools.
4. Call cronus_implemented, then cronus_verify. To capture a pre-edit baseline,
   call cronus_implemented with baseline: true before edits, then cronus_verify.
   Complete every baseline check before editing; unavailable or truncated output
   requires a complete retry or a new run with observable, quieter approved
   checks. Make the approved change and repeat both calls without baseline.
   Baseline outputs remain in cronus_status with their plan digest; they cannot
   authorize signoff. Run each exact requested command through the host's normal
   shell tool at the worktree root. Native result events, not submitted PASS
   text, provide verification evidence. Repeated failed verify waves trigger
   maxVerifyFailures back to plan + human approval when configured.
5. L2 needs current human or independent-context requirement, correctness and
   security reviews. Missing reviews remain unverified. Independent handoff must
   supply current cronus_status.reviewRequest {runId,revision,inputDigest} to
   reviewer. Submit result
   {dimension,passed,notes,reviewer,provenance:"independent-context",runId,
   revision,inputDigest} through independent review bridge, not human review
   syntax. Never stamp unrelated results.
6. Call cronus_finalize. Report completed only if its structured success=true.
Use current revision from cronus_status for every transition. In a gated policy,
changed executable inputs require human /cronus approve-checks; in an autonomous
policy the next cronus_verify re-approves them as a recorded agent decision, and
uncertain prior execution auto-reconciles. Start, policy content and policy
changes always remain human decisions. Explain blockers and wait for the named
human action unless the policy is autonomous. Preserve unrelated work.`;
var HUMAN_COMMAND_ALIASES = {
  s: "status",
  h: "help",
  r: "resume",
  c: "cancel",
  a: "approve"
};
var NATIVE_TOOLS = [
  { name: "cronus_status", description: `Read authoritative delivery state and required next work.
PRD drafting outside managed delivery uses this host session's selected model.
Run cronus prd context <brief.md> for facts and digest. Write
.cronus-evidence/prd-candidate.json with contextDigest and draft fields:
title, user, problem, outcomes, inScope, outOfScope, flows, acceptanceCriteria,
edgeCases, risks, openQuestions. Title is a string; user and problem are items
or null; the rest are item arrays. Items have text and sourceIds from facts
(or [] for proposals). Run cronus prd draft <brief.md> to validate an
unapproved draft; human approval remains separate.`, transition: false },
  { name: "cronus_plan", description: "Submit factual plan content. Gated policies wait for human approval of plan and supplied context; autonomous policies self-approve.", transition: true },
  { name: "cronus_implemented", description: "Finish approved implementation and invalidate older evidence. For an initial performance or metric baseline only, pass baseline: true before edits.", transition: true },
  { name: "cronus_verify", description: "Queue exact checks for native host shell execution; does not spawn hidden processes.", transition: true },
  { name: "cronus_finalize", description: "Conclude delivery only with all required current evidence.", transition: true },
  { name: "cronus_cancel", description: "Cancel the run; running host work remains pending until it settles.", transition: false }
];
var NativeSession = class {
  directory;
  host;
  sessionId;
  delivery;
  managed = false;
  claimed = /* @__PURE__ */ new Map();
  constructor(directory, host, sessionId) {
    this.directory = directory;
    this.host = host;
    this.sessionId = sessionId;
  }
  get active() {
    return this.managed;
  }
  get worktreeRoot() {
    return this.kernel().root;
  }
  kernel() {
    this.delivery ??= new NativeDelivery(this.directory);
    return this.delivery;
  }
  owned() {
    if (!this.managed)
      throw new NativeDeliveryError("INACTIVE", "Human /cronus start L1|L2 or /cronus resume is required");
    return this.kernel();
  }
  /** Records independent subagent review verdicts with 'independent-context' provenance. */
  recordSubagentReviews(reviews, expectedRevision) {
    const delivery = this.owned();
    if (!Array.isArray(reviews) || reviews.some((review) => !isRecord(review) || review.provenance !== "independent-context")) {
      throw new NativeDeliveryError("INVALID_REVIEW", "Independent bridge requires independent-context provenance");
    }
    return delivery.recordReviews(reviews, expectedRevision);
  }
  /** Requires native human authority, never a model's claimed approval. */
  humanCommand(text) {
    const [rawCommand = "status", ...args] = text.trim() ? text.trim().split(/\s+/) : ["status"];
    const command2 = HUMAN_COMMAND_ALIASES[rawCommand] ?? rawCommand;
    const kernel = this.kernel();
    switch (command2) {
      case "start": {
        const level = args[0];
        if (level !== "L1" && level !== "L2")
          throw new NativeDeliveryError("INVALID_LEVEL", "Use /cronus start L1|L2 [policy-path]");
        const policyPath = args[1] ?? "cronus.native.json";
        const result = kernel.start({
          level,
          policy: readNativePolicy(this.directory, policyPath),
          policyPath,
          host: this.host,
          sessionId: this.sessionId
        });
        this.managed = true;
        return result;
      }
      case "status":
        return kernel.status();
      case "resume": {
        const result = kernel.resume(kernel.status().revision, { host: this.host, sessionId: this.sessionId });
        this.managed = true;
        return result;
      }
      case "approve":
        return this.owned().approvePlan(this.commandRevision(args[0]));
      case "approve-checks":
        return this.owned().approveChecks(this.commandRevision(args[0]));
      case "reconcile":
        return this.owned().reconcile(this.commandRevision(args[0]));
      case "review": {
        const dimension = args[0];
        if (!["requirement", "correctness", "security"].some((d) => d === dimension) || args[1] !== "pass" && args[1] !== "fail" || args.length < 4) {
          throw new NativeDeliveryError("INVALID_REVIEW", "Use /cronus review <requirement|correctness|security> <pass|fail> <revision> <notes>");
        }
        let reviewer = `human:${this.host}:${this.sessionId}`;
        let provenance = "human";
        const noteTokens = [];
        for (let i = 3; i < args.length; i++) {
          if (args[i] === "--provenance" && (args[i + 1] === "human" || args[i + 1] === "independent-context")) {
            provenance = args[++i];
          } else if (args[i] === "--reviewer" && args[i + 1]) {
            reviewer = args[++i];
          } else {
            noteTokens.push(args[i]);
          }
        }
        const status = kernel.status();
        return this.owned().recordReview({
          dimension,
          passed: args[1] === "pass",
          notes: noteTokens.join(" "),
          reviewer,
          provenance,
          inputDigest: requireString(status.inputDigest, "inputDigest")
        }, this.commandRevision(args[2]));
      }
      case "cancel":
        return this.present(this.owned().cancel());
      case "release": {
        const result = this.owned().status();
        kernel.detach();
        this.managed = false;
        return result;
      }
      case "help":
        return {
          runId: "cronus-help",
          revision: 0,
          stage: "understand",
          outcome: "active",
          success: false,
          level: "L1",
          checks: [],
          criteria: [],
          next: [
            "/cronus start L1|L2 [policy-path] - Begin a new managed delivery run",
            "/cronus status - Inspect current authoritative delivery state",
            "/cronus approve <revision> - Approve current implementation plan",
            "/cronus approve-checks <revision> - Re-approve updated check scripts",
            "/cronus review <dim> <pass|fail> <revision> <notes> - Record displayed-context human review",
            "/cronus reconcile <revision> - Acknowledge prior external side effects",
            "/cronus resume - Resume an interrupted managed delivery run",
            "/cronus release - Detach current run from active session control",
            "/cronus cancel - Cancel active delivery run"
          ]
        };
      default:
        throw new NativeDeliveryError("INVALID_COMMAND", "Use start, status, approve, approve-checks, review, cancel, release, resume, reconcile or help", "Run /cronus help to view available human commands and syntax");
    }
  }
  previewHumanCommand(text) {
    const [rawCommand = "status"] = text.trim() ? text.trim().split(/\s+/) : ["status"];
    const command2 = HUMAN_COMMAND_ALIASES[rawCommand] ?? rawCommand;
    if (command2 === "help")
      return { command: "help" };
    return this.kernel().status();
  }
  commandRevision(value) {
    if (value === void 0 || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
      throw new NativeDeliveryError("INVALID_REVISION", "Human decision requires the exact revision shown by /cronus status");
    }
    return Number(value);
  }
  present(status) {
    if (status.outcome === "completed" || status.outcome === "cancelled")
      this.managed = false;
    return status;
  }
  tool(name, args) {
    const definition = NATIVE_TOOLS.find((tool) => tool.name === name);
    if (!definition)
      throw new NativeDeliveryError("INVALID_TOOL", `Unsupported Cronus tool: ${name}`);
    if (args.baseline !== void 0 && (name !== "cronus_implemented" || typeof args.baseline !== "boolean")) {
      throw new NativeDeliveryError("INVALID_INPUT", "baseline requires cronus_implemented and a boolean value");
    }
    if (this.managed)
      this.kernel().observeWorkflowTool(definition.name);
    if (name === "cronus_status")
      return this.kernel().status();
    const kernel = this.owned();
    if (name === "cronus_cancel")
      return this.present(kernel.cancel());
    const operationId = args.operationId ?? randomUUID4();
    if (!Number.isSafeInteger(args.expectedRevision) || args.expectedRevision === void 0) {
      throw new NativeDeliveryError("INVALID_REVISION", "expectedRevision from cronus_status is required");
    }
    if (name === "cronus_verify")
      return kernel.verify(operationId, args.expectedRevision);
    if (name === "cronus_plan") {
      return kernel.advance({
        kind: "plan",
        content: requireString(args.content, "content"),
        operationId,
        expectedRevision: args.expectedRevision
      });
    }
    if (name === "cronus_implemented") {
      return this.present(kernel.advance({
        kind: "implementation-complete",
        ...args.baseline !== void 0 ? { baseline: args.baseline } : {},
        operationId,
        expectedRevision: args.expectedRevision
      }));
    }
    if (name === "cronus_finalize") {
      return this.present(kernel.advance({ kind: "finalize", operationId, expectedRevision: args.expectedRevision }));
    }
    throw new NativeDeliveryError("INVALID_TOOL", `Unsupported Cronus tool: ${name}`);
  }
  before(invocationId, action) {
    if (!this.managed)
      return void 0;
    const kernel = this.kernel();
    const denied = kernel.guard(action);
    if (denied && !denied.startsWith(GUARD_BLOCK_PREFIX))
      return denied;
    if (action.kind === "shell" && action.command) {
      const cwd = action.cwd ?? kernel.root;
      if (kernel.claimCheck(invocationId, action.command, cwd)) {
        this.claimed.set(invocationId, { command: action.command, cwd, startedAt: Date.now() });
      } else
        return denied ?? "Managed native shell requires an acquired pending verification claim";
    }
    return denied;
  }
  after(invocationId, result) {
    const claimed = this.claimed.get(invocationId);
    if (!claimed)
      return void 0;
    const changed = result.observedCommand !== void 0 && result.observedCommand !== claimed.command;
    const status = this.kernel().observeCheck({
      invocationId,
      command: claimed.command,
      cwd: claimed.cwd,
      ...result,
      durationMs: Math.max(0, Date.now() - claimed.startedAt),
      commandUnchanged: !changed,
      passed: result.passed && !changed,
      output: changed ? "Native command mutated after authorization; original check not verified\n" + result.output : result.output
    });
    this.claimed.delete(invocationId);
    return this.present(status);
  }
  shutdown() {
    if (!this.managed)
      return;
    const kernel = this.kernel();
    if (this.claimed.size > 0) {
      kernel.cancel();
      throw new NativeDeliveryError("HOST_WORK_PENDING", "Native checks have not settled; ownership retained for explicit recovery");
    }
    kernel.detach();
    this.managed = false;
  }
};
function isDeliveryRunActive(directory) {
  try {
    const ownerFile = path5.join(directory, ".cronus-evidence", "control", "writer", "owner.json");
    if (fs3.existsSync(ownerFile)) {
      const parsed = JSON.parse(fs3.readFileSync(ownerFile, "utf-8"));
      return Boolean(parsed && !parsed.released);
    }
  } catch {
  }
  return false;
}

// packages/cronus-core/dist/native/tools.js
import fs4 from "node:fs";
import path6 from "node:path";
var SINGLE_PATH_KEYS = ["path", "filePath", "file_path", "file"];
var READ_PATH_KEYS = [...SINGLE_PATH_KEYS, "directory", "dir"];
var SHELL_CWD_KEYS = ["workdir", "cwd", "directory", "dir"];
var PATCH_KEYS = ["patch", "patchText", "input"];
var PATTERN_KEYS = ["pattern", "patterns", "glob", "iglob", "include", "name"];
var RECURSIVE_READ_TOOLS = /* @__PURE__ */ new Set(["grep", "glob", "find", "view"]);
var WRITE_TOOLS = /* @__PURE__ */ new Set(["write", "write_file", "edit", "edit_file", "multiedit", "create"]);
var READ_TOOLS = /* @__PURE__ */ new Set(["read", "read_file", "list", "ls", "glob", "find", "grep", "list_directory", "view"]);
function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0 && !value.includes("\0") ? value : void 0;
}
function hasUnsafePathSyntax(value) {
  return value.includes("\\") || value.includes("\0") || /^[a-zA-Z]:/.test(value);
}
function collectAliasedPaths(source, keys, includePathsList) {
  const paths = [];
  for (const key of keys) {
    if (source[key] === void 0)
      continue;
    const value = nonEmptyString(source[key]);
    if (!value || hasUnsafePathSyntax(value))
      return { paths: [], invalid: true };
    paths.push(value);
  }
  if (includePathsList && source.paths !== void 0) {
    const raw = source.paths;
    if (typeof raw === "string") {
      const value = nonEmptyString(raw);
      if (!value || hasUnsafePathSyntax(value))
        return { paths: [], invalid: true };
      paths.push(value);
    } else if (Array.isArray(raw) && raw.length > 0) {
      for (const entry of raw) {
        const value = nonEmptyString(entry);
        if (!value || hasUnsafePathSyntax(value))
          return { paths: [], invalid: true };
        paths.push(value);
      }
    } else {
      return { paths: [], invalid: true };
    }
  }
  return { paths, invalid: false };
}
function isUnsafePatternText(value) {
  if (typeof value !== "string")
    return true;
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes("\0") || trimmed.includes("\\"))
    return true;
  if (trimmed.includes("..") || /\[[^\]]*\.[^\]]*\]/.test(trimmed))
    return true;
  return /(^|[{,!])\s*(?:\/|[a-zA-Z]:)/.test(trimmed);
}
function hasUnsafePatterns(args) {
  for (const key of PATTERN_KEYS) {
    const value = args[key];
    if (value === void 0)
      continue;
    if (key === "patterns") {
      if (!Array.isArray(value) || value.length === 0 || value.some(isUnsafePatternText))
        return true;
    } else if (isUnsafePatternText(value)) {
      return true;
    }
  }
  return false;
}
var PATCH_TARGET_RE = /^\s*\*\*\*\s+(?:Add File|Update File|Delete File|Move to):(.*)$/;
var PATCH_META_RE = /^\s*\*\*\*\s+(?:Begin Patch|End Patch|End of File)\s*$/;
var SUSPECT_PATCH_DIRECTIVE_RE = /^(?:\s*\*\*\*|(?:---|\+\+\+)\s+\S+|(?:rename|copy)\s+to\s+\S+)/i;
function nativeToolAction(name, value, directory) {
  if (NATIVE_TOOLS.some((tool) => tool.name === name))
    return { kind: "cronus" };
  const args = isRecord(value) ? value : {};
  if (name === "bash") {
    let resolvedCwd;
    for (const key of SHELL_CWD_KEYS) {
      if (args[key] === void 0)
        continue;
      const raw = nonEmptyString(args[key]);
      if (!raw || hasUnsafePathSyntax(raw))
        return { kind: "unknown" };
      const candidate = path6.resolve(directory, raw);
      if (resolvedCwd !== void 0 && resolvedCwd !== candidate)
        return { kind: "unknown" };
      resolvedCwd = candidate;
    }
    const cwd = resolvedCwd ?? directory;
    const background = args.mode !== void 0 && args.mode !== "sync" || args.detach !== void 0 && args.detach !== false || args.run_in_background !== void 0 && args.run_in_background !== false || args.background !== void 0 && args.background !== false;
    return {
      kind: "shell",
      cwd,
      ...typeof args.command === "string" ? { command: args.command } : {},
      ...background ? { background: true } : {}
    };
  }
  const canonicalDirectory = fs4.realpathSync(directory);
  const normalize = (filename) => {
    if (!path6.isAbsolute(filename))
      return path6.resolve(canonicalDirectory, filename);
    if (filename === directory || filename.startsWith(directory + path6.sep)) {
      return path6.resolve(canonicalDirectory, path6.relative(directory, filename));
    }
    return filename;
  };
  if (name === "apply_patch") {
    if (SINGLE_PATH_KEYS.some((key) => args[key] !== void 0) || args.paths !== void 0) {
      return { kind: "unknown" };
    }
    const patches = [];
    for (const key of PATCH_KEYS) {
      if (args[key] === void 0)
        continue;
      const text = nonEmptyString(args[key]);
      if (!text)
        return { kind: "unknown" };
      patches.push(text);
    }
    if (patches.length === 0)
      return { kind: "unknown" };
    const paths = [];
    for (const patch of patches) {
      let foundTarget = false;
      for (const rawLine of patch.replace(/\r\n/g, "\n").split("\n")) {
        const line = rawLine.replace(/\r$/, "");
        const targetMatch = PATCH_TARGET_RE.exec(line);
        if (targetMatch) {
          const target = targetMatch[1].trim();
          if (!target || hasUnsafePathSyntax(target))
            return { kind: "unknown" };
          paths.push(normalize(target));
          foundTarget = true;
          continue;
        }
        if (PATCH_META_RE.test(line))
          continue;
        if (SUSPECT_PATCH_DIRECTIVE_RE.test(line))
          return { kind: "unknown" };
      }
      if (!foundTarget)
        return { kind: "unknown" };
    }
    return paths.length > 0 ? { kind: "write", paths } : { kind: "unknown" };
  }
  if (WRITE_TOOLS.has(name)) {
    const topLevel = collectAliasedPaths(args, SINGLE_PATH_KEYS, true);
    if (topLevel.invalid)
      return { kind: "unknown" };
    const paths = [...topLevel.paths];
    for (const listKey of ["edits", "files"]) {
      const entries2 = args[listKey];
      if (entries2 === void 0)
        continue;
      if (!Array.isArray(entries2) || entries2.length === 0)
        return { kind: "unknown" };
      for (const entry of entries2) {
        if (!isRecord(entry))
          return { kind: "unknown" };
        const nested = collectAliasedPaths(entry, SINGLE_PATH_KEYS, true);
        if (nested.invalid)
          return { kind: "unknown" };
        if (nested.paths.length === 0 && (listKey === "files" || topLevel.paths.length === 0)) {
          return { kind: "unknown" };
        }
        paths.push(...nested.paths);
      }
    }
    return paths.length > 0 ? { kind: "write", paths: paths.map(normalize) } : { kind: "unknown" };
  }
  if (READ_TOOLS.has(name)) {
    if (hasUnsafePatterns(args))
      return { kind: "unknown" };
    if (args.recursive !== void 0 && typeof args.recursive !== "boolean")
      return { kind: "unknown" };
    const collected = collectAliasedPaths(args, READ_PATH_KEYS, true);
    if (collected.invalid)
      return { kind: "unknown" };
    const targets = collected.paths.length > 0 ? collected.paths : ["."];
    const recursive = RECURSIVE_READ_TOOLS.has(name) || args.recursive === true;
    return {
      kind: "read",
      paths: targets.map(normalize),
      ...recursive ? { recursive: true } : {}
    };
  }
  return { kind: "unknown" };
}

// packages/cronus-copilot/src/index.ts
var PLUGIN_VERSION = "0.4.0";
var TOOL_PARAMETERS = {
  type: "object",
  properties: {
    expectedRevision: { type: "integer", minimum: 0 },
    content: { type: "string" },
    operationId: { type: "string" }
  },
  additionalProperties: false
};
var ZERO_ARG_CONTROL_VERBS = /* @__PURE__ */ new Set(["status", "s", "resume", "r", "release", "cancel", "c", "help", "h"]);
var REVIEW_DIMENSIONS = /* @__PURE__ */ new Set(["requirement", "correctness", "security"]);
function extractHumanCommand(prompt) {
  const direct = /^\s*\/cronus(?:\s+(.*))?$/su.exec(prompt);
  if (direct) return (direct[1] ?? "").trim();
  if (!prompt.includes('<skill-context name="cronus">')) return void 0;
  const skillBlock = /<skill-context name="cronus">([\s\S]*?)<\/skill-context>/u.exec(prompt);
  if (!skillBlock) return void 0;
  const argsMatch = /^\s*ARGUMENTS:\s*(.+?)\s*$/mu.exec(skillBlock[1]);
  if (!argsMatch) return void 0;
  const args = argsMatch[1].trim();
  if (!args) return void 0;
  return isControlCommandSyntax(args) ? args : void 0;
}
function isControlCommandSyntax(text) {
  const tokens = text.trim().split(/\s+/);
  const [verb = "", a1, a2, a3] = tokens;
  if (ZERO_ARG_CONTROL_VERBS.has(verb)) return tokens.length === 1;
  if (verb === "start") return (a1 === "L1" || a1 === "L2") && tokens.length <= 3;
  if (verb === "approve" || verb === "a" || verb === "approve-checks" || verb === "reconcile") {
    return tokens.length === 2 && /^\d+$/.test(a1 ?? "");
  }
  if (verb === "review") {
    return tokens.length >= 5 && REVIEW_DIMENSIONS.has(a1 ?? "") && (a2 === "pass" || a2 === "fail") && /^\d+$/.test(a3 ?? "");
  }
  return false;
}
function parseShellOutcome(toolResult) {
  const captured = typeof toolResult?.textResultForLlm === "string" ? toolResult.textResultForLlm : void 0;
  const output = captured ?? toolResult?.error ?? "Native shell result recorded";
  if (toolResult?.resultType !== "success") {
    return { passed: false, output, outputAvailable: captured !== void 0 };
  }
  if (typeof toolResult.shellExecution?.exitCode === "number") {
    return { passed: toolResult.shellExecution.exitCode === 0, output, outputAvailable: captured !== void 0 };
  }
  const tail = captured ? captured.trimEnd().split(/\r?\n/).slice(-3).join("\n") : "";
  const exitMatch = /(?:completed with exit code|exited with (?:error:\s*)?exit (?:status|code))\s+(\d+)/i.exec(tail);
  if (exitMatch) {
    return { passed: Number(exitMatch[1]) === 0, output, outputAvailable: captured !== void 0 };
  }
  return { passed: true, output, outputAvailable: captured !== void 0 };
}
function createCronusPlugin(directory) {
  const defaultDir = canonicalDir(directory);
  const sessions = /* @__PURE__ */ new Map();
  const pendingShell = [];
  const pendingPromptRewrite = /* @__PURE__ */ new Map();
  let lastSessionId;
  let lastWorkspaceDir = defaultDir;
  const getSession = (id, workspaceDir) => {
    const resolvedId = id || lastSessionId || "copilot-mcp";
    const resolvedDir = workspaceDir ? canonicalDir(workspaceDir) : lastWorkspaceDir;
    if (id) lastSessionId = id;
    if (workspaceDir) lastWorkspaceDir = resolvedDir;
    const existing = sessions.get(resolvedId);
    if (existing && (existing.cwd === resolvedDir || existing.managed.active)) {
      return existing.managed;
    }
    const managed = new NativeSession(resolvedDir, "copilot", resolvedId);
    sessions.set(resolvedId, { managed, cwd: resolvedDir });
    return managed;
  };
  const tools = NATIVE_TOOLS.map((definition) => ({
    name: definition.name,
    description: definition.description + (definition.name === "cronus_status" ? "\nCopilot CLI: /cronus commands are typed by the human directly into the chat input (or via the Cronus plugin control CLI); the model cannot issue or authorize them.\n" + NATIVE_WORKFLOW : definition.name === "cronus_plan" ? "\nNote: Submitting a plan transitions the run to waiting for human approval (/cronus approve <rev>)." : definition.name === "cronus_verify" ? "\nNote: Run each pending check command using the native shell tool at the worktree root." : ""),
    inputSchema: definition.name === "cronus_implemented" ? {
      ...TOOL_PARAMETERS,
      properties: {
        ...TOOL_PARAMETERS.properties,
        baseline: { type: "boolean" }
      }
    } : TOOL_PARAMETERS
  }));
  function handleToolCall(name, args = {}, sessionId) {
    return getSession(sessionId).tool(name, args);
  }
  function humanCommand(command2, sessionId, workspaceDir) {
    return getSession(sessionId, workspaceDir).humanCommand(command2);
  }
  function executeHumanPrompt(sessionId, command2, workspaceDir) {
    try {
      const state = getSession(sessionId, workspaceDir).humanCommand(command2);
      return { command: command2, ok: true, payload: JSON.stringify(state, null, 2) };
    } catch (error) {
      return { command: command2, ok: false, payload: error instanceof Error ? error.message : String(error) };
    }
  }
  function formatPromptRewrite(entry) {
    const label = `/cronus ${entry.command || "status"}`.trim();
    return entry.ok ? `[Cronus human control executed: ${label}]
Do not re-execute this command. Authoritative Cronus state:
${entry.payload}` : `[Cronus human control error: ${label}]
Report this Cronus error verbatim to the user:
${entry.payload}`;
  }
  function takePendingShell(sessionId, toolCallId, command2) {
    if (toolCallId) {
      const index = pendingShell.findIndex((entry) => entry.toolCallId === toolCallId);
      if (index !== -1) return pendingShell.splice(index, 1)[0];
    }
    if (command2 !== void 0) {
      const index = pendingShell.findIndex((entry) => entry.sessionId === sessionId && entry.command === command2);
      if (index !== -1) return pendingShell.splice(index, 1)[0];
    }
    const forSession = pendingShell.filter((entry) => entry.sessionId === sessionId);
    if (forSession.length === 1) {
      const index = pendingShell.indexOf(forSession[0]);
      return pendingShell.splice(index, 1)[0];
    }
    return void 0;
  }
  function handleHook(event, payload) {
    const sessionId = payload.sessionId || lastSessionId || "copilot-mcp";
    const workdir = payload.workingDirectory || payload.cwd || lastWorkspaceDir || defaultDir;
    lastSessionId = sessionId;
    if (payload.workingDirectory || payload.cwd) lastWorkspaceDir = canonicalDir(workdir);
    switch (event) {
      case "userPromptSubmitted": {
        const command2 = typeof payload.prompt === "string" ? extractHumanCommand(payload.prompt) : void 0;
        if (command2 === void 0) return void 0;
        const outcome = executeHumanPrompt(sessionId, command2, workdir);
        pendingPromptRewrite.set(sessionId, outcome);
        return void 0;
      }
      case "userPromptTransformed": {
        let outcome = pendingPromptRewrite.get(sessionId);
        if (outcome) {
          pendingPromptRewrite.delete(sessionId);
        } else {
          const candidate = typeof payload.transformedPrompt === "string" ? extractHumanCommand(payload.transformedPrompt) : typeof payload.prompt === "string" ? extractHumanCommand(payload.prompt) : void 0;
          if (candidate !== void 0) outcome = executeHumanPrompt(sessionId, candidate, workdir);
        }
        return outcome ? { modifiedTransformedPrompt: formatPromptRewrite(outcome) } : void 0;
      }
      case "preToolUse": {
        const managed = sessions.get(sessionId)?.managed;
        if (!managed?.active || typeof payload.toolName !== "string") return void 0;
        try {
          const action = nativeToolAction(payload.toolName, payload.toolArgs, workdir);
          const invocationId = payload.toolCallId || crypto.randomUUID();
          const denied = managed.before(invocationId, action);
          if (denied?.startsWith(GUARD_BLOCK_PREFIX)) {
            managed.after(invocationId, { passed: false, output: denied, observedCommand: action.command });
          } else if (!denied && action.kind === "shell" && action.command) {
            pendingShell.push({ invocationId, sessionId, toolCallId: payload.toolCallId, command: action.command });
          }
          return denied ? { permissionDecision: "deny", permissionDecisionReason: denied } : void 0;
        } catch (error) {
          return { permissionDecision: "deny", permissionDecisionReason: error instanceof Error ? error.message : String(error) };
        }
      }
      case "postToolUse": {
        const managed = sessions.get(sessionId)?.managed;
        if (!managed?.active || typeof payload.toolName !== "string") return void 0;
        const action = nativeToolAction(payload.toolName, payload.toolArgs, workdir);
        if (action.kind !== "shell") return void 0;
        const pending = takePendingShell(sessionId, payload.toolCallId, action.command);
        if (!pending) return void 0;
        const outcome = parseShellOutcome(payload.toolResult);
        managed.after(pending.invocationId, {
          passed: outcome.passed,
          output: outcome.output,
          outputAvailable: outcome.outputAvailable,
          observedCommand: action.command ?? pending.command
        });
        return void 0;
      }
      case "postToolUseFailure": {
        const managed = sessions.get(sessionId)?.managed;
        if (!managed?.active || typeof payload.toolName !== "string") return void 0;
        const action = nativeToolAction(payload.toolName, payload.toolArgs, workdir);
        const pending = takePendingShell(sessionId, payload.toolCallId, action.command);
        if (!pending) return void 0;
        managed.after(pending.invocationId, {
          passed: false,
          output: typeof payload.error === "string" ? payload.error : "Native shell tool failed",
          outputAvailable: false,
          observedCommand: action.command ?? pending.command
        });
        return void 0;
      }
      case "sessionEnd": {
        const entry = sessions.get(sessionId);
        pendingPromptRewrite.delete(sessionId);
        if (!entry) return void 0;
        try {
          entry.managed.shutdown();
        } finally {
          sessions.delete(sessionId);
          for (let i = pendingShell.length - 1; i >= 0; i--) {
            if (pendingShell[i].sessionId === sessionId) pendingShell.splice(i, 1);
          }
          if (lastSessionId === sessionId) lastSessionId = void 0;
        }
        return void 0;
      }
    }
  }
  function handleMcpMessage(message) {
    const hasId = message.id !== void 0;
    if (!hasId) return void 0;
    const id = message.id ?? null;
    switch (message.method) {
      case "initialize":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: typeof message.params?.protocolVersion === "string" ? message.params.protocolVersion : "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: "cronus", version: PLUGIN_VERSION }
          }
        };
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list":
        return { jsonrpc: "2.0", id, result: { tools } };
      case "tools/call": {
        const params = isRecord(message.params) ? message.params : {};
        const name = typeof params.name === "string" ? params.name : "";
        const args = isRecord(params.arguments) ? params.arguments : {};
        try {
          const result = handleToolCall(name, args);
          return {
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] }
          };
        } catch (error) {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }]
            }
          };
        }
      }
      default:
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${message.method}` } };
    }
  }
  function shutdown() {
    for (const [id, entry] of [...sessions]) {
      try {
        entry.managed.shutdown();
      } catch {
      } finally {
        sessions.delete(id);
      }
    }
    pendingShell.length = 0;
    pendingPromptRewrite.clear();
    lastSessionId = void 0;
  }
  return { tools, humanCommand, handleToolCall, handleHook, handleMcpMessage, shutdown };
}
function bridgeRoot() {
  if (process.env.CRONUS_COPILOT_BRIDGE_DIR) return process.env.CRONUS_COPILOT_BRIDGE_DIR;
  const pluginData = process.env.COPILOT_PLUGIN_DATA || process.env.PLUGIN_DATA;
  if (pluginData) return path7.join(pluginData, "bridges");
  return path7.join(os.tmpdir(), "cronus-copilot-bridges");
}
function canonicalDir(dir) {
  try {
    return fs5.realpathSync(dir);
  } catch {
    return path7.resolve(dir);
  }
}
function dirHash(dir) {
  return crypto.createHash("sha256").update(dir).digest("hex");
}
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(isRecord(error) && error.code === "ESRCH");
  }
}
function tokensEqual(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}
function readBridgeRecord(file) {
  if (!fs5.existsSync(file)) return void 0;
  try {
    const parsed = JSON.parse(fs5.readFileSync(file, "utf8"));
    if (isRecord(parsed) && typeof parsed.port === "number" && parsed.port > 0 && typeof parsed.token === "string" && typeof parsed.pid === "number" && typeof parsed.cwd === "string" && pidAlive(parsed.pid)) {
      return parsed;
    }
  } catch {
  }
  return void 0;
}
function findBridgeForDirectory(cwd, hostPpid = process.ppid) {
  const root = bridgeRoot();
  const byHost = readBridgeRecord(path7.join(root, `host-${hostPpid}.json`));
  if (byHost) return byHost;
  let current = canonicalDir(cwd);
  for (; ; ) {
    const byDir = readBridgeRecord(path7.join(root, `${dirHash(current)}.json`));
    if (byDir) return byDir;
    const parent = path7.dirname(current);
    if (parent === current) return void 0;
    current = parent;
  }
}
async function startBridge(directory, plugin) {
  const root = bridgeRoot();
  fs5.mkdirSync(root, { recursive: true, mode: 448 });
  const cwd = canonicalDir(directory);
  const hash = dirHash(cwd);
  const token = crypto.randomBytes(32).toString("hex");
  const recordPath = path7.join(root, `${hash}.json`);
  const hostRecordPath = path7.join(root, `host-${process.ppid}.json`);
  const server = net.createServer((socket) => {
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      buffer += chunk;
      const nl = buffer.indexOf("\n");
      if (nl === -1) return;
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      try {
        const req = JSON.parse(line);
        if (!isRecord(req) || typeof req.token !== "string" || !tokensEqual(req.token, token)) {
          socket.end(JSON.stringify({ ok: false, error: "Unauthorized bridge request" }) + "\n");
          return;
        }
        const result = req.kind === "control" ? plugin.humanCommand(req.command ?? "", req.sessionId, req.cwd) : plugin.handleHook(req.event, req.payload ?? {});
        socket.end(JSON.stringify({ ok: true, result: result ?? null }) + "\n");
      } catch (error) {
        socket.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }) + "\n");
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Failed to bind Cronus Copilot bridge on 127.0.0.1");
  }
  const port = address.port;
  const record = { port, token, pid: process.pid, ppid: process.ppid, cwd };
  const writeRecord = (target) => {
    const tmp = `${target}.${process.pid}.tmp`;
    fs5.writeFileSync(tmp, JSON.stringify(record), { mode: 384 });
    fs5.renameSync(tmp, target);
  };
  writeRecord(recordPath);
  writeRecord(hostRecordPath);
  let closed = false;
  return {
    recordPath,
    port,
    async close() {
      if (closed) return;
      closed = true;
      await new Promise((resolve) => server.close(() => resolve()));
      for (const target of [recordPath, hostRecordPath]) {
        try {
          const current = JSON.parse(fs5.readFileSync(target, "utf8"));
          if (isRecord(current) && current.pid === process.pid && current.port === port) {
            fs5.unlinkSync(target);
          }
        } catch {
        }
      }
    }
  };
}
function sendBridgeRequest(record, request, timeoutMs = 5e3) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: "127.0.0.1", port: record.port });
    let buffer = "";
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error("Cronus Copilot bridge request timed out")), timeoutMs);
    socket.setEncoding("utf8");
    socket.on("error", (err) => finish(err));
    socket.on("connect", () => {
      socket.write(JSON.stringify({ ...request, token: record.token }) + "\n");
    });
    socket.on("data", (chunk) => {
      buffer += chunk;
      const nl = buffer.indexOf("\n");
      if (nl === -1) return;
      try {
        finish(null, JSON.parse(buffer.slice(0, nl)));
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
      }
    });
    socket.on("end", () => {
      if (!settled) finish(new Error("Cronus Copilot bridge closed connection without response"));
    });
  });
}
async function runHookCli(event, rawInput) {
  const payload = rawInput.trim() ? JSON.parse(rawInput) : {};
  const cwd = payload.workingDirectory || payload.cwd || process.cwd();
  const bridge = findBridgeForDirectory(cwd);
  if (!bridge) {
    if (event === "preToolUse" && isDeliveryRunActive(cwd)) {
      return JSON.stringify({
        permissionDecision: "deny",
        permissionDecisionReason: "Cronus MCP bridge is unavailable for an active managed delivery run"
      });
    }
    return "";
  }
  try {
    const response = await sendBridgeRequest(bridge, { kind: "hook", event, payload });
    if (!response.ok) {
      if (event === "preToolUse") {
        return JSON.stringify({
          permissionDecision: "deny",
          permissionDecisionReason: response.error || "Cronus hook bridge error"
        });
      }
      return "";
    }
    return response.result ? JSON.stringify(response.result) : "";
  } catch (error) {
    if (event === "preToolUse" && isDeliveryRunActive(cwd)) {
      return JSON.stringify({
        permissionDecision: "deny",
        permissionDecisionReason: `Cronus MCP bridge error: ${error instanceof Error ? error.message : String(error)}`
      });
    }
    return "";
  }
}
function startStdioMcpServer(plugin, onClose) {
  let buffer = Buffer.alloc(0);
  let framing = "unknown";
  const writeResponse = (response) => {
    const json = JSON.stringify(response);
    if (framing === "content-length") {
      const len = Buffer.byteLength(json, "utf8");
      process.stdout.write(`Content-Length: ${len}\r
\r
${json}`);
    } else {
      process.stdout.write(`${json}
`);
    }
  };
  const dispatch = (raw) => {
    if (!raw.trim()) return;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      writeResponse({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    const response = plugin.handleMcpMessage(parsed);
    if (response) writeResponse(response);
  };
  process.stdin.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (; ; ) {
      if (framing === "unknown") {
        const prefix = buffer.subarray(0, 32).toString("utf8").trimStart();
        if (!prefix) break;
        framing = prefix.toLowerCase().startsWith("content-length:") ? "content-length" : "ndjson";
      }
      if (framing === "content-length") {
        const sep = buffer.indexOf("\r\n\r\n");
        if (sep === -1) break;
        const header = buffer.subarray(0, sep).toString("utf8");
        const match = /content-length:\s*(\d+)/i.exec(header);
        if (!match) {
          buffer = buffer.subarray(sep + 4);
          continue;
        }
        const length = Number(match[1]);
        const bodyStart = sep + 4;
        if (buffer.length < bodyStart + length) break;
        const body = buffer.subarray(bodyStart, bodyStart + length).toString("utf8");
        buffer = buffer.subarray(bodyStart + length);
        dispatch(body);
      } else {
        const nl = buffer.indexOf(10);
        if (nl === -1) break;
        const line = buffer.subarray(0, nl).toString("utf8");
        buffer = buffer.subarray(nl + 1);
        dispatch(line);
      }
    }
  });
  let exiting = false;
  const shutdownAll = async () => {
    if (exiting) return;
    exiting = true;
    plugin.shutdown();
    await onClose();
    process.exit(0);
  };
  process.stdin.on("end", () => {
    void shutdownAll();
  });
  process.stdin.on("close", () => {
    void shutdownAll();
  });
  process.on("SIGINT", () => {
    void shutdownAll();
  });
  process.on("SIGTERM", () => {
    void shutdownAll();
  });
}
async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--hook" && args[1]) {
    const raw = await readStdin();
    const output = await runHookCli(args[1], raw);
    if (output) process.stdout.write(`${output}
`);
    return;
  }
  if (args[0] === "--control") {
    const command2 = args.slice(1).join(" ");
    const cwd2 = process.cwd();
    const bridge2 = findBridgeForDirectory(cwd2);
    if (bridge2) {
      const response = await sendBridgeRequest(bridge2, { kind: "control", command: command2, cwd: cwd2 });
      if (!response.ok) throw new Error(response.error || "Cronus control command failed");
      process.stdout.write(`${JSON.stringify(response.result, null, 2)}
`);
      return;
    }
    const plugin2 = createCronusPlugin(cwd2);
    const result = plugin2.humanCommand(command2);
    process.stdout.write(`${JSON.stringify(result, null, 2)}
`);
    return;
  }
  const cwd = process.cwd();
  const plugin = createCronusPlugin(cwd);
  const bridge = await startBridge(cwd, plugin);
  startStdioMcpServer(plugin, () => bridge.close());
}
var isEntrypoint = process.argv[1] !== void 0 && canonicalDir(fileURLToPath(import.meta.url)) === canonicalDir(process.argv[1]);
if (isEntrypoint) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}
`);
    process.exit(1);
  });
}
export {
  createCronusPlugin as default,
  extractHumanCommand,
  runHookCli,
  sendBridgeRequest,
  startBridge
};
