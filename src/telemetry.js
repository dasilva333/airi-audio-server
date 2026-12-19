const fs = require('fs');
const { execFile } = require('child_process');

const MAX_REQUESTS = 50;
const GPU_CACHE_TTL_MS = 2000;

const SKIP_PATHS = new Set([
  '/',
  '/health',
  '/api/status',
  '/api/live',
  '/api/gpu',
  '/api/logs',
  '/favicon.ico'
]);

function classifySubsystem(reqPath) {
  if (!reqPath) return null;
  if (reqPath.startsWith('/v1/audio/speech')) return 'tts';
  if (reqPath.startsWith('/v1/audio/transcriptions') || reqPath.startsWith('/v1/audio/translations')) return 'asr';
  if (reqPath.startsWith('/v1/audio/music')) return 'music';
  if (reqPath.startsWith('/v1/audio/sfx')) return 'sfx';
  if (reqPath.startsWith('/v1/audio/voice-design')) return 'voice_design';
  if (reqPath.startsWith('/mcp')) return 'mcp';
  return null;
}

function emptySubsystem() {
  return {
    in_flight: 0,
    total_calls: 0,
    error_count: 0,
    last_used_at: null,
    last_duration_ms: null,
    last_status: null,
    last_model: null,
    last_caller: null
  };
}

function createTelemetry() {
  const recent = [];
  const subsystems = {
    tts: emptySubsystem(),
    asr: emptySubsystem(),
    music: emptySubsystem(),
    sfx: emptySubsystem(),
    voice_design: emptySubsystem(),
    mcp: emptySubsystem()
  };

  let gpuCache = null;
  let gpuCacheAt = 0;
  let gpuInFlight = null;

  function middleware(req, res, next) {
    const reqPath = (req.originalUrl || req.url || '').split('?')[0];
    if (SKIP_PATHS.has(reqPath)) return next();

    const start = Date.now();
    const subsystem = classifySubsystem(reqPath);
    const model = (req.body && typeof req.body.model === 'string') ? req.body.model : null;
    const rawIp = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '';
    const clientIp = String(rawIp).split(',')[0].trim().replace(/^::ffff:/, '');
    const caller = req.headers['x-client-app'] || req.headers['user-agent']?.slice(0, 32) || null;

    if (subsystem && subsystems[subsystem]) {
      subsystems[subsystem].in_flight += 1;
    }

    let finished = false;
    function done() {
      if (finished) return;
      finished = true;
      const durationMs = Date.now() - start;
      const status = res.statusCode || 0;
      const ts = new Date().toISOString();

      if (subsystem && subsystems[subsystem]) {
        const s = subsystems[subsystem];
        s.in_flight = Math.max(0, s.in_flight - 1);
        s.total_calls += 1;
        if (status >= 400) s.error_count += 1;
        s.last_used_at = ts;
        s.last_duration_ms = durationMs;
        s.last_status = status;
        if (model) s.last_model = model;
        s.last_caller = clientIp || caller;
      }

      recent.unshift({
        time: ts,
        method: req.method,
        path: reqPath,
        subsystem: subsystem || 'api',
        model: model || null,
        status,
        duration_ms: durationMs,
        client_ip: clientIp || null
      });
      if (recent.length > MAX_REQUESTS) recent.length = MAX_REQUESTS;
    }

    res.on('finish', done);
    res.on('close', done);
    next();
  }

  function queryGpu() {
    const now = Date.now();
    if (gpuCache && (now - gpuCacheAt) < GPU_CACHE_TTL_MS) {
      return Promise.resolve({ ...gpuCache, cached: true });
    }
    if (gpuInFlight) return gpuInFlight;

    gpuInFlight = new Promise((resolve) => {
      execFile(
        'nvidia-smi',
        [
          '--query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu,power.draw',
          '--format=csv,noheader,nounits'
        ],
        { timeout: 3000, windowsHide: true },
        (err, stdout, stderr) => {
          gpuInFlight = null;
          if (err) {
            resolve({
              available: false,
              error: err.message || String(stderr || 'nvidia-smi failed'),
              timestamp: new Date().toISOString()
            });
            return;
          }
          const line = String(stdout || '').trim().split(/\r?\n/)[0] || '';
          const parts = line.split(',').map((p) => p.trim());
          if (parts.length < 5) {
            resolve({
              available: false,
              error: 'Unexpected nvidia-smi output: ' + line,
              timestamp: new Date().toISOString()
            });
            return;
          }
          const num = (v) => {
            const n = parseFloat(v);
            return Number.isFinite(n) ? n : null;
          };
          const result = {
            available: true,
            cached: false,
            timestamp: new Date().toISOString(),
            name: parts[0],
            memory_used_mb: num(parts[1]),
            memory_total_mb: num(parts[2]),
            utilization_pct: num(parts[3]),
            temperature_c: num(parts[4]),
            power_w: parts.length >= 6 ? num(parts[5]) : null
          };
          gpuCache = result;
          gpuCacheAt = Date.now();
          resolve(result);
        }
      );
    });
    return gpuInFlight;
  }

  function readFileTail(filePath, maxLines = 80, maxBytes = 65536) {
    try {
      const stat = fs.statSync(filePath);
      const size = stat.size;
      const start = Math.max(0, size - maxBytes);
      const len = size - start;
      if (len <= 0) return { lines: [], size_bytes: size };
      const fd = fs.openSync(filePath, 'r');
      const buf = Buffer.alloc(len);
      try {
        fs.readSync(fd, buf, 0, len, start);
      } finally {
        fs.closeSync(fd);
      }
      const text = buf.toString('utf-8');
      const allLines = text.split(/\r?\n/);
      // If we started mid-file, drop the likely partial first line.
      if (start > 0 && allLines.length > 1) allLines.shift();
      const filtered = allLines.filter((l) => l.length > 0);
      return {
        lines: filtered.slice(-Math.min(Math.max(1, maxLines), 300)),
        size_bytes: size
      };
    } catch (e) {
      return { lines: [], error: e.message, size_bytes: 0 };
    }
  }

  function getSnapshot() {
    return {
      subsystems,
      recent_requests: recent
    };
  }

  return {
    middleware,
    queryGpu,
    readFileTail,
    getSnapshot
  };
}

module.exports = { createTelemetry };
