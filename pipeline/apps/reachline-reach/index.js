import { Kafka, logLevel, Partitioners } from "kafkajs";
import { createReachStore, evaluateThermalReach } from "./logic.js";

const BROKERS = (process.env.KAFKA_BROKERS || "20.219.168.118:9093").split(",").map((s) => s.trim()).filter(Boolean);
const USERNAME = process.env.KAFKA_USERNAME || "adelev8-labs";
const PASSWORD = process.env.KAFKA_PASSWORD || "";
const TOPIC_NORM = process.env.TOPIC_NORM || "adelev8-labs_norm_telemetry_v1";
const TOPIC_REACH = process.env.TOPIC_REACH || "adelev8-labs_reach_advisories_v1";
const TOPIC_DLQ = process.env.TOPIC_DLQ || "adelev8-labs_dlq_v1";
const GROUP_ID = process.env.REACH_GROUP || "adelev8-labs_cg_reach_v2";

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

const producer = kafka.producer({
  allowAutoTopicCreation: false,
  createPartitioner: Partitioners.DefaultPartitioner,
});
const consumer = kafka.consumer({ groupId: GROUP_ID });
const admin = kafka.admin();
const store = createReachStore();
let count = 0;
let shuttingDown = false;

// Pod-kill recovery: one-shot seek back 90s by Kafka timestamp on startup to hydrate 61s window & RLS observer!
async function seekBackWindow(secondsBack = 90) {
  try {
    await admin.connect();
    const targetTs = Date.now() - secondsBack * 1000;
    const offsets = await admin.fetchTopicOffsetsByTimestamp(TOPIC_NORM, targetTs);
    await admin.disconnect();
    return offsets;
  } catch (err) {
    console.warn("[reachline-reach] Timestamp seek fallback:", err.message);
    return [];
  }
}

async function main() {
  let backoff = 250;
  while (!shuttingDown) {
    try {
      await producer.connect();
      const hydrateOffsets = await seekBackWindow(90);
      await consumer.connect();
      await consumer.subscribe({ topic: TOPIC_NORM, fromBeginning: false });
      console.log(JSON.stringify({ stage: "reachline-reach", event: "started", in: TOPIC_NORM, out: TOPIC_REACH, group: GROUP_ID, hydrate_parts: hydrateOffsets.length }));

      let hasBootSeeked = false;
      consumer.on(consumer.events.GROUP_JOIN, () => {
        if (hasBootSeeked) return;
        hasBootSeeked = true;
        for (const o of hydrateOffsets) {
          if (o.offset && Number(o.offset) >= 0) {
            try {
              consumer.seek({ topic: TOPIC_NORM, partition: o.partition, offset: o.offset });
            } catch {
              // ignore if partition not assigned to this worker
            }
          }
        }
      });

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
          const res = evaluateThermalReach(norm, { partition, offset: message.offset }, store, Date.now());
          if (res.lateDlq) {
            await producer.send({
              topic: TOPIC_DLQ,
              acks: -1,
              messages: [{ key: String(res.lateDlq.vehicle_id || "unknown"), value: JSON.stringify(res.lateDlq) }],
            });
            return;
          }
          if (!res.advisory) return;
          const vk = String(res.advisory.vehicle_id);
          const part = vk === "4109" ? 0 : vk === "4088" ? 1 : 2;
          await producer.send({
            topic: TOPIC_REACH,
            acks: -1,
            messages: [{ key: vk, value: JSON.stringify(res.advisory), partition: part }],
          });
          count += 1;
          if (count % 30 === 1) {
            console.log(JSON.stringify({
              stage: "reachline-reach",
              event: "advisory_emitted",
              count,
              vehicle: res.advisory.vehicle_id,
              coolant_c: res.advisory.coolant_c,
              ua_est: res.advisory.observer_state.ua_scale_est,
              mass_est_t: res.advisory.observer_state.mass_est_t,
              status: res.advisory.status_kind,
              rec: res.advisory.forecast?.recommended_option_id || null,
              locked: res.advisory.advisory_locked,
              pipeline_e2e_ms: res.advisory.pipeline_e2e_ms,
            }));
          }
        },
      });
      return;
    } catch (err) {
      const waitMs = Math.min(30000, backoff + Math.floor(Math.random() * 250));
      console.error(JSON.stringify({ stage: "reachline-reach", event: "retry", waitMs, error: err.message }));
      await new Promise((r) => setTimeout(r, waitMs));
      backoff = Math.min(30000, backoff * 2);
    }
  }
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  await Promise.allSettled([consumer.disconnect(), producer.disconnect(), admin.disconnect()]);
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
main();
