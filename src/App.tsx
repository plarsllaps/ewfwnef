import { useCallback, useEffect, useRef, useState } from 'react';
import { Calendar, ExternalLink, Film, RefreshCw } from 'lucide-react';
import { BroadcastPlayer } from './components/BroadcastPlayer';
import { ScheduleCountdown } from './components/ScheduleCountdown';
import { ScheduleSettings } from './components/ScheduleSettings';
import { StoriesBreakdown } from './components/StoriesBreakdown';
import { YouTubeConfirmModal } from './components/YouTubeConfirmModal';
import { YouTubePanel } from './components/YouTubePanel';
import {
  fetchConnectedChannel,
  getAccessToken,
  googleSignIn,
  initAuth,
  logoutGoogle,
  uploadVideoDirectToYouTube,
  type YouTubeChannelInfo,
} from './lib/firebaseAuth';
import { renderEditionToWebm } from './lib/videoRenderer';
import type {
  DailyEdition,
  NearestHoliday,
  PersistentYouTubeStatus,
  PrivacyStatus,
  ScheduleConfig,
  StudioState,
} from './types/studio';

type ActiveTab = 'studio' | 'stories' | 'schedule' | 'archive';

interface StudioSnapshotResponse {
  state: StudioState;
  serverTimeISO: string;
  todayISO: string;
  todayLabel: string;
  currentTimeHHMM: string;
  nearestHoliday: NearestHoliday;
  generationInProgress: boolean;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('studio');
  const [studioState, setStudioState] = useState<StudioState | null>(null);
  const [todayMeta, setTodayMeta] = useState<{
    todayISO: string;
    todayLabel: string;
    nearestHoliday: NearestHoliday;
  } | null>(null);
  const [selectedEditionId, setSelectedEditionId] = useState<string | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isRenderingVideo, setIsRenderingVideo] = useState(false);
  const [renderProgress, setRenderProgress] = useState(0);
  const [renderStageLabel, setRenderStageLabel] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // YouTube Auth state
  const [ytToken, setYtToken] = useState<string | null>(null);
  const [ytChannel, setYtChannel] = useState<YouTubeChannelInfo | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [persistentStatus, setPersistentStatus] = useState<PersistentYouTubeStatus | null>(null);
  const [isConnectingPersistent, setIsConnectingPersistent] = useState(false);
  const [showYouTubeModal, setShowYouTubeModal] = useState(false);
  const [isUploadingYouTube, setIsUploadingYouTube] = useState(false);
  const [uploadStatusText, setUploadStatusText] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const initialAutoTriggeredRef = useRef(false);
  const autoRenderedIdsRef = useRef(new Set<string>());
  const renderInFlightRef = useRef(false);

  const refreshPersistentStatus = useCallback(async () => {
    const res = await fetch('/api/youtube/oauth/status');
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) return null;
    const data = (await res.json()) as PersistentYouTubeStatus;
    setPersistentStatus(data);
    return data;
  }, []);

  const refreshStudioState = useCallback(async () => {
    const res = await fetch('/api/studio/state');
    if (!res.ok) {
      throw new Error('Could not connect to studio backend.');
    }
    const data = (await res.json()) as StudioSnapshotResponse;
    setStudioState(data.state);
    setTodayMeta({
      todayISO: data.todayISO,
      todayLabel: data.todayLabel,
      nearestHoliday: data.nearestHoliday,
    });
    if (data.generationInProgress) {
      setIsGenerating(true);
    }
    if (data.state.lastError) {
      setErrorBanner(data.state.lastError);
    }
    if (data.state.editions.length > 0) {
      setSelectedEditionId((prev) =>
        prev && data.state.editions.some((e) => e.id === prev)
          ? prev
          : data.state.editions[0].id
      );
    } else {
      setSelectedEditionId(null);
    }
    return data;
  }, []);

  const uploadBothToYouTube = useCallback(
    async (params: {
      edition: DailyEdition;
      landscapeTitle: string;
      shortsTitle: string;
      description: string;
      privacyStatus: PrivacyStatus;
      uploadLandscape: boolean;
      uploadShorts: boolean;
    }) => {
      setIsUploadingYouTube(true);
      setErrorBanner(null);
      setUploadError(null);

      let latestEdition = params.edition;
      const uploadedFormats: string[] = [];

      const persistUploadRecord = async (
        editionId: string,
        format: 'landscape' | 'shorts',
        upload: Awaited<ReturnType<typeof uploadVideoDirectToYouTube>>
      ) => {
        const res = await fetch(`/api/editions/${editionId}/youtube-record`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ format, upload }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          edition?: DailyEdition;
          error?: string;
        };
        if (res.ok && data.edition) {
          return data.edition;
        }
        return {
          ...latestEdition,
          ...(format === 'shorts'
            ? { shortsYoutubeUpload: upload }
            : { youtubeUpload: upload }),
        };
      };

      try {
        const usePersistentOAuth = Boolean(persistentStatus?.connected);
        const token = ytToken || getAccessToken();

        if (!usePersistentOAuth && !token) {
          throw new Error(
            'Your Google authorization token is missing or expired. Reconnect your Google account (or Persistent Offline Access) and try again.'
          );
        }

        const uploadViaPersistentServer = async (format: 'landscape' | 'shorts', title: string) => {
          const res = await fetch('/api/youtube/upload-persistent', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              editionId: params.edition.id,
              format,
              title,
              description: params.description,
              privacyStatus: params.privacyStatus,
            }),
          });
          const data = (await res.json().catch(() => ({}))) as {
            edition?: DailyEdition;
            error?: string;
          };
          if (!res.ok || !data.edition) {
            throw new Error(data.error || `Persistent ${format} upload failed.`);
          }
          return data.edition;
        };

        if (params.uploadLandscape) {
          if (!params.edition.videoUrl) {
            throw new Error('Landscape 16:9 video has not been rendered yet.');
          }
          setUploadStatusText('Uploading 16:9 landscape video to YouTube...');
          if (usePersistentOAuth) {
            latestEdition = await uploadViaPersistentServer('landscape', params.landscapeTitle);
          } else {
            const record = await uploadVideoDirectToYouTube({
              token: token!,
              videoUrl: params.edition.videoUrl,
              format: 'landscape',
              title: params.landscapeTitle,
              description: params.description,
              tags: params.edition.tags,
              privacyStatus: params.privacyStatus,
              channelTitle: ytChannel?.title,
            });
            latestEdition = await persistUploadRecord(params.edition.id, 'landscape', record);
          }
          uploadedFormats.push('16:9');
          setStudioState((prev) =>
            prev
              ? {
                  ...prev,
                  editions: prev.editions.map((e) =>
                    e.id === latestEdition.id ? latestEdition : e
                  ),
                }
              : prev
          );
        }

        if (params.uploadShorts) {
          if (!params.edition.shortsVideoUrl) {
            throw new Error('YouTube Shorts 9:16 video has not been rendered yet.');
          }
          setUploadStatusText('Uploading 9:16 YouTube Shorts video...');
          if (usePersistentOAuth) {
            latestEdition = await uploadViaPersistentServer('shorts', params.shortsTitle);
          } else {
            const record = await uploadVideoDirectToYouTube({
              token: token!,
              videoUrl: params.edition.shortsVideoUrl,
              format: 'shorts',
              title: params.shortsTitle,
              description: params.description,
              tags: params.edition.tags,
              privacyStatus: params.privacyStatus,
              channelTitle: ytChannel?.title,
            });
            latestEdition = await persistUploadRecord(params.edition.id, 'shorts', record);
          }
          uploadedFormats.push('Shorts 9:16');
          setStudioState((prev) =>
            prev
              ? {
                  ...prev,
                  editions: prev.editions.map((e) =>
                    e.id === latestEdition.id ? latestEdition : e
                  ),
                }
              : prev
          );
        }

        setShowYouTubeModal(false);
        setUploadError(null);
        setStatusNotice(
          `Uploaded ${uploadedFormats.join(' & ')} to YouTube (${params.privacyStatus}) with AI disclosure.`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'YouTube upload failed.';
        setUploadError(msg);
        setErrorBanner(msg);
      } finally {
        setIsUploadingYouTube(false);
        setUploadStatusText(null);
      }
    },
    [ytToken, ytChannel, persistentStatus?.connected]
  );

  const renderAndPersistBoth = useCallback(
    async (edition: DailyEdition, allowAutoUpload = false) => {
      if (renderInFlightRef.current) return;
      renderInFlightRef.current = true;
      setIsRenderingVideo(true);
      setRenderProgress(0);
      setErrorBanner(null);

      try {
        // Verify edition still exists on backend before spending ~1-2 min rendering
        let targetEdition = edition;
        const preflight = await refreshStudioState().catch(() => null);
        if (preflight) {
          const matched = preflight.state.editions.find((e) => e.id === edition.id);
          if (!matched) {
            const latest = preflight.state.editions[0];
            if (!latest) {
              setStatusNotice('No edition found on server yet. Generate today’s broadcast first.');
              return;
            }
            targetEdition = latest;
            setSelectedEditionId(latest.id);
            if (latest.videoUrl && latest.shortsVideoUrl) {
              setStatusNotice('Synced to your latest studio edition.');
              return;
            }
            autoRenderedIdsRef.current.add(latest.id);
          } else {
            targetEdition = matched;
          }
        }

        let updatedEdition = targetEdition;

        // 1. Render Landscape 16:9
        setRenderStageLabel('1/2 · Landscape 16:9');
        const landscapeBlob = await renderEditionToWebm({
          edition: targetEdition,
          format: 'landscape',
          onProgress: (pct) => setRenderProgress(Math.round(pct * 0.5)),
        });

        const res1 = await fetch(`/api/editions/${targetEdition.id}/video?format=landscape`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: landscapeBlob,
        });
        const data1 = (await res1.json().catch(() => ({}))) as {
          edition?: DailyEdition;
          error?: string;
          code?: string;
        };
        if (res1.status === 404 || data1.code === 'EDITION_NOT_FOUND') {
          await refreshStudioState().catch(() => {});
          setStatusNotice(
            'The studio archive refreshed during rendering. Switched to the latest available edition.'
          );
          return;
        }
        if (!res1.ok || !data1.edition) {
          throw new Error(data1.error || 'Failed to save landscape video file.');
        }
        updatedEdition = data1.edition;

        // 2. Render YouTube Shorts 9:16
        setRenderStageLabel('2/2 · Shorts 9:16');
        const shortsBlob = await renderEditionToWebm({
          edition: updatedEdition,
          format: 'shorts',
          onProgress: (pct) => setRenderProgress(50 + Math.round(pct * 0.5)),
        });

        const res2 = await fetch(`/api/editions/${targetEdition.id}/video?format=shorts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: shortsBlob,
        });
        const data2 = (await res2.json().catch(() => ({}))) as {
          edition?: DailyEdition;
          error?: string;
          code?: string;
        };
        if (res2.status === 404 || data2.code === 'EDITION_NOT_FOUND') {
          await refreshStudioState().catch(() => {});
          setStatusNotice(
            'The studio archive refreshed during rendering. Switched to the latest available edition.'
          );
          return;
        }
        if (!res2.ok || !data2.edition) {
          throw new Error(data2.error || 'Failed to save Shorts video file.');
        }
        updatedEdition = data2.edition;

        setStudioState((prev) =>
          prev
            ? {
                ...prev,
                editions: prev.editions.map((e) =>
                  e.id === updatedEdition.id ? updatedEdition : e
                ),
              }
            : prev
        );
        setStatusNotice(
          `Rendered both 16:9 and 9:16 Shorts videos (${targetEdition.dateISO}).`
        );

        if (
          allowAutoUpload &&
          studioState?.scheduleConfig.autoUploadToYouTube &&
          (Boolean(persistentStatus?.connected) || Boolean(ytToken || getAccessToken())) &&
          (!updatedEdition.youtubeUpload || !updatedEdition.shortsYoutubeUpload)
        ) {
          await uploadBothToYouTube({
            edition: updatedEdition,
            landscapeTitle: updatedEdition.headline,
            shortsTitle: `${updatedEdition.headline.slice(0, 88)} #Shorts`,
            description: updatedEdition.youtubeDescription,
            privacyStatus: studioState.scheduleConfig.defaultPrivacy,
            uploadLandscape: !updatedEdition.youtubeUpload,
            uploadShorts: !updatedEdition.shortsYoutubeUpload,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Video rendering failed.';
        if (msg.startsWith('AUTOPLAY_BLOCKED:')) {
          setStatusNotice(
            'Edition ready — click Render 16:9 + Shorts to start video encoding in your browser.'
          );
        } else {
          setErrorBanner(msg);
        }
      } finally {
        renderInFlightRef.current = false;
        setIsRenderingVideo(false);
        setRenderStageLabel(null);
      }
    },
    [
      studioState?.scheduleConfig,
      ytToken,
      persistentStatus?.connected,
      uploadBothToYouTube,
      refreshStudioState,
    ]
  );

  const handleGenerateEdition = useCallback(
    async (triggerSource: 'manual' | 'initial' = 'manual') => {
      setIsGenerating(true);
      setErrorBanner(null);
      setStatusNotice(null);
      try {
        const res = await fetch('/api/editions/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ triggerSource }),
        });
        const data = (await res.json()) as {
          edition?: DailyEdition;
          state?: StudioState;
          error?: string;
        };
        if (!res.ok || !data.edition || !data.state) {
          throw new Error(data.error || 'Failed to generate daily tech broadcast.');
        }
        setStudioState(data.state);
        setSelectedEditionId(data.edition.id);
        setStatusNotice(
          `Generated ${data.edition.dayLabel} edition with ${data.edition.stories.length} stories.`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to generate daily edition.';
        setErrorBanner(msg);
      } finally {
        setIsGenerating(false);
      }
    },
    []
  );

  // Initialize Firebase Auth state
  useEffect(() => {
    const unsub = initAuth(
      (_user, token) => {
        setYtToken(token);
        setAuthError(null);
        fetchConnectedChannel(token)
          .then((ch) => setYtChannel(ch))
          .catch((err) => {
            setAuthError(
              err instanceof Error ? err.message : 'Unable to read YouTube channel details.'
            );
          });
      },
      () => {
        setYtToken(null);
        setYtChannel(null);
      }
    );
    return () => unsub();
  }, []);

  // Fetch server-side persistent OAuth readiness + listen for popup callback
  useEffect(() => {
    refreshPersistentStatus().catch(() => {});

    const handlePopupMessage = (event: MessageEvent) => {
      const origin = event.origin;
      let host = '';
      try {
        host = new URL(origin).hostname;
      } catch {
        return;
      }
      if (
        origin !== window.location.origin &&
        !host.endsWith('.run.app') &&
        host !== 'localhost' &&
        host !== '127.0.0.1'
      ) {
        return;
      }
      if (event.data?.type === 'YOUTUBE_OFFLINE_OAUTH_SUCCESS') {
        setIsConnectingPersistent(false);
        setAuthError(null);
        setUploadError(null);
        refreshPersistentStatus()
          .then(() => {
            setStatusNotice('Connected persistent offline YouTube access for hands-off uploads.');
          })
          .catch(() => {});
      } else if (event.data?.type === 'YOUTUBE_OFFLINE_OAUTH_ERROR') {
        setIsConnectingPersistent(false);
        const msg =
          typeof event.data?.message === 'string'
            ? event.data.message
            : 'Persistent YouTube authorization failed.';
        setAuthError(msg);
        if (showYouTubeModal) {
          setUploadError(msg);
        }
      }
    };

    window.addEventListener('message', handlePopupMessage);
    return () => window.removeEventListener('message', handlePopupMessage);
  }, [refreshPersistentStatus, showYouTubeModal]);

  // Load initial studio state and auto-generate today's edition if missing and no prior error recorded
  useEffect(() => {
    let active = true;
    refreshStudioState()
      .then((snapshot) => {
        if (!active) return;
        setIsLoading(false);
        const hasTodayEdition = snapshot.state.editions.some(
          (e) => e.dateISO === snapshot.todayISO
        );
        if (
          !hasTodayEdition &&
          !snapshot.generationInProgress &&
          !snapshot.state.lastError &&
          !initialAutoTriggeredRef.current
        ) {
          initialAutoTriggeredRef.current = true;
          handleGenerateEdition('initial');
        }
      })
      .catch((err) => {
        if (!active) return;
        setIsLoading(false);
        setErrorBanner(err instanceof Error ? err.message : 'Failed to load studio.');
      });

    return () => {
      active = false;
    };
  }, [refreshStudioState, handleGenerateEdition]);

  // Poll backend every 20s for scheduled daily editions
  useEffect(() => {
    const timer = setInterval(() => {
      refreshStudioState().catch(() => {});
    }, 20_000);
    return () => clearInterval(timer);
  }, [refreshStudioState]);

  // Auto-render both 16:9 and Shorts if enabled and latest edition is missing either file
  useEffect(() => {
    if (!studioState?.scheduleConfig.autoRenderVideo) return;
    const latest = studioState.editions[0];
    if (!latest || (latest.videoUrl && latest.shortsVideoUrl)) return;
    if (autoRenderedIdsRef.current.has(latest.id) || renderInFlightRef.current) return;

    autoRenderedIdsRef.current.add(latest.id);
    renderAndPersistBoth(latest, true);
  }, [studioState, renderAndPersistBoth]);

  const handleSignIn = async (forceConsent = false) => {
    setIsSigningIn(true);
    setAuthError(null);
    setUploadError(null);
    try {
      const { accessToken } = await googleSignIn(forceConsent);
      setYtToken(accessToken);
      const ch = await fetchConnectedChannel(accessToken);
      setYtChannel(ch);
      if (!ch) {
        setAuthError(
          'No YouTube channel was found on this Google account. Create a YouTube channel at youtube.com before uploading.'
        );
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Google sign-in could not be completed.';
      setAuthError(msg);
      if (showYouTubeModal) {
        setUploadError(msg);
      }
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await logoutGoogle();
    setYtToken(null);
    setYtChannel(null);
    setAuthError(null);
  };

  const handleRetryChannel = async () => {
    const token = ytToken || getAccessToken();
    if (!token) {
      await handleSignIn(false);
      return;
    }
    setAuthError(null);
    try {
      const ch = await fetchConnectedChannel(token);
      setYtChannel(ch);
      if (!ch) {
        setAuthError(
          'No YouTube channel was found on this Google account. Create a YouTube channel at youtube.com before uploading.'
        );
      }
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Unable to read YouTube channel details.'
      );
    }
  };

  const popupPollRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (popupPollRef.current !== null) {
        window.clearInterval(popupPollRef.current);
      }
    };
  }, []);

  const handleConnectPersistent = async () => {
    setIsConnectingPersistent(true);
    setAuthError(null);
    setUploadError(null);
    if (popupPollRef.current !== null) {
      window.clearInterval(popupPollRef.current);
      popupPollRef.current = null;
    }
    try {
      const res = await fetch('/api/youtube/oauth/url');
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        throw new Error(data.error || 'Could not start offline YouTube authorization.');
      }
      const popup = window.open(data.url, 'yt_offline_oauth', 'width=600,height=720');
      if (!popup) {
        throw new Error(
          'Browser blocked the Google sign-in popup. Allow popups for this site and try again.'
        );
      }
      popupPollRef.current = window.setInterval(() => {
        if (popup.closed) {
          if (popupPollRef.current !== null) {
            window.clearInterval(popupPollRef.current);
            popupPollRef.current = null;
          }
          setIsConnectingPersistent(false);
        }
      }, 500);
    } catch (err) {
      setIsConnectingPersistent(false);
      const msg =
        err instanceof Error ? err.message : 'Offline YouTube authorization could not start.';
      setAuthError(msg);
      if (showYouTubeModal) {
        setUploadError(msg);
      }
    }
  };

  const handleDisconnectPersistent = async () => {
    await fetch('/api/youtube/oauth/disconnect', { method: 'POST' }).catch(() => {});
    await refreshPersistentStatus().catch(() => {});
    setStatusNotice('Disconnected persistent offline YouTube refresh token.');
  };

  const handleRefreshPersistent = async () => {
    setAuthError(null);
    try {
      const res = await fetch('/api/youtube/oauth/refresh-channel', { method: 'POST' });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setAuthError(data.error || 'Failed to refresh persistent YouTube token.');
      }
    } catch {
      setAuthError('Failed to refresh persistent YouTube token.');
    }
    await refreshPersistentStatus().catch(() => {});
  };

  const handleSaveSchedule = async (nextConfig: ScheduleConfig) => {
    setErrorBanner(null);
    const res = await fetch('/api/studio/schedule', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(nextConfig),
    });
    const data = (await res.json()) as {
      scheduleConfig?: ScheduleConfig;
      error?: string;
    };
    if (!res.ok || !data.scheduleConfig) {
      throw new Error(data.error || 'Could not update schedule settings.');
    }
    setStudioState((prev) =>
      prev ? { ...prev, scheduleConfig: data.scheduleConfig! } : prev
    );
    const savedCfg = data.scheduleConfig;
    const morningText = savedCfg.enabled ? savedCfg.dailyTimeLocal : 'Off';
    const nightText = savedCfg.eveningEnabled ? savedCfg.eveningTimeLocal : 'Off';
    setStatusNotice(
      `Broadcast schedule saved (Morning ${morningText} · Night ${nightText} ${savedCfg.timezone}).`
    );
  };

  const selectedEdition =
    studioState?.editions.find((e) => e.id === selectedEditionId) ??
    studioState?.editions[0] ??
    null;

  return (
    <div className="min-h-screen bg-[#0b0f17] text-slate-100">
      {/* Three-Zone Top Bar Contract */}
      <header className="border-b border-slate-800/90 bg-[#0b0f17]">
        <div className="mx-auto flex max-w-[1360px] items-center justify-between gap-8 px-6 py-4">
          <a
            href="#studio"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('studio');
            }}
            className="font-display text-lg font-bold tracking-tight text-slate-50 whitespace-nowrap shrink-0"
          >
            Daybreak Tech
          </a>

          <nav className="flex items-center gap-6 text-sm font-medium">
            {(
              [
                ['studio', 'Studio'],
                ['stories', 'Stories'],
                ['schedule', 'Schedule'],
                ['archive', 'Archive'],
              ] as const
            ).map(([tabId, label]) => {
              const active = activeTab === tabId;
              return (
                <button
                  key={tabId}
                  type="button"
                  onClick={() => setActiveTab(tabId)}
                  className={`border-b-2 py-1 transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'border-amber-500 text-slate-50'
                      : 'border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => handleGenerateEdition('manual')}
              disabled={isGenerating}
              className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-amber-400 disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isGenerating ? 'animate-spin' : ''}`} />
              <span>{isGenerating ? 'Generating...' : 'Generate Today'}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1360px] px-6 py-6">
        {/* Global Status / Error Notices */}
        {errorBanner && (
          <div className="mb-6 flex items-center justify-between gap-4 rounded-xl border border-red-800/70 bg-red-950/35 px-4 py-3 text-sm text-red-200">
            <span>{errorBanner}</span>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="text-xs font-medium text-red-300 hover:text-red-100 shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {statusNotice && !errorBanner && (
          <div className="mb-6 flex items-center justify-between gap-4 rounded-xl border border-slate-800 bg-[#121824] px-4 py-3 text-sm text-slate-200">
            <span>{statusNotice}</span>
            <button
              type="button"
              onClick={() => setStatusNotice(null)}
              className="text-xs font-medium text-slate-400 hover:text-slate-200 shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Context Banner: Current Day + Nearest Holiday + Next Scheduled Run */}
        {todayMeta && studioState && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-slate-800/80 pb-4 text-xs text-slate-400">
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-200">
                <Calendar className="h-3.5 w-3.5 text-amber-400" />
                <span>{todayMeta.todayLabel}</span>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Nearest Holiday:{' '}
                <strong className="font-medium text-slate-200">
                  {todayMeta.nearestHoliday.name}
                </strong>{' '}
                (
                {todayMeta.nearestHoliday.daysAway === 0
                  ? 'Today'
                  : `${todayMeta.nearestHoliday.daysAway} days away`}
                )
              </span>
            </div>

            <ScheduleCountdown
              config={studioState.scheduleConfig}
              isGenerating={isGenerating}
            />
          </div>
        )}

        {/* Loading / Initial Generating State */}
        {(isLoading || (isGenerating && !selectedEdition)) && (
          <section className="rounded-xl border border-slate-800/90 bg-[#121824] p-12 text-center">
            <Film className="mx-auto h-8 w-8 text-amber-400" />
            <h1 className="mt-4 text-xl font-semibold text-slate-50">
              {isGenerating
                ? "Producing Today's Tech Broadcast"
                : 'Loading Studio Workspace'}
            </h1>
            <p className="mx-auto mt-2 max-w-lg text-sm leading-relaxed text-slate-400">
              {isGenerating
                ? 'Gathering live tech headlines, computing the nearest holiday, and synthesizing studio voice narration.'
                : 'Fetching daily broadcast archive and schedule settings.'}
            </p>
          </section>
        )}

        {/* Empty State (if generation didn't run or failed before any edition existed) */}
        {!isLoading && !isGenerating && !selectedEdition && (
          <section className="rounded-xl border border-slate-800/90 bg-[#121824] p-12 text-center">
            <h1 className="text-xl font-semibold text-slate-50">
              No Broadcast Edition Yet
            </h1>
            <p className="mx-auto mt-2 max-w-md text-sm text-slate-400">
              Generate today&apos;s automated tech news video with the current date, nearest holiday, and synthesized voiceover.
            </p>
            <button
              type="button"
              onClick={() => handleGenerateEdition('manual')}
              className="mt-5 inline-flex items-center gap-2 rounded-lg bg-amber-500 px-5 py-2.5 text-sm font-semibold text-slate-950 hover:bg-amber-400"
            >
              Generate First Daily Video
            </button>
          </section>
        )}

        {/* TAB: STUDIO */}
        {!isLoading && selectedEdition && activeTab === 'studio' && (
          <div className="grid items-start gap-6 lg:grid-cols-12">
            <div className="space-y-6 lg:col-span-8">
              <BroadcastPlayer
                edition={selectedEdition}
                isRenderingVideo={isRenderingVideo}
                renderProgress={renderProgress}
                renderStageLabel={renderStageLabel}
                onRenderBoth={() => renderAndPersistBoth(selectedEdition, false)}
                onOpenYouTubeModal={() => {
                  setUploadError(null);
                  setShowYouTubeModal(true);
                }}
                isYouTubeConnected={Boolean(persistentStatus?.connected || ytToken)}
              />
            </div>

            <aside className="space-y-6 lg:col-span-4">
              {studioState && (
                <YouTubePanel
                  channel={ytChannel}
                  isConnected={Boolean(ytToken)}
                  isSigningIn={isSigningIn}
                  authError={authError}
                  scheduleConfig={studioState.scheduleConfig}
                  persistentStatus={persistentStatus}
                  isConnectingPersistent={isConnectingPersistent}
                  onSignIn={() => handleSignIn(false)}
                  onSignOut={handleSignOut}
                  onRetryChannel={handleRetryChannel}
                  onConnectPersistent={handleConnectPersistent}
                  onDisconnectPersistent={handleDisconnectPersistent}
                  onRefreshPersistent={handleRefreshPersistent}
                />
              )}

              {/* Quick Rundown of Today's Date, Holiday & Stories */}
              <section className="rounded-xl border border-slate-800/90 bg-[#121824] p-5">
                <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                  <h3 className="text-sm font-semibold text-slate-50">
                    Episode Rundown
                  </h3>
                  <button
                    type="button"
                    onClick={() => setActiveTab('stories')}
                    className="text-xs font-medium text-amber-400 hover:text-amber-300"
                  >
                    Full details
                  </button>
                </div>

                <div className="mt-4 border-b border-slate-800/80 pb-4">
                  <p className="text-xs font-medium text-amber-400">
                    Nearest Holiday ·{' '}
                    {selectedEdition.nearestHoliday.daysAway === 0
                      ? 'Today'
                      : `${selectedEdition.nearestHoliday.daysAway}d away`}
                  </p>
                  <p className="mt-1 text-sm font-semibold text-slate-100">
                    {selectedEdition.nearestHoliday.name}
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">
                    {selectedEdition.holidayTieIn}
                  </p>
                </div>

                <ol className="divide-y divide-slate-800/80">
                  {selectedEdition.stories.map((story, idx) => (
                    <li key={`${story.title}-${idx}`} className="py-3 last:pb-0">
                      <p className="font-mono text-[11px] text-slate-400">
                        0{idx + 1} · {story.category}
                      </p>
                      <p className="mt-0.5 text-sm font-medium leading-snug text-slate-100">
                        {story.title}
                      </p>
                    </li>
                  ))}
                </ol>
              </section>
            </aside>
          </div>
        )}

        {/* TAB: STORIES */}
        {!isLoading && selectedEdition && activeTab === 'stories' && (
          <StoriesBreakdown edition={selectedEdition} />
        )}

        {/* TAB: SCHEDULE */}
        {!isLoading && studioState && activeTab === 'schedule' && (
          <ScheduleSettings
            config={studioState.scheduleConfig}
            isYouTubeConnected={Boolean(ytToken)}
            persistentStatus={persistentStatus}
            onConnectPersistent={handleConnectPersistent}
            onSave={handleSaveSchedule}
          />
        )}

        {/* TAB: ARCHIVE */}
        {!isLoading && studioState && activeTab === 'archive' && (
          <section className="rounded-xl border border-slate-800/90 bg-[#121824] p-5">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h2 className="text-base font-semibold text-slate-50">
                Daily Broadcast Archive
              </h2>
              <span className="font-mono text-xs text-slate-400 tabular-nums">
                {studioState.editions.length} editions
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-800 text-xs text-slate-400">
                    <th className="py-3 pr-4 font-medium">Date</th>
                    <th className="py-3 pr-4 font-medium">Headline</th>
                    <th className="py-3 pr-4 font-medium">Nearest Holiday</th>
                    <th className="py-3 pr-4 font-medium text-right">Duration</th>
                    <th className="py-3 pr-4 font-medium">Video File</th>
                    <th className="py-3 font-medium">YouTube</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {studioState.editions.map((ed) => {
                    const isSelected = selectedEdition?.id === ed.id;
                    return (
                      <tr
                        key={ed.id}
                        className={`transition-colors hover:bg-slate-800/35 ${
                          isSelected ? 'bg-slate-800/25' : ''
                        }`}
                      >
                        <td className="py-3 pr-4 font-mono text-xs text-amber-400 whitespace-nowrap tabular-nums">
                          {ed.dateISO}
                          {ed.editionSlot && (
                            <span className="ml-1.5 text-slate-400 font-sans">
                              · {ed.editionSlot === 'evening' ? 'Night' : 'Morning'}
                            </span>
                          )}
                        </td>
                        <td className="py-3 pr-4">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedEditionId(ed.id);
                              setActiveTab('studio');
                            }}
                            className="text-left font-medium text-slate-100 hover:text-amber-400"
                          >
                            {ed.headline}
                          </button>
                        </td>
                        <td className="py-3 pr-4 text-xs text-slate-300 whitespace-nowrap">
                          {ed.nearestHoliday.name} ({ed.nearestHoliday.daysAway}d)
                        </td>
                        <td className="py-3 pr-4 text-right font-mono text-xs text-slate-300 tabular-nums whitespace-nowrap">
                          {ed.audioDurationSec}s
                        </td>
                        <td className="py-3 pr-4 text-xs whitespace-nowrap">
                          <div className="flex items-center gap-3">
                            {ed.videoUrl ? (
                              <a
                                href={ed.videoUrl}
                                download={`daybreak-tech-${ed.dateISO}.webm`}
                                className="font-medium text-emerald-400 hover:text-emerald-300"
                              >
                                16:9
                              </a>
                            ) : (
                              <span className="text-slate-500">16:9 pending</span>
                            )}
                            {ed.shortsVideoUrl ? (
                              <a
                                href={ed.shortsVideoUrl}
                                download={`daybreak-tech-${ed.dateISO}-shorts.webm`}
                                className="font-medium text-emerald-400 hover:text-emerald-300"
                              >
                                Shorts
                              </a>
                            ) : (
                              <span className="text-slate-500">Shorts pending</span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 text-xs whitespace-nowrap">
                          <div className="flex items-center gap-3">
                            {ed.youtubeUpload ? (
                              <a
                                href={ed.youtubeUpload.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 font-medium text-emerald-400 hover:text-emerald-300"
                              >
                                <span>16:9</span>
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            ) : (
                              <span className="text-slate-500">—</span>
                            )}
                            {ed.shortsYoutubeUpload ? (
                              <a
                                href={ed.shortsYoutubeUpload.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 font-medium text-emerald-400 hover:text-emerald-300"
                              >
                                <span>Shorts</span>
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            ) : (
                              <span className="text-slate-500">—</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </main>

      {showYouTubeModal && selectedEdition && studioState && (
        <YouTubeConfirmModal
          edition={selectedEdition}
          channel={persistentStatus?.channel || ytChannel}
          defaultPrivacy={studioState.scheduleConfig.defaultPrivacy}
          isUploading={isUploadingYouTube}
          uploadStatusText={uploadStatusText}
          uploadError={uploadError}
          isReconnecting={isSigningIn || isConnectingPersistent}
          onReconnectGoogle={() =>
            persistentStatus?.connected ? handleConnectPersistent() : handleSignIn(true)
          }
          onClearError={() => setUploadError(null)}
          onConfirm={(payload) =>
            uploadBothToYouTube({
              edition: selectedEdition,
              ...payload,
            })
          }
          onCancel={() => {
            setUploadError(null);
            setShowYouTubeModal(false);
          }}
        />
      )}
    </div>
  );
}
