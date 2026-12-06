# Changelog

All notable changes to Drift. Drift shows the newest entry in Settings › About, and after it
updates itself it tells you what changed.

## 1.0.4

- Closing an Essential no longer removes it: it's unloaded and goes back to the page it was
  pinned with. Remove one with Ctrl+Shift+D (or right-click › Remove from Essentials).
- Essentials show when the collapsed sidebar expands on hover. While collapsed, a small star
  keeps their space, so the tabs never jump under your cursor.
- Settings uses clean line icons instead of emojis.

## 1.0.3

- Make the buddy yours: new Settings › Buddy section with body shape (ball, cube, pill,
  hexagon), eyes (slant, dots, squares, sleepy, tall) and body color. Changes show up right away.
- The pill is plain black again, with a soft white glow underneath that fades out smoothly
  instead of ending in a hard line. You can turn the glow off.

## 1.0.2

- Importing from other browsers works on Windows even while Chrome, Edge or Brave is open
  (they lock their history file there), and it tells you what to do if a browser still blocks it.
- Each browser in Settings › Import data now shows how much was imported, or what went wrong.
- History and bookmarks are imported separately, so a problem with one doesn't stop the other.
- The import list fits narrow windows instead of pushing the Import buttons off screen.
- Settings › About shows what's new, and Drift tells you when it has updated.
- New setting: choose whether Ctrl+T and the + button open the search popup or a new tab page
  (Settings › Tabs).
- The buddy sits on a soft purple-pink gradient instead of plain black.

## 1.0.1

- Drift updates itself: new versions download in the background and install the next time
  you close it. Settings › About shows the status and has a Check now button.
- Windows: one installer, `Drift-Setup.exe`, that installs for your user (no admin needed) and opens Drift.
- Buddy: a little ball with eyes at the top of the page that follows your cursor and shows the
  time. Hover it for the date, your next class, a focus timer and the screenshot button.
- Stretch break reminders (every 40 minutes by default, only while Drift is in front).
- Toasts grow out of the pill and wrap instead of getting cut off.
- School schedule: a class countdown pill and a new-tab card, with a Wilton High School preset
  or your School Schedule app's data.
- Password manager, locked with your system keyring (Windows: DPAPI, Linux: GNOME Keyring/KWallet).
  Import and export CSV files.
- Import history and bookmarks from Chrome, Brave, Edge, Vivaldi, Opera, Firefox, Zen and more.
  Your old bookmarks bar becomes Essentials.
- Area screenshots from the pill, the right-click menu or Ctrl+Shift+X.
- Sidebar: calmer animation, no jump when it expands on hover, no Essentials when collapsed.
- Fixed a JavaScript error popup when closing Drift.
- Fixed a possible black window on some Windows PCs (Drift falls back to software rendering
  and keeps a log at `%APPDATA%\Drift\drift.log`).

## 1.0.0

- First release: floating sidebar with vertical tabs, workspaces and Essentials, a command
  palette (Ctrl+T), built-in ad and tracker blocking, Chrome Web Store extensions, a media pill
  and a dark mode for every site.
