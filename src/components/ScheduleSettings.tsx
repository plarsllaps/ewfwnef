import { useEffect, useState } from 'react';
import { Check, CheckCircle2, Copy, KeyRound, Save, AlertCircle } from 'lucide-react';
import { BACKDROP_ASSETS } from '../lib/videoRenderer';
import { ScheduleCountdown } from './ScheduleCountdown';
import type {
  BackdropTheme,
  PersistentYouTubeStatus,
  PrivacyStatus,
  ScheduleConfig,
  VoiceMode,
  VoiceName,
} from '../types/studio';

interface ScheduleSettingsProps {
  config: ScheduleConfig;
  isYouTubeConnected: boolean;
  persistentStatus: PersistentYouTubeStatus | null;
  onConnectPersistent: () => void;
  onSave: (next: ScheduleConfig) => Promise<void>;
}

const VOICE_OPTIONS: Array<{ value: VoiceName; label: string; tone: string }> = [
  { value: 'Kore', label: 'Kore', tone: 'Crisp studio anchor' },
  { value: 'Charon', label: 'Charon', tone: 'Deep broadcast baritone' },
  { value: 'Puck', label: 'Puck', tone: 'Upbeat tech host' },
  { value: 'Fenrir', label: 'Fenrir', tone: 'Measured documentary tone' },
  { value: 'Zephyr', label: 'Zephyr', tone: 'Warm morning briefing' },
];

const BACKDROP_OPTIONS: Array<{ value: BackdropTheme; label: string }> = [
  { value: 'studio', label: 'Architectural Newsroom' },
  { value: 'silicon', label: 'Silicon Macro' },
  { value: 'holiday', label: 'Warm Holiday Glass' },
];

const TIMEZONES = [
  'America/Los_Angeles',
  'America/Denver',
  'America/Chicago',
  'America/New_York',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Tokyo',
  'UTC',
];

export function ScheduleSettings({
  config,
  isYouTubeConnected,
  persistentStatus,
  onConnectPersistent,
  onSave,
}: ScheduleSettingsProps) {
  const [draft, setDraft] = useState<ScheduleConfig>(config);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmAutoUploadModal, setConfirmAutoUploadModal] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  useEffect(() => {
    setDraft(config);
  }, [config]);

  const timezoneOptions = TIMEZONES.includes(draft.timezone)
    ? TIMEZONES
    : [draft.timezone, ...TIMEZONES];

  const canEnableAutoUpload = isYouTubeConnected || Boolean(persistentStatus?.connected);

  const copyValue = (key: string, value: string) => {
    navigator.clipboard.writeText(value).then(() => {
      setCopiedField(key);
      setTimeout(() => setCopiedField(null), 2000);
    }).catch(() => {});
  };

  const handleSave = async () => {
    setSaving(true);
    setSavedNotice(false);
    setSaveError(null);
    try {
      await onSave(draft);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 3000);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not update schedule settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleAutoUploadToggle = (checked: boolean) => {
    if (checked && !draft.autoUploadToYouTube) {
      setConfirmAutoUploadModal(true);
    } else {
      setDraft({ ...draft, autoUploadToYouTube: false });
    }
  };

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-slate-800/90 bg-[#121824] p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-50">
              Twice-Daily Broadcast Automation
            </h2>
            <p className="mt-1 text-sm text-slate-400">
              Automatically produce morning and night tech briefings, calculate the nearest holiday, synthesize audio, and render videos.
            </p>
            <div className="mt-2 text-xs text-slate-400">
              <ScheduleCountdown config={draft} />
            </div>
          </div>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {savedNotice ? <Check className="h-4 w-4" /> : <Save className="h-4 w-4" />}
            <span>{saving ? 'Saving...' : savedNotice ? 'Saved' : 'Save Schedule'}</span>
          </button>
        </div>

        <div className="mt-6 grid gap-6 md:grid-cols-2">
          {/* Morning & Night Scheduler */}
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-4 space-y-3">
                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <div>
                    <p className="text-sm font-medium text-slate-100">Morning Edition</p>
                    <p className="mt-0.5 text-xs text-slate-400">
                      Daily AM briefing
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft.enabled}
                    onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
                    className="mt-0.5 h-4 w-4 accent-amber-500"
                  />
                </label>
                <div>
                  <label htmlFor="daily-time" className="block text-xs font-medium text-slate-300">
                    Morning Time
                  </label>
                  <input
                    id="daily-time"
                    type="time"
                    disabled={!draft.enabled}
                    value={draft.dailyTimeLocal}
                    onChange={(e) => setDraft({ ...draft, dailyTimeLocal: e.target.value })}
                    className="mt-1.5 w-full rounded-lg border border-slate-700 bg-[#121824] px-3 py-2 font-mono text-sm text-slate-100 focus:border-amber-500 focus:outline-none disabled:opacity-45"
                  />
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-4 space-y-3">
                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <div>
                    <p className="text-sm font-medium text-slate-100">Night Edition</p>
                    <p className="mt-0.5 text-xs text-slate-400">
                      Daily PM recap
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft.eveningEnabled ?? true}
                    onChange={(e) =>
                      setDraft({ ...draft, eveningEnabled: e.target.checked })
                    }
                    className="mt-0.5 h-4 w-4 accent-amber-500"
                  />
                </label>
                <div>
                  <label htmlFor="evening-time" className="block text-xs font-medium text-slate-300">
                    Night Time
                  </label>
                  <input
                    id="evening-time"
                    type="time"
                    disabled={!(draft.eveningEnabled ?? true)}
                    value={draft.eveningTimeLocal || '20:00'}
                    onChange={(e) => setDraft({ ...draft, eveningTimeLocal: e.target.value })}
                    className="mt-1.5 w-full rounded-lg border border-slate-700 bg-[#121824] px-3 py-2 font-mono text-sm text-slate-100 focus:border-amber-500 focus:outline-none disabled:opacity-45"
                  />
                </div>
              </div>
            </div>

            <div>
              <label htmlFor="daily-tz" className="block text-xs font-medium text-slate-300">
                Schedule Timezone
              </label>
              <select
                id="daily-tz"
                value={draft.timezone}
                onChange={(e) => setDraft({ ...draft, timezone: e.target.value })}
                className="mt-1.5 w-full rounded-lg border border-slate-700 bg-[#0b0f17] px-3 py-2 text-sm text-slate-100 focus:border-amber-500 focus:outline-none"
              >
                {timezoneOptions.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
            </div>

            <label className="flex items-start justify-between gap-4 rounded-lg border border-slate-800 bg-[#0b0f17] p-4 cursor-pointer">
              <div>
                <p className="text-sm font-medium text-slate-100">Auto-Render .webm Video</p>
                <p className="mt-0.5 text-xs text-slate-400">
                  Automatically encode the 720p video file when a daily edition arrives in the studio.
                </p>
              </div>
              <input
                type="checkbox"
                checked={draft.autoRenderVideo}
                onChange={(e) => setDraft({ ...draft, autoRenderVideo: e.target.checked })}
                className="mt-1 h-4 w-4 accent-amber-500"
              />
            </label>

            <label className="flex items-start justify-between gap-4 rounded-lg border border-slate-800 bg-[#0b0f17] p-4 cursor-pointer">
              <div>
                <p className="text-sm font-medium text-slate-100">
                  Auto-Upload to YouTube
                </p>
                <p className="mt-0.5 text-xs text-slate-400">
                  {persistentStatus?.connected
                    ? 'Persistent offline refresh token is active. Daily runs upload automatically with AI disclosure.'
                    : canEnableAutoUpload
                      ? 'Automatically upload newly rendered daily editions while your studio session is connected.'
                      : 'Connect YouTube (or Persistent Offline Access) in the Studio sidebar to activate automatic uploads.'}
                </p>
              </div>
              <input
                type="checkbox"
                checked={draft.autoUploadToYouTube}
                disabled={!canEnableAutoUpload}
                onChange={(e) => handleAutoUploadToggle(e.target.checked)}
                className="mt-1 h-4 w-4 accent-amber-500 disabled:opacity-40"
              />
            </label>
          </div>

          {/* Voice, Privacy & Backdrop */}
          <div className="space-y-4">
            <div>
              <label htmlFor="voice-mode-select" className="block text-xs font-medium text-slate-300">
                Narration Engine
              </label>
              <select
                id="voice-mode-select"
                value={draft.voiceMode || 'kokoro'}
                onChange={(e) =>
                  setDraft({ ...draft, voiceMode: e.target.value as VoiceMode })
                }
                className="mt-1.5 w-full rounded-lg border border-slate-700 bg-[#0b0f17] px-3 py-2 text-sm text-slate-100 focus:border-amber-500 focus:outline-none"
              >
                <option value="kokoro">Kokoro Neural TTS (Free · Studio Voice Baked Into Video)</option>
                <option value="gemini">Gemini TTS Studio WAV (Free Tier Quota · Kokoro Fallback)</option>
                <option value="browser">Browser Speech Only + Chimes (Zero Server Audio)</option>
              </select>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="voice-select" className="block text-xs font-medium text-slate-300">
                  Anchor Voice
                </label>
                <select
                  id="voice-select"
                  value={draft.voiceName}
                  disabled={(draft.voiceMode || 'kokoro') === 'browser'}
                  onChange={(e) => setDraft({ ...draft, voiceName: e.target.value as VoiceName })}
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-[#0b0f17] px-3 py-2 text-sm text-slate-100 focus:border-amber-500 focus:outline-none disabled:opacity-50"
                >
                  {VOICE_OPTIONS.map((v) => (
                    <option key={v.value} value={v.value}>
                      {v.label} — {v.tone}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="privacy-select" className="block text-xs font-medium text-slate-300">
                  Default YouTube Privacy
                </label>
                <select
                  id="privacy-select"
                  value={draft.defaultPrivacy}
                  onChange={(e) =>
                    setDraft({ ...draft, defaultPrivacy: e.target.value as PrivacyStatus })
                  }
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-[#0b0f17] px-3 py-2 text-sm text-slate-100 focus:border-amber-500 focus:outline-none"
                >
                  <option value="private">Private</option>
                  <option value="unlisted">Unlisted</option>
                  <option value="public">Public</option>
                </select>
              </div>
            </div>

            <div>
              <p className="mb-2 text-xs font-medium text-slate-300">Studio Backdrop Theme</p>
              <div className="grid grid-cols-3 gap-3">
                {BACKDROP_OPTIONS.map((opt) => {
                  const active = draft.backdropTheme === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setDraft({ ...draft, backdropTheme: opt.value })}
                      className={`overflow-hidden rounded-lg border text-left transition-colors ${
                        active
                          ? 'border-amber-500 bg-[#0b0f17]'
                          : 'border-slate-800 bg-[#0b0f17] hover:border-slate-700'
                      }`}
                    >
                      <div className="aspect-video w-full bg-slate-900">
                        <img
                          src={BACKDROP_ASSETS[opt.value]}
                          alt={opt.label}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover"
                        />
                      </div>
                      <p className="truncate px-2.5 py-2 text-xs font-medium text-slate-200">
                        {opt.label}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
        {saveError && (
          <div className="mt-4 rounded-lg border border-red-800/70 bg-red-950/35 px-4 py-2.5 text-xs text-red-200">
            {saveError}
          </div>
        )}
      </section>

      {/* Persistent Offline YouTube OAuth */}
      <section className="rounded-xl border border-slate-800/90 bg-[#121824] p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h2 className="text-base font-semibold text-slate-50">
              Persistent Offline YouTube Access
            </h2>
            <p className="mt-1 text-sm text-slate-400">
              Store an encrypted Google OAuth refresh token on the server so scheduled broadcasts upload with AI disclosure without re-signing in.
            </p>
          </div>
          {persistentStatus?.oauthConfigured && !persistentStatus.connected && (
            <button
              type="button"
              onClick={onConnectPersistent}
              className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-amber-400 whitespace-nowrap shrink-0"
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span>Connect Persistent Offline Access</span>
            </button>
          )}
        </div>

        <div className="mt-5 grid gap-3 sm:grid-cols-3">
          {[
            {
              label: 'Canvas Studio Renderer',
              ok: true,
              okText: 'Ready (16:9 & Shorts .webm)',
              badText: 'Unavailable',
            },
            {
              label: 'OAuth Web Client Secrets',
              ok: Boolean(persistentStatus?.oauthConfigured),
              okText: 'Configured in env',
              badText: 'Set GOOGLE_CLIENT_ID/SECRET',
            },
            {
              label: 'Persistent Refresh Token',
              ok: Boolean(persistentStatus?.connected),
              okText: persistentStatus?.channel?.title || 'Encrypted on server',
              badText: 'Not authorized yet',
            },
          ].map((item) => (
            <div
              key={item.label}
              className="rounded-lg border border-slate-800 bg-[#0b0f17] p-3.5"
            >
              <div className="flex items-center gap-2 text-xs font-medium text-slate-300">
                {item.ok ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="h-4 w-4 text-amber-400 shrink-0" />
                )}
                <span>{item.label}</span>
              </div>
              <p
                className={`mt-1.5 font-mono text-[11px] truncate ${
                  item.ok ? 'text-emerald-300' : 'text-slate-400'
                }`}
              >
                {item.ok ? item.okText : item.badText}
              </p>
            </div>
          ))}
        </div>

        {persistentStatus && (
          <div className="mt-5 rounded-lg border border-slate-800 bg-[#0b0f17] p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-300">
                Authorized OAuth Redirect URI
              </span>
              <button
                type="button"
                onClick={() => copyValue('callback', persistentStatus.callbackUrl)}
                className="inline-flex items-center gap-1 text-xs font-medium text-amber-400 hover:text-amber-300"
              >
                {copiedField === 'callback' ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{copiedField === 'callback' ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <p className="break-all font-mono text-[11px] text-slate-200">
              {persistentStatus.callbackUrl}
            </p>
            <p className="text-[11px] leading-relaxed text-slate-400">
              Add this exact URL to your Google Cloud Web OAuth Client&apos;s Authorized redirect URIs, and store <code className="text-slate-300">GOOGLE_CLIENT_ID</code> and <code className="text-slate-300">GOOGLE_CLIENT_SECRET</code> in Settings &rarr; Secrets.
            </p>
          </div>
        )}
      </section>

      {confirmAutoUploadModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-800 bg-[#121824] p-6">
            <h3 className="text-base font-semibold text-slate-50">
              Enable Automatic YouTube Publishing?
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-300">
              When enabled, newly rendered daily tech videos will be uploaded automatically to your connected YouTube channel with{' '}
              <span className="font-medium text-amber-400">{draft.defaultPrivacy}</span> visibility and YouTube&apos;s AI / synthetic content disclosure enabled.
            </p>
            <div className="mt-5 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setConfirmAutoUploadModal(false)}
                className="rounded-lg border border-slate-700 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setDraft({ ...draft, autoUploadToYouTube: true });
                  setConfirmAutoUploadModal(false);
                }}
                className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-amber-400"
              >
                Confirm Auto-Upload
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
