import { execFile, execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import type {
  BackdropTheme,
  BroadcastSegmentTiming,
  DailyEdition,
  VideoFormat,
} from '../src/types/studio.ts';
import { getMediaFilePath, sanitizeMediaFilename } from './storage.ts';

const execFileAsync = promisify(execFile);

const BACKDROP_FILES: Record<BackdropTheme, string> = {
  studio: path.resolve(
    process.cwd(),
    'src/assets/images/studio_backdrop_slate_1796247630228.jpg'
  ),
  silicon: path.resolve(
    process.cwd(),
    'src/assets/images/tech_macro_silicon_1796247630814.jpg'
  ),
  holiday: path.resolve(
    process.cwd(),
    'src/assets/images/holiday_ambient_warm_1796247631468.jpg'
  ),
};

let cachedRendererSupport: boolean | null = null;

export function isServerRendererAvailable(): boolean {
  if (cachedRendererSupport !== null) return cachedRendererSupport;
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('convert', ['-version'], { stdio: 'ignore' });
    cachedRendererSupport = true;
  } catch {
    cachedRendererSupport = false;
  }
  return cachedRendererSupport;
}

function sanitizeMagickCaption(raw: string): string {
  const cleaned = (raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/%/g, '%%')
    .replace(/\s+/g, ' ')
    .trim();
  // Prevent ImageMagick from treating a leading '@' as a file read directive
  if (cleaned.startsWith('@')) {
    return ` ${cleaned.slice(1)}`;
  }
  return cleaned || 'Daybreak Tech';
}

function resolveSegmentTimings(edition: DailyEdition): BroadcastSegmentTiming[] {
  const totalDur = Math.max(8, edition.audioDurationSec || 42);
  if (edition.segments && edition.segments.length > 0) {
    const recordedEnd = Math.max(1, edition.segments[edition.segments.length - 1].endSec);
    const scale = Math.abs(totalDur - recordedEnd) > 0.35 ? totalDur / recordedEnd : 1;
    let prevEnd = 0;
    return edition.segments.map((seg, idx) => {
      const startSec = idx === 0 ? 0 : prevEnd;
      const endSec =
        idx === edition.segments!.length - 1
          ? totalDur
          : Math.max(startSec + 0.25, seg.endSec * scale);
      prevEnd = endSec;
      return { ...seg, startSec, endSec };
    });
  }

  const stories = edition.stories || [];
  const items: Array<{
    kind: 'intro' | 'story' | 'outro';
    storyIndex?: number;
    label: string;
    weight: number;
  }> = [
    {
      kind: 'intro',
      label: 'Daily Opening & Holiday',
      weight: Math.max(
        14,
        `${edition.dayLabel} ${edition.nearestHoliday.name} ${edition.holidayTieIn}`.split(/\s+/)
          .length
      ),
    },
    ...stories.map((story, idx) => ({
      kind: 'story' as const,
      storyIndex: idx,
      label: `${story.category}: ${story.title}`,
      weight: Math.max(16, (story.narration || story.summary || story.title).split(/\s+/).length),
    })),
    {
      kind: 'outro',
      label: 'Daily Sign-Off & Holiday Reminder',
      weight: 9,
    },
  ];

  const weightSum = items.reduce((sum, item) => sum + item.weight, 0) || 1;
  let cursor = 0;
  return items.map((item, idx) => {
    const startSec = cursor;
    const slice = (item.weight / weightSum) * totalDur;
    cursor = idx === items.length - 1 ? totalDur : cursor + slice;
    return {
      kind: item.kind,
      ...(typeof item.storyIndex === 'number' ? { storyIndex: item.storyIndex } : {}),
      label: item.label,
      startSec,
      endSec: cursor,
    };
  });
}

async function renderBackdropBase(
  backdropTheme: BackdropTheme,
  width: number,
  height: number,
  outPath: string
): Promise<void> {
  const srcPath = BACKDROP_FILES[backdropTheme] || BACKDROP_FILES.studio;
  if (fs.existsSync(srcPath)) {
    await execFileAsync('convert', [
      srcPath,
      '-resize',
      `${width}x${height}^`,
      '-gravity',
      'center',
      '-extent',
      `${width}x${height}`,
      '-fill',
      'rgba(9,13,22,0.80)',
      '-draw',
      `rectangle 0,0 ${width},${height}`,
      outPath,
    ]);
  } else {
    await execFileAsync('convert', ['-size', `${width}x${height}`, 'xc:#0b0f17', outPath]);
  }
}

async function renderSlidePng(params: {
  baseBgPath: string;
  outPath: string;
  edition: DailyEdition;
  segment: BroadcastSegmentTiming;
  segIndex: number;
  segTotal: number;
  format: VideoFormat;
}): Promise<void> {
  const { baseBgPath, outPath, edition, segment, segIndex, segTotal, format } = params;
  const isShorts = format === 'shorts';
  const width = isShorts ? 720 : 1280;
  const height = isShorts ? 1280 : 720;

  const holidayChip = sanitizeMagickCaption(
    edition.nearestHoliday.daysAway === 0
      ? `${edition.nearestHoliday.name} · TODAY`
      : `${edition.nearestHoliday.name} · IN ${edition.nearestHoliday.daysAway} DAYS`
  );
  const dateText = sanitizeMagickCaption(edition.dayLabel.toUpperCase());

  const cardLeft = isShorts ? 42 : 70;
  const cardRight = width - cardLeft;
  const cardTop = isShorts ? 175 : 126;
  const cardBottom = isShorts ? 1130 : 624;
  const textX = cardLeft + (isShorts ? 36 : 48);
  const contentW = cardRight - cardLeft - (isShorts ? 72 : 96);

  let kicker = 'DAILY TECH BRIEFING';
  let title = edition.headline;
  let body = edition.holidayTieIn;
  let footer = `${edition.stories.length} VERIFIED TECH STORIES · AI-ASSISTED BRIEFING`;

  if (segment.kind === 'story' && typeof segment.storyIndex === 'number') {
    const story = edition.stories[segment.storyIndex];
    if (story) {
      kicker = `STORY 0${segment.storyIndex + 1} / 0${edition.stories.length} · ${story.category.toUpperCase()}`;
      title = story.title;
      body = `${story.summary}  ${story.impact}`;
      footer = `SOURCE: ${story.sourceTitle.toUpperCase()}`;
    }
  } else if (segment.kind === 'outro') {
    kicker = 'DAILY SIGN-OFF';
    title = `Next Up: ${edition.nearestHoliday.name}`;
    body = `${edition.holidayTieIn} Follow Daybreak Tech for tomorrow's morning tech briefing.`;
    footer = `DAYBREAK TECH · ${edition.dateISO} · AI-ASSISTED BRIEFING`;
  }

  const progressRatio = Math.max(0.08, Math.min(1, (segIndex + 1) / Math.max(1, segTotal)));
  const barX1 = cardLeft;
  const barX2 = cardRight;
  const barY1 = height - (isShorts ? 84 : 46);
  const barY2 = barY1 + 8;
  const barFillX2 = Math.round(barX1 + (barX2 - barX1) * progressRatio);

  const args: string[] = [
    baseBgPath,
    // Top Broadcast Header
    '-fill',
    '#f59e0b',
    '-draw',
    `roundrectangle ${cardLeft},${isShorts ? 54 : 42} ${cardLeft + (isShorts ? 210 : 210)},${isShorts ? 98 : 82} 8,8`,
    '-font',
    'Liberation-Sans-Bold',
    '-fill',
    '#090d16',
    '-pointsize',
    isShorts ? '20' : '19',
    '-annotate',
    `+${cardLeft + 18}+${isShorts ? 83 : 69}`,
    'DAYBREAK TECH',
    // Date Label
    '-font',
    'JetBrains-Mono-Medium',
    '-fill',
    '#e2e8f0',
    '-pointsize',
    isShorts ? '18' : '17',
    '-annotate',
    `+${cardLeft}+${isShorts ? 136 : 106}`,
    dateText,
    // Holiday Pill on right (or below on shorts)
    '-font',
    'JetBrains-Mono-Medium',
    '-fill',
    '#fbbf24',
    '-pointsize',
    isShorts ? '17' : '17',
    '-annotate',
    isShorts ? `+${cardLeft}+${162}` : `+${cardRight - 430}+${69}`,
    holidayChip,
    // Main Story Card
    '-fill',
    'rgba(18,24,36,0.92)',
    '-stroke',
    'rgba(148,163,184,0.28)',
    '-strokewidth',
    '2',
    '-draw',
    `roundrectangle ${cardLeft},${cardTop} ${cardRight},${cardBottom} 18,18`,
    '-stroke',
    'none',
    // Kicker
    '-font',
    'JetBrains-Mono-Bold',
    '-fill',
    '#f59e0b',
    '-pointsize',
    isShorts ? '21' : '19',
    '-annotate',
    `+${textX}+${cardTop + (isShorts ? 62 : 54)}`,
    sanitizeMagickCaption(kicker),
    // Title (wrapped via caption:)
    '-size',
    `${contentW}x${isShorts ? 290 : 175}`,
    '-background',
    'none',
    '-fill',
    '#f8fafc',
    '-font',
    'Liberation-Sans-Bold',
    '-pointsize',
    isShorts ? '44' : '40',
    `caption:${sanitizeMagickCaption(title)}`,
    '-geometry',
    `+${textX}+${cardTop + (isShorts ? 92 : 76)}`,
    '-composite',
    // Body (wrapped via caption:)
    '-size',
    `${contentW}x${isShorts ? 470 : 210}`,
    '-background',
    'none',
    '-fill',
    '#cbd5e1',
    '-font',
    'Liberation-Sans',
    '-pointsize',
    isShorts ? '29' : '24',
    `caption:${sanitizeMagickCaption(body)}`,
    '-geometry',
    `+${textX}+${cardTop + (isShorts ? 410 : 272)}`,
    '-composite',
    // Footer inside card
    '-font',
    'JetBrains-Mono-Medium',
    '-fill',
    '#94a3b8',
    '-pointsize',
    isShorts ? '19' : '17',
    '-annotate',
    `+${textX}+${cardBottom - (isShorts ? 38 : 30)}`,
    sanitizeMagickCaption(footer),
    // Progress bar track & fill
    '-fill',
    'rgba(148,163,184,0.22)',
    '-draw',
    `roundrectangle ${barX1},${barY1} ${barX2},${barY2} 4,4`,
    '-fill',
    '#f59e0b',
    '-draw',
    `roundrectangle ${barX1},${barY1} ${barFillX2},${barY2} 4,4`,
    outPath,
  ];

  await execFileAsync('convert', args);
}

export async function renderEditionFormatOnServer(
  edition: DailyEdition,
  format: VideoFormat
): Promise<string> {
  if (!isServerRendererAvailable()) {
    throw new Error('Server-side FFmpeg/ImageMagick renderer is unavailable.');
  }

  const isShorts = format === 'shorts';
  const filename = isShorts ? `${edition.id}-shorts.webm` : `${edition.id}.webm`;
  const finalPath = sanitizeMediaFilename(filename);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daybreak-render-'));

  try {
    const width = isShorts ? 720 : 1280;
    const height = isShorts ? 1280 : 720;
    const baseBgPath = path.join(tmpDir, 'base-bg.png');
    await renderBackdropBase(edition.backdropTheme || 'studio', width, height, baseBgPath);

    const segments = resolveSegmentTimings(edition);
    const totalDur = Math.max(8, edition.audioDurationSec || 42);
    const slidePaths: Array<{ imgPath: string; duration: number }> = [];

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const duration = Math.max(0.4, Number((seg.endSec - seg.startSec).toFixed(3)));
      const imgPath = path.join(tmpDir, `slide-${i}.png`);
      await renderSlidePng({
        baseBgPath,
        outPath: imgPath,
        edition,
        segment: seg,
        segIndex: i,
        segTotal: segments.length,
        format,
      });
      slidePaths.push({ imgPath, duration });
    }

    const audioFilename = edition.audioUrl
      ? edition.audioUrl.split('?')[0].split('/').pop() || ''
      : '';
    const wavPath = audioFilename ? getMediaFilePath(audioFilename) : null;

    const ffmpegArgs: string[] = ['-y'];
    for (const slide of slidePaths) {
      ffmpegArgs.push('-loop', '1', '-framerate', '15', '-t', String(slide.duration), '-i', slide.imgPath);
    }

    if (wavPath) {
      ffmpegArgs.push('-i', wavPath);
    } else {
      ffmpegArgs.push('-f', 'lavfi', '-t', String(totalDur), '-i', 'anullsrc=r=24000:cl=mono');
    }

    const n = slidePaths.length;
    const concatInputs = slidePaths.map((_, idx) => `[${idx}:v]`).join('');
    const filterComplex = `${concatInputs}concat=n=${n}:v=1:a=0,format=yuv420p[v]`;
    const tmpOutPath = path.join(tmpDir, filename);

    ffmpegArgs.push(
      '-filter_complex',
      filterComplex,
      '-map',
      '[v]',
      '-map',
      `${n}:a`,
      '-r',
      '15',
      '-c:v',
      'libvpx',
      '-deadline',
      'realtime',
      '-cpu-used',
      '5',
      '-b:v',
      isShorts ? '1100k' : '1400k',
      '-c:a',
      'libopus',
      '-b:a',
      '96k',
      '-shortest',
      tmpOutPath
    );

    await execFileAsync('ffmpeg', ffmpegArgs, { maxBuffer: 10 * 1024 * 1024 });

    fs.mkdirSync(path.dirname(finalPath), { recursive: true });
    fs.copyFileSync(tmpOutPath, finalPath);
    return `/api/media/${path.basename(finalPath)}`;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function renderBothFormatsOnServer(edition: DailyEdition): Promise<{
  videoUrl: string;
  shortsVideoUrl: string;
}> {
  const videoUrl = await renderEditionFormatOnServer(edition, 'landscape');
  const shortsVideoUrl = await renderEditionFormatOnServer(edition, 'shorts');
  return { videoUrl, shortsVideoUrl };
}
