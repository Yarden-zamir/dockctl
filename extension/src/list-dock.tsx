import { Action, ActionPanel, Icon, List, closeMainWindow, getPreferenceValues, open, showToast, Toast } from "@raycast/api";
import { useEffect, useState } from "react";
import { errorMessage, readSlots, switchSlot, type DockApp, type HudPreferences } from "./dock";

/** Dock order: Finder at slot 1, then the pinned apps. */
const bySlot = (a: DockApp, b: DockApp) => a.slot - b.slot;

export default function Command() {
  const [slots, setSlots] = useState<DockApp[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    try {
      setSlots(readSlots().sort(bySlot));
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);

  const activate = async (app: DockApp) => {
    try {
      await switchSlot(app.slot, open, getPreferenceValues<HudPreferences>());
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
