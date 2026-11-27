import { Kafka, logLevel } from "kafkajs";
import { createLedgerStore, updateLatestAdvisory, processDispatchCommand } from "./logic.js";

const BROKERS = (process.env.KAFKA_BROKERS || "20.219.168.118:9093").split(",").map((s) => s.trim()).filter(Boolean);
const USERNAME = process.env.KAFKA_USERNAME || "adelev8-labs";
const PASSWORD = process.env.KAFKA_PASSWORD || "";
const TOPIC_REACH = process.env.TOPIC_REACH || "adelev8-labs_reach_advisories_v1";
const TOPIC_COMMANDS = process.env.TOPIC_COMMANDS || "adelev8-labs_dispatch_commands_v1";
const TOPIC_LEDGER = process.env.TOPIC_LEDGER || "adelev8-labs_dispatch_ledger_v1";
const GROUP_ID = process.env.LEDGER_GROUP || "adelev8-labs_cg_ledger_v1";

if (!PASSWORD) {
  console.error("[reachline-ledger] FATAL: KAFKA_PASSWORD environment variable is required");
  process.exit(1);
}

const kafka = new Kafka({
  clientId: "adelev8-labs-reachline-ledger",
  brokers: BROKERS,
  ssl: false,
  sasl: { mechanism: "scram-sha-512", username: USERNAME, password: PASSWORD },
  logLevel: logLevel.WARN,
  retry: { initialRetryTime: 250, maxRetryTime: 30000, retries: 12 },
});

const producer = kafka.producer({ allowAutoTopicCreation: false });
const consumer = kafka.consumer({ groupId: GROUP_ID });
const store = createLedgerStore();
let shuttingDown = false;

async function main() {
  let backoff = 250;
  while (!shuttingDown) {
    try {
      await producer.connect();
      await consumer.connect();
      await consumer.subscribe({ topic: TOPIC_REACH, fromBeginning: false });
      await consumer.subscribe({ topic: TOPIC_COMMANDS, fromBeginning: false });
      console.log(JSON.stringify({ app: "reachline-ledger", event: "started", topics: [TOPIC_REACH, TOPIC_COMMANDS], out: TOPIC_LEDGER, group: GROUP_ID }));

      await consumer.run({
        autoCommit: true,
        eachMessage: async ({ topic, message }) => {
          if (!message.value) return;
          let parsed;
          try {
            parsed = JSON.parse(message.value.toString("utf8"));
          } catch {
            return;
          }
          if (topic === TOPIC_REACH) {
            updateLatestAdvisory(store, parsed);
            return;
          }
          if (topic === TOPIC_COMMANDS) {
            const receipt = processDispatchCommand(parsed, store, Date.now());
            if (!receipt) return;
            await producer.send({
              topic: TOPIC_LEDGER,
              acks: -1,
              messages: [{ key: String(receipt.vehicle_id), value: JSON.stringify(receipt) }],
            });
            console.log(JSON.stringify({
              app: "reachline-ledger",
              event: "ledger_written",
              status: receipt.status,
              work_order_id: receipt.work_order_id,
              vehicle: receipt.vehicle_id,
              e2e_cmd_ms: receipt.e2e_cmd_ms,
            }));
          }
        },
      });
      return;
    } catch (err) {
      const waitMs = Math.min(30000, backoff + Math.floor(Math.random() * 250));
      console.error(JSON.stringify({ app: "reachline-ledger", event: "retry", waitMs, error: err.message }));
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
