import fs from "node:fs";
import path from "node:path";
import { Kafka, logLevel } from "kafkajs";

function loadEnvLocal() {
  const envPath = path.resolve(process.cwd(), "..", ".env.local");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim();
    if (!process.env[k]) process.env[k] = v;
  }
}

loadEnvLocal();

const brokers = (process.env.KAFKA_BROKERS || "20.219.168.118:9093")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const username = process.env.KAFKA_USERNAME;
const password = process.env.KAFKA_PASSWORD;
if (!username || !password) {
  console.error("Missing KAFKA_USERNAME or KAFKA_PASSWORD in environment/.env.local");
  process.exit(1);
}

const kafka = new Kafka({
  clientId: "adelev8-labs-topic-setup",
  brokers,
  ssl: false, // Verified SASL_PLAINTEXT on Hackathon sandbox cluster
  sasl: {
    mechanism: "scram-sha-512",
    username,
    password,
  },
  logLevel: logLevel.WARN,
  connectionTimeout: 10000,
  requestTimeout: 15000,
});

const TOPICS = [
  { topic: "adelev8-labs_raw_telemetry_v1", numPartitions: 3, replicationFactor: 2 },
  { topic: "adelev8-labs_norm_telemetry_v1", numPartitions: 3, replicationFactor: 2 },
  { topic: "adelev8-labs_dlq_v1", numPartitions: 3, replicationFactor: 2 },
  { topic: "adelev8-labs_reach_advisories_v1", numPartitions: 3, replicationFactor: 2 },
  { topic: "adelev8-labs_dispatch_commands_v1", numPartitions: 3, replicationFactor: 2 },
  { topic: "adelev8-labs_dispatch_ledger_v1", numPartitions: 3, replicationFactor: 2 },
];

const admin = kafka.admin();
try {
  await admin.connect();
  const existing = await admin.listTopics();
  const toCreate = TOPICS.filter((t) => !existing.includes(t.topic));
  if (toCreate.length > 0) {
    const created = await admin.createTopics({
      waitForLeaders: true,
      topics: toCreate.map((t) => ({
        topic: t.topic,
        numPartitions: t.numPartitions,
        replicationFactor: t.replicationFactor,
        configEntries: [
          { name: "retention.ms", value: String(24 * 60 * 60 * 1000) },
        ],
      })),
    });
    console.log("CREATED_TOPICS_RESULT:", created, toCreate.map((t) => t.topic));
  } else {
    console.log("ALL_6_TOPICS_ALREADY_EXIST");
  }

  const meta = await admin.fetchTopicMetadata({ topics: TOPICS.map((t) => t.topic) });
  const summary = meta.topics.map((t) => ({
    topic: t.name,
    partitions: t.partitions.length,
    isrHealthy: t.partitions.every((p) => p.leader >= 0 && p.isr.length >= 1),
    replicasPerPart: t.partitions.map((p) => p.replicas.length),
  }));
  console.log("VERIFIED_TOPIC_METADATA:", JSON.stringify(summary, null, 2));
} finally {
  await admin.disconnect();
}
