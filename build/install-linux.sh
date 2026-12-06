#!/bin/sh
# Installs the Linux AppImage (dist/Drift.AppImage) for the current user:
#   ~/.local/share/drift/Drift.AppImage   the app (it replaces this file itself when it updates)
#   ~/.local/bin/drift            launcher
#   app menu entry + icon
set -e
cd "$(dirname "$0")/.."
SRC="dist/Drift.AppImage"
[ -f "$SRC" ] || { echo "Build first: npm run dist:linux"; exit 1; }

APP="$HOME/.local/share/drift"
# Replacing the files under a running Drift makes it throw a JavaScript error when it's
# closed (its app.asar changed underneath it), so wait for it to be closed first.
running() { pgrep -f "^$APP/(drift|Drift.AppImage)( |$)" >/dev/null 2>&1; }
if running; then
  echo "Drift is running: close it to finish installing (waiting)..."
  while running; do sleep 1; done
fi
rm -rf "$APP"
mkdir -p "$APP" "$HOME/.local/bin" "$HOME/.local/share/applications" "$HOME/.local/share/icons/hicolor/512x512/apps"
cp "$SRC" "$APP/Drift.AppImage"
chmod +x "$APP/Drift.AppImage"
ln -sf "$APP/Drift.AppImage" "$HOME/.local/bin/drift"
cp build/icon.png "$HOME/.local/share/icons/hicolor/512x512/apps/drift.png"

cat > "$HOME/.local/share/applications/drift.desktop" <<DESKTOP
[Desktop Entry]
Name=Drift
GenericName=Web Browser
Comment=Private browser with built-in ad and tracker blocking
Exec=$APP/Drift.AppImage %U
Icon=drift
Terminal=false
Type=Application
Categories=Network;WebBrowser;
MimeType=text/html;x-scheme-handler/http;x-scheme-handler/https;
StartupWMClass=Drift
Actions=new-window;

[Desktop Action new-window]
Name=New Window
Exec=$APP/Drift.AppImage
DESKTOP

update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true
gtk-update-icon-cache -q "$HOME/.local/share/icons/hicolor" 2>/dev/null || true
echo "Installed Drift. Launch it from your app menu or run: drift"
