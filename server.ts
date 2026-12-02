import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import express from 'express';
import { formatDateISOInTimezone, getNearestHoliday } from './server/holidays.ts';
import { generateDailyTechBriefing, computeProportionalTimings } from './server/gemini.ts';
import { splitIntoSpokenChunks, synthesizeKokoroSegments, type SegmentScriptInput } from './server/kokoro.ts';
import {
  isServerRendererAvailable,
  renderBothFormatsOnServer,
} from './server/ffmpegRenderer.ts';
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
  getCronEndpointUrl,
  getGoogleOAuthCredentials,
  getOAuthCallbackUrl,
  getStoredOAuthMeta,
  isCronConfigured,
  refreshStoredChannelInfo,
  uploadEditionFileWithPersistentOAuth,
  verifyCronSecretHeader,
  verifySignedOAuthState,
} from './server/youtubeAuthStore.ts';
import type {
  BackdropTheme,
  DailyEdition,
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
let lastScheduledAttemptDate: string | null = null;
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

async function runGenerationJob(options: {
  triggerSource: 'manual' | 'scheduled' | 'initial';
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
  // Ensure stale errors are cleared on startup and upgrade default browser mode to free Kokoro neural TTS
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
  });

  // Background zero-quota upgrade: if latest edition has Kokoro voice without exact segments, re-synthesize segmented WAV
  const latestEdition = bootState.editions[0];
  if (latestEdition && (!latestEdition.segments || latestEdition.segments.length === 0)) {
    const segmentInputs = buildSegmentInputsFromLegacyEdition(latestEdition);
    if (latestEdition.voiceMode === 'kokoro' || !latestEdition.audioUrl) {
      synthesizeKokoroSegments(segmentInputs, latestEdition.voiceName || 'Kore')
        .then((res) => {
          const baseAudioUrl = saveMediaBuffer(`${latestEdition.id}.wav`, res.wavBuffer);
          const audioUrl = `${baseAudioUrl}?v=${Date.now()}`;
          updateEdition(latestEdition.id, (ed) => ({
            ...ed,
            audioUrl,
            audioDurationSec: res.audioDurationSec,
            segments: res.timings,
            voiceMode: 'kokoro',
            videoUrl: null,
            shortsVideoUrl: null,
          }));
        })
        .catch(() => {
          // Fallback to proportional timings if Kokoro synthesis fails at boot
          updateEdition(latestEdition.id, (ed) => ({
            ...ed,
            segments: computeProportionalTimings(segmentInputs, ed.audioDurationSec || 45),
          }));
        });
    } else {
      updateEdition(latestEdition.id, (ed) => ({
        ...ed,
        segments: computeProportionalTimings(segmentInputs, ed.audioDurationSec || 45),
      }));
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

    lastScheduledAttemptDate = null;
    schedulerBackoffUntilMs = 0;
    res.json({ scheduleConfig: nextState.scheduleConfig });
  });

  app.post('/api/editions/generate', express.json(), async (req, res) => {
    try {
      const body = (req.body ?? {}) as {
        triggerSource?: 'manual' | 'scheduled' | 'initial';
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
        lastScheduledAttemptDate = null;
        schedulerBackoffUntilMs = 0;
      }

      const edition = await runGenerationJob({
        triggerSource,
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
      const savedUrl = saveMediaBuffer(filename, req.body);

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

  app.get('/api/media/:filename', (req, res) => {
    const filePath = getMediaFilePath(req.params.filename);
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
        'Content-Length': end - start + 1,
        'Content-Type': contentType,
      });
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }

    res.writeHead(200, {
      'Accept-Ranges': 'bytes',
      'Content-Length': stat.size,
      'Content-Type': contentType,
    });
    fs.createReadStream(filePath).pipe(res);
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

  function escapeHtml(raw: string): string {
    return raw
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  async function renderAndPersistServerVideos(editionId: string): Promise<DailyEdition> {
    const currentState = readStudioState();
    const target = currentState.editions.find((e) => e.id === editionId);
    if (!target) {
      throw new Error('This broadcast edition is no longer in the studio archive.');
    }
    const { videoUrl, shortsVideoUrl } = await renderBothFormatsOnServer(target);
    const updated = updateEdition(editionId, (ed) => ({
      ...ed,
      videoUrl,
      shortsVideoUrl,
    }));
    if (!updated) {
      throw new Error('This broadcast edition is no longer in the studio archive.');
    }
    return updated;
  }

  async function runDailyAutomationPipeline(options: { force?: boolean } = {}) {
    const warnings: string[] = [];
    const stateBefore = readStudioState();
    const cfg = stateBefore.scheduleConfig;
    const tz = cfg.timezone || 'America/Los_Angeles';
    const nowInfo = formatDateISOInTimezone(new Date(), tz);
    const todayISO = nowInfo.dateISO;

    let edition = stateBefore.editions.find((e) => e.dateISO === todayISO) || null;
    let generatedNew = false;

    if (!edition || options.force) {
      edition = await runGenerationJob({
        triggerSource: 'scheduled',
        targetDateISO: todayISO,
      });
      generatedNew = true;
    }

    let renderedOnServer = false;
    if (cfg.autoRenderVideo && (!edition.videoUrl || !edition.shortsVideoUrl || options.force)) {
      if (isServerRendererAvailable()) {
        try {
          edition = await renderAndPersistServerVideos(edition.id);
          renderedOnServer = true;
        } catch (err) {
          warnings.push(
            err instanceof Error ? `Server render skipped: ${err.message}` : 'Server render failed.'
          );
        }
      } else {
        warnings.push('Server-side FFmpeg renderer unavailable; video remains pending.');
      }
    }

    const uploadedFormats: string[] = [];
    const oauthMeta = getStoredOAuthMeta();
    if (cfg.autoUploadToYouTube) {
      if (!oauthMeta.connected) {
        warnings.push('Auto-upload skipped: Persistent Offline YouTube access is not connected.');
      } else {
        if (edition.videoUrl && !edition.youtubeUpload) {
          const filePath = getMediaFilePath(`${edition.id}.webm`);
          if (filePath) {
            try {
              const record = await uploadEditionFileWithPersistentOAuth({
                edition,
                videoFilePath: filePath,
                format: 'landscape',
                privacyStatus: cfg.defaultPrivacy,
              });
              edition =
                updateEdition(edition.id, (ed) => ({ ...ed, youtubeUpload: record })) || edition;
              uploadedFormats.push('16:9');
            } catch (err) {
              warnings.push(
                err instanceof Error ? `16:9 upload failed: ${err.message}` : '16:9 upload failed.'
              );
            }
          }
        }
        if (edition.shortsVideoUrl && !edition.shortsYoutubeUpload) {
          const shortsPath = getMediaFilePath(`${edition.id}-shorts.webm`);
          if (shortsPath) {
            try {
              const record = await uploadEditionFileWithPersistentOAuth({
                edition,
                videoFilePath: shortsPath,
                format: 'shorts',
                privacyStatus: cfg.defaultPrivacy,
              });
              edition =
                updateEdition(edition.id, (ed) => ({ ...ed, shortsYoutubeUpload: record })) ||
                edition;
              uploadedFormats.push('Shorts');
            } catch (err) {
              warnings.push(
                err instanceof Error
                  ? `Shorts upload failed: ${err.message}`
                  : 'Shorts upload failed.'
              );
            }
          }
        }
      }
    }

    mutateStudioState((st) => {
      st.lastScheduledRunDate = todayISO;
      st.lastError = warnings.length > 0 && uploadedFormats.length === 0 && !generatedNew ? warnings[0] : null;
    });

    return {
      ok: true,
      dateISO: todayISO,
      editionId: edition.id,
      generatedNew,
      renderedOnServer,
      uploadedFormats,
      warnings,
      edition,
    };
  }

  // Persistent Offline OAuth & Server-side Automation Endpoints
  app.get('/api/youtube/oauth/status', (_req, res) => {
    const creds = getGoogleOAuthCredentials();
    const meta = getStoredOAuthMeta();
    res.json({
      oauthConfigured: Boolean(creds),
      connected: meta.connected,
      channel: meta.channel,
      connectedAt: meta.connectedAt,
      callbackUrl: getOAuthCallbackUrl(),
      cronConfigured: isCronConfigured(),
      cronEndpointUrl: getCronEndpointUrl(),
      ffmpegAvailable: isServerRendererAvailable(),
      lastRefreshError: meta.lastRefreshError,
    });
  });

  app.get('/api/youtube/oauth/url', (_req, res) => {
    try {
      const url = buildGoogleOfflineAuthUrl();
      res.json({ url });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'OAuth is not configured.';
      res.status(400).json({ error: message });
    }
  });

  const handleOAuthCallback = async (req: express.Request, res: express.Response) => {
    const errParam = typeof req.query.error === 'string' ? req.query.error : '';
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';

    const sendPopupResponse = (success: boolean, message: string) => {
      const safeMsg = escapeHtml(message);
      const eventType = success ? 'YOUTUBE_OFFLINE_OAUTH_SUCCESS' : 'YOUTUBE_OFFLINE_OAUTH_ERROR';
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.status(success ? 200 : 400).send(`<!doctype html>
<html>
  <head><title>Daybreak Tech · YouTube Authorization</title></head>
  <body style="font-family:system-ui,sans-serif;background:#0b0f17;color:#f8fafc;padding:24px;text-align:center;">
    <p>${safeMsg}</p>
    <script>
      (function() {
        var payload = { type: ${JSON.stringify(eventType)}, message: ${JSON.stringify(message)} };
        if (window.opener) {
          window.opener.postMessage(payload, '*');
          setTimeout(function() { window.close(); }, 350);
        } else {
          setTimeout(function() { window.location.href = '/'; }, 1200);
        }
      })();
    </script>
  </body>
</html>`);
    };

    if (errParam) {
      sendPopupResponse(false, `Google authorization cancelled or denied: ${errParam}`);
      return;
    }
    if (!code || !state || !verifySignedOAuthState(state)) {
      sendPopupResponse(false, 'Invalid or expired OAuth state. Please try connecting again.');
      return;
    }

    try {
      const channel = await exchangeCodeAndSaveRefreshToken(code);
      sendPopupResponse(
        true,
        channel
          ? `Connected persistent offline access for ${channel.title}. Returning to studio...`
          : 'Connected persistent offline access. Returning to studio...'
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to store OAuth refresh token.';
      sendPopupResponse(false, message);
    }
  };

  app.get(['/api/youtube/oauth/callback', '/api/youtube/oauth/callback/'], handleOAuthCallback);

  app.post('/api/youtube/oauth/refresh-channel', async (_req, res) => {
    try {
      const channel = await refreshStoredChannelInfo();
      res.json({ channel });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not refresh YouTube token.';
      res.status(401).json({ error: message });
    }
  });

  app.post('/api/youtube/oauth/disconnect', (_req, res) => {
    clearStoredRefreshToken();
    res.json({ ok: true });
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

    const targetFilename = format === 'shorts' ? `${edition.id}-shorts.webm` : `${edition.id}.webm`;
    const videoPath = getMediaFilePath(targetFilename);
    if (!videoPath) {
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
      const uploadRecord = await uploadEditionFileWithPersistentOAuth({
        edition,
        videoFilePath: videoPath,
        format,
        privacyStatus,
        titleOverride: body.title,
        descriptionOverride: body.description,
      });

      const updated = updateEdition(edition.id, (ed) => ({
        ...ed,
        ...(format === 'shorts'
          ? { shortsYoutubeUpload: uploadRecord }
          : { youtubeUpload: uploadRecord }),
      }));

      res.json({ upload: uploadRecord, edition: updated, format });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Persistent YouTube upload failed.';
      res.status(502).json({ error: message });
    }
  });

  app.post('/api/editions/:id/render-server', async (req, res) => {
    const rawId = req.params.id;
    if (!/^[a-zA-Z0-9_-]+$/.test(rawId)) {
      res.status(400).json({ error: 'Invalid edition id' });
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

    if (!isServerRendererAvailable()) {
      res.status(503).json({
        error: 'Server-side FFmpeg renderer is unavailable in this environment.',
      });
      return;
    }

    try {
      const updated = await renderAndPersistServerVideos(rawId);
      res.json({ edition: updated });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Server rendering failed.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/cron/daily', express.json(), async (req, res) => {
    if (!isCronConfigured()) {
      res.status(503).json({
        error:
          'CRON_SECRET is not configured on the server. Add CRON_SECRET in Settings -> Secrets to enable external cron triggers.',
      });
      return;
    }

    const xCron = typeof req.headers['x-cron-secret'] === 'string' ? req.headers['x-cron-secret'] : '';
    const authHeader =
      typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')
        ? req.headers.authorization.slice('Bearer '.length)
        : '';

    const suppliedSecret = xCron || authHeader;
    if (!verifyCronSecretHeader(suppliedSecret)) {
      res.status(401).json({ error: 'Unauthorized: invalid or missing cron secret.' });
      return;
    }

    if (generationInProgress) {
      res.status(409).json({ error: 'A daily broadcast run is already in progress.' });
      return;
    }

    const force = req.query.force === 'true' || Boolean((req.body as { force?: boolean } | undefined)?.force);

    try {
      const result = await runDailyAutomationPipeline({ force });
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Cron automation run failed.';
      res.status(500).json({ error: message });
    }
  });

  // Daily automated scheduler loop (checks every 60s with failure backoff)
  setInterval(() => {
    if (generationInProgress) return;
    if (Date.now() < schedulerBackoffUntilMs) return;

    const state = readStudioState();
    const cfg = state.scheduleConfig;
    if (!cfg.enabled) return;

    const nowInfo = formatDateISOInTimezone(new Date(), cfg.timezone || 'America/Los_Angeles');
    const alreadyRanToday =
      state.lastScheduledRunDate === nowInfo.dateISO ||
      lastScheduledAttemptDate === nowInfo.dateISO ||
      state.editions.some((e) => e.dateISO === nowInfo.dateISO);

    if (!alreadyRanToday && nowInfo.timeHHMM >= cfg.dailyTimeLocal) {
      lastScheduledAttemptDate = nowInfo.dateISO;
      runDailyAutomationPipeline({ force: false }).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        schedulerBackoffUntilMs = Date.now() + 60 * 60 * 1000;
        console.warn('Scheduled daily broadcast paused after error:', msg);
      });
    }
  }, 60_000);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('/{*path}', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Daybreak Tech studio running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
