// E10 / PB06: pantau GPS selama kunjungan aktif dan munculkan kartu saat pengunjung masuk radius.
// - Bacaan ±1 detik, jadi kartu muncul ≤3 detik setelah masuk radius.
// - Tidak berulang selama tetap di dalam; keluar lalu masuk lagi memicu lagi (src/domain/geofence.ts).
// - Kartu yang ditutup tidak muncul lagi di kunjungan yang sama (disimpan per id_sesi).
// - Hanya berjalan bila izin lokasi SUDAH diberikan; hook ini tidak memunculkan dialog izin.
// - Mode uji: simulate() menggantikan GPS asli dengan posisi buatan (untuk uji di web/laptop).
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { type Checkpoint, distanceMeters, type Fix, nearestInside, stepGeofence } from "../domain/geofence";
import { prepareVisitorLocation, type LocationIssue } from "../services/location";
import { createLocationFeed, type LocationFailureCode, type LocationFeed, LocationFeedError, type LocationSample, LOCATION_MAX_AGE_MS, LOCATION_WAIT_MS } from "../services/locationFeed";

export type GeofenceStatus = "off" | "watching" | "no_permission" | "permission_blocked" | "error" | "simulated";

export type GeofenceState = {
  readonly status: GeofenceStatus;
  readonly error: string | null;
  readonly refresh: () => Promise<void>;
  /** Bacaan yang sama dengan peta; menunggu aliran GPS bila posisi terakhir sudah kedaluwarsa. */
  readonly readFix: (signal: AbortSignal) => Promise<Fix>;
  /** Checkpoint terdekat yang sedang dimasuki (ruang aktif). */
  readonly active: Checkpoint | null;
  readonly currentFix: Fix | null;
  /** Akurasi terakhir lebih buruk dari 20 m: tampilkan banner "GPS lemah". */
  readonly weak: boolean;
  /** Checkpoint yang kartunya sedang ditampilkan (belum ditutup). */
  readonly card: string | null;
  readonly dismiss: (id: string) => void;
  /** null = kembali ke GPS asli. */
  readonly simulate: (fix: Fix | null) => void;
  /** Bacaan GPS terakhir (asli atau Mode uji), untuk titik "Kamu" di peta. */
  readonly fix: Fix | null;
};

const storageKey = (visitId: string): string => `gea.geofence.dismissed.v1:${visitId}`;

export function useGeofence(
  { visitId, checkpoints, onEnter }: {
    /** null = belum ada kunjungan; pemantauan mati. */
    readonly visitId: string | null;
    readonly checkpoints: readonly Checkpoint[];
    /** Dipanggil untuk setiap checkpoint yang baru dimasuki (mis. zona untuk intro sayap). */
    readonly onEnter?: (id: string) => void;
  },
): GeofenceState {
  const [status, setStatus] = useState<GeofenceStatus>("off");
  const [error, setError] = useState<string | null>(null);
  const [watchRevision, setWatchRevision] = useState<number>(0);
  const [active, setActive] = useState<Checkpoint | null>(null);
  const [currentFix, setCurrentFix] = useState<Fix | null>(null);
  const [weak, setWeak] = useState(false);
  const [card, setCard] = useState<string | null>(null);
  const [simulated, setSimulated] = useState<Fix | null>(null);
  const [feed] = useState<LocationFeed>(createLocationFeed);
  const requestedWatch = useRef<boolean>(false);

  const inside = useRef<readonly string[]>([]);
  const dismissed = useRef<ReadonlySet<string>>(new Set());
  const checkpointsRef = useRef(checkpoints);
  checkpointsRef.current = checkpoints;
  const onEnterRef = useRef(onEnter);
  onEnterRef.current = onEnter;

  const reset = (): void => {
    feed.reset();
    inside.current = [];
    setActive(null);
    setCurrentFix(null);
    setWeak(false);
    setCard(null);
    setError(null);
  };

  // Daftar kartu yang sudah ditutup, per kunjungan.
  useEffect((): void => {
    dismissed.current = new Set();
    reset();
    if (visitId === null) return;
    AsyncStorage.getItem(storageKey(visitId)).then(
      (raw: string | null): void => {
        if (raw === null) return;
        try {
          const ids: unknown = JSON.parse(raw);
          if (Array.isArray(ids)) dismissed.current = new Set(ids.filter((id): id is string => typeof id === "string"));
        } catch {
          // Data rusak: anggap belum ada kartu yang ditutup.
        }
      },
      (): void => undefined,
    );
  }, [visitId]);

  const evaluateFix = useCallback((fix: Fix): void => {
    const step = stepGeofence(inside.current, fix, checkpointsRef.current);
    setWeak(step.weak);
    if (step.weak) return;
    inside.current = step.inside;
    setActive(nearestInside(step.inside, fix, checkpointsRef.current));
    // Beberapa checkpoint bisa dimasuki sekaligus: kartu untuk yang paling dekat.
    let nearest: { id: string; distance: number } | null = null;
    for (const event of step.events) {
      if (event.type === "enter") {
        onEnterRef.current?.(event.id);
        const checkpoint = checkpointsRef.current.find((c: Checkpoint): boolean => c.id === event.id);
        if (checkpoint === undefined || dismissed.current.has(event.id)) continue;
        const distance: number = distanceMeters(fix, checkpoint);
        if (nearest === null || distance < nearest.distance) nearest = { id: event.id, distance };
      } else {
        setCard((current: string | null): string | null => (current === event.id ? null : current));
      }
    }
    if (nearest !== null) setCard(nearest.id);
  }, []);

  const handleSample = useCallback((sample: LocationSample): void => {
    feed.publish(sample);
    setCurrentFix(sample.fix);
    evaluateFix(sample.fix);
  }, [feed, evaluateFix]);

  useEffect((): void => {
    if (visitId !== null && currentFix !== null) evaluateFix(currentFix);
    // Evaluasi ulang posisi terakhir saat data checkpoint selesai dimuat.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkpoints, visitId, evaluateFix]);

  useEffect((): (() => void) => (): void => feed.reset(), [feed, visitId]);

  useEffect((): (() => void) | undefined => {
    if (visitId === null || status !== "permission_blocked" || Platform.OS === "web") return undefined;
    const subscription = AppState.addEventListener("change", (state): void => {
      if (state === "active") setWatchRevision((revision: number): number => revision + 1);
    });
    return (): void => subscription.remove();
  }, [status, visitId]);

  // GPS asli (dimatikan saat simulasi aktif).
  useEffect((): (() => void) | undefined => {
    if (visitId === null || simulated !== null) return undefined;
    let cancelled = false;
    let subscription: Location.LocationSubscription | null = null;
    let browserWatchId: number | null = null;
    function failWatch(cause: Error): void {
      if (cancelled) return;
      console.warn("gea_gps_watch_failed", {
        message: cause.message, visitId,
        code: cause instanceof LocationFeedError ? cause.code : cause.name,
      });
      feed.fail(cause);
      setCurrentFix(null);
      setActive(null);
      setCard(null);
      setError(cause.message);
      const code: string = cause instanceof LocationFeedError ? cause.code : cause.name;
      setStatus(code === "LOCATION_PERMISSION_BLOCKED" ? "permission_blocked" : code === "LOCATION_PERMISSION_DENIED" ? "no_permission" : "error");
    }
    (async (): Promise<void> => {
      try {
        setError(null);
        const interactive: boolean = requestedWatch.current;
        requestedWatch.current = false;
        if (interactive) {
          const issue: LocationIssue | null = await prepareVisitorLocation((): void => undefined);
          if (cancelled) return;
          if (issue !== null) {
            failWatch(new LocationFeedError(
              issue === "permission_blocked" ? "LOCATION_PERMISSION_BLOCKED"
                : issue === "permission_denied" ? "LOCATION_PERMISSION_DENIED" : "LOCATION_UNAVAILABLE",
              issue === "permission_blocked" ? "Izinkan lokasi di pengaturan aplikasi, lalu kembali ke GEA."
                : `Lokasi belum dapat dipantau (${issue}). Periksa izin dan layanan lokasi, lalu coba lagi.`,
            ));
            return;
          }
        } else {
          const permission: Location.LocationPermissionResponse = await Location.getForegroundPermissionsAsync();
          if (cancelled) return;
          if (!permission.granted) {
            failWatch(permission.canAskAgain || Platform.OS === "web"
              ? new LocationFeedError("LOCATION_PERMISSION_DENIED", "Izin lokasi belum diberikan. Tekan Periksa lokasi lagi untuk mengaktifkannya.")
              : new LocationFeedError("LOCATION_PERMISSION_BLOCKED", "Izinkan lokasi di pengaturan aplikasi, lalu kembali ke GEA."));
            return;
          }
        }
        if (Platform.OS === "web") {
          if (!window.isSecureContext || !("geolocation" in navigator)) {
            failWatch(new LocationFeedError("LOCATION_UNAVAILABLE", "Lokasi browser tidak tersedia. Buka aplikasi melalui HTTPS dan periksa izin lokasi."));
            return;
          }
          // ExpoLocation.web mengabaikan callback error watchPosition; gunakan API browser langsung.
          browserWatchId = navigator.geolocation.watchPosition(
            (position: GeolocationPosition): void => {
              if (cancelled) return;
              setError(null);
              setStatus("watching");
              handleSample({
                fix: { latitude: position.coords.latitude, longitude: position.coords.longitude, accuracyMeters: position.coords.accuracy },
                timestampMs: position.timestamp,
                source: "device",
              });
            },
            (cause: GeolocationPositionError): void => {
              const code: LocationFailureCode = cause.code === 1 ? "LOCATION_PERMISSION_DENIED" : cause.code === 3 ? "LOCATION_TIMEOUT" : "LOCATION_UNAVAILABLE";
              failWatch(new LocationFeedError(code, `Pemantauan lokasi browser gagal (kode ${cause.code}): ${cause.message || code}. Periksa lokasi lagi atau gunakan QR koleksi.`));
            },
            { enableHighAccuracy: true, maximumAge: LOCATION_MAX_AGE_MS, timeout: LOCATION_WAIT_MS },
          );
          setStatus("watching");
          return;
        }
        const watchOptions: Location.LocationOptions & PositionOptions = {
          accuracy: Location.Accuracy.High, timeInterval: 1000, distanceInterval: 0,
          enableHighAccuracy: true, maximumAge: 0, timeout: 15000,
        };
        subscription = await Location.watchPositionAsync(
          watchOptions,
          (position: Location.LocationObject): void => {
            if (cancelled) return;
            setError(null);
            setStatus("watching");
            handleSample({
              fix: {
                latitude: position.coords.latitude,
                longitude: position.coords.longitude,
                accuracyMeters: position.coords.accuracy ?? Number.POSITIVE_INFINITY,
              },
              timestampMs: position.timestamp,
              source: "device",
            });
          },
          (message: string): void => failWatch(new LocationFeedError("LOCATION_UNAVAILABLE", message)),
        );
        if (cancelled) subscription.remove();
        else setStatus("watching");
      } catch (cause: unknown) {
        failWatch(cause instanceof Error ? cause : new Error(String(cause)));
      }
    })();
    return (): void => {
      cancelled = true;
      subscription?.remove();
      if (browserWatchId !== null) navigator.geolocation.clearWatch(browserWatchId);
      setStatus("off");
    };
  }, [visitId, simulated, handleSample, watchRevision, feed]);

  const readFix = useCallback((signal: AbortSignal): Promise<Fix> => {
    if (signal.aborted) return Promise.reject(signal.reason);
    if (visitId === null) return Promise.reject(new LocationFeedError("LOCATION_STOPPED", "Mulai kunjungan sebelum memeriksa lokasi koleksi."));
    if (feed.current() === null) {
      feed.restart();
      requestedWatch.current = true;
      setWatchRevision((revision: number): number => revision + 1);
    }
    return feed.read(signal);
  }, [feed, visitId]);

  async function refresh(): Promise<void> {
    setSimulated(null);
    reset();
    await readFix(new AbortController().signal);
  }

  // Posisi buatan dari Mode uji.
  useEffect((): void => {
    if (simulated === null || visitId === null) return;
    setError(null);
    setStatus("simulated");
    handleSample({ fix: simulated, timestampMs: Date.now(), source: "simulation" });
  }, [simulated, visitId, handleSample]);

  const dismiss = useCallback((id: string): void => {
    const next = new Set(dismissed.current);
    next.add(id);
    dismissed.current = next;
    setCard((current: string | null): string | null => (current === id ? null : current));
    if (visitId !== null) {
      AsyncStorage.setItem(storageKey(visitId), JSON.stringify([...next])).catch((): void => undefined);
    }
  }, [visitId]);

  const simulate = useCallback((fix: Fix | null): void => {
    if (fix === null) reset();
    setSimulated(fix);
  }, []);

  return { status, error, refresh, readFix, active, currentFix, weak, card, dismiss, simulate, fix: currentFix };
}
