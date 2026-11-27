export interface CorridorSample {
  idx: number;
  km: number;
  lon: number;
  lat: number;
  elev_m: number;
}

export interface Nh75CorridorData {
  corridor: string;
  total_km: number;
  coordinates: [number, number][];
  sample_profile: CorridorSample[];
  steepest_segment: {
    start_idx: number;
    end_idx: number;
    start_km: number;
    end_km: number;
    length_km: number;
    elev_start_m: number;
    elev_end_m: number;
    avg_grade_pct: number;
  };
}

export interface RoutePoint {
  lon: number;
  lat: number;
  bearingDeg: number;
  elevM: number;
  gradePct: number;
  km: number;
}

export interface CorridorGeometry {
  coords: [number, number][];
  extendedCoords: [number, number][];
  nominalTruckCoords: [number, number][];
  cumKm: number[];
  elevAtVertex: number[];
  totalKm: number;
  baseChainageKm: number; // 0.0 km local = NH-75 KM 239.8 -> 1.20 km = KM 241.0 (4109)
}

const EARTH_R_KM = 6371.0088;

export function haversineKm(a: [number, number], b: [number, number]): number {
  const toRad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toRad;
  const dLon = (b[0] - a[0]) * toRad;
  const lat1 = a[1] * toRad;
  const lat2 = b[1] * toRad;
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * EARTH_R_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearingBetween(a: [number, number], b: [number, number]): number {
  const toRad = Math.PI / 180;
  const lat1 = a[1] * toRad;
  const lat2 = b[1] * toRad;
  const dLon = (b[0] - a[0]) * toRad;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/**
 * Extracts the real OSRM NH-75 Shiradi Ghat climb (Kempuhole -> Maranahalli)
 * plus extended road context and 13 real road-snapped nominal corridor points
 * so the header count ("16 in Corridor · 2 on Climb, 1 at Bay, 13 Nominal")
 * matches actual corridor vehicles along NH-75.
 */
export function buildActiveClimbGeometry(raw: Nh75CorridorData): CorridorGeometry {
  const startIdx = Math.max(0, raw.steepest_segment.start_idx - 16);
  const endIdx = Math.min(raw.coordinates.length - 1, raw.steepest_segment.end_idx + 24);
  const coords = raw.coordinates.slice(startIdx, endIdx + 1);

  const extStart = Math.max(0, startIdx - 180);
  const extEnd = Math.min(raw.coordinates.length - 1, endIdx + 180);
  const extendedCoords = raw.coordinates.slice(extStart, extEnd + 1);

  const cumKm: number[] = [0];
  for (let i = 1; i < coords.length; i++) {
    cumKm.push(cumKm[i - 1] + haversineKm(coords[i - 1], coords[i]));
  }

  const samples = raw.sample_profile;
  const elevAtVertex: number[] = coords.map((_, localIdx) => {
    const origIdx = startIdx + localIdx;
    let lo = samples[0];
    let hi = samples[samples.length - 1];
    for (let s = 0; s < samples.length - 1; s++) {
      if (samples[s].idx <= origIdx && samples[s + 1].idx >= origIdx) {
        lo = samples[s];
        hi = samples[s + 1];
        break;
      }
    }
    const span = Math.max(1, hi.idx - lo.idx);
    const t = Math.max(0, Math.min(1, (origIdx - lo.idx) / span));
    return lo.elev_m + (hi.elev_m - lo.elev_m) * t;
  });

  // 13 nominal corridor trucks snapped onto real NH-75 vertices:
  // 5 clearly visible along approach & upper plateau + 8 across wider 12 km corridor
  const nominalVertexOffsets = [
    -96, -68, -42, -20, // 4 lower approach off-frame
    4, 14, 34, // 3 visible on lower ghat approach behind 4109
    162, 182, // 2 visible on upper climb approaching/passing Bay 2
    235, 265, 300, 345, // 4 upper plateau off-frame
  ];
  const nominalTruckCoords: [number, number][] = nominalVertexOffsets
    .map((offset) => {
      const idx = Math.max(
        extStart + 2,
        Math.min(extEnd - 2, startIdx + offset)
      );
      return raw.coordinates[idx];
    })
    .filter(Boolean);

  return {
    coords,
    extendedCoords,
    nominalTruckCoords,
    cumKm,
    elevAtVertex,
    totalKm: cumKm[cumKm.length - 1],
    baseChainageKm: 239.55,
  };
}

export function pointAtKm(geom: CorridorGeometry, targetKm: number): RoutePoint {
  const clamped = Math.max(0, Math.min(geom.totalKm, targetKm));
  const { coords, cumKm, elevAtVertex } = geom;

  let i = 0;
  while (i < cumKm.length - 2 && cumKm[i + 1] < clamped) {
    i++;
  }
  const segLen = Math.max(1e-6, cumKm[i + 1] - cumKm[i]);
  const t = Math.max(0, Math.min(1, (clamped - cumKm[i]) / segLen));

  const lon = coords[i][0] + (coords[i + 1][0] - coords[i][0]) * t;
  const lat = coords[i][1] + (coords[i + 1][1] - coords[i][1]) * t;
  const elevM = elevAtVertex[i] + (elevAtVertex[i + 1] - elevAtVertex[i]) * t;

  // Smooth tangent chord so directional markers align cleanly with road direction
  const lookBackIdx = Math.max(0, i - 1);
  const lookAheadIdx = Math.min(coords.length - 1, i + 2);
  const bearingDeg = bearingBetween(coords[lookBackIdx], coords[lookAheadIdx]);

  const gStart = Math.max(0, i - 4);
  const gEnd = Math.min(coords.length - 1, i + 4);
  const dDistM = Math.max(20, (cumKm[gEnd] - cumKm[gStart]) * 1000);
  const gradePct = ((elevAtVertex[gEnd] - elevAtVertex[gStart]) / dDistM) * 100;

  return { lon, lat, bearingDeg, elevM, gradePct, km: clamped };
}

export function offsetLateral(
  lon: number,
  lat: number,
  bearingDeg: number,
  metersRight: number
): [number, number] {
  const perpRad = ((bearingDeg + 90) * Math.PI) / 180;
  const dLat = (metersRight * Math.cos(perpRad)) / 111320;
  const dLon =
    (metersRight * Math.sin(perpRad)) /
    (111320 * Math.cos((lat * Math.PI) / 180));
  return [lon + dLon, lat + dLat];
}

export function sliceRouteCoords(
  geom: CorridorGeometry,
  startKm: number,
  endKm: number
): [number, number][] {
  const s = Math.max(0, Math.min(geom.totalKm, startKm));
  const e = Math.max(s, Math.min(geom.totalKm, endKm));
  const out: [number, number][] = [];
  const pStart = pointAtKm(geom, s);
  out.push([pStart.lon, pStart.lat]);
  for (let i = 0; i < geom.cumKm.length; i++) {
    if (geom.cumKm[i] > s && geom.cumKm[i] < e) {
      out.push(geom.coords[i]);
    }
  }
  const pEnd = pointAtKm(geom, e);
  out.push([pEnd.lon, pEnd.lat]);
  return out;
}
