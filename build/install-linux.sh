#!/bin/sh
# Installs the Linux build (dist/linux-unpacked) for the current user:
#   ~/.local/share/drift          app files
#   ~/.local/bin/drift            launcher
#   app menu entry + icon
set -e
cd "$(dirname "$0")/.."
SRC=dist/linux-unpacked
[ -x "$SRC/drift" ] || { echo "Build first: npm run dist:linux"; exit 1; }

APP="$HOME/.local/share/drift"
# Replacing the files under a running Drift makes it throw a JavaScript error when it's
# closed (its app.asar changed underneath it), so wait for it to be closed first.
if pgrep -f "^$APP/drift" >/dev/null 2>&1; then
  echo "Drift is running: close it to finish installing (waiting)..."
  while pgrep -f "^$APP/drift" >/dev/null 2>&1; do sleep 1; done
fi
rm -rf "$APP"
mkdir -p "$APP" "$HOME/.local/bin" "$HOME/.local/share/applications" "$HOME/.local/share/icons/hicolor/512x512/apps"
cp -r "$SRC"/. "$APP"/
ln -sf "$APP/drift" "$HOME/.local/bin/drift"
cp build/icon.png "$HOME/.local/share/icons/hicolor/512x512/apps/drift.png"

cat > "$HOME/.local/share/applications/drift.desktop" <<DESKTOP
[Desktop Entry]
Name=Drift
GenericName=Web Browser
Comment=Private browser with built-in ad and tracker blocking
Exec=$APP/drift %U
Icon=drift
Terminal=false
Type=Application
Categories=Network;WebBrowser;
MimeType=text/html;x-scheme-handler/http;x-scheme-handler/https;
StartupWMClass=Drift
Actions=new-window;

[Desktop Action new-window]
Name=New Window
Exec=$APP/drift
DESKTOP

update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true
gtk-update-icon-cache -q "$HOME/.local/share/icons/hicolor" 2>/dev/null || true
echo "Installed Drift. Launch it from your app menu or run: drift"
