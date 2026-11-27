import { Kafka, logLevel } from "kafkajs";
import { createReachStore, evaluateThermalReach } from "./logic.js";

const BROKERS = (process.env.KAFKA_BROKERS || "20.219.168.118:9093").split(",").map((s) => s.trim()).filter(Boolean);
const USERNAME = process.env.KAFKA_USERNAME || "adelev8-labs";
const PASSWORD = process.env.KAFKA_PASSWORD || "";
const TOPIC_NORM = process.env.TOPIC_NORM || "adelev8-labs_norm_telemetry_v1";
const TOPIC_REACH = process.env.TOPIC_REACH || "adelev8-labs_reach_advisories_v1";
const GROUP_ID = process.env.REACH_GROUP || "adelev8-labs_cg_reach_v1";

if (!PASSWORD) {
  console.error("[reachline-reach] FATAL: KAFKA_PASSWORD environment variable is required");
  process.exit(1);
}

const kafka = new Kafka({
  clientId: "adelev8-labs-reachline-reach",
  brokers: BROKERS,
  ssl: false,
  sasl: { mechanism: "scram-sha-512", username: USERNAME, password: PASSWORD },
  logLevel: logLevel.WARN,
  retry: { initialRetryTime: 250, maxRetryTime: 30000, retries: 12 },
});

const producer = kafka.producer({ allowAutoTopicCreation: false });
const consumer = kafka.consumer({ groupId: GROUP_ID });
const store = createReachStore();
let count = 0;
let shuttingDown = false;

async function main() {
  let backoff = 250;
  while (!shuttingDown) {
    try {
      await producer.connect();
      await consumer.connect();
      await consumer.subscribe({ topic: TOPIC_NORM, fromBeginning: false });
      console.log(JSON.stringify({ app: "reachline-reach", event: "started", in: TOPIC_NORM, out: TOPIC_REACH, group: GROUP_ID }));

      await consumer.run({
        autoCommit: true,
        eachMessage: async ({ partition, message }) => {
          if (!message.value) return;
          let norm;
          try {
            norm = JSON.parse(message.value.toString("utf8"));
          } catch {
            return;
          }
          const advisory = evaluateThermalReach(norm, { partition, offset: message.offset }, store, Date.now());
          await producer.send({
            topic: TOPIC_REACH,
            acks: -1,
            messages: [{ key: String(advisory.vehicle_id), value: JSON.stringify(advisory) }],
          });
          count += 1;
          if (count % 30 === 1) {
            console.log(JSON.stringify({
              app: "reachline-reach",
              event: "advisory_emitted",
              count,
              vehicle: advisory.vehicle_id,
              status: advisory.status_kind,
              locked: advisory.advisory_locked,
              pipeline_e2e_ms: advisory.pipeline_e2e_ms,
            }));
          }
        },
      });
      return;
    } catch (err) {
      const waitMs = Math.min(30000, backoff + Math.floor(Math.random() * 250));
      console.error(JSON.stringify({ app: "reachline-reach", event: "retry", waitMs, error: err.message }));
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
