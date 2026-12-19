const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const express = require('express');
const cors = require('cors');

const configPath = process.env.AIRI_CONFIG ? path.resolve(process.env.AIRI_CONFIG) : path.join(__dirname, '../config.json');
const exampleConfigPath = path.join(__dirname, '../config.example.json');

function loadOrCreateConfig() {
  if (fs.existsSync(configPath)) {
    try {
      return JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    } catch (e) {
      console.error(`[AIRI Audio Server] Error parsing config.json: ${e.message}`);
      process.exit(1);
    }
  }

  // config.json does not exist. Check if we can run interactive setup wizard
  const isInteractive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  if (isInteractive) {
    console.log('[AIRI Audio Server] config.json not found. Launching setup wizard...\n');
    const setupScript = path.join(__dirname, '../setup.js');
    spawnSync(process.execPath, [setupScript], {
      stdio: 'inherit',
      env: { ...process.env, AIRI_CALLED_FROM_SERVER: '1' }
    });
    if (fs.existsSync(configPath)) {
      try {
        return JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      } catch (e) {}
    }
  }

  // If non-interactive or setup didn't finish, auto-create from config.example.json
  if (fs.existsSync(exampleConfigPath)) {
    console.log('[AIRI Audio Server] Initializing config.json from config.example.json template...');
    fs.copyFileSync(exampleConfigPath, configPath);
    return JSON.parse(fs.readFileSync(configPath, 'utf-8'));
  }

  throw new Error('Neither config.json nor config.example.json could be found.');
}

const config = loadOrCreateConfig();
const UnifiedGpuQueue = require('./queue');
const TextProcessor = require('./text');
const AudioCppEngine = require('./engine');
const VoiceManager = require('./voices');
const MusicEngine = require('./music');
const MusicService = require('./music_service');
const { mountMusicMcp } = require('./mcp_music');
const VoiceDesignerEngine = require('./voice_design');
const SfxEngine = require('./sfx');
const createRouter = require('./routes');

const app = express();
app.use(cors());
app.use(express.json());

// Phase 2 lightweight in-memory request/subsystem telemetry (zero GPU/disk polling)
const { createTelemetry } = require('./telemetry');
const telemetry = createTelemetry();
app.use(telemetry.middleware);

const voicesDir = path.join(__dirname, '../voices');
const vocabularyPath = path.join(voicesDir, 'voice_vocabulary.json');
const tagsCsvPath = path.join(__dirname, '../supported_tags.csv');

const gpuQueue = new UnifiedGpuQueue();
const textProcessor = new TextProcessor(tagsCsvPath);
const voiceManager = new VoiceManager(voicesDir, vocabularyPath, config.asr, config.chatterbox_voices_dir || '../chatterbox/voices', config);
const engine = new AudioCppEngine(config);
const musicEngine = new MusicEngine(config);
const musicService = new MusicService(musicEngine, gpuQueue, {
  libraryDir: path.join(__dirname, '../music_library'),
  port: config.port || 8095
});
const voiceDesigner = new VoiceDesignerEngine(config, voiceManager);
const sfxEngine = new SfxEngine(config);

const router = createRouter(engine, voiceManager, textProcessor, gpuQueue, config, musicEngine, voiceDesigner, sfxEngine, musicService);
app.use(router);

// MCP shares the same Express app and the same MusicService the REST routes use.
mountMusicMcp(app, musicService);

// Phase 1 introspection dashboard (GET / and GET /api/status)
const { mountDashboard } = require('./dashboard');
mountDashboard(app, { config, engine, gpuQueue, voiceDesigner, sfxEngine, telemetry, serverDir: path.join(__dirname, '..') });

// Global health check endpoint
app.get('/health', (req, res) => {
  const diag = engine.getDiagnostics();
  res.json({
    status: 'ok',
    engine_ready: engine.isReady,
    active_model: engine.activeModel || engine.getDefaultModelId(),
    backend: diag.backend,
    device: diag.device,
    engine_exe: diag.engine_exe,
    gpu_device: diag.gpu_device,
    cpu_fallback_detected: diag.cpu_fallback_detected,
    voice_designer_ready: voiceDesigner.isAvailable(),
    sfx_engine_ready: sfxEngine.isAvailable()
  });
});

const PORT = config.port || 8090;
const HOST = config.host || '0.0.0.0';

app.listen(PORT, HOST, () => {
  const diag = engine.getDiagnostics();
  console.log("=".repeat(60));
  console.log(`[AIRI Audio Server] Running on http://${HOST}:${PORT}`);
  console.log(`GPU Backend             : ${diag.backend || 'unresolved'} (device ${diag.device})`);
  console.log(`OpenAI Speech Endpoint  : http://localhost:${PORT}/v1/audio/speech`);
  console.log(`OpenAI Models Endpoint  : http://localhost:${PORT}/v1/models`);
  console.log(`Voice Discovery         : http://localhost:${PORT}/v1/voices`);
  console.log(`Capabilities Manifest   : http://localhost:${PORT}/v1/capabilities`);
  console.log(`Generative Music Engine : http://localhost:${PORT}/v1/audio/music`);
  console.log(`ABC Score Music Planner : http://localhost:${PORT}/v1/audio/music/plan`);
  console.log(`LoRA Cartridge Manager  : http://localhost:${PORT}/v1/audio/music/loras`);
  console.log(`Music Job & Library API : http://localhost:${PORT}/v1/audio/music/jobs`);
  console.log(`MCP (Streamable HTTP)   : http://localhost:${PORT}/mcp`);
  console.log(`Voice Designer Endpoint : http://localhost:${PORT}/v1/audio/voice-design`);
  console.log(`Sound Effects (SFX)     : http://localhost:${PORT}/v1/audio/sfx`);
  console.log("=".repeat(60));
});

// Cleanup process on shutdown
process.on('SIGINT', () => {
  console.log('[AIRI Server] Gracefully shutting down...');
  engine.stop();
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('[AIRI Server] Gracefully shutting down...');
  engine.stop();
  process.exit(0);
});
