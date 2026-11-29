export type VehicleId = "4109" | "4088" | "4012";
export type Option4109Id = "layby1" | "gear3";

export interface CorridorMeta {
  corridorName: string;
  elevationRange: string;
  totalInCorridor: number;
  alertsCount: number;
  nominalCount: number;
  baseClockSeconds: number;
}

export const CORRIDOR_META: CorridorMeta = {
  corridorName: "Shiradi Ghat",
  elevationRange: "542 → 744 m",
  totalInCorridor: 3,
  alertsCount: 3,
  nominalCount: 0,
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

export const NH75_LANDMARKS: LandmarkSpec[] = [
  {
    id: "bay1",
    name: "Gundya Bay",
    corridorKm: 0.5,
    chainageLabel: "KM 244.9",
    elevM: 542,
    openCountLabel: "1/2 open (sim)",
  },
  {
    id: "layby1",
    name: "Ghat Turnout",
    corridorKm: 2.05,
    chainageLabel: "KM 243.4",
    elevM: 589,
    openCountLabel: "1/1 open (sim)",
  },
  {
    id: "bay2",
    name: "Sakleshpur Bay",
    corridorKm: 4.45,
    chainageLabel: "KM 241.0",
    elevM: 744,
    openCountLabel: "3/3 open (sim)",
  },
];

export const BREACH_CORRIDOR_KM = 2.09;

export interface GradeSegment {
  startKm: number;
  endKm: number;
  widthPct: number;
  label: string;
  tone: "steep" | "mid" | "mild";
}

export interface CorridorGradeZone {
  startKm: number;
  endKm: number;
  label: string;
  tone: "steep" | "mid" | "mild";
}

export const CORRIDOR_GRADE_ZONES: CorridorGradeZone[] = [
  { startKm: 0.5, endKm: 1.0, label: "+4.5%", tone: "mild" },
  { startKm: 1.0, endKm: 2.05, label: "+7.8%", tone: "steep" },
  { startKm: 2.05, endKm: 3.5, label: "+6.4%", tone: "mid" },
  { startKm: 3.5, endKm: 4.0, label: "+5.2%", tone: "mild" },
  { startKm: 4.0, endKm: 4.45, label: "+4.2%", tone: "mild" },
];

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
    cabPreview: "PULL OFF GHAT TURNOUT (KM 243.4) - FAST IDLE COOL TO <=90 C",
  },
  {
    id: "gear3",
    title: "Downshift Gear 2 (<=11 km/h)",
    ctaLabel: "Hold to Send Gear 2 Advisory",
    cabPreview: "SHIFT GEAR 2 (<=11 KM/H) TO SAKLESHPUR - MONITOR SPN 110",
  },
];

export interface ForecastPoint {
  km: number;
  tempC: number;
}

export const FORECAST_4109 = {
  baseline_outcome: "breaches_derate" as const,
  breachKm: 0.64,
  breachEtaSec: 155,
  turnoutPassed: false,
  turnoutDistKm: 0.6,
  destDistKm: 3.0,
  turnoutEtaSec: 144,
  cooldownSec: 460,
  marginSec: 11,
  recommended_option_id: "layby1" as const,
  current18Kmh: [
    { km: 0.0, tempC: 104.2 },
    { km: 0.2, tempC: 106.0 },
    { km: 0.4, tempC: 107.9 },
    { km: 0.6, tempC: 109.7 },
    { km: 0.64, tempC: 110.0 },
  ] as ForecastPoint[],
  layby1Approach: [
    { km: 0.0, tempC: 104.2 },
    { km: 0.3, tempC: 106.9 },
    { km: 0.6, tempC: 109.6 },
  ] as ForecastPoint[],
  layby1PostCool: [
    { km: 0.6, tempC: 90.0 },
    { km: 1.2, tempC: 93.4 },
    { km: 1.8, tempC: 94.8 },
    { km: 2.4, tempC: 94.1 },
    { km: 3.0, tempC: 93.2 },
  ] as ForecastPoint[],
  gear3Alt: [
    { km: 0.0, tempC: 104.2 },
    { km: 0.4, tempC: 105.4 },
    { km: 0.8, tempC: 104.5 },
    { km: 1.2, tempC: 102.6 },
    { km: 1.8, tempC: 99.1 },
    { km: 2.4, tempC: 95.8 },
    { km: 3.0, tempC: 92.6 },
  ] as ForecastPoint[],
};

export interface CoolantHistorySample {
  sec: number;
  tempC: number;
}

export const HISTORY_4088 = {
  windowSeconds: 61,
  lastValidSec: 41,
  lastValidTempC: 101,
  faultStartSec: 42,
  autoLockSec: 56,
  nowSec: 61,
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
  coolantC: number | null;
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

export const INITIAL_VEHICLES: Record<VehicleId, VehiclePreviewState> = {
  "4109": {
    id: "4109",
    plate: "KA-19-AC-4109",
    model: "Heavy Tractor 6x4 (55 t class, sim)",
    driverName: "Ramesh Gowda",
    driverPhone: "VHF-CH-04 / CAB-4109",
    corridorKm: 1.45,
    chainageLabel: "KM 244.0",
    lateralOffsetM: 0,
    coolantC: 104,
    oilC: 115,
    speedKmh: 15,
    gearLabel: "G3 (1,393 rpm)",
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
    model: "Heavy Tractor 6x4 (48 t class, sim)",
    driverName: "Suresh Shetty",
    driverPhone: "VHF-CH-04 / CAB-4088",
    corridorKm: 2.95,
    chainageLabel: "KM 242.5",
    lateralOffsetM: 0,
    coolantC: 101,
    oilC: 112,
    speedKmh: 15.5,
    gearLabel: "G3 (1,440 rpm)",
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
    model: "Heavy Tractor 6x4 (52 t class, sim)",
    driverName: "Mahesh Nayak",
    driverPhone: "VHF-CH-04 / CAB-4012",
    corridorKm: 0.5,
    chainageLabel: "KM 244.9",
    lateralOffsetM: -18,
    coolantC: 105,
    oilC: 108,
    speedKmh: 0,
    gearLabel: "N (680 rpm)",
    gradeLabel: "+0.0%",
    staleSeconds: 0,
    statusKind: "bay",
    j1939Pgn: "PGN 65262 (ET1)",
    j1939Bytes: [
      { byteIndex: "B1", hex: "91", role: "data" },
      { byteIndex: "B2", hex: "5E", role: "data" },
      { byteIndex: "B3", hex: "A0", role: "data" },
      { byteIndex: "B4", hex: "2F", role: "data" },
      { byteIndex: "B5", hex: "FF", role: "unused" },
      { byteIndex: "B6", hex: "FF", role: "unused" },
      { byteIndex: "B7", hex: "58", role: "data" },
      { byteIndex: "B8", hex: "FF", role: "unused" },
    ],
    j1939Caption: "SPN 110: 105 °C  |  Fuel: 54 °C  |  Oil: 108 °C",
  },
};

export function formatIstClock(totalSeconds: number): string {
  const s = ((totalSeconds % 86400) + 86400) % 86400;
  const hh = String(Math.floor(s / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss} IST`;
}

export function formatIstMs(ms: number): string {
  const d = new Date(ms);
  const secs =
    (d.getUTCHours() * 3600 +
      d.getUTCMinutes() * 60 +
      d.getUTCSeconds() +
      19800) %
    86400;
  const hh = String(Math.floor(secs / 3600)).padStart(2, "0");
  const mm = String(Math.floor((secs % 3600) / 60)).padStart(2, "0");
  const ss = String(secs % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}
