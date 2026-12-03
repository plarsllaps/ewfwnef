# Running Daybreak Tech in a Local Nix Dev Environment

This project uses the browser's Canvas/MediaRecorder renderer for broadcast video encoding and Node.js 22 + Kokoro Neural TTS (`onnxruntime-node`) on the server—no FFmpeg or ImageMagick is required.

`flake.nix` and `shell.nix` provide:
- **Node.js 22** (`nodejs_22`), `python3`, and `pkg-config`
- **`LD_LIBRARY_PATH`** on Linux (`stdenv.cc.cc.lib` and `zlib`) so native `.node` addons (`onnxruntime-node` for Kokoro TTS, `sharp`, `@tailwindcss/oxide`, `lightningcss`, and `rolldown`) load cleanly on NixOS without needing `programs.nix-ld`

## Quick Start

1. Enter the Nix dev shell:
   ```bash
   # Works on default NixOS setups without experimental features:
   nix-shell

   # Or with Nix flakes enabled:
   nix develop
   # (if nix-command/flakes aren't enabled globally):
   nix --extra-experimental-features "nix-command flakes" develop
   ```
   Both shells set `LD_LIBRARY_PATH` and `ONNXRUNTIME_NODE_INSTALL_CUDA=skip` so `npm install` uses CPU ONNX Runtime cleanly without trying to download CUDA tarballs.

2. Create your `.env` file:
   ```bash
   cp -n .env.example .env
   ```
   Set `GEMINI_API_KEY` inside `.env`.

3. Install dependencies and start the studio:
   ```bash
   npm install
   npm run dev
   ```
   Or launch directly with flakes:
   ```bash
   nix run .
   ```
   To run the built production server locally:
   ```bash
   DAYBREAK_MODE=prod nix run .
   # or inside nix develop:
   npm run build && NODE_ENV=production npm run start
   ```

   If you ever want a full FHS sandbox on NixOS:
   ```bash
   nix run .#fhs
   ```

## Local Data & Model Cache

By default, studio state, rendered `.webm`/`.wav` files, and downloaded Kokoro ONNX weights are written under `./data` (`./data/models` for Kokoro). You can relocate them anytime with:
- `DAYBREAK_DATA_DIR`
- `DAYBREAK_MODEL_CACHE_DIR`
