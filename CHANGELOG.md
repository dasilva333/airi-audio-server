# Changelog

All notable changes to `airi-audio-server` are documented in this file.

---

## [1.3.0] - 2026-12-19

### 🚀 Highlights
- **Built-in Web Dashboard (`GET /`)**: Lightweight, zero-dependency dark UI for inspecting server health, configured models, capabilities, live subsystem activity, GPU/VRAM telemetry, logs, and TTS warm/unload controls — with all polling **defaulting to OFF** so it adds zero background overhead.

### ✨ Features & Enhancements
- **Two-tab layout (`src/dashboard.js`)**: **Overview** (TTS state, active voice, GPU queue, uptime/RSS, model inventory with on-disk size & `/v1/models` status, capabilities counts, Music LoRAs/jobs) and **Live & Controls** (on-demand `nvidia-smi` VRAM bar, subsystem activity table, last-50 request ring buffer, safe log tail viewer, and Warm/Unload TTS controls).
- **Zero-overhead telemetry middleware (`src/telemetry.js`)**: Tracks per-subsystem `in_flight`, `total_calls`, `error_count`, `last_used_at`, `last_duration_ms`, and `last_model`/`last_caller` in memory (skipping dashboard polling routes); caches `nvidia-smi` calls for 2s; byte-tails `server.log` safely without loading large files into RAM.
- **New introspection & control endpoints**: `GET /api/status`, `GET /api/live`, `GET /api/gpu`, `GET /api/logs?source=engine|server&lines=80`, `POST /api/control/warm`, and `POST /api/control/unload`.
- **Opt-in polling**: Separate toggles for **Live Monitor (5s)**, **Follow GPU**, and **Follow Logs** all default to OFF and auto-pause when the browser tab is hidden (`visibilitychange`).

---

## [1.2.0] - 2026-10-07

### 🚀 Highlights
- **Configurable GPU backend (CUDA / Vulkan / CPU)**: the inference backend is now selected from `config.json` (`gpu.backend`) or the `AIRI_GPU_BACKEND` env var, with `auto` preferring CUDA on NVIDIA and Vulkan otherwise. This enables AMD Radeon GPUs via the Vulkan build of `audio.cpp` while keeping the CUDA path unchanged.
- **No silent CPU fallback**: an unresolvable backend now raises a clear error instead of degrading to CPU.
- **Backend-aware tooling**: `audiocpp_server`/`audiocpp_cli` are resolved per backend, runtime library paths (CUDA toolkit / Vulkan SDK) are injected automatically, and `npm run gpu-info` reports the resolved backend, device and live `/health`.

### ✨ Features & Enhancements
- **Centralized GPU module (`src/gpu.js`)**: backend/device resolution, per-backend binary discovery (`bin/windows-vulkan/`, `build/windows-*-release/bin/`), Vulkan SDK detection (incl. a project-local `../VulkanSDK`), and CUDA runtime discovery that was previously duplicated across five files.
- **AMD / Vulkan support**: new `install-vulkan.bat`, `npm run build:vulkan`, and `docs/AMD_VULKAN.md`; uses the upstream `windows-vulkan-release` preset and the `audiocpp_server` target.
- **Local build helper (`tools/build-audio-cpp.js`, `npm run build:cuda|vulkan|cpu`)**: reports missing prerequisites explicitly instead of failing deep inside CMake.
- **Backend-aware engine & CLI tools**: `backend`/`device` are written into the generated `server.json`; CUDA-only session options are no longer sent to Vulkan/CPU; the ASR/SFX/Music/VoiceDesign tools pass `--backend`/`--device` (Music and VoiceDesign previously defaulted to CPU).
- **Diagnostics**: `/health` now exposes `backend`, `device`, `engine_exe`, `gpu_device` and `cpu_fallback_detected`; `npm run gpu-info` prints a full report.

### 🐞 Fixes
- GPU device names are captured strictly from `ggml_*` device-enumeration lines (no false positives from CUDA paths).
- A CPU backend request may reuse an existing CUDA/Vulkan build, since those builds also include the CPU backend.

---

## [1.1.0] - 2026-08-13

### 🚀 Highlights
- **Sub-Second Streaming TTS (~230ms TTFT)**: Integrated Server-Sent Events (SSE) incremental delivery for `audio.cpp` speech generation, bypassing upstream text splitting to preserve continuous sentence prosody.
- **Native Parakeet TDT ASR (Zero Python)**: Completely replaced the Python Whisper pipeline with `audio.cpp`'s native CUDA-accelerated `audiocpp_cli` running `parakeet_tdt`.
- **Process Safety & Hot-Swap Improvements**: Eliminated port-binding race conditions and state corruption during model and voice switching.

---

### ✨ Features & Enhancements

- **SSE Streaming Support (`POST /v1/audio/speech`)**:
  - Added support for `stream_format: "sse"` in request payloads.
  - Implemented `pcmToWav()` in `src/routes.js` to wrap raw PCM frames in standalone 44-byte WAV headers, allowing client-side `decodeAudioData` without MediaSource Extensions.
  - Implemented `engine.synthesizeStream()` in `src/engine.js` to parse newline-delimited SSE chunks from `audio.cpp` and stream them as `speech.audio.delta` events.
  - Added detailed timing metrics (`ttft_ms`, `total_ms`, and realtime multipliers) emitted in `speech.audio.done` and server logs.

- **Parakeet TDT ASR Integration**:
  - Replaced legacy Python/HuggingFace script in `src/stt.js` with `audiocpp_cli` executing `--task asr --family parakeet_tdt`.
  - Added FFmpeg pre-normalization (`normalizeAudioToWav`) for STT uploads so WebM, Opus, MP3, and other compressed browser recordings transcribe accurately without silent failures.
  - Updated `setup.js` to verify and auto-download `parakeet-tdt-0.6b-v3-q8_0.gguf` weights directly from HuggingFace.
  - Updated `install.bat` to verify and compile both `audiocpp_server.exe` and `audiocpp_cli.exe`.

- **Batch Voice Transcription Tool (`tools/transcribe-voices.js`)**:
  - Added `npm run transcribe-voices` to re-transcribe reference audio files in `voices/` and populate accurate `.txt` sidecars and `voice_vocabulary.json`.
  - Preserves known-good transcripts and prevents empty ASR results from overwriting valid transcripts.

- **Child Process Lifecycle & Hot-Swap Safety**:
  - Added `waitForExit()` to ensure terminating `audiocpp_server` processes release port 8080 before spawning replacement instances.
  - Detaches event listeners (`stdout`, `stderr`, `exit`) before terminating child processes so late async callbacks cannot wipe state on the active engine.

- **Configurable Idle Keepalive Warmer**:
  - Added `startKeepAlive()` / `stopKeepAlive()` to combat GPU power-state / CUDA memory paging cold starts.
  - Configured with `keep_alive_interval_ms: 0` (disabled by default) in `config.json` to prevent background inferences from colliding with parallel GPU workloads (e.g. ComfyUI).

- **OpenAI & AIRI Client Compatibility**:
  - `GET /v1/models` now advertises the ASR model in addition to TTS models.
  - `GET /v1/voices` wraps the voice array as `{ voices: [...] }` to align with AIRI chatterbox provider expectations.
  - Fixed voice ingestion archiving order in `src/voices.js` so source files are normalized before being moved to archive.

---

## [1.0.0] - Initial Release
- Initial release of `airi-audio-server` supporting `audio.cpp` and `whisper.cpp` with OpenAI-compatible API, Unified GPU Queue, and model management.
