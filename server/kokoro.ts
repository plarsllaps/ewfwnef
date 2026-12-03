import fs from 'fs';
import path from 'path';
import type { KokoroTTS } from 'kokoro-js';
import { getDataDir } from './storage.ts';
import type { BroadcastSegmentTiming, VoiceName } from '../src/types/studio.ts';

type KokoroVoiceId = 'af_kore' | 'am_michael' | 'am_puck' | 'am_fenrir' | 'af_heart';

const VOICE_MAP: Record<VoiceName, KokoroVoiceId> = {
  Kore: 'af_kore',
  Charon: 'am_michael',
  Puck: 'am_puck',
  Fenrir: 'am_fenrir',
  Zephyr: 'af_heart',
};

const SAMPLE_RATE = 24000;
const KOKORO_ANCHOR_SPEED = 0.94;
const SENTENCE_PAUSE_SEC = 0.16;
const CHAPTER_PAUSE_SEC = 0.44;
const OUTRO_TAIL_SEC = 0.3;

export interface SegmentScriptInput {
  kind: 'intro' | 'story' | 'outro';
  storyIndex?: number;
  label: string;
  text: string;
}

export interface KokoroSynthesisResult {
  wavBuffer: Buffer;
  audioDurationSec: number;
  timings: BroadcastSegmentTiming[];
}

let ttsPromise: Promise<KokoroTTS> | null = null;

function resolveModelCacheDir(): string | null {
  const explicitCache = (
    process.env.DAYBREAK_MODEL_CACHE_DIR ||
    process.env.HF_HUB_CACHE ||
    ''
  ).trim();
  const targetDir = explicitCache
    ? path.resolve(explicitCache)
    : path.resolve(getDataDir(), 'models');
  try {
    fs.mkdirSync(targetDir, { recursive: true });
    return targetDir;
  } catch {
    return null;
  }
}

async function getKokoroInstance(): Promise<KokoroTTS> {
  if (!ttsPromise) {
    ttsPromise = (async () => {
      const [{ env: transformersEnv }, { KokoroTTS: KokoroTTSClass }] = await Promise.all([
        import('@huggingface/transformers'),
        import('kokoro-js'),
      ]);
      const cacheDir = resolveModelCacheDir();
      if (cacheDir) {
        transformersEnv.cacheDir = cacheDir;
      }
      return KokoroTTSClass.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', {
        dtype: 'q8',
      });
    })().catch((err) => {
      ttsPromise = null;
      throw err;
    });
  }
  return ttsPromise;
}

const ABBREVIATIONS = new Set([
  'mr.',
  'mrs.',
  'ms.',
  'dr.',
  'prof.',
  'sr.',
  'jr.',
  'inc.',
  'ltd.',
  'co.',
  'vs.',
  'no.',
  'u.s.',
  'u.k.',
  'e.g.',
  'i.e.',
  'a.m.',
  'p.m.',
]);

/**
 * Splits narration into Kokoro-safe chunks (under ~50 words) without splitting
 * decimals ($1.2B) or truncating past Kokoro's 510-token limit.
 */
export function splitIntoSpokenChunks(input: string, maxWordsPerChunk = 50): string[] {
  const cleaned = input.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (cleaned.split(/\s+/).length <= maxWordsPerChunk) {
    return [cleaned];
  }

  const tokens = cleaned.split(' ');
  const sentences: string[] = [];
  let buf: string[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    buf.push(tok);
    const endsSentence = /[.!?]["'”’)]*$/.test(tok);
    const bareLower = tok.replace(/["'”’)]+$/g, '').toLowerCase();
    const isInitialism = /^([a-z]\.){2,}$/i.test(bareLower);
    const isAbbrev = ABBREVIATIONS.has(bareLower) || isInitialism;
    const isLast = i === tokens.length - 1;

    if ((endsSentence && !isAbbrev) || isLast) {
      const sentence = buf.join(' ').trim();
      if (sentence) sentences.push(sentence);
      buf = [];
    }
  }

  // Group short consecutive sentences up to maxWordsPerChunk, and split overly long sentences
  const chunks: string[] = [];
  let current = '';
  for (const s of sentences) {
    const candidate = current ? `${current} ${s}` : s;
    if (candidate.split(/\s+/).length <= maxWordsPerChunk) {
      current = candidate;
      continue;
    }
    if (current) {
      chunks.push(current.trim());
      current = '';
    }
    if (s.split(/\s+/).length <= maxWordsPerChunk) {
      current = s;
      continue;
    }
    const parts = s.split(/(?<=[,;:\u2014-])\s+/);
    for (const part of parts) {
      const partCandidate = current ? `${current} ${part}` : part;
      if (partCandidate.split(/\s+/).length > maxWordsPerChunk && current) {
        chunks.push(current.trim());
        current = part;
      } else {
        current = partCandidate;
      }
    }
  }
  if (current.trim()) {
    chunks.push(current.trim());
  }

  return chunks;
}

function trimSilenceEdges(samples: Float32Array, threshold = 0.004): Float32Array {
  let start = 0;
  const maxLeadTrim = Math.min(samples.length, Math.floor(SAMPLE_RATE * 0.18));
  while (start < maxLeadTrim && Math.abs(samples[start]) < threshold) {
    start++;
  }

  let end = samples.length;
  const minEnd = Math.max(start + 1, samples.length - Math.floor(SAMPLE_RATE * 0.28));
  while (end > minEnd && Math.abs(samples[end - 1]) < threshold) {
    end--;
  }

  return samples.subarray(start, end);
}

function concatFloat32(arrays: Float32Array[]): Float32Array {
  const totalLen = arrays.reduce((sum, arr) => sum + arr.length, 0);
  const out = new Float32Array(totalLen);
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr, offset);
    offset += arr.length;
  }
  return out;
}

function encodePcm16Wav(samples: Float32Array, sampleRate = SAMPLE_RATE): Buffer {
  const dataLength = samples.length * 2;
  const buffer = Buffer.allocUnsafe(44 + dataLength);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataLength, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  buffer.writeUInt16LE(1, 22); // Channels = 1 (Mono)
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); // ByteRate
  buffer.writeUInt16LE(2, 32); // BlockAlign
  buffer.writeUInt16LE(16, 34); // BitsPerSample
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataLength, 40);

  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    buffer.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }

  return buffer;
}

export async function synthesizeKokoroSegments(
  segments: SegmentScriptInput[],
  voiceName: VoiceName
): Promise<KokoroSynthesisResult> {
  const tts = await getKokoroInstance();
  const voice = VOICE_MAP[voiceName] ?? 'af_heart';

  const activeSegments = segments.filter((seg) => seg.text.trim().length > 0);
  const pcmParts: Float32Array[] = [];
  const timings: BroadcastSegmentTiming[] = [];

  const sentenceSilence = new Float32Array(Math.round(SAMPLE_RATE * SENTENCE_PAUSE_SEC));
  const halfChapterSilence = new Float32Array(
    Math.round(SAMPLE_RATE * (CHAPTER_PAUSE_SEC / 2))
  );
  const tailSilence = new Float32Array(Math.round(SAMPLE_RATE * OUTRO_TAIL_SEC));

  let cursorSamples = 0;

  for (let segIdx = 0; segIdx < activeSegments.length; segIdx++) {
    const seg = activeSegments[segIdx];
    const chunks = splitIntoSpokenChunks(seg.text);
    const startSamples = cursorSamples;

    if (segIdx > 0) {
      // Visual card switches at the start of this segment, followed by a brief 0.22s breath before speech
      pcmParts.push(halfChapterSilence);
      cursorSamples += halfChapterSilence.length;
    }

    for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
      if (cIdx > 0) {
        pcmParts.push(sentenceSilence);
        cursorSamples += sentenceSilence.length;
      }
      const raw = await tts.generate(chunks[cIdx], {
        voice,
        speed: KOKORO_ANCHOR_SPEED,
      });
      const trimmed = trimSilenceEdges(raw.audio);
      pcmParts.push(trimmed);
      cursorSamples += trimmed.length;
    }

    if (segIdx < activeSegments.length - 1) {
      pcmParts.push(halfChapterSilence);
      cursorSamples += halfChapterSilence.length;
    } else {
      pcmParts.push(tailSilence);
      cursorSamples += tailSilence.length;
    }

    const prevEndSec = segIdx > 0 ? timings[segIdx - 1].endSec : 0;
    timings.push({
      kind: seg.kind,
      ...(typeof seg.storyIndex === 'number' ? { storyIndex: seg.storyIndex } : {}),
      label: seg.label,
      startSec: segIdx === 0 ? 0 : prevEndSec,
      endSec: Math.round((cursorSamples / SAMPLE_RATE) * 100) / 100,
    });
    void startSamples;
  }

  const combinedPcm = concatFloat32(pcmParts);
  const wavBuffer = encodePcm16Wav(combinedPcm, SAMPLE_RATE);
  const audioDurationSec = Math.max(
    8,
    Math.round((combinedPcm.length / SAMPLE_RATE) * 10) / 10
  );

  return {
    wavBuffer,
    audioDurationSec,
    timings,
  };
}

export async function synthesizeKokoroWav(
  text: string,
  voiceName: VoiceName
): Promise<Buffer> {
  const result = await synthesizeKokoroSegments(
    [{ kind: 'intro', label: 'Full Narration', text }],
    voiceName
  );
  return result.wavBuffer;
}
