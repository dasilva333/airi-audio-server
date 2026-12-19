const fs = require('fs');
const path = require('path');

function resolveModelPath(baseDir, rawPath) {
  if (!rawPath) return null;
  return path.isAbsolute(rawPath) ? rawPath : path.resolve(baseDir, rawPath);
}

function getSafePathInfo(targetPath) {
  if (!targetPath) return { exists: false, is_dir: false, size_mb: null };
  try {
    const stat = fs.statSync(targetPath);
    return {
      exists: true,
      is_dir: stat.isDirectory(),
      size_mb: stat.isFile() ? Math.round((stat.size / (1024 * 1024)) * 10) / 10 : null
    };
  } catch (e) {
    return { exists: false, is_dir: false, size_mb: null };
  }
}

function buildStatusSnapshot({ config, engine, gpuQueue, voiceDesigner, sfxEngine, serverDir, startedAt }) {
  const diag = engine.getDiagnostics();
  const installedSet = new Set(Array.isArray(config.installed_models) ? config.installed_models : []);
  const activeModel = engine.activeModel || null;
  const configuredModels = Object.entries(config.models || {}).map(([id, def]) => {
    const absPath = resolveModelPath(serverDir, def.path);
    const disk = getSafePathInfo(absPath);
    return {
      id,
      family: def.family || null,
      mode: def.mode || null,
      task: def.task || 'tts',
      path: def.path || null,
      listed: installedSet.has(id),
      on_disk: disk.exists,
      size_mb: disk.size_mb,
      is_dir: disk.is_dir,
      active: activeModel === id,
      warm: activeModel === id && Boolean(engine.isReady)
    };
  });

  const asrCfg = config.asr || null;
  const asrDisk = asrCfg ? getSafePathInfo(resolveModelPath(serverDir, asrCfg.model_path)) : { exists: false, size_mb: null };

  return {
    status: 'ok',
    timestamp: new Date().toISOString(),
    server: {
      pid: process.pid,
      node: process.version,
      port: config.port || 8095,
      host: config.host || '0.0.0.0',
      started_at: startedAt,
      uptime_sec: Math.floor(process.uptime()),
      rss_mb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10
    },
    engine: {
      ready: Boolean(engine.isReady),
      process_alive: Boolean(engine.process && !engine.process.killed),
      active_model: activeModel,
      default_model: engine.getDefaultModelId(),
      active_voice: engine.activeVoice || null,
      last_synthesis_at: engine.lastSynthesisAt ? new Date(engine.lastSynthesisAt).toISOString() : null,
      keep_alive_interval_ms: config.audio_cpp?.keep_alive_interval_ms ?? 0,
      backend: diag.backend,
      device: diag.device,
      gpu_device: diag.gpu_device,
      engine_exe: diag.engine_exe,
      cpu_fallback_detected: Boolean(diag.cpu_fallback_detected)
    },
    features: {
      voice_designer_ready: Boolean(voiceDesigner && voiceDesigner.isAvailable()),
      sfx_engine_ready: Boolean(sfxEngine && sfxEngine.isAvailable())
    },
    queue: {
      processing: Boolean(gpuQueue && gpuQueue.processing),
      pending: gpuQueue && Array.isArray(gpuQueue.queue) ? gpuQueue.queue.length : 0
    },
    asr: asrCfg ? {
      family: asrCfg.family || null,
      backend: asrCfg.backend || null,
      model_path: asrCfg.model_path || null,
      on_disk: asrDisk.exists,
      size_mb: asrDisk.size_mb
    } : null,
    models: configuredModels
  };
}

function renderDashboardHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>AIRI Audio Server</title>
  <style>
    :root {
      --bg: #0d1117;
      --panel: #161b22;
      --border: #30363d;
      --text: #e6edf3;
      --muted: #8b949e;
      --accent: #58a6ff;
      --ok: #3fb950;
      --warn: #d29922;
      --err: #f85149;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 18px 20px;
      font-family: var(--sans);
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
    }
    .wrap { max-width: 1120px; margin: 0 auto; }
    header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 14px;
    }
    h1 { font-size: 19px; margin: 0; display: flex; align-items: center; gap: 10px; }
    .sub { color: var(--muted); font-size: 12px; margin-top: 2px; }
    .controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .tabs {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-bottom: 14px;
      border-bottom: 1px solid var(--border);
      padding-bottom: 8px;
    }
    .tab-btn {
      background: transparent;
      color: var(--muted);
      border: 1px solid transparent;
      border-radius: 6px;
      padding: 6px 12px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    .tab-btn:hover { color: var(--text); background: var(--panel); }
    .tab-btn.active {
      color: var(--text);
      background: var(--panel);
      border-color: var(--border);
    }
    .tab-panel { display: none; }
    .tab-panel.active { display: block; }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      border: 1px solid var(--border);
      background: #0d1117;
      white-space: nowrap;
    }
    .pill.ok { color: var(--ok); border-color: rgba(63,185,80,.4); background: rgba(63,185,80,.1); }
    .pill.warn { color: var(--warn); border-color: rgba(210,153,34,.4); background: rgba(210,153,34,.1); }
    .pill.err { color: var(--err); border-color: rgba(248,81,73,.4); background: rgba(248,81,73,.1); }
    .pill.info { color: var(--accent); border-color: rgba(88,166,255,.4); background: rgba(88,166,255,.1); }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
    button, select {
      background: var(--panel);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 5px 10px;
      font-size: 12px;
      cursor: pointer;
    }
    button:hover, select:hover { border-color: var(--accent); }
    button.primary { border-color: rgba(88,166,255,.6); background: rgba(88,166,255,.14); color: var(--accent); }
    button.danger { border-color: rgba(248,81,73,.5); background: rgba(248,81,73,.12); color: var(--err); }
    button:disabled { opacity: .5; cursor: not-allowed; }
    label.toggle {
      font-size: 12px;
      color: var(--muted);
      display: inline-flex;
      align-items: center;
      gap: 5px;
      cursor: pointer;
      padding: 4px 8px;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--panel);
    }
    label.toggle.on { color: var(--ok); border-color: rgba(63,185,80,.45); background: rgba(63,185,80,.08); }
    .grid-kpi {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
      gap: 12px;
      margin-bottom: 14px;
    }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 13px 15px;
      margin-bottom: 14px;
    }
    .grid-kpi .card { margin-bottom: 0; }
    .kpi-label { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); }
    .kpi-val { font-size: 17px; font-weight: 600; margin-top: 3px; word-break: break-word; }
    .kpi-sub { font-size: 12px; color: var(--muted); margin-top: 2px; font-family: var(--mono); }
    h2 {
      font-size: 13px;
      margin: 0 0 10px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      color: var(--text);
    }
    h2 .meta { font-size: 12px; font-weight: 400; color: var(--muted); }
    h2 .actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    th, td { text-align: left; padding: 7px 9px; border-bottom: 1px solid rgba(48,54,61,.65); vertical-align: middle; }
    th { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); font-weight: 600; }
    tr:last-child td { border-bottom: none; }
    code, .mono { font-family: var(--mono); font-size: 12px; }
    .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
    @media (max-width: 820px) { .cols { grid-template-columns: 1fr; } }
    .cap-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: 8px; margin-bottom: 10px; }
    .cap-box { background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 7px 9px; }
    .cap-box .k { font-size: 11px; color: var(--muted); }
    .cap-box .v { font-size: 15px; font-weight: 600; font-family: var(--mono); }
    .links { display: flex; flex-wrap: wrap; gap: 6px; }
    a.ep {
      color: var(--accent);
      text-decoration: none;
      font-family: var(--mono);
      font-size: 11.5px;
      padding: 3px 7px;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--bg);
    }
    a.ep:hover { border-color: var(--accent); }
    .bar {
      height: 8px;
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 999px;
      overflow: hidden;
      margin-top: 6px;
    }
    .bar > div { height: 100%; background: var(--accent); transition: width .2s ease; }
    .bar > div.warn { background: var(--warn); }
    .bar > div.err { background: var(--err); }
    .log-box {
      background: #090d13;
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 10px;
      font-family: var(--mono);
      font-size: 11.5px;
      line-height: 1.45;
      color: #c9d1d9;
      max-height: 260px;
      overflow: auto;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .ctrl-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .toast { font-size: 12px; color: var(--muted); margin-left: 4px; }
    .toast.ok { color: var(--ok); }
    .toast.err { color: var(--err); }
    .empty { color: var(--muted); font-size: 12.5px; padding: 4px 0; }
    .scroll-table { max-height: 250px; overflow: auto; }
    footer { color: var(--muted); font-size: 11.5px; margin-top: 6px; padding-top: 10px; border-top: 1px solid var(--border); }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>AIRI Audio Server <span id="status-pill" class="pill warn"><span class="dot"></span>Connecting…</span></h1>
        <div class="sub" id="gpu-line">Loading runtime diagnostics…</div>
      </div>
      <div class="controls">
        <span class="sub" id="updated-at">—</span>
        <label class="toggle" id="live-label"><input type="checkbox" id="live-toggle" /> Live Monitor (5s)</label>
        <button id="refresh-btn">Refresh</button>
      </div>
    </header>

    <nav class="tabs">
      <button class="tab-btn active" data-tab="overview">Overview</button>
      <button class="tab-btn" data-tab="live">Live &amp; Controls</button>
      <span class="sub" style="margin-left:auto;">Polling defaults to OFF (zero background overhead)</span>
    </nav>

    <!-- TAB 1: OVERVIEW -->
    <section id="tab-overview" class="tab-panel active">
      <div class="grid-kpi">
        <div class="card">
          <div class="kpi-label">TTS Engine State</div>
          <div class="kpi-val" id="kpi-engine">—</div>
          <div class="kpi-sub" id="kpi-engine-sub">—</div>
        </div>
        <div class="card">
          <div class="kpi-label">Active Voice</div>
          <div class="kpi-val" id="kpi-voice">—</div>
          <div class="kpi-sub" id="kpi-last-synth">Last synth: —</div>
        </div>
        <div class="card">
          <div class="kpi-label">GPU Queue</div>
          <div class="kpi-val" id="kpi-queue">—</div>
          <div class="kpi-sub" id="kpi-features">VoiceGen / SFX: —</div>
        </div>
        <div class="card">
          <div class="kpi-label">Server Process</div>
          <div class="kpi-val" id="kpi-uptime">—</div>
          <div class="kpi-sub" id="kpi-proc">—</div>
        </div>
      </div>

      <div class="card">
        <h2>Configured Models <span class="meta">Warm state tracked for main TTS engine; other engines show activity in Live &amp; Controls</span></h2>
        <div style="overflow-x:auto;">
          <table>
            <thead>
              <tr>
                <th>Model ID</th>
                <th>Family</th>
                <th>Mode / Task</th>
                <th>On Disk</th>
                <th>/v1/models</th>
                <th>State</th>
              </tr>
            </thead>
            <tbody id="models-body"><tr><td colspan="6" class="empty">Loading…</td></tr></tbody>
          </table>
        </div>
      </div>

      <div class="cols">
        <div class="card">
          <h2>Capabilities <span class="meta">Live from /v1/capabilities</span></h2>
          <div class="cap-grid" id="cap-grid"></div>
          <div class="links">
            <a class="ep" href="/api/status" target="_blank">/api/status</a>
            <a class="ep" href="/api/live" target="_blank">/api/live</a>
            <a class="ep" href="/api/gpu" target="_blank">/api/gpu</a>
            <a class="ep" href="/api/logs" target="_blank">/api/logs</a>
            <a class="ep" href="/health" target="_blank">/health</a>
            <a class="ep" href="/v1/models" target="_blank">/v1/models</a>
            <a class="ep" href="/v1/voices" target="_blank">/v1/voices</a>
            <a class="ep" href="/v1/capabilities" target="_blank">/v1/capabilities</a>
          </div>
        </div>

        <div class="card">
          <h2>Music LoRAs &amp; Jobs <span class="meta" id="jobs-meta">—</span></h2>
          <div id="loras-box" class="empty">Loading…</div>
          <div style="height:10px;"></div>
          <div id="jobs-box" class="empty">Loading…</div>
        </div>
      </div>
    </section>

    <!-- TAB 2: LIVE & CONTROLS -->
    <section id="tab-live" class="tab-panel">
      <div class="cols">
        <div class="card">
          <h2>
            <span>GPU / VRAM Telemetry <span class="meta" id="gpu-updated">On-demand only</span></span>
            <span class="actions">
              <label class="toggle" id="gpu-follow-label"><input type="checkbox" id="gpu-follow" /> Follow GPU</label>
              <button id="gpu-query-btn">Query GPU</button>
            </span>
          </h2>
          <div id="gpu-body" class="empty">Click <strong>Query GPU</strong> (or enable <strong>Follow GPU</strong>) to run <code>nvidia-smi</code>. Nothing runs automatically.</div>
        </div>

        <div class="card">
          <h2>TTS Engine Controls <span class="meta">Safe lifecycle actions</span></h2>
          <div class="ctrl-row" style="margin-bottom:8px;">
            <select id="warm-model-select"></select>
            <button id="warm-btn" class="primary">Warm Model</button>
            <button id="unload-btn" class="danger">Unload TTS (Free VRAM)</button>
          </div>
          <div class="sub" id="ctrl-status">Idle. Warm loads the selected TTS model into VRAM; Unload stops the idle subprocess.</div>
        </div>
      </div>

      <div class="card">
        <h2>Subsystem Activity <span class="meta">In-memory middleware tracking (zero GPU overhead)</span></h2>
        <div style="overflow-x:auto;">
          <table>
            <thead>
              <tr>
                <th>Subsystem</th>
                <th>In-Flight</th>
                <th>Calls</th>
                <th>Errors</th>
                <th>Last Used</th>
                <th>Last Latency</th>
                <th>Last Model / Caller</th>
              </tr>
            </thead>
            <tbody id="subsystems-body"><tr><td colspan="7" class="empty">Open this tab and click Refresh to load.</td></tr></tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <h2>Recent Requests <span class="meta" id="req-meta">Last 50 API calls (polling endpoints excluded)</span></h2>
        <div class="scroll-table">
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Client</th>
                <th>Subsystem</th>
                <th>Request</th>
                <th>Model</th>
                <th>Status</th>
                <th>Latency</th>
              </tr>
            </thead>
            <tbody id="req-body"><tr><td colspan="7" class="empty">No requests recorded since server start.</td></tr></tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <h2>
          <span>Logs <span class="meta" id="log-meta">Manual load by default</span></span>
          <span class="actions">
            <select id="log-source">
              <option value="engine">engine.lastLogs (memory)</option>
              <option value="server">server.log (tail)</option>
            </select>
            <label class="toggle" id="log-follow-label"><input type="checkbox" id="log-follow" /> Follow Logs</label>
            <button id="log-load-btn">Load Logs</button>
          </span>
        </h2>
        <div id="log-box" class="log-box">Click "Load Logs" to inspect the log tail.</div>
      </div>
    </section>

    <footer>
      Phase 2 opt-in dashboard · Monitoring toggles default to <strong>OFF</strong> and pause automatically when this browser tab is hidden.
    </footer>
  </div>

  <script>
    var activeTab = 'overview';
    var overviewLoadedOnce = false;
    var liveLoadedOnce = false;
    var liveTimer = null;
    var gpuTimer = null;
    var logTimer = null;

    function esc(s) {
      return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function fmtUptime(sec) {
      sec = Number(sec || 0);
      var d = Math.floor(sec / 86400);
      var h = Math.floor((sec % 86400) / 3600);
      var m = Math.floor((sec % 3600) / 60);
      var s = sec % 60;
      if (d > 0) return d + 'd ' + h + 'h ' + m + 'm';
      if (h > 0) return h + 'h ' + m + 'm ' + s + 's';
      if (m > 0) return m + 'm ' + s + 's';
      return s + 's';
    }
    function fmtSize(mb) {
      if (mb == null) return '';
      if (mb >= 1024) return (mb / 1024).toFixed(2) + ' GB';
      return mb.toFixed(1) + ' MB';
    }
    function fmtAgo(iso) {
      if (!iso) return 'never';
      var ms = Date.now() - Date.parse(iso);
      if (isNaN(ms)) return iso;
      var s = Math.max(0, Math.floor(ms / 1000));
      if (s < 60) return s + 's ago';
      if (s < 3600) return Math.floor(s / 60) + 'm ago';
      return Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm ago';
    }
    function fmtTime(iso) {
      if (!iso) return '—';
      try { return new Date(iso).toLocaleTimeString(); } catch (e) { return iso; }
    }
    async function fetchJson(url, opts) {
      var r = await fetch(url, Object.assign({ cache: 'no-store' }, opts || {}));
      var data = await r.json();
      if (!r.ok) throw new Error(data.error || (url + ' HTTP ' + r.status));
      return data;
    }

    function updateHeaderStatus(st) {
      var pill = document.getElementById('status-pill');
      if (!st) {
        pill.className = 'pill err';
        pill.innerHTML = '<span class="dot"></span>ERROR';
        return;
      }
      var eng = st.engine || {};
      if (eng.ready) {
        pill.className = 'pill ok';
        pill.innerHTML = '<span class="dot"></span>ENGINE WARM';
      } else {
        pill.className = 'pill info';
        pill.innerHTML = '<span class="dot"></span>ONLINE · COLD';
      }
      document.getElementById('gpu-line').textContent =
        (eng.gpu_device || 'Unknown GPU') + ' · backend: ' + (eng.backend || 'none') +
        ' (device ' + (eng.device != null ? eng.device : '?') + ')' +
        (eng.cpu_fallback_detected ? ' · ⚠ CPU fallback detected' : '');
      document.getElementById('updated-at').textContent = 'Updated ' + new Date().toLocaleTimeString();
    }

    function populateModelSelect(models, defaultModel) {
      var sel = document.getElementById('warm-model-select');
      if (sel.options.length > 0) return;
      (models || []).filter(function (m) {
        return !m.task || m.task === 'tts';
      }).forEach(function (m) {
        var opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.id + (m.on_disk ? '' : ' (missing)');
        if (m.id === defaultModel) opt.selected = true;
        sel.appendChild(opt);
      });
    }

    async function refreshOverview() {
      try {
        var results = await Promise.allSettled([
          fetchJson('/api/status'),
          fetchJson('/v1/capabilities'),
          fetchJson('/v1/audio/music/loras'),
          fetchJson('/v1/audio/music/jobs')
        ]);
        var st = results[0].status === 'fulfilled' ? results[0].value : null;
        var caps = results[1].status === 'fulfilled' ? results[1].value : null;
        var loras = results[2].status === 'fulfilled' ? results[2].value : null;
        var jobs = results[3].status === 'fulfilled' ? results[3].value : null;

        updateHeaderStatus(st);
        if (!st) return;
        overviewLoadedOnce = true;

        var eng = st.engine || {};
        populateModelSelect(st.models, eng.active_model || eng.default_model);

        document.getElementById('kpi-engine').textContent = eng.ready ? 'Warm' : 'Cold / Idle';
        document.getElementById('kpi-engine-sub').textContent =
          eng.active_model ? ('active: ' + eng.active_model) : ('default: ' + (eng.default_model || 'none'));
        document.getElementById('kpi-voice').textContent = eng.active_voice || '—';
        document.getElementById('kpi-last-synth').textContent = 'Last synth: ' + fmtAgo(eng.last_synthesis_at);

        var q = st.queue || {};
        document.getElementById('kpi-queue').textContent = q.processing ? 'Busy (' + q.pending + ' waiting)' : 'Idle';
        var f = st.features || {};
        document.getElementById('kpi-features').textContent =
          'VoiceGen: ' + (f.voice_designer_ready ? 'ready' : 'off') + ' · SFX: ' + (f.sfx_engine_ready ? 'ready' : 'off');

        var srv = st.server || {};
        document.getElementById('kpi-uptime').textContent = fmtUptime(srv.uptime_sec);
        document.getElementById('kpi-proc').textContent = 'PID ' + srv.pid + ' · ' + srv.rss_mb + ' MB RSS · ' + srv.node;

        var rows = (st.models || []).map(function (m) {
          var diskBadge = m.on_disk
            ? '<span class="pill ok">present</span> ' + (m.size_mb != null ? '<span class="mono" style="color:var(--muted)">' + esc(fmtSize(m.size_mb)) + '</span>' : (m.is_dir ? '<span class="mono" style="color:var(--muted)">dir</span>' : ''))
            : '<span class="pill err">missing</span>';
          var listedBadge = m.listed ? '<span class="pill ok">yes</span>' : '<span class="pill">hidden</span>';
          var stateBadge = m.warm
            ? '<span class="pill ok"><span class="dot"></span>WARM</span>'
            : (m.active ? '<span class="pill warn">loading</span>' : '<span class="pill">cold / on-demand</span>');
          return '<tr>' +
            '<td><code>' + esc(m.id) + '</code></td>' +
            '<td>' + esc(m.family || '—') + '</td>' +
            '<td><code>' + esc((m.mode || '—') + ' / ' + (m.task || 'tts')) + '</code></td>' +
            '<td>' + diskBadge + '</td>' +
            '<td>' + listedBadge + '</td>' +
            '<td>' + stateBadge + '</td>' +
          '</tr>';
        });
        if (st.asr) {
          rows.push('<tr>' +
            '<td><code>asr (' + esc(st.asr.family || 'cli') + ')</code></td>' +
            '<td>' + esc(st.asr.family || '—') + '</td>' +
            '<td><code>cli / stt (' + esc(st.asr.backend || '?') + ')</code></td>' +
            '<td>' + (st.asr.on_disk ? '<span class="pill ok">present</span> <span class="mono" style="color:var(--muted)">' + esc(fmtSize(st.asr.size_mb)) + '</span>' : '<span class="pill err">missing</span>') + '</td>' +
            '<td><span class="pill">config.asr</span></td>' +
            '<td><span class="pill">per-call CLI</span></td>' +
          '</tr>');
        }
        document.getElementById('models-body').innerHTML = rows.join('') || '<tr><td colspan="6" class="empty">No models configured.</td></tr>';

        var capGrid = document.getElementById('cap-grid');
        if (caps) {
          capGrid.innerHTML = Object.keys(caps).map(function (k) {
            var v = caps[k];
            var n = Array.isArray(v) ? v.length : (v && typeof v === 'object' ? Object.keys(v).length : v);
            return '<div class="cap-box"><div class="k">' + esc(k) + '</div><div class="v">' + esc(n) + '</div></div>';
          }).join('');
        } else {
          capGrid.innerHTML = '<div class="empty">Failed to load /v1/capabilities</div>';
        }

        var loraList = (loras && Array.isArray(loras.data)) ? loras.data : [];
        document.getElementById('loras-box').innerHTML = loraList.length
          ? '<table><thead><tr><th>LoRA</th><th>Family / Stage</th><th>Size</th></tr></thead><tbody>' +
            loraList.map(function (l) {
              return '<tr><td><code>' + esc(l.id) + '</code></td><td>' + esc((l.family || '') + ' / ' + (l.stage || '')) + '</td><td class="mono">' + esc(l.size_mb != null ? l.size_mb + ' MB' : '—') + '</td></tr>';
            }).join('') + '</tbody></table>'
          : '<div class="empty">No music LoRAs found.</div>';

        var jobList = (jobs && Array.isArray(jobs.jobs)) ? jobs.jobs : [];
        document.getElementById('jobs-meta').textContent = loraList.length + ' LoRA(s) · ' + jobList.length + ' job(s)';
        document.getElementById('jobs-box').innerHTML = jobList.length
          ? '<table><thead><tr><th>Job</th><th>Status</th></tr></thead><tbody>' +
            jobList.slice(0, 8).map(function (j) {
              return '<tr><td><code>' + esc(j.id || j.job_id || '?') + '</code></td><td>' + esc(j.status || j.state || '?') + '</td></tr>';
            }).join('') + '</tbody></table>'
          : '<div class="empty">No active or queued music jobs.</div>';
      } catch (e) {
        updateHeaderStatus(null);
      }
    }

    async function refreshLive() {
      try {
        var data = await fetchJson('/api/live');
        liveLoadedOnce = true;
        updateHeaderStatus(data.status_summary);

        var subs = data.subsystems || {};
        var subKeys = ['tts', 'asr', 'music', 'sfx', 'voice_design', 'mcp'];
        document.getElementById('subsystems-body').innerHTML = subKeys.map(function (k) {
          var s = subs[k] || {};
          var flight = s.in_flight > 0
            ? '<span class="pill warn"><span class="dot"></span>' + s.in_flight + ' active</span>'
            : '<span class="mono" style="color:var(--muted)">0</span>';
          var errCell = s.error_count > 0
            ? '<span class="pill err">' + s.error_count + '</span>'
            : '<span class="mono" style="color:var(--muted)">0</span>';
          var info = [s.last_model, s.last_caller].filter(Boolean).join(' · ') || '—';
          return '<tr>' +
            '<td><code>' + esc(k) + '</code></td>' +
            '<td>' + flight + '</td>' +
            '<td class="mono">' + esc(s.total_calls || 0) + '</td>' +
            '<td>' + errCell + '</td>' +
            '<td class="mono">' + esc(fmtAgo(s.last_used_at)) + '</td>' +
            '<td class="mono">' + esc(s.last_duration_ms != null ? s.last_duration_ms + ' ms' : '—') + '</td>' +
            '<td class="mono" style="color:var(--muted)">' + esc(info) + '</td>' +
          '</tr>';
        }).join('');

        var reqs = data.recent_requests || [];
        document.getElementById('req-meta').textContent = reqs.length + ' recorded (last 50; polling excluded)';
        document.getElementById('req-body').innerHTML = reqs.length
          ? reqs.map(function (r) {
              var stCls = r.status >= 400 ? 'err' : (r.status >= 300 ? 'warn' : 'ok');
              return '<tr>' +
                '<td class="mono" style="color:var(--muted)">' + esc(fmtTime(r.time)) + '</td>' +
                '<td class="mono">' + esc(r.client_ip || '—') + '</td>' +
                '<td><code>' + esc(r.subsystem) + '</code></td>' +
                '<td><code>' + esc(r.method + ' ' + r.path) + '</code></td>' +
                '<td class="mono">' + esc(r.model || '—') + '</td>' +
                '<td><span class="pill ' + stCls + '">' + esc(r.status) + '</span></td>' +
                '<td class="mono">' + esc(r.duration_ms + ' ms') + '</td>' +
              '</tr>';
            }).join('')
          : '<tr><td colspan="7" class="empty">No API requests recorded since server start.</td></tr>';

        if (data.status_summary && data.status_summary.models) {
          populateModelSelect(data.status_summary.models, data.status_summary.engine.active_model || data.status_summary.engine.default_model);
        }
      } catch (e) {
        updateHeaderStatus(null);
      }
    }

    async function queryGpu() {
      var box = document.getElementById('gpu-body');
      var meta = document.getElementById('gpu-updated');
      try {
        var g = await fetchJson('/api/gpu');
        if (!g.available) {
          box.innerHTML = '<div class="empty">nvidia-smi unavailable: ' + esc(g.error || 'unknown') + '</div>';
          return;
        }
        var pct = g.memory_total_mb ? Math.min(100, Math.round((g.memory_used_mb / g.memory_total_mb) * 100)) : 0;
        var barCls = pct >= 90 ? 'err' : (pct >= 75 ? 'warn' : '');
        box.innerHTML =
          '<div style="display:flex;justify-content:space-between;font-size:13px;">' +
            '<strong>' + esc(g.name) + '</strong>' +
            '<span class="mono">' + esc(g.memory_used_mb) + ' / ' + esc(g.memory_total_mb) + ' MiB (' + pct + '%)</span>' +
          '</div>' +
          '<div class="bar"><div class="' + barCls + '" style="width:' + pct + '%"></div></div>' +
          '<div style="display:flex;gap:16px;flex-wrap:wrap;margin-top:8px;font-size:12px;color:var(--muted);" class="mono">' +
            '<span>Util: <strong style="color:var(--text)">' + esc(g.utilization_pct != null ? g.utilization_pct + '%' : '—') + '</strong></span>' +
            '<span>Temp: <strong style="color:var(--text)">' + esc(g.temperature_c != null ? g.temperature_c + '°C' : '—') + '</strong></span>' +
            '<span>Power: <strong style="color:var(--text)">' + esc(g.power_w != null ? g.power_w + ' W' : '—') + '</strong></span>' +
          '</div>';
        meta.textContent = 'Queried ' + new Date().toLocaleTimeString() + (g.cached ? ' (cached)' : '');
      } catch (e) {
        box.innerHTML = '<div class="empty">Error: ' + esc(e.message) + '</div>';
      }
    }

    async function loadLogs() {
      var src = document.getElementById('log-source').value;
      var box = document.getElementById('log-box');
      var meta = document.getElementById('log-meta');
      try {
        var d = await fetchJson('/api/logs?source=' + encodeURIComponent(src) + '&lines=80');
        var lines = d.lines || [];
        box.textContent = lines.length ? lines.join('\\n') : (d.note || 'No log lines yet.');
        box.scrollTop = box.scrollHeight;
        meta.textContent = src + ' · ' + lines.length + ' line(s) · ' + new Date().toLocaleTimeString() +
          (d.size_bytes != null ? (' · ' + (d.size_bytes / (1024 * 1024)).toFixed(1) + ' MB file') : '');
      } catch (e) {
        box.textContent = 'Error loading logs: ' + e.message;
      }
    }

    async function setCtrlMsg(msg, cls) {
      var el = document.getElementById('ctrl-status');
      el.className = 'sub ' + (cls || '');
      el.textContent = msg;
    }

    async function warmModel() {
      var model = document.getElementById('warm-model-select').value;
      if (!model) return;
      var btn = document.getElementById('warm-btn');
      btn.disabled = true;
      setCtrlMsg('Warming ' + model + '… (may take 10–30s)', '');
      try {
        var r = await fetchJson('/api/control/warm', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: model })
        });
        setCtrlMsg('Warmed ' + (r.active_model || model) + ' in ' + r.duration_ms + ' ms.', 'ok');
        await refreshLive();
        await refreshOverview();
      } catch (e) {
        setCtrlMsg('Warm failed: ' + e.message, 'err');
      } finally {
        btn.disabled = false;
      }
    }

    async function unloadEngine() {
      var btn = document.getElementById('unload-btn');
      btn.disabled = true;
      setCtrlMsg('Unloading TTS engine…', '');
      try {
        var r = await fetchJson('/api/control/unload', { method: 'POST' });
        setCtrlMsg(r.message || 'TTS engine unloaded.', 'ok');
        await refreshLive();
        await refreshOverview();
      } catch (e) {
        setCtrlMsg('Unload failed: ' + e.message, 'err');
      } finally {
        btn.disabled = false;
      }
    }

    function syncTimers() {
      if (liveTimer) { clearInterval(liveTimer); liveTimer = null; }
      if (gpuTimer) { clearInterval(gpuTimer); gpuTimer = null; }
      if (logTimer) { clearInterval(logTimer); logTimer = null; }

      var liveOn = document.getElementById('live-toggle').checked;
      var gpuOn = document.getElementById('gpu-follow').checked;
      var logOn = document.getElementById('log-follow').checked;
      document.getElementById('live-label').classList.toggle('on', liveOn);
      document.getElementById('gpu-follow-label').classList.toggle('on', gpuOn);
      document.getElementById('log-follow-label').classList.toggle('on', logOn);

      if (document.hidden) return;
      if (liveOn) {
        liveTimer = setInterval(function () {
          if (activeTab === 'overview') refreshOverview();
          else refreshLive();
        }, 5000);
      }
      if (gpuOn && activeTab === 'live') {
        gpuTimer = setInterval(queryGpu, 4000);
      }
      if (logOn && activeTab === 'live') {
        logTimer = setInterval(loadLogs, 3000);
      }
    }

    function switchTab(tab) {
      activeTab = tab;
      document.querySelectorAll('.tab-btn').forEach(function (b) {
        b.classList.toggle('active', b.getAttribute('data-tab') === tab);
      });
      document.getElementById('tab-overview').classList.toggle('active', tab === 'overview');
      document.getElementById('tab-live').classList.toggle('active', tab === 'live');
      if (tab === 'overview' && !overviewLoadedOnce) refreshOverview();
      if (tab === 'live' && !liveLoadedOnce) refreshLive();
      syncTimers();
    }

    document.querySelectorAll('.tab-btn').forEach(function (b) {
      b.addEventListener('click', function () { switchTab(b.getAttribute('data-tab')); });
    });
    document.getElementById('refresh-btn').addEventListener('click', function () {
      if (activeTab === 'overview') refreshOverview();
      else refreshLive();
    });
    document.getElementById('live-toggle').addEventListener('change', syncTimers);
    document.getElementById('gpu-follow').addEventListener('change', function () {
      if (this.checked) queryGpu();
      syncTimers();
    });
    document.getElementById('log-follow').addEventListener('change', function () {
      if (this.checked) loadLogs();
      syncTimers();
    });
    document.getElementById('gpu-query-btn').addEventListener('click', queryGpu);
    document.getElementById('log-load-btn').addEventListener('click', loadLogs);
    document.getElementById('log-source').addEventListener('change', loadLogs);
    document.getElementById('warm-btn').addEventListener('click', warmModel);
    document.getElementById('unload-btn').addEventListener('click', unloadEngine);
    document.addEventListener('visibilitychange', syncTimers);

    // Single initial snapshot on load; zero timers run until user opts in.
    refreshOverview();
  </script>
</body>
</html>`;
}

function mountDashboard(app, ctx) {
  const startedAt = new Date().toISOString();
  const serverLogPath = path.join(ctx.serverDir, 'server.log');
  const telemetry = ctx.telemetry;

  app.get('/api/status', (req, res) => {
    res.json(buildStatusSnapshot({ ...ctx, startedAt }));
  });

  app.get('/api/live', (req, res) => {
    const statusSummary = buildStatusSnapshot({ ...ctx, startedAt });
    const snap = telemetry ? telemetry.getSnapshot() : { subsystems: {}, recent_requests: [] };
    res.json({
      timestamp: new Date().toISOString(),
      status_summary: statusSummary,
      subsystems: snap.subsystems,
      recent_requests: snap.recent_requests
    });
  });

  app.get('/api/gpu', async (req, res) => {
    if (!telemetry) return res.json({ available: false, error: 'telemetry not configured' });
    const data = await telemetry.queryGpu();
    res.json(data);
  });

  app.get('/api/logs', (req, res) => {
    const source = req.query.source === 'server' ? 'server' : 'engine';
    const lines = Math.min(Math.max(10, parseInt(req.query.lines || '80', 10) || 80), 300);
    if (source === 'engine') {
      const engLogs = Array.isArray(ctx.engine.lastLogs) ? ctx.engine.lastLogs.slice(-lines) : [];
      return res.json({
        source: 'engine',
        lines: engLogs,
        note: engLogs.length ? null : 'Engine subprocess has no buffered logs yet (cold / not started).'
      });
    }
    if (!telemetry) return res.json({ source: 'server', lines: [], error: 'telemetry not configured' });
    const tail = telemetry.readFileTail(serverLogPath, lines);
    res.json({ source: 'server', ...tail });
  });

  app.post('/api/control/unload', (req, res) => {
    const wasRunning = Boolean(ctx.engine.process && !ctx.engine.process.killed);
    try {
      ctx.engine.stop();
      res.json({
        ok: true,
        was_running: wasRunning,
        message: wasRunning ? 'TTS engine stopped and VRAM released.' : 'TTS engine was already cold.'
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.post('/api/control/warm', async (req, res) => {
    const requested = req.body && typeof req.body.model === 'string' ? req.body.model.trim() : null;
    const modelId = requested || ctx.engine.getDefaultModelId();
    const models = ctx.config.models || {};
    if (!modelId || !models[modelId]) {
      return res.status(400).json({ ok: false, error: 'Unknown model: ' + (modelId || '(none)') });
    }
    const start = Date.now();
    try {
      const active = await ctx.gpuQueue.enqueue(() => ctx.engine.initialize(modelId));
      res.json({
        ok: true,
        active_model: active || modelId,
        duration_ms: Date.now() - start
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.get('/', (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(renderDashboardHtml());
  });
}

module.exports = { mountDashboard, buildStatusSnapshot, renderDashboardHtml };
