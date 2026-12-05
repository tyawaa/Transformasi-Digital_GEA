// Pilihan mode jelajah di preferensi awal; tombol speaker di peta memakai penyimpanan yang sama.
import AsyncStorage from "@react-native-async-storage/async-storage";

export type ExploreMode = "biasa" | "tanpa-layar";

const STORAGE_KEY = "gea.eyesfree.v1";

export async function readExploreMode(): Promise<ExploreMode | null> {
  const raw: string | null = await AsyncStorage.getItem(STORAGE_KEY);
  if (raw === null) return null;
  if (raw === "on") return "tanpa-layar";
  if (raw === "off") return "biasa";
  throw new TypeError(`Mode jelajah tersimpan tidak valid: key=${STORAGE_KEY}, value=${raw}`);
}

export async function saveExploreMode(mode: ExploreMode): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEY, mode === "tanpa-layar" ? "on" : "off");
}
