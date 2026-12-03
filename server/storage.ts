import fs from 'fs';
import path from 'path';
import type { DailyEdition, ScheduleConfig, StudioState } from '../src/types/studio.ts';

export function getDataDir(): string {
  const custom = (process.env.DAYBREAK_DATA_DIR || '').trim();
  return custom ? path.resolve(custom) : path.resolve(process.cwd(), 'data');
}

const DATA_DIR = getDataDir();
const MEDIA_DIR = path.resolve(DATA_DIR, 'media');
const STATE_FILE = path.resolve(DATA_DIR, 'studio-state.json');

const DEFAULT_CONFIG: ScheduleConfig = {
  enabled: true,
  dailyTimeLocal: '08:00',
  eveningEnabled: true,
  eveningTimeLocal: '20:00',
  timezone: 'America/Los_Angeles',
  autoRenderVideo: true,
  autoUploadToYouTube: false,
  defaultPrivacy: 'private',
  voiceMode: 'kokoro',
  voiceName: 'Kore',
  backdropTheme: 'studio',
};

const DEFAULT_STATE: StudioState = {
  scheduleConfig: DEFAULT_CONFIG,
  editions: [],
  lastScheduledRunDate: null,
  lastScheduledMorningDate: null,
  lastScheduledEveningDate: null,
  lastError: null,
};

function ensureDirs(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(MEDIA_DIR)) {
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
  }
}

export function sanitizeMediaFilename(name: string): string {
  const cleaned = path.basename(name);
  if (!/^[a-zA-Z0-9._-]+$/.test(cleaned)) {
    throw new Error('Invalid media filename');
  }
  if (!cleaned.endsWith('.wav') && !cleaned.endsWith('.webm')) {
    throw new Error('Unsupported media extension');
  }
  const resolved = path.resolve(MEDIA_DIR, cleaned);
  if (!resolved.startsWith(MEDIA_DIR + path.sep)) {
    throw new Error('Path traversal blocked');
  }
  return resolved;
}

export function readStudioState(): StudioState {
  ensureDirs();
  if (!fs.existsSync(STATE_FILE)) {
    writeStudioState(DEFAULT_STATE);
    return structuredClone(DEFAULT_STATE);
  }
  try {
    const raw = fs.readFileSync(STATE_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<StudioState>;
    return {
      scheduleConfig: { ...DEFAULT_CONFIG, ...(parsed.scheduleConfig ?? {}) },
      editions: Array.isArray(parsed.editions) ? parsed.editions : [],
      lastScheduledRunDate: parsed.lastScheduledRunDate ?? null,
      lastScheduledMorningDate:
        parsed.lastScheduledMorningDate ?? parsed.lastScheduledRunDate ?? null,
      lastScheduledEveningDate: parsed.lastScheduledEveningDate ?? null,
      lastError: parsed.lastError ?? null,
    };
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

export function writeStudioState(state: StudioState): void {
  ensureDirs();
  const tmpPath = path.resolve(
    DATA_DIR,
    `studio-state.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp.json`
  );
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf-8');
  fs.renameSync(tmpPath, STATE_FILE);
}

export function mutateStudioState(
  mutator: (state: StudioState) => StudioState | void
): StudioState {
  const current = readStudioState();
  const result = mutator(current) ?? current;
  writeStudioState(result);
  return result;
}

export function upsertEdition(edition: DailyEdition): StudioState {
  return mutateStudioState((state) => {
    const existingIdx = state.editions.findIndex((e) => e.id === edition.id);
    if (existingIdx >= 0) {
      state.editions[existingIdx] = edition;
    } else {
      state.editions.unshift(edition);
    }
    // Keep latest 30 editions cleanly
    state.editions = state.editions.slice(0, 30);
    state.lastError = null;
  });
}

export function updateEdition(
  id: string,
  updater: (edition: DailyEdition) => DailyEdition
): DailyEdition | null {
  let updated: DailyEdition | null = null;
  const state = readStudioState();
  const idx = state.editions.findIndex((e) => e.id === id);
  if (idx < 0) return null;
  updated = updater(state.editions[idx]);
  state.editions[idx] = updated;
  writeStudioState(state);
  return updated;
}

export function saveMediaBuffer(filename: string, buffer: Buffer): string {
  ensureDirs();
  const safePath = sanitizeMediaFilename(filename);
  const tmpPath = `${safePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, buffer);
  fs.renameSync(tmpPath, safePath);
  return `/api/media/${path.basename(safePath)}`;
}

export function getMediaFilePath(filename: string): string | null {
  ensureDirs();
  try {
    const safePath = sanitizeMediaFilename(filename);
    if (!fs.existsSync(safePath)) return null;
    return safePath;
  } catch {
    return null;
  }
}
