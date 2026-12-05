import { useCallback, useEffect, useRef, useState } from "react";
import type { Fix } from "../../domain/geofence";
import type { Language } from "../../domain/contracts";
import { type BackgroundResult, startBackgroundGuidance, stopBackgroundGuidance } from "./background";
import {
  disableEyesFree,
  enableEyesFree,
  type EyesFreeTarget,
  handleEyesFreeFix,
  setEyesFreeStops,
  setEyesFreeSuspended,
  setEyesFreeTargets,
} from "./engine";
import { useExploreMode } from "../preferences/LanguageSettings";

export type EyesFree = {
  readonly error: string | null;
  readonly enabled: boolean;
  /** Status lokasi latar belakang; null = mode mati. */
  readonly background: BackgroundResult | null;
};

export function useEyesFree(
  { visitId, stops, targets, fix, language }: {
    readonly language: Language;
    readonly visitId: string | null;
    /** Semua POI yang dibuka (audio saat tiba). */
    readonly stops: readonly EyesFreeTarget[];
    readonly targets: readonly EyesFreeTarget[];
    readonly fix: Fix | null;
  },
): EyesFree {
  const { mode } = useExploreMode();
  const [enabled, setEnabled] = useState<boolean>(false);
  const [background, setBackground] = useState<BackgroundResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activation = useRef<number>(0);
  const requested = useRef<boolean>(false);

  const turnOn = useCallback(async (): Promise<void> => {
    const request: number = activation.current + 1;
    activation.current = request;
    requested.current = true;
    await enableEyesFree();
    if (activation.current !== request) return;
    const result: BackgroundResult = await startBackgroundGuidance(language);
    if (activation.current !== request) {
      if (!requested.current) await stopBackgroundGuidance();
      return;
    }
    setEnabled(true);
    setBackground(result);
  }, [language]);

  const turnOff = useCallback((): void => {
    activation.current += 1;
    requested.current = false;
    setEnabled(false);
    setBackground(null);
    disableEyesFree();
    void stopBackgroundGuidance();
  }, []);

  useEffect((): (() => void) => {
    let active: boolean = true;
    setError(null);
    if (visitId !== null && mode === "tanpa-layar") {
      void turnOn().catch((cause: unknown): void => {
        if (!active) return;
        turnOff();
        console.error("gea_explore_mode_enable_failed", { visitId, error: cause instanceof Error ? cause.message : String(cause) });
        setError("Mode jelajah belum dapat diaktifkan.");
      });
    }
    return (): void => { active = false; turnOff(); };
  }, [visitId, mode, turnOn, turnOff]);

  // Hook ini hidup selama peta tampil; saat cerita/quest dibuka audio otomatis ditahan.
  useEffect((): (() => void) => {
    setEyesFreeSuspended(false);
    return (): void => setEyesFreeSuspended(true);
  }, []);
  useEffect((): void => setEyesFreeStops(stops), [stops]);
  useEffect((): void => setEyesFreeTargets(targets), [targets]);
  useEffect((): void => {
    if (enabled && fix !== null) handleEyesFreeFix(fix);
  }, [enabled, fix]);

  return { enabled, error, background };
}
