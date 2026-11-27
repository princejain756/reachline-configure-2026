import { Kafka, logLevel, CompressionTypes, Partitioners } from "kafkajs";
import { createSimState, applySimCommand, applyLedgerReceipt, buildTickRecords } from "./logic.js";

const BROKERS = (process.env.KAFKA_BROKERS || "20.219.168.118:9093").split(",").map((s) => s.trim()).filter(Boolean);
const USERNAME = process.env.KAFKA_USERNAME || "adelev8-labs";
const PASSWORD = process.env.KAFKA_PASSWORD || "";
const TOPIC_RAW = process.env.TOPIC_RAW || "adelev8-labs_raw_telemetry_v1";
const TOPIC_COMMANDS = process.env.TOPIC_COMMANDS || "adelev8-labs_dispatch_commands_v1";
const TOPIC_LEDGER = process.env.TOPIC_LEDGER || "adelev8-labs_dispatch_ledger_v1";
const GROUP_ID = process.env.SIM_CMD_GROUP || "adelev8-labs_cg_sim_cmd_v2";
const INTERVAL_MS = Math.max(1000, Number(process.env.SIM_INTERVAL_MS || 1000));

if (!PASSWORD) {
  console.error("[reachline-sim] FATAL: KAFKA_PASSWORD environment variable is required");
  process.exit(1);
}

const kafka = new Kafka({
  clientId: "adelev8-labs-reachline-sim",
  brokers: BROKERS,
  ssl: false,
  sasl: { mechanism: "scram-sha-512", username: USERNAME, password: PASSWORD },
  logLevel: logLevel.WARN,
  retry: { initialRetryTime: 250, maxRetryTime: 30000, retries: 12 },
});

const producer = kafka.producer({
  allowAutoTopicCreation: false,
  createPartitioner: Partitioners.DefaultPartitioner,
});
const consumer = kafka.consumer({ groupId: GROUP_ID });
const state = createSimState();
let timer = null;
let shuttingDown = false;
let reconnects = 0;

async function startFeedbackConsumers() {
  await consumer.connect();
  await consumer.subscribe({ topic: TOPIC_COMMANDS, fromBeginning: false });
  await consumer.subscribe({ topic: TOPIC_LEDGER, fromBeginning: false });
  await consumer.run({
    eachMessage: async ({ topic, message }) => {
      if (!message.value) return;
      try {
        const msg = JSON.parse(message.value.toString("utf8"));
        if (topic === TOPIC_COMMANDS) {
          applySimCommand(state, msg);
          console.log(JSON.stringify({ stage: "reachline-sim", event: "command_applied", type: msg.type, trace_id: msg.trace_id }));
        } else if (topic === TOPIC_LEDGER) {
          const applied = applyLedgerReceipt(state, msg);
          if (applied) {
            console.log(JSON.stringify({
              stage: "reachline-sim",
              event: "closed_loop_receipt_applied",
              work_order_id: msg.work_order_id,
              option_id: msg.option_id,
              vehicle_id: msg.vehicle_id,
            }));
          }
        }
      } catch (err) {
        console.warn("[reachline-sim] Ignoring malformed message:", err.message);
      }
    },
  });
}

const PARTITION_MAP = { "4109": 0, "4088": 1, "4012": 2 };
const partOf = (k) => (Object.prototype.hasOwnProperty.call(PARTITION_MAP, String(k)) ? PARTITION_MAP[String(k)] : 0);

async function emitTick() {
  if (shuttingDown) return;
  const nowMs = Date.now();
  const records = buildTickRecords(state, nowMs);
  if (records.length === 0) return;
  try {
    const res = await producer.send({
      topic: TOPIC_RAW,
      acks: -1,
      compression: CompressionTypes.None,
      messages: records.map((r) => ({ key: r.key, value: r.value, partition: partOf(r.key) })),
    });
    if (state.seq % 10 === 1 || records.length > 3) {
      const t4109 = state.trucks["4109"];
      console.log(JSON.stringify({
        stage: "reachline-sim",
        event: "tick_published",
        run_id: state.runId,
        seq: state.seq,
        count: records.length,
        v4109_km: Number(t4109.corridor_km.toFixed(3)),
        v4109_coolant_c: Number(t4109.coolant_c.toFixed(1)),
        v4109_phase: t4109.maneuver_phase,
        topic: TOPIC_RAW,
        offsets: res.map((r) => ({ p: r.partition, o: r.baseOffset })),
      }));
    }
  } catch (err) {
    reconnects += 1;
    console.error(JSON.stringify({ stage: "reachline-sim", event: "publish_error", reconnects, error: err.message }));
  }
}

async function main() {
  let backoff = 250;
  while (!shuttingDown) {
    try {
      await producer.connect();
      await startFeedbackConsumers();
      console.log(JSON.stringify({ stage: "reachline-sim", event: "started", brokers: BROKERS, topic_raw: TOPIC_RAW, interval_ms: INTERVAL_MS }));
      await emitTick();
      timer = setInterval(emitTick, INTERVAL_MS);
      return;
    } catch (err) {
      reconnects += 1;
      const waitMs = Math.min(30000, backoff + Math.floor(Math.random() * 250));
      console.error(JSON.stringify({ stage: "reachline-sim", event: "connect_retry", reconnects, waitMs, error: err.message }));
      await new Promise((r) => setTimeout(r, waitMs));
      backoff = Math.min(30000, backoff * 2);
    }
  }
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  if (timer) clearInterval(timer);
  await Promise.allSettled([consumer.disconnect(), producer.disconnect()]);
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
main();
