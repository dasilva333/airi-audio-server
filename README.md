# AIRI Audio Server 🎙️🚀

> **High-Performance, Zero-Python Node.js & C++ Audio Microservice for AIRI**

`airi-audio-server` is a lightweight, zero-Python Node.js microservice designed to serve C++ audio inference (`audio.cpp` C++ engine) with **OpenAI API compatibility**, **SSE Incremental Audio Streaming**, **Native Parakeet TDT ASR**, **Voice Discovery & Batch Transcription**, and **Unified GPU Task Queueing**.

---

## ⚡ Core Features & Architectural Innovations

1. **Incremental Audio Streaming over SSE (`stream_format: "sse"`)**:
   - `POST /v1/audio/speech` supports Server-Sent Events (SSE) streaming without requiring text splitting.
   - Emits base64-encoded, self-contained 44-byte WAV chunks (`pcmToWav`) in real time, dropping Time-To-First-Token (TTFT) to ~230ms while preserving 100% natural utterance prosody.
2. **Native Parakeet TDT ASR (`src/stt.js` & `tools/transcribe-voices.js`)**:
   - Runs `audiocpp_cli` with `Parakeet-TDT-0.6B-v3` on CUDA GPU for Speech-to-Text reference transcription and unloads immediately, keeping VRAM free for TTS synthesis.
   - Includes automatic FFmpeg normalization (WebM/Opus/MP3 -> 16kHz PCM WAV).
   - Batch voice transcript utility: `npm run transcribe-voices` rebuilds high-accuracy reference transcripts for all cloned voices to ensure peak zero-shot voice cloning fidelity.
3. **Zero-Compilation Out-Of-The-Box Execution**:
   - Ships with pre-compiled CUDA release binaries bundled in `bin/windows-cuda/`.
   - If a local `audio.cpp` build is not found, `engine.js` automatically falls back to the bundled C++ server binary.
4. **1-Click Verified Model Auto-Downloader**:
   - `setup.js` / `install.bat` automatically fetches 100% verified `.gguf` model weights (both TTS models and Parakeet TDT ASR) directly from HuggingFace with live progress tracking.
5. **Robust Child Process Hot-Swapping & Safety**:
   - Detaches all event handlers before killing terminating instances and explicitly awaits process exit before spawning replacements (`waitForExit`), preventing port 8080 collisions and race conditions during model/voice switches.
6. **Configurable Idle Keepalive Warmer**:
   - Optional lightweight ping to mitigate GPU power-state / CUDA paging cold-start delays.
   - **Default set to `0` (disabled)** so no background inferences run or compete when ComfyUI or other workloads run in parallel.
7. **Zero File Deletion Policy & Automatic Archiving**:
   - Voice reference files are **never deleted**. Replaced or updated voice files are automatically preserved with timestamped backups in `voices/archive/`.
8. **Shared Ingestion & Short Audio Normalization (`src/voices.js` & `src/ffmpeg.js`)**:
   - Converts uploaded audio clips to 24kHz mono PCM WAV via FFmpeg's high-precision SoXR resampler with triangular dithering (handling in-place normalization).
   - Requires an FFmpeg build with `libsoxr`; stereo is downmixed to mono rather than discarding either input channel.
   - Self-concatenates reference clips shorter than 1.5s to 3–5 seconds so zero-shot voice cloning never fails.
9. **Unified Serialized GPU Queue (`src/queue.js`)**: Single FIFO queue for all GPU tasks (TTS synthesis, STT transcriptions, voice registrations), preventing VRAM collisions.
10. **Real-Time Factor (RTF) Metrics & Headers**: Computes exact latency, audio duration, RTF, and real-time speed, returning them in custom HTTP headers (`X-Real-Time-Factor`, `X-Realtime-Speed`, `X-Synthesis-Latency-Ms`, `X-Audio-Duration-Sec`).

---

---

## 🖥️ AIRI Desktop & Voice Studio Integration

AIRI Audio Server seamlessly integrates as the high-speed local audio backend for **[Project AIRI](https://github.com/moeru-ai/airi)**, providing rich visual voice management, zero-shot cloning dropzones, and interactive synthesis playgrounds directly inside the desktop interface.

<p align="center">
  <img src="docs/media/voice_catalog_curation.png" alt="AIRI Voice Catalog & Curation Studio" width="100%" />
  <br>
  <em><strong>Voice Catalog & Curation Studio:</strong> Automatic discovery of voice presets and cloned voices, ground-truth transcript verification for acoustic alignment, and 1-click voice upload.</em>
</p>

<p align="center">
  <img src="docs/media/voice_settings_playground.png" alt="AIRI Voice Playground" width="100%" />
  <br>
  <em><strong>Voice Settings & Live Playground:</strong> Real-time neural speech model selection, speed multipliers, and interactive multi-voice / streaming TTS testing.</em>
</p>

<p align="center">
  <img src="docs/media/server_spawner_lifecycle.png" alt="Server Lifecycle & Process Spawner" width="100%" />
  <br>
  <em><strong>Desktop IPC Lifecycle Spawner:</strong> Automatic sidecar process spawning, remote SSH command hooks, and real-time connectivity status.</em>
</p>

---

## 🎙️ Official Supported TTS Models & 1-Click Auto-Downloader

AIRI Audio Server natively supports the following 6 core TTS models with **1-click automatic downloading**:

| # | Model Name | VRAM | Key Features | HuggingFace GGUF Link |
| :---: | :--- | :---: | :--- | :--- |
| **1** | **OmniVoice Q8_0** *(Recommended)* | ~1.12 GB | Zero-Shot Voice Cloning, Paralinguistic Expression Tags, 0.28 RTF | [`audio-cpp-gguf/OmniVoice-GGUF`](https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/main/OmniVoice-GGUF/omnivoice-q8_0.gguf) |
| **2** | **Higgs Audio v3 TTS Q8_0** | ~4.80 GB | 46 Native Paralinguistic Tags (`<|emotion:...|>`), Zero-Shot Voice Cloning, SSE Streaming | [`audio-cpp-gguf/Higgs-Audio-v3-TTS-4B-GGUF`](https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/main/Higgs-Audio-v3-TTS-4B-GGUF/higgs-audio-v3-tts-4b-q8_0.gguf) |
| **3** | **Fish Audio S2 Pro Q8_0** | ~6.31 GB | Dual-AR Fast Streaming Synthesis, Zero-Shot Voice Cloning, 1.25 RTF *(See [Q6_K & Q4_K Quant Recipe](docs/FISH_AUDIO_S2_PRO_QUANTIZATION_RECIPE.md) to save up to 1.82 GB VRAM)* | [`audio-cpp-gguf/Fish-Audio-S2-Pro-GGUF`](https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/main/Fish-Audio-S2-Pro-GGUF/fish-audio-s2-pro-q8_0.gguf) |
| **4** | **Chatterbox TTS Q8_0** | ~2.10 GB | High-Fidelity Expressive Speech Synthesis | [`audio-cpp-gguf/Chatterbox-GGUF`](https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/main/Chatterbox-GGUF/chatterbox-q8_0.gguf) |
| **5** | **MOSS TTS Local v1.5 Q8_0** | ~7.50 GB | Large Scale Multilingual Neural Speech Model | [`audio-cpp-gguf/MOSS-TTS-Local-v1.5-GGUF`](https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/main/MOSS-TTS-Local-v1.5-GGUF/moss-tts-local-v1.5-q8_0.gguf) |
| **6** | **Breeze TTS 2 Q8_0** | ~5.08 GB | Instruction-Conditioned Speech Synthesis, Voice Cloning & Design, Real-Time Streaming | [`audio-cpp-gguf/Breeze-TTS-2-GGUF`](https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/main/Breeze-TTS-2-GGUF/breeze-tts-2-q8_0.gguf) |

---

## 🧩 GPU Backends (CUDA / Vulkan / CPU)

The inference backend is fully configurable and never falls back to CPU silently.

```json
"gpu": {
  "backend": "auto",
  "device": 0,
  "vulkan_sdk_path": ""
}
```

- `auto` (default): **CUDA** when a real NVIDIA GPU is detected, otherwise **Vulkan** when a Vulkan-capable adapter is present (e.g. AMD Radeon), otherwise a hard error.
- Environment overrides: `AIRI_GPU_BACKEND=cuda|vulkan|cpu` and `AIRI_GPU_DEVICE=<index>`.
- The NVIDIA/CUDA path is unchanged: bundled binaries in `bin/windows-cuda/` keep working.
- **AMD users:** see [`docs/AMD_VULKAN.md`](docs/AMD_VULKAN.md) and run `install-vulkan.bat`.

Diagnose the selected backend and GPU device at any time:

```cmd
npm run gpu-info
```

---

## 🚀 1-Click Automated Setup

Double-click `install.bat` on Windows! The installer automatically:
1. Installs Node.js dependencies (`npm install`).
2. Verifies FFmpeg in system PATH (or offers automatic installation via `winget`).
3. Clones the official `audio.cpp` C++ engine repository if missing (`git clone https://github.com/0xShug0/audio.cpp`).
4. Detects your GPU backend and builds the matching `audio.cpp` release binaries (`audiocpp_server.exe`, `audiocpp_cli.exe`) — CUDA or Vulkan — reporting exactly which prerequisites are missing.
5. Launches the interactive model setup wizard (`node setup.js`), then prints GPU/backend diagnostics.

```cmd
install.bat
```

For an AMD Radeon GPU (Vulkan), use the dedicated installer instead:

```cmd
install-vulkan.bat
```

---

## 🛠️ Configuration Guide (`config.json`)

All configuration parameters are fully exposed and customizable in `config.json`:

```json
{
  "port": 8095,
  "host": "0.0.0.0",
  "gpu": {
    "backend": "auto",
    "device": 0,
    "vulkan_sdk_path": ""
  },
  "audio_cpp": {
    "server_exe": "",
    "working_dir": "../audio.cpp",
    "internal_port": 8080,
    "stream_frame_interval": 25,
    "keep_alive_interval_ms": 0
  },
  "asr": {
    "cli_exe": "",
    "model_path": "models/Citrinet-ASR-GGUF/citrinet-asr-q8_0.gguf",
    "family": "citrinet_asr",
    "backend": "auto"
  },
  "chatterbox_voices_dir": "../chatterbox/voices",
  "installed_models": [
    "higgs-audio-tts",
    "omnivoice-tts"
  ],
  "models": {
    "omnivoice-tts": {
      "family": "omnivoice",
      "path": "../audio.cpp/models/OmniVoice-GGUF/omnivoice-q8_0.gguf",
      "allow_unfiltered_tags": true
    },
    "fish-audio-tts": {
      "family": "fish_audio",
      "path": "../audio.cpp/models/Fish-Audio-S2-Pro-GGUF/fish-audio-s2-pro-q8_0.gguf",
      "allow_unfiltered_tags": true
    },
    "higgs-audio-tts": {
      "family": "higgs_audio_tts",
      "path": "../audio.cpp/models/Higgs-GGUF/higgs-audio-v3-tts-4b-q8_0.gguf",
      "allow_unfiltered_tags": true
    }
  }
}
```

---

## 🚀 Server Commands

### Start Server
```cmd
npm start
```
Starts `airi-audio-server` on `http://localhost:8095`.

### Run Model Setup Wizard
```cmd
npm run setup
```
*(or `npm run add-model`)*

### Install Generative Music Models (YuE 2 / MiniMax)
```cmd
npm run add-music
```
*(1-click downloader for YuE 2 3B Q4_0 GGUF, VAE, and AR LoRA cartridges)*

### Install Natural Voice Designer (MOSS-VoiceGenerator)
```cmd
npm run add-voicegen
```
*(1-click downloader for MOSS-VoiceGenerator GGUF to create voices directly from natural descriptions)*

### Install Sound Effects / SFX Engine (Stable Audio 3 Small SFX)
```cmd
npm run add-sfx
```
*(1-click downloader for Stable Audio 3 Small SFX GGUF for rapid 8-step sound effects & foley generation)*

### Batch Transcribe Reference Voices
```cmd
npm run transcribe-voices
```
*(Rebuilds accurate reference transcripts for all clips in `voices/` via Citrinet ASR)*

### GPU / Backend Diagnostics
```cmd
npm run gpu-info
```
*(Shows the resolved backend, GPU device, engine binary path, Vulkan SDK, and live `/health`)*

### Build the Engine for a Backend
```cmd
npm run build:vulkan
npm run build:cuda
npm run build:cpu
```
*(Builds `audiocpp_server` + `audiocpp_cli`, reporting missing prerequisites instead of failing silently)*

---

## 📡 API Endpoints

| Endpoint | Method | Description |
| :--- | :--- | :--- |
| `/health` | GET | Server health check probe (reports TTS, Voice Designer, and SFX engine readiness). |
| `/` | GET | Built-in web dashboard (**Overview** and **Live & Controls** tabs; all polling defaults to OFF). |
| `/api/status` | GET | Runtime snapshot: server PID/uptime/RSS, TTS engine state, GPU queue, configured models with on-disk size, and ASR status. |
| `/api/live` | GET | In-memory subsystem activity (`tts`, `asr`, `music`, `sfx`, `voice_design`, `mcp`) and last 50 API requests. |
| `/api/gpu` | GET | On-demand `nvidia-smi` telemetry (VRAM, utilization, temp, power; cached 2s). |
| `/api/logs` | GET | Log tail viewer (`?source=engine|server&lines=80`; reads only the tail bytes of `server.log`). |
| `/api/control/warm` | POST | Pre-warm a configured TTS model (`{ model }`) through the shared GPU queue. |
| `/api/control/unload` | POST | Stop the idle TTS subprocess to release VRAM. |
| `/v1/models` | GET | List installed TTS & ASR models (OpenAI compatible). |
| `/v1/voices` | GET | Discovered voice presets & custom cloned voices (`{ voices: [...] }`). |
| `/v1/capabilities` | GET | Capabilities manifest (TTS expression tags, Voice Design, SFX, and Music planning). |
| `/v1/audio/speech` | POST | Synthesize speech. Supports standard binary (OGG/WAV) or SSE streaming (`stream_format: "sse"`). |
| `/v1/audio/transcriptions` | POST | Transcribe audio files via native GPU Citrinet ASR. |
| `/v1/audio/voice-design` | POST | Synthesize custom voice personas directly from text descriptions (`instruct`, `text`, `save_as_voice`) via MOSS-VoiceGenerator. |
| `/v1/audio/sfx` | POST | Synthesize sound effects and foley (`prompt`, `duration_seconds`, `inference_steps`) via Stable Audio 3 Small SFX. |
| `/v1/audio/music` | POST | Synthesize full generative tracks via YuE 2 (48kHz stereo) or MiniMax Music 3. |
| `/v1/audio/music/plan` | POST | Fast symbolic ABC score planning (3-20s) for AIRI's Sound Studio / Music Room. |
| `/v1/audio/music/loras` | GET | List installed AR LoRA adapter cartridges with rank, size, tags, and metadata. |
| `/v1/audio/music/loras` | POST | Upload and install a pre-trained `.safetensors` LoRA adapter. |
| `/v1/audio/music/loras/:id` | DELETE | Archive or delete a LoRA cartridge. |
| `/v1/audio/music/loras/train` | POST | Start background LoRA fine-tuning run with reference audio stems or ABC datasets. |
| `/v1/audio/music/loras/jobs` | GET | Monitor active fine-tuning jobs (epochs, loss, progress %, ETA). |
| `/v1/audio/music/loras/jobs/:id/cancel` | POST | Abort an in-flight fine-tuning session. |

---

## 🔬 Production Insights & Benchmarks (Theory vs. Practice)

Field verification on an NVIDIA GeForce RTX 4070 Laptop GPU (8GB VRAM) revealed several important practical considerations:

1. **Stable Audio 3 Small SFX (`POST /v1/audio/sfx`)**:
   - **Theoretical Expectations**: Fast diffusion, low footprint.
   - **Empirical Reality**: Generates a 3.0s stereo sound effect in **10.59s** (8 rectified flow steps). Memory consumption sits at **~1.6 GB VRAM**, making it fully safe to run concurrently or sequentially without triggering CUDA out-of-memory errors on 8GB GPUs.
   - **Acoustics**: Native 44.1 kHz stereo audio with true stereo imaging and reverb tail.

2. **MOSS-VoiceGenerator (`POST /v1/audio/voice-design`)**:
   - **Theoretical Expectations**: Generates speech from instructions; decoding parameters require delicate tuning.
   - **Empirical Reality**: Generates a 5.84s utterance in **40.55s** (~6.9x RTF). Consumes **~3.8 GB VRAM**.
   - **Sampling Sensitivity**: Must use the curated decoding defaults (`audio_temperature=1.5`, `audio_top_p=0.6`, `audio_top_k=50`, `audio_repetition_penalty=1.1`). Generic TTS sampling presets cause the model to prematurely terminate on the first frame.
   - **Auto-Ingestion Pipeline**: Specifying `save_as_voice: "voice_id"` in the POST body normalizes the output to 24kHz mono PCM WAV, saves it into `voices/<voice_id>.wav`, writes the ground-truth text sidecar (`voices/<voice_id>.txt`), and automatically advertises the new voice to `GET /v1/voices` for instantaneous zero-shot voice cloning with OmniVoice, Higgs Audio, or Fish Audio!

3. **Unified Serialization (`src/queue.js`)**:
   - Both Voice Design and SFX commands are dispatched through the server's serialized FIFO GPU queue. This prevents VRAM thrashing when synthesis requests arrive while TTS or music generation is in progress.

---

## 📄 License
MIT License. Developed for AIRI.
