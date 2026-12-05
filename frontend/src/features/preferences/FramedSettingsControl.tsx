import { type ReactElement, useState } from "react";
import { Keyboard, Modal, Pressable, StyleSheet, View, type ViewStyle } from "react-native";
import { FrameStage, useFrameBleed } from "../stories/hifi/parts";
import { LanguageButton, SettingsPanel, useLanguage } from "./LanguageSettings";

type Position = { readonly top: number } & Pick<ViewStyle, "left" | "right">;

export function FramedSettingsControl({ position }: { readonly position: Position }): ReactElement {
  const { t } = useLanguage();
  const { span } = useFrameBleed();
  const [open, setOpen] = useState<boolean>(false);
  const close = (): void => setOpen(false);

  function show(): void {
    Keyboard.dismiss();
    setOpen(true);
  }

  return (
    <>
      <View style={[styles.control, position]}>
        <LanguageButton expanded={open} onPress={show} />
      </View>
      <Modal visible={open} transparent statusBarTranslucent onRequestClose={close}>
        <FrameStage background="rgba(31,26,22,0.24)">
          <Pressable accessibilityRole="button" accessibilityLabel={t("Tutup pengaturan", "Close settings")}
            style={[styles.backdrop, span]} onPress={close} />
          <View style={[styles.panel, position, { top: position.top + 51 }]}><SettingsPanel /></View>
          <View style={[styles.control, position]}><LanguageButton expanded onPress={close} /></View>
        </FrameStage>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  control: { position: "absolute", zIndex: 23 },
  backdrop: { position: "absolute", top: 0, bottom: 0 },
  panel: { position: "absolute" },
});
