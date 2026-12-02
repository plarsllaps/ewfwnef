import type { NearestHoliday } from '../src/types/studio.ts';

interface HolidayRule {
  name: string;
  summary: string;
  computeDate: (year: number) => Date;
}

function nthWeekdayOfMonth(year: number, monthZeroBased: number, weekday: number, nth: number): Date {
  const firstDay = new Date(Date.UTC(year, monthZeroBased, 1));
  const firstWeekday = firstDay.getUTCDay();
  const offset = (weekday - firstWeekday + 7) % 7;
  const dayOfMonth = 1 + offset + (nth - 1) * 7;
  return new Date(Date.UTC(year, monthZeroBased, dayOfMonth));
}

function lastWeekdayOfMonth(year: number, monthZeroBased: number, weekday: number): Date {
  const lastDay = new Date(Date.UTC(year, monthZeroBased + 1, 0));
  const lastWeekday = lastDay.getUTCDay();
  const offset = (lastWeekday - weekday + 7) % 7;
  return new Date(Date.UTC(year, monthZeroBased + 1, -offset));
}

function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31) - 1;
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month, day));
}

const HOLIDAY_RULES: HolidayRule[] = [
  {
    name: "New Year's Day",
    summary: 'Marks the start of the new calendar year and annual tech roadmaps.',
    computeDate: (y) => new Date(Date.UTC(y, 0, 1)),
  },
  {
    name: 'Martin Luther King Jr. Day',
    summary: 'Federal day of service honoring civil rights leadership.',
    computeDate: (y) => nthWeekdayOfMonth(y, 0, 1, 3),
  },
  {
    name: "Valentine's Day",
    summary: 'Annual celebration of connection and consumer commerce peaks.',
    computeDate: (y) => new Date(Date.UTC(y, 1, 14)),
  },
  {
    name: "Presidents' Day",
    summary: 'US federal holiday observed on the third Monday of February.',
    computeDate: (y) => nthWeekdayOfMonth(y, 1, 1, 3),
  },
  {
    name: 'Pi Day',
    summary: 'Celebrated across mathematics, engineering, and computing communities.',
    computeDate: (y) => new Date(Date.UTC(y, 2, 14)),
  },
  {
    name: 'Easter Sunday',
    summary: 'Spring holiday observed across global calendars.',
    computeDate: (y) => easterSunday(y),
  },
  {
    name: 'Earth Day',
    summary: 'Global observance spotlighting clean energy, climate tech, and sustainability.',
    computeDate: (y) => new Date(Date.UTC(y, 3, 22)),
  },
  {
    name: 'Memorial Day',
    summary: 'US federal holiday observed on the final Monday of May.',
    computeDate: (y) => lastWeekdayOfMonth(y, 4, 1),
  },
  {
    name: 'Juneteenth',
    summary: 'US federal holiday commemorating freedom and emancipation.',
    computeDate: (y) => new Date(Date.UTC(y, 5, 19)),
  },
  {
    name: 'Independence Day',
    summary: 'US national holiday celebrated on the Fourth of July.',
    computeDate: (y) => new Date(Date.UTC(y, 6, 4)),
  },
  {
    name: 'Labor Day',
    summary: 'First Monday of September recognizing workforce and industry.',
    computeDate: (y) => nthWeekdayOfMonth(y, 8, 1, 1),
  },
  {
    name: 'Halloween',
    summary: 'October 31 observance known for creative hardware and visual tech.',
    computeDate: (y) => new Date(Date.UTC(y, 9, 31)),
  },
  {
    name: 'Veterans Day',
    summary: 'Annual observance honoring military service members.',
    computeDate: (y) => new Date(Date.UTC(y, 10, 11)),
  },
  {
    name: 'Thanksgiving Day',
    summary: 'Fourth Thursday of November ahead of the peak retail & hardware quarter.',
    computeDate: (y) => nthWeekdayOfMonth(y, 10, 4, 4),
  },
  {
    name: 'Winter Solstice',
    summary: 'Astronomical start of winter in the Northern Hemisphere.',
    computeDate: (y) => new Date(Date.UTC(y, 11, 21)),
  },
  {
    name: 'Christmas Day',
    summary: 'Major year-end holiday during the peak consumer device season.',
    computeDate: (y) => new Date(Date.UTC(y, 11, 25)),
  },
  {
    name: "New Year's Eve",
    summary: 'Final day of the calendar year before annual transitions.',
    computeDate: (y) => new Date(Date.UTC(y, 11, 31)),
  },
];

export function formatDateISOInTimezone(date: Date, timezone: string): {
  dateISO: string;
  dayLabel: string;
  timeHHMM: string;
} {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);

    const map: Record<string, string> = {};
    for (const p of parts) {
      map[p.type] = p.value;
    }

    const hour = map.hour === '24' ? '00' : (map.hour || '00');
    const dateISO = `${map.year}-${map.month}-${map.day}`;
    const timeHHMM = `${hour}:${map.minute || '00'}`;

    const dayLabel = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    }).format(date);

    return { dateISO, dayLabel, timeHHMM };
  } catch {
    const iso = date.toISOString().slice(0, 10);
    const time = date.toISOString().slice(11, 16);
    const label = date.toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    });
    return { dateISO: iso, dayLabel: label, timeHHMM: time };
  }
}

export function getNearestHoliday(dateISO: string): NearestHoliday {
  const [yStr, mStr, dStr] = dateISO.split('-');
  const year = Number(yStr) || new Date().getUTCFullYear();
  const month = (Number(mStr) || 1) - 1;
  const day = Number(dStr) || 1;
  const targetMs = Date.UTC(year, month, day);

  const candidates: Array<{ name: string; summary: string; dt: Date; diffDays: number }> = [];

  for (const yr of [year, year + 1]) {
    for (const rule of HOLIDAY_RULES) {
      const dt = rule.computeDate(yr);
      const diffDays = Math.round((dt.getTime() - targetMs) / 86_400_000);
      if (diffDays >= 0) {
        candidates.push({ name: rule.name, summary: rule.summary, dt, diffDays });
      }
    }
  }

  candidates.sort((a, b) => a.diffDays - b.diffDays);
  const nearest = candidates[0] ?? {
    name: "New Year's Day",
    summary: 'Marks the start of the new calendar year.',
    dt: new Date(Date.UTC(year + 1, 0, 1)),
    diffDays: 30,
  };

  return {
    name: nearest.name,
    dateISO: nearest.dt.toISOString().slice(0, 10),
    daysAway: nearest.diffDays,
    summary: nearest.summary,
  };
}
