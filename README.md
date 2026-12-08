<div align="center">

<img src="docs/art/jarvis-orb.gif" width="160" alt="Jarvis orb">

<h1>Jarvis</h1>

<p>My personal desktop AI assistant — Live British voice, screen vision, desktop control, and a local second brain.</p>

<p>
<img alt="Platforms" src="https://img.shields.io/badge/Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-desktop-1f883d?style=flat-square">
<img alt="Voice" src="https://img.shields.io/badge/Gemini%20Live-British%20Jarvis-0969da?style=flat-square">
<img alt="License" src="https://img.shields.io/badge/license-AGPL--3.0-555?style=flat-square">
</p>

</div>

## Install

**Windows (PowerShell):**

```powershell
irm https://raw.githubusercontent.com/kanhaal/jarvis/main/get.ps1 | iex
```

**macOS / Linux:**

```bash
curl -fsSL https://raw.githubusercontent.com/kanhaal/jarvis/main/get.sh | bash
```

Or grab the latest installer from [Releases](https://github.com/kanhaal/jarvis/releases/latest).

## Setup

1. Get a free Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey).
2. Paste it into Jarvis once during setup. That single key covers chat, Live voice, and spoken replies.
3. Tap **Ctrl + Alt** (or **⌃ + ⌥** on macOS) to start or end a Live voice call.
4. Your second brain folder (`<Name> OS` on your Desktop) is created automatically on first run.
5. Example configs: [Live](docs/settings.live.example.json) · [Classic](docs/settings.classic.example.json).

## Features

- **Live British Jarvis voice** — real-time Gemini Live speech-to-speech, no extra voice keys required.
- **Screen vision & control** — sees your screen, draws/points on it, and acts in apps when you allow it.
- **Second brain** — local markdown notes (`_raw`, `_context`, `_research`, `projects`, `.agents/skills`) that Jarvis reads and remembers across sessions.
- **In-app auto-updates** — every push to `main` builds and signs a new Windows release, and Jarvis updates itself in-app.

## Build from source

```bash
git clone https://github.com/kanhaal/jarvis.git
cd jarvis/showcase/tauri
(cd sidecar && npm ci && npm test)
./build.sh
```

Requires Rust, Node.js 22+, and [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/).

## License & Credits

Licensed under [AGPL-3.0](LICENSE). Customized by [kanhaal](https://github.com/kanhaal), based on [Jarvis](https://github.com/EricTechPro/jarvis) by EricTechPro and [Roamies](https://github.com/kenkaiiii/roamies) by Ken Kai.
