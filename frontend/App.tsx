import { randomUUID } from "expo-crypto";
import { StatusBar } from "expo-status-bar";
import { type ReactElement, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Linking, Platform, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { colors } from "./src/design/tokens";
import { GeaFontsProvider, GeaText } from "./src/design/typography";
import type { PoiSummary, Visit } from "./src/domain/contracts";
import { preferencesSchema } from "./src/domain/contracts";
import { museumAccessAt } from "./src/domain/museumHours";
import { availableBadges, type BadgeContext, type BadgeDef, badgeBonus, badgeProgress, type BadgeId, badges as badgeDefs, earnedBadges, poiStatus, type PoiRef, totalPoints } from "./src/domain/points";
import { devicePhotoPoints, localActivityPoints, type PoiProgress } from "./src/features/stories/progress";
import { useQuestDays } from "./src/features/progress/useQuestDays";
import { LanguageSettingsProvider, SettingsControl, useLanguage } from "./src/features/preferences/LanguageSettings";
import { questKind, questPlan } from "./src/features/stories/questPlan";
import {
  activePois,
  museumPoiById,
  museumPois,
  type ZoneInfo,
  zones,
} from "./src/data/museum";
import { type MapPoi, MapScreen } from "./src/features/map/MapScreen";
import { OnboardingScreen } from "./src/features/onboarding/OnboardingScreen";
import { useOnboarding } from "./src/features/onboarding/useOnboarding";
import { PreferencesScreen } from "./src/features/preferences/PreferencesScreen";
import { usePreferences } from "./src/features/preferences/usePreferences";
import type { Preferences } from "./src/features/preferences/usePreferences";
import { formatCountdown, museumClosingAt, visitWindow } from "./src/features/preferences/visitTiming";
import { closingTimeLabel, EXIT_BUFFER_MS, extensionOptions, MINUTE_MS, reductionOptions, suggestNextPoi, visitPrompt, type VisitPrompt, type VisitSuggestion } from "./src/features/visit/lifecycle";
import { VisitSheet, type VisitPanel } from "./src/features/visit/VisitSheet";
import { useVisitLifecycle } from "./src/features/visit/useVisitLifecycle";
import { profileForAge, recommendRoute, recommendRouteForBudget, type Route } from "./src/features/preferences/recommend";
import { ProgressScreen } from "./src/features/progress/ProgressScreen";
import { wingEnabled, wingsMode } from "./src/config/wings";
import { useVisitProgress } from "./src/features/progress/useVisitProgress";
import { type ParsedQr, qrErrorMessage, wrapQr } from "./src/features/qr/qrPayload";
import { type DummyScan, ScanQrScreen, type ScanState } from "./src/features/stories/hifi/ScanQrScreen";
import { StoryFlow } from "./src/features/stories/hifi/StoryFlow";
import { LocationFailedSplash, LocationSuccessSplash } from "./src/features/location/LocationSplash";
import { LocationCheckingSplash } from "./src/features/location/LocationChecking";
import { type AdventureSummary, formatVisitDuration, ShareResultScreen, WellDoneScreen } from "./src/features/stories/hifi/AdventureDoneScreens";
import { StoryButton } from "./src/features/stories/hifi/parts";
import { useOperation } from "./src/hooks/useOperation";
import { useAuthRefresh } from "./src/hooks/useAuthRefresh";
import { useVisitSession } from "./src/hooks/useVisitSession";
import { useGeofence } from "./src/hooks/useGeofence";
import { useVisitClock } from "./src/hooks/useVisitClock";
import { resetEyesFreeVisit, stopEyesFreeNarration } from "./src/features/eyesfree/engine";
import type { Checkpoint, Fix } from "./src/domain/geofence";
import type { GpsTest } from "./src/features/map/MapScreen";
import { MOCK_ENTRANCE_QR, MOCK_ENTRANCE_TOKEN, mockPoiQr, mockZoneToken } from "./src/mocks/stories";
import { GeaApi, readableError } from "./src/services/api";
import { ApiStoriesSource, MockStoriesSource, type StoriesSource, storiesMockEnabled } from "./src/services/stories";
import { publicConfig, supabase } from "./src/services/supabase";
import { registerDemoSource } from "./src/services/demoBridge";


const api: GeaApi = new GeaApi(publicConfig.url, supabase);
// E20: backend asli; data lokal dari Excel (E14) hanya jika EXPO_PUBLIC_STORIES_SOURCE=mock.
const storiesSource: StoriesSource = storiesMockEnabled ? new MockStoriesSource() : new ApiStoriesSource(api);

// Tombol uji di layar scan (hanya mode mock).
const INVALID_QR: string = wrapQr("poi", "P99", "00".repeat(32));
const mapDummies: readonly DummyScan[] = storiesMockEnabled
  ? [
    { label: "Uji: QR pintu masuk", englishLabel: "Entrance QR code", payload: MOCK_ENTRANCE_QR },
    { label: "Uji: QR zona sayap kiri", englishLabel: "Left Wing QR code", payload: wrapQr("zone", "ZL", mockZoneToken("ZL")) },
    ...activePois.filter((poi) => wingEnabled(poi.wing)).map((poi) => ({ label: `Uji: QR koleksi ${poi.code}`, englishLabel: `Collection QR code ${poi.code}`, payload: mockPoiQr(poi) })),
    { label: "Uji: QR tidak dikenal", englishLabel: "Unknown QR code", payload: INVALID_QR },
  ]
  : [];

// Mode uji GPS di peta (hanya mode mock): posisi buatan untuk uji geofence di web/laptop.
const OUTSIDE: Fix = { latitude: -6.90150, longitude: 107.62250, accuracyMeters: 5 };
const gpsTests: readonly GpsTest[] = storiesMockEnabled
  ? [
    { label: "Pakai GPS asli", fix: null },
    { label: "Di luar museum", fix: OUTSIDE },
    { label: "GPS lemah (35 m)", fix: { ...OUTSIDE, accuracyMeters: 35 } },
    ...zones.filter((z) => wingEnabled(z.wing)).map((z): GpsTest => ({
      label: `Masuk ${z.name.split(" · ")[0] ?? z.code}`,
      fix: { latitude: z.latitude, longitude: z.longitude, accuracyMeters: 5 },
    })),
    ...activePois.filter((poi) => wingEnabled(poi.wing)).map((poi): GpsTest => ({
      label: `Di dekat ${poi.code}`,
      fix: { latitude: poi.latitude, longitude: poi.longitude, accuracyMeters: 5 },
    })),
  ]
  : [];

function storyDummies(poiId: string): readonly DummyScan[] {
  if (!storiesMockEnabled) return [];
  const poi = museumPoiById(poiId);
  return [
    ...(poi === undefined ? [] : [{ label: `Uji: QR koleksi ${poi.code}`, englishLabel: `Collection QR code ${poi.code}`, payload: mockPoiQr(poi) }]),
    { label: "Uji: QR tidak dikenal", englishLabel: "Unknown QR code", payload: INVALID_QR },
  ];
}

type Screen =
  | { readonly name: "map" }
  | { readonly name: "scan" }
  | { readonly name: "progress" }
  | { readonly name: "summary" }
  | { readonly name: "share" }
  | { readonly name: "story"; readonly poiId: string; readonly token: string | null };

function ScreenWithSettings({ children }: { readonly children: ReactNode }): ReactElement {
  return (
    <View style={{ flex: 1 }}>
      {children}
      <SettingsControl />
    </View>
  );
}

function Home(): ReactElement {
  const { language, t } = useLanguage();
  useAuthRefresh();
  const onboarding = useOnboarding();
  const preferences = usePreferences();
  const { busy, error: operationError, clearError, runOperation } = useOperation();
  const visitState = useVisitProgress(storiesSource);
  const { visit, progress, progressOf } = visitState;
  const visitId: string | null = visit?.id_sesi ?? null;
  useEffect((): void => resetEyesFreeVisit(visitId), [visitId]);
  const effectivePreferences: Preferences | null = visit?.personalization ?? preferences.preferences;
  const profile = profileForAge(effectivePreferences);
  const session = useVisitSession(api, runOperation, profile);
  const startedAtMs: number | null = visit?.startedAt ?? null;
  const scheduledClosingAtMs: number | null = startedAtMs === null ? null : museumClosingAt(startedAtMs);
  const closingAtMs: number | null = scheduledClosingAtMs === null ? null
    : visit?.closing_at != null ? Math.min(Date.parse(visit.closing_at), scheduledClosingAtMs) : scheduledClosingAtMs;
  const endsAtMs: number | null = visit?.planned_end_at != null && closingAtMs !== null ? Math.min(Date.parse(visit.planned_end_at), closingAtMs)
    : storiesSource.kind === "api" ? null
    : startedAtMs === null || effectivePreferences === null ? null : visitWindow(effectivePreferences.duration, startedAtMs).endsAtMs;
  const [demoOffsetMs, setDemoOffsetMs] = useState<number>(0);
  // "Istirahat dulu": menjeda hitung mundur kunjungan di perangkat ini saja (tidak dikirim ke server).
  const [pausedAtMs, setPausedAtMs] = useState<number | null>(null);
  const [pauseAccumMs, setPauseAccumMs] = useState<number>(0);
  useEffect((): void => { setPausedAtMs(null); setPauseAccumMs(0); }, [visit?.id_sesi]);
  const paused: boolean = pausedAtMs !== null;
  const pausedMs: number = pauseAccumMs + (pausedAtMs === null ? 0 : Date.now() - pausedAtMs);
  function pauseVisit(): void { if (pausedAtMs === null) setPausedAtMs(Date.now()); }
  function resumeVisit(): void {
    if (pausedAtMs === null) return;
    setPauseAccumMs((total: number): number => total + (Date.now() - pausedAtMs));
    setPausedAtMs(null);
  }
  const lifecycle = useVisitLifecycle({ api, source: storiesSource.kind, visit, replaceVisit: visitState.replaceVisit, demoOffsetMs });
  const clock = useVisitClock(startedAtMs, endsAtMs, lifecycle.serverOffsetMs + demoOffsetMs, pausedMs);
  const museumClosed: boolean = closingAtMs !== null && clock.nowMs >= closingAtMs;
  const visitEnded: boolean = visit?.status === "selesai" || museumClosed;
  const [requestedPanel, setRequestedPanel] = useState<"finish" | "extend" | null>(null);
  const [recommendedCode, setRecommendedCode] = useState<string | null>(null);
  const [closedAcknowledged, setClosedAcknowledged] = useState<boolean>(false);
  const [mapDestination, setMapDestination] = useState<"exit" | "pois">("pois");
  const [newVisitPersonalizationPending, setNewVisitPersonalizationPending] = useState<boolean>(false);
  const automaticFinishAttempt = useRef<string | null>(null);
  const newSessionPending = useRef<boolean>(false);
  useEffect((): void => {
    if (!museumClosed) automaticFinishAttempt.current = null;
    if (visit === null || visit.status === "selesai" || !museumClosed || lifecycle.busy || lifecycle.error !== null) return;
    if (automaticFinishAttempt.current === visit.id_sesi) return;
    automaticFinishAttempt.current = visit.id_sesi;
    if (storiesSource.kind === "api") void lifecycle.refresh();
    else void lifecycle.finish();
  }, [visit, museumClosed, lifecycle.busy, lifecycle.error]);
  const [planError, setPlanError] = useState<string | null>(null);
  const [savingPlan, setSavingPlan] = useState<boolean>(false);
  // Pulihkan jawaban dari sesi server; draft perangkat hanya dipakai sebelum sesi memiliki rencana.
  useEffect((): void => {
    if (visit?.personalization == null || preferences.state === "loading" || newVisitPersonalizationPending) return;
    if (JSON.stringify(visit.personalization) !== JSON.stringify(preferences.preferences)) preferences.save(visit.personalization);
  }, [visit?.personalization, preferences.state, newVisitPersonalizationPending]);
  useEffect((): (() => void) | undefined => {
    if (!visitState.ready || storiesSource.kind !== "api" || visit === null ||
      visit.status !== "aktif" || museumClosed || visit.personalization != null || preferences.preferences === null ||
      newVisitPersonalizationPending) return undefined;
    let active: boolean = true;
    setSavingPlan(true);
    setPlanError(null);
    api.personalizeVisit(visit.id_sesi, preferences.preferences, wingsMode).then(async (updated: Visit): Promise<void> => {
      if (active) {
        setSavingPlan(false);
        await visitState.replaceVisit(updated);
      }
    }).catch((cause: unknown): void => {
      if (active) setPlanError(readableError(cause));
    }).finally((): void => {
      if (active) setSavingPlan(false);
    });
    return (): void => { active = false; };
  }, [visitState.ready, visit?.id_sesi, visit?.personalization, preferences.preferences, newVisitPersonalizationPending]);

  async function savePreferences(value: Preferences): Promise<void> {
    await runOperation("stories", async (): Promise<void> => {
      if (storiesSource.kind === "api" && visit !== null) {
        const updated: Visit = await api.personalizeVisit(visit.id_sesi, value, wingsMode);
        await visitState.replaceVisit(updated);
        setPlanError(null);
      } else if (visit !== null && startedAtMs !== null) {
        const deadline: number = JSON.stringify(value) === JSON.stringify(effectivePreferences) && endsAtMs !== null
          ? endsAtMs : visitWindow(value.duration, startedAtMs).endsAtMs;
        await visitState.replaceVisit({
          ...visit, profil: profileForAge(value), personalization: preferencesSchema.parse(value),
          planned_end_at: new Date(deadline).toISOString(),
        });
      }
      preferences.save(value);
      if (newVisitPersonalizationPending) setNewVisitPersonalizationPending(false);
    });
  }
  // Toast "Rute Untuk Anda" sekali saat kunjungan baru dimulai (dari peta awal).
  const [routeToast, setRouteToast] = useState<boolean>(false);
  const lastVisitId = useRef<string | null | undefined>(undefined);
  useEffect((): void => {
    if (!visitState.ready) return;
    const id: string | null = visit?.id_sesi ?? null;
    if (lastVisitId.current === null && id !== null) setRouteToast(true);
    lastVisitId.current = id;
  }, [visitState.ready, visit?.id_sesi]);

  const [screen, setScreen] = useState<Screen>({ name: "map" });
  // Splash lokasi: ok = di area museum, fail = selain itu.
  const [locationSplash, setLocationSplash] = useState<"ok" | "fail" | null>(null);
  const wasCheckingLocation = useRef<boolean>(false);
  useEffect((): void => {
    const checking: boolean = busy === "location";
    if (wasCheckingLocation.current && !checking) {
      const decision = session.decision;
      const verified: boolean = decision?.status === "inside" && decision.accessAllowed &&
        session.visit !== null && operationError === null;
      setLocationSplash(verified ? "ok" : "fail");
    }
    wasCheckingLocation.current = checking;
  }, [busy, session.decision, session.visit, operationError]);
  const [summaries, setSummaries] = useState<readonly PoiSummary[] | null>(null);
  const [poisError, setPoisError] = useState<string | null>(null);
  const [scanState, setScanState] = useState<ScanState>("scanning");
  const [scanMessage, setScanMessage] = useState<string | null>(null);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const scanPending = useRef<boolean>(false);
  const [qrZoneIntro, setQrZoneIntro] = useState<ZoneInfo | null>(null);

  async function loadPois(): Promise<void> {
    setPoisError(null);
    try {
      setSummaries(await storiesSource.pois());
    } catch (cause: unknown) {
      setPoisError(readableError(cause));
    }
  }
  useEffect((): void => {
    void loadPois();
  }, []);

  // Kunjungan dari GPS (useVisitSession) ikut disimpan sebagai kunjungan aktif.
  useEffect((): void => {
    if (session.visit !== null && session.visit.id_sesi !== visit?.id_sesi) visitState.startVisit(session.visit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.visit]);

  const mapPois: readonly MapPoi[] = useMemo((): readonly MapPoi[] =>
    museumPois.filter((museum) => wingEnabled(museum.wing)).map((museum): MapPoi => {
      const match: PoiSummary | undefined = summaries?.find((s: PoiSummary): boolean =>
        museumPoiById(s.id_poi)?.code === museum.code
      );
      const id: string | null = match?.id_poi ?? null;
      const state = progress[museum.idPoi];
      const verified: boolean = state?.verifiedUntil != null && state.verifiedUntil > Date.now();
      return { museum, id, status: poiStatus(state, verified) };
    }), [summaries, progress]);

  // Lencana sheet Badge_Poin: tiap POI membawa kode dan jenis quest untuk profil pengunjung ini.
  const refs: readonly PoiRef[] = mapPois
    .filter((poi: MapPoi): boolean => poi.id !== null)
    .map((poi: MapPoi): PoiRef => ({
      id: poi.id ?? "",
      wing: poi.museum.wing,
      code: poi.museum.code,
      quest: questKind(poi.id ?? "", profile),
      quests: questPlan(poi.id ?? "", profile),
    }));
  const questsDone: number = refs.filter((ref: PoiRef): boolean => {
    const state = progress[ref.id];
    if (state === undefined || ref.quest === null) return false;
    return state.completed || state.failed;
  }).length;
  const questDays: number = useQuestDays(questsDone);
  // Lencana prioritas rendah (BD-05, BD-08, BD-09; POI-12 s.d. POI-21) ditunda sesuai sheet Badge_Poin:
  // konten POI-15 s.d. POI-20 belum ada. Ganti ke wingEnabled("right") setelah kontennya lengkap.
  const badgeContext: BadgeContext = { kid: profile === "anak", questDays, rightWing: false };
  const localBadges: readonly BadgeId[] = earnedBadges(refs, progress, badgeContext);
  // Kuis API memakai total server; hasil model APK disimpan dan dijumlahkan di perangkat.
  const badges: readonly BadgeId[] = storiesSource.kind === "api"
    ? [...new Set([...visitState.rewards.badges, ...localBadges])].filter((id: BadgeId): boolean =>
      availableBadges(badgeContext).some((badge: BadgeDef): boolean => badge.id === id))
    : localBadges;
  // Poin aktivitas (check-in, cerita, percobaan pertama, POI tuntas) dihitung di aplikasi.
  const points: number = localActivityPoints(progress) + (storiesSource.kind === "api"
    ? visitState.rewards.totalPoints + devicePhotoPoints(progress) + badgeBonus(
      localBadges.filter((id: BadgeId): boolean => !visitState.rewards.badges.includes(id)),
    )
    : totalPoints(refs, progress, badgeContext));
  const originalRoute: Route | null = useMemo((): Route | null => {
    if (storiesSource.kind === "api" && visit !== null) {
      if (visit.personalization == null || visit.route_codes == null || visit.route_minutes == null || visit.closing_limited == null) return null;
      return {
        codes: visit.route_codes, topics: visit.personalization.topics,
        duration: visit.personalization.duration, totalMinutes: visit.route_minutes,
        closingLimited: visit.closing_limited,
      };
    }
    return recommendRoute(
      effectivePreferences,
      museumPois.filter((poi): boolean => wingEnabled(poi.wing) &&
        summaries?.some((summary: PoiSummary): boolean => summary.id_poi === poi.idPoi) === true
      ).map((poi): string => poi.code),
      new Date(startedAtMs ?? Date.now()),
    );
  }, [effectivePreferences, summaries, startedAtMs, visit]);
  const availableUntilMs: number | null = endsAtMs === null || closingAtMs === null ? null
    : Math.min(endsAtMs + pausedMs, closingAtMs - EXIT_BUFFER_MS);
  const routeBudgetMinutes: number = availableUntilMs === null ? 0 : Math.max(0, Math.floor((availableUntilMs - clock.nowMs) / MINUTE_MS));
  const closingLimitsRoute: boolean = availableUntilMs !== null && endsAtMs !== null && availableUntilMs < endsAtMs + pausedMs;
  const route: Route | null = useMemo((): Route | null => {
    if (visit === null || visitEnded || effectivePreferences === null || availableUntilMs === null) return originalRoute;
    const available: readonly string[] = mapPois.filter((poi: MapPoi): boolean =>
      poi.id !== null && poi.status !== "selesai"
    ).map((poi: MapPoi): string => poi.museum.code);
    return recommendRouteForBudget(effectivePreferences, available, routeBudgetMinutes, closingLimitsRoute);
  }, [visit, visitEnded, effectivePreferences, availableUntilMs, originalRoute, mapPois, routeBudgetMinutes, closingLimitsRoute]);
  /** Ruangan berikutnya di rute yang belum selesai (selain ruangan yang sedang dibuka). */
  function nextStop(exceptPoiId: string): string | null {
    const next: MapPoi | undefined = route?.codes
      .map((code: string): MapPoi | undefined => mapPois.find((poi: MapPoi): boolean => poi.museum.code === code))
      .find((poi: MapPoi | undefined): boolean =>
        poi !== undefined && poi.id !== exceptPoiId && poi.status !== "selesai" && progress[poi.id ?? ""]?.closed !== true
      );
    return next === undefined ? null : `${next.museum.code} · ${next.museum.name}`;
  }
  const routeDone: boolean = originalRoute !== null && originalRoute.codes.length > 0 &&
    originalRoute.codes.every((code: string): boolean => {
      const match = mapPois.find((poi: MapPoi): boolean => poi.museum.code === code);
      return match !== undefined && match.status === "selesai";
    });
  const allDone: boolean = refs.length > 0 && mapPois.every((poi: MapPoi): boolean => poi.id === null || poi.status === "selesai");
  // Data layar Well Done.
  const bestBadge: BadgeDef | undefined = badgeDefs
    .filter((badge: BadgeDef): boolean => badges.includes(badge.id))
    .sort((a: BadgeDef, b: BadgeDef): number => b.bonus - a.bonus)[0];
  const adventure: AdventureSummary = {
    poisDone: mapPois.filter((poi: MapPoi): boolean => poi.id !== null && poi.status === "selesai").length,
    poisTotal: refs.length,
    questsDone,
    questsTotal: refs.filter((ref: PoiRef): boolean => ref.quest !== null).length,
    totalPoints: points,
    badgeName: bestBadge?.name ?? null,
    durationText: formatVisitDuration(startedAtMs, visit?.end_time == null ? museumClosed && closingAtMs !== null ? closingAtMs : clock.nowMs : Date.parse(visit.end_time)),
    durationMinutes: Math.max(1, Math.round(((visit?.end_time == null ? museumClosed && closingAtMs !== null ? closingAtMs : clock.nowMs : Date.parse(visit.end_time)) - (startedAtMs ?? clock.nowMs)) / 60_000)),
  };

  // Zona dipantau selama kunjungan; POI hanya diperiksa setelah Buka cerita ditekan.
  const checkpoints: readonly Checkpoint[] = useMemo((): readonly Checkpoint[] => [
    ...zones.filter((z: ZoneInfo): boolean => wingEnabled(z.wing)).map((z: ZoneInfo): Checkpoint => ({
      id: z.code, latitude: z.latitude, longitude: z.longitude, radiusMeters: z.radiusMeters,
    })),
    ...mapPois.filter((poi: MapPoi): boolean =>
      screen.name === "story" && poi.id !== null && poi.id === screen.poiId
    ).map((poi: MapPoi): Checkpoint => ({
      id: poi.museum.code, latitude: poi.museum.latitude, longitude: poi.museum.longitude, radiusMeters: poi.museum.radiusMeters,
    })),
  ], [mapPois, screen]);
  const geofence = useGeofence({ visitId: visit?.id_sesi ?? null, checkpoints: visitEnded ? [] : checkpoints });
  const options: readonly number[] = endsAtMs === null || closingAtMs === null || visitEnded ? [] : [
    ...reductionOptions(endsAtMs, clock.nowMs), ...extensionOptions(endsAtMs, closingAtMs, clock.nowMs),
  ];
  const suggestionBudgetMs: number = availableUntilMs === null ? 0 : availableUntilMs - clock.nowMs;
  const suggestion: VisitSuggestion | null = suggestNextPoi(
    mapPois.filter((poi: MapPoi): boolean => poi.id !== null && poi.status !== "selesai").map((poi: MapPoi): typeof poi.museum => poi.museum),
    effectivePreferences, geofence.currentFix, suggestionBudgetMs,
  );
  const automaticPrompt: VisitPrompt | null = endsAtMs === null || closingAtMs === null || visit === null || visitEnded || paused
    // Istirahat dulu hanya menjeda rencana kunjungan (endsAtMs); jam tutup museum tetap berjalan nyata.
    ? null : visitPrompt(clock.nowMs, endsAtMs + pausedMs, closingAtMs, routeDone && suggestion !== null);
  const promptKey: string | null = automaticPrompt === null ? null
    : automaticPrompt.startsWith("closing") ? `${automaticPrompt}:${closingAtMs}`
    : `${automaticPrompt}:${endsAtMs}:${automaticPrompt === "route_done" ? suggestion?.poi.code ?? "" : ""}`;
  const pendingPrompt: VisitPrompt | null = promptKey !== null && lifecycle.dismissed !== null && !lifecycle.dismissed.includes(promptKey) ? automaticPrompt : null;
  const panel: VisitPanel | null = visitEnded && !closedAcknowledged ? museumClosed || visit?.ended_reason === "closing" ? "closed" : "finished"
    : pendingPrompt === "closing_prepare" || pendingPrompt === "closing_soon" ? pendingPrompt
    // Dijeda: kunci layar dengan sheet "Lanjutkan Menjelajah", kecuali museum segera tutup (di atas).
    : paused ? "paused" : requestedPanel ?? pendingPrompt;

  async function dismissVisitPanel(): Promise<void> {
    if (promptKey !== null) await lifecycle.dismiss(promptKey);
    setRequestedPanel(null);
  }
  async function adjustVisitTime(minutes: number): Promise<void> {
    if (endsAtMs === null || closingAtMs === null) return;
    if (await lifecycle.adjustTime(minutes, endsAtMs, closingAtMs)) {
      setRecommendedCode(null);
      setRouteToast(true);
      await dismissVisitPanel();
    }
  }
  async function finishVisit(): Promise<void> {
    if (await lifecycle.finish()) {
      setRequestedPanel(null);
      setClosedAcknowledged(true);
      setScreen({ name: "summary" });
    }
  }
  const cardZone: ZoneInfo | null = zones.find((z: ZoneInfo): boolean => z.code === geofence.card) ?? null;
  const cardPoi: MapPoi | null = mapPois.find((poi: MapPoi): boolean => poi.museum.code === geofence.card) ?? null;

  async function beginVisit(token: string): Promise<Visit> {
    const created: Visit = await storiesSource.startQrVisit(randomUUID(), token, profile);
    const start: number = created.startedAt ?? Date.now();
    const planned: Visit = storiesSource.kind === "mock" && effectivePreferences !== null ? {
      ...created, startedAt: start, personalization: preferencesSchema.parse(effectivePreferences),
      planned_end_at: new Date(visitWindow(effectivePreferences.duration, start).endsAtMs).toISOString(),
      closing_at: new Date(museumClosingAt(start)).toISOString(),
    } : created;
    visitState.startVisit(planned);
    return planned;
  }

  function failScan(message: string): void {
    setScanMessage(message);
    setScanState("failed");
  }

  async function handleScan(result: ParsedQr): Promise<void> {
    if (visitEnded) { failScan(t("Kunjungan sudah selesai. Buka ringkasan kunjunganmu.", "Your visit has ended. Open your visit summary.")); return; }
    if (scanPending.current) return;
    if (!result.ok) {
      failScan(qrErrorMessage(result.reason, language));
      return;
    }
    scanPending.current = true;
    setScanState("detected");
    try {
      // QR pintu masuk: kunjungan dimulai (atau sudah aktif), langsung ke peta.
      if (result.kind === "entrance" || (result.kind === null && visit === null)) {
        if (visit === null) await beginVisit(result.token);
        if (newVisitPersonalizationPending) preferences.reopen();
        setScreen({ name: "map" });
        return;
      }
      // QR zona: tetap di layar scan untuk QR koleksi berikutnya.
      if (result.kind === "zone") {
        if (visit === null) await beginVisit(result.token);
        if (newVisitPersonalizationPending) preferences.reopen();
        const info: ZoneInfo | undefined = zones.find((z: ZoneInfo): boolean => z.code === result.code);
        setQrZoneIntro(info ?? null);
        setScanNotice(t(
          `Kamu di ${info?.name ?? "zona ini"}. Pilih koleksi di peta dan tekan Buka cerita untuk memeriksa GPS, atau scan QR koleksi di sini.`,
          `You are in ${info?.en.name ?? "this zone"}. Choose a collection on the map and tap Read story to check your location, or scan a collection QR code here.`,
        ));
        return;
      }
      // QR koleksi: langsung buka template cerita POI tersebut.
      if (visit === null) {
        if (storiesSource.kind !== "mock") {
          failScan(t("Scan QR pintu masuk dulu untuk memulai kunjungan.", "Scan the entrance QR code first to start your visit."));
          return;
        }
        await beginVisit(MOCK_ENTRANCE_TOKEN);
        if (newVisitPersonalizationPending) {
          preferences.reopen();
          setScreen({ name: "map" });
          return;
        }
      }
      const target = result.poiId === null ? undefined : museumPoiById(result.poiId);
      if (target !== undefined && !wingEnabled(target.wing)) {
        failScan(t("Koleksi ini ada di Sayap Kanan, yang belum dibuka di versi ini.", "This collection is in the Right Wing, which is not open in this version."));
        return;
      }
      setScreen({ name: "story", poiId: result.poiId ?? "", token: result.token });
    } catch (cause: unknown) {
      failScan(readableError(cause));
    } finally {
      scanPending.current = false;
      setScanState((current: ScanState): ScanState => (current === "detected" ? "scanning" : current));
    }
  }

  if (onboarding.state === "loading" || preferences.state === "loading" || !visitState.ready) {
    return <ScreenWithSettings><View style={{ flex: 1, backgroundColor: colors.primary[300] }} /></ScreenWithSettings>;
  }
  if (visitState.error !== null) {
    return (
      <ScreenWithSettings>
        <View style={{ flex: 1, justifyContent: "center", padding: 24, gap: 16, backgroundColor: colors.primary[300] }}>
          <GeaText variant="heading24" color={colors.primary[900]}>{t("Progres kunjungan belum dapat dimuat", "Could not load visit progress")}</GeaText>
          <GeaText variant="body16" color={colors.primary[900]} accessibilityRole="alert">{visitState.error}</GeaText>
          <StoryButton label={t("Coba lagi", "Try again")} onPress={visitState.retry} />
          <StoryButton label={t("Akhiri kunjungan ini", "End this visit")} onPress={(): void => { void startNewVisit(); }} />
        </View>
      </ScreenWithSettings>
    );
  }
  /** Kembali ke pilihan GPS atau QR setelah sesi lama selesai dan cache sesi aktif sudah dilepas. */
  async function startNewVisit(): Promise<void> {
    if (newSessionPending.current || (visit?.status === "aktif" && lifecycle.busy)) return;
    newSessionPending.current = true;
    try {
      if (visit?.status === "aktif" && !await lifecycle.finish()) return;
      await visitState.endVisit();
      stopEyesFreeNarration();
      session.reset();
      geofence.simulate(null);
      setScreen({ name: "map" });
      setNewVisitPersonalizationPending(true);
      setRequestedPanel(null);
      setRecommendedCode(null);
      setClosedAcknowledged(false);
      setMapDestination("pois");
      setDemoOffsetMs(0);
      setPlanError(null);
      setRouteToast(false);
      setQrZoneIntro(null);
      setScanState("scanning");
      setScanMessage(null);
      setScanNotice(null);
      setLocationSplash(null);
      clearError();
      if (storiesMockEnabled) {
        setScanMessage(null);
        setScanNotice(null);
        setScanState("scanning");
        setScreen({ name: "scan" });
      } else {
        setLocationSplash("fail");
        void session.checkLocation();
      }
    } catch (cause: unknown) {
      console.error("gea_new_visit_failed", { visitId: visit?.id_sesi, error: readableError(cause) });
    } finally { newSessionPending.current = false; }
  }

  function closeLocationSplash(): void {
    setLocationSplash(null);
    if (onboarding.state === "show") onboarding.complete();
    if (newVisitPersonalizationPending) preferences.reopen();
  }
  if (busy === "location" && locationSplash !== null) {
    return (
      <ScreenWithSettings>
        <StatusBar style="dark" />
        <LocationCheckingSplash />
      </ScreenWithSettings>
    );
  }
  if (locationSplash === "ok") {
    return (
      <ScreenWithSettings>
        <StatusBar style="light" />
        <LocationSuccessSplash onContinue={closeLocationSplash} />
      </ScreenWithSettings>
    );
  }
  if (locationSplash === "fail") {
    return (
      <ScreenWithSettings>
        <StatusBar style="light" />
        <LocationFailedSplash
          message={operationError !== null
            ? { title: t("Lokasi belum dapat diperiksa", "Could not check location"), description: operationError }
            : session.notice ?? {
              title: t("Lokasi belum dapat diperiksa", "Could not check location"),
              description: t("Periksa izin dan layanan lokasi, lalu coba lagi atau pindai QR pintu masuk.", "Check location permissions and services, then try again or scan the entrance QR code."),
            }}
          decision={operationError === null ? session.decision : null}
          settingsAction={session.locationSettingsAction}
          onRecheck={(): void => {
            void session.checkLocation();
          }}
          onScanQr={(): void => {
            closeLocationSplash();
            setScanMessage(null);
            setScanNotice(null);
            setScanState("scanning");
            setScreen({ name: "scan" });
          }}
        />
      </ScreenWithSettings>
    );
  }
  if (onboarding.state === "show") {
    return (
      <ScreenWithSettings>
        <StatusBar style="dark" />
        <OnboardingScreen
          checkingLocation={busy === "location"}
          onCheckLocation={(): void => {
            // Demo memakai QR uji lokal; onboarding tidak perlu menghubungi server GPS.
            if (storiesMockEnabled) {
              onboarding.complete();
              return;
            }
            void session.checkLocation();
          }}
        />
      </ScreenWithSettings>
    );
  }
  // Setelah onboarding: preferensi (usia → waktu → minat), baru masuk peta.
  if (preferences.state === "show" && !visitEnded) {
    return (
      <ScreenWithSettings>
        <StatusBar style="light" />
        <PreferencesScreen
          value={preferences.draft}
          onChange={preferences.updateDraft}
          onBack={(): void => {
            setLocationSplash(visit === null ? "fail" : "ok");
          }}
          onDone={(value: Preferences): void => { void savePreferences(value); }}
          saving={busy === "stories"}
          error={operationError}
          onDismissError={clearError}
        />
      </ScreenWithSettings>
    );
  }

  const onNewVisit = (): void => { void startNewVisit(); };

  const visitSheet: ReactElement | null = closingAtMs !== null && visit !== null ? <VisitSheet key={`${panel}:${endsAtMs}`}
        panel={panel} closingAtMs={closingAtMs} options={options} suggestion={suggestion}
        busy={lifecycle.busy} error={lifecycle.error}
        onDismiss={(): void => { void dismissVisitPanel(); }}
        onChooseExtension={(): void => { setRequestedPanel("extend"); }}
        onExtend={(minutes: number): void => { void adjustVisitTime(minutes); }}
        onSuggest={(): void => { if (suggestion !== null) setRecommendedCode(suggestion.poi.code); void dismissVisitPanel(); }}
        onFinish={(): void => { void finishVisit(); }}
        onExitDirections={(): void => { setMapDestination("exit"); setClosedAcknowledged(visitEnded); setScreen({ name: "map" }); void dismissVisitPanel(); }}
        onSummary={(): void => { setClosedAcknowledged(true); setScreen({ name: "summary" }); }}
        onStartNewVisit={museumAccessAt(clock.nowMs) === "open" ? onNewVisit : null}
        onResume={resumeVisit} /> : null;

  if (screen.name === "story" && visit !== null && !visitEnded) {
    return (
      <ScreenWithSettings>
        <StatusBar style="dark" />
        <StoryFlow
          key={`${screen.poiId}:${screen.token ?? ""}`}
          source={storiesSource}
          visit={visit}
          poiId={screen.poiId}
          initialToken={screen.token}
          gpsFix={geofence.currentFix}
          readGpsFix={geofence.readFix}
          onOpenLocationSettings={(): Promise<void> => Linking.openSettings()}
          progressOf={progressOf}
          onProgress={visitState.update}
          onAnswer={visitState.recordAnswer}
          totalPoints={points}
          earnedBadges={badges}
          allCompleted={allDone}
          adventure={adventure}
          dummyScans={storyDummies(screen.poiId)}
          nextStop={nextStop(screen.poiId)}
          onExit={(): void => {
            const checkpoint = museumPoiById(screen.poiId);
            if (checkpoint !== undefined) geofence.dismiss(checkpoint.code);
            setScreen({ name: "map" });
          }}
        />
        {(panel === "closing_soon" || panel === "closing_prepare" || panel === "paused") && visitSheet}
      </ScreenWithSettings>
    );
  }

  if (screen.name === "scan" && !visitEnded) {
    return (
      <ScreenWithSettings>
        <StatusBar style="light" />
        <ScanQrScreen
          state={scanState}
          failMessage={scanMessage}
          notice={scanNotice}
          onResult={handleScan}
          onRetry={(): void => setScanState("scanning")}
          onBack={(): void => setScreen({ name: "map" })}
          dummies={mapDummies}
        />
        {(panel === "closing_soon" || panel === "closing_prepare" || panel === "paused") && visitSheet}
      </ScreenWithSettings>
    );
  }

  if (screen.name === "summary") {
    return (
      <ScreenWithSettings>
        <StatusBar style="dark" />
        <WellDoneScreen
          summary={adventure}
          onShare={(): void => setScreen({ name: "share" })}
          onHome={(): void => setScreen({ name: "map" })}
          onNewSession={visitEnded && museumAccessAt(clock.nowMs) === "open" ? onNewVisit : undefined}
        />
      </ScreenWithSettings>
    );
  }

  if (screen.name === "share") {
    return (
      <ScreenWithSettings>
        <StatusBar style="dark" />
        <ShareResultScreen
          summary={adventure}
          onBack={(): void => setScreen({ name: "summary" })}
        />
      </ScreenWithSettings>
    );
  }

  if (screen.name === "progress") {
    return (
      <ScreenWithSettings>
        <StatusBar style="light" />
        <ProgressScreen
          earned={badges}
          available={availableBadges(badgeContext)}
          progress={badgeProgress(refs, progress, badgeContext)}
          onBack={(): void => setScreen({ name: "map" })}
          onEndVisit={(): void => { setRequestedPanel("finish"); setScreen({ name: "map" }); }}
        />
      </ScreenWithSettings>
    );
  }

  const notice = operationError !== null
    ? { title: t("Belum berhasil", "Could not complete the action"), description: operationError }
    : session.notice;

  return (
    <>
      <StatusBar style="dark" />
      <MapScreen
        destination={mapDestination}
        onBack={visitEnded ? (): void => setScreen({ name: "summary" }) : preferences.reopen}
        visitEnded={visitEnded}
        recommendedCode={recommendedCode}
        timeTests={storiesSource.kind !== "mock" || endsAtMs === null || closingAtMs === null ? [] : [
          { label: t("Waktu uji: durasi tinggal 4 menit", "Test time: 4 minutes remaining"), onPress: (): void => setDemoOffsetMs(endsAtMs - 4 * MINUTE_MS - Date.now()) },
          { label: t("Waktu uji: durasi habis", "Test time: plan expired"), onPress: (): void => setDemoOffsetMs(endsAtMs + 1000 - Date.now()) },
          { label: t("Waktu uji: museum tutup 14 menit lagi", "Test time: museum closes in 14 minutes"), onPress: (): void => setDemoOffsetMs(closingAtMs - 14 * MINUTE_MS - Date.now()) },
          { label: t("Waktu uji: museum tutup 4 menit lagi", "Test time: museum closes in 4 minutes"), onPress: (): void => setDemoOffsetMs(closingAtMs - 4 * MINUTE_MS - Date.now()) },
          { label: t("Waktu uji: museum sudah tutup", "Test time: museum closed"), onPress: (): void => setDemoOffsetMs(closingAtMs + 1000 - Date.now()) },
          { label: t("Waktu uji: kembali ke jam asli", "Test time: restore actual time"), onPress: (): void => setDemoOffsetMs(0) },
        ]}
        visitTimeLabel={visit === null || endsAtMs === null || closingAtMs === null ? null : visitEnded ? t("Kunjungan selesai", "Visit ended")
          : paused ? t(`Dijeda · sisa ${formatCountdown(clock.remainingMs ?? 0)}`, `Paused · ${formatCountdown(clock.remainingMs ?? 0)} left`)
          : closingAtMs - clock.nowMs <= 15 * MINUTE_MS ? t(`Museum tutup dalam ${formatCountdown(Math.max(0, closingAtMs - clock.nowMs))}`, `Museum closes in ${formatCountdown(Math.max(0, closingAtMs - clock.nowMs))}`)
          : t(`Rencana ${formatCountdown(clock.remainingMs ?? 0)} · tutup ${closingTimeLabel(closingAtMs)}`, `Plan ${formatCountdown(clock.remainingMs ?? 0)} · closes ${closingTimeLabel(closingAtMs)}`)}
        onExtendTime={options.length === 0 || paused ? null : (): void => setRequestedPanel("extend")}
        remainingMs={clock.remainingMs}
        paused={paused}
        onPause={visitEnded ? null : pauseVisit}
        routeToast={routeToast}
        onCloseRouteToast={(): void => setRouteToast(false)}
        wingsMode={wingsMode}
        pois={mapPois}
        loading={(summaries === null && poisError === null) || savingPlan}
        error={planError ?? poisError ?? (summaries !== null && summaries.length === 0
          ? t("Data koleksi belum tersedia di server. Hubungi tim untuk mengisi data POI.", "Collection data is not available on the server. Contact the team to add POI data.")
          : null)}
        hasVisit={visit !== null}
        visitId={visit?.id_sesi ?? null}
        totalPoints={points}
        visitedCount={mapPois.filter((poi: MapPoi): boolean => {
          if (poi.id === null || (wingsMode === "left" && poi.museum.wing !== "left")) return false;
          const state: PoiProgress = progressOf(poi.id);
          return state.checkedIn === true || state.verifiedUntil !== null || state.closed || state.completed || state.failed;
        }).length}
        zoneIntro={cardZone ?? qrZoneIntro}
        nearby={cardPoi}
        gpsWeak={visit !== null && geofence.weak}
        gpsStatus={geofence.status}
        gpsError={geofence.error}
        gpsTests={gpsTests}
        onGpsTest={geofence.simulate}
        onDismissNearby={(): void => {
          if (cardPoi !== null) geofence.dismiss(cardPoi.museum.code);
        }}
        notice={visit === null ? notice : null}
        checkingLocation={busy === "location" || busy === "connection"}
        onDismissZone={(): void => {
          if (cardZone !== null) geofence.dismiss(cardZone.code);
          else setQrZoneIntro(null);
        }}
        onScan={(): void => {
          setScanMessage(null);
          setScanNotice(null);
          setScanState("scanning");
          setScreen({ name: "scan" });
        }}
        onCheckLocation={(): void => {
          if (visit === null) void session.checkLocation();
          else if (geofence.status === "permission_blocked") void runOperation("connection", (): Promise<void> => Linking.openSettings());
          else void runOperation("connection", geofence.refresh);
        }}
        onRetry={(): void => {
          setSummaries(null);
          void loadPois();
          setPlanError(null);
          if (storiesSource.kind === "api" && visit !== null && effectivePreferences !== null) {
            setSavingPlan(true);
            api.personalizeVisit(visit.id_sesi, effectivePreferences, wingsMode)
              .then(visitState.replaceVisit)
              .catch((cause: unknown): void => setPlanError(readableError(cause)))
              .finally((): void => setSavingPlan(false));
          }
        }}
        onOpenSummary={(): void => { if (visitEnded) setScreen({ name: "summary" }); else setRequestedPanel("finish"); }}
        onNewSession={visitEnded && museumAccessAt(clock.nowMs) === "open" ? onNewVisit : undefined}
        onOpenBadges={(): void => setScreen({ name: "progress" })}
        onOpenPoi={(poiId: string): void => setScreen({ name: "story", poiId, token: null })}
        userFix={geofence.fix}
        route={route}
        profile={visit?.profil ?? profile}
      />
      {visitSheet}
    </>
  );
}

export default function App(): ReactElement {
  useEffect((): (() => void) | undefined => {
    if (Platform.OS !== "web" || window.parent === window) return undefined;
    return registerDemoSource(storiesSource.kind);
  }, []);
  return (
    <SafeAreaProvider>
      <GeaFontsProvider>
        <LanguageSettingsProvider>
          <View style={{ flex: 1 }}>
            <Home />
          </View>
        </LanguageSettingsProvider>
      </GeaFontsProvider>
    </SafeAreaProvider>
  );
}
