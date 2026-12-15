# Local Text-to-Speech for LearnHarness (Beta — v0.3.0)

> **Status: Beta (`v0.3.0`)** — Functional and tested locally, with further testing planned before a `1.0.0` release.

On-device neural text-to-speech for [LearnHarness](https://learnharness.ai) powered by **Kokoro v1.0** (full-precision FP32, Apache-2.0) and LearnHarness's bundled `sherpa-onnx-node` runtime. All speech is generated locally on the machine running LearnHarness — no API keys, no cloud calls, and no audio leaves your device.

## Features

- **Inline speaker controls** right where you read:
  - **Teacher explanations** — quiet speaker icon beside the side-question icon on every assistant message segment.
  - **Pending questions** — dock speaker button between **Dictate** and **Model**, reading only the question, details, and multiple-choice options (A, B, C…) without reading your draft notes.
  - **Thinking sections** — inline speaker icon on both **Agent's thinking** and **Your thinking** headers without toggling collapse.
- **Session Top Bar & Selection controls**:
  - Compact top-bar playback control (Read latest / Stop) in teaching and practice sessions.
  - **Read aloud** action right beside **Ask** and **Cite** whenever you highlight tutor text.
- **Fast, natural audio**:
  - Full-precision FP32 **Kokoro v1.0** (`csukuangfj/kokoro-multi-lang-v1_0`, ~366 MB downloaded on demand with SHA-256 verification).
  - 17 curated US and UK English voices with on-demand **Play** previews directly inside Settings.
  - Custom English phonemizer (US/UK lexicons + morphological inflections + acronyms + rule-based fallback) plus Markdown/LaTeX/unit/number verbalization so technical prose reads naturally without dropped words.
  - Sentence-by-sentence streaming into gapless Web Audio playback with isolated worker execution and automatic idle unloading.
- **Opt-in background pre-synthesis**:
  - Enable **Pre-synthesize audio** in plugin settings with a configurable **Keep recent clips** sliding window (default `5`, range `1–50`). New questions and explanations jump to the front of the line while the oldest cached clips drop off.

## Requirements & Tested Baseline

- LearnHarness **0.8.0** or newer (ships `sherpa-onnx-node` for on-device speech inference).
- Built and tested against [`amosblomqvist/learnharness`](https://github.com/amosblomqvist/learnharness) **v0.8.0** (`v0.8.0-81-gb7e133f7`, commit [`b7e133f7cd89beec2000abd5f5a6d512750fee02`](https://github.com/amosblomqvist/learnharness/commit/b7e133f7cd89beec2000abd5f5a6d512750fee02)).
- ~366 MB free disk space for the Kokoro v1.0 model (downloaded on demand from Settings).

## Installation

### From a GitHub Release ZIP (manual install)

1. Download `local-tts-<version>.zip` from the latest GitHub Release.
2. In LearnHarness, open **Settings → Community plugins**, enable **Community plugins**, and note the **Plugins directory** path.
3. Extract the ZIP into `<plugins-directory>/local-tts/dist/` so that `<plugins-directory>/local-tts/dist/manifest.json` exists.
4. Click **Refresh** in **Settings → Community plugins**, then enable **Local Text-to-Speech**.
5. Open **Local Text-to-Speech** settings and click **Download** next to **Kokoro v1.0**.

### Build from source

```bash
npm install
npm run build
npm run install:local -- "<path-to-learnharness-plugins-directory>"
```

To produce a release ZIP for GitHub Releases / the LearnHarness community catalog:

```bash
npm run pack
```

This creates `release/local-tts-<version>.zip` and prints its SHA-256 checksum.

## Credits & License

- **Created by:** Designed and implemented 100% by **Antigravity** (Google DeepMind).
- **Plugin license:** **MIT License** (see `LICENSE`).
- **Voice model:** [Kokoro-82M v1.0](https://huggingface.co/csukuangfj/kokoro-multi-lang-v1_0) (Apache-2.0), downloaded on demand into the plugin's `data/models/` directory.
- **Inference runtime:** Uses [sherpa-onnx-node](https://github.com/k2-fsa/sherpa-onnx) bundled with [LearnHarness](https://learnharness.ai).
