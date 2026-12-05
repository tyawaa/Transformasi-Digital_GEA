// PB16: mode tanpa layar. Sengaja di luar React supaya tetap jalan dari task lokasi latar
// belakang saat layar terkunci (background.ts) maupun dari GPS biasa saat app terbuka.
// Tidak memakai suara buatan: saat tiba diputar rekaman kelompok, petunjuk jarak lewat getaran.
import { type AudioPlayer, type AudioStatus, createAudioPlayer, setAudioModeAsync } from "expo-audio";
import { Vibration } from "react-native";
import { ARRIVAL_VIBRATION, type Guidance, GUIDANCE_VIBRATION, shouldAnnounce } from "../../domain/eyesFree";
import { distanceMeters, type Fix, ACCURACY_LIMIT_METERS } from "../../domain/geofence";
import { claimAudio, releaseAudio } from "../../services/audioFocus";

export type EyesFreeTarget = {
  readonly code: string;
  readonly name: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly radiusMeters: number;
  /** Rekaman cerita kelompok (data/poiAudio.ts); undefined = cukup getar. */
  readonly recording?: number | undefined;
};

let enabled = false;
/** true saat peta tidak tampil (cerita/quest dibuka): audio otomatis ditahan. */
let suspended = false;
let visit: string | null = null;
const AUDIO_ID: unique symbol = Symbol("eyes-free");
let targets: readonly EyesFreeTarget[] = [];
let stops: readonly EyesFreeTarget[] = [];
let arrived: ReadonlySet<string> = new Set();
let heard: ReadonlySet<string> = new Set();
let lastArrival: string | null = null;
let lastGuidance: Guidance | null = null;
type Playback = {
  readonly code: string;
  readonly player: AudioPlayer;
  readonly listener: ReturnType<AudioPlayer["addListener"]>;
};
let playback: Playback | null = null;

export function stopEyesFreeNarration(): void {
  const current: Playback | null = playback;
  playback = null;
  current?.listener.remove();
  current?.player.remove();
  releaseAudio(AUDIO_ID);
}

function narrate(visitId: string, code: string, recording: number): void {
  stopEyesFreeNarration();
  const player: AudioPlayer = createAudioPlayer(recording);
  let started: boolean = false;
  const listener = player.addListener("playbackStatusUpdate", (status: AudioStatus): void => {
    if (playback?.player !== player) return;
    if (status.playing && !started) {
      started = true;
      console.info("gea_eyesfree_audio_started", { poiCode: code });
    }
    if (!status.didJustFinish) return;
    if (started) {
      markEyesFreeHeard(visitId, code);
      console.info("gea_eyesfree_audio_completed", { poiCode: code });
    }
    stopEyesFreeNarration();
  });
  playback = { code, player, listener };
  claimAudio(AUDIO_ID, stopEyesFreeNarration);
  player.play();
}

export async function enableEyesFree(): Promise<void> {
  enabled = true;
  lastGuidance = null;
  await setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: "duckOthers" })
    .catch((cause: unknown): void => console.warn("gea_eyesfree_audio_mode_failed", cause));
}

export function disableEyesFree(): void {
  enabled = false;
  stopEyesFreeNarration();
  lastArrival = null;
  lastGuidance = null;
}

/** Urutan tujuan untuk getar petunjuk jarak (rute yang belum selesai, atau tujuan pilihan di depan). */
export function setEyesFreeTargets(next: readonly EyesFreeTarget[]): void {
  targets = next;
}

/** Semua POI yang dibuka: rekaman diputar saat tiba di POI mana pun, bukan hanya tujuan rute. */
export function setEyesFreeStops(next: readonly EyesFreeTarget[]): void {
  stops = next;
}

/** Kunjungan baru: semua POI bisa diumumkan lagi. Kembali ke peta di kunjungan yang sama tidak mengulang. */
export function resetEyesFreeVisit(visitId: string | null): void {
  if (visitId === visit) return;
  stopEyesFreeNarration();
  visit = visitId;
  arrived = new Set();
  heard = new Set();
  lastArrival = null;
  lastGuidance = null;
}

/** Hanya pemutaran yang selesai dihitung sebagai cerita yang sudah didengar. */
export function markEyesFreeHeard(visitId: string, poiCode: string): void {
  if (visit === visitId && !heard.has(poiCode)) heard = new Set([...heard, poiCode]);
}

/** Cerita atau quest dibuka: audio otomatis dihentikan dan ditahan sampai kembali ke peta. */
export function setEyesFreeSuspended(value: boolean): void {
  suspended = value;
  if (value) {
    lastArrival = null;
    stopEyesFreeNarration();
  }
}

export function handleEyesFreeFix(fix: Fix, nowMs: number = Date.now()): void {
  if (visit === null || !enabled || suspended || !Number.isFinite(fix.accuracyMeters) || fix.accuracyMeters > ACCURACY_LIMIT_METERS) return;
  // Hanya POI terdekat yang dihitung saat radius saling tumpang tindih.
  const nearest: EyesFreeTarget | undefined = [...stops, ...targets]
    .filter((target: EyesFreeTarget): boolean => distanceMeters(fix, target) <= target.radiusMeters)
    .sort((a: EyesFreeTarget, b: EyesFreeTarget): number => distanceMeters(fix, a) - distanceMeters(fix, b))[0];
  if (nearest !== undefined) {
    if (lastArrival === nearest.code) return;
    lastArrival = nearest.code;
    lastGuidance = null;
    if (!arrived.has(nearest.code)) {
      arrived = new Set([...arrived, nearest.code]);
      Vibration.vibrate([...ARRIVAL_VIBRATION]);
    }
    if (nearest.recording !== undefined && !heard.has(nearest.code) && playback?.code !== nearest.code) {
      narrate(visit, nearest.code, nearest.recording);
    }
    return;
  }
  lastArrival = null;
  const next: EyesFreeTarget | undefined = targets.find((target: EyesFreeTarget): boolean => !arrived.has(target.code) && !heard.has(target.code));
  if (next === undefined) return;
  const guidance: Guidance = { code: next.code, meters: distanceMeters(fix, next), atMs: nowMs };
  if (!shouldAnnounce(lastGuidance, guidance)) return;
  // Rekaman yang sedang diputar tidak diganggu getaran petunjuk.
  if (playback?.player.playing === true) return;
  lastGuidance = guidance;
  Vibration.vibrate([...GUIDANCE_VIBRATION]);
}
