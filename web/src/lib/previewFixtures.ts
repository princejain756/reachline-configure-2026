export type VehicleId = "4109" | "4088" | "4012";
export type Option4109Id = "layby1" | "gear3";

export interface CorridorMeta {
  corridorName: string;
  elevationRange: string;
  totalInCorridor: number;
  alertsCount: number;
  nominalCount: number;
  baseClockSeconds: number; // 14:03:01 IST
}

export const CORRIDOR_META: CorridorMeta = {
  corridorName: "Shiradi Ghat",
  elevationRange: "542 → 740 m",
  totalInCorridor: 16,
  alertsCount: 3,
  nominalCount: 13,
  baseClockSeconds: 14 * 3600 + 3 * 60 + 1,
};

export interface LandmarkSpec {
  id: "bay1" | "layby1" | "bay2";
  name: string;
  corridorKm: number;
  chainageLabel: string;
  elevM: number;
  openCountLabel: string;
}

// Authentic NH-75 Bengaluru-origin chainage (decreases climbing east from Gundya toward Sakleshpur!):
// Bay 1 (Gundya foot) KM 244.9 -> 4109 KM 244.0 -> Lay-by 1 KM 243.4 (+0.6 km) -> 110 C KM 243.0 (+1.0 km) -> 4088 KM 242.5 (+1.5 km) -> Sakleshpur Bay 2 KM 241.0 (+3.0 km)!
export const NH75_LANDMARKS: LandmarkSpec[] = [
  {
    id: "bay1",
    name: "Gundya Bay",
    corridorKm: 0.5,
    chainageLabel: "KM 244.9",
    elevM: 542,
    openCountLabel: "1/2 open",
  },
  {
    id: "layby1",
    name: "Ghat Turnout",
    corridorKm: 2.05,
    chainageLabel: "KM 243.4",
    elevM: 589,
    openCountLabel: "1/1 open",
  },
  {
    id: "bay2",
    name: "Sakleshpur Bay",
    corridorKm: 4.45,
    chainageLabel: "KM 241.0",
    elevM: 740,
    openCountLabel: "3/3 open",
  },
];

export const BREACH_CORRIDOR_KM = 2.45; // Exact +1.0 km ahead of 4109 (KM 243.0)

export interface GradeSegment {
  startKm: number;
  endKm: number;
  widthPct: number;
  label: string;
  tone: "steep" | "mid" | "mild";
}

export const GRADE_SEGMENTS_4109: GradeSegment[] = [
  { startKm: 0.0, endKm: 1.2, widthPct: 40, label: "+7.8%", tone: "steep" },
  { startKm: 1.2, endKm: 2.1, widthPct: 30, label: "+6.4%", tone: "mid" },
  { startKm: 2.1, endKm: 3.0, widthPct: 30, label: "+5.2%", tone: "mild" },
];

export interface DispatchOption4109 {
  id: Option4109Id;
  title: string;
  ctaLabel: string;
  cabPreview: string;
}

export const DISPATCH_OPTIONS_4109: DispatchOption4109[] = [
  {
    id: "layby1",
    title: "Pull off at Ghat Turnout",
    ctaLabel: "Hold to Send Turnout Advisory",
    cabPreview: "PULL OFF GHAT TURNOUT (KM 243.4) — COOL TO ≤90 °C",
  },
  {
    id: "gear3",
    title: "Hold Gear 3 (≤12 km/h) to Sakleshpur",
    ctaLabel: "Hold to Send Gear 3 Advisory",
    cabPreview: "SHIFT GEAR 3 ≤12 KM/H TO SAKLESHPUR — PEAK 107 °C",
  },
];

export interface ForecastPoint {
  km: number;
  tempC: number;
}

// Reconciled thermal & kinematic physics for 4109:
// - Current 18 km/h (5.0 m/s): 0.6 km = 2m 00s (107.6 °C), 1.0 km = 3m 20s (110.0 °C derate, +1m 20s margin).
// - Option A (Lay-by 1): 2m drive (0.6 km @ 18 km/h) + 20m cool to 88 °C + 8m climb (2.4 km @ 18 km/h) = 30m exact!
// - Option B (Gear 3 <=12 km/h): 3.0 km @ 12 km/h = 15m exact; peaks at 107.0 °C (+7.8%), cools to 101.8 °C (+5.2%), thin 3 °C margin.
export const FORECAST_4109 = {
  current18Kmh: [
    { km: 0.0, tempC: 104.0 },
    { km: 0.3, tempC: 105.8 },
    { km: 0.6, tempC: 107.6 },
    { km: 0.8, tempC: 108.8 },
    { km: 1.0, tempC: 110.0 },
  ] as ForecastPoint[],
  layby1Approach: [
    { km: 0.0, tempC: 104.0 },
    { km: 0.3, tempC: 105.8 },
    { km: 0.6, tempC: 107.6 },
  ] as ForecastPoint[],
  layby1PostCool: [
    { km: 0.6, tempC: 88.0 },
    { km: 1.2, tempC: 93.4 },
    { km: 1.8, tempC: 96.8 },
    { km: 2.4, tempC: 98.4 },
    { km: 3.0, tempC: 99.1 },
  ] as ForecastPoint[],
  gear3Alt: [
    { km: 0.0, tempC: 104.0 },
    { km: 0.4, tempC: 105.4 },
    { km: 0.8, tempC: 106.5 },
    { km: 1.2, tempC: 107.0 },
    { km: 1.6, tempC: 105.9 },
    { km: 2.1, tempC: 104.2 },
    { km: 2.6, tempC: 102.7 },
    { km: 3.0, tempC: 101.8 },
  ] as ForecastPoint[],
};

export interface CoolantHistorySample {
  sec: number;
  tempC: number;
}

// Strictly linear 61s window: 14:02:00 (0s) -> 14:03:01 (61s).
export const HISTORY_4088 = {
  windowSeconds: 61,
  lastValidSec: 41, // 14:02:41
  lastValidTempC: 101,
  faultStartSec: 42, // 14:02:42 (SPN 110 = 0xFE Error Indicator; 20 faulted samples masked to dlq.v1)
  autoLockSec: 56, // 14:02:56 (exact 15s SLA after 14:02:41)
  nowSec: 61, // 14:03:01
  samples: [
    { sec: 0, tempC: 100 },
    { sec: 23, tempC: 100 },
    { sec: 24, tempC: 101 },
    { sec: 41, tempC: 101 },
  ] as CoolantHistorySample[],
};

export interface J1939ByteCell {
  byteIndex: string;
  hex: string;
  role: "fault" | "data" | "unused";
}

export interface VehiclePreviewState {
  id: VehicleId;
  plate: string;
  model: string;
  driverName: string;
  driverPhone: string;
  corridorKm: number;
  chainageLabel: string;
  lateralOffsetM: number;
  coolantC: number;
  oilC: number;
  speedKmh: number;
  gearLabel: string;
  gradeLabel: string;
  staleSeconds: number;
  statusKind: "critical" | "locked" | "bay";
  j1939Pgn: string;
  j1939Bytes: J1939ByteCell[];
  j1939ValidBytes?: J1939ByteCell[];
  j1939Caption: string;
  j1939ValidCaption?: string;
}

// Authentic SAE J1939-71 PGN 65262 (Engine Temperature 1) with SPN-level signal masking:
// B1 = SPN 110 Coolant (1 C/bit, -40 offset; 0xFE = Parameter Error Indicator -> masked to dlq.v1)
// B2 = SPN 174 Fuel Temp (1 C/bit, -40 offset -> passed live)
// B3-B4 = SPN 175 Engine Oil Temp (0.03125 C/bit LE, -273 offset -> passed live as degraded backup thermal signal!)
//   4109: 115.0 C = 0x3080 -> [80, 30]
//   4088: 112.0 C = 0x3020 -> [20, 30]
//   4012:  94.0 C = 0x2DE0 -> [E0, 2D]
export const INITIAL_VEHICLES: Record<VehicleId, VehiclePreviewState> = {
  "4109": {
    id: "4109",
    plate: "KA-19-AC-4109",
    model: "Tata Prima 5530.S (38 t)",
    driverName: "Ramesh Gowda",
    driverPhone: "+91 98452 61904",
    corridorKm: 1.45,
    chainageLabel: "KM 244.0",
    lateralOffsetM: 0,
    coolantC: 104,
    oilC: 115,
    speedKmh: 18,
    gearLabel: "G4 (1,280 rpm)",
    gradeLabel: "+7.8%",
    staleSeconds: 0,
    statusKind: "critical",
    j1939Pgn: "PGN 65262 (ET1)",
    j1939Bytes: [
      { byteIndex: "B1", hex: "90", role: "data" },
      { byteIndex: "B2", hex: "6C", role: "data" },
      { byteIndex: "B3", hex: "80", role: "data" },
      { byteIndex: "B4", hex: "30", role: "data" },
      { byteIndex: "B5", hex: "FF", role: "unused" },
      { byteIndex: "B6", hex: "FF", role: "unused" },
      { byteIndex: "B7", hex: "67", role: "data" },
      { byteIndex: "B8", hex: "FF", role: "unused" },
    ],
    j1939Caption: "SPN 110: 104 °C  |  Fuel: 68 °C  |  Oil: 115 °C",
  },
  "4088": {
    id: "4088",
    plate: "KA-19-AC-4088",
    model: "Ashok Leyland AVTR 4825 (41 t)",
    driverName: "Suresh Shetty",
    driverPhone: "+91 98451 73218",
    corridorKm: 2.95,
    chainageLabel: "KM 242.5",
    lateralOffsetM: 0,
    coolantC: 101,
    oilC: 112,
    speedKmh: 19,
    gearLabel: "G4 (1,340 rpm)",
    gradeLabel: "+6.4%",
    staleSeconds: 20,
    statusKind: "locked",
    j1939Pgn: "PGN 65262 (ET1)",
    j1939Bytes: [
      { byteIndex: "B1", hex: "FE", role: "fault" },
      { byteIndex: "B2", hex: "69", role: "data" },
      { byteIndex: "B3", hex: "20", role: "data" },
      { byteIndex: "B4", hex: "30", role: "data" },
      { byteIndex: "B5", hex: "FF", role: "unused" },
      { byteIndex: "B6", hex: "FF", role: "unused" },
      { byteIndex: "B7", hex: "64", role: "data" },
      { byteIndex: "B8", hex: "FF", role: "unused" },
    ],
    j1939ValidBytes: [
      { byteIndex: "B1", hex: "8D", role: "data" },
      { byteIndex: "B2", hex: "69", role: "data" },
      { byteIndex: "B3", hex: "20", role: "data" },
      { byteIndex: "B4", hex: "30", role: "data" },
      { byteIndex: "B5", hex: "FF", role: "unused" },
      { byteIndex: "B6", hex: "FF", role: "unused" },
      { byteIndex: "B7", hex: "64", role: "data" },
      { byteIndex: "B8", hex: "FF", role: "unused" },
    ],
    j1939Caption: "B1=0xFE (Error masked)  |  Fuel 65 °C  |  Oil 112 °C live",
    j1939ValidCaption: "B1=0x8D (101 °C valid)  |  Fuel 65 °C  |  Oil 112 °C",
  },
  "4012": {
    id: "4012",
    plate: "KA-19-AC-4012",
    model: "BharatBenz 5228TT (35 t)",
    driverName: "Mahesh Nayak",
    driverPhone: "+91 98453 19406",
    corridorKm: 0.5,
    chainageLabel: "KM 244.9",
    lateralOffsetM: -18,
    coolantC: 89,
    oilC: 94,
    speedKmh: 0,
    gearLabel: "N (680 rpm)",
    gradeLabel: "+0.0%",
    staleSeconds: 0,
    statusKind: "bay",
    j1939Pgn: "PGN 65262 (ET1)",
    j1939Bytes: [
      { byteIndex: "B1", hex: "81", role: "data" },
      { byteIndex: "B2", hex: "5C", role: "data" },
      { byteIndex: "B3", hex: "E0", role: "data" },
      { byteIndex: "B4", hex: "2D", role: "data" },
      { byteIndex: "B5", hex: "FF", role: "unused" },
      { byteIndex: "B6", hex: "FF", role: "unused" },
      { byteIndex: "B7", hex: "55", role: "data" },
      { byteIndex: "B8", hex: "FF", role: "unused" },
    ],
    j1939Caption: "SPN 110: 89 °C  |  Fuel: 52 °C  |  Oil: 94 °C",
  },
};

export function formatIstClock(totalSeconds: number): string {
  const s = ((totalSeconds % 86400) + 86400) % 86400;
  const hh = String(Math.floor(s / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss} IST`;
}
