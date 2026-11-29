"use client";

import React, { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import mlcontour from "maplibre-contour";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
  buildActiveClimbGeometry,
  CorridorGeometry,
  Nh75CorridorData,
  offsetLateral,
  pointAtKm,
  sliceRouteCoords,
} from "@/lib/corridorMath";
import {
  BREACH_CORRIDOR_KM,
  NH75_LANDMARKS,
  Option4109Id,
  VehicleId,
  VehiclePreviewState,
} from "@/lib/previewFixtures";

interface CorridorMapProps {
  vehicles: Record<VehicleId, VehiclePreviewState>;
  selectedId: VehicleId;
  selectedOption4109: Option4109Id;
  onSelectVehicle: (id: VehicleId) => void;
  truck4088Reconnected: boolean;
  hoveredKm: number | null;
  traceOpen: boolean;
  viewMode: "3d" | "2d";
  cameraResetNonce?: number;
  breachCorridorKm?: number | null;
  breachRelKm?: number | null;
  availableVehicles?: Record<VehicleId, boolean>;
}

interface ProjectedPin {
  id: string;
  lon: number;
  lat: number;
  fallbackElevM: number;
  extraElevM: number;
  el: HTMLDivElement;
  lastHtml: string;
  onClick?: () => void;
}

interface TruckPose {
  id: VehicleId;
  lon: number;
  lat: number;
  bearingDeg: number;
  gradePct: number;
  fallbackElevM: number;
  scaleFactor: number;
}

const TERRAIN_EXAGGERATION = 1.25;

let sharedDemSource: InstanceType<typeof mlcontour.DemSource> | null = null;
function getDemSource() {
  if (!sharedDemSource) {
    sharedDemSource = new mlcontour.DemSource({
      url: "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png",
      encoding: "terrarium",
      maxzoom: 15,
      worker: true,
      cacheSize: 120,
      timeoutMs: 12000,
    });
    sharedDemSource.setupMaplibre(maplibregl);
  }
  return sharedDemSource;
}

function emptyLineFc(): GeoJSON.FeatureCollection {
  return { type: "FeatureCollection", features: [] };
}

function lineFeature(coords: [number, number][]): GeoJSON.FeatureCollection {
  if (coords.length < 2) return emptyLineFc();
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {},
        geometry: { type: "LineString", coordinates: coords },
      },
    ],
  };
}

export function CorridorMap({
  vehicles,
  selectedId,
  selectedOption4109,
  onSelectVehicle,
  truck4088Reconnected,
  hoveredKm,
  traceOpen,
  viewMode,
  cameraResetNonce = 0,
  breachCorridorKm = BREACH_CORRIDOR_KM,
  breachRelKm = null,
  availableVehicles = { "4109": true, "4088": true, "4012": true },
}: CorridorMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const scaleCtrlRef = useRef<maplibregl.ScaleControl | null>(null);
  const geomRef = useRef<CorridorGeometry | null>(null);
  const pinsRef = useRef<ProjectedPin[]>([]);
  const hoverPinRef = useRef<ProjectedPin | null>(null);
  const mapReadyRef = useRef(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const selectedOptionRef = useRef(selectedOption4109);
  selectedOptionRef.current = selectedOption4109;
  const truck4088ReconnectedRef = useRef(truck4088Reconnected);
  truck4088ReconnectedRef.current = truck4088Reconnected;
  const vehiclesRef = useRef(vehicles);
  vehiclesRef.current = vehicles;
  const availableVehiclesRef = useRef(availableVehicles);
  availableVehiclesRef.current = availableVehicles;
  const traceOpenRef = useRef(traceOpen);
  traceOpenRef.current = traceOpen;
  const onSelectRef = useRef(onSelectVehicle);
  onSelectRef.current = onSelectVehicle;
  const breachKmRef = useRef<number | null>(breachCorridorKm);
  breachKmRef.current = breachCorridorKm;
  const breachRelKmRef = useRef<number | null>(breachRelKm);
  breachRelKmRef.current = breachRelKm;

  // All 3 featured corridor trucks share the exact same 3D Blender mesh for 100% spatial consistency!
  const truckPosesRef = useRef<TruckPose[]>([]);

  const projectPins2D = (map: maplibregl.Map) => {
    const allPins = hoverPinRef.current
      ? [...pinsRef.current, hoverPinRef.current]
      : pinsRef.current;
    for (const pin of allPins) {
      const p = map.project([pin.lon, pin.lat]);
      pin.el.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0) translate(-50%, -50%)`;
      pin.el.style.opacity = "1";
    }
  };

  const projectPins3D = (map: maplibregl.Map, mainMatrixArr: number[]) => {
    const canvas = map.getCanvas();
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;

    const mat = new THREE.Matrix4().fromArray(mainMatrixArr);
    const v = new THREE.Vector4();
    const allPins = hoverPinRef.current
      ? [...pinsRef.current, hoverPinRef.current]
      : pinsRef.current;

    for (const pin of allPins) {
      const queried = map.queryTerrainElevation([pin.lon, pin.lat]);
      const elev =
        queried !== null && queried !== undefined
          ? queried + pin.extraElevM
          : pin.fallbackElevM * TERRAIN_EXAGGERATION + pin.extraElevM;
      const mc = maplibregl.MercatorCoordinate.fromLngLat(
        [pin.lon, pin.lat],
        elev
      );
      v.set(mc.x, mc.y, mc.z, 1).applyMatrix4(mat);
      if (v.w <= 0.0001) {
        pin.el.style.opacity = "0";
        continue;
      }
      const ndcX = v.x / v.w;
      const ndcY = v.y / v.w;
      const sx = (ndcX * 0.5 + 0.5) * w;
      const sy = (1 - (ndcY * 0.5 + 0.5)) * h;
      pin.el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -50%)`;
      pin.el.style.opacity = "1";
    }
  };

  const applyCamera = (
    map: maplibregl.Map,
    geom: CorridorGeometry,
    mode: "3d" | "2d",
    selId: VehicleId,
    isTraceOpen: boolean,
    duration: number
  ) => {
    if (mode === "3d") {
      const cw = map.getCanvas().clientWidth || (typeof window !== "undefined" ? window.innerWidth : 1280);
      const isMobileView = cw < 768;
      // Shifted slightly east so 4012 Bay 1 never slips under the left floating card!
      const target =
        selId === "4088"
          ? {
              center: [75.6938, 12.8512] as [number, number],
              zoom: isMobileView ? 13.45 : 14.10,
              pitch: 54,
              bearing: -34,
              padding: isMobileView ? { top: 48, bottom: 560, left: 16, right: 54 } : { top: 0, bottom: 0, left: 0, right: 0 },
            }
          : {
              center: [75.6922, 12.8520] as [number, number],
              zoom: isMobileView ? 13.45 : 14.18,
              pitch: 55,
              bearing: -34,
              padding: isMobileView ? { top: 48, bottom: 560, left: 16, right: 54 } : { top: 0, bottom: 0, left: 0, right: 0 },
            };

      if (duration === 0) {
        map.jumpTo(target);
      } else {
        map.easeTo({ ...target, duration, essential: true });
      }
    } else {
      const b = new maplibregl.LngLatBounds();
      for (const c of sliceRouteCoords(geom, 0.35, 4.55)) b.extend(c);
      const canvas = map.getCanvas();
      const cw = canvas.clientWidth || (typeof window !== "undefined" ? window.innerWidth : 1280);
      const ch = canvas.clientHeight || (typeof window !== "undefined" ? window.innerHeight : 720);

      let padTop = 64;
      let padBottom = isTraceOpen ? Math.min(280, Math.round(ch * 0.38)) : 88;
      let padLeft = Math.min(416, Math.round(cw * 0.42));
      let padRight = 88;

      if (cw < 768) {
        padTop = 58;
        padBottom = Math.min(Math.round(ch * 0.58), Math.max(240, Math.round(ch * 0.54)));
        padLeft = 20;
        padRight = 56;
      } else if (cw < 1024) {
        padTop = 58;
        padBottom = isTraceOpen ? Math.min(320, Math.round(ch * 0.38)) : 96;
        padLeft = isTraceOpen ? 24 : Math.min(392, Math.round(cw * 0.5));
        padRight = 56;
      }

      const maxHPad = Math.max(40, cw - 80);
      if (padLeft + padRight > maxHPad) {
        const scaleX = maxHPad / (padLeft + padRight);
        padLeft = Math.floor(padLeft * scaleX);
        padRight = Math.floor(padRight * scaleX);
      }

      const maxVPad = Math.max(40, ch - 80);
      if (padTop + padBottom > maxVPad) {
        const scaleY = maxVPad / (padTop + padBottom);
        padTop = Math.floor(padTop * scaleY);
        padBottom = Math.floor(padBottom * scaleY);
      }

      map.fitBounds(b, {
        pitch: 0,
        bearing: -38,
        padding: {
          top: padTop,
          bottom: padBottom,
          left: padLeft,
          right: padRight,
        },
        duration,
        maxZoom: 15.2,
      });
    }
  };

  const syncRouteSources = (
    map: maplibregl.Map,
    geom: CorridorGeometry,
    selId: VehicleId,
    opt4109: Option4109Id,
    reconnected4088: boolean
  ) => {
    const veh = vehiclesRef.current;
    const km4109 = veh["4109"].corridorKm;
    const kmLayby1 = 2.05;
    const km4088 = veh["4088"].corridorKm;
    const kmBay2 = 4.45;

    const solidSrc = map.getSource("route-solid") as
      | maplibregl.GeoJSONSource
      | undefined;
    const condSrc = map.getSource("route-conditional") as
      | maplibregl.GeoJSONSource
      | undefined;
    const amberSrc = map.getSource("route-4088-ahead") as
      | maplibregl.GeoJSONSource
      | undefined;

    if (!solidSrc || !condSrc || !amberSrc) return;

    if (selId === "4109") {
      if (opt4109 === "layby1") {
        // Authorized leg ends cleanly at Lay-by 1; conditional continuation after cool + 4088 clear is muted dashed!
        solidSrc.setData(lineFeature(sliceRouteCoords(geom, km4109, kmLayby1)));
        condSrc.setData(lineFeature(sliceRouteCoords(geom, kmLayby1, kmBay2)));
      } else {
        solidSrc.setData(lineFeature(sliceRouteCoords(geom, km4109, kmBay2)));
        condSrc.setData(emptyLineFc());
      }
      amberSrc.setData(emptyLineFc());
    } else if (selId === "4088") {
      // Spotlight 4088's 1.5 km climb to Sakleshpur Bay cleanly without sticking 4109's bright route behind it!
      solidSrc.setData(emptyLineFc());
      condSrc.setData(emptyLineFc());
      amberSrc.setData(lineFeature(sliceRouteCoords(geom, km4088, kmBay2)));
      if (map.getLayer("route-4088-amber")) {
        map.setPaintProperty(
          "route-4088-amber",
          "line-color",
          reconnected4088 ? "#0D9488" : "#D97706"
        );
      }
    } else {
      solidSrc.setData(emptyLineFc());
      condSrc.setData(emptyLineFc());
      amberSrc.setData(emptyLineFc());
    }
  };

  const syncProjectedPins = (
    map: maplibregl.Map,
    geom: CorridorGeometry,
    selId: VehicleId,
    opt4109: Option4109Id,
    reconnected4088: boolean,
    mode: "3d" | "2d"
  ) => {
    const overlay = overlayRef.current;
    if (!overlay) return;

    const existingById = new Map(pinsRef.current.map((p) => [p.id, p]));
    const nextPins: ProjectedPin[] = [];

    const addPin = (
      id: string,
      lon: number,
      lat: number,
      fallbackElevM: number,
      extraElevM: number,
      html: string,
      onClick?: () => void
    ) => {
      const existing = existingById.get(id);
      if (existing) {
        existing.lon = lon;
        existing.lat = lat;
        existing.fallbackElevM = fallbackElevM;
        existing.extraElevM = extraElevM;
        existing.onClick = onClick;
        existing.el.style.pointerEvents = onClick ? "auto" : "none";
        existing.el.style.cursor = onClick ? "pointer" : "default";
        existing.el.onclick = onClick ? () => existing.onClick?.() : null;
        if (existing.lastHtml !== html) {
          existing.el.innerHTML = html;
          existing.lastHtml = html;
        }
        existingById.delete(id);
        nextPins.push(existing);
        return;
      }

      const el = document.createElement("div");
      el.className = "rl-pin-layer";
      el.style.position = "absolute";
      el.style.top = "0";
      el.style.left = "0";
      el.style.willChange = "transform";
      el.style.opacity = "0";
      el.style.pointerEvents = onClick ? "auto" : "none";
      if (onClick) {
        el.style.cursor = "pointer";
      }
      el.innerHTML = html;
      overlay.appendChild(el);
      const pinObj: ProjectedPin = {
        id,
        lon,
        lat,
        fallbackElevM,
        extraElevM,
        el,
        lastHtml: html,
        onClick,
      };
      if (onClick) {
        el.onclick = () => pinObj.onClick?.();
      }
      nextPins.push(pinObj);
    };

    const veh = vehiclesRef.current;
    const isCompact =
      (map.getCanvas().clientWidth || (typeof window !== "undefined" ? window.innerWidth : 1280)) < 768;

    // 1. Lay-by 1 (KM 243.4, authentic Bengaluru-origin NH-75 chainage!)
    {
      const lm = NH75_LANDMARKS.find((l) => l.id === "layby1")!;
      const pt = pointAtKm(geom, lm.corridorKm);
      const highlighted = selId === "4109" && opt4109 === "layby1";
      const dLayby = lm.corridorKm - veh["4109"].corridorKm;
      const subline =
        selId === "4109"
          ? dLayby > 0.05
            ? `+${dLayby.toFixed(1)} km  KM 243.4`
            : dLayby < -0.05
              ? "Passed  KM 243.4"
              : "At turnout  KM 243.4"
          : "KM 243.4  Pull-off";

      addPin(
        "layby1",
        pt.lon,
        pt.lat,
        pt.elevM,
        2,
        isCompact
          ? `
        <div style="
          width:10px;height:10px;border-radius:999px;
          background:#FFFFFF;border:3px solid ${highlighted ? "#0D9488" : "#475569"};
          box-shadow:0 2px 6px rgba(15,34,26,0.32);
        "></div>
        `
          : `
        <div style="position:relative;width:12px;height:12px;">
          <div style="
            width:12px;height:12px;border-radius:999px;
            background:#FFFFFF;border:3px solid ${highlighted ? "#0D9488" : "#475569"};
            box-shadow:0 2px 6px rgba(15,34,26,0.32);
          "></div>
          <div style="
            position:absolute;top:50%;left:12px;width:18px;height:1.5px;
            background:${highlighted ? "#0D9488" : "#64748B"};transform:translateY(-50%);
          "></div>
          <div style="
            position:absolute;top:50%;left:30px;transform:translateY(-50%);
            background:rgba(255,255,255,0.97);
            border:1px solid ${highlighted ? "rgba(13,148,136,0.55)" : "rgba(203,213,225,0.9)"};
            border-radius:10px;padding:4px 10px;white-space:nowrap;
            box-shadow:0 8px 20px -4px rgba(15,34,26,0.22);
            line-height:1.25;
          ">
            <div style="font-size:11.5px;font-weight:600;color:#0F172A;">
              Ghat Turnout <span style="font-weight:600;color:#0F766E;margin-left:4px;">1/1 open (sim)</span>
            </div>
            <div style="font-size:10px;color:#334155;font-family:var(--font-jetbrains-mono),monospace;">
              ${subline}
            </div>
          </div>
        </div>
        `
      );
    }

    // 2. Sakleshpur Bay (KM 241.0, 744 m, keeps 3/3 open visible on desktop!)
    {
      const lm = NH75_LANDMARKS.find((l) => l.id === "bay2")!;
      const pt = pointAtKm(geom, lm.corridorKm);
      const dBay2 =
        selId === "4088"
          ? Math.max(0, lm.corridorKm - veh["4088"].corridorKm)
          : selId === "4109"
            ? Math.max(0, lm.corridorKm - veh["4109"].corridorKm)
            : null;
      const distLabel =
        dBay2 !== null
          ? dBay2 > 0.05
            ? `+${dBay2.toFixed(1)} km · 3/3 open (sim)`
            : "At bay · 3/3 open (sim)"
          : "3/3 open (sim)";

      addPin(
        "bay2",
        pt.lon,
        pt.lat,
        pt.elevM,
        2,
        isCompact
          ? `
        <div style="
          width:12px;height:12px;border-radius:3px;
          background:#0F172A;border:2px solid #FFFFFF;
          box-shadow:0 2px 8px rgba(15,23,42,0.38);
        "></div>
        `
          : `
        <div style="position:relative;width:14px;height:14px;">
          <div style="
            width:14px;height:14px;border-radius:3.5px;
            background:#0F172A;border:2.5px solid #FFFFFF;
            box-shadow:0 3px 10px rgba(15,23,42,0.38);
          "></div>
          <div style="
            position:absolute;bottom:32px;left:50%;transform:translateX(-50%);
            background:rgba(255,255,255,0.97);
            border:1px solid rgba(255,255,255,0.92);
            border-radius:10px;padding:4px 11px;white-space:nowrap;
            box-shadow:0 8px 20px -4px rgba(15,34,26,0.22);
            line-height:1.25;text-align:center;
          ">
            <div style="font-size:11.5px;font-weight:600;color:#0F172A;">
              Sakleshpur Bay <span style="color:#475569;font-weight:500;margin-left:4px;">${distLabel}</span>
            </div>
            <div style="font-size:10px;color:#334155;font-family:var(--font-jetbrains-mono),monospace;">
              KM 241.0 (744 m)
            </div>
          </div>
        </div>
        `
      );
    }

    // 3. Red Transverse 110 °C Forecast Bar (dynamically positioned from live C3 ODE; hidden when no breach predicted!)
    if (selId === "4109" && breachKmRef.current !== null) {
      const bPt = pointAtKm(geom, breachKmRef.current);
      const relDist = breachRelKmRef.current ?? Math.max(0, breachKmRef.current - veh["4109"].corridorKm);
      const crossDeg = Math.round(
        bPt.bearingDeg + 90 - (mode === "3d" ? -34 : -38)
      );
      addPin(
        "breach110",
        bPt.lon,
        bPt.lat,
        bPt.elevM,
        3,
        isCompact
          ? `
        <div style="
          width:18px;height:6px;border-radius:4px;
          background:#DC2626;border:2px solid #FFFFFF;
          transform:rotate(${crossDeg}deg);
          box-shadow:0 2px 8px rgba(220,38,38,0.45);
        "></div>
        `
          : `
        <div style="position:relative;width:22px;height:22px;display:flex;align-items:center;justify-content:center;">
          <div style="
            width:22px;height:7px;border-radius:4px;
            background:#DC2626;border:2px solid #FFFFFF;
            transform:rotate(${crossDeg}deg);
            box-shadow:0 2px 8px rgba(220,38,38,0.45);
          "></div>
          <div style="
            position:absolute;top:calc(50% - 8px);right:20px;width:16px;height:1.5px;
            background:#DC2626;transform:translateY(-50%);
          "></div>
          <div style="
            position:absolute;top:calc(50% - 14px);right:36px;transform:translateY(-50%);
            background:rgba(255,255,255,0.97);
            border:1.5px solid #DC2626;
            border-radius:999px;padding:4px 11px;white-space:nowrap;
            box-shadow:0 8px 22px -4px rgba(220,38,38,0.22);
            font-size:11.5px;font-weight:600;color:#B91C1C;
          ">
            <span style="font-family:var(--font-jetbrains-mono),monospace;">${relDist.toFixed(2)} km</span> 110 °C forecast
          </div>
        </div>
        `
      );
    }

    // 4. Vehicle 4109 — Consistent HIGH-CONTRAST DARK ACTIVE PIN when selected; compact chip on <768px!
    const avail = availableVehiclesRef.current;
    if (avail["4109"] ?? true) {
      const v4109 = veh["4109"];
      const pt = pointAtKm(geom, v4109.corridorKm);
      const isSelected = selId === "4109";
      const nearLayby = Math.abs(v4109.corridorKm - 2.05) < 0.65;

      const html = isCompact
        ? isSelected
          ? `
          <div style="position:relative;width:12px;height:12px;">
            <div style="
              width:12px;height:12px;border-radius:999px;
              background:#DC2626;border:2.5px solid #FFFFFF;
              box-shadow:0 2px 8px rgba(220,38,38,0.45);
            "></div>
            <div style="
              position:absolute;top:14px;left:50%;transform:translateX(-50%);
              background:#0F172A;color:#FFFFFF;border-radius:999px;
              padding:2px 8px;white-space:nowrap;
              box-shadow:0 6px 16px -4px rgba(15,34,26,0.34);
              font-family:var(--font-jetbrains-mono),monospace;font-size:10.5px;font-weight:600;
            ">4109 ${Math.round(v4109.coolantC ?? 104)} °C</div>
          </div>
          `
          : `
          <div style="
            width:14px;height:14px;border-radius:999px;
            background:#DC2626;border:2.5px solid #FFFFFF;
            box-shadow:0 2px 8px rgba(220,38,38,0.45);
          "></div>
          `
        : mode === "3d"
          ? nearLayby
            ? `
          <div style="position:relative;width:10px;height:10px;">
            <div style="
              position:absolute;top:50%;right:10px;transform:translateY(-50%);
              width:14px;height:1.5px;background:${isSelected ? "#0F172A" : "#DC2626"};
              box-shadow:0 1px 3px rgba(255,255,255,0.7);
            "></div>
            <div style="
              position:absolute;top:50%;right:24px;transform:translateY(-50%);
              background:${isSelected ? "#0F172A" : "rgba(255,255,255,0.97)"};
              color:${isSelected ? "#FFFFFF" : "#0F172A"};
              border:1.5px solid ${isSelected ? "#0F172A" : "#DC2626"};
              border-radius:10px;padding:4px 11px;white-space:nowrap;
              box-shadow:0 10px 24px -4px rgba(15,34,26,0.32);
              display:inline-flex;align-items:center;gap:6px;
              font-size:11.5px;
            ">
              <span style="width:7px;height:7px;border-radius:999px;background:#EF4444;display:inline-block;"></span>
              <span style="font-family:var(--font-jetbrains-mono),monospace;font-weight:700;">4109</span>
              <span style="font-family:var(--font-jetbrains-mono),monospace;color:${isSelected ? "#FCA5A5" : "#DC2626"};font-weight:600;">${Math.round(v4109.coolantC ?? 104)} °C</span>
              ${isSelected ? `<span style="color:#5EEAD4;font-weight:600;font-size:10.5px;">↑ Uphill</span>` : ""}
            </div>
          </div>
          `
            : `
          <div style="position:relative;width:10px;height:10px;">
            <div style="
              position:absolute;top:10px;left:50%;transform:translateX(-50%);
              width:2px;height:16px;background:${isSelected ? "#0F172A" : "#DC2626"};
              box-shadow:0 1px 3px rgba(255,255,255,0.7);
            "></div>
            <div style="
              position:absolute;top:26px;left:50%;transform:translateX(-50%);
              background:${isSelected ? "#0F172A" : "rgba(255,255,255,0.97)"};
              color:${isSelected ? "#FFFFFF" : "#0F172A"};
              border:1.5px solid ${isSelected ? "#0F172A" : "#DC2626"};
              border-radius:10px;padding:4px 11px;white-space:nowrap;
              box-shadow:0 10px 24px -4px rgba(15,34,26,0.32);
              display:inline-flex;align-items:center;gap:6px;
              font-size:11.5px;
            ">
              <span style="width:7px;height:7px;border-radius:999px;background:#EF4444;display:inline-block;"></span>
              <span style="font-family:var(--font-jetbrains-mono),monospace;font-weight:700;">4109</span>
              <span style="font-family:var(--font-jetbrains-mono),monospace;color:${isSelected ? "#FCA5A5" : "#DC2626"};font-weight:600;">${Math.round(v4109.coolantC ?? 104)} °C</span>
              ${isSelected ? `<span style="color:#5EEAD4;font-weight:600;font-size:10.5px;">↑ Uphill</span>` : ""}
            </div>
          </div>
          `
          : `
          <div style="position:relative;width:24px;height:24px;">
            <div style="
              width:24px;height:24px;border-radius:999px;
              background:#DC2626;border:2.5px solid #FFFFFF;
              box-shadow:0 2px 8px rgba(220,38,38,0.4);
              display:flex;align-items:center;justify-content:center;
            ">
              <svg width="11" height="11" viewBox="0 0 16 16" style="transform:rotate(${Math.round(pt.bearingDeg + 38)}deg);display:block;">
                <path d="M8 1.5 L13.2 13.5 L8 10.6 L2.8 13.5 Z" fill="#FFFFFF" />
              </svg>
            </div>
            <div style="
              position:absolute;top:30px;left:50%;transform:translateX(-50%);
              background:#0F172A;color:#FFFFFF;border-radius:999px;padding:3px 9px;
              white-space:nowrap;font-family:var(--font-jetbrains-mono),monospace;font-size:11px;font-weight:600;
            ">4109 ${Math.round(v4109.coolantC ?? 104)} °C</div>
          </div>
          `;

      addPin(
        "truck-4109",
        pt.lon,
        pt.lat,
        pt.elevM,
        mode === "3d" ? 2 : 0,
        html,
        () => onSelectRef.current("4109")
      );
    }

    // 5. Vehicle 4088 — Offset UP-LEFT with crisp leader line on desktop; compact clickable beacon when unselected on <768px!
    if (avail["4088"] ?? true) {
      const v4088 = veh["4088"];
      const pt = pointAtKm(geom, v4088.corridorKm);
      const isSelected = selId === "4088";

      const coolant4088Text =
        v4088.coolantC !== null && v4088.coolantC !== undefined
          ? `${Math.round(v4088.coolantC)} °C`
          : "OK";
      const badgeText = reconnected4088 ? coolant4088Text : "SPN 110 0xFE";
      const badgeColor = reconnected4088 ? "#0F766E" : "#B45309";
      const badgeColorDark = reconnected4088 ? "#34D399" : "#FBBF24";

      const html = isCompact
        ? isSelected
          ? `
          <div style="position:relative;width:14px;height:14px;">
            <div style="
              width:14px;height:14px;border-radius:999px;
              background:${reconnected4088 ? "#0D9488" : "#D97706"};border:2.5px solid #FFFFFF;
              box-shadow:0 2px 8px rgba(217,119,6,0.45);
            "></div>
            <div style="
              position:absolute;top:16px;left:50%;transform:translateX(-50%);
              background:#0F172A;color:#FFFFFF;border-radius:999px;
              padding:2px 8px;white-space:nowrap;
              box-shadow:0 6px 16px -4px rgba(15,34,26,0.34);
              font-family:var(--font-jetbrains-mono),monospace;font-size:10.5px;font-weight:600;
            ">4088 ${reconnected4088 ? "OK" : "0xFE"}</div>
          </div>
          `
          : `
          <div style="
            width:14px;height:14px;border-radius:999px;
            background:${reconnected4088 ? "#0D9488" : "#D97706"};border:2.5px solid #FFFFFF;
            box-shadow:0 2px 8px rgba(217,119,6,0.45);
          "></div>
          `
        : `
        <div style="position:relative;width:18px;height:18px;">
          <svg width="18" height="18" viewBox="0 0 24 24" style="display:block;filter:drop-shadow(0 2px 5px rgba(217,119,6,0.4));">
            <circle cx="12" cy="12" r="9" fill="#FFFBEB" stroke="${reconnected4088 ? "#0D9488" : "#D97706"}" stroke-width="2.4" stroke-dasharray="${reconnected4088 ? "none" : "3.5 2.5"}" />
            <circle cx="12" cy="12" r="3.8" fill="${reconnected4088 ? "#0D9488" : "#D97706"}" stroke="#FFFFFF" stroke-width="1.4" />
          </svg>
          <div style="
            position:absolute;top:50%;right:18px;width:22px;height:1.5px;
            background:${isSelected ? "#0F172A" : "#D97706"};transform:translateY(-50%);
          "></div>
          <div style="
            position:absolute;top:${v4088.corridorKm > 3.5 ? "calc(50% + 18px)" : "50%"};right:40px;transform:translateY(-50%);
            background:${isSelected ? "#0F172A" : "rgba(255,255,255,0.97)"};
            color:${isSelected ? "#FFFFFF" : "#0F172A"};
            border:1.5px solid ${isSelected ? "#D97706" : "rgba(217,119,6,0.55)"};
            border-radius:10px;padding:4px 10px;white-space:nowrap;
            box-shadow:0 8px 20px -4px rgba(15,34,26,0.26);
            line-height:1.25;
          ">
            <div style="font-size:11.5px;font-weight:700;">
              <span style="font-family:var(--font-jetbrains-mono),monospace;">4088</span>
              <span style="color:${isSelected ? badgeColorDark : badgeColor};font-weight:600;margin-left:5px;">${badgeText}</span>
            </div>
            <div style="font-size:10px;color:${isSelected ? "#CBD5E1" : "#334155"};font-family:var(--font-jetbrains-mono),monospace;">
              ${v4088.chainageLabel} ${isSelected ? `Oil ${Math.round(v4088.oilC)} °C` : `(${Math.round(pt.elevM)} m)`}
            </div>
          </div>
        </div>
      `;

      addPin(
        "truck-4088",
        pt.lon,
        pt.lat,
        pt.elevM,
        mode === "3d" ? 6 : 0,
        html,
        () => onSelectRef.current("4088")
      );
    }

    // 6. Vehicle 4012 — Parked at Bay 1, anchored ABOVE-LEFT on desktop; compact clickable beacon when unselected on <768px!
    if (avail["4012"] ?? true) {
      const v4012 = veh["4012"];
      const pt = pointAtKm(geom, v4012.corridorKm);
      const [lon, lat] = offsetLateral(pt.lon, pt.lat, pt.bearingDeg, -18);
      const isSelected = selId === "4012";

      addPin(
        "truck-4012",
        lon,
        lat,
        pt.elevM,
        mode === "3d" ? 4 : 0,
        isCompact
          ? isSelected
            ? `
          <div style="position:relative;width:12px;height:12px;">
            <div style="
              width:12px;height:12px;border-radius:999px;
              background:#0F172A;border:2px solid #FFFFFF;
              box-shadow:0 2px 6px rgba(15,34,26,0.34);
            "></div>
            <div style="
              position:absolute;top:14px;left:50%;transform:translateX(-50%);
              background:#0F172A;color:#FFFFFF;border-radius:999px;
              padding:2px 8px;white-space:nowrap;
              box-shadow:0 6px 16px -4px rgba(15,34,26,0.34);
              font-family:var(--font-jetbrains-mono),monospace;font-size:10.5px;font-weight:600;
            ">4012 Bay</div>
          </div>
          `
            : `
          <div style="
            width:14px;height:14px;border-radius:999px;
            background:#475569;border:2px solid #FFFFFF;
            box-shadow:0 2px 6px rgba(15,34,26,0.28);
          "></div>
          `
          : `
        <div style="position:relative;width:12px;height:12px;">
          <div style="
            width:12px;height:12px;border-radius:999px;
            background:${isSelected ? "#0F172A" : "#475569"};
            border:2px solid #FFFFFF;
            box-shadow:0 2px 6px rgba(15,34,26,0.28);
          "></div>
          <div style="
            position:absolute;bottom:12px;left:50%;transform:translateX(-50%);
            width:1.5px;height:14px;background:${isSelected ? "#0F172A" : "#475569"};
          "></div>
          <div style="
            position:absolute;bottom:26px;left:50%;transform:translateX(-50%);
            background:${isSelected ? "#0F172A" : "rgba(255,255,255,0.96)"};
            color:${isSelected ? "#FFFFFF" : "#0F172A"};
            border:1px solid rgba(148,163,184,0.85);
            border-radius:999px;padding:3px 10px;white-space:nowrap;
            box-shadow:0 6px 16px -4px rgba(15,34,26,0.22);
            font-size:10.5px;font-weight:600;
          ">
            <span style="font-family:var(--font-jetbrains-mono),monospace;">4012</span>
            <span style="font-weight:500;margin-left:4px;opacity:0.85;">Gundya Bay</span>
          </div>
        </div>
        `,
        () => onSelectRef.current("4012")
      );
    }

    for (const stalePin of existingById.values()) stalePin.el.remove();
    pinsRef.current = nextPins;

    if (mode === "2d") {
      projectPins2D(map);
    } else {
      map.triggerRepaint();
    }
  };

  const syncViewModeVisuals = (
    map: maplibregl.Map,
    geom: CorridorGeometry,
    mode: "3d" | "2d",
    selId: VehicleId,
    opt4109: Option4109Id,
    reconnected4088: boolean,
    isTraceOpen: boolean,
    duration: number
  ) => {
    const is3d = mode === "3d";
    map.setTerrain(
      is3d ? { source: "terrainDem", exaggeration: TERRAIN_EXAGGERATION } : null
    );

    if (map.getLayer("western-ghats-satellite")) {
      map.setLayoutProperty(
        "western-ghats-satellite",
        "visibility",
        is3d ? "visible" : "none"
      );
    }
    if (map.getLayer("bg-sage-mist")) {
      map.setPaintProperty(
        "bg-sage-mist",
        "background-color",
        is3d ? "#CFE4D3" : "#EFECE6"
      );
    }
    if (map.getLayer("contour-minor")) {
      map.setPaintProperty(
        "contour-minor",
        "line-color",
        is3d ? "#EDF5EE" : "#A39B8B"
      );
      map.setPaintProperty(
        "contour-minor",
        "line-opacity",
        is3d ? 0.24 : 0.42
      );
    }
    if (map.getLayer("contour-major")) {
      map.setPaintProperty(
        "contour-major",
        "line-color",
        is3d ? "#F4FAF5" : "#7F7768"
      );
      map.setPaintProperty(
        "contour-major",
        "line-opacity",
        is3d ? 0.42 : 0.6
      );
    }
    if (map.getLayer("contour-labels")) {
      map.setLayoutProperty(
        "contour-labels",
        "visibility",
        is3d ? "none" : "visible"
      );
    }

    if (!is3d && !scaleCtrlRef.current) {
      const ctrl = new maplibregl.ScaleControl({ maxWidth: 112, unit: "metric" });
      map.addControl(ctrl, "top-right");
      scaleCtrlRef.current = ctrl;
    } else if (is3d && scaleCtrlRef.current) {
      map.removeControl(scaleCtrlRef.current);
      scaleCtrlRef.current = null;
    }

    applyCamera(map, geom, mode, selId, isTraceOpen, duration);
    syncProjectedPins(map, geom, selId, opt4109, reconnected4088, mode);
  };

  useEffect(() => {
    let cancelled = false;
    let map: maplibregl.Map | null = null;
    let cleanupCompass: (() => void) | null = null;
    let disposeRenderer: (() => void) | null = null;

    async function init() {
      if (!containerRef.current) return;
      setMapError(null);
      const res = await fetch("/geo/nh75_shiradi_real.json");
      if (!res.ok) {
        throw new Error(`Corridor geometry HTTP ${res.status}`);
      }
      const raw: Nh75CorridorData = await res.json();
      if (cancelled) return;

      const geom = buildActiveClimbGeometry(raw);
      geomRef.current = geom;

      // Compute exact 3D road poses for ALL THREE featured trucks (uniform 3D vehicle language!)
      const initVehicles = vehiclesRef.current;
      const pt4109 = pointAtKm(geom, initVehicles["4109"].corridorKm);
      const pt4088 = pointAtKm(geom, initVehicles["4088"].corridorKm);
      const pt4012 = pointAtKm(geom, initVehicles["4012"].corridorKm);
      const [lon4012, lat4012] = offsetLateral(
        pt4012.lon,
        pt4012.lat,
        pt4012.bearingDeg,
        -18
      );

      const initAvail = availableVehiclesRef.current;
      const initPoses: TruckPose[] = [];
      if (initAvail["4109"] ?? true) {
        initPoses.push({
          id: "4109",
          lon: pt4109.lon,
          lat: pt4109.lat,
          bearingDeg: pt4109.bearingDeg,
          gradePct: 7.8,
          fallbackElevM: pt4109.elevM,
          scaleFactor: 11.5,
        });
      }
      if (initAvail["4088"] ?? true) {
        initPoses.push({
          id: "4088",
          lon: pt4088.lon,
          lat: pt4088.lat,
          bearingDeg: pt4088.bearingDeg,
          gradePct: 6.4,
          fallbackElevM: pt4088.elevM,
          scaleFactor: 11.0,
        });
      }
      if (initAvail["4012"] ?? true) {
        initPoses.push({
          id: "4012",
          lon: lon4012,
          lat: lat4012,
          bearingDeg: pt4012.bearingDeg,
          gradePct: 0.0,
          fallbackElevM: pt4012.elevM,
          scaleFactor: 10.5,
        });
      }
      truckPosesRef.current = initPoses;

      const demSource = getDemSource();
      const contourTileUrl = demSource.contourProtocolUrl({
        thresholds: {
          11: [50, 200],
          12: [50, 200],
          13: [20, 100],
          14: [20, 100],
          15: [20, 100],
        },
        elevationKey: "ele",
        levelKey: "level",
        contourLayer: "contours",
        overzoom: 1,
      });

      const style: maplibregl.StyleSpecification = {
        version: 8,
        name: "Reachline 3D Western Ghats Topo Mist",
        glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
        sources: {
          terrainDem: {
            type: "raster-dem",
            tiles: [demSource.sharedDemProtocolUrl],
            encoding: "terrarium",
            tileSize: 256,
            maxzoom: 15,
          },
          hillshadeDem: {
            type: "raster-dem",
            tiles: [demSource.sharedDemProtocolUrl],
            encoding: "terrarium",
            tileSize: 256,
            maxzoom: 15,
          },
          satelliteImagery: {
            type: "raster",
            tiles: [
              "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
            ],
            tileSize: 256,
            maxzoom: 17,
          },
          contours: {
            type: "vector",
            tiles: [contourTileUrl],
            maxzoom: 15,
          },
          nh75Base: {
            type: "geojson",
            data: lineFeature(geom.extendedCoords),
          },
          "route-solid": { type: "geojson", data: emptyLineFc() },
          "route-conditional": { type: "geojson", data: emptyLineFc() },
          "route-4088-ahead": { type: "geojson", data: emptyLineFc() },
        },
        sky: {
          "sky-color": "#D7E8DF",
          "horizon-color": "#EDF5F0",
          "fog-color": "#DCECE3",
          "sky-horizon-blend": 0.58,
          "horizon-fog-blend": 0.88,
          "fog-ground-blend": 0.32,
        },
        terrain: {
          source: "terrainDem",
          exaggeration: TERRAIN_EXAGGERATION,
        },
        layers: [
          {
            id: "bg-sage-mist",
            type: "background",
            paint: { "background-color": "#CFE4D3" },
          },
          // Lush emerald-sage Western Ghats canopy (never grey cement!)
          {
            id: "western-ghats-satellite",
            type: "raster",
            source: "satelliteImagery",
            layout: { visibility: "visible" },
            paint: {
              "raster-opacity": 0.66,
              "raster-saturation": 0.08,
              "raster-brightness-min": 0.3,
              "raster-brightness-max": 0.94,
              "raster-contrast": -0.08,
              "raster-hue-rotate": 8,
            },
          },
          {
            id: "western-ghats-hillshade",
            type: "hillshade",
            source: "hillshadeDem",
            paint: {
              "hillshade-illumination-direction": 312,
              "hillshade-exaggeration": 0.68,
              "hillshade-highlight-color": "#F3FAF2",
              "hillshade-shadow-color": "#2F543D",
              "hillshade-accent-color": "#6E987A",
            },
          },
          // Subtle Swiss-Alpine elevation contours VISIBLE IN 3D MODE TOO so 542 -> 740 m climb reads immediately!
          {
            id: "contour-minor",
            type: "line",
            source: "contours",
            "source-layer": "contours",
            filter: ["==", ["get", "level"], 0],
            layout: { visibility: "visible" },
            paint: {
              "line-color": "#EDF5EE",
              "line-width": 0.65,
              "line-opacity": 0.24,
            },
          },
          {
            id: "contour-major",
            type: "line",
            source: "contours",
            "source-layer": "contours",
            filter: [">=", ["get", "level"], 1],
            layout: { visibility: "visible" },
            paint: {
              "line-color": "#F4FAF5",
              "line-width": 1.1,
              "line-opacity": 0.42,
            },
          },
          {
            id: "contour-labels",
            type: "symbol",
            source: "contours",
            "source-layer": "contours",
            filter: [">=", ["get", "level"], 1],
            layout: {
              // Hidden in 3D mode (eliminates upside-down 600m/900m collisions with UI chrome!), shown cleanly in 2D Topo!
              visibility: "none",
              "symbol-placement": "line",
              "symbol-spacing": 380,
              "text-field": [
                "concat",
                ["number-format", ["get", "ele"], {}],
                " m",
              ],
              "text-font": ["Noto Sans Regular"],
              "text-size": 9.5,
            },
            paint: {
              "text-color": "#4E493F",
              "text-halo-color": "rgba(239,236,230,0.9)",
              "text-halo-width": 1.6,
            },
          },
          // Sculpted NH-75 Highway Ribbon (deep embankment shadow + dark slate road casing + crisp asphalt + center hairline!)
          {
            id: "nh75-shadow",
            type: "line",
            source: "nh75Base",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": "#162A1F",
              "line-width": 18,
              "line-blur": 5,
              "line-opacity": 0.38,
            },
          },
          {
            id: "nh75-casing",
            type: "line",
            source: "nh75Base",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": "#384E41",
              "line-width": 13.2,
              "line-opacity": 0.92,
            },
          },
          {
            id: "nh75-asphalt",
            type: "line",
            source: "nh75Base",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": "#F7F9F7",
              "line-width": 8.4,
            },
          },
          {
            id: "nh75-centerline",
            type: "line",
            source: "nh75Base",
            layout: { "line-cap": "butt", "line-join": "round" },
            paint: {
              "line-color": "#B6C4BC",
              "line-width": 1.1,
              "line-dasharray": [2.5, 2.5],
            },
          },
          // Conditional Continuation (Lay-by 1 -> Bay 2 after cool + 4088 clear)
          {
            id: "route-conditional-dashed",
            type: "line",
            source: "route-conditional",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": "#0F766E",
              "line-width": 3.8,
              "line-dasharray": [2.2, 2.2],
              "line-opacity": 0.72,
            },
          },
          // Active Authorized Route (4109 -> Lay-by 1) in bold Emerald-Teal
          {
            id: "route-solid-teal",
            type: "line",
            source: "route-solid",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": "#0D9488",
              "line-width": 5.8,
            },
          },
          // Highlighted 4088 Remaining Climb (KM 242.5 -> Sakleshpur Bay)
          {
            id: "route-4088-amber",
            type: "line",
            source: "route-4088-ahead",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": "#D97706",
              "line-width": 4.6,
              "line-dasharray": [2.2, 2.0],
              "line-opacity": 0.9,
            },
          },
        ],
      };

      map = new maplibregl.Map({
        container: containerRef.current,
        style,
        center: [75.6934, 12.8529],
        zoom: 14.48,
        pitch: 56,
        bearing: -34,
        maxPitch: 70,
        attributionControl: false,
        canvasContextAttributes: { antialias: true },
      });

      // Place zoom controls stably at top-right (below REACHLINE pill) so they NEVER jump when Stream Trace opens!
      map.addControl(
        new maplibregl.NavigationControl({
          showCompass: true,
          showZoom: true,
          visualizePitch: true,
        }),
        "top-right"
      );

      const compassBtn = containerRef.current?.querySelector(
        ".maplibregl-ctrl-compass"
      ) as HTMLButtonElement | null;
      if (compassBtn) {
        const compassLabel = "Drag to rotate map, click to reset corridor view";
        compassBtn.title = compassLabel;
        compassBtn.setAttribute("aria-label", compassLabel);
        let downPos: { x: number; y: number } | null = null;
        const onPointerDown = (e: PointerEvent) => {
          downPos = { x: e.clientX, y: e.clientY };
        };
        const onCompassClick = (e: MouseEvent) => {
          const wasClick =
            downPos === null ||
            Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) < 6;
          downPos = null;
          if (!wasClick || !map || !geomRef.current || !mapReadyRef.current) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          applyCamera(
            map,
            geomRef.current,
            viewModeRef.current,
            selectedIdRef.current,
            traceOpenRef.current,
            480
          );
        };
        compassBtn.addEventListener("pointerdown", onPointerDown);
        compassBtn.addEventListener("click", onCompassClick, true);
        cleanupCompass = () => {
          compassBtn.removeEventListener("pointerdown", onPointerDown);
          compassBtn.removeEventListener("click", onCompassClick, true);
        };
      }

      // Three.js Custom Layer: Renders ALL THREE featured corridor trucks uniformly with reachline_truck.glb!
      let threeScene: THREE.Scene | null = null;
      let threeCamera: THREE.Camera | null = null;
      let threeRenderer: THREE.WebGLRenderer | null = null;
      const truckGroups: Partial<Record<VehicleId, THREE.Group>> = {};

      const makeGroundShadowMesh = () => {
        const shadowCanvas = document.createElement("canvas");
        shadowCanvas.width = 128;
        shadowCanvas.height = 256;
        const ctx = shadowCanvas.getContext("2d");
        if (ctx) {
          const grad = ctx.createRadialGradient(64, 128, 12, 64, 128, 60);
          grad.addColorStop(0, "rgba(15, 32, 24, 0.56)");
          grad.addColorStop(0.65, "rgba(15, 32, 24, 0.24)");
          grad.addColorStop(1, "rgba(15, 32, 24, 0)");
          ctx.fillStyle = grad;
          ctx.fillRect(0, 0, 128, 256);
        }
        const tex = new THREE.CanvasTexture(shadowCanvas);
        const mat = new THREE.MeshBasicMaterial({
          map: tex,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 11.4), mat);
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.y = 0.08;
        return mesh;
      };

      const truckLayer: maplibregl.CustomLayerInterface = {
        id: "reachline-3d-trucks",
        type: "custom",
        renderingMode: "3d",
        onAdd(m, gl) {
          threeCamera = new THREE.Camera();
          threeScene = new THREE.Scene();

          const ambient = new THREE.AmbientLight(0xffffff, 1.35);
          threeScene.add(ambient);

          const hemi = new THREE.HemisphereLight(0xffffff, 0x7c9684, 1.85);
          threeScene.add(hemi);

          const sun = new THREE.DirectionalLight(0xfffef8, 1.45);
          sun.position.set(140, 220, 120).normalize();
          threeScene.add(sun);

          const rim = new THREE.DirectionalLight(0xe4f5ee, 0.85);
          rim.position.set(-120, 100, -140).normalize();
          threeScene.add(rim);

          const loader = new GLTFLoader();
          loader.load(
            "/models/reachline_truck.glb",
            (gltf) => {
              if (cancelled || !threeScene) return;
              const ids: VehicleId[] = ["4109", "4088", "4012"];
              for (const id of ids) {
                const cloned = gltf.scene.clone(true);
                cloned.traverse((obj) => {
                  if ((obj as THREE.Mesh).isMesh) {
                    const mesh = obj as THREE.Mesh;
                    const mats = Array.isArray(mesh.material)
                      ? mesh.material.map((mm) => mm.clone())
                      : mesh.material
                        ? [mesh.material.clone()]
                        : [];
                    for (const mat of mats) {
                      mat.side = THREE.DoubleSide;
                      const std = mat as THREE.MeshStandardMaterial;
                      if (std.emissive && /cab|box|white/i.test(mesh.name || mat.name || "")) {
                        std.emissive.setHex(id === "4088" ? 0x3b2c12 : 0x323a36);
                        std.emissiveIntensity = 0.55;
                      }
                      // Subtle status roof/accent tint so 4088 reads warm amber and 4012 reads crisp silver-white!
                      if (
                        id === "4088" &&
                        /status|accent|box/i.test(mesh.name || mat.name || "") &&
                        "color" in mat
                      ) {
                        if (/status|accent/i.test(mesh.name || mat.name || "")) {
                          std.color.setHex(0xd97706);
                        } else {
                          std.color.setHex(0xfef3c7);
                        }
                      } else if (
                        id === "4012" &&
                        /box|cab/i.test(mesh.name || mat.name || "") &&
                        "color" in mat
                      ) {
                        std.color.setHex(0xf1f5f9);
                      }
                    }
                    if (mats.length === 1) mesh.material = mats[0];
                    else if (mats.length > 1) mesh.material = mats;
                  }
                });

                const group = new THREE.Group();
                group.matrixAutoUpdate = false;
                group.add(makeGroundShadowMesh());
                group.add(cloned);
                truckGroups[id] = group;
                threeScene.add(group);
              }
              m.triggerRepaint();
            },
            undefined,
            (err) => console.error("GLB load error:", err)
          );

          threeRenderer = new THREE.WebGLRenderer({
            canvas: m.getCanvas(),
            context: gl,
            antialias: true,
          });
          threeRenderer.autoClear = false;
          threeRenderer.outputColorSpace = THREE.SRGBColorSpace;
          disposeRenderer = () => {
            threeRenderer?.dispose();
            threeRenderer = null;
          };
        },
        render(_gl, options) {
          const mainMatArr = options.defaultProjectionData
            .mainMatrix as number[];

          if (map) {
            if (viewModeRef.current === "3d") {
              projectPins3D(map, mainMatArr);
            } else {
              projectPins2D(map);
            }
          }

          if (
            !threeRenderer ||
            !threeScene ||
            !threeCamera ||
            viewModeRef.current !== "3d"
          ) {
            return;
          }

          const rotX = new THREE.Matrix4().makeRotationAxis(
            new THREE.Vector3(1, 0, 0),
            Math.PI / 2
          );

          const visibleIds = new Set(truckPosesRef.current.map((pose) => pose.id));
          for (const [id, grp] of Object.entries(truckGroups)) {
            if (grp) grp.visible = visibleIds.has(id as VehicleId);
          }

          for (const pose of truckPosesRef.current) {
            const grp = truckGroups[pose.id];
            if (!grp) continue;

            const queriedElev = map?.queryTerrainElevation([pose.lon, pose.lat]);
            const liveElev =
              queriedElev !== null && queriedElev !== undefined
                ? queriedElev
                : pose.fallbackElevM * TERRAIN_EXAGGERATION;
            const mc = maplibregl.MercatorCoordinate.fromLngLat(
              [pose.lon, pose.lat],
              liveElev + 0.6
            );
            const s = mc.meterInMercatorCoordinateUnits() * pose.scaleFactor;

            const rotZ = new THREE.Matrix4().makeRotationAxis(
              new THREE.Vector3(0, 0, 1),
              -(pose.bearingDeg * Math.PI) / 180
            );
            const pitchUp = new THREE.Matrix4().makeRotationAxis(
              new THREE.Vector3(1, 0, 0),
              Math.atan(pose.gradePct / 100) * 1.15
            );

            grp.matrix
              .makeTranslation(mc.x, mc.y, mc.z)
              .scale(new THREE.Vector3(s, -s, s))
              .multiply(rotZ)
              .multiply(rotX)
              .multiply(pitchUp);
            grp.matrixWorldNeedsUpdate = true;
          }

          threeCamera.projectionMatrix = new THREE.Matrix4().fromArray(
            mainMatArr
          );
          threeRenderer.resetState();
          threeRenderer.render(threeScene, threeCamera);
          map?.triggerRepaint();
        },
      };

      mapRef.current = map;

      map.on("style.load", () => {
        if (cancelled || !map) return;
        mapReadyRef.current = true;
        if (!map.getLayer("reachline-3d-trucks")) {
          map.addLayer(truckLayer);
        }
        syncRouteSources(
          map,
          geom,
          selectedIdRef.current,
          selectedOptionRef.current,
          truck4088ReconnectedRef.current
        );
        syncViewModeVisuals(
          map,
          geom,
          viewModeRef.current,
          selectedIdRef.current,
          selectedOptionRef.current,
          truck4088ReconnectedRef.current,
          traceOpenRef.current,
          0
        );
      });

      map.on("error", (ev) => {
        if (!cancelled && !mapReadyRef.current && ev?.error) {
          setMapError(ev.error.message || "Unable to render 3D map");
        }
      });

      map.on("render", () => {
        if (map && viewModeRef.current === "2d") {
          projectPins2D(map);
        }
      });

      let lastMobileBp =
        (containerRef.current.clientWidth || (typeof window !== "undefined" ? window.innerWidth : 1280)) < 768;
      map.on("resize", () => {
        if (cancelled || !map || !geomRef.current || !mapReadyRef.current) return;
        const nextMobileBp =
          (map.getCanvas().clientWidth || (typeof window !== "undefined" ? window.innerWidth : 1280)) < 768;
        if (nextMobileBp !== lastMobileBp) {
          lastMobileBp = nextMobileBp;
          applyCamera(
            map,
            geomRef.current,
            viewModeRef.current,
            selectedIdRef.current,
            traceOpenRef.current,
            0
          );
          syncProjectedPins(
            map,
            geomRef.current,
            selectedIdRef.current,
            selectedOptionRef.current,
            truck4088ReconnectedRef.current,
            viewModeRef.current
          );
        }
      });
    }

    init().catch((err) => {
      if (!cancelled) {
        setMapError(err instanceof Error ? err.message : "Unable to initialize map");
      }
    });

    return () => {
      cancelled = true;
      mapReadyRef.current = false;
      cleanupCompass?.();
      cleanupCompass = null;
      disposeRenderer?.();
      disposeRenderer = null;
      scaleCtrlRef.current = null;
      for (const p of pinsRef.current) p.el.remove();
      pinsRef.current = [];
      if (hoverPinRef.current) {
        hoverPinRef.current.el.remove();
        hoverPinRef.current = null;
      }
      if (map) map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retryNonce]);

  // Toggle smoothly between 3D Western Ghats + contours + 3D trucks and 2D flat Swiss Topo + metric scale
  useEffect(() => {
    const map = mapRef.current;
    const geom = geomRef.current;
    if (!map || !geom || !mapReadyRef.current) return;

    syncViewModeVisuals(
      map,
      geom,
      viewMode,
      selectedId,
      selectedOption4109,
      truck4088Reconnected,
      traceOpen,
      520
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode]);

  useEffect(() => {
    if (cameraResetNonce <= 0) return;
    const map = mapRef.current;
    const geom = geomRef.current;
    if (!map || !geom || !mapReadyRef.current) return;
    applyCamera(map, geom, viewMode, selectedId, traceOpen, 480);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraResetNonce]);

  useEffect(() => {
    const map = mapRef.current;
    const geom = geomRef.current;
    if (!map || !geom || !mapReadyRef.current) return;
    syncRouteSources(
      map,
      geom,
      selectedId,
      selectedOption4109,
      truck4088Reconnected
    );
    syncProjectedPins(
      map,
      geom,
      selectedId,
      selectedOption4109,
      truck4088Reconnected,
      viewMode
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedId,
    selectedOption4109,
    truck4088Reconnected,
    traceOpen,
    breachCorridorKm,
    breachRelKm,
  ]);

  useEffect(() => {
    const map = mapRef.current;
    const geom = geomRef.current;
    if (!map || !geom || !mapReadyRef.current) return;
    applyCamera(map, geom, viewModeRef.current, selectedId, traceOpenRef.current, 480);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  useEffect(() => {
    const map = mapRef.current;
    const geom = geomRef.current;
    if (!map || !geom || !mapReadyRef.current) return;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    if (viewModeRef.current === "2d" || vw < 1024) {
      applyCamera(map, geom, viewModeRef.current, selectedIdRef.current, traceOpen, 380);
    }
  }, [traceOpen]);

  // Live 1 Hz telemetry sync: smoothly move 3D trucks, route ribbons, and temperature pins WITHOUT re-flying the camera!
  useEffect(() => {
    const map = mapRef.current;
    const geom = geomRef.current;
    if (!map || !geom || !mapReadyRef.current) return;

    const pt4109 = pointAtKm(geom, vehicles["4109"].corridorKm);
    const pt4088 = pointAtKm(geom, vehicles["4088"].corridorKm);
    const pt4012 = pointAtKm(geom, vehicles["4012"].corridorKm);
    const [lon4012, lat4012] = offsetLateral(
      pt4012.lon,
      pt4012.lat,
      pt4012.bearingDeg,
      -18
    );
    const nextPoses: TruckPose[] = [];
    if (availableVehicles["4109"] ?? true) {
      nextPoses.push({ id: "4109", lon: pt4109.lon, lat: pt4109.lat, bearingDeg: pt4109.bearingDeg, gradePct: 7.8, fallbackElevM: pt4109.elevM, scaleFactor: 11.5 });
    }
    if (availableVehicles["4088"] ?? true) {
      nextPoses.push({ id: "4088", lon: pt4088.lon, lat: pt4088.lat, bearingDeg: pt4088.bearingDeg, gradePct: 6.4, fallbackElevM: pt4088.elevM, scaleFactor: 11.0 });
    }
    if (availableVehicles["4012"] ?? true) {
      nextPoses.push({ id: "4012", lon: lon4012, lat: lat4012, bearingDeg: pt4012.bearingDeg, gradePct: 0.0, fallbackElevM: pt4012.elevM, scaleFactor: 10.5 });
    }
    truckPosesRef.current = nextPoses;
    syncRouteSources(map, geom, selectedId, selectedOption4109, truck4088Reconnected);
    syncProjectedPins(map, geom, selectedId, selectedOption4109, truck4088Reconnected, viewMode);
    if (viewMode === "2d") projectPins2D(map);
    map.triggerRepaint();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vehicles, availableVehicles]);

  // Hover scrubber indicator on NH-75 synced from ThermalChart
  useEffect(() => {
    const map = mapRef.current;
    const geom = geomRef.current;
    const overlay = overlayRef.current;
    if (!map || !geom || !overlay || !mapReadyRef.current) return;

    if (hoveredKm === null || selectedId !== "4109") {
      if (hoverPinRef.current) {
        hoverPinRef.current.el.remove();
        hoverPinRef.current = null;
      }
      return;
    }

    const pt = pointAtKm(geom, vehicles["4109"].corridorKm + hoveredKm);
    if (!hoverPinRef.current) {
      const html = `<div style="width:13px;height:13px;border-radius:999px;background:#FFFFFF;border:3px solid #0D9488;box-shadow:0 0 0 4px rgba(13,148,136,0.25);"></div>`;
      const el = document.createElement("div");
      el.setAttribute("data-hover-pin", "true");
      el.style.position = "absolute";
      el.style.top = "0";
      el.style.left = "0";
      el.style.pointerEvents = "none";
      el.style.opacity = "0";
      el.innerHTML = html;
      overlay.appendChild(el);
      hoverPinRef.current = {
        id: "hover-scrubber",
        lon: pt.lon,
        lat: pt.lat,
        fallbackElevM: pt.elevM,
        extraElevM: 3,
        el,
        lastHtml: html,
      };
    } else {
      hoverPinRef.current.lon = pt.lon;
      hoverPinRef.current.lat = pt.lat;
      hoverPinRef.current.fallbackElevM = pt.elevM;
    }
    if (viewMode === "2d") {
      projectPins2D(map);
    } else {
      map.triggerRepaint();
    }
  }, [hoveredKm, selectedId, vehicles, viewMode]);

  return (
    <div
      className="reachline-map-shell relative w-full h-full bg-[#CFE4D3]"
      data-trace-open={traceOpen ? "true" : "false"}
    >
      <div ref={containerRef} className="w-full h-full" />

      {mapError && (
        <div
          role="alert"
          className="absolute inset-0 z-15 flex items-center justify-center bg-[#CFE4D3]/92 backdrop-blur-sm p-6"
        >
          <div className="max-w-sm rounded-[14px] bg-[#FFFFFF] border border-[#CBD5E1] px-4 py-3 text-center shadow-[0_10px_28px_rgba(15,23,42,0.14)]">
            <div className="text-[13px] font-semibold text-[#0F172A]">
              Corridor map unavailable
            </div>
            <p className="mt-1 text-[11.5px] text-[#475569]">{mapError}</p>
            <button
              type="button"
              onClick={() => setRetryNonce((n) => n + 1)}
              className="mt-2.5 h-[30px] px-3.5 rounded-full bg-[#0F172A] hover:bg-[#1E293B] text-[#FFFFFF] text-[11.5px] font-medium cursor-pointer"
            >
              Retry map
            </button>
          </div>
        </div>
      )}

      {/* Pixel-exact 3D/2D projected overlay pins locked to the WebGL clip matrix */}
      <div
        ref={overlayRef}
        className="pointer-events-none absolute inset-0 overflow-hidden z-10"
      />

      {/* Clickable bottom attribution crediting OpenStreetMap ODbL */}
      <div
        data-map-attribution="true"
        className="pointer-events-auto absolute bottom-[2px] inset-x-0 text-center lg:inset-x-auto lg:bottom-[5px] lg:right-[20px] lg:text-right z-10 text-[8.5px] lg:text-[9.5px] font-medium text-[#2F4739]/85 drop-shadow-[0_1px_1px_rgba(255,255,255,0.7)]"
      >
        Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community ·{" "}
        <a
          href="https://www.openstreetmap.org/copyright"
          target="_blank"
          rel="noopener noreferrer"
          className="underline hover:text-[#0F172A]"
        >
          © OpenStreetMap contributors (ODbL)
        </a>{" "}
        · Mapzen Terrain Tiles (AWS Open Data)
      </div>
    </div>
  );
}
