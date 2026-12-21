#!/bin/bash

# Required parameters:
# @raycast.schemaVersion 1
# @raycast.title Dock Slot 10
# @raycast.mode silent

# Optional parameters:
# @raycast.packageName dockctl
# @raycast.icon 🔢
# @raycast.description Switch to the app in Dock slot 10 (slot 1 is Finder)
# @raycast.author yarden-zamir
# @raycast.authorURL https://github.com/Yarden-zamir

slot=10

for candidate in "$(command -v dockctl 2>/dev/null)" "$HOME/.local/bin/dockctl" /opt/homebrew/bin/dockctl /usr/local/bin/dockctl; do
  if [[ -n "$candidate" && -x "$candidate" ]]; then
    exec "$candidate" switch "$slot"
  fi
done

# dockctl is not installed: read the Dock plist directly. Slot 1 is Finder; pinned apps start at
# slot 2 and spacers are not numbered.
finder=/System/Library/CoreServices/Finder.app
if ((slot == 1)); then
  if [[ -n "${DOCKCTL_DRY_RUN:-}" && "${DOCKCTL_DRY_RUN}" != 0 ]]; then
    echo "/usr/bin/open $finder"
    exit 0
  fi
  exec /usr/bin/open "$finder"
fi
plist="${DOCKCTL_PLIST:-$HOME/Library/Preferences/com.apple.dock.plist}"
buddy=/usr/libexec/PlistBuddy
count=1
index=0
while type=$("$buddy" -c "Print :persistent-apps:$index:tile-type" "$plist" 2>/dev/null); do
  if [[ "$type" != *spacer* ]]; then
    count=$((count + 1))
    if ((count == slot)); then
      url=$("$buddy" -c "Print :persistent-apps:$index:tile-data:file-data:_CFURLString" "$plist")
      path=${url#file://}
      path=${path%/}
      path=$(printf '%b' "${path//%/\\x}")
      if [[ -n "${DOCKCTL_DRY_RUN:-}" && "${DOCKCTL_DRY_RUN}" != 0 ]]; then
        echo "/usr/bin/open $path"
        exit 0
      fi
      exec /usr/bin/open "$path"
    fi
  fi
  index=$((index + 1))
done

echo "Dock slot $slot is empty" >&2
exit 1
