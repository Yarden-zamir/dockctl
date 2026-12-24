import { closeMainWindow, getPreferenceValues, open, showHUD } from "@raycast/api";
import { errorMessage, switchSlot, type HudPreferences } from "./dock";

/** Headless switch. dockctl-hud shows which app was selected; Tinycast's own HUD only reports errors. */
export async function switchCommand(slot: number): Promise<void> {
  try {
    await switchSlot(slot, open, getPreferenceValues<HudPreferences>());
    await closeMainWindow();
  } catch (error) {
    await showHUD(`Dock slot ${slot}: ${errorMessage(error)}`);
  }
}
