import { Action, ActionPanel, Icon, List, closeMainWindow, getPreferenceValues, showToast, Toast } from "@raycast/api";
import { useEffect, useState } from "react";
import { errorMessage, readSlots, switchSlot, type DockApp, type HudPreferences } from "./dock";

/** Number-row order: 1..N, then Finder as 0. */
const byKeyOrder = (a: DockApp, b: DockApp) => (a.slot === 0 ? 1 : b.slot === 0 ? -1 : a.slot - b.slot);

export default function Command() {
  const [slots, setSlots] = useState<DockApp[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    try {
      setSlots(readSlots().sort(byKeyOrder));
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);

  const activate = async (app: DockApp) => {
    try {
      switchSlot(app.slot, getPreferenceValues<HudPreferences>());
      await closeMainWindow();
    } catch (e) {
      await showToast({ style: Toast.Style.Failure, title: `Couldn't switch to ${app.name}`, message: errorMessage(e) });
    }
  };

  return (
    <List isLoading={slots === null && error === null} searchBarPlaceholder="Filter Dock apps by name or slot">
      {error !== null ? (
        <List.EmptyView icon={Icon.ExclamationMark} title="Couldn't read the Dock" description={error} />
      ) : null}
      {(slots ?? []).map((app) => (
        <List.Item
          key={`${app.slot}-${app.name}`}
          title={app.name}
          subtitle={app.path ?? undefined}
          icon={app.path ? { fileIcon: app.path } : Icon.AppWindow}
          keywords={[String(app.slot), ...(app.bundleId ? [app.bundleId] : [])]}
          accessories={[{ tag: String(app.slot), tooltip: app.slot <= 10 ? `Switch to Dock Slot ${app.slot}` : undefined }]}
          actions={
            <ActionPanel>
              <Action title={`Switch to ${app.name}`} icon={Icon.ArrowRight} onAction={() => activate(app)} />
              {app.path ? <Action.CopyToClipboard title="Copy Path" content={app.path} /> : null}
              {app.path ? <Action.ShowInFinder path={app.path} /> : null}
              {app.bundleId ? (
                <Action.CopyToClipboard
                  title="Copy Bundle Identifier"
                  content={app.bundleId}
                  shortcut={{ modifiers: ["cmd", "shift"], key: "c" }}
                />
              ) : null}
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}
