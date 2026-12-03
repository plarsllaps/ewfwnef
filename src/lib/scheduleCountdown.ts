import type { EditionSlot, ScheduleConfig } from '../types/studio';

export interface NextScheduledRunInfo {
  slot: EditionSlot;
  label: string;
  timeHHMM: string;
  timezone: string;
  targetMs: number;
  remainingMs: number;
}

interface WallClockParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function getWallClockInTimezone(date: Date, timezone: string): WallClockParts {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(date);

    const map: Record<string, string> = {};
    for (const p of parts) {
      map[p.type] = p.value;
    }

    const hourNum = Number(map.hour);
    return {
      year: Number(map.year),
      month: Number(map.month),
      day: Number(map.day),
      hour: hourNum === 24 ? 0 : hourNum,
      minute: Number(map.minute),
      second: Number(map.second),
    };
  } catch {
    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
      second: date.getUTCSeconds(),
    };
  }
}

/**
 * Resolves a wall-clock (year, month, day, hour, minute) in an IANA timezone
 * into an exact UTC epoch timestamp in milliseconds.
 */
function zonedWallClockToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string
): number {
  const desiredUtcWallMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let candidateMs = desiredUtcWallMs;

  // Two-pass fixed-point offset correction handles timezone offsets & DST transitions cleanly
  for (let i = 0; i < 2; i++) {
    const actual = getWallClockInTimezone(new Date(candidateMs), timezone);
    const actualUtcWallMs = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
      0
    );
    candidateMs += desiredUtcWallMs - actualUtcWallMs;
  }

  return candidateMs;
}

function parseHHMM(raw: string, fallbackHour: number): { hour: number; minute: number; normalized: string } {
  const match = /^(\d{2}):(\d{2})$/.exec((raw || '').trim());
  if (!match) {
    return {
      hour: fallbackHour,
      minute: 0,
      normalized: `${String(fallbackHour).padStart(2, '0')}:00`,
    };
  }
  const hour = Math.min(23, Math.max(0, Number(match[1])));
  const minute = Math.min(59, Math.max(0, Number(match[2])));
  return {
    hour,
    minute,
    normalized: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
}

export function getNextScheduledRun(
  config: Pick<ScheduleConfig, 'enabled' | 'dailyTimeLocal' | 'eveningEnabled' | 'eveningTimeLocal' | 'timezone'>,
  now: Date = new Date()
): NextScheduledRunInfo | null {
  const timezone = config.timezone || 'America/Los_Angeles';
  const activeSlots: Array<{ slot: EditionSlot; label: string; timeRaw: string; fallbackHour: number }> = [];

  if (config.enabled) {
    activeSlots.push({
      slot: 'morning',
      label: 'Morning',
      timeRaw: config.dailyTimeLocal,
      fallbackHour: 8,
    });
  }
  if (config.eveningEnabled ?? true) {
    activeSlots.push({
      slot: 'evening',
      label: 'Night',
      timeRaw: config.eveningTimeLocal,
      fallbackHour: 20,
    });
  }

  if (activeSlots.length === 0) {
    return null;
  }

  const nowMs = now.getTime();
  const wallNow = getWallClockInTimezone(now, timezone);

  const candidates: NextScheduledRunInfo[] = [];

  for (const entry of activeSlots) {
    const parsed = parseHHMM(entry.timeRaw, entry.fallbackHour);
    for (let dayOffset = 0; dayOffset <= 2; dayOffset++) {
      const targetUtcMs = zonedWallClockToUtcMs(
        wallNow.year,
        wallNow.month,
        wallNow.day + dayOffset,
        parsed.hour,
        parsed.minute,
        timezone
      );
      if (targetUtcMs > nowMs) {
        candidates.push({
          slot: entry.slot,
          label: entry.label,
          timeHHMM: parsed.normalized,
          timezone,
          targetMs: targetUtcMs,
          remainingMs: targetUtcMs - nowMs,
        });
        break;
      }
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.targetMs - b.targetMs);
  return candidates[0];
}

export function formatCountdown(remainingMs: number): string {
  const totalSec = Math.max(0, Math.floor(remainingMs / 1000));
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;

  return `${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
}
