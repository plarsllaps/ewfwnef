import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  synthesizeKokoroSegments,
  type SegmentScriptInput,
} from './kokoro.ts';
import { fetchLiveTechHeadlines } from './newsFeed.ts';
import type {
  BroadcastSegmentTiming,
  EditionSlot,
  GroundingSource,
  NearestHoliday,
  TechStory,
  VoiceMode,
  VoiceName,
} from '../src/types/studio.ts';

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add your Gemini API key in Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// speechMetadata and speechConfig require v1beta on @google/genai >= 3.0.0.
let cachedTtsAi: { apiKey: string; client: GoogleGenAI } | null = null;

function getTtsAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add your Gemini API key in Settings > Secrets.'
    );
  }
  if (!cachedTtsAi || cachedTtsAi.apiKey !== apiKey) {
    cachedTtsAi = {
      apiKey,
      client: new GoogleGenAI({
        apiKey,
        apiVersion: 'v1beta',
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      }),
    };
  }
  return cachedTtsAi.client;
}

export function formatGeminiError(err: unknown): {
  status: number;
  message: string;
  isQuotaError: boolean;
} {
  const raw = err instanceof Error ? err.message : String(err);
  if (
    raw.includes('429') ||
    raw.includes('RESOURCE_EXHAUSTED') ||
    raw.toLowerCase().includes('quota')
  ) {
    return {
      status: 429,
      isQuotaError: true,
      message:
        'Free-tier Gemini API rate limit reached (429). Please wait a minute before clicking Generate Today again.',
    };
  }
  if (
    raw.includes('403') ||
    raw.includes('PERMISSION_DENIED') ||
    raw.includes('API_KEY_INVALID')
  ) {
    return {
      status: 403,
      isQuotaError: false,
      message:
        'Gemini API key was rejected (403). Please verify your GEMINI_API_KEY in Settings > Secrets.',
    };
  }
  if (raw.includes('404') || raw.includes('NOT_FOUND')) {
    return {
      status: 404,
      isQuotaError: false,
      message: 'Requested Gemini model was not found. Please verify model availability.',
    };
  }
  return {
    status: 500,
    isQuotaError: false,
    message: raw || 'Gemini API request failed.',
  };
}

export interface GeneratedBriefingResult {
  headline: string;
  youtubeDescription: string;
  tags: string[];
  holidayTieIn: string;
  stories: TechStory[];
  narrationScript: string;
  segments: BroadcastSegmentTiming[];
  groundingSources: GroundingSource[];
  wavBuffer: Buffer | null;
  audioDurationSec: number;
  ttsWarning: string | null;
}

function parseWavDurationSeconds(wavBuffer: Buffer): number {
  if (wavBuffer.length < 44) return 42;
  const sampleRate = wavBuffer.readUInt32LE(24) || 24000;
  const byteRate = wavBuffer.readUInt32LE(28) || sampleRate * 2;
  const dataSize = Math.max(0, wavBuffer.length - 44);
  if (byteRate <= 0) return 42;
  return Math.max(8, Math.round((dataSize / byteRate) * 10) / 10);
}

export function computeProportionalTimings(
  inputs: SegmentScriptInput[],
  totalDurationSec: number
): BroadcastSegmentTiming[] {
  const safeDur = Math.max(12, totalDurationSec);
  const weights = inputs.map((item) => {
    const words = item.text.trim().split(/\s+/).filter(Boolean).length;
    const sentences = (item.text.match(/[.!?]+/g) || []).length;
    return Math.max(3, words + sentences * 1.8);
  });
  const totalWeight = weights.reduce((sum, w) => sum + w, 0) || 1;

  let cursor = 0;
  return inputs.map((item, idx) => {
    const startSec = Math.round(cursor * 100) / 100;
    const slice = (weights[idx] / totalWeight) * safeDur;
    cursor = idx === inputs.length - 1 ? safeDur : cursor + slice;
    const endSec = Math.round(cursor * 100) / 100;
    return {
      kind: item.kind,
      ...(typeof item.storyIndex === 'number' ? { storyIndex: item.storyIndex } : {}),
      label: item.label,
      startSec,
      endSec,
    };
  });
}

interface ParsedStoryJson {
  title: string;
  category: string;
  summary: string;
  impact: string;
  narration: string;
  sourceTitle: string;
  sourceUrl: string;
}

interface ParsedBriefingJson {
  headline: string;
  youtubeDescription: string;
  tags: string[];
  holidayTieIn: string;
  introNarration: string;
  stories: ParsedStoryJson[];
  outroNarration: string;
}

export async function generateDailyTechBriefing(params: {
  dateISO: string;
  dayLabel: string;
  editionSlot?: EditionSlot;
  nearestHoliday: NearestHoliday;
  voiceMode: VoiceMode;
  voiceName: VoiceName;
}): Promise<GeneratedBriefingResult> {
  const { dateISO, dayLabel, editionSlot = 'morning', nearestHoliday, voiceMode, voiceName } = params;
  const ai = getAiClient();
  const isEvening = editionSlot === 'evening';
  const editionDescriptor = isEvening ? 'Night Edition' : 'Morning Edition';

  // Step 1: Fetch real-time tech headlines directly from free public RSS/HN feeds (zero Gemini Search quota!)
  const liveHeadlines = await fetchLiveTechHeadlines();
  const groundingSources: GroundingSource[] = liveHeadlines.slice(0, 6).map((item) => ({
    title: `${item.source}: ${item.title}`,
    uri: item.url,
  }));

  const holidayTimingText =
    nearestHoliday.daysAway === 0
      ? `Today is ${nearestHoliday.name}.`
      : nearestHoliday.daysAway === 1
        ? `Tomorrow is ${nearestHoliday.name} (1 day away).`
        : `${nearestHoliday.name} is ${nearestHoliday.daysAway} days away on ${nearestHoliday.dateISO}.`;

  const headlinesPromptBlock =
    liveHeadlines.length > 0
      ? liveHeadlines
          .map(
            (h, i) =>
              `[${i + 1}] (${h.source}) ${h.title}${h.summary ? ` — ${h.summary}` : ''} | URL: ${h.url}`
          )
          .join('\n')
      : 'No external RSS headlines returned; summarize major ongoing themes in AI, semiconductors, cloud platforms, and cybersecurity.';

  // Step 2: Single free-tier call using gemini-3.1-flash-lite with ThinkingLevel.MINIMAL
  let parsed: ParsedBriefingJson;
  try {
    const response = await ai.models.generateContent({
      model: 'gemini-3.1-flash-lite',
      contents: `Today is ${dayLabel} (${dateISO}). Broadcast slot: ${editionDescriptor}. ${holidayTimingText}
Holiday context: ${nearestHoliday.summary}

Select the 3 biggest technology stories from these live headlines and build this ${editionDescriptor.toLowerCase()} video broadcast package:
${headlinesPromptBlock}`,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        systemInstruction:
          `You are the producer of Daybreak Tech. This is the ${editionDescriptor} (${isEvening ? 'use a natural evening greeting like Good evening and frame it as tonight\'s recap' : 'use a natural morning greeting like Good morning and frame it as today\'s morning briefing'}). Produce factual editorial copy and a segmented broadcast script with no markdown or stage directions. Write introNarration (18-24 words stating the greeting, day, date, nearest holiday, and days away), exactly 3 stories each with its own spoken story narration (22-26 words covering only that story), and outroNarration (8-12 words signing off cleanly). Total spoken script should stay around 95-115 words so the full video fits comfortably inside 45-54 seconds.`,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            headline: {
              type: Type.STRING,
              description: 'YouTube video title (max 85 chars) with date/day and top story.',
            },
            youtubeDescription: {
              type: Type.STRING,
              description: 'YouTube description covering the date, nearest holiday, and 3 stories.',
            },
            tags: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            holidayTieIn: {
              type: Type.STRING,
              description: 'One concise sentence about the nearest holiday and days away.',
            },
            introNarration: {
              type: Type.STRING,
              description:
                'Spoken intro (18-24 words): greet viewers, state today day and date, and mention the nearest holiday and days away.',
            },
            stories: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  category: { type: Type.STRING },
                  summary: { type: Type.STRING },
                  impact: { type: Type.STRING },
                  narration: {
                    type: Type.STRING,
                    description:
                      'Spoken anchor lines specifically for this single story (22-26 words, plain prose).',
                  },
                  sourceTitle: { type: Type.STRING },
                  sourceUrl: { type: Type.STRING },
                },
                required: [
                  'title',
                  'category',
                  'summary',
                  'impact',
                  'narration',
                  'sourceTitle',
                  'sourceUrl',
                ],
              },
            },
            outroNarration: {
              type: Type.STRING,
              description: 'Brief spoken sign-off (8-12 words).',
            },
          },
          required: [
            'headline',
            'youtubeDescription',
            'tags',
            'holidayTieIn',
            'introNarration',
            'stories',
            'outroNarration',
          ],
        },
      },
    });

    parsed = JSON.parse((response.text ?? '{}').trim()) as ParsedBriefingJson;
  } catch (err) {
    const formatted = formatGeminiError(err);
    throw new Error(formatted.message);
  }

  const stories: TechStory[] = (Array.isArray(parsed.stories) ? parsed.stories : [])
    .slice(0, 3)
    .map((s) => {
      const title = (s.title || 'Technology Update').trim();
      const summary = (s.summary || title).trim();
      return {
        title,
        category: (s.category || 'Tech').trim(),
        summary,
        impact: (s.impact || 'Notable development across the technology sector.').trim(),
        narration: (s.narration || summary || title).trim(),
        sourceTitle: (s.sourceTitle || 'Verified Briefing').trim(),
        sourceUrl: (s.sourceUrl || '').trim(),
      };
    });

  const introText = (
    parsed.introNarration ||
    `${isEvening ? 'Good evening' : 'Good morning'}, today is ${dayLabel}. ${holidayTimingText}`
  ).trim();
  const outroText = (
    parsed.outroNarration ||
    (isEvening
      ? 'Thanks for watching Daybreak Tech Night Edition. See you in the morning.'
      : 'Thanks for watching Daybreak Tech. See you tonight.')
  ).trim();

  const segmentInputs: SegmentScriptInput[] = [
    {
      kind: 'intro',
      label: 'Daily Opening & Holiday',
      text: introText,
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
      text: outroText,
    },
  ];

  const narrationScript = segmentInputs.map((s) => s.text).join(' ');
  const wordCount = narrationScript.split(/\s+/).filter(Boolean).length;
  let audioDurationSec = Math.max(24, Math.min(56, Math.round(wordCount / 2.25)));
  let wavBuffer: Buffer | null = null;
  let segments: BroadcastSegmentTiming[] = computeProportionalTimings(
    segmentInputs,
    audioDurationSec
  );
  let ttsWarning: string | null = null;

  if (voiceMode === 'gemini') {
    try {
      const ttsAi = getTtsAiClient();
      const ttsResponse = await ttsAi.models.generateContent({
        model: 'gemini-3.8-flash-lite-tts',
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: narrationScript,
                speechMetadata: {
                  style: 'Clear, authoritative morning tech news broadcast anchor',
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName,
              },
            },
          },
        },
      });

      const base64Audio =
        ttsResponse.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;

      if (base64Audio) {
        wavBuffer = Buffer.from(base64Audio, 'base64');
        audioDurationSec = parseWavDurationSeconds(wavBuffer);
        segments = computeProportionalTimings(segmentInputs, audioDurationSec);
      } else {
        ttsWarning = 'Gemini TTS returned empty audio; switched to local Kokoro Neural TTS.';
      }
    } catch (err) {
      const formatted = formatGeminiError(err);
      ttsWarning = formatted.isQuotaError
        ? 'Gemini TTS quota reached (429); switched to local Kokoro Neural TTS.'
        : `Gemini TTS unavailable (${formatted.message}); switched to local Kokoro Neural TTS.`;
    }
  }

  // Primary free neural voice (exact per-segment synthesis so every visual story card locks to voice)
  if ((voiceMode === 'kokoro' || (voiceMode === 'gemini' && !wavBuffer)) && narrationScript) {
    try {
      const kokoroResult = await synthesizeKokoroSegments(segmentInputs, voiceName);
      wavBuffer = kokoroResult.wavBuffer;
      audioDurationSec = kokoroResult.audioDurationSec;
      segments = kokoroResult.timings;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ttsWarning = `Local Kokoro neural voice unavailable (${msg}); falling back to browser voice.`;
    }
  }

  return {
    headline: parsed.headline || `Daybreak Tech ${editionDescriptor} — ${dayLabel}`,
    youtubeDescription:
      parsed.youtubeDescription || `${dayLabel} Tech News ${editionDescriptor}`,
    tags: Array.isArray(parsed.tags) ? parsed.tags.slice(0, 8) : ['Tech News', 'Daily Briefing'],
    holidayTieIn: parsed.holidayTieIn || nearestHoliday.summary,
    stories,
    narrationScript,
    segments,
    groundingSources,
    wavBuffer,
    audioDurationSec,
    ttsWarning,
  };
}
