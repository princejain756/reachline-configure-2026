"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, Lock } from "lucide-react";

interface HoldApproveButtonProps {
  label: string;
  sentLabel: string;
  sentStatusBadge?: string;
  sent: boolean;
  disabled?: boolean;
  disabledBadge?: string;
  onComplete: () => void;
  holdMs?: number;
  holdKey?: string;
}

export function HoldApproveButton({
  label,
  sentLabel,
  sentStatusBadge = "Sim ACK pending",
  sent,
  disabled = false,
  disabledBadge = "Unavailable",
  onComplete,
  holdMs = 800,
  holdKey,
}: HoldApproveButtonProps) {
  const [progress, setProgress] = useState(0);
  const rafRef = useRef<number | null>(null);
  const startRef = useRef<number | null>(null);
  const completedRef = useRef(false);
  const disabledRef = useRef(disabled);
  const onCompleteRef = useRef(onComplete);
  disabledRef.current = disabled;
  onCompleteRef.current = onComplete;

  const stopHold = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    startRef.current = null;
    if (!completedRef.current) {
      setProgress(0);
    }
  }, []);

  const startHold = useCallback(() => {
    if (sent || disabled) return;
    completedRef.current = false;
    startRef.current = performance.now();

    const tick = (now: number) => {
      if (startRef.current === null || disabledRef.current) {
        stopHold();
        return;
      }
      const pct = Math.min(1, (now - startRef.current) / holdMs);
      setProgress(pct);
      if (pct >= 1) {
        completedRef.current = true;
        rafRef.current = null;
        startRef.current = null;
        onCompleteRef.current();
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [holdMs, sent, disabled, stopHold]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  useEffect(() => {
    stopHold();
    if (!sent) {
      completedRef.current = false;
      setProgress(0);
    }
  }, [sent, disabled, holdKey, stopHold]);

  if (sent) {
    return (
      <div className="h-[40px] w-full rounded-full bg-[#0D9488] text-[#FFFFFF] px-4 flex items-center justify-between text-[12.5px] font-medium select-none">
        <span className="inline-flex items-center gap-2">
          <Check className="w-3.5 h-3.5" strokeWidth={2.2} />
          <span>{sentLabel}</span>
        </span>
        <span className="font-mono-tech text-[10.5px] text-[#CCFBF1] tracking-tight">
          {sentStatusBadge}
        </span>
      </div>
    );
  }

  if (disabled) {
    return (
      <div
        aria-disabled="true"
        className="h-[40px] w-full rounded-full bg-[#E2E8F0] text-[#64748B] px-4 flex items-center justify-between text-[12.5px] font-medium select-none cursor-not-allowed border border-[#CBD5E1]"
      >
        <span className="inline-flex items-center gap-2 truncate">
          <Lock className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />
          <span className="truncate">{label}</span>
        </span>
        <span className="shrink-0 ml-2 h-[22px] px-2 rounded-full bg-[#F1F5F9] border border-[#CBD5E1] font-mono-tech text-[10px] text-[#475569] inline-flex items-center">
          {disabledBadge}
        </span>
      </div>
    );
  }

  return (
    <button
      type="button"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        startHold();
      }}
      onPointerUp={stopHold}
      onPointerLeave={stopHold}
      onPointerCancel={stopHold}
      onBlur={stopHold}
      onKeyDown={(e) => {
        if ((e.key === " " || e.key === "Enter") && !e.repeat) {
          e.preventDefault();
          startHold();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          stopHold();
        }
      }}
      className="relative h-[40px] w-full rounded-full bg-[#0F172A] hover:bg-[#1E293B] active:bg-[#090E1A] text-[#FFFFFF] px-4 overflow-hidden flex items-center justify-between transition-colors select-none cursor-pointer shadow-[0_6px_16px_-4px_rgba(15,23,42,0.34)]"
    >
      <span
        className="absolute inset-y-0 left-0 bg-[#0D9488] opacity-90 pointer-events-none"
        style={{ width: `${Math.round(progress * 100)}%` }}
        aria-hidden
      />

      <span className="relative z-10 text-[13px] font-medium tracking-[-0.01em] truncate">
        {label}
      </span>

      <span className="relative z-10 shrink-0 ml-2 h-[22px] px-2 rounded-full bg-[#1E293B] border border-[#334155] font-mono-tech text-[10px] text-[#E2E8F0] inline-flex items-center">
        Hold 0.8s
      </span>
    </button>
  );
}
