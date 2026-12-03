import 'dotenv/config';
import fs from 'fs';
import http from 'http';
import path from 'path';
import express from 'express';
import { formatDateISOInTimezone, getNearestHoliday } from './server/holidays.ts';
import { generateDailyTechBriefing, computeProportionalTimings } from './server/gemini.ts';
import { splitIntoSpokenChunks, synthesizeKokoroSegments, type SegmentScriptInput } from './server/kokoro.ts';
import {
  getMediaFilePath,
  mutateStudioState,
  readStudioState,
  saveMediaBuffer,
  updateEdition,
  upsertEdition,
} from './server/storage.ts';
import {
  buildGoogleOfflineAuthUrl,
  clearStoredRefreshToken,
  exchangeCodeAndSaveRefreshToken,
  getGoogleOAuthCredentials,
  getOAuthCallbackUrl,
  getStoredOAuthMeta,
  refreshStoredChannelInfo,
  uploadEditionFileWithPersistentOAuth,
  verifySignedOAuthState,
} from './server/youtubeAuthStore.ts';
import type {
  BackdropTheme,
  DailyEdition,
  EditionSlot,
  PrivacyStatus,
  ScheduleConfig,
  VoiceMode,
  VoiceName,
} from './src/types/studio.ts';

const PORT = Number(process.env.PORT) || 3000;
const VALID_VOICES: VoiceName[] = ['Kore', 'Charon', 'Puck', 'Fenrir', 'Zephyr'];
const VALID_VOICE_MODES: VoiceMode[] = ['kokoro', 'gemini', 'browser'];
const VALID_BACKDROPS: BackdropTheme[] = ['studio', 'silicon', 'holiday'];
const VALID_PRIVACY: PrivacyStatus[] = ['private', 'unlisted', 'public'];

let generationInProgress = false;
let lastAttemptMorningDate: string | null = null;
let lastAttemptEveningDate: string | null = null;
let schedulerBackoffUntilMs = 0;

function buildSegmentInputsFromLegacyEdition(ed: DailyEdition): SegmentScriptInput[] {
  const sentences = splitIntoSpokenChunks(ed.narrationScript || '', 1);
  const stories = ed.stories || [];
  if (stories.length === 0) {
    return [{ kind: 'intro', label: 'Daily Opening & Holiday', text: ed.narrationScript }];
  }

  // Fallback to story summaries/holiday tie-in if narrationScript cannot be aligned cleanly
  if (sentences.length < stories.length + 2) {
    const daysText =
      ed.nearestHoliday.daysAway === 0
        ? `Today is ${ed.nearestHoliday.name}.`
        : `${ed.nearestHoliday.name} is ${ed.nearestHoliday.daysAway} days away.`;
    return [
      {
        kind: 'intro',
        label: 'Daily Opening & Holiday',
        text: `It is ${ed.dayLabel}. ${daysText}`,
      },
      ...stories.map((story, idx) => ({
        kind: 'story' as const,
        storyIndex: idx,
        label: `${story.category}: ${story.title}`,
        text: story.narration || story.summary,
      })),
      {
        kind: 'outro',
        label: 'Daily Sign-Off & Holiday Reminder',
        text: 'Thanks for watching Daybreak Tech. See you tomorrow.',
      },
    ];
  }

  // Heuristic partition for legacy monolithic scripts: intro (~2 sentences), stories evenly, outro (last 1-2 sentences)
  const outroCount = sentences.length >= 7 ? 2 : 1;
  const introCount = sentences.length >= 6 ? 2 : 1;
  const middle = sentences.slice(introCount, sentences.length - outroCount);
  const introText = sentences.slice(0, introCount).join(' ');
  const outroText = sentences.slice(sentences.length - outroCount).join(' ');

  const storyInputs: SegmentScriptInput[] = stories.map((story, idx) => {
    const start = Math.floor((idx * middle.length) / stories.length);
    const end = Math.floor(((idx + 1) * middle.length) / stories.length);
    const sliceText = middle.slice(start, end).join(' ').trim();
    return {
      kind: 'story',
      storyIndex: idx,
      label: `${story.category}: ${story.title}`,
      text: sliceText || story.narration || story.summary,
    };
  });

  return [
    { kind: 'intro', label: 'Daily Opening & Holiday', text: introText },
    ...storyInputs,
    { kind: 'outro', label: 'Daily Sign-Off & Holiday Reminder', text: outroText },
  ];
}

function buildSegmentInputsForEdition(ed: DailyEdition): SegmentScriptInput[] {
  const stories = ed.stories || [];
  if (stories.length > 0 && stories.every((s) => Boolean(s.narration?.trim()))) {
    const fullScript = (ed.narrationScript || '').trim();
    const firstStoryNarration = stories[0].narration!.trim();
    const lastStoryNarration = stories[stories.length - 1].narration!.trim();
    const firstIdx = firstStoryNarration ? fullScript.indexOf(firstStoryNarration) : -1;
    const lastIdx = lastStoryNarration ? fullScript.lastIndexOf(lastStoryNarration) : -1;

    const daysText =
      ed.nearestHoliday.daysAway === 0
        ? `Today is ${ed.nearestHoliday.name}.`
        : `${ed.nearestHoliday.name} is ${ed.nearestHoliday.daysAway} days away.`;

    const introText =
      firstIdx > 0
        ? fullScript.slice(0, firstIdx).trim()
        : `Welcome to Daybreak Tech for ${ed.dayLabel}. ${daysText}`;

    const outroText =
      lastIdx >= 0
        ? fullScript.slice(lastIdx + lastStoryNarration.length).trim() ||
          'Thanks for watching Daybreak Tech. We will see you tomorrow.'
        : 'Thanks for watching Daybreak Tech. We will see you tomorrow.';

    return [
      { kind: 'intro', label: 'Daily Opening & Holiday', text: introText },
      ...stories.map((story, idx) => ({
        kind: 'story' as const,
        storyIndex: idx,
        label: `${story.category}: ${story.title}`,
        text: story.narration!.trim(),
      })),
      { kind: 'outro', label: 'Daily Sign-Off & Holiday Reminder', text: outroText },
    ];
  }

  return buildSegmentInputsFromLegacyEdition(ed);
}

const audioRecoveryInFlight = new Map<string, Promise<string | null>>();

async function ensureEditionAudioFile(editionId: string): Promise<string | null> {
  if (!/^[a-zA-Z0-9_-]+$/.test(editionId)) return null;
  const existingPath = getMediaFilePath(`${editionId}.wav`);
  if (existingPath) return existingPath;

  const inflight = audioRecoveryInFlight.get(editionId);
  if (inflight) return inflight;

  const task = (async () => {
    const state = readStudioState();
    const edition = state.editions.find((e) => e.id === editionId);
    if (!edition) return null;

    const segmentInputs = buildSegmentInputsForEdition(edition);
    const res = await synthesizeKokoroSegments(segmentInputs, edition.voiceName || 'Kore');
    const baseAudioUrl = saveMediaBuffer(`${edition.id}.wav`, res.wavBuffer);
    const recoveredPath = getMediaFilePath(`${edition.id}.wav`);

    updateEdition(edition.id, (ed) => ({
      ...ed,
      audioUrl: `${baseAudioUrl}?v=${Date.now()}`,
      audioDurationSec: res.audioDurationSec,
      segments: res.timings,
      voiceMode: 'kokoro',
      ttsWarning: null,
    }));

    return recoveredPath;
  })().finally(() => {
    audioRecoveryInFlight.delete(editionId);
  });

  audioRecoveryInFlight.set(editionId, task);
  return task;
}

async function runGenerationJob(options: {
  triggerSource: 'manual' | 'scheduled' | 'initial';
  editionSlot?: EditionSlot;
  voiceMode?: VoiceMode;
  voiceName?: VoiceName;
  backdropTheme?: BackdropTheme;
  targetDateISO?: string;
}): Promise<DailyEdition> {
  if (generationInProgress) {
    throw new Error('A daily broadcast generation is already running.');
  }

  generationInProgress = true;
  try {
    const state = readStudioState();
    const tz = state.scheduleConfig.timezone || 'America/Los_Angeles';
    const nowInfo = formatDateISOInTimezone(new Date(), tz);
    const dateISO =
      options.targetDateISO && /^\d{4}-\d{2}-\d{2}$/.test(options.targetDateISO)
        ? options.targetDateISO
        : nowInfo.dateISO;

    const editionSlot: EditionSlot =
      options.editionSlot === 'morning' || options.editionSlot === 'evening'
        ? options.editionSlot
        : nowInfo.timeHHMM >= (state.scheduleConfig.eveningTimeLocal || '17:00') ||
            nowInfo.timeHHMM >= '16:00'
          ? 'evening'
          : 'morning';

    const dayLabel =
      dateISO === nowInfo.dateISO
        ? nowInfo.dayLabel
        : new Intl.DateTimeFormat('en-US', {
            timeZone: 'UTC',
            weekday: 'long',
            month: 'long',
            day: 'numeric',
            year: 'numeric',
          }).format(new Date(`${dateISO}T12:00:00Z`));

    const nearestHoliday = getNearestHoliday(dateISO);
    const voiceMode =
      options.voiceMode && VALID_VOICE_MODES.includes(options.voiceMode)
        ? options.voiceMode
        : state.scheduleConfig.voiceMode || 'kokoro';
    const voiceName =
      options.voiceName && VALID_VOICES.includes(options.voiceName)
        ? options.voiceName
        : state.scheduleConfig.voiceName;
    const backdropTheme =
      options.backdropTheme && VALID_BACKDROPS.includes(options.backdropTheme)
        ? options.backdropTheme
        : state.scheduleConfig.backdropTheme;

    const briefing = await generateDailyTechBriefing({
      dateISO,
      dayLabel,
      editionSlot,
      nearestHoliday,
      voiceMode,
      voiceName,
    });

    const editionId = `${dateISO}-${Date.now().toString(36)}`;
    const audioUrl = briefing.wavBuffer
      ? saveMediaBuffer(`${editionId}.wav`, briefing.wavBuffer)
      : null;

    const edition: DailyEdition = {
      id: editionId,
      dateISO,
      editionSlot,
      dayLabel,
      nearestHoliday,
      holidayTieIn: briefing.holidayTieIn,
      headline: briefing.headline,
      youtubeDescription: briefing.youtubeDescription,
      tags: briefing.tags,
      stories: briefing.stories,
      narrationScript: briefing.narrationScript,
      segments: briefing.segments,
      groundingSources: briefing.groundingSources,
      audioUrl,
      audioDurationSec: briefing.audioDurationSec,
      ttsWarning: briefing.ttsWarning,
      videoUrl: null,
      shortsVideoUrl: null,
      backdropTheme,
      voiceName,
      voiceMode,
      youtubeUpload: null,
      shortsYoutubeUpload: null,
      createdAt: new Date().toISOString(),
      triggerSource: options.triggerSource,
    };

    upsertEdition(edition);
    if (options.triggerSource === 'scheduled') {
      mutateStudioState((st) => {
        st.lastError = null;
        st.lastScheduledRunDate = dateISO;
        if (editionSlot === 'evening') {
          st.lastScheduledEveningDate = dateISO;
        } else {
          st.lastScheduledMorningDate = dateISO;
        }
      });
    }

    return edition;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to generate daily broadcast.';
    mutateStudioState((st) => {
      st.lastError = message;
    });
    throw err;
  } finally {
    generationInProgress = false;
  }
}

async function startServer() {
  // Ensure stale errors are cleared on startup, upgrade default browser mode, and reconcile missing media files
  const bootState = mutateStudioState((st) => {
    if (
      st.lastError ||
      !st.scheduleConfig.voiceMode ||
      st.scheduleConfig.voiceMode === 'browser'
    ) {
      st.lastError = null;
      if (!st.scheduleConfig.voiceMode || st.scheduleConfig.voiceMode === 'browser') {
        st.scheduleConfig.voiceMode = 'kokoro';
      }
    }

    st.editions = st.editions.map((ed) => {
      const videoName = ed.videoUrl ? ed.videoUrl.split('?')[0].split('/').pop() || '' : `${ed.id}.webm`;
      const shortsName = ed.shortsVideoUrl
        ? ed.shortsVideoUrl.split('?')[0].split('/').pop() || ''
        : `${ed.id}-shorts.webm`;

      const existingVideoPath = videoName ? getMediaFilePath(videoName) : null;
      const existingShortsPath = shortsName ? getMediaFilePath(shortsName) : null;

      const resolvedVideoUrl =
        existingVideoPath && fs.statSync(existingVideoPath).size > 0
          ? ed.videoUrl || `/api/media/${videoName}`
          : null;
      const resolvedShortsUrl =
        existingShortsPath && fs.statSync(existingShortsPath).size > 0
          ? ed.shortsVideoUrl || `/api/media/${shortsName}`
          : null;

      return {
        ...ed,
        videoUrl: resolvedVideoUrl,
        shortsVideoUrl: resolvedShortsUrl,
      };
    });
  });

  // Background zero-quota check: restore missing WAV or upgrade legacy edition without exact segments
  const latestEdition = bootState.editions[0];
  if (latestEdition) {
    const audioName = latestEdition.audioUrl
      ? latestEdition.audioUrl.split('?')[0].split('/').pop() || ''
      : '';
    const missingAudioFile = Boolean(latestEdition.audioUrl) && !getMediaFilePath(audioName);
    const missingSegments = !latestEdition.segments || latestEdition.segments.length === 0;

    if (missingAudioFile || missingSegments) {
      if (latestEdition.voiceMode === 'kokoro' || !latestEdition.audioUrl || missingAudioFile) {
        ensureEditionAudioFile(latestEdition.id)
          .then((recoveredPath) => {
            if (recoveredPath && missingSegments) {
              updateEdition(latestEdition.id, (ed) => ({
                ...ed,
                videoUrl: null,
                shortsVideoUrl: null,
              }));
            }
          })
          .catch(() => {
            if (missingSegments) {
              const segmentInputs = buildSegmentInputsForEdition(latestEdition);
              updateEdition(latestEdition.id, (ed) => ({
                ...ed,
                segments: computeProportionalTimings(segmentInputs, ed.audioDurationSec || 45),
              }));
            }
          });
      } else {
        const segmentInputs = buildSegmentInputsForEdition(latestEdition);
        updateEdition(latestEdition.id, (ed) => ({
          ...ed,
          segments: computeProportionalTimings(segmentInputs, ed.audioDurationSec || 45),
        }));
      }
    }
  }

  const app = express();

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/studio/state', (_req, res) => {
    const state = readStudioState();
    const tz = state.scheduleConfig.timezone || 'America/Los_Angeles';
    const nowInfo = formatDateISOInTimezone(new Date(), tz);
    const nearestHoliday = getNearestHoliday(nowInfo.dateISO);
    res.json({
      state,
      serverTimeISO: new Date().toISOString(),
      todayISO: nowInfo.dateISO,
      todayLabel: nowInfo.dayLabel,
      currentTimeHHMM: nowInfo.timeHHMM,
      nearestHoliday,
      generationInProgress,
    });
  });

  app.post('/api/studio/schedule', express.json(), (req, res) => {
    const body = req.body as Partial<ScheduleConfig>;
    const nextState = mutateStudioState((state) => {
      const current = state.scheduleConfig;

      const dailyTimeLocal =
        typeof body.dailyTimeLocal === 'string' && /^\d{2}:\d{2}$/.test(body.dailyTimeLocal)
          ? body.dailyTimeLocal
          : current.dailyTimeLocal;

      const eveningTimeLocal =
        typeof body.eveningTimeLocal === 'string' && /^\d{2}:\d{2}$/.test(body.eveningTimeLocal)
          ? body.eveningTimeLocal
          : current.eveningTimeLocal || '20:00';

      let timezone = current.timezone;
      if (typeof body.timezone === 'string' && body.timezone.trim()) {
        try {
          Intl.DateTimeFormat('en-US', { timeZone: body.timezone.trim() });
          timezone = body.timezone.trim();
        } catch {
          // Ignore invalid timezone string
        }
      }

      state.scheduleConfig = {
        enabled: typeof body.enabled === 'boolean' ? body.enabled : current.enabled,
        dailyTimeLocal,
        eveningEnabled:
          typeof body.eveningEnabled === 'boolean'
            ? body.eveningEnabled
            : (current.eveningEnabled ?? true),
        eveningTimeLocal,
        timezone,
        autoRenderVideo:
          typeof body.autoRenderVideo === 'boolean'
            ? body.autoRenderVideo
            : current.autoRenderVideo,
        autoUploadToYouTube:
          typeof body.autoUploadToYouTube === 'boolean'
            ? body.autoUploadToYouTube
            : current.autoUploadToYouTube,
        defaultPrivacy:
          body.defaultPrivacy && VALID_PRIVACY.includes(body.defaultPrivacy)
            ? body.defaultPrivacy
            : current.defaultPrivacy,
        voiceMode:
          body.voiceMode && VALID_VOICE_MODES.includes(body.voiceMode)
            ? body.voiceMode
            : current.voiceMode || 'kokoro',
        voiceName:
          body.voiceName && VALID_VOICES.includes(body.voiceName)
            ? body.voiceName
            : current.voiceName,
        backdropTheme:
          body.backdropTheme && VALID_BACKDROPS.includes(body.backdropTheme)
            ? body.backdropTheme
            : current.backdropTheme,
      };

      state.lastError = null;
    });

    lastAttemptMorningDate = null;
    lastAttemptEveningDate = null;
    schedulerBackoffUntilMs = 0;
    res.json({ scheduleConfig: nextState.scheduleConfig });
  });

  app.post('/api/editions/generate', express.json(), async (req, res) => {
    try {
      const body = (req.body ?? {}) as {
        triggerSource?: 'manual' | 'scheduled' | 'initial';
        editionSlot?: EditionSlot;
        voiceMode?: VoiceMode;
        voiceName?: VoiceName;
        backdropTheme?: BackdropTheme;
        targetDateISO?: string;
      };
      const triggerSource =
        body.triggerSource === 'initial' || body.triggerSource === 'scheduled'
          ? body.triggerSource
          : 'manual';

      if (triggerSource === 'manual') {
        lastAttemptMorningDate = null;
        lastAttemptEveningDate = null;
        schedulerBackoffUntilMs = 0;
      }

      const edition = await runGenerationJob({
        triggerSource,
        editionSlot: body.editionSlot,
        voiceMode: body.voiceMode,
        voiceName: body.voiceName,
        backdropTheme: body.backdropTheme,
        targetDateISO: body.targetDateISO,
      });

      const state = readStudioState();
      res.json({ edition, state });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Generation error';
      const status = message.includes('already running')
        ? 409
        : message.includes('(429)')
          ? 429
          : message.includes('(403)')
            ? 403
            : 500;
      res.status(status).json({ error: message });
    }
  });

  app.post(
    '/api/editions/:id/video',
    express.raw({ type: ['video/webm', 'application/octet-stream'], limit: '150mb' }),
    (req, res) => {
      const rawId = req.params.id;
      if (!/^[a-zA-Z0-9_-]+$/.test(rawId)) {
        res.status(400).json({ error: 'Invalid edition id' });
        return;
      }

      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        res.status(400).json({ error: 'Empty video payload' });
        return;
      }

      const state = readStudioState();
      const target = state.editions.find((e) => e.id === rawId);
      if (!target) {
        res.status(404).json({
          error:
            'This broadcast edition is no longer in the studio archive (the server may have refreshed). Syncing to the latest edition.',
          code: 'EDITION_NOT_FOUND',
          latestEditionId: state.editions[0]?.id ?? null,
        });
        return;
      }

      const format = req.query.format === 'shorts' ? 'shorts' : 'landscape';
      const filename = format === 'shorts' ? `${rawId}-shorts.webm` : `${rawId}.webm`;
      const savedUrl = `${saveMediaBuffer(filename, req.body)}?v=${Date.now()}`;

      const updated = updateEdition(rawId, (ed) => ({
        ...ed,
        ...(format === 'shorts' ? { shortsVideoUrl: savedUrl } : { videoUrl: savedUrl }),
      }));

      if (!updated) {
        res.status(404).json({
          error:
            'This broadcast edition is no longer in the studio archive (the server may have refreshed). Syncing to the latest edition.',
          code: 'EDITION_NOT_FOUND',
        });
        return;
      }

      res.json({ edition: updated });
    }
  );

  app.post('/api/editions/:id/ensure-audio', async (req, res) => {
    const rawId = req.params.id;
    if (!/^[a-zA-Z0-9_-]+$/.test(rawId)) {
      res.status(400).json({ error: 'Invalid edition id' });
      return;
    }
    try {
      const recovered = await ensureEditionAudioFile(rawId);
      if (!recovered) {
        res.status(404).json({ error: 'Edition not found' });
        return;
      }
      const state = readStudioState();
      const edition = state.editions.find((e) => e.id === rawId) ?? null;
      res.json({ audioUrl: edition?.audioUrl || `/api/media/${rawId}.wav`, edition });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to recover narration audio.';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/media/:filename', async (req, res) => {
    let filePath = getMediaFilePath(req.params.filename);
    if (!filePath && req.params.filename.endsWith('.wav')) {
      const editionId = req.params.filename.slice(0, -4);
      filePath = await ensureEditionAudioFile(editionId).catch(() => null);
    }
    if (!filePath) {
      res.status(404).json({ error: 'Media file not found' });
      return;
    }

    const stat = fs.statSync(filePath);
    const contentType = filePath.endsWith('.webm') ? 'video/webm' : 'audio/wav';
    const range = req.headers.range;

    if (range) {
      const match = /^bytes=(\d+)-(\d*)$/.exec(range);
      if (!match) {
        res.status(416).end();
        return;
      }
      const start = Number(match[1]);
      const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
      if (start >= stat.size || start > end) {
        res.status(416).end();
        return;
      }
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-cache',
        'Content-Length': end - start + 1,
        'Content-Type': contentType,
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const rangeStream = fs.createReadStream(filePath, { start, end });
      rangeStream.on('error', () => {
        if (!res.headersSent) {
          res.status(500).end();
        } else {
          res.destroy();
        }
      });
      res.on('close', () => {
        rangeStream.destroy();
      });
      rangeStream.pipe(res);
      return;
    }

    res.writeHead(200, {
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache',
      'Content-Length': stat.size,
      'Content-Type': contentType,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const fullStream = fs.createReadStream(filePath);
    fullStream.on('error', () => {
      if (!res.headersSent) {
        res.status(500).end();
      } else {
        res.destroy();
      }
    });
    res.on('close', () => {
      fullStream.destroy();
    });
    fullStream.pipe(res);
  });

  app.post('/api/editions/:id/youtube-record', express.json(), (req, res) => {
    const rawId = req.params.id;
    if (!/^[a-zA-Z0-9_-]+$/.test(rawId)) {
      res.status(400).json({ error: 'Invalid edition id' });
      return;
    }

    const body = (req.body ?? {}) as {
      format?: 'landscape' | 'shorts';
      upload?: {
        videoId?: string;
        url?: string;
        privacyStatus?: PrivacyStatus;
        uploadedAt?: string;
        channelTitle?: string;
      };
    };

    const format = body.format === 'shorts' ? 'shorts' : 'landscape';
    const videoId = typeof body.upload?.videoId === 'string' ? body.upload.videoId.trim() : '';
    const url = typeof body.upload?.url === 'string' ? body.upload.url.trim() : '';

    if (!/^[a-zA-Z0-9_-]{4,32}$/.test(videoId) || !url.startsWith('https://www.youtube.com/')) {
      res.status(400).json({ error: 'Invalid YouTube upload record' });
      return;
    }

    const privacyStatus: PrivacyStatus =
      body.upload?.privacyStatus && VALID_PRIVACY.includes(body.upload.privacyStatus)
        ? body.upload.privacyStatus
        : 'private';

    const uploadRecord = {
      videoId,
      url,
      privacyStatus,
      uploadedAt: body.upload?.uploadedAt || new Date().toISOString(),
      channelTitle: typeof body.upload?.channelTitle === 'string' ? body.upload.channelTitle : undefined,
    };

    const updated = updateEdition(rawId, (ed) => ({
      ...ed,
      ...(format === 'shorts'
        ? { shortsYoutubeUpload: uploadRecord }
        : { youtubeUpload: uploadRecord }),
    }));

    if (!updated) {
      res.status(404).json({
        error: 'This broadcast edition is no longer in the studio archive.',
        code: 'EDITION_NOT_FOUND',
      });
      return;
    }

    res.json({ edition: updated });
  });

  function formatYouTubeError(
    status: number,
    payload: { error?: { message?: string; errors?: Array<{ reason?: string; message?: string }> } }
  ): string {
    const reason = payload.error?.errors?.[0]?.reason || '';
    const rawMsg = payload.error?.message || payload.error?.errors?.[0]?.message || '';
    const lower = `${reason} ${rawMsg}`.toLowerCase();

    if (status === 401 || lower.includes('invalid authentication credentials') || lower.includes('invalid credentials')) {
      return 'Your Google authorization token expired or is invalid. Click Reconnect Google Account and try again.';
    }
    if (lower.includes('insufficientpermissions') || lower.includes('insufficient authentication scopes')) {
      return 'YouTube upload permission was not granted. Reconnect your Google account and approve the YouTube upload permission.';
    }
    if (lower.includes('accessnotconfigured') || lower.includes('has not been used in project') || lower.includes('it is disabled')) {
      return 'YouTube Data API v3 is disabled in this Google Cloud project (109787854293). Enable YouTube Data API v3 in Google Cloud Console, then retry.';
    }
    if (lower.includes('youtubesignuprequired') || lower.includes('channelnotfound')) {
      return 'This Google account does not have a YouTube channel yet. Create a channel at youtube.com first, then retry.';
    }
    if (lower.includes('uploadlimitexceeded') || lower.includes('quotaexceeded')) {
      return 'YouTube channel upload limit or daily API quota was reached. Please try again later.';
    }
    return rawMsg || `YouTube API request failed (${status}).`;
  }

  function extractYouTubeBearer(req: express.Request): string | null {
    const custom = req.headers['x-youtube-token'];
    if (typeof custom === 'string' && custom.trim()) {
      return `Bearer ${custom.trim()}`;
    }
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      return authHeader;
    }
    return null;
  }

  app.get('/api/youtube/channel', async (req, res) => {
    const authHeader = extractYouTubeBearer(req);
    if (!authHeader) {
      res.status(401).json({ error: 'Missing YouTube authorization token.' });
      return;
    }

    try {
      const ytRes = await fetch(
        'https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true',
        {
          headers: { Authorization: authHeader },
        }
      );
      const data = (await ytRes.json().catch(() => ({}))) as {
        items?: Array<{
          id: string;
          snippet?: { title?: string; thumbnails?: { default?: { url?: string } } };
          statistics?: { subscriberCount?: string; videoCount?: string };
        }>;
        error?: { message?: string; errors?: Array<{ reason?: string; message?: string }> };
      };

      if (!ytRes.ok) {
        res.status(ytRes.status).json({
          error: formatYouTubeError(ytRes.status, data),
        });
        return;
      }

      const channel = data.items?.[0];
      if (!channel) {
        res.json({ channel: null });
        return;
      }

      res.json({
        channel: {
          id: channel.id,
          title: channel.snippet?.title || 'YouTube Channel',
          thumbnailUrl: channel.snippet?.thumbnails?.default?.url || '',
          subscriberCount: channel.statistics?.subscriberCount || '0',
          videoCount: channel.statistics?.videoCount || '0',
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'YouTube channel lookup failed';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/youtube/upload', express.json(), async (req, res) => {
    const authHeader = extractYouTubeBearer(req);
    if (!authHeader) {
      res.status(401).json({ error: 'Sign in with Google to upload to YouTube.' });
      return;
    }

    const body = (req.body ?? {}) as {
      editionId?: string;
      format?: 'landscape' | 'shorts';
      title?: string;
      description?: string;
      tags?: string[];
      privacyStatus?: PrivacyStatus;
      channelTitle?: string;
    };

    if (!body.editionId || !/^[a-zA-Z0-9_-]+$/.test(body.editionId)) {
      res.status(400).json({ error: 'Invalid editionId' });
      return;
    }

    const format = body.format === 'shorts' ? 'shorts' : 'landscape';
    const state = readStudioState();
    const edition = state.editions.find((e) => e.id === body.editionId);
    if (!edition) {
      res.status(404).json({
        error: 'This broadcast edition is no longer in the studio archive.',
        code: 'EDITION_NOT_FOUND',
      });
      return;
    }

    const targetFilename = format === 'shorts' ? `${edition.id}-shorts.webm` : `${edition.id}.webm`;
    const videoPath = getMediaFilePath(targetFilename);
    if (!videoPath) {
      res.status(400).json({
        error: `The ${format} video file has not been rendered yet. Render the video first before uploading.`,
      });
      return;
    }

    const videoBuffer = fs.readFileSync(videoPath);
    const privacyStatus: PrivacyStatus =
      body.privacyStatus && VALID_PRIVACY.includes(body.privacyStatus)
        ? body.privacyStatus
        : state.scheduleConfig.defaultPrivacy;

    let title = (body.title || edition.headline).replace(/[<>]/g, '').trim();
    if (format === 'shorts' && !title.toLowerCase().includes('#shorts')) {
      title = `${title.slice(0, 91)} #Shorts`;
    }
    title = title.slice(0, 100) || `Daybreak Tech ${edition.dateISO}`;

    let description = (body.description || edition.youtubeDescription).replace(/[<>]/g, '').trim();
    if (!/ai disclosure:/i.test(description)) {
      const disclosure =
        'AI Disclosure: This automated daily tech briefing uses AI-assisted news summarization, synthetic voice narration, and AI-generated studio visuals based on the cited news sources.';
      description = description ? `${description}\n\n${disclosure}` : disclosure;
    }
    if (format === 'shorts' && !description.toLowerCase().includes('#shorts')) {
      description = `${description}\n\n#Shorts`;
    }
    description = description.slice(0, 4800);

    const rawTags = Array.isArray(body.tags) ? body.tags : edition.tags;
    const baseTags = rawTags
      .map((t) => String(t).replace(/[<>]/g, '').trim())
      .filter((t) => t.length > 0 && t.length <= 40)
      .slice(0, 12);
    const tags =
      format === 'shorts' && !baseTags.some((t) => t.toLowerCase() === 'shorts')
        ? [...baseTags, 'Shorts']
        : baseTags;

    try {
      // Step 1: Initiate YouTube Resumable Upload session
      const initRes = await fetch(
        'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
        {
          method: 'POST',
          headers: {
            Authorization: authHeader,
            'Content-Type': 'application/json; charset=UTF-8',
            'X-Upload-Content-Length': String(videoBuffer.length),
            'X-Upload-Content-Type': 'video/webm',
          },
          body: JSON.stringify({
            snippet: {
              title,
              description,
              tags,
              categoryId: '28', // Science & Technology
            },
            status: {
              privacyStatus,
              selfDeclaredMadeForKids: false,
              containsSyntheticMedia: true,
            },
          }),
        }
      );

      if (!initRes.ok) {
        const errPayload = (await initRes.json().catch(() => ({}))) as {
          error?: { message?: string; errors?: Array<{ reason?: string; message?: string }> };
        };
        const formatted = formatYouTubeError(initRes.status, errPayload);
        console.warn('[YouTube Upload Init]', initRes.status, formatted);
        res.status(initRes.status).json({ error: formatted });
        return;
      }

      const uploadUrl = initRes.headers.get('location');
      if (!uploadUrl) {
        res.status(502).json({ error: 'YouTube did not return a resumable upload location.' });
        return;
      }

      // Step 2: Upload the WebM video bytes
      const putRes = await fetch(uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': 'video/webm',
          'Content-Length': String(videoBuffer.length),
        },
        body: new Uint8Array(videoBuffer),
      });

      const uploadedData = (await putRes.json().catch(() => ({}))) as {
        id?: string;
        error?: { message?: string; errors?: Array<{ reason?: string; message?: string }> };
      };

      if (!putRes.ok || !uploadedData.id) {
        const formatted = formatYouTubeError(putRes.status || 502, uploadedData);
        console.warn('[YouTube Upload Put]', putRes.status, formatted);
        res.status(putRes.status || 502).json({ error: formatted });
        return;
      }

      const uploadRecord = {
        videoId: uploadedData.id,
        url:
          format === 'shorts'
            ? `https://www.youtube.com/shorts/${uploadedData.id}`
            : `https://www.youtube.com/watch?v=${uploadedData.id}`,
        privacyStatus,
        uploadedAt: new Date().toISOString(),
        channelTitle: body.channelTitle,
      };

      const updated = updateEdition(edition.id, (ed) => ({
        ...ed,
        ...(format === 'shorts'
          ? { shortsYoutubeUpload: uploadRecord }
          : { youtubeUpload: uploadRecord }),
      }));

      res.json({ upload: uploadRecord, edition: updated, format });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'YouTube upload failed';
      console.warn('[YouTube Upload Error]', message);
      res.status(500).json({ error: message });
    }
  });

  // Persistent Offline YouTube OAuth Endpoints
  app.get('/api/youtube/oauth/status', (_req, res) => {
    const meta = getStoredOAuthMeta();
    res.json({
      oauthConfigured: Boolean(getGoogleOAuthCredentials()),
      connected: meta.connected,
      channel: meta.channel,
      connectedAt: meta.connectedAt,
      callbackUrl: getOAuthCallbackUrl(),
      lastRefreshError: meta.lastRefreshError,
    });
  });

  app.get('/api/youtube/oauth/url', (_req, res) => {
    try {
      const url = buildGoogleOfflineAuthUrl();
      res.json({ url });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'OAuth URL generation failed.';
      res.status(400).json({ error: message });
    }
  });

  app.get('/api/youtube/oauth/callback', async (req, res) => {
    const escapeHtml = (input: string) =>
      input
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    const renderPopupPage = (ok: boolean, message: string) => {
      const payload = JSON.stringify({
        type: ok ? 'YOUTUBE_OFFLINE_OAUTH_SUCCESS' : 'YOUTUBE_OFFLINE_OAUTH_ERROR',
        message,
      }).replace(/</g, '\\u003c');
      return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>YouTube Authorization</title>
    <style>
      body { font-family: system-ui, sans-serif; background: #0b0f17; color: #f1f5f9; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 24px; text-align: center; }
      .card { max-width: 420px; border: 1px solid #1e293b; background: #121824; border-radius: 12px; padding: 24px; }
      h1 { font-size: 18px; margin: 0 0 8px; }
      p { font-size: 14px; color: #94a3b8; margin: 0; line-height: 1.5; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>${ok ? 'YouTube Offline Access Connected' : 'Authorization Failed'}</h1>
      <p>${escapeHtml(message)}</p>
    </div>
    <script>
      try {
        if (window.opener) {
          window.opener.postMessage(${payload}, window.location.origin);
        }
      } catch (e) {}
      setTimeout(function () { window.close(); }, ${ok ? 900 : 2800});
    </script>
  </body>
</html>`;
    };

    const oauthErr = typeof req.query.error === 'string' ? req.query.error : '';
    if (oauthErr) {
      res.status(400).send(renderPopupPage(false, `Google authorization error: ${oauthErr}`));
      return;
    }

    const stateParam = typeof req.query.state === 'string' ? req.query.state : '';
    if (!verifySignedOAuthState(stateParam)) {
      res.status(400).send(renderPopupPage(false, 'Invalid or expired OAuth state parameter.'));
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    if (!code) {
      res.status(400).send(renderPopupPage(false, 'Missing authorization code from Google.'));
      return;
    }

    try {
      const channel = await exchangeCodeAndSaveRefreshToken(code);
      res.send(
        renderPopupPage(
          true,
          channel
            ? `Connected ${channel.title}. You may close this window.`
            : 'Connected persistent offline YouTube access. You may close this window.'
        )
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'OAuth token exchange failed.';
      res.status(500).send(renderPopupPage(false, msg));
    }
  });

  app.post('/api/youtube/oauth/disconnect', (_req, res) => {
    clearStoredRefreshToken();
    res.json({ ok: true });
  });

  app.post('/api/youtube/oauth/refresh-channel', async (_req, res) => {
    try {
      const channel = await refreshStoredChannelInfo();
      res.json({ channel });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to refresh YouTube channel.';
      res.status(400).json({ error: message });
    }
  });

  app.post('/api/youtube/upload-persistent', express.json(), async (req, res) => {
    const body = (req.body ?? {}) as {
      editionId?: string;
      format?: 'landscape' | 'shorts';
      title?: string;
      description?: string;
      privacyStatus?: PrivacyStatus;
    };

    if (!body.editionId || !/^[a-zA-Z0-9_-]+$/.test(body.editionId)) {
      res.status(400).json({ error: 'Invalid editionId' });
      return;
    }

    const format = body.format === 'shorts' ? 'shorts' : 'landscape';
    const state = readStudioState();
    const edition = state.editions.find((e) => e.id === body.editionId);
    if (!edition) {
      res.status(404).json({
        error: 'This broadcast edition is no longer in the studio archive.',
        code: 'EDITION_NOT_FOUND',
      });
      return;
    }

    const filename = format === 'shorts' ? `${edition.id}-shorts.webm` : `${edition.id}.webm`;
    const videoFilePath = getMediaFilePath(filename);
    if (!videoFilePath) {
      res.status(400).json({
        error: `The ${format} video file has not been rendered yet. Render the video first before uploading.`,
      });
      return;
    }

    const privacyStatus: PrivacyStatus =
      body.privacyStatus && VALID_PRIVACY.includes(body.privacyStatus)
        ? body.privacyStatus
        : state.scheduleConfig.defaultPrivacy;

    try {
      const record = await uploadEditionFileWithPersistentOAuth({
        edition,
        videoFilePath,
        format,
        privacyStatus,
        titleOverride: body.title,
        descriptionOverride: body.description,
      });

      const updated = updateEdition(edition.id, (ed) => ({
        ...ed,
        ...(format === 'shorts'
          ? { shortsYoutubeUpload: record }
          : { youtubeUpload: record }),
      }));

      res.json({ upload: record, edition: updated, format });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Persistent YouTube upload failed.';
      res.status(500).json({ error: message });
    }
  });

  // Ensure unknown /api/* routes return JSON 404 instead of falling through to the SPA HTML fallback
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  // Twice-daily automated scheduler loop (morning & night editions, checks every 60s with failure backoff)
  const schedulerTimer = setInterval(() => {
    if (generationInProgress) return;
    if (Date.now() < schedulerBackoffUntilMs) return;

    const state = readStudioState();
    const cfg = state.scheduleConfig;

    const activeSlots: Array<{ slot: EditionSlot; time: string }> = [];
    if (cfg.enabled && cfg.dailyTimeLocal) {
      activeSlots.push({ slot: 'morning', time: cfg.dailyTimeLocal });
    }
    if ((cfg.eveningEnabled ?? true) && cfg.eveningTimeLocal) {
      activeSlots.push({ slot: 'evening', time: cfg.eveningTimeLocal });
    }
    if (activeSlots.length === 0) return;

    activeSlots.sort((a, b) => a.time.localeCompare(b.time));
    const nowInfo = formatDateISOInTimezone(new Date(), cfg.timezone || 'America/Los_Angeles');
    const dueSlots = activeSlots.filter((s) => nowInfo.timeHHMM >= s.time);
    const activeDueSlot = dueSlots[dueSlots.length - 1];
    if (!activeDueSlot) return;

    const slot = activeDueSlot.slot;
    const alreadyRanSlotToday =
      slot === 'evening'
        ? state.lastScheduledEveningDate === nowInfo.dateISO ||
          lastAttemptEveningDate === nowInfo.dateISO ||
          state.editions.some(
            (e) => e.dateISO === nowInfo.dateISO && e.editionSlot === 'evening'
          )
        : state.lastScheduledMorningDate === nowInfo.dateISO ||
          lastAttemptMorningDate === nowInfo.dateISO ||
          state.editions.some(
            (e) => e.dateISO === nowInfo.dateISO && (e.editionSlot ?? 'morning') === 'morning'
          );

    if (!alreadyRanSlotToday) {
      if (slot === 'evening') {
        lastAttemptEveningDate = nowInfo.dateISO;
      } else {
        lastAttemptMorningDate = nowInfo.dateISO;
      }
      runGenerationJob({ triggerSource: 'scheduled', editionSlot: slot }).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        schedulerBackoffUntilMs = Date.now() + 60 * 60 * 1000;
        console.warn(`Scheduled ${slot} broadcast paused after error:`, msg);
      });
    }
  }, 60_000);

  const httpServer = http.createServer(app);
  let viteServer: { close: () => Promise<void> } | null = null;

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: hmrDisabled ? false : { server: httpServer },
        ws: hmrDisabled ? (false as const) : undefined,
      },
      appType: 'spa',
    });
    viteServer = vite;
    app.use(vite.middlewares);
  } else {
    const envDist = (process.env.DAYBREAK_DIST_DIR || '').trim();
    const cwdDist = path.resolve(process.cwd(), 'dist');
    const modDist = path.resolve(import.meta.dirname ?? process.cwd(), 'dist');
    const distDir = envDist ? path.resolve(envDist) : fs.existsSync(cwdDist) ? cwdDist : modDist;
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(schedulerTimer);
    const finish = () => process.exit(0);
    const forceTimer = setTimeout(() => process.exit(0), 2000);
    forceTimer.unref();

    httpServer.close(() => {
      if (viteServer) {
        viteServer.close().finally(finish);
      } else {
        finish();
      }
    });
    void signal;
  };

  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));

  httpServer.on('error', (err) => {
    console.error('HTTP server error:', err);
    process.exit(1);
  });

  await new Promise<void>((resolve) => {
    httpServer.listen(PORT, '0.0.0.0', () => {
      console.log(`Daybreak Tech studio running on http://0.0.0.0:${PORT}`);
      resolve();
    });
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
