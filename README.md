# REACHLINE: Configure 2026 (Team Adelev8 Labs · CFG-44CH)

Real-time active-duty thermal reach triage for heavy commercial vehicles climbing **NH-75 Shiradi Ghat** (Western Ghats, Karnataka, India), built for **Configure 2026: A Mobility Hackathon** (Zeliot Condense x Bosch Mobility Platforms & Solutions).

## Official Rules v1.1 & Kickoff Disclosures

Per Configure 2026 Official Rules v1.1 and the 27 Nov 2026 Kickoff briefing ("Pre-built front end is completely fine. Please disclose it in your submission"):

- **Pre-midnight baseline (27 Nov 2026, committed prior to 00:00 IST)**:
  - Reusable static frontend UI shell (`web/`, built with Next.js 16, React 19, Tailwind CSS v4, MapLibre GL v5, Three.js, Lucide icons) wired solely to static placeholder preview fixtures (`web/src/lib/previewFixtures.ts`).
  - Custom low-poly architectural 3D commercial truck model (`web/public/models/reachline_truck.glb`, `38 KB`, modeled in Blender 4.5.3 LTS).
  - Public OpenStreetMap NH-75 Shiradi Ghat corridor polyline (`web/public/geo/nh75_shiradi_real.json`, ODbL) and MapLibre public terrain tiles.
- **General-purpose libraries & SDKs**: Next.js, React, Tailwind CSS, MapLibre GL JS, Three.js, Lucide React (and KafkaJS / standard Node.js runtime libraries added during the build window).
- **AI-assisted development disclosure**: AI coding, research, and visual critique tools (Gemini, Codex, DeepSeek, ChatGPT image mockups) were used for UI prototyping, design critique, documentation, and engineering assistance; all code and architecture decisions are reviewed and verified by the participant.
- **48-hour build window (Sat 28 Nov 2026, 00:00 IST onward)**:
  - All Condense streaming applications (`reachline-sim`, `reachline-gate`, `reachline-reach`, `reachline-ledger`), Kafka topic schemas, validation and DLQ routing, stateful event-time thermal ODE engine, idempotent dispatch ledger, and the thin external read-only SSE bridge (approved by organizers in `#hackathon-queries`) are built strictly inside the 48-hour build window.

## Run Static Frontend Preview

```bash
cd web
npm install
npm run dev
```

Open `http://localhost:3030`.
