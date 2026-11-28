import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { Kafka, logLevel, Partitioners } from "kafkajs";

function loadEnvLocal() {
  const envPath = path.resolve(process.cwd(), "..", ".env.local");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    const k = t.slice(0, eq).trim();
    const v = t.slice(eq + 1).trim();
    if (!process.env[k]) process.env[k] = v;
  }
}
loadEnvLocal();

const PORT = Number(process.env.portNumber || process.env.PORT_NUMBER || process.env.BRIDGE_PORT || process.env.PORT || 3040);
const BROKERS = (process.env.KAFKA_BROKERS || "20.219.168.118:9093").split(",").map((s) => s.trim()).filter(Boolean);
const USERNAME = process.env.KAFKA_USERNAME || "adelev8-labs";
const PASSWORD = process.env.KAFKA_PASSWORD || "";
const TOPIC_REACH = process.env.TOPIC_REACH || "adelev8-labs_reach_advisories_v1";
const TOPIC_DLQ = process.env.TOPIC_DLQ || "adelev8-labs_dlq_v1";
const TOPIC_LEDGER = process.env.TOPIC_LEDGER || "adelev8-labs_dispatch_ledger_v1";
const TOPIC_COMMANDS = process.env.TOPIC_COMMANDS || "adelev8-labs_dispatch_commands_v1";
const GROUP_ID = process.env.BRIDGE_GROUP || `adelev8-labs_cg_edge_${Date.now()}`;

if (!PASSWORD) {
  console.error("[bridge] FATAL: KAFKA_PASSWORD is required");
  process.exit(1);
}

const kafka = new Kafka({
  clientId: "adelev8-labs-sse-bridge",
  brokers: BROKERS,
  ssl: false,
  sasl: { mechanism: "scram-sha-512", username: USERNAME, password: PASSWORD },
  logLevel: logLevel.WARN,
  retry: { initialRetryTime: 250, maxRetryTime: 30000, retries: 12 },
});

const consumer = kafka.consumer({ groupId: GROUP_ID });
const producer = kafka.producer({
  allowAutoTopicCreation: false,
  createPartitioner: Partitioners.DefaultPartitioner,
});

const state = {
  connected: false,
  startedAt: Date.now(),
  vehicles: {},
  dlqRecent: [],
  dlqTotal: 0,
  receipts: [],
  latestReceiptByVehicle: {},
  offsets: {
    raw: null,
    norm: null,
    reach: null,
    dlq: null,
    ledger: null,
  },
  c1ToC3LatencyMs: [],      // Strictly C1 t_sim_ms -> C3 t_reach_ms
  c1ToC5LatencyMs: [],      // Strictly C1 t_sim_ms -> C5 receipt wall time
  commandLatencySamplesMs: [], // Strictly live TOPIC_LEDGER receipts only (never mixed with advisories!)
  messagesConsumed: 0,
};

const sseClients = new Set();
const rateLimitMap = new Map();
let dailyCommands = 0;
let dailyCommandsDay = new Date().toISOString().slice(0, 10);

function percentile(arr, p) {
  if (!arr.length) return null;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function summarizeLatency(arr) {
  return {
    n: arr.length,
    last_ms: arr.length ? arr[arr.length - 1] : null,
    p50_ms: percentile(arr, 50),
    p95_ms: percentile(arr, 95),
    min_ms: arr.length ? Math.min(...arr) : null,
    max_ms: arr.length ? Math.max(...arr) : null,
  };
}

function getMetricsSnapshot() {
  return {
    connected: state.connected,
    messages_consumed: state.messagesConsumed,
    dlq_total: state.dlqTotal,
    offsets: state.offsets,
    pipeline_latency: summarizeLatency(state.c1ToC3LatencyMs), // C1 -> C3
    c1_to_c5_latency: summarizeLatency(state.c1ToC5LatencyMs), // C1 -> C5 edge arrival
    command_latency: summarizeLatency(state.commandLatencySamplesMs), // Live ledger receipt only
  };
}

function buildFullSnapshot() {
  return {
    source: "condense_live",
    broker: BROKERS[0],
    updated_at_ms: Date.now(),
    metrics: getMetricsSnapshot(),
    vehicles: state.vehicles,
    dlq_recent: state.dlqRecent.slice(0, 12),
    latest_receipts: state.latestReceiptByVehicle,
  };
}

function broadcast(eventName, payload) {
  const chunk = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(chunk);
    } catch {
      sseClients.delete(res);
    }
  }
}

function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

const ALLOWED_COMMANDS = new Set([
  "approve_advisory",
  "inject_fault_4088",
  "restore_4088",
  "simulate_blackout_4088",
  "inject_poison_frame",
  "reset_scenario",
]);

const server = http.createServer(async (req, res) => {
  setCors(res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && (urlObj.pathname === "/" || urlObj.pathname === "/api/health")) {
    const healthy = state.connected;
    res.writeHead(healthy ? 200 : 503, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: healthy, service: "reachline-edge-api", ...getMetricsSnapshot() }));
    return;
  }

  if (req.method === "GET" && urlObj.pathname === "/api/state") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(buildFullSnapshot()));
    return;
  }

  if (req.method === "GET" && urlObj.pathname === "/api/stream") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(`event: snapshot\ndata: ${JSON.stringify(buildFullSnapshot())}\n\n`);
    sseClients.add(res);
    req.on("close", () => sseClients.delete(res));
    return;
  }

  if (req.method === "POST" && urlObj.pathname === "/api/command") {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== dailyCommandsDay) {
      dailyCommandsDay = today;
      dailyCommands = 0;
    }

    const ip = req.socket.remoteAddress || "unknown";
    const now = Date.now();
    const last = rateLimitMap.get(ip) || 0;
    if (now - last < 400 || dailyCommands >= 400) {
      res.writeHead(429, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "rate_limited" }));
      return;
    }
    rateLimitMap.set(ip, now);

    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 4096) break;
    }
    let parsed;
    try {
      parsed = JSON.parse(body || "{}");
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "invalid_json" }));
      return;
    }

    if (!ALLOWED_COMMANDS.has(parsed.type)) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "command_not_allowed" }));
      return;
    }

    if (!state.connected) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "kafka_disconnected" }));
      return;
    }

    dailyCommands += 1;
    const traceId = `ui_${now}_${Math.floor(Math.random() * 1000)}`;
    const vehicleId = ["4109", "4088", "4012"].includes(String(parsed.vehicle_id)) ? String(parsed.vehicle_id) : "4109";
    const optionId = parsed.option_id === "gear3" ? "gear3" : "layby1";
    const idempotencyKey = typeof parsed.idempotency_key === "string" && parsed.idempotency_key.length > 0
      ? parsed.idempotency_key
      : `${vehicleId}:${optionId}:${traceId}`;
    const commandPayload = {
      schema_version: "reachline.command.v1",
      type: parsed.type,
      vehicle_id: vehicleId,
      option_id: optionId,
      run_id: typeof parsed.run_id === "string" ? parsed.run_id : undefined,
      idempotency_key: idempotencyKey,
      trace_id: traceId,
      t_click_ms: now,
    };

    try {
      await producer.send({
        topic: TOPIC_COMMANDS,
        acks: -1,
        messages: [{ key: vehicleId, value: JSON.stringify(commandPayload) }],
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, trace_id: traceId, idempotency_key: idempotencyKey, t_click_ms: now }));
    } catch (err) {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ ok: false, error: "not_found" }));
});

const heartbeat = setInterval(() => {
  for (const res of sseClients) {
    try {
      res.write(`: heartbeat ${Date.now()}\n\n`);
    } catch {
      sseClients.delete(res);
    }
  }
}, 20000);

async function startKafka() {
  await producer.connect();
  await consumer.connect();
  await consumer.subscribe({ topic: TOPIC_REACH, fromBeginning: false });
  await consumer.subscribe({ topic: TOPIC_DLQ, fromBeginning: false });
  await consumer.subscribe({ topic: TOPIC_LEDGER, fromBeginning: true });
  state.connected = true;
  console.log(JSON.stringify({ service: "reachline-sse-bridge", event: "kafka_connected", brokers: BROKERS, group: GROUP_ID }));

  await consumer.run({
    autoCommit: true,
    eachMessage: async ({ topic, partition, message }) => {
      if (!message.value) return;
      let payload;
      try {
        payload = JSON.parse(message.value.toString("utf8"));
      } catch {
        return;
      }
      const nowMs = Date.now();
      state.messagesConsumed += 1;

      if (topic === TOPIC_REACH) {
        const existing = state.vehicles[payload.vehicle_id];
        // Enforce monotonic event-time ordering per run_id so stale arrivals never flicker UI backwards
        if (
          existing &&
          existing.run_id === payload.run_id &&
          Number(payload.event_time_ms || 0) < Number(existing.event_time_ms || 0)
        ) {
          return;
        }
        state.vehicles[payload.vehicle_id] = {
          ...payload,
          reach_partition: partition,
          reach_offset: message.offset,
          t_bridge_ms: nowMs,
        };
        state.offsets.raw = { p: payload.kafka_trace?.raw_partition, o: payload.kafka_trace?.raw_offset };
        state.offsets.norm = { p: payload.kafka_trace?.norm_partition, o: payload.kafka_trace?.norm_offset };
        state.offsets.reach = { p: partition, o: message.offset };

        const c1c3 = Number(payload.pipeline_e2e_ms);
        if (Number.isFinite(c1c3) && c1c3 >= 0 && c1c3 < 30000) {
          state.c1ToC3LatencyMs.push(c1c3);
          if (state.c1ToC3LatencyMs.length > 300) state.c1ToC3LatencyMs.shift();
        }
        const c1c5 = payload.t_sim_ms ? Math.max(0, nowMs - Number(payload.t_sim_ms)) : null;
        if (c1c5 !== null && c1c5 < 30000) {
          state.c1ToC5LatencyMs.push(c1c5);
          if (state.c1ToC5LatencyMs.length > 300) state.c1ToC5LatencyMs.shift();
        }
        broadcast("advisory", { vehicle: state.vehicles[payload.vehicle_id], metrics: getMetricsSnapshot() });
      } else if (topic === TOPIC_DLQ) {
        state.dlqTotal += 1;
        state.offsets.dlq = { p: partition, o: message.offset };
        const entry = { ...payload, dlq_partition: partition, dlq_offset: message.offset, t_bridge_ms: nowMs };
        state.dlqRecent.unshift(entry);
        if (state.dlqRecent.length > 25) state.dlqRecent.pop();
        broadcast("dlq", { entry, metrics: getMetricsSnapshot() });
      } else if (topic === TOPIC_LEDGER) {
        state.offsets.ledger = { p: partition, o: message.offset };
        const entry = { ...payload, ledger_partition: partition, ledger_offset: message.offset, t_bridge_ms: nowMs };
        state.receipts.unshift(entry);
        if (state.receipts.length > 25) state.receipts.pop();
        state.latestReceiptByVehicle[payload.vehicle_id] = entry;
        // Strictly measure live click-to-ledger-receipt RTT (ignore old replayed startup records)
        const recordedCmdMs = Number(payload.e2e_cmd_ms);
        const liveCmdLat = payload.t_click_ms ? Math.max(1, nowMs - Number(payload.t_click_ms)) : null;
        const cmdLat =
          liveCmdLat !== null && liveCmdLat < 15000
            ? liveCmdLat
            : Number.isFinite(recordedCmdMs) && recordedCmdMs > 0 && recordedCmdMs < 15000
              ? recordedCmdMs
              : null;
        if (cmdLat !== null) {
          state.commandLatencySamplesMs.push(cmdLat);
          if (state.commandLatencySamplesMs.length > 20) state.commandLatencySamplesMs.shift();
        }
        broadcast("receipt", { receipt: entry, metrics: getMetricsSnapshot() });
      }
    },
  });
}

server.listen(PORT, "0.0.0.0", () => {
  console.log(JSON.stringify({ service: "reachline-sse-bridge", event: "http_listening", host: "0.0.0.0", port: PORT }));
});

startKafka().catch((err) => {
  state.connected = false;
  console.error("[bridge] Kafka startup error:", err.message);
});

async function shutdown() {
  clearInterval(heartbeat);
  server.close();
  await Promise.allSettled([consumer.disconnect(), producer.disconnect()]);
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
