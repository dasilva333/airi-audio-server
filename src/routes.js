const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { convertWavToOgg, normalizeAudioToWav } = require('./ffmpeg');
const { transcribeAudio, transcribeAudioWithWords } = require('./stt');

const upload = multer({ dest: path.join(__dirname, '../temp_uploads') });

/**
 * Wrap raw PCM in a self-contained WAV container.
 *
 * Each streamed chunk is emitted as a complete WAV rather than a slice of one, so a
 * browser client can decodeAudioData() every chunk on its own and schedule them in
 * sequence. Slices of a single WAV would need MediaSource to play.
 */
function pcmToWav(pcmBuffer, sampleRate = 24000, channels = 1, bitsPerSample = 16) {
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const header = Buffer.alloc(44);

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);           // PCM fmt chunk size
  header.writeUInt16LE(1, 20);            // audio format: PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmBuffer.length, 40);

  return Buffer.concat([header, pcmBuffer]);
}

function parseWavDuration(buffer) {
  if (buffer.length < 44) return 0;
  const byteRate = buffer.readUInt32LE(28);
  if (byteRate === 0) return 0;
  return (buffer.length - 44) / byteRate;
}

function createRouter(engine, voiceManager, textProcessor, gpuQueue, config, musicEngine = null, voiceDesigner = null, sfxEngine = null, musicService = null) {
  const router = express.Router();

  // GET /v1/models (OpenAI Specification)
  router.get('/v1/models', (req, res) => {
    const installed = config.installed_models || Object.keys(config.models);
    const ids = [...installed];

    // Advertise the ASR model too. OpenAI-compatible STT clients pick a transcription
    // model from this list, and AIRI filters it for ids containing whisper/stt/asr/
    // transcription, so a TTS-only catalog leaves its model picker empty.
    if (config.asr && config.asr.model_path) {
      ids.push(config.asr.model_id || 'citrinet-asr');
    }

    res.json({
      object: 'list',
      data: ids.map(id => ({
        id: id,
        object: 'model',
        created: 1700000000,
        owned_by: 'airi'
      }))
    });
  });

  // GET Voice Discovery Waterfall (/v1/voices, /v1/audio/voices, /voices)
  // AIRI reads `data.voices`, so the list is wrapped rather than returned as a bare array.
  const handleListVoices = (req, res) => {
    res.json({ voices: voiceManager.listVoiceObjects() });
  };
  router.get('/v1/voices', handleListVoices);
  router.get('/v1/audio/voices', handleListVoices);
  router.get('/voices', handleListVoices);

  // GET Capabilities Manifest (/v1/capabilities, /chatterbox/capabilities)
  const handleCapabilities = (req, res) => {
    res.json({
      voices: voiceManager.listVoices(),
      profiles: [],
      modes: config.installed_models || Object.keys(config.models),
      speech: {
        supportsPresets: false,
        supportsExpressionTags: true,
        supportsMannerisms: false,
        supportsVoiceCloning: true,
        supportsVoiceUpload: true,
        supportsReferenceText: true,
        allowedAudioFormats: ['.wav', '.mp3', '.ogg', '.m4a', '.flac'],
        expressionTags: [
          { category: "emotion", tag: "question-en", description: "OmniVoice: English question intonation" },
          { category: "emotion", tag: "sigh", description: "OmniVoice: Native sigh" },
          { category: "emotion", tag: "laughter", description: "OmniVoice: Native laughter" },
          { category: "emotion", tag: "surprise-oh", description: "OmniVoice: Surprised oh" },
          { category: "emotion", tag: "confirmation-en", description: "OmniVoice: English confirmation" }
        ],
        mannerisms: []
      },
      voice_design: {
        supported: true,
        model: 'moss-voicegen',
        family: 'moss_voicegen',
        languages: ['English', 'Chinese'],
        sample_rate: 24000,
        supports_auto_ingest: true,
        default_params: {
          audio_temperature: 1.5,
          audio_top_p: 0.6,
          audio_top_k: 50,
          audio_repetition_penalty: 1.1
        }
      },
      sfx: {
        supported: true,
        model: 'stable-audio-3-small-sfx',
        family: 'stable_audio',
        sample_rate: 44100,
        default_duration_seconds: 6,
        default_inference_steps: 8
      },
      music: {
        supported: true,
        models: ['yue-2', 'minimax-music3'],
        planning: {
          supported: true,
          formats: ['abc'],
          cot_modes: ['full', 'melody', 'off']
        },
        adapters: {
          supports_lora: true,
          default_lora: 'ar_lora_inst_v3abc'
        },
        sample_rates: {
          'yue-2': 48000,
          'minimax-music3': 44100
        }
      },
      mcp: musicService
        ? {
            transport: 'streamable-http',
            url: `${req.protocol}://${req.get('host')}/mcp`
          }
        : { transport: null, url: null }
    });
  };
  router.get('/v1/capabilities', handleCapabilities);
  router.get('/chatterbox/capabilities', handleCapabilities);

  // POST /v1/voices & /v1/audio/voices (Custom Voice Registration Endpoint)
  // Accepts multipart file upload under 'audio', 'file', or 'voice' field names
  const voiceUploadMiddleware = upload.fields([
    { name: 'audio', maxCount: 1 },
    { name: 'file', maxCount: 1 },
    { name: 'voice', maxCount: 1 }
  ]);

  const handleRegisterVoice = async (req, res) => {
    const uploadedFile = (req.files && (req.files['audio']?.[0] || req.files['file']?.[0] || req.files['voice']?.[0])) || req.file;
    try {
      if (!uploadedFile) {
        return res.status(400).json({ error: { message: "No audio file uploaded. Supported fields: 'audio', 'file', 'voice'." } });
      }
      const rawVoiceId = req.body.voice_id || req.body.name || path.basename(uploadedFile.originalname, path.extname(uploadedFile.originalname));
      const cleanVoiceId = rawVoiceId.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
      const userProvidedTranscript = req.body.reference_text || req.body.transcript || null;

      const result = await gpuQueue.enqueue(async () => {
        return await voiceManager.ingestVoiceAudio(uploadedFile.path, cleanVoiceId, userProvidedTranscript);
      });

      try { fs.unlinkSync(uploadedFile.path); } catch (e) {}

      res.status(201).json({
        status: 'registered',
        voice_id: cleanVoiceId,
        file: result.file,
        transcript: result.transcript || '',
        has_transcript: Boolean(result.has_transcript)
      });
    } catch (err) {
      console.error(`[Voice Register Error] ${err.stack || err.message}`);
      try { if (uploadedFile) fs.unlinkSync(uploadedFile.path); } catch (e) {}
      res.status(500).json({ error: { message: err.message, stack: err.stack } });
    }
  };
  router.post('/v1/voices', voiceUploadMiddleware, handleRegisterVoice);
  router.post('/v1/audio/voices', voiceUploadMiddleware, handleRegisterVoice);

  // PUT /v1/voices/:voiceId/transcript (Update or curate reference text)
  router.put('/v1/voices/:voiceId/transcript', async (req, res) => {
    try {
      const rawVoiceId = req.params.voiceId;
      const cleanVoiceId = rawVoiceId.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
      const transcript = req.body.reference_text ?? req.body.transcript ?? '';

      const updated = voiceManager.updateVoiceTranscript(cleanVoiceId, transcript);
      res.json(updated);
    } catch (err) {
      console.error(`[Voice Transcript Error] ${err.message}`);
      res.status(400).json({ error: { message: err.message } });
    }
  });

  // DELETE /v1/voices/:voiceId (Archive voice and prune vocabulary)
  router.delete('/v1/voices/:voiceId', async (req, res) => {
    try {
      const rawVoiceId = req.params.voiceId;
      const cleanVoiceId = rawVoiceId.toLowerCase().replace(/[^a-z0-9_-]/g, '_');

      const deleted = voiceManager.deleteVoice(cleanVoiceId);
      res.json(deleted);
    } catch (err) {
      console.error(`[Voice Delete Error] ${err.message}`);
      res.status(400).json({ error: { message: err.message } });
    }
  });

  // GET /v1/voices/:voiceId/audio (Stream reference audio for preview)
  router.get('/v1/voices/:voiceId/audio', (req, res) => {
    try {
      const rawVoiceId = req.params.voiceId;
      const cleanVoiceId = rawVoiceId.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
      const file = voiceManager.getVoiceFile(cleanVoiceId);

      if (!file || !fs.existsSync(file)) {
        return res.status(404).json({ error: { message: `Voice audio not found for '${cleanVoiceId}'` } });
      }

      const ext = path.extname(file).toLowerCase();
      const mimeMap = {
        '.wav': 'audio/wav',
        '.mp3': 'audio/mpeg',
        '.ogg': 'audio/ogg',
        '.m4a': 'audio/mp4',
        '.flac': 'audio/flac'
      };

      res.setHeader('Content-Type', mimeMap[ext] || 'audio/wav');
      const stream = fs.createReadStream(file);
      stream.pipe(res);
    } catch (err) {
      console.error(`[Voice Audio Error] ${err.message}`);
      res.status(500).json({ error: { message: err.message } });
    }
  });

  // POST /v1/audio/transcriptions (OpenAI Speech-to-Text Endpoint)
  router.post('/v1/audio/transcriptions', upload.single('file'), async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: { message: "No audio file provided." } });
      }
      // The ASR engine only reads PCM WAV, and clients commonly upload WebM/Opus or
      // MP3, which it decodes as silence. Normalize first so any browser-recorded
      // format transcribes instead of silently returning an empty string.
      const normalizedPath = `${req.file.path}.wav`;
      let transcript = '';
      try {
        await normalizeAudioToWav(req.file.path, normalizedPath);
        const language = (req.body && (req.body.language || req.body.lang)) || undefined;
        const numBeams = (req.body && (req.body.num_beams || req.body.numBeams)) || undefined;
        const wantTimestamps = !!(req.body && (req.body.return_timestamps === 'true' || req.body.return_timestamps === true || req.body.returnTimestamps === 'true' || req.body.returnTimestamps === true));
        const alignText = (req.body && req.body.task === 'align' && typeof req.body.text === 'string' && req.body.text.trim()) ? req.body.text : '';
        if (alignText) {
          const aligned = await gpuQueue.enqueue(async () => {
            return await transcribeAudioWithWords(normalizedPath, config.asr, config, { language, numBeams, alignText: alignText });
          });
          transcript = aligned.text;
          try {
            res.setHeader('X-Word-Timings', JSON.stringify(aligned.words || []));
          } catch (e) {
            console.warn('[STT] Failed to set X-Word-Timings header: ' + e.message);
          }
        } else if (wantTimestamps) {
          const withWords = await gpuQueue.enqueue(async () => {
            return await transcribeAudioWithWords(normalizedPath, config.asr, config, { language, numBeams });
          });
          transcript = withWords.text;
          try {
            res.setHeader('X-Word-Timings', JSON.stringify(withWords.words || []));
          } catch (e) {
            console.warn('[STT] Failed to set X-Word-Timings header: ' + e.message);
          }
        } else {
          transcript = await gpuQueue.enqueue(async () => {
            return await transcribeAudio(normalizedPath, config.asr, config, { language, numBeams });
          });
        }
      } finally {
        try { fs.unlinkSync(req.file.path); } catch (e) {}
        try { fs.unlinkSync(normalizedPath); } catch (e) {}
      }

      res.json({ text: transcript });
    } catch (err) {
      console.error(`[STT Error] ${err.stack || err.message}`);
      res.status(500).json({ error: { message: err.message, stack: err.stack } });
    }
  });

  // POST /v1/audio/speech & /audio/speech (OpenAI Speech Synthesis Endpoint)
  const handleSpeech = async (req, res) => {
    try {
      let { model, input, voice = 'morgan-freeman', response_format = 'ogg', allow_unfiltered_tags = false } = req.body;

      const requestedVoice = voice;
      // AIRI Health Check & Voice Validation Fallback
      if (!voice || voice === 'alloy' || !voiceManager.getVoiceFile(voice)) {
        voice = 'morgan-freeman';
        if (requestedVoice && requestedVoice !== 'alloy' && requestedVoice !== 'morgan-freeman') {
          console.warn(`[Voices Warning] Requested voice '${requestedVoice}' not found on disk. Falling back to default voice '${voice}'.`);
        }
      }

      // Check non-spoken text rule: return 204 No Content if input lacks pronounceable letters
      if (!textProcessor.hasPronounceableText(input)) {
        console.log(`[API] Input text contains no pronounceable words. Returning 204 No Content.`);
        return res.status(204).send();
      }

      const modelId = engine.resolveModelId(model);
      const modelCfg = config.models[modelId] || {};
      const shouldBypass = allow_unfiltered_tags || modelCfg.allow_unfiltered_tags || false;

      // Clean emojis & filter/preserve tags based on model family
      const cleanedInput = textProcessor.process(input, modelCfg.family, shouldBypass);

      // Incremental delivery: emit each generated chunk as a standalone WAV over SSE
      // so the client can start playing before the whole utterance is synthesized.
      if (req.body.stream_format === 'sse') {
        const stamp = () => new Date().toISOString().slice(11, 23);
        console.log(`[${stamp()}] [API] Streaming request received: model='${modelId}', voice='${voice}', chars=${input.length}`);
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders();

        const tStreamStart = Date.now();
        let firstChunkMs = null;
        let queueWaitMs = null;
        let audioMs = 0;

        try {
          await gpuQueue.enqueue(async () => {
            queueWaitMs = Date.now() - tStreamStart;
            console.log(`[${stamp()}] [API]   GPU queue acquired after ${queueWaitMs}ms`);
            const voiceData = await voiceManager.resolveVoice(voice);
            const tSynth = Date.now();
            console.log(`[${stamp()}] [API]   voice resolved (+${tSynth - tStreamStart}ms), starting synthesis`);
            return await engine.synthesizeStream(
              cleanedInput,
              modelId,
              voiceData ? voiceData.file : null,
              voiceData ? voiceData.transcript : '',
              (pcmChunk, index) => {
                if (firstChunkMs === null) firstChunkMs = Date.now() - tStreamStart;
                const wav = pcmToWav(pcmChunk);
                const chunkSec = (wav.length - 44) / (24000 * 2);
                audioMs += chunkSec * 1000;
                console.log(`[${stamp()}] [API]   chunk ${index} sent at +${Date.now() - tStreamStart}ms (${chunkSec.toFixed(2)}s audio)`);
                res.write(`data: ${JSON.stringify({
                  type: 'speech.audio.delta',
                  index,
                  audio: wav.toString('base64'),
                })}\n\n`);
              }
            );
          });

          const totalMs = Date.now() - tStreamStart;
          res.write(`data: ${JSON.stringify({
            type: 'speech.audio.done',
            timing: { ttft_ms: firstChunkMs, total_ms: totalMs },
          })}\n\n`);
          console.log(
            `[${stamp()}] [API] Stream complete: queue ${queueWaitMs}ms, TTFT ${firstChunkMs}ms, `
            + `total ${totalMs}ms for ${(audioMs / 1000).toFixed(2)}s audio `
            + `(${(audioMs / totalMs).toFixed(2)}x realtime)`
          );
        } catch (err) {
          console.error(`[Speech Stream Error] ${err.stack || err.message}`);
          res.write(`data: ${JSON.stringify({ type: 'error', error: { message: err.message } })}\n\n`);
        }

        res.write('data: [DONE]\n\n');
        return res.end();
      }

      console.log(`[API] Speech Request: model='${modelId}', voice='${voice}' (requested: '${requestedVoice}'), fmt='${response_format}'`);
      const tStart = Date.now();

      // Enqueue job in Unified Serialized GPU FIFO Queue
      const { finalBuffer, rawWavBuffer, audioDuration } = await gpuQueue.enqueue(async () => {
        // Resolve voice reference & JIT STT transcription if needed
        const voiceData = await voiceManager.resolveVoice(voice);
        const voiceRef = voiceData ? voiceData.file : null;
        const refText = voiceData ? voiceData.transcript : '';

        // Synthesize via audio.cpp
        const rawBuffer = await engine.synthesize(cleanedInput, modelId, voiceRef, refText);
        const dur = parseWavDuration(rawBuffer);

        let finalBuf = rawBuffer;
        if (response_format === 'ogg' || response_format === 'opus') {
          finalBuf = await convertWavToOgg(rawBuffer);
        }

        return { finalBuffer: finalBuf, rawWavBuffer: rawBuffer, audioDuration: dur };
      });

      const latencyMs = Date.now() - tStart;
      const latencySec = (latencyMs / 1000).toFixed(3);
      const rtf = audioDuration > 0 ? (latencyMs / 1000 / audioDuration).toFixed(4) : "0.0000";
      const realtimeSpeed = latencyMs > 0 && audioDuration > 0 ? (audioDuration / (latencyMs / 1000)).toFixed(2) : "0.00";

      console.log("=".repeat(60));
      console.log(`[API RTF Metric] Synthesis SUCCESS`);
      console.log(`  Model           : ${modelId}`);
      console.log(`  Voice           : ${voice} (requested: ${requestedVoice})`);
      console.log(`  Latency         : ${latencySec}s (${latencyMs} ms)`);
      console.log(`  Audio Duration  : ${audioDuration.toFixed(2)}s`);
      console.log(`  Real-Time Factor: ${rtf} (${realtimeSpeed}x real-time speed)`);
      console.log("=".repeat(60));

      const contentType = response_format === 'ogg' ? 'audio/ogg' : 'audio/wav';
      res.setHeader('Content-Type', contentType);
      res.setHeader('X-Synthesis-Latency-Ms', latencyMs.toString());
      res.setHeader('X-Audio-Duration-Sec', audioDuration.toFixed(2));
      res.setHeader('X-Real-Time-Factor', rtf);
      res.setHeader('X-Realtime-Speed', `${realtimeSpeed}x`);

      return res.status(200).send(finalBuffer);

    } catch (err) {
      console.error(`[Speech API Error] Detailed Failure:\n${err.stack || err.message}`);
      return res.status(500).json({ 
        error: { 
          message: err.message,
          details: "Check server console output for captured audio.cpp engine logs."
        } 
      });
    }
  };

  router.post('/v1/audio/speech', handleSpeech);
  router.post('/audio/speech', handleSpeech);

  // POST /v1/audio/music/plan (Music Room / Sound Studio ABC Planner)
  router.post('/v1/audio/music/plan', async (req, res) => {
    try {
      if (!musicEngine || !musicService) {
        return res.status(503).json({ error: { message: "Music engine not initialized." } });
      }

      // Normalisation and dispatch live in MusicService, shared with MCP.
      const params = musicService.normalizePlanRequest(req.body || {});
      const result = await musicService.planSync(params);

      return res.status(200).json(result);
    } catch (err) {
      const status = err.statusCode || 500;
      if (status >= 500) console.error(`[Music Plan Error] ${err.stack || err.message}`);
      return res.status(status).json({ error: { message: err.message } });
    }
  });

  // POST /v1/audio/music (Generative Track Synthesis)
  router.post('/v1/audio/music', async (req, res) => {
    try {
      if (!musicEngine || !musicService) {
        return res.status(503).json({ error: { message: "Music engine not initialized." } });
      }

      const body = req.body || {};
      const response_format = body.response_format || 'wav';

      // Same normalisation the MCP `generate` action uses.
      const params = musicService.normalizeRenderRequest(body);
      const result = await musicService.renderSync(params);

      let finalAudio = result.audio_buffer;
      let contentType = 'audio/wav';

      if (response_format === 'ogg' || response_format === 'opus') {
        finalAudio = await convertWavToOgg(finalAudio);
        contentType = 'audio/ogg';
      }

      res.setHeader('Content-Type', contentType);
      res.setHeader('X-Synthesis-Latency-Ms', result.latency_ms.toString());
      res.setHeader('X-Music-Model', result.model);
      res.setHeader('X-Sample-Rate', result.sample_rate.toString());
      if (result.abc_score) {
        res.setHeader('X-Abc-Score', Buffer.from(result.abc_score).toString('base64'));
      }

      return res.status(200).send(finalAudio);
    } catch (err) {
      const status = err.statusCode || 500;
      if (status >= 500) console.error(`[Music API Error] ${err.stack || err.message}`);
      return res.status(status).json({ error: { message: err.message } });
    }
  });

  // GET /v1/audio/music/loras (Discover installed LoRA cartridges)
  router.get('/v1/audio/music/loras', (req, res) => {
    try {
      if (!musicEngine) {
        return res.status(503).json({ error: { message: "Music engine not initialized." } });
      }
      const loras = musicEngine.listLoras();
      return res.json({ object: 'list', data: loras });
    } catch (err) {
      return res.status(500).json({ error: { message: err.message } });
    }
  });

  // POST /v1/audio/music/loras (Upload pre-trained LoRA adapter)
  router.post('/v1/audio/music/loras', upload.single('file'), (req, res) => {
    try {
      if (!musicEngine) {
        return res.status(503).json({ error: { message: "Music engine not initialized." } });
      }
      if (!req.file) {
        return res.status(400).json({ error: { message: "No LoRA file uploaded. Supported field: 'file'." } });
      }

      const lorasDir = musicEngine.getLorasDir();
      const rawId = req.body.id || path.basename(req.file.originalname, path.extname(req.file.originalname));
      const cleanId = rawId.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
      const targetPath = path.join(lorasDir, `${cleanId}.safetensors`);

      fs.renameSync(req.file.path, targetPath);

      const metadata = {
        name: req.body.name || cleanId.replace(/[-_]/g, ' '),
        family: req.body.family || 'yue2',
        stage: req.body.stage || 'ar',
        rank: parseInt(req.body.rank || '32', 10),
        alpha: parseFloat(req.body.alpha || '32.0'),
        tags: req.body.tags ? req.body.tags.split(',').map(t => t.trim()) : ['instrumental', 'custom_uploaded'],
        compatible_models: [req.body.target_model || 'yue-2']
      };

      fs.writeFileSync(path.join(lorasDir, `${cleanId}.json`), JSON.stringify(metadata, null, 2), 'utf8');

      return res.status(201).json({
        status: 'installed',
        lora_id: cleanId,
        metadata
      });
    } catch (err) {
      return res.status(500).json({ error: { message: err.message } });
    }
  });

  // DELETE /v1/audio/music/loras/:id (Archive or delete LoRA cartridge)
  router.delete('/v1/audio/music/loras/:id', (req, res) => {
    try {
      if (!musicEngine) {
        return res.status(503).json({ error: { message: "Music engine not initialized." } });
      }
      const loraId = req.params.id;
      const result = musicEngine.deleteLora(loraId);
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: { message: err.message } });
    }
  });

  // POST /v1/audio/music/loras/train (Trigger background LoRA style/voice fine-tuning run)
  router.post('/v1/audio/music/loras/train', (req, res) => {
    try {
      if (!musicEngine) {
        return res.status(503).json({ error: { message: "Music engine not initialized." } });
      }
      const params = req.body || {};
      const job = musicEngine.startTrainingJob(params);
      return res.status(202).json(job);
    } catch (err) {
      return res.status(500).json({ error: { message: err.message } });
    }
  });

  // GET /v1/audio/music/loras/jobs (Monitor active training jobs and telemetry)
  router.get('/v1/audio/music/loras/jobs', (req, res) => {
    try {
      if (!musicEngine) {
        return res.status(503).json({ error: { message: "Music engine not initialized." } });
      }
      const jobs = musicEngine.getTrainingJobs();
      return res.json({ object: 'list', data: jobs });
    } catch (err) {
      return res.status(500).json({ error: { message: err.message } });
    }
  });

  // POST /v1/audio/music/loras/jobs/:id/cancel (Abort an in-flight training session)
  router.post('/v1/audio/music/loras/jobs/:id/cancel', (req, res) => {
    try {
      if (!musicEngine) {
        return res.status(503).json({ error: { message: "Music engine not initialized." } });
      }
      const jobId = req.params.id;
      const job = musicEngine.cancelTrainingJob(jobId);
      return res.json({ status: 'cancelled', job });
    } catch (err) {
      return res.status(500).json({ error: { message: err.message } });
    }
  });

  // POST /v1/audio/voice-design (Natural Language Voice Persona Designer via MOSS-VoiceGenerator)
  router.post('/v1/audio/voice-design', async (req, res) => {
    try {
      if (!voiceDesigner) {
        return res.status(503).json({ error: { message: "Voice design engine not initialized." } });
      }

      const {
        instruct,
        description,
        prompt,
        text,
        language = 'English',
        save_as_voice = null,
        seed = null,
        response_format = 'wav',
        audio_temperature = 1.5,
        audio_top_p = 0.6,
        audio_top_k = 50,
        audio_repetition_penalty = 1.1
      } = req.body || {};

      const effectiveInstruct = (instruct || description || prompt || '').trim();
      if (!effectiveInstruct) {
        return res.status(400).json({
          error: { message: "Missing required 'instruct' field describing the voice persona (e.g. 'A warm male radio voice in his fifties, calm, never shrill.')." }
        });
      }

      const effectiveText = (text || 'Hello, this is a demonstration of my newly designed voice persona.').trim();

      const result = await gpuQueue.enqueue(async () => {
        return await voiceDesigner.generateVoice({
          instruct: effectiveInstruct,
          text: effectiveText,
          language,
          save_as_voice,
          seed,
          audio_temperature,
          audio_top_p,
          audio_top_k,
          audio_repetition_penalty
        });
      });

      let finalAudio = result.audio_buffer;
      let contentType = 'audio/wav';

      if (response_format === 'ogg' || response_format === 'opus') {
        finalAudio = await convertWavToOgg(finalAudio);
        contentType = 'audio/ogg';
      }

      res.setHeader('Content-Type', contentType);
      res.setHeader('X-Synthesis-Latency-Ms', result.latency_ms.toString());
      res.setHeader('X-Sample-Rate', result.sample_rate.toString());
      res.setHeader('X-Voice-Model', 'moss-voicegen');
      if (result.saved_voice && result.saved_voice.file) {
        res.setHeader('X-Saved-Voice-Id', save_as_voice.toLowerCase().replace(/[^a-z0-9_-]/g, '_'));
      }

      return res.status(200).send(finalAudio);
    } catch (err) {
      console.error(`[Voice Design API Error] ${err.stack || err.message}`);
      return res.status(500).json({ error: { message: err.message } });
    }
  });

  // POST /v1/audio/sfx (Sound Effects & Foley Generation via Stable Audio 3 Small SFX)
  router.post('/v1/audio/sfx', async (req, res) => {
    try {
      if (!sfxEngine) {
        return res.status(503).json({ error: { message: "SFX engine not initialized." } });
      }

      const {
        prompt,
        text,
        duration_seconds = 6,
        inference_steps = 8,
        num_inference_steps = null,
        guidance_scale = 1.0,
        seed = null,
        negative_prompt = '',
        response_format = 'wav'
      } = req.body || {};

      const effectivePrompt = (prompt || text || '').trim();
      if (!effectivePrompt) {
        return res.status(400).json({
          error: { message: "Missing required 'prompt' or 'text' field describing the sound effect (e.g. 'laser cannon shot, sci-fi reverb')." }
        });
      }

      const steps = num_inference_steps || inference_steps || 8;

      const result = await gpuQueue.enqueue(async () => {
        return await sfxEngine.generateSfx({
          prompt: effectivePrompt,
          duration_seconds,
          num_inference_steps: steps,
          guidance_scale,
          seed,
          negative_prompt
        });
      });

      let finalAudio = result.audio_buffer;
      let contentType = 'audio/wav';

      if (response_format === 'ogg' || response_format === 'opus') {
        finalAudio = await convertWavToOgg(finalAudio);
        contentType = 'audio/ogg';
      }

      res.setHeader('Content-Type', contentType);
      res.setHeader('X-Synthesis-Latency-Ms', result.latency_ms.toString());
      res.setHeader('X-Sample-Rate', result.sample_rate.toString());
      res.setHeader('X-Sfx-Model', 'stable-audio-3-small-sfx');
      res.setHeader('X-Audio-Duration-Sec', result.duration_seconds.toString());

      return res.status(200).send(finalAudio);
    } catch (err) {
      console.error(`[SFX API Error] ${err.stack || err.message}`);
      return res.status(500).json({ error: { message: err.message } });
    }
  });

  // ---------------------------------------------------------------------------
  // Music job & library surface. Same MusicService the MCP tool calls, so REST
  // clients can inspect and poll the exact state the agent sees.
  // ---------------------------------------------------------------------------

  const requireMusicService = (res) => {
    if (musicService) return true;
    res.status(503).json({ error: { message: 'Music service not initialized.' } });
    return false;
  };

  router.get('/v1/audio/music/describe', (req, res) => {
    if (!requireMusicService(res)) return;
    return res.json(musicService.describeCapabilities());
  });

  router.get('/v1/audio/music/jobs', (req, res) => {
    if (!requireMusicService(res)) return;
    return res.json({ jobs: musicService.listJobs() });
  });

  router.get('/v1/audio/music/jobs/:id', (req, res) => {
    if (!requireMusicService(res)) return;
    try {
      return res.json(musicService.getJob(req.params.id));
    } catch (err) {
      return res.status(err.statusCode || 500).json({ error: { message: err.message } });
    }
  });

  router.delete('/v1/audio/music/jobs/:id', (req, res) => {
    if (!requireMusicService(res)) return;
    try {
      return res.json(musicService.cancelJob(req.params.id));
    } catch (err) {
      return res.status(err.statusCode || 500).json({ error: { message: err.message } });
    }
  });

  router.get('/v1/audio/music/library', (req, res) => {
    if (!requireMusicService(res)) return;
    return res.json({
      tracks: musicService.listTracks({ query: req.query.q || '', limit: req.query.limit })
    });
  });

  router.get('/v1/audio/music/library/:file', (req, res) => {
    if (!requireMusicService(res)) return;
    const filePath = musicService.resolveTrackFile(req.params.file);
    if (!filePath) {
      return res.status(404).json({ error: { message: 'Track not found.' } });
    }
    return res.sendFile(filePath);
  });

  return router;
}

module.exports = createRouter;
