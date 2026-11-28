import { Kafka, logLevel, Partitioners } from "kafkajs";
import {
  createLedgerStore,
  hydrateLedgerRecord,
  updateLatestAdvisory,
  evaluateDispatchCommand,
  commitLedgerEvaluation,
} from "./logic.js";

const BROKERS = (process.env.KAFKA_BROKERS || "20.219.168.118:9093").split(",").map((s) => s.trim()).filter(Boolean);
const USERNAME = process.env.KAFKA_USERNAME || "adelev8-labs";
const PASSWORD = process.env.KAFKA_PASSWORD || "";
const TOPIC_REACH = process.env.TOPIC_REACH || "adelev8-labs_reach_advisories_v1";
const TOPIC_COMMANDS = process.env.TOPIC_COMMANDS || "adelev8-labs_dispatch_commands_v1";
const TOPIC_LEDGER = process.env.TOPIC_LEDGER || "adelev8-labs_dispatch_ledger_v1";
const GROUP_ID = process.env.LEDGER_GROUP || "adelev8-labs_cg_ledger_v2";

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

const producer = kafka.producer({
  allowAutoTopicCreation: false,
  createPartitioner: Partitioners.DefaultPartitioner,
});
const consumer = kafka.consumer({ groupId: GROUP_ID });
const store = createLedgerStore();
let shuttingDown = false;

// Fail-closed pod-kill durability: replay EVERY non-empty partition of dispatch_ledger_v1 through its captured high-water offset
// BEFORE accepting any dispatch commands! Throws on broker/offset read failure so startup retries safely.
async function replayLedgerHistory() {
  const admin = kafka.admin();
  let targets = new Map(); // partition -> targetLastOffset (BigInt)
  try {
    await admin.connect();
    const parts = await admin.fetchTopicOffsets(TOPIC_LEDGER);
    for (const p of parts) {
      const low = BigInt(p.low || "0");
      const high = BigInt(p.high || "0");
      if (high > low) {
        targets.set(Number(p.partition), high - 1n);
      }
    }
  } finally {
    await admin.disconnect().catch(() => {});
  }

  if (targets.size === 0) {
    console.log(JSON.stringify({ stage: "reachline-ledger", event: "hydrated_ledger", replayed: 0, partitions: 0, restored_keys: 0 }));
    return;
  }

  const replayGroup = `adelev8-labs_cg_ledger_replay_${Date.now()}`;
  const replayConsumer = kafka.consumer({ groupId: replayGroup });
  const reached = new Set();
  let seen = 0;
  const started = Date.now();

  try {
    await replayConsumer.connect();
    await replayConsumer.subscribe({ topic: TOPIC_LEDGER, fromBeginning: true });
    await new Promise((resolve, reject) => {
      const hardTimeout = setTimeout(() => {
        reject(new Error(`Ledger replay incomplete after 20s (${reached.size}/${targets.size} partitions caught up)`));
      }, 20_000);

      replayConsumer.run({
        eachMessage: async ({ partition, message }) => {
          seen += 1;
          if (message.value) {
            try {
              hydrateLedgerRecord(store, JSON.parse(message.value.toString("utf8")));
            } catch {
              // ignore non-JSON record
            }
          }
          const target = targets.get(Number(partition));
          if (target !== undefined && BigInt(message.offset) >= target) {
            reached.add(Number(partition));
            if (reached.size >= targets.size) {
              clearTimeout(hardTimeout);
              resolve();
            }
          }
        },
      }).catch((err) => {
        clearTimeout(hardTimeout);
        reject(err);
      });
    });
  } finally {
    await replayConsumer.disconnect().catch(() => {});
  }

  const targetSummary = Object.fromEntries(Array.from(targets.entries()).map(([p, o]) => [String(p), o.toString()]));
  console.log(JSON.stringify({
    stage: "reachline-ledger",
    event: "hydrated_ledger",
    replayed: seen,
    target_offsets: targetSummary,
    restored_keys: store.processedKeys.size,
    ms: Date.now() - started,
  }));
}

async function main() {
  let backoff = 250;
  while (!shuttingDown) {
    try {
      await producer.connect();
      await replayLedgerHistory();
      await consumer.connect();
      await consumer.subscribe({ topic: TOPIC_REACH, fromBeginning: false });
      await consumer.subscribe({ topic: TOPIC_COMMANDS, fromBeginning: false });
      console.log(JSON.stringify({ stage: "reachline-ledger", event: "started", topics: [TOPIC_REACH, TOPIC_COMMANDS], out: TOPIC_LEDGER, group: GROUP_ID, hydrated_keys: store.processedKeys.size }));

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
            const evaluation = evaluateDispatchCommand(parsed, store, Date.now());
            if (!evaluation) return;
            const { receipt } = evaluation;
            // Write-after-ack guarantee: publish to Kafka with acks=-1 FIRST, then commit in-memory store!
            const sent = await producer.send({
              topic: TOPIC_LEDGER,
              acks: -1,
              messages: [{ key: String(receipt.vehicle_id || "unknown"), value: JSON.stringify(receipt) }],
            });
            commitLedgerEvaluation(store, evaluation);
            console.log(JSON.stringify({
              stage: "reachline-ledger",
              event: "ledger_written",
              status: receipt.status,
              work_order_id: receipt.work_order_id,
              idempotency_key: receipt.idempotency_key,
              vehicle: receipt.vehicle_id,
              option_id: receipt.option_id,
              reason: receipt.reason || null,
              partition: sent?.[0]?.partition ?? null,
              offset: sent?.[0]?.baseOffset ?? null,
              e2e_cmd_ms: receipt.e2e_cmd_ms,
            }));
          }
        },
      });
      return;
    } catch (err) {
      const waitMs = Math.min(30000, backoff + Math.floor(Math.random() * 250));
      console.error(JSON.stringify({ stage: "reachline-ledger", event: "retry", waitMs, error: err.message }));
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
