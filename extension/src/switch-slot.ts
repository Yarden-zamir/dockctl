import { closeMainWindow, getPreferenceValues, showHUD } from "@raycast/api";
import { errorMessage, switchSlot, type HudPreferences } from "./dock";

/** Headless switch. dockctl-hud shows which app was selected; Tinycast's own HUD only reports errors. */
export async function switchCommand(slot: number): Promise<void> {
  try {
    switchSlot(slot, getPreferenceValues<HudPreferences>());
    await closeMainWindow();
  } catch (error) {
    await showHUD(`Dock slot ${slot}: ${errorMessage(error)}`);
  }
}
