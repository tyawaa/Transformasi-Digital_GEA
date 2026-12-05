import type { Fix } from "../domain/geofence.ts";

export const LOCATION_MAX_AGE_MS: number = 5000;
export const LOCATION_WAIT_MS: number = 15000;

export type LocationSample = {
  readonly fix: Fix;
  readonly timestampMs: number;
  readonly source: "device" | "simulation";
};

export type LocationFailureCode =
  | "LOCATION_TIMEOUT"
  | "LOCATION_PERMISSION_DENIED"
  | "LOCATION_PERMISSION_BLOCKED"
  | "LOCATION_UNAVAILABLE"
  | "LOCATION_ACCURACY_UNAVAILABLE"
  | "LOCATION_STOPPED";

export class LocationFeedError extends Error {
  readonly code: LocationFailureCode;

  constructor(code: LocationFailureCode, message: string) {
    super(message);
    this.name = "LocationFeedError";
    this.code = code;
  }
}

export type LocationFeed = {
  readonly current: () => Fix | null;
  readonly publish: (sample: LocationSample) => void;
  readonly fail: (cause: Error) => void;
  readonly restart: () => void;
  readonly reset: () => void;
  readonly read: (signal: AbortSignal) => Promise<Fix>;
};

type LocationDelivery =
  | { readonly fix: Fix; readonly error: null }
  | { readonly fix: null; readonly error: Error };
type LocationListener = (delivery: LocationDelivery) => void;

/** Satu aliran GPS per kunjungan; peta dan verifikasi berbagi bacaan berusia maksimal 5 detik. */
export function createLocationFeed(): LocationFeed {
  let latest: LocationSample | null = null;
  let failure: Error | null = null;
  const listeners: Set<LocationListener> = new Set();

  function current(): Fix | null {
    if (latest === null || failure !== null) return null;
    const ageMs: number = Date.now() - latest.timestampMs;
    return latest.source === "simulation" || (Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= LOCATION_MAX_AGE_MS)
      ? latest.fix : null;
  }

  function fail(cause: Error): void {
    latest = null;
    failure = cause;
    for (const listener of [...listeners]) listener({ fix: null, error: cause });
  }

  function publish(sample: LocationSample): void {
    if (!Number.isFinite(sample.fix.accuracyMeters)) {
      fail(new LocationFeedError("LOCATION_ACCURACY_UNAVAILABLE", "Akurasi lokasi belum tersedia. Periksa lokasi lagi atau gunakan QR koleksi."));
      return;
    }
    latest = sample;
    failure = null;
    const fix: Fix | null = current();
    if (fix !== null) for (const listener of [...listeners]) listener({ fix, error: null });
  }

  function restart(): void {
    failure = null;
  }

  function reset(): void {
    fail(new LocationFeedError("LOCATION_STOPPED", "Pemantauan lokasi kunjungan dihentikan."));
    failure = null;
  }

  function read(signal: AbortSignal): Promise<Fix> {
    if (signal.aborted) return Promise.reject(signal.reason);
    const fix: Fix | null = current();
    if (fix !== null) return Promise.resolve(fix);
    if (failure !== null) return Promise.reject(failure);
    return new Promise<Fix>((resolve, reject): void => {
      const timer: ReturnType<typeof setTimeout> = setTimeout((): void => {
        deliver({ fix: null, error: new LocationFeedError("LOCATION_TIMEOUT", "Posisi belum diterima dalam 15 detik. Periksa layanan lokasi lalu coba lagi, atau gunakan QR koleksi.") });
      }, LOCATION_WAIT_MS);
      function deliver(delivery: LocationDelivery): void {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        listeners.delete(deliver);
        if (delivery.error !== null) reject(delivery.error);
        else resolve(delivery.fix);
      }
      function abort(): void {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        listeners.delete(deliver);
        reject(signal.reason);
      }
      listeners.add(deliver);
      signal.addEventListener("abort", abort, { once: true });
    });
  }

  return { current, publish, fail, restart, reset, read };
}
