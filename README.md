# Local Text-to-Speech for LearnHarness (v0.4.3)

> **Version `0.4.3`** — Built and verified for [`amosblomqvist/learnharness`](https://github.com/amosblomqvist/learnharness) **v0.9.3** (commit [`721c1c04`](https://github.com/amosblomqvist/learnharness/commit/721c1c04)). If you report an issue on a newer LearnHarness release, please include your LearnHarness version/commit.

On-device neural text-to-speech for [LearnHarness](https://learnharness.ai) powered by **Kokoro v1.0** (full-precision FP32, Apache-2.0) and LearnHarness's bundled `sherpa-onnx-node` runtime. All speech is generated locally on the machine running LearnHarness — no API keys, no cloud calls, and no audio leaves your device.

## Features

- **Inline speaker controls** right where you read:
  - **Teacher explanations** — quiet speaker icon beside the side-question icon on every assistant message segment.
  - **Pending questions (built-in and plugin questions)** — dock speaker button in the stats bar, reading only the question, details, and multiple-choice options (A, B, C…) without reading your draft notes or hidden reference answers.
  - **Thinking & answered reference sections** — inline speaker icon on **Agent's thinking**, **Your thinking**, and answered plugin question **Reference answer** / **Explanation** disclosures without toggling collapse.
- **Session Top Bar & Selection controls**:
  - Compact top-bar playback control (**Read** / **Stop**) in teaching and practice sessions.
  - **Read aloud** action right beside **Ask** and **Cite** whenever you highlight tutor text.
- **Fast, natural audio**:
  - Full-precision FP32 **Kokoro v1.0** (`csukuangfj/kokoro-multi-lang-v1_0`, ~366 MB downloaded on demand from Settings with SHA-256 verification).
  - 17 curated US and UK English voices with on-demand **Play** previews directly inside Settings.
  - Custom English phonemizer (US/UK lexicons + morphological inflections + acronyms + rule-based fallback) plus Markdown/LaTeX/unit/number verbalization so technical prose reads naturally without dropped words.
  - Sentence-by-sentence streaming into gapless Web Audio playback with isolated worker execution, automatic idle unloading, and configurable speech **Volume** (`0%` muted to `300%` boosted with soft peak limiting).
- **Opt-in background pre-synthesis**:
  - Enable **Pre-synthesize audio** in plugin settings with a configurable **Keep recent clips** sliding window (default `5`, range `1–50`). New questions and explanations jump to the front of the line while the oldest cached clips drop off.

## Requirements & Tested Baseline

- LearnHarness **0.9.0** or newer (ships `sherpa-onnx-node` for on-device speech inference and native `ctx.ui` plugin controls).
- Built and verified against [`amosblomqvist/learnharness`](https://github.com/amosblomqvist/learnharness) **v0.9.3** (commit [`721c1c04`](https://github.com/amosblomqvist/learnharness/commit/721c1c04)).
- ~366 MB free disk space for the Kokoro v1.0 model (downloaded on demand from Settings; removable anytime).
- For Option 1 (Prebuilt ZIP): `curl` and `unzip` (Linux/macOS) or PowerShell (Windows).
- For Option 2 (Build from source): `git`, Node.js 22+, and `npm`.

## Installation

Find your LearnHarness **Plugins directory** in LearnHarness under **Settings → Community plugins** (for a standard git clone in your home folder, it is `$HOME/learnharness/data/plugins`).

### Option 1: Install from a Prebuilt Release ZIP (Recommended — no build tools needed)

#### Linux / macOS

Set `PLUGINS_DIR` on the first line if your LearnHarness folder is in a different location, then copy and paste the entire block:

```bash
PLUGINS_DIR="$HOME/learnharness/data/plugins"
mkdir -p "$PLUGINS_DIR"
curl -fsSL "https://github.com/Tyler-Jay-Stevahn/learnharness-local-tts/releases/download/v0.4.3/local-tts-0.4.3.zip" -o /tmp/local-tts.zip
rm -rf "$PLUGINS_DIR/local-tts/dist"
unzip -qo /tmp/local-tts.zip -d "$PLUGINS_DIR"
rm -f /tmp/local-tts.zip
```

#### Windows (PowerShell)

```powershell
$PluginsDir = "$HOME\learnharness\data\plugins"
New-Item -ItemType Directory -Force -Path $PluginsDir | Out-Null
$ZipPath = Join-Path $env:TEMP "local-tts.zip"
Invoke-WebRequest -Uri "https://github.com/Tyler-Jay-Stevahn/learnharness-local-tts/releases/download/v0.4.3/local-tts-0.4.3.zip" -OutFile $ZipPath
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue (Join-Path $PluginsDir "local-tts\dist")
Expand-Archive -Path $ZipPath -DestinationPath $PluginsDir -Force
Remove-Item -Force $ZipPath
```

### Option 2: Build and Install from Source

#### Linux / macOS

Set `PLUGINS_DIR` on the first line if your LearnHarness folder is in a different location, then copy and paste the entire block:

```bash
PLUGINS_DIR="$HOME/learnharness/data/plugins"
mkdir -p "$PLUGINS_DIR"
rm -rf /tmp/learnharness-local-tts
git clone --branch v0.4.3 --depth 1 https://github.com/Tyler-Jay-Stevahn/learnharness-local-tts.git /tmp/learnharness-local-tts
cd /tmp/learnharness-local-tts
npm ci
npm run install:local -- "$PLUGINS_DIR"
cd "$HOME"
rm -rf /tmp/learnharness-local-tts
```

#### Windows (PowerShell)

```powershell
$PluginsDir = "$HOME\learnharness\data\plugins"
New-Item -ItemType Directory -Force -Path $PluginsDir | Out-Null
$BuildDir = Join-Path $env:TEMP "learnharness-local-tts"
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $BuildDir
git clone --branch v0.4.3 --depth 1 https://github.com/Tyler-Jay-Stevahn/learnharness-local-tts.git $BuildDir
Push-Location $BuildDir
npm ci
npm run install:local -- "$PluginsDir"
Pop-Location
Remove-Item -Recurse -Force $BuildDir
```

### Enable and Download Kokoro v1.0

1. Open LearnHarness and go to **Settings → Community plugins**.
2. Enable **Community plugins** if it is off, click **Refresh**, and toggle **Local Text-to-Speech** on. *(If you are updating an already-loaded version, restart LearnHarness first.)*
3. Open **Settings → Local Text-to-Speech** and click **Download** next to **Kokoro v1.0** (~366 MB one-time download, verified with SHA-256).
4. Once the badge shows **Ready**, click the **Play** button beside **Voice** (or inside the voice list) to preview voices, pick your preferred speed, and optionally turn on **Pre-synthesize audio**.

> **Note:** Upgrading the plugin replaces only `local-tts/dist/` — your downloaded Kokoro model and saved settings in `local-tts/data/` are preserved.

## Packaging a Release ZIP (Maintainers)

```bash
npm run pack
```

This creates `release/local-tts-<version>.zip` (structured as `local-tts/dist/...` for LearnHarness's community plugin verifier) and prints its SHA-256 checksum.

## Credits & License

- **Created by:** Designed and implemented 100% by **Antigravity** (Google DeepMind).
- **Plugin license:** **MIT License** (see [LICENSE](LICENSE)).
- **Voice model:** [Kokoro-82M v1.0](https://huggingface.co/csukuangfj/kokoro-multi-lang-v1_0) (Apache-2.0), downloaded on demand into the plugin's `data/models/` directory.
- **Inference runtime:** Uses [sherpa-onnx-node](https://github.com/k2-fsa/sherpa-onnx) bundled with [LearnHarness](https://learnharness.ai).
