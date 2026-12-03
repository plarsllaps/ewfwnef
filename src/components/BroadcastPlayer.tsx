import { useEffect, useRef, useState } from 'react';
import { Download, Film, Pause, Play, RotateCcw, Upload } from 'lucide-react';
import {
  drawBroadcastFrame,
  getBroadcastTimeline,
  loadBackdropImage,
  type BroadcastSegmentInfo,
} from '../lib/videoRenderer';
import type { DailyEdition, VideoFormat } from '../types/studio';

interface BroadcastPlayerProps {
  edition: DailyEdition;
  isRenderingVideo: boolean;
  renderProgress: number;
  renderStageLabel: string | null;
  onRenderBoth: () => void;
  onOpenYouTubeModal: () => void;
  isYouTubeConnected: boolean;
}

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function BroadcastPlayer({
  edition,
  isRenderingVideo,
  renderProgress,
  renderStageLabel,
  onRenderBoth,
  onOpenYouTubeModal,
  isYouTubeConnected,
}: BroadcastPlayerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const backdropRef = useRef<HTMLImageElement | null>(null);

  const [format, setFormat] = useState<VideoFormat>('landscape');
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(edition.audioDurationSec || 40);
  const [segmentInfo, setSegmentInfo] = useState<BroadcastSegmentInfo>({
    label: 'Daily Opening & Holiday',
    index: 0,
    total: edition.stories.length + 2,
    progress: 0,
  });
  const [viewMode, setViewMode] = useState<'studio' | 'rendered'>('studio');
  const [backdropReadyTick, setBackdropReadyTick] = useState(0);
  const [resolvedAudioUrl, setResolvedAudioUrl] = useState<string | null>(edition.audioUrl);
  const [audioLoadError, setAudioLoadError] = useState<string | null>(null);
  const audioRecoveryAttemptedRef = useRef(false);

  const activeRenderedUrl =
    format === 'shorts' ? edition.shortsVideoUrl || null : edition.videoUrl;

  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(edition.audioDurationSec || 42);
    setViewMode('studio');
    setResolvedAudioUrl(edition.audioUrl);
    setAudioLoadError(null);
    audioRecoveryAttemptedRef.current = false;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
  }, [edition.id, edition.audioDurationSec, edition.audioUrl]);

  useEffect(() => {
    return () => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  useEffect(() => {
    if (viewMode === 'rendered' && !activeRenderedUrl) {
      setViewMode('studio');
    }
  }, [format, viewMode, activeRenderedUrl]);

  useEffect(() => {
    let active = true;
    loadBackdropImage(edition.backdropTheme).then((img) => {
      if (!active) return;
      backdropRef.current = img;
      setBackdropReadyTick((n) => n + 1);
    });
    return () => {
      active = false;
    };
  }, [edition.backdropTheme]);

  useEffect(() => {
    if (isPlaying || viewMode !== 'studio') return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d', { alpha: false });
    if (canvas && ctx) {
      const effDur = format === 'shorts' ? Math.min(58, duration) : duration;
      const info = drawBroadcastFrame({
        ctx,
        width: canvas.width,
        height: canvas.height,
        edition,
        currentTime,
        duration: effDur,
        backdropImg: backdropRef.current,
      });
      setSegmentInfo(info);
    }
  }, [edition, currentTime, duration, format, isPlaying, viewMode, backdropReadyTick]);

  useEffect(() => {
    let rafId = 0;
    const baseTime = currentTime;
    const startedAt = performance.now();
    let lastUiBucket = -1;
    let lastSegIdx = -1;
    let lastSegLabel = '';

    const tick = () => {
      const audio = audioRef.current;
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d', { alpha: false });
      if (canvas && ctx) {
        let t = baseTime + (performance.now() - startedAt) / 1000;
        let dur = format === 'shorts' ? Math.min(58, duration) : duration;

        if (resolvedAudioUrl && audio) {
          t = audio.currentTime;
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            dur = format === 'shorts' ? Math.min(58, audio.duration) : audio.duration;
          }
        }

        if (t >= dur) {
          if (audio && !audio.paused) {
            audio.pause();
          }
          setCurrentTime(dur);
          setIsPlaying(false);
          return;
        }

        const info = drawBroadcastFrame({
          ctx,
          width: canvas.width,
          height: canvas.height,
          edition,
          currentTime: t,
          duration: dur,
          backdropImg: backdropRef.current,
        });

        const uiBucket = Math.floor(t * 8);
        if (uiBucket !== lastUiBucket) {
          lastUiBucket = uiBucket;
          setCurrentTime(t);
        }
        if (info.index !== lastSegIdx || info.label !== lastSegLabel) {
          lastSegIdx = info.index;
          lastSegLabel = info.label;
          setSegmentInfo(info);
        }
      }
      if (isPlaying) {
        rafId = requestAnimationFrame(tick);
      }
    };

    if (isPlaying) {
      rafId = requestAnimationFrame(tick);
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [isPlaying, edition, duration, format, resolvedAudioUrl]);

  const togglePlay = async () => {
    const effDur = Math.max(
      12,
      format === 'shorts' ? Math.min(58, duration) : duration
    );

    if (!resolvedAudioUrl) {
      if (isPlaying) {
        if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
          window.speechSynthesis.cancel();
        }
        setIsPlaying(false);
      } else {
        if (currentTime >= effDur - 0.05) {
          setCurrentTime(0);
        }
        if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
          window.speechSynthesis.cancel();
          const utterance = new SpeechSynthesisUtterance(edition.narrationScript);
          utterance.rate = 1.02;
          window.speechSynthesis.speak(utterance);
        }
        setIsPlaying(true);
      }
      return;
    }
    const audio = audioRef.current;
    if (!audio) return;
    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
    } else {
      setAudioLoadError(null);
      if (audio.currentTime >= effDur - 0.05 || audio.ended) {
        audio.currentTime = 0;
        setCurrentTime(0);
      }
      try {
        await audio.play();
        setIsPlaying(true);
      } catch {
        setIsPlaying(false);
        setAudioLoadError('Unable to start narration audio playback.');
      }
    }
  };

  const totalDur = Math.max(
    12,
    format === 'shorts' ? Math.min(58, duration) : duration
  );

  const seekTo = (nextSec: number) => {
    const clamped = Math.min(Math.max(0, nextSec), totalDur);
    setCurrentTime(clamped);
    if (
      !resolvedAudioUrl &&
      isPlaying &&
      typeof window !== 'undefined' &&
      'speechSynthesis' in window
    ) {
      window.speechSynthesis.cancel();
      setIsPlaying(false);
    }
    if (audioRef.current) {
      audioRef.current.currentTime = clamped;
    }
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d', { alpha: false });
    if (canvas && ctx) {
      const info = drawBroadcastFrame({
        ctx,
        width: canvas.width,
        height: canvas.height,
        edition,
        currentTime: clamped,
        duration: totalDur,
        backdropImg: backdropRef.current,
      });
      setSegmentInfo(info);
    }
  };

  const timeline = getBroadcastTimeline(edition, totalDur);

  const bothRendered = Boolean(edition.videoUrl && edition.shortsVideoUrl);
  const bothUploaded = Boolean(edition.youtubeUpload && edition.shortsYoutubeUpload);

  return (
    <section className="rounded-xl border border-slate-800/90 bg-[#121824] p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span className="font-mono text-amber-400">{edition.dateISO}</span>
            {edition.editionSlot && (
              <>
                <span aria-hidden="true">·</span>
                <span>{edition.editionSlot === 'evening' ? 'Night Edition' : 'Morning Edition'}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>{edition.nearestHoliday.name}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{formatClock(totalDur)}</span>
          </div>
          <h2 className="mt-1 truncate text-lg font-semibold text-slate-50">
            {edition.headline}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Format Switcher: 16:9 Landscape vs 9:16 YouTube Shorts */}
          <div className="flex items-center gap-1 rounded-lg bg-[#0b0f17] p-1">
            <button
              type="button"
              onClick={() => setFormat('landscape')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                format === 'landscape'
                  ? 'bg-slate-800 text-amber-400'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Landscape 16:9
            </button>
            <button
              type="button"
              onClick={() => setFormat('shorts')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                format === 'shorts'
                  ? 'bg-slate-800 text-amber-400'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Shorts 9:16
            </button>
          </div>

          {activeRenderedUrl && (
            <div className="flex items-center gap-1 rounded-lg bg-[#0b0f17] p-1">
              <button
                type="button"
                onClick={() => setViewMode('studio')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  viewMode === 'studio'
                    ? 'bg-slate-800 text-slate-50'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Studio
              </button>
              <button
                type="button"
                onClick={() => {
                  if (audioRef.current && isPlaying) {
                    audioRef.current.pause();
                    setIsPlaying(false);
                  }
                  setViewMode('rendered');
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  viewMode === 'rendered'
                    ? 'bg-slate-800 text-slate-50'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Rendered
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Responsive 16:9 or 9:16 Viewport */}
      <div className="flex w-full justify-center rounded-lg border border-slate-800 bg-[#090d14] overflow-hidden">
        <div
          className={`relative w-full overflow-hidden ${
            format === 'shorts' ? 'aspect-[9/16] max-w-[320px] my-3 rounded-lg border border-slate-800' : 'aspect-video'
          }`}
        >
          {viewMode === 'rendered' && activeRenderedUrl ? (
            <video
              key={activeRenderedUrl}
              src={activeRenderedUrl}
              controls
              className="h-full w-full object-contain"
            />
          ) : (
            <canvas
              ref={canvasRef}
              width={format === 'shorts' ? 720 : 1280}
              height={format === 'shorts' ? 1280 : 720}
              onClick={togglePlay}
              className="h-full w-full cursor-pointer object-contain"
            />
          )}
        </div>

        {resolvedAudioUrl && (
          <audio
            key={resolvedAudioUrl}
            ref={audioRef}
            src={resolvedAudioUrl}
            preload="auto"
            onLoadedMetadata={(e) => {
              const dur = e.currentTarget.duration;
              if (Number.isFinite(dur) && dur > 1) setDuration(dur);
              setAudioLoadError(null);
            }}
            onEnded={() => {
              setIsPlaying(false);
              setCurrentTime(totalDur);
            }}
            onError={async () => {
              setIsPlaying(false);
              if (!audioRecoveryAttemptedRef.current) {
                audioRecoveryAttemptedRef.current = true;
                try {
                  const res = await fetch(`/api/editions/${edition.id}/ensure-audio`, {
                    method: 'POST',
                  });
                  if (res.ok) {
                    const data = (await res.json()) as { audioUrl?: string };
                    if (data.audioUrl) {
                      setResolvedAudioUrl(data.audioUrl);
                      setAudioLoadError(null);
                      return;
                    }
                  }
                } catch {
                  // Fall through to error notice
                }
              }
              setAudioLoadError('Could not load generated narration audio.');
            }}
            className="hidden"
          />
        )}
      </div>

      {(edition.ttsWarning || audioLoadError) && (
        <div className="mt-3 rounded-lg border border-amber-700/60 bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-200">
          {audioLoadError || edition.ttsWarning}
        </div>
      )}

      {/* Studio Playback & Chapter Controls */}
      {viewMode === 'studio' && (
        <div className="mt-4 space-y-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={togglePlay}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-amber-500 text-slate-950 transition-colors hover:bg-amber-400 focus-visible:outline-2 focus-visible:outline-amber-400 shrink-0"
              aria-label={isPlaying ? 'Pause broadcast' : 'Play broadcast'}
            >
              {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 ml-0.5" />}
            </button>

            <button
              type="button"
              onClick={() => seekTo(0)}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-700 text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 shrink-0"
              aria-label="Restart broadcast"
            >
              <RotateCcw className="h-4 w-4" />
            </button>

            <input
              type="range"
              min={0}
              max={totalDur}
              step={0.1}
              value={Math.min(currentTime, totalDur)}
              onChange={(e) => seekTo(Number(e.target.value))}
              aria-label="Broadcast timeline scrubber"
              className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full bg-slate-800 accent-amber-500"
            />

            <span className="font-mono text-xs text-slate-300 tabular-nums shrink-0">
              {formatClock(currentTime)} / {formatClock(totalDur)}
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {timeline.map((seg, segIdx) => {
                if (seg.kind === 'outro') return null;
                const buttonLabel =
                  seg.kind === 'intro'
                    ? 'Holiday Intro'
                    : `0${(seg.storyIndex ?? segIdx - 1) + 1}. ${
                        edition.stories[seg.storyIndex ?? segIdx - 1]?.category || 'Story'
                      }`;
                return (
                  <button
                    key={`${seg.kind}-${seg.storyIndex ?? segIdx}`}
                    type="button"
                    onClick={() => seekTo(seg.startSec + 0.05)}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      segmentInfo.index === segIdx
                        ? 'bg-slate-800 text-amber-400'
                        : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
                    }`}
                  >
                    {buttonLabel}
                  </button>
                );
              })}
            </div>

            <span className="truncate text-xs text-slate-400 max-w-xs">
              {segmentInfo.label}
            </span>
          </div>
        </div>
      )}

      {/* Export & Dual YouTube Upload Strip */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onRenderBoth}
            disabled={isRenderingVideo}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-[#0b0f17] px-4 py-2 text-sm font-medium text-slate-100 transition-colors hover:border-slate-600 hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <Film className="h-4 w-4 text-amber-400" />
            <span>
              {isRenderingVideo
                ? `${renderStageLabel || 'Encoding'} (${renderProgress}%)`
                : bothRendered
                  ? 'Re-render Both (.webm)'
                  : 'Render 16:9 + Shorts'}
            </span>
          </button>

          {edition.videoUrl && (
            <a
              href={edition.videoUrl}
              download={`daybreak-tech-${edition.dateISO}.webm`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0b0f17] px-3 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span>16:9</span>
            </a>
          )}

          {edition.shortsVideoUrl && (
            <a
              href={edition.shortsVideoUrl}
              download={`daybreak-tech-${edition.dateISO}-shorts.webm`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0b0f17] px-3 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Shorts 9:16</span>
            </a>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {edition.youtubeUpload && (
            <a
              href={edition.youtubeUpload.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-700/60 bg-emerald-950/40 px-3 py-2 text-xs font-medium text-emerald-300 transition-colors hover:bg-emerald-950/70 whitespace-nowrap shrink-0"
            >
              <span>16:9 Live ({edition.youtubeUpload.privacyStatus})</span>
            </a>
          )}

          {edition.shortsYoutubeUpload && (
            <a
              href={edition.shortsYoutubeUpload.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-700/60 bg-emerald-950/40 px-3 py-2 text-xs font-medium text-emerald-300 transition-colors hover:bg-emerald-950/70 whitespace-nowrap shrink-0"
            >
              <span>Shorts Live ({edition.shortsYoutubeUpload.privacyStatus})</span>
            </a>
          )}

          {!bothUploaded && (
            <button
              type="button"
              onClick={onOpenYouTubeModal}
              disabled={isRenderingVideo || !bothRendered || !isYouTubeConnected}
              title={
                !isYouTubeConnected
                  ? 'Sign in with Google first to upload to YouTube'
                  : !bothRendered
                    ? 'Render both 16:9 and Shorts videos first'
                    : 'Upload both 16:9 and Shorts videos to YouTube'
              }
              className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              <Upload className="h-4 w-4" />
              <span>
                {edition.youtubeUpload || edition.shortsYoutubeUpload
                  ? 'Upload Remaining to YouTube'
                  : 'Upload Both to YouTube'}
              </span>
            </button>
          )}
        </div>
      </div>

      {isRenderingVideo && (
        <div className="mt-3">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full bg-amber-500 transition-[width] duration-200"
              style={{ width: `${renderProgress}%` }}
            />
          </div>
          <p className="mt-1.5 text-xs text-slate-400">
            {renderStageLabel || 'Recording'} — encoding video and audio tracks...
          </p>
        </div>
      )}
    </section>
  );
}
