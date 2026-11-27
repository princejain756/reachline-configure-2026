import { Kafka, logLevel } from "kafkajs";
import { createGateState, processRawMessage } from "./logic.js";

const BROKERS = (process.env.KAFKA_BROKERS || "20.219.168.118:9093").split(",").map((s) => s.trim()).filter(Boolean);
const USERNAME = process.env.KAFKA_USERNAME || "adelev8-labs";
const PASSWORD = process.env.KAFKA_PASSWORD || "";
const TOPIC_RAW = process.env.TOPIC_RAW || "adelev8-labs_raw_telemetry_v1";
const TOPIC_NORM = process.env.TOPIC_NORM || "adelev8-labs_norm_telemetry_v1";
const TOPIC_DLQ = process.env.TOPIC_DLQ || "adelev8-labs_dlq_v1";
const GROUP_ID = process.env.GATE_GROUP || "adelev8-labs_cg_gate_v1";

if (!PASSWORD) {
  console.error("[reachline-gate] FATAL: KAFKA_PASSWORD environment variable is required");
  process.exit(1);
}

const kafka = new Kafka({
  clientId: "adelev8-labs-reachline-gate",
  brokers: BROKERS,
  ssl: false,
  sasl: { mechanism: "scram-sha-512", username: USERNAME, password: PASSWORD },
  logLevel: logLevel.WARN,
  retry: { initialRetryTime: 250, maxRetryTime: 30000, retries: 12 },
});

const producer = kafka.producer({ allowAutoTopicCreation: false });
const consumer = kafka.consumer({ groupId: GROUP_ID });
const state = createGateState();
let shuttingDown = false;

async function main() {
  let backoff = 250;
  while (!shuttingDown) {
    try {
      await producer.connect();
      await consumer.connect();
      await consumer.subscribe({ topic: TOPIC_RAW, fromBeginning: false });
      console.log(JSON.stringify({ app: "reachline-gate", event: "started", in: TOPIC_RAW, out_norm: TOPIC_NORM, out_dlq: TOPIC_DLQ, group: GROUP_ID }));

      await consumer.run({
        autoCommit: true,
        eachMessage: async ({ partition, message }) => {
          const rawString = message.value ? message.value.toString("utf8") : "";
          const result = processRawMessage(rawString, { partition, offset: message.offset }, state, Date.now());
          if (result.droppedDuplicate) return;

          const sends = [];
          if (result.dlq) {
            sends.push(
              producer.send({
                topic: TOPIC_DLQ,
                acks: -1,
                messages: [{ key: String(result.dlq.vehicle_id || "unknown"), value: JSON.stringify(result.dlq) }],
              })
            );
          }
          if (result.norm) {
            sends.push(
              producer.send({
                topic: TOPIC_NORM,
                acks: -1,
                messages: [{ key: String(result.norm.vehicle_id), value: JSON.stringify(result.norm) }],
              })
            );
          }
          if (sends.length > 0) await Promise.all(sends);

          if (state.totalProcessed % 30 === 1 || (result.dlq && result.dlq.error_class !== "spn_110_error_0xfe")) {
            console.log(JSON.stringify({
              app: "reachline-gate",
              event: "processed",
              total: state.totalProcessed,
              total_dlq: state.totalDlq,
              dupes: state.duplicatesDropped,
              last_vehicle: result.norm?.vehicle_id || result.dlq?.vehicle_id,
              last_dlq_class: result.dlq?.error_class || null,
            }));
          }
        },
      });
      return;
    } catch (err) {
      const waitMs = Math.min(30000, backoff + Math.floor(Math.random() * 250));
      console.error(JSON.stringify({ app: "reachline-gate", event: "retry", waitMs, error: err.message }));
      await new Promise((r) => setTimeout(r, waitMs));
      backoff = Math.min(30000, backoff * 2);
    }
  }
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  await Promise.allSettled([consumer.disconnect(), producer.disconnect()]);
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
main();
