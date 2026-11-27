import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

// Loads gitignored ../.env.local into child env (NEVER prints secrets)
function readEnvFile() {
  const env = { ...process.env };
  const envPath = path.resolve(process.cwd(), "..", ".env.local");
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const eq = t.indexOf("=");
      if (eq === -1) continue;
      env[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
    }
  }
  return env;
}

const env = readEnvFile();
env.BRIDGE_PORT = "3045";
env.SIM_INTERVAL_MS = "1000";

const root = path.resolve(process.cwd(), "..");
const procs = [
  spawn("node", ["pipeline/apps/reachline-gate/index.js"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] }),
  spawn("node", ["pipeline/apps/reachline-reach/index.js"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] }),
  spawn("node", ["pipeline/apps/reachline-ledger/index.js"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] }),
  spawn("node", ["bridge/server.js"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] }),
];

for (const p of procs) {
  p.stdout.on("data", (d) => process.stdout.write(d));
  p.stderr.on("data", (d) => process.stderr.write(d));
}

// Give consumers 5s to join consumer groups, then launch simulator
await new Promise((r) => setTimeout(r, 5000));
const sim = spawn("node", ["pipeline/apps/reachline-sim/index.js"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
sim.stdout.on("data", (d) => process.stdout.write(d));
sim.stderr.on("data", (d) => process.stderr.write(d));
procs.push(sim);

await new Promise((r) => setTimeout(r, 6000));

// Send a live advisory approval + duplicate retry + poison frame through real Kafka!
const postCmd = async (body) => {
  const r = await fetch("http://127.0.0.1:3045/api/command", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return r.json();
};

const key = `smoke_${Date.now()}`;
const c1 = await postCmd({ type: "approve_advisory", vehicle_id: "4109", option_id: "layby1", idempotency_key: key });
await new Promise((r) => setTimeout(r, 600));
const c2 = await postCmd({ type: "approve_advisory", vehicle_id: "4109", option_id: "layby1", idempotency_key: key });
await new Promise((r) => setTimeout(r, 600));
const c3 = await postCmd({ type: "inject_poison_frame", vehicle_id: "4088" });
await new Promise((r) => setTimeout(r, 3500));

const stateRes = await (await fetch("http://127.0.0.1:3045/api/state")).json();
console.log("\n=== LIVE_KAFKA_SMOKE_SUMMARY ===");
console.log(JSON.stringify({
  commands: { c1, c2, c3 },
  metrics: stateRes.metrics,
  vehiclesSeen: Object.keys(stateRes.vehicles),
  v4109Status: stateRes.vehicles["4109"]?.status_kind,
  v4088Locked: stateRes.vehicles["4088"]?.advisory_locked,
  v4088OilC: stateRes.vehicles["4088"]?.oil_c,
  receipt4109: stateRes.latest_receipts["4109"],
  dlqClasses: [...new Set((stateRes.dlq_recent || []).map((d) => d.error_class))],
}, null, 2));

for (const p of procs) p.kill("SIGTERM");
await new Promise((r) => setTimeout(r, 800));
process.exit(0);
