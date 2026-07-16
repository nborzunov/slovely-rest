import { readFile } from "node:fs/promises";

const generated = await readFile(new URL("../typescript/src/generated/api.ts", import.meta.url), "utf8");
const required = ["/health", "/ready", "/v1/messages", "/v1/voice/transcribe", "/v1/admin/ops/health"];
const missing = required.filter((path) => !generated.includes(`\"${path}\"`));
if (missing.length) throw new Error(`Generated API is missing: ${missing.join(", ")}`);
process.stdout.write(`REST contract contains ${required.length} critical paths.\n`);
