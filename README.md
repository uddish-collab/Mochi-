# Mochi for Windows

Mochi is a small desktop companion for Windows. It stays at the top of your screen and keeps a floating companion, wardrobe, and to-do list close while you work.

![Mochi on Windows](screenshots/overview.png)

## Features

- Floating top-of-screen island with wake strip, compact/expanded states, and auto-close.
- Desktop Mochi mode: drag Mochi onto your desktop, customize seasonal outfits in the wardrobe, and interact with it.
- Built-in floating to-do list, compact settings panel, global shortcuts, and custom sounds.

## Install

Download the latest Windows installer from [Releases](https://github.com/uddish-collab/Mochi-/releases/latest). The setup executable installs for your Windows account. The MSI may require administrator access.

Mochi keeps its settings and app data in your Windows user profile.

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

## License

MIT License — see [LICENSE](LICENSE). Forked from [Coucou](https://github.com/Louis-CFM/coucou) by Louis Raillé.
