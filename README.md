# Mochi for Windows

Mochi is a small desktop companion for Windows. It stays at the top of your screen, tracks your GitHub activity, opens VS Code, and keeps a floating companion and to-do list close while you work.

![Mochi on Windows](screenshots/overview.png)

## Features

- Track GitHub pull requests, review requests, CI checks, and contribution activity via GitHub CLI (`gh`).
- Open VS Code directly from the island.
- Keep Mochi on the desktop, customize outfits and colors, use a floating to-do list, and configure global shortcuts and custom sounds.

## Install

Download the latest Windows installer from [Releases](https://github.com/uddish-collab/Mochi-/releases/latest). The setup executable installs for your Windows account. The MSI may require administrator access.

Mochi keeps its settings and app data in your Windows user profile. The default island shows **VS Code** and **GitHub**:

- **VS Code** opens your editor directly from the island.
- **GitHub** is powered by GitHub CLI (`gh`). Its card offers **Add account**, an account picker for **Switch account**, and a confirmed account-specific **Log out**. GitHub authentication opens in Windows Terminal when available, or a separate console window otherwise. Use **Refresh** to reload repository stats, pull requests, review requests, CI, and contribution activity. GitHub CLI credentials remain in GitHub CLI's credential store and are never sent to the frontend.

## Build from source

Requirements: Windows 10 or later, Node.js 22, Rust with the MSVC toolchain, and Microsoft C++ Build Tools.

```powershell
git clone https://github.com/uddish-collab/Mochi-.git
cd Mochi-
npm ci
npm test
npm run pack
```

The release installers are written to `release/`. To run the app during development:

```powershell
npm run tauri dev
```
