import AsyncStorage from "@react-native-async-storage/async-storage";
import { createContext, type ReactElement, type ReactNode, useContext, useEffect, useState } from "react";
import { Modal, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";
import { colors, shadows } from "../../design/tokens";
import { GeaText } from "../../design/typography";
import type { Language } from "../../domain/contracts";
import { stopEyesFreeNarration } from "../eyesfree/engine";
import { type ExploreMode, readExploreMode, saveExploreMode } from "../eyesfree/mode";

const storageKey = "gea.language.v1";
const options = [
  { value: "id", label: "Bahasa Indonesia" },
  { value: "en", label: "English" },
] as const;

type LanguageSettings = {
  readonly language: Language;
  readonly t: (id: string, en: string) => string;
  readonly loaded: boolean;
  readonly saving: boolean;
  readonly error: string | null;
  readonly select: (value: Language) => void;
};
type ModeSettings = {
  readonly mode: ExploreMode | null;
  readonly loaded: boolean;
  readonly error: string | null;
  readonly select: (mode: ExploreMode) => void;
};
const LanguageContext = createContext<LanguageSettings | null>(null);
const ExploreModeContext = createContext<ModeSettings | null>(null);

export function useLanguage(): LanguageSettings {
  const settings: LanguageSettings | null = useContext(LanguageContext);
  if (settings === null) throw new Error("useLanguage harus dipakai di dalam LanguageSettingsProvider.");
  return settings;
}

export function useExploreMode(): ModeSettings {
  const settings: ModeSettings | null = useContext(ExploreModeContext);
  if (settings === null) throw new Error("useExploreMode harus dipakai di dalam LanguageSettingsProvider.");
  return settings;
}

export function LanguageSettingsProvider({ children }: { readonly children: ReactNode }): ReactElement {
  const [language, setLanguage] = useState<Language>("id");
  const [loaded, setLoaded] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<ExploreMode | null>(null);
  const [modeLoaded, setModeLoaded] = useState<boolean>(false);
  const [modeSaving, setModeSaving] = useState<boolean>(false);
  const [modeError, setModeError] = useState<string | null>(null);

  useEffect(() => {
    let active: boolean = true;
    void AsyncStorage.getItem(storageKey).then((stored: string | null): void => {
      if (stored !== null && stored !== "id" && stored !== "en") {
        throw new TypeError(`Bahasa tersimpan tidak valid: key=${storageKey}, value=${stored}`);
      }
      if (active && stored !== null) setLanguage(stored);
    }).catch((cause: unknown): void => {
      console.error("gea_language_load_failed", { key: storageKey, error: cause instanceof Error ? cause.message : String(cause) });
      if (active) setError("Pilihan bahasa belum dapat dimuat. Pilih bahasa untuk menyimpannya kembali.");
    }).finally((): void => {
      if (active) setLoaded(true);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active: boolean = true;
    void readExploreMode().then((stored: ExploreMode | null): void => {
      if (active) setMode(stored);
    }).catch((cause: unknown): void => {
      console.error("gea_explore_mode_load_failed", { error: cause instanceof Error ? cause.message : String(cause) });
      if (active) setModeError("Pilihan mode belum dapat dimuat. Pilih mode lagi.");
    }).finally((): void => { if (active) setModeLoaded(true); });
    return (): void => { active = false; };
  }, []);

  function select(value: Language): void {
    if (!loaded || saving) return;
    setSaving(true);
    setError(null);
    void AsyncStorage.setItem(storageKey, value).then((): void => {
      if (value !== language) stopEyesFreeNarration();
      setLanguage(value);
    }).catch((cause: unknown): void => {
      console.error("gea_language_save_failed", { key: storageKey, language: value, error: cause instanceof Error ? cause.message : String(cause) });
      setError("Pilihan bahasa belum tersimpan. Coba pilih lagi.");
    }).finally((): void => setSaving(false));
  }

  function selectMode(value: ExploreMode): void {
    if (!modeLoaded || modeSaving || value === mode) return;
    setModeSaving(true);
    setModeError(null);
    void saveExploreMode(value).then((): void => { setMode(value); }).catch((cause: unknown): void => {
      console.error("gea_explore_mode_save_failed", { mode: value, error: cause instanceof Error ? cause.message : String(cause) });
      setModeError("Pilihan mode belum tersimpan. Coba pilih lagi.");
    }).finally((): void => { setModeSaving(false); });
  }

  const t = (id: string, en: string): string => language === "en" ? en : id;
  return (
    <LanguageContext.Provider value={{ language, t, loaded, saving, error, select }}>
      <ExploreModeContext.Provider value={{ mode, loaded: modeLoaded && !modeSaving, error: modeError, select: selectMode }}>
        {children}
      </ExploreModeContext.Provider>
    </LanguageContext.Provider>
  );
}

export function LanguageButton({ expanded, onPress }: {
  readonly expanded: boolean;
  readonly onPress: () => void;
}): ReactElement {
  const { t } = useLanguage();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={t("Pengaturan bahasa dan mode", "Language and mode settings")}
      aria-expanded={expanded} onPress={onPress}
      style={[styles.gear, expanded && styles.gearOpen]}>
      <Svg width={24} height={24} viewBox="0 0 24 24" accessible={false}>
        <Path fill={colors.primary[900]} fillRule="evenodd" d="M10.2 2.6a3.6 3.6 0 0 1 3.6 0l5.6 3.2a3.6 3.6 0 0 1 1.8 3.1v6.2a3.6 3.6 0 0 1-1.8 3.1l-5.6 3.2a3.6 3.6 0 0 1-3.6 0l-5.6-3.2a3.6 3.6 0 0 1-1.8-3.1V8.9a3.6 3.6 0 0 1 1.8-3.1l5.6-3.2ZM12 8.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4Z" />
      </Svg>
    </Pressable>
  );
}

export function SettingsControl(): ReactElement {
  const { t } = useLanguage();
  const [open, setOpen] = useState<boolean>(false);
  const insets = useSafeAreaInsets();
  const top: number = insets.top + 8;
  const right: number = insets.right + 12;
  const close = (): void => setOpen(false);
  return <>
    <View style={[styles.control, { top, right }]}>
      <LanguageButton expanded={open} onPress={(): void => setOpen(true)} />
    </View>
    <Modal visible={open} transparent statusBarTranslucent onRequestClose={close}>
      <Pressable accessibilityRole="button" accessibilityLabel={t("Tutup pengaturan", "Close settings")}
        style={styles.backdrop} onPress={close} />
      <View style={[styles.popover, { top: top + 52, right }]}><SettingsPanel /></View>
      <View style={[styles.control, { top, right }]}><LanguageButton expanded onPress={close} /></View>
    </Modal>
  </>;
}

export function SettingsPanel(): ReactElement {
  const { language, loaded, saving, error, select, t } = useLanguage();
  const mode = useExploreMode();
  return (
    <View style={styles.panel} accessibilityViewIsModal>
      <View accessibilityRole="radiogroup" accessibilityLabel={t("Pilih bahasa", "Choose language")} style={styles.group}>
        <GeaText variant="bold16" color={colors.primary[900]} style={styles.heading}>{t("Pilih bahasa", "Choose language")}</GeaText>
        <View style={styles.divider} />
        {options.map(({ value, label }) => (
          <SettingsOption key={value} label={label} selected={language === value} disabled={!loaded || saving} onPress={(): void => select(value)} />
        ))}
      </View>
      <View accessibilityRole="radiogroup" accessibilityLabel={t("Pilih mode", "Choose mode")} style={styles.group}>
        <GeaText variant="bold16" color={colors.primary[900]} style={styles.heading}>{t("Pilih mode", "Choose mode")}</GeaText>
        <View style={styles.divider} />
        <SettingsOption label={t("Mode normal", "Normal mode")} selected={mode.mode !== "tanpa-layar"} disabled={!mode.loaded} onPress={(): void => mode.select("biasa")} />
        <SettingsOption label={t("Mode tanpa layar", "Eyes free mode")} selected={mode.mode === "tanpa-layar"} disabled={!mode.loaded} onPress={(): void => mode.select("tanpa-layar")} />
      </View>
      <GeaText variant="caption12" color={colors.primary[900]} style={styles.modeDescription}>
        {mode.mode === "tanpa-layar" ? t("Cerita diputar otomatis saat tiba di koleksi.", "Stories play automatically as you reach collections.")
          : t("Jelajahi peta dan buka cerita secara manual.", "Explore the map and open stories manually.")}
      </GeaText>
      {mode.error !== null && <GeaText variant="body14" color={colors.danger[100]} accessibilityRole="alert">
        {t(mode.error, "Exploration mode could not be read or saved. Select it again.")}
      </GeaText>}
      {error !== null && <GeaText variant="body14" color={colors.danger[100]} accessibilityRole="alert">
        {t(error, "Language preference could not be read or saved. Select your language again.")}
      </GeaText>}
    </View>
  );
}

function SettingsOption({ label, selected, disabled, onPress }: {
  readonly label: string;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}): ReactElement {
  return (
    <Pressable accessibilityRole="radio" aria-checked={selected} disabled={disabled}
      onPress={onPress} style={[styles.option, selected && styles.selected]}>
      <GeaText variant="body14" color={colors.primary[900]}>{label}</GeaText>
      <View style={styles.radio}>{selected && <View style={styles.radioFill} />}</View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  control: { position: "absolute", zIndex: 30 },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(31,26,22,0.24)" },
  popover: { position: "absolute", maxWidth: "90%" },
  panel: { width: 246, maxWidth: "100%", gap: 8, borderRadius: 16, borderWidth: 1.5, borderColor: colors.primary[900], paddingHorizontal: 7, paddingVertical: 10, backgroundColor: colors.secondaryYellow[0], boxShadow: shadows.drop },
  group: { gap: 4 },
  modeDescription: { paddingHorizontal: 4, lineHeight: 16 },
  heading: { marginHorizontal: 4, marginBottom: 4, fontSize: 14, lineHeight: 20 },
  divider: { height: 1, backgroundColor: colors.primary[100], marginBottom: 4 },
  option: { minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderRadius: 10, paddingLeft: 12, paddingRight: 16 },
  selected: { backgroundColor: colors.primary[0] },
  radio: { width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, borderColor: colors.primary[900], alignItems: "center", justifyContent: "center" },
  radioFill: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.primary[900] },
  gear: { width: 44, height: 44, borderRadius: 22, borderWidth: 2, borderColor: colors.primary[900], backgroundColor: colors.secondaryYellow[0], alignItems: "center", justifyContent: "center" },
  gearOpen: { backgroundColor: colors.primary[100] },
});
