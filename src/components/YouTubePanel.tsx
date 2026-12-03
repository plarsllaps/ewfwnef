import { CheckCircle2, ExternalLink, KeyRound, LogOut, RefreshCw, Youtube } from 'lucide-react';
import type { YouTubeChannelInfo } from '../lib/firebaseAuth';
import type { PersistentYouTubeStatus, ScheduleConfig } from '../types/studio';

const YT_API_CONSOLE_URL =
  'https://console.cloud.google.com/apis/library/youtube.googleapis.com?project=gen-lang-client-0360708974';

interface YouTubePanelProps {
  channel: YouTubeChannelInfo | null;
  isConnected: boolean;
  isSigningIn: boolean;
  authError: string | null;
  scheduleConfig: ScheduleConfig;
  persistentStatus: PersistentYouTubeStatus | null;
  isConnectingPersistent: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  onRetryChannel?: () => void;
  onConnectPersistent: () => void;
  onDisconnectPersistent: () => void;
  onRefreshPersistent: () => void;
}

export function YouTubePanel({
  channel,
  isConnected,
  isSigningIn,
  authError,
  scheduleConfig,
  persistentStatus,
  isConnectingPersistent,
  onSignIn,
  onSignOut,
  onRetryChannel,
  onConnectPersistent,
  onDisconnectPersistent,
  onRefreshPersistent,
}: YouTubePanelProps) {
  const isPersistent = Boolean(persistentStatus?.connected);
  const effectiveConnected = isPersistent || isConnected;
  const displayChannel = persistentStatus?.channel || channel;
  const combinedError = persistentStatus?.lastRefreshError || authError;
  const needsApiEnable = Boolean(combinedError && /youtube data api v3/i.test(combinedError));

  return (
    <section className="rounded-xl border border-slate-800/90 bg-[#121824] p-5">
      <div className="flex items-center justify-between border-b border-slate-800 pb-3">
        <div className="flex items-center gap-2">
          <Youtube className="h-4 w-4 text-amber-400" />
          <h3 className="text-sm font-semibold text-slate-50">YouTube Publishing</h3>
        </div>
        <span className="text-xs text-slate-400">
          {isPersistent
            ? 'Offline Token'
            : effectiveConnected
              ? 'Browser Session'
              : 'Disconnected'}
        </span>
      </div>

      {!effectiveConnected ? (
        <div className="mt-4 space-y-3">
          <p className="text-sm leading-relaxed text-slate-300">
            Connect your YouTube channel to publish daily briefings with automatic AI disclosure.
          </p>

          {persistentStatus?.oauthConfigured && (
            <button
              type="button"
              onClick={onConnectPersistent}
              disabled={isConnectingPersistent}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 disabled:opacity-60"
            >
              <KeyRound className="h-4 w-4 shrink-0" />
              <span>
                {isConnectingPersistent
                  ? 'Authorizing Offline Access...'
                  : 'Connect Persistent Offline Access'}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={onSignIn}
            disabled={isSigningIn}
            className="inline-flex w-full items-center justify-center gap-3 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-900 transition-colors hover:bg-slate-100 disabled:opacity-60"
          >
            <svg
              version="1.1"
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 48 48"
              className="h-4 w-4 shrink-0"
              aria-hidden="true"
            >
              <path
                fill="#EA4335"
                d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
              />
              <path
                fill="#4285F4"
                d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
              />
              <path
                fill="#FBBC05"
                d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
              />
              <path
                fill="#34A853"
                d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
              />
            </svg>
            <span>
              {isSigningIn ? 'Signing in...' : 'Sign in with Google (Browser Session)'}
            </span>
          </button>

          {!persistentStatus?.oauthConfigured && (
            <p className="text-[11px] leading-relaxed text-slate-400">
              For persistent offline YouTube uploads across restarts, configure{' '}
              <code className="text-slate-300">GOOGLE_CLIENT_ID</code> and{' '}
              <code className="text-slate-300">GOOGLE_CLIENT_SECRET</code> in the Schedule tab guide.
            </p>
          )}

          {combinedError && (
            <p className="text-xs leading-relaxed text-red-400">{combinedError}</p>
          )}
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              {displayChannel?.thumbnailUrl ? (
                <img
                  src={displayChannel.thumbnailUrl}
                  alt={displayChannel.title}
                  referrerPolicy="no-referrer"
                  className="h-10 w-10 rounded-full border border-slate-700 object-cover shrink-0"
                />
              ) : (
                <div className="flex h-10 w-10 items-center justify-center rounded-full border border-slate-700 bg-slate-800 text-xs font-semibold text-slate-200 shrink-0">
                  YT
                </div>
              )}
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-slate-100">
                  {displayChannel?.title || 'Connected Channel'}
                </p>
                {displayChannel && (
                  <p className="font-mono text-xs text-slate-400 tabular-nums">
                    {Number(displayChannel.videoCount).toLocaleString()} videos ·{' '}
                    {Number(displayChannel.subscriberCount).toLocaleString()} subscribers
                  </p>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={isPersistent ? onDisconnectPersistent : onSignOut}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 shrink-0"
              aria-label="Disconnect YouTube"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>{isPersistent ? 'Disconnect' : 'Sign out'}</span>
            </button>
          </div>

          {isPersistent ? (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-800/60 bg-emerald-950/25 px-3 py-2 text-xs text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span>Persistent refresh token active for automatic YouTube uploads.</span>
            </div>
          ) : persistentStatus?.oauthConfigured ? (
            <button
              type="button"
              onClick={onConnectPersistent}
              disabled={isConnectingPersistent}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-300 transition-colors hover:bg-amber-500/20 disabled:opacity-60"
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span>
                {isConnectingPersistent
                  ? 'Upgrading to Offline Access...'
                  : 'Upgrade to Persistent Offline Access'}
              </span>
            </button>
          ) : null}

          <div className="border-t border-slate-800 pt-3 text-xs text-slate-400 space-y-1">
            <p>
              Auto-upload:{' '}
              <span className="font-medium text-slate-200">
                {scheduleConfig.autoUploadToYouTube ? 'Active' : 'Manual approval'}
              </span>
            </p>
            <p>
              Default privacy:{' '}
              <span className="font-medium capitalize text-slate-200">
                {scheduleConfig.defaultPrivacy}
              </span>
            </p>
          </div>

          {combinedError && (
            <div className="space-y-2.5 rounded-lg border border-red-800/60 bg-red-950/35 px-3 py-2.5 text-xs leading-relaxed text-red-200">
              <p>{combinedError}</p>
              {(needsApiEnable || onRetryChannel || isPersistent) && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {needsApiEnable && (
                    <a
                      href={YT_API_CONSOLE_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-md bg-amber-500 px-2.5 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-amber-400"
                    >
                      <span>Enable API in Cloud Console</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={isPersistent ? onRefreshPersistent : onRetryChannel}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-[#0b0f17] px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800"
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>Retry</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
