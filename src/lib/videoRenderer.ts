import type {
  BackdropTheme,
  BroadcastSegmentTiming,
  DailyEdition,
  VideoFormat,
} from '../types/studio';

export const BACKDROP_ASSETS: Record<BackdropTheme, string> = {
  studio: '/src/assets/images/studio_backdrop_slate_1796247630228.jpg',
  silicon: '/src/assets/images/tech_macro_silicon_1796247630814.jpg',
  holiday: '/src/assets/images/holiday_ambient_warm_1796247631468.jpg',
};

const imageCache = new Map<string, HTMLImageElement>();

export async function loadBackdropImage(theme: BackdropTheme): Promise<HTMLImageElement | null> {
  const url = BACKDROP_ASSETS[theme] || BACKDROP_ASSETS.studio;
  const existing = imageCache.get(url);
  if (existing && existing.complete && existing.naturalWidth > 0) {
    return existing;
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      imageCache.set(url, img);
      resolve(img);
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width <= maxWidth) {
      current = test;
    } else {
      if (current) {
        lines.push(current);
        if (lines.length >= maxLines) break;
      }
      current = word;
    }
  }

  if (current && lines.length < maxLines) {
    lines.push(current);
  }

  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) {
    const last = lines[maxLines - 1];
    lines[maxLines - 1] = last.length > 3 ? `${last.slice(0, -3)}...` : `${last}...`;
  }

  return lines;
}

function formatTimecode(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export interface BroadcastSegmentInfo {
  label: string;
  index: number;
  total: number;
  progress: number;
}

/**
 * Returns chapter boundaries aligned to the spoken voice track.
 * Uses exact Kokoro sample-accurate segment timings when present, or word-weighted estimates otherwise.
 */
export function getBroadcastTimeline(
  edition: DailyEdition,
  targetDurationSec: number
): BroadcastSegmentTiming[] {
  const totalDur = Math.max(8, targetDurationSec || edition.audioDurationSec || 42);
  const stories = edition.stories || [];

  if (edition.segments && edition.segments.length > 0) {
    const recordedEnd = Math.max(1, edition.segments[edition.segments.length - 1].endSec);
    const scale = Math.abs(totalDur - recordedEnd) > 0.35 ? totalDur / recordedEnd : 1;
    let prevEnd = 0;
    return edition.segments.map((seg, idx) => {
      const startSec = idx === 0 ? 0 : prevEnd;
      const endSec =
        idx === edition.segments!.length - 1
          ? totalDur
          : Math.max(startSec + 0.1, seg.endSec * scale);
      prevEnd = endSec;
      return {
        ...seg,
        startSec,
        endSec,
      };
    });
  }

  // Fallback for legacy editions: weight each chapter by its word count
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

export function drawBroadcastFrame(params: {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  edition: DailyEdition;
  currentTime: number;
  duration: number;
  backdropImg: HTMLImageElement | null;
  audioLevels?: Uint8Array | null;
}): BroadcastSegmentInfo {
  const { ctx, width, height, edition, currentTime, duration, backdropImg, audioLevels } = params;
  const isVertical = height > width;
  const totalDur = Math.max(8, duration || edition.audioDurationSec || 42);
  const t = Math.min(Math.max(0, currentTime), totalDur);

  const stories = edition.stories.length > 0 ? edition.stories : [];
  const timeline = getBroadcastTimeline(edition, totalDur);

  let activeIdx = timeline.findIndex((seg) => t >= seg.startSec && t < seg.endSec);
  if (activeIdx === -1) {
    activeIdx = t >= totalDur ? Math.max(0, timeline.length - 1) : 0;
  }
  const activeSeg = timeline[activeIdx] ?? {
    kind: 'intro' as const,
    label: 'Daily Opening & Holiday',
    startSec: 0,
    endSec: totalDur,
  };
  const segDuration = Math.max(0.5, activeSeg.endSec - activeSeg.startSec);
  const localTime = Math.max(0, t - activeSeg.startSec);
  const localProgress = Math.min(1, Math.max(0, localTime / segDuration));

  // 1. Background image with slow zoom + dark editorial scrim (aspect-fill for both 16:9 and 9:16)
  ctx.fillStyle = '#090d14';
  ctx.fillRect(0, 0, width, height);

  if (backdropImg && backdropImg.naturalWidth > 0) {
    const imgRatio = backdropImg.naturalWidth / backdropImg.naturalHeight;
    const canvasRatio = width / height;
    const zoom = 1 + (t / totalDur) * 0.06;
    let drawW = width * zoom;
    let drawH = height * zoom;
    if (imgRatio > canvasRatio) {
      drawH = height * zoom;
      drawW = drawH * imgRatio;
    } else {
      drawW = width * zoom;
      drawH = drawW / imgRatio;
    }
    const offsetX = -(drawW - width) * 0.5;
    const offsetY = -(drawH - height) * 0.5;
    ctx.save();
    ctx.globalAlpha = 0.36;
    ctx.drawImage(backdropImg, offsetX, offsetY, drawW, drawH);
    ctx.restore();
  }

  const grad = ctx.createLinearGradient(0, 0, 0, height);
  grad.addColorStop(0, 'rgba(9, 13, 20, 0.88)');
  grad.addColorStop(0.5, 'rgba(11, 16, 26, 0.74)');
  grad.addColorStop(1, 'rgba(9, 13, 20, 0.95)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  const padX = isVertical ? 48 : 64;

  // Subtle architectural grid lines
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padX, isVertical ? 124 : 96);
  ctx.lineTo(width - padX, isVertical ? 124 : 96);
  ctx.moveTo(padX, height - (isVertical ? 116 : 88));
  ctx.lineTo(width - padX, height - (isVertical ? 116 : 88));
  ctx.stroke();

  // 2. Top broadcast header bar
  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(padX, 42, 10, 26);

  ctx.font = '700 22px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillStyle = '#f8fafc';
  ctx.textBaseline = 'middle';
  ctx.fillText('DAYBREAK TECH', padX + 22, 55);

  const timecodeText = `${formatTimecode(t)} / ${formatTimecode(totalDur)}`;
  ctx.font = '500 16px "JetBrains Mono", monospace';
  ctx.fillStyle = '#cbd5e1';
  const tcWidth = ctx.measureText(timecodeText).width;
  ctx.fillText(timecodeText, width - padX - tcWidth, 55);

  if (isVertical) {
    ctx.font = '500 16px "DM Sans", system-ui, sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(`${edition.dayLabel}  ·  SHORTS`, padX, 96);
  } else {
    ctx.font = '500 16px "DM Sans", system-ui, sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(`·  ${edition.dayLabel}`, 276, 55);
  }

  let segmentInfo: BroadcastSegmentInfo = {
    label: activeSeg.label,
    index: activeIdx,
    total: timeline.length,
    progress: localProgress,
  };

  if (activeSeg.kind === 'intro') {
    const fade = Math.min(1, localTime / 0.35);
    ctx.save();
    ctx.globalAlpha = fade;

    if (isVertical) {
      // VERTICAL 9:16 INTRO
      ctx.font = '600 15px "JetBrains Mono", monospace';
      ctx.fillStyle = '#f59e0b';
      ctx.fillText(`DAILY TECH EDITION  ·  ${edition.dateISO}`, padX, 182);

      ctx.font = '700 44px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillStyle = '#f8fafc';
      const titleLines = wrapTextLines(ctx, edition.headline, width - padX * 2, 4);
      titleLines.forEach((line, idx) => {
        ctx.fillText(line, padX, 242 + idx * 56);
      });

      const cardY = 500;
      const cardW = width - padX * 2;
      const cardH = 380;
      ctx.fillStyle = 'rgba(18, 24, 36, 0.92)';
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.38)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(padX, cardY, cardW, cardH, 14);
      ctx.fill();
      ctx.stroke();

      ctx.font = '600 14px "JetBrains Mono", monospace';
      ctx.fillStyle = '#f59e0b';
      ctx.fillText('NEAREST HOLIDAY', padX + 28, cardY + 42);

      ctx.font = '700 34px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillStyle = '#f8fafc';
      const holLines = wrapTextLines(ctx, edition.nearestHoliday.name, cardW - 56, 2);
      holLines.forEach((line, idx) => {
        ctx.fillText(line, padX + 28, cardY + 94 + idx * 42);
      });

      const daysText =
        edition.nearestHoliday.daysAway === 0
          ? 'Observance Today'
          : edition.nearestHoliday.daysAway === 1
            ? '1 Day Away'
            : `${edition.nearestHoliday.daysAway} Days Away`;

      ctx.font = '600 24px "JetBrains Mono", monospace';
      ctx.fillStyle = '#fbbf24';
      ctx.fillText(daysText, padX + 28, cardY + 194);

      ctx.font = '400 16px "DM Sans", system-ui, sans-serif';
      ctx.fillStyle = '#cbd5e1';
      ctx.fillText(`Calendar Date: ${edition.nearestHoliday.dateISO}`, padX + 28, cardY + 232);

      const tieLines = wrapTextLines(
        ctx,
        edition.holidayTieIn || edition.nearestHoliday.summary,
        cardW - 56,
        3
      );
      ctx.font = '400 19px "DM Sans", system-ui, sans-serif';
      ctx.fillStyle = '#94a3b8';
      tieLines.forEach((line, idx) => {
        ctx.fillText(line, padX + 28, cardY + 282 + idx * 28);
      });

      ctx.font = '500 20px "DM Sans", system-ui, sans-serif';
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(
        `Featuring ${stories.length} major tech developments today.`,
        padX,
        948
      );
    } else {
      // LANDSCAPE 16:9 INTRO
      ctx.font = '600 15px "JetBrains Mono", monospace';
      ctx.fillStyle = '#f59e0b';
      ctx.fillText(`DAILY TECH EDITION  ·  ${edition.dateISO}`, 64, 152);

      ctx.font = '700 44px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillStyle = '#f8fafc';
      const titleLines = wrapTextLines(ctx, edition.headline, 720, 3);
      titleLines.forEach((line, idx) => {
        ctx.fillText(line, 64, 212 + idx * 54);
      });

      const cardX = 830;
      const cardY = 152;
      const cardW = 386;
      const cardH = 380;

      ctx.fillStyle = 'rgba(18, 24, 36, 0.92)';
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(cardX, cardY, cardW, cardH, 12);
      ctx.fill();
      ctx.stroke();

      ctx.font = '600 13px "JetBrains Mono", monospace';
      ctx.fillStyle = '#f59e0b';
      ctx.fillText('NEAREST HOLIDAY', cardX + 28, cardY + 38);

      ctx.font = '700 30px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillStyle = '#f8fafc';
      const holLines = wrapTextLines(ctx, edition.nearestHoliday.name, cardW - 56, 2);
      holLines.forEach((line, idx) => {
        ctx.fillText(line, cardX + 28, cardY + 84 + idx * 38);
      });

      const daysText =
        edition.nearestHoliday.daysAway === 0
          ? 'Observance Today'
          : edition.nearestHoliday.daysAway === 1
            ? '1 Day Away'
            : `${edition.nearestHoliday.daysAway} Days Away`;

      ctx.font = '600 22px "JetBrains Mono", monospace';
      ctx.fillStyle = '#fbbf24';
      ctx.fillText(daysText, cardX + 28, cardY + 186);

      ctx.font = '400 15px "DM Sans", system-ui, sans-serif';
      ctx.fillStyle = '#cbd5e1';
      ctx.fillText(`Date: ${edition.nearestHoliday.dateISO}`, cardX + 28, cardY + 220);

      const tieLines = wrapTextLines(
        ctx,
        edition.holidayTieIn || edition.nearestHoliday.summary,
        cardW - 56,
        4
      );
      ctx.font = '400 16px "DM Sans", system-ui, sans-serif';
      ctx.fillStyle = '#94a3b8';
      tieLines.forEach((line, idx) => {
        ctx.fillText(line, cardX + 28, cardY + 266 + idx * 24);
      });

      ctx.font = '500 18px "DM Sans", system-ui, sans-serif';
      ctx.fillStyle = '#cbd5e1';
      ctx.fillText(
        `Covering ${stories.length} major technology developments today.`,
        64,
        454
      );
    }

    ctx.restore();
  } else if (activeSeg.kind === 'story' && stories.length > 0) {
    const storyIdx = Math.min(
      stories.length - 1,
      Math.max(0, activeSeg.storyIndex ?? activeIdx - 1)
    );
    const story = stories[storyIdx];

    segmentInfo = {
      label: `${story.category}: ${story.title}`,
      index: activeIdx,
      total: timeline.length,
      progress: localProgress,
    };

    const fade = Math.min(1, localTime / 0.3);
    ctx.save();
    ctx.globalAlpha = fade;

    if (isVertical) {
      // VERTICAL 9:16 STORY CARD
      ctx.font = '600 16px "JetBrains Mono", monospace';
      ctx.fillStyle = '#f59e0b';
      ctx.fillText(
        `STORY 0${storyIdx + 1} OF 0${stories.length}  ·  ${story.category.toUpperCase()}`,
        padX,
        176
      );

      const cardX = padX;
      const cardY = 212;
      const cardW = width - padX * 2;
      const cardH = 810;

      ctx.fillStyle = 'rgba(18, 24, 36, 0.9)';
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(cardX, cardY, cardW, cardH, 14);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(cardX, cardY, cardW * localProgress, 4);

      ctx.font = '700 38px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillStyle = '#f8fafc';
      const headlineLines = wrapTextLines(ctx, story.title, cardW - 64, 3);
      headlineLines.forEach((line, idx) => {
        ctx.fillText(line, cardX + 32, cardY + 64 + idx * 48);
      });

      const summaryY = cardY + 64 + headlineLines.length * 48 + 32;
      ctx.font = '400 25px "DM Sans", system-ui, sans-serif';
      ctx.fillStyle = '#e2e8f0';
      const summaryLines = wrapTextLines(ctx, story.summary, cardW - 64, 6);
      summaryLines.forEach((line, idx) => {
        ctx.fillText(line, cardX + 32, summaryY + idx * 36);
      });

      const divY = cardY + 530;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
      ctx.beginPath();
      ctx.moveTo(cardX + 32, divY);
      ctx.lineTo(cardX + cardW - 32, divY);
      ctx.stroke();

      ctx.font = '600 14px "JetBrains Mono", monospace';
      ctx.fillStyle = '#94a3b8';
      ctx.fillText('WHY IT MATTERS', cardX + 32, divY + 34);

      ctx.font = '500 22px "DM Sans", system-ui, sans-serif';
      ctx.fillStyle = '#f1f5f9';
      const impactLines = wrapTextLines(ctx, story.impact, cardW - 64, 4);
      impactLines.forEach((line, idx) => {
        ctx.fillText(line, cardX + 32, divY + 74 + idx * 32);
      });

      ctx.font = '500 15px "JetBrains Mono", monospace';
      ctx.fillStyle = '#fbbf24';
      ctx.fillText(
        `Source: ${story.sourceTitle || 'Verified Briefing'}`,
        cardX + 32,
        cardY + cardH - 34
      );
    } else {
      // LANDSCAPE 16:9 STORY CARD
      ctx.font = '600 15px "JetBrains Mono", monospace';
      ctx.fillStyle = '#f59e0b';
      ctx.fillText(
        `STORY 0${storyIdx + 1} OF 0${stories.length}   ·   ${story.category.toUpperCase()}`,
        64,
        150
      );

      ctx.fillStyle = 'rgba(18, 24, 36, 0.88)';
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(64, 178, width - 128, 392, 12);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(64, 178, (width - 128) * localProgress, 3);

      ctx.font = '700 36px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillStyle = '#f8fafc';
      const headlineLines = wrapTextLines(ctx, story.title, width - 208, 2);
      headlineLines.forEach((line, idx) => {
        ctx.fillText(line, 104, 232 + idx * 46);
      });

      ctx.font = '400 22px "DM Sans", system-ui, sans-serif';
      ctx.fillStyle = '#e2e8f0';
      const summaryStartY = 232 + headlineLines.length * 46 + 22;
      const summaryLines = wrapTextLines(ctx, story.summary, width - 208, 3);
      summaryLines.forEach((line, idx) => {
        ctx.fillText(line, 104, summaryStartY + idx * 32);
      });

      const divY = 448;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.18)';
      ctx.beginPath();
      ctx.moveTo(104, divY);
      ctx.lineTo(width - 104, divY);
      ctx.stroke();

      ctx.font = '600 14px "JetBrains Mono", monospace';
      ctx.fillStyle = '#94a3b8';
      ctx.fillText('WHY IT MATTERS', 104, divY + 28);

      ctx.font = '500 18px "DM Sans", system-ui, sans-serif';
      ctx.fillStyle = '#f1f5f9';
      const impactLines = wrapTextLines(ctx, story.impact, width - 380, 2);
      impactLines.forEach((line, idx) => {
        ctx.fillText(line, 104, divY + 58 + idx * 26);
      });

      ctx.font = '500 14px "JetBrains Mono", monospace';
      ctx.fillStyle = '#fbbf24';
      const srcText = `Source: ${story.sourceTitle || 'Verified Briefing'}`;
      const srcWidth = ctx.measureText(srcText).width;
      ctx.fillText(srcText, width - 104 - srcWidth, divY + 28);
    }

    ctx.restore();
  } else {
    // OUTRO SCENE
    segmentInfo = {
      label: activeSeg.label,
      index: activeIdx,
      total: timeline.length,
      progress: localProgress,
    };

    if (isVertical) {
      ctx.font = '600 15px "JetBrains Mono", monospace';
      ctx.fillStyle = '#f59e0b';
      ctx.fillText('DAILY RECAP COMPLETE', padX, 260);

      ctx.font = '700 48px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillStyle = '#f8fafc';
      const signLines = wrapTextLines(
        ctx,
        'See you tomorrow on Daybreak Tech.',
        width - padX * 2,
        3
      );
      signLines.forEach((line, idx) => {
        ctx.fillText(line, padX, 330 + idx * 60);
      });

      ctx.font = '400 24px "DM Sans", system-ui, sans-serif';
      ctx.fillStyle = '#cbd5e1';
      const holOutro = wrapTextLines(
        ctx,
        `${edition.dayLabel} · ${edition.nearestHoliday.name} (${
          edition.nearestHoliday.daysAway === 0
            ? 'Today'
            : `${edition.nearestHoliday.daysAway} days away`
        })`,
        width - padX * 2,
        3
      );
      holOutro.forEach((line, idx) => {
        ctx.fillText(line, padX, 540 + idx * 34);
      });

      ctx.font = '500 18px "JetBrains Mono", monospace';
      ctx.fillStyle = '#f59e0b';
      ctx.fillText('#TechNews  #DailyBriefing  #Shorts', padX, 700);
    } else {
      ctx.font = '600 15px "JetBrains Mono", monospace';
      ctx.fillStyle = '#f59e0b';
      ctx.fillText('DAILY RECAP COMPLETE', 64, 180);

      ctx.font = '700 44px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillStyle = '#f8fafc';
      ctx.fillText('See you tomorrow on Daybreak Tech.', 64, 244);

      ctx.font = '400 22px "DM Sans", system-ui, sans-serif';
      ctx.fillStyle = '#cbd5e1';
      ctx.fillText(
        `${edition.dayLabel}  ·  ${edition.nearestHoliday.name} (${
          edition.nearestHoliday.daysAway === 0
            ? 'Today'
            : `${edition.nearestHoliday.daysAway} days away`
        })`,
        64,
        308
      );

      ctx.font = '400 16px "DM Sans", system-ui, sans-serif';
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(
        `Stories covered: ${stories.map((s) => s.category).join(' · ')}`,
        64,
        364
      );
    }
  }

  // 3. Audio Spectrum Visualizer
  const barCount = isVertical ? 18 : 24;
  const barWidth = 5;
  const barGap = 4;
  const vizStartX = width - padX - barCount * (barWidth + barGap);
  const vizBaseY = height - (isVertical ? 132 : 106);

  for (let i = 0; i < barCount; i++) {
    let norm = 0.15;
    if (audioLevels && audioLevels.length > 0) {
      const bin = Math.min(
        audioLevels.length - 1,
        Math.floor((i / barCount) * (audioLevels.length * 0.5))
      );
      norm = Math.max(0.12, audioLevels[bin] / 255);
    } else {
      norm = 0.2 + 0.55 * Math.abs(Math.sin(t * 5.2 + i * 0.55));
    }
    const barH = Math.round(norm * 28);
    ctx.fillStyle = 'rgba(245, 158, 11, 0.78)';
    ctx.fillRect(vizStartX + i * (barWidth + barGap), vizBaseY - barH, barWidth, barH);
  }

  // 4. Lower-Third Broadcast Ticker
  const tickerH = isVertical ? 84 : 68;
  const tickerLabelW = isVertical ? 148 : 180;
  ctx.fillStyle = 'rgba(15, 23, 42, 0.96)';
  ctx.fillRect(0, height - tickerH, width, tickerH);
  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(0, height - tickerH, tickerLabelW, tickerH);

  ctx.font = '700 15px "JetBrains Mono", monospace';
  ctx.fillStyle = '#090d14';
  ctx.fillText('TECH BRIEF', isVertical ? 22 : 36, height - tickerH / 2);

  const tickerText = [
    edition.dayLabel,
    `Nearest Holiday: ${edition.nearestHoliday.name} (${edition.nearestHoliday.dateISO})`,
    ...stories.map((s) => `${s.category}: ${s.title}`),
  ].join('   ·   ');

  ctx.save();
  ctx.beginPath();
  ctx.rect(tickerLabelW + 16, height - tickerH, width - tickerLabelW - 36, tickerH);
  ctx.clip();

  ctx.font = '500 17px "DM Sans", system-ui, sans-serif';
  ctx.fillStyle = '#e2e8f0';
  const textWidth = ctx.measureText(tickerText).width;
  const scrollSpan = textWidth + width;
  const pxOffset = (t * 95) % scrollSpan;
  ctx.fillText(tickerText, width - pxOffset, height - tickerH / 2);
  ctx.fillText(tickerText, width - pxOffset + scrollSpan, height - tickerH / 2);
  ctx.restore();

  return segmentInfo;
}

export async function renderEditionToWebm(params: {
  edition: DailyEdition;
  format?: VideoFormat;
  onProgress: (percent: number) => void;
  signal?: AbortSignal;
}): Promise<Blob> {
  const { edition, format = 'landscape', onProgress, signal } = params;
  const width = format === 'shorts' ? 720 : 1280;
  const height = format === 'shorts' ? 1280 : 720;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize 2D canvas context for video rendering.');
  }

  const backdropImg = await loadBackdropImage(edition.backdropTheme);

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }

  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 64;
  const freqData = new Uint8Array(analyser.frequencyBinCount);
  const dest = audioCtx.createMediaStreamDestination();
  analyser.connect(dest);

  let audioBuffer: AudioBuffer | null = null;
  let source: AudioBufferSourceNode | null = null;
  const cleanupNodes: Array<() => void> = [];

  if (edition.audioUrl) {
    const audioRes = await fetch(edition.audioUrl, { signal });
    if (!audioRes.ok) {
      throw new Error('Could not load generated narration audio.');
    }
    const arrayBuffer = await audioRes.arrayBuffer();
    audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
    source = audioCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(analyser);
  }

  const rawDuration = Math.max(8, audioBuffer?.duration || edition.audioDurationSec || 36);
  // YouTube Shorts must be <= 60s
  const duration = format === 'shorts' ? Math.min(58, rawDuration) : rawDuration;

  if (!edition.audioUrl) {
    const masterGain = audioCtx.createGain();
    masterGain.gain.value = 0.14;
    masterGain.connect(analyser);

    const drone = audioCtx.createOscillator();
    drone.type = 'sine';
    drone.frequency.value = 110;
    const droneGain = audioCtx.createGain();
    droneGain.gain.value = 0.18;
    drone.connect(droneGain);
    droneGain.connect(masterGain);

    const startAudioAt = audioCtx.currentTime;
    drone.start(startAudioAt);
    drone.stop(startAudioAt + duration + 0.3);

    const timeline = getBroadcastTimeline(edition, duration);
    const chimeTimes = timeline.map((seg, idx) => (idx === 0 ? 0.1 : seg.startSec));

    for (const offset of chimeTimes) {
      if (offset >= duration) continue;
      const osc = audioCtx.createOscillator();
      const env = audioCtx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(523.25, startAudioAt + offset);
      osc.frequency.setValueAtTime(659.25, startAudioAt + offset + 0.14);
      env.gain.setValueAtTime(0.001, startAudioAt + offset);
      env.gain.exponentialRampToValueAtTime(0.35, startAudioAt + offset + 0.04);
      env.gain.exponentialRampToValueAtTime(0.001, startAudioAt + offset + 0.45);
      osc.connect(env);
      env.connect(masterGain);
      osc.start(startAudioAt + offset);
      osc.stop(startAudioAt + offset + 0.5);
    }

    cleanupNodes.push(() => {
      try {
        drone.stop();
      } catch {
        // ignore
      }
    });
  }

  const combinedStream = new MediaStream([
    ...canvas.captureStream(30).getVideoTracks(),
    ...dest.stream.getAudioTracks(),
  ]);

  const mimeCandidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  const selectedMime =
    mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';

  const recorder = new MediaRecorder(combinedStream, {
    mimeType: selectedMime,
    videoBitsPerSecond: 3_500_000,
    audioBitsPerSecond: 128_000,
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) {
      chunks.push(ev.data);
    }
  };

  return new Promise<Blob>((resolve, reject) => {
    let rafId = 0;
    let stopped = false;

    const cleanup = () => {
      if (rafId) cancelAnimationFrame(rafId);
      try {
        source?.stop();
      } catch {
        // ignore if already stopped
      }
      for (const fn of cleanupNodes) fn();
      audioCtx.close().catch(() => {});
    };

    const handleAbort = () => {
      if (stopped) return;
      stopped = true;
      if (recorder.state !== 'inactive') {
        recorder.stop();
      }
      cleanup();
      reject(new Error('Video rendering cancelled.'));
    };

    signal?.addEventListener('abort', handleAbort, { once: true });

    recorder.onstop = () => {
      if (stopped) return;
      stopped = true;
      cleanup();
      onProgress(100);
      resolve(new Blob(chunks, { type: selectedMime }));
    };

    recorder.onerror = () => {
      if (stopped) return;
      stopped = true;
      cleanup();
      reject(new Error('MediaRecorder failed while encoding video.'));
    };

    const audioStart = audioCtx.currentTime + 0.05;
    recorder.start(250);
    if (source) {
      source.start(audioStart);
    }

    const drawTick = () => {
      if (stopped) return;
      const elapsed = Math.max(0, audioCtx.currentTime - audioStart);
      analyser.getByteFrequencyData(freqData);

      drawBroadcastFrame({
        ctx,
        width,
        height,
        edition,
        currentTime: elapsed,
        duration,
        backdropImg,
        audioLevels: freqData,
      });

      const pct = Math.min(99, Math.round((elapsed / duration) * 100));
      onProgress(pct);

      if (elapsed >= duration + 0.2) {
        if (recorder.state !== 'inactive') {
          recorder.stop();
        }
        return;
      }
      rafId = requestAnimationFrame(drawTick);
    };

    drawTick();
  });
}
