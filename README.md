# Drift

A private, Zen/Arc-style web browser built on Chromium (Electron).

- **Shields**: blocks ads, trackers and cookie banners (EasyList, EasyPrivacy, uBlock Origin lists), blocks third-party cookies, strips tracking parameters from links, sends Global Privacy Control.
- **Sidebar**: floating vertical tabs, pinned apps on top, workspaces with their own colors, Media / Downloads / History views. Collapses to a favicon strip and expands on hover.
- **Ctrl+T**: search box over a blurred page, with open tabs, top sites, history and suggestions.
- **Chrome extensions**: install from the Chrome Web Store; buttons appear at the top of the sidebar.
- **Island**: a black pill at the top center. It shows what's playing (hover or click for controls), and toasts and "Copied" notes grow out of it.
- **Screenshots**: `Ctrl+Shift+X`, right-click → Screenshot…, or the camera in the island: drag an area (or click for the whole page). It's copied to the clipboard, with a Save button.
- **Dev tools**: `Ctrl+D` opens a pill with phone/tablet views, rotate, a docked console and hard reload. Localhost / LAN / file:// pages (and device views) get an orange glow.
- **Memory saver**: idle background tabs unload after 30 minutes (configurable).
- **Settings**: `Ctrl+,` or the gear button.

## Download

Get the latest build from [Releases](https://github.com/agsid/drift-browser/releases/latest):

- **Windows**: `Drift-<version>-win.zip`. Unzip it and run `Drift.exe`.
- **Linux**: `Drift-<version>.AppImage`. Run `chmod +x Drift-*.AppImage`, then open it.

## Run from source

```sh
npm install
npm start
```

## Build

| Command | Output |
| --- | --- |
| `npm run install:linux` | Builds and installs for the current user (`~/.local/share/drift`, app menu entry, `drift` command) |
| `npm run dist:linux` | `dist/linux-unpacked/` |
| `npm run dist:win` | `dist/Drift-<version>-win.zip` (portable) and `dist/Drift Setup <version>.exe` (installer; needs Wine when built on Linux) |

## Layout

```
src/main/main.js        browser process: tabs, shields, extensions, settings, history
src/preload/            bridges between pages and the browser process
src/renderer/           sidebar UI, Ctrl+T box, new tab and settings pages
src/assets/icon.png     window icon
build/                  app icons and the Linux install script
```

User data (settings, history, filter cache) lives in `~/.config/Drift` (Linux) or `%APPDATA%\Drift` (Windows).
