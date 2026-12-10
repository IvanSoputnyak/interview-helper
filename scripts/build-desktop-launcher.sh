#!/usr/bin/env bash
# Makes "Start Interview Helper.app" in a folder (default: the Desktop). Double-clicking it runs
# scripts/launch-interview-helper.sh from this repo and shows any failure in a macOS alert.
# Usage: build-desktop-launcher.sh [destination-folder]
#
# It is an AppleScript applet, not a bundle whose executable is a shell script: macOS blocks a script-only app from
# reading the Desktop folder (where this repo may live) without ever asking, while an applet gets the usual
# "would like to access files in your Desktop folder" prompt once.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
LAUNCH_SCRIPT="$ROOT_DIR/scripts/launch-interview-helper.sh"
DEST_DIR="${1:-$HOME/Desktop}"
LAUNCHER_NAME="Start Interview Helper"
LAUNCHER_ID="com.interviewhelper.launcher"
LAUNCHER_APP="$DEST_DIR/$LAUNCHER_NAME.app"
# Inside the applet's Resources; the applet runs it and shows what it prints on failure.
LAUNCHER_WRAPPER="start.sh"
# Apps opened from Finder get only /usr/bin:/bin:/usr/sbin:/sbin; Node usually lives in one of these.
NODE_DIRS="/usr/local/bin:/opt/homebrew/bin"

fail() {
  echo "$1" >&2
  exit 1
}

[[ -d "$DEST_DIR" ]] || fail "Destination folder does not exist: $DEST_DIR"

# Replaces only an earlier copy of this launcher, never another app that happens to have the same name.
if [[ -e "$LAUNCHER_APP" ]]; then
  existing_id="$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$LAUNCHER_APP/Contents/Info.plist" 2>/dev/null || true)"
  [[ "$existing_id" == "$LAUNCHER_ID" ]] || fail "$LAUNCHER_APP already exists and is not this launcher; not replacing it."
fi

# Built and signed in a staging folder, then moved into place: on an iCloud-synced Desktop, items directly on the
# Desktop carry Finder/File Provider attributes that cannot be removed and make codesign fail ("detritus not allowed").
# It also leaves an earlier launcher untouched if any step fails.
staging="$(mktemp -d)"
trap 'rm -rf "$staging"' EXIT
staged_app="$staging/$LAUNCHER_NAME.app"
applet_source="$staging/launcher.applescript"
cat >"$applet_source" <<APPLESCRIPT
on run
	try
		do shell script quoted form of (POSIX path of (path to resource "$LAUNCHER_WRAPPER"))
	on error failure
		display alert "Interview Helper could not start" message failure as critical
	end try
end run
APPLESCRIPT
osacompile -o "$staged_app" "$applet_source"

resources="$staged_app/Contents/Resources"
# printf %q quotes the repo path, so spaces, quotes or non-ASCII letters in it stay one argument.
{
  echo '#!/bin/bash'
  echo "# Made by $(basename "${BASH_SOURCE[0]}"); runs the Interview Helper launch script."
  printf 'launch_script=%q\n' "$LAUNCH_SCRIPT"
  printf 'export PATH="$PATH:%s"\n' "$NODE_DIRS"
  cat <<'WRAPPER'
if [[ ! -f "$launch_script" ]]; then
  echo "The interview-helper folder was moved or deleted. Run make desktop-icon from its new place." >&2
  exit 1
fi
exec /bin/bash "$launch_script"
WRAPPER
} >"$resources/$LAUNCHER_WRAPPER"
chmod +x "$resources/$LAUNCHER_WRAPPER"

plutil -replace CFBundleIdentifier -string "$LAUNCHER_ID" "$staged_app/Contents/Info.plist"
icon_name="$(/usr/libexec/PlistBuddy -c "Print :CFBundleIconFile" "$staged_app/Contents/Info.plist")"
bash "$ROOT_DIR/scripts/build-mac-icon.sh" "$resources/$icon_name.icns" >/dev/null

# The edits above break osacompile's signature, so sign again.
codesign --force --sign "$(bash "$ROOT_DIR/scripts/signing-identity.sh")" --timestamp=none "$staged_app"

rm -rf "$LAUNCHER_APP"
mv "$staged_app" "$LAUNCHER_APP"
# Finder caches icons per path; touching the bundle makes it show the new one.
touch "$LAUNCHER_APP"
echo "Created $LAUNCHER_APP"
