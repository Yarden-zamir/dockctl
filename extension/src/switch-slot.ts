import { closeMainWindow, showHUD } from "@raycast/api";
import { errorMessage, switchSlot } from "./dock";

/** Headless switch: no HUD on success so repeated presses stay instant and quiet. */
export async function switchCommand(slot: number): Promise<void> {
  try {
    switchSlot(slot);
    await closeMainWindow();
  } catch (error) {
    await showHUD(`Dock slot ${slot}: ${errorMessage(error)}`);
  }
}
