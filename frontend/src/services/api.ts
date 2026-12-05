import { type Session, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { museumAccessAt, type MuseumAccess } from "../domain/museumHours.ts";
import { type CapturedPhoto, photoForm } from "./photo";
import type { Preferences } from "../features/preferences/usePreferences";
import {
  type AccessDecision,
  accessDecisionSchema,
  type ScoredAnswerResult,
  scoredAnswerResultSchema,
  type BackendHealth,
  type ClosedCard,
  closedCardSchema,
  type DeviceLocation,
  healthSchema,
  type Language,
  type OptionLabel,
  type PoiDetail,
  poiDetailSchema,
  poiListSchema,
  type PoiSummary,
  type PoiVerification,
  poiVerificationSchema,
  type Profile,
  type VisitProgress,
  visitProgressSchema,
  type Visit,
  visitSchema,
  visitStatusSchema,
  type VisitStatus,
} from "../domain/contracts";

type JsonObject = { readonly [key: string]: unknown };
const envelopeSchema = z.object({ data: z.unknown() });
const errorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});
const retryDelays: readonly number[] = [300, 800];

export class GeaServiceError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

/** Cegah kunjungan dan aktivitas lokal di luar jadwal yang ikut dibundel dalam APK. */
export function requireMuseumOpen(atMs: number): void {
  const access: MuseumAccess = museumAccessAt(atMs);
  if (access === "before_opening") throw new GeaServiceError(403, "MUSEUM_NOT_OPEN", "Museum belum buka. Silakan mulai kunjungan pada jam operasional.");
  if (access === "closed_day") throw new GeaServiceError(403, "MUSEUM_CLOSED_DAY", "Museum tutup pada hari Jumat, libur nasional, dan cuti bersama.");
  if (access === "after_closing") throw new GeaServiceError(403, "MUSEUM_CLOSED", "Museum sudah tutup. Silakan berkunjung pada jam operasional.");
}

async function fetchWithRetry(request: Request, timeoutMs: number): Promise<Response> {
  for (let attempt: number = 0; attempt <= retryDelays.length; attempt += 1) {
    const controller: AbortController = new AbortController();
    const timeout: ReturnType<typeof setTimeout> = setTimeout(
      (): void => controller.abort(),
      timeoutMs,
    );
    try {
      const response: Response = await fetch(request.clone(), {
        signal: controller.signal,
      });
      const delay: number | undefined = retryDelays[attempt];
      if (
        (response.status === 429 || response.status >= 500) &&
        delay !== undefined
      ) {
        const responseBody: string = await response.text();
        console.warn("gea_api_retry", {
          url: request.url,
          method: request.method,
          status: response.status,
          responseBody,
          attempt: attempt + 1,
        });
        await new Promise<void>((resolve: () => void): void => {
          setTimeout(resolve, delay);
        });
        continue;
      }
      return response;
    } catch (error: unknown) {
      const delay: number | undefined = retryDelays[attempt];
      const retryable: boolean = error instanceof TypeError ||
        (error instanceof Error && error.name === "AbortError");
      if (!retryable || delay === undefined) throw error;
      console.warn("gea_network_retry", {
        url: request.url,
        method: request.method,
        attempt: attempt + 1,
        error: error instanceof Error ? error.message : String(error),
      });
      await new Promise<void>((resolve: () => void): void => {
        setTimeout(resolve, delay);
      });
    } finally {
      clearTimeout(timeout);
    }
  }
  throw new GeaServiceError(
    0,
    "NETWORK_ERROR",
    "Permintaan gagal setelah dicoba ulang.",
  );
}

async function responseData(request: Request, timeoutMs: number): Promise<unknown> {
  const response: Response = await fetchWithRetry(request, timeoutMs);
  const source: string = await response.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(source) as unknown;
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    console.error("gea_response_invalid", {
      url: request.url,
      status: response.status,
      responseBody: source,
    });
    throw new GeaServiceError(
      response.status,
      "INVALID_RESPONSE",
      "Layanan mengembalikan respons yang tidak sesuai.",
    );
  }
  if (!response.ok) {
    console.error("gea_request_failed", {
      url: request.url,
      method: request.method,
      status: response.status,
      responseBody: parsed,
    });
    const error = errorSchema.safeParse(parsed);
    throw new GeaServiceError(
      response.status,
      error.success ? error.data.error.code : "SERVICE_UNAVAILABLE",
      error.success
        ? error.data.error.message
        : "Layanan kunjungan belum tersedia.",
    );
  }
  return envelopeSchema.parse(parsed).data;
}

/** Jawaban quest non-pilihan (backend jawab_quest): isian singkat atau bukti foto. */
export type QuestAnswerExtra = { readonly jawabanTeks?: string; readonly photoTaken?: boolean };

/** Connector HTTP; identitas pengunjung diambil dari sesi Supabase, bukan user ID dari UI. */
export class GeaApi {
  constructor(
    private readonly projectUrl: string,
    private readonly authClient: SupabaseClient,
  ) {}

  async visitStatus(idSesi: string): Promise<VisitStatus> {
    return visitStatusSchema.parse(await this.get(`/sessions/${idSesi}/status`));
  }

  async extendVisit(idSesi: string, requestId: string, minutes: number): Promise<Visit> {
    requireMuseumOpen(Date.now());
    return visitSchema.parse(await this.post(`/sessions/${idSesi}/extend`, { requestId, minutes }));
  }

  async finishVisit(idSesi: string): Promise<Visit> {
    return visitSchema.parse(await this.post(`/sessions/${idSesi}/finish`, {}));
  }

  async health(): Promise<BackendHealth> {
    return healthSchema.parse(
      await responseData(new Request(`${this.baseUrl()}/health`), 15000),
    );
  }

  async evaluateLocation(
    location: DeviceLocation | null,
  ): Promise<AccessDecision> {
    return accessDecisionSchema.parse(
      await this.post("/geofence/evaluate", { location }),
    );
  }

  async startGpsVisit(
    idSesi: string,
    location: DeviceLocation,
    profile: Profile = "dewasa",
  ): Promise<Visit> {
    requireMuseumOpen(Date.now());
    return visitSchema.parse(
      await this.post("/sessions", {
        idSesi,
        language: "id",
        profile,
        location,
      }),
    );
  }

  async startQrVisit(idSesi: string, token: string, profile: Profile = "dewasa"): Promise<Visit> {
    requireMuseumOpen(Date.now());
    return visitSchema.parse(
      await this.post("/sessions/qr", {
        idSesi,
        language: "id",
        profile,
        token,
      }),
    );
  }

  async pois(): Promise<readonly PoiSummary[]> {
    return poiListSchema.parse(await this.get("/pois"));
  }

  // --- Modul Stories (E7) -------------------------------------------------

  async poiDetail(
    idPoi: string,
    language: Language,
    profile: Profile,
  ): Promise<PoiDetail> {
    const query: URLSearchParams = new URLSearchParams({ language, profile });
    return poiDetailSchema.parse(
      await this.get(`/pois/${encodeURIComponent(idPoi)}?${query.toString()}`),
    );
  }

  async verifyPoiQr(
    idSesi: string,
    token: string,
    language: Language,
    profile: Profile,
  ): Promise<PoiVerification> {
    requireMuseumOpen(Date.now());
    return poiVerificationSchema.parse(
      await this.post(`/sessions/${encodeURIComponent(idSesi)}/verify-qr`, {
        token,
        language,
        profile,
      }),
    );
  }

  async verifyPoiGps(
    idSesi: string,
    idPoi: string,
    location: DeviceLocation,
    language: Language,
    profile: Profile,
  ): Promise<PoiVerification> {
    requireMuseumOpen(Date.now());
    return poiVerificationSchema.parse(
      await this.post(`/sessions/${encodeURIComponent(idSesi)}/pois/${encodeURIComponent(idPoi)}/verify-gps`, {
        location, language, profile,
      }),
    );
  }

  async answerQuest(
    idSesi: string,
    idQuest: string,
    requestId: string,
    labelOpsi: OptionLabel | null,
    extra: QuestAnswerExtra = {},
  ): Promise<ScoredAnswerResult> {
    requireMuseumOpen(Date.now());
    return scoredAnswerResultSchema.parse(
      await this.post(
        `/sessions/${encodeURIComponent(idSesi)}/quests/${
          encodeURIComponent(idQuest)
        }/answers`,
        { requestId, labelOpsi, ...extra },
      ),
    );
  }

  async closeCard(idSesi: string, idPoi: string): Promise<ClosedCard> {
    requireMuseumOpen(Date.now());
    return closedCardSchema.parse(
      await this.post(
        `/sessions/${encodeURIComponent(idSesi)}/pois/${
          encodeURIComponent(idPoi)
        }/close`,
        {},
      ),
    );
  }

  async answerPhotoQuest(idSesi: string, idQuest: string, requestId: string, photo: CapturedPhoto): Promise<ScoredAnswerResult> {
    requireMuseumOpen(Date.now());
    const headers: Headers = await this.authorizedHeaders();
    headers.delete("content-type");
    const form: FormData = await photoForm(requestId, photo);
    return scoredAnswerResultSchema.parse(await responseData(new Request(
      `${this.baseUrl()}/sessions/${encodeURIComponent(idSesi)}/quests/${encodeURIComponent(idQuest)}/photo-answers`,
      { method: "POST", headers, body: form },
    ), 90000));
  }

  async progress(idSesi: string): Promise<VisitProgress> {
    return visitProgressSchema.parse(
      await this.get(`/sessions/${encodeURIComponent(idSesi)}/progress`),
    );
  }

  async personalizeVisit(idSesi: string, preferences: Preferences, wings: "left" | "both"): Promise<Visit> {
    requireMuseumOpen(Date.now());
    return visitSchema.parse(await this.post(`/sessions/${encodeURIComponent(idSesi)}/personalization`, {
      preferences, wings,
    }));
  }

  private async get(path: string): Promise<unknown> {
    const headers: Headers = await this.authorizedHeaders();
    return await responseData(
      new Request(`${this.baseUrl()}${path}`, { headers }), 15000,
    );
  }

  private async post(path: string, body: JsonObject): Promise<unknown> {
    const headers: Headers = await this.authorizedHeaders();
    return await responseData(
      new Request(`${this.baseUrl()}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      }), 15000,
    );
  }

  private async authorizedHeaders(): Promise<Headers> {
    const stored = await this.authClient.auth.getSession();
    if (stored.error !== null) throw stored.error;
    let session: Session | null = stored.data.session;
    if (session === null) {
      const signedIn = await this.authClient.auth.signInAnonymously();
      if (signedIn.error !== null) {
        console.error("gea_auth_failed", {
          status: signedIn.error.status,
          code: signedIn.error.code,
          message: signedIn.error.message,
        });
        throw new GeaServiceError(
          signedIn.error.status ?? 401,
          signedIn.error.code ?? "AUTH_ERROR",
          signedIn.error.message,
        );
      }
      session = signedIn.data.session;
    }
    if (session === null) {
      throw new GeaServiceError(
        401,
        "AUTH_REQUIRED",
        "Sesi pengunjung belum terbentuk.",
      );
    }
    return new Headers({
      authorization: `Bearer ${session.access_token}`,
      "content-type": "application/json",
    });
  }

  private baseUrl(): string {
    return `${this.projectUrl.replace(/\/$/, "")}/functions/v1/gea-api`;
  }
}

export function readableError(error: unknown): string {
  if (error instanceof GeaServiceError) {
    if (error.code === "MUSEUM_CLOSED") return "Museum sudah tutup. Silakan berkunjung pada jam operasional.";
    if (error.code === "MUSEUM_NOT_OPEN") return "Museum belum buka. Silakan mulai kunjungan pada jam operasional.";
    if (error.code === "MUSEUM_CLOSED_DAY") return "Museum tutup pada hari Jumat, libur nasional, dan cuti bersama.";
    if (error.code === "SESSION_FINISHED") return "Kunjungan ini sudah selesai dan tidak dapat dilanjutkan kembali.";
    if (error.code === "VISIT_EXTENSION_TOO_LATE") return "Waktu tambahan sudah tidak cukup sebelum museum tutup. Kembali ke peta untuk bersiap keluar.";
    if (error.code === "VISIT_REDUCTION_TOO_LARGE") return "Sisa waktu tidak cukup untuk pengurangan ini. Pilih pengurangan yang lebih kecil.";
    if (error.code === "VISIT_PLAN_REQUIRED") return "Lengkapi rencana kunjungan sebelum menambah waktu.";
    if (error.code === "MUSEUM_SCHEDULE_MISSING") return "Jadwal museum belum tersedia. Hubungi petugas museum.";
    if (error.status === 404 || error.code === "SERVICE_UNAVAILABLE") {
      return "Layanan kunjungan belum tersedia. Coba lagi setelah layanan diaktifkan.";
    }
    if (error.code === "anonymous_provider_disabled") {
      return "Layanan sesi pengunjung belum diaktifkan. Hubungi tim museum.";
    }
    if (error.code === "ENTRANCE_QR_INVALID") {
      return "QR ini bukan QR pintu masuk yang aktif. Minta QR terbaru dari petugas.";
    }
    if (error.code === "POI_QR_INVALID") {
      return "QR ini bukan QR koleksi yang aktif. Scan QR di dekat koleksi.";
    }
    if (error.code === "CHECKPOINT_VERIFICATION_REQUIRED") {
      return "Periksa lokasi di dekat koleksi atau gunakan QR sebelum menjawab. Verifikasi berlaku 15 menit.";
    }
    if (error.code === "OUTSIDE_POI_AREA") {
      return "Kamu belum berada di dekat koleksi ini. Dekati koleksi lalu periksa lagi, atau gunakan QR koleksi.";
    }
    if (error.code === "GPS_ACCURACY_EXCEEDS_20_METERS") {
      return "Lokasi belum cukup akurat. Periksa lagi atau gunakan QR di dekat koleksi.";
    }
    if (error.code === "POI_LOCATION_NOT_CONFIGURED") {
      return "Titik lokasi koleksi belum tersedia. Gunakan QR koleksi.";
    }
    if (error.code === "QUEST_ALREADY_COMPLETED") {
      return "Quest ini sudah selesai dijawab dengan benar.";
    }
    if (error.code === "MUSEUM_AREA_NOT_CONFIGURED") {
      return "Pengecekan area museum belum tersedia. Gunakan QR pintu masuk.";
    }
    return error.message;
  }
  if (
    error instanceof TypeError ||
    (error instanceof Error && error.name === "AbortError")
  ) return "Koneksi belum berhasil. Periksa jaringanmu, lalu coba lagi.";
  if (error instanceof z.ZodError) {
    return "Data layanan belum sesuai. Laporkan kepada tim museum.";
  }
  return error instanceof Error
    ? error.message
    : "Terjadi kesalahan yang perlu diperiksa tim museum.";
}
