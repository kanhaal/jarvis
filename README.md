<div align="center">

<img src="docs/art/jarvis-orb.gif" width="144" alt="Jarvis">

<h1>Jarvis</h1>

<p>Personal desktop AI assistant — real-time voice, vision, desktop control, and local memory.</p>

<p>
<img alt="Platforms" src="https://img.shields.io/badge/Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-080a0f?style=flat-square&labelColor=0d1119">
<img alt="Voices" src="https://img.shields.io/badge/J.A.R.V.I.S.%20%C2%B7%20Ultron%20%C2%B7%20E.D.I.T.H.-67e8f9?style=flat-square&labelColor=0d1119">
<img alt="License" src="https://img.shields.io/badge/AGPL--3.0-f5b942?style=flat-square&labelColor=0d1119">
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

Or download directly from [Releases](https://github.com/kanhaal/jarvis/releases/latest).

## Setup

1. Add a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey) during onboarding.
2. Tap **Ctrl + Alt** (or **⌃ + ⌥** on macOS) to start or end a Live call.
3. Choose **J.A.R.V.I.S.**, **Ultron**, or **E.D.I.T.H.** in **Speaking**.
4. Example configs: [Live](docs/settings.live.example.json) · [Classic](docs/settings.classic.example.json).

## Highlights

- **3 character voice presets** — J.A.R.V.I.S., Ultron, and E.D.I.T.H. with real-time Web Audio vocal FX in both Live and Classic modes, plus optional custom VoiceStudio / Fish Audio voice IDs for Classic.
- **Skydive real-time engine** — Gemini Live 1 & Duplex 1, 1 FPS delta-gated screen vision, and sub-50 ms speculative local commands.
- **VisionQuest UI** — minimalist dark obsidian glass interface across the Panel, Onboarding, Ask Bar, HUD, and live desktop orb.
- **Start & quit apps** — launch or close applications by voice, AI tool, panel quick actions, or CLI (`--start` / `--quit`).
- **Second brain & integrations** — local markdown notes, offline PDF search, Google Workspace bridge, Telegram bot, WhatsApp, and webhooks.
- **In-app auto-updates** — signed builds update directly inside the app.

## Build from source

```bash
git clone https://github.com/kanhaal/jarvis.git
cd jarvis/showcase/tauri
(cd sidecar && npm ci && npm test)
./build.sh
```

Requires Rust, Node.js 22+, and [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/).

## License

Licensed under [AGPL-3.0](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md).
