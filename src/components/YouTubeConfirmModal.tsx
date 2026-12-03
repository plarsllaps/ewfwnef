import { useEffect, useState } from 'react';
import { ExternalLink, Loader2, RefreshCw, Upload, X } from 'lucide-react';
import type { DailyEdition, PrivacyStatus } from '../types/studio';
import { withAiDisclosure, type YouTubeChannelInfo } from '../lib/firebaseAuth';

const YT_API_CONSOLE_URL =
  'https://console.cloud.google.com/apis/library/youtube.googleapis.com?project=gen-lang-client-0360708974';

interface YouTubeConfirmModalProps {
  edition: DailyEdition;
  channel: YouTubeChannelInfo | null;
  defaultPrivacy: PrivacyStatus;
  isUploading: boolean;
  uploadStatusText: string | null;
  uploadError: string | null;
  isReconnecting?: boolean;
  onReconnectGoogle?: () => void;
  onClearError?: () => void;
  onConfirm: (payload: {
    landscapeTitle: string;
    shortsTitle: string;
    description: string;
    privacyStatus: PrivacyStatus;
    uploadLandscape: boolean;
    uploadShorts: boolean;
  }) => void;
  onCancel: () => void;
}

export function YouTubeConfirmModal({
  edition,
  channel,
  defaultPrivacy,
  isUploading,
  uploadStatusText,
  uploadError,
  isReconnecting = false,
  onReconnectGoogle,
  onClearError,
  onConfirm,
  onCancel,
}: YouTubeConfirmModalProps) {
  const needsLandscape = !edition.youtubeUpload && Boolean(edition.videoUrl);
  const needsShorts = !edition.shortsYoutubeUpload && Boolean(edition.shortsVideoUrl);

  const [uploadLandscape, setUploadLandscape] = useState(needsLandscape);
  const [uploadShorts, setUploadShorts] = useState(needsShorts);
  const [landscapeTitle, setLandscapeTitle] = useState(edition.headline);
  const [shortsTitle, setShortsTitle] = useState(
    edition.headline.toLowerCase().includes('#shorts')
      ? edition.headline
      : `${edition.headline.slice(0, 88)} #Shorts`
  );
  const [description, setDescription] = useState(() =>
    withAiDisclosure(edition.youtubeDescription)
  );
  const [privacyStatus, setPrivacyStatus] = useState<PrivacyStatus>(defaultPrivacy);

  useEffect(() => {
    if (edition.youtubeUpload) setUploadLandscape(false);
    if (edition.shortsYoutubeUpload) setUploadShorts(false);
  }, [edition.youtubeUpload, edition.shortsYoutubeUpload]);

  const isAuthRelatedError = Boolean(
    uploadError &&
      /token|expired|permission|sign in|credential|auth|reconnect/i.test(uploadError)
  );
  const needsApiEnable = Boolean(uploadError && /youtube data api v3/i.test(uploadError));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="yt-confirm-title"
    >
      <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl border border-slate-800 bg-[#121824] p-6 text-slate-100">
        <div className="flex items-start justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h2 id="yt-confirm-title" className="text-lg font-semibold text-slate-50">
              Confirm YouTube Upload
            </h2>
            <p className="mt-1 text-sm text-slate-400">
              Publish today&apos;s landscape and Shorts editions to{' '}
              <span className="font-medium text-slate-200">
                {channel?.title || 'your connected YouTube channel'}
              </span>
              .
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isUploading}
            className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-40"
            aria-label="Close confirmation dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-[#0b0f17] px-3.5 py-2.5 text-sm cursor-pointer">
              <span>
                Landscape (16:9)
                {edition.youtubeUpload && (
                  <span className="ml-2 text-xs text-emerald-400">Uploaded</span>
                )}
              </span>
              <input
                type="checkbox"
                checked={uploadLandscape}
                disabled={!edition.videoUrl || isUploading}
                onChange={(e) => {
                  onClearError?.();
                  setUploadLandscape(e.target.checked);
                }}
                className="h-4 w-4 accent-amber-500"
              />
            </label>
            <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-[#0b0f17] px-3.5 py-2.5 text-sm cursor-pointer">
              <span>
                YouTube Shorts (9:16)
                {edition.shortsYoutubeUpload && (
                  <span className="ml-2 text-xs text-emerald-400">Uploaded</span>
                )}
              </span>
              <input
                type="checkbox"
                checked={uploadShorts}
                disabled={!edition.shortsVideoUrl || isUploading}
                onChange={(e) => {
                  onClearError?.();
                  setUploadShorts(e.target.checked);
                }}
                className="h-4 w-4 accent-amber-500"
              />
            </label>
          </div>

          {uploadLandscape && (
            <div>
              <label htmlFor="yt-video-title" className="block text-xs font-medium text-slate-300">
                Landscape Video Title (16:9)
              </label>
              <input
                id="yt-video-title"
                type="text"
                maxLength={100}
                value={landscapeTitle}
                disabled={isUploading}
                onChange={(e) => setLandscapeTitle(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-700 bg-[#0b0f17] px-3 py-2 text-sm text-slate-100 focus:border-amber-500 focus:outline-none disabled:opacity-60"
              />
            </div>
          )}

          {uploadShorts && (
            <div>
              <label htmlFor="yt-shorts-title" className="block text-xs font-medium text-slate-300">
                Shorts Video Title (9:16)
              </label>
              <input
                id="yt-shorts-title"
                type="text"
                maxLength={100}
                value={shortsTitle}
                disabled={isUploading}
                onChange={(e) => setShortsTitle(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-700 bg-[#0b0f17] px-3 py-2 text-sm text-slate-100 focus:border-amber-500 focus:outline-none disabled:opacity-60"
              />
            </div>
          )}

          <div>
            <label htmlFor="yt-video-privacy" className="block text-xs font-medium text-slate-300">
              Visibility
            </label>
            <select
              id="yt-video-privacy"
              value={privacyStatus}
              disabled={isUploading}
              onChange={(e) => setPrivacyStatus(e.target.value as PrivacyStatus)}
              className="mt-1.5 w-full rounded-lg border border-slate-700 bg-[#0b0f17] px-3 py-2 text-sm text-slate-100 focus:border-amber-500 focus:outline-none disabled:opacity-60"
            >
              <option value="private">Private (Only visible to you)</option>
              <option value="unlisted">Unlisted (Anyone with link)</option>
              <option value="public">Public (Published to subscribers)</option>
            </select>
          </div>

          <div>
            <label htmlFor="yt-video-desc" className="block text-xs font-medium text-slate-300">
              Description
            </label>
            <textarea
              id="yt-video-desc"
              rows={5}
              value={description}
              disabled={isUploading}
              onChange={(e) => setDescription(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-700 bg-[#0b0f17] px-3 py-2 text-sm text-slate-100 focus:border-amber-500 focus:outline-none disabled:opacity-60"
            />
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#0b0f17] px-3.5 py-2.5 text-xs leading-relaxed text-slate-300">
            <span className="font-semibold text-amber-400">AI Disclosure Enabled:</span>{' '}
            Uploads automatically set YouTube&apos;s{' '}
            <span className="font-medium text-slate-100">Altered or synthetic content</span>{' '}
            flag (<code className="text-[11px] text-slate-300">containsSyntheticMedia</code>) and include the AI disclosure notice in the description.
          </div>

          {uploadStatusText && (
            <div className="flex items-center gap-2 rounded-lg border border-amber-700/50 bg-amber-950/30 px-3.5 py-2.5 text-xs font-medium text-amber-200">
              <Loader2 className="h-4 w-4 animate-spin text-amber-400 shrink-0" />
              <span>{uploadStatusText}</span>
            </div>
          )}

          {uploadError && !isUploading && (
            <div className="space-y-2.5 rounded-lg border border-red-800/70 bg-red-950/40 px-3.5 py-3 text-xs leading-relaxed text-red-200">
              <p>{uploadError}</p>
              <div className="flex flex-wrap items-center gap-2">
                {needsApiEnable && (
                  <a
                    href={YT_API_CONSOLE_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-amber-400"
                  >
                    <span>Enable API in Cloud Console</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
                {isAuthRelatedError && onReconnectGoogle && (
                  <button
                    type="button"
                    onClick={onReconnectGoogle}
                    disabled={isReconnecting}
                    className="inline-flex items-center gap-1.5 rounded-md border border-red-700/70 bg-red-900/40 px-3 py-1.5 text-xs font-medium text-red-100 transition-colors hover:bg-red-900/70 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${isReconnecting ? 'animate-spin' : ''}`} />
                    <span>{isReconnecting ? 'Reconnecting...' : 'Reconnect Google Account'}</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="mt-6 flex items-center justify-end gap-3 border-t border-slate-800 pt-4">
          <button
            type="button"
            onClick={onCancel}
            disabled={isUploading}
            className="rounded-lg border border-slate-700 px-4 py-2 text-sm font-medium text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40 whitespace-nowrap shrink-0"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isUploading || (!uploadLandscape && !uploadShorts)}
            onClick={() => {
              onClearError?.();
              onConfirm({
                landscapeTitle: landscapeTitle.trim() || edition.headline,
                shortsTitle:
                  shortsTitle.trim() || `${edition.headline.slice(0, 88)} #Shorts`,
                description,
                privacyStatus,
                uploadLandscape,
                uploadShorts,
              });
            }}
            className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {isUploading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Upload className="h-4 w-4" />
            )}
            <span>
              {isUploading
                ? 'Uploading...'
                : uploadLandscape && uploadShorts
                  ? 'Confirm & Upload Both'
                  : 'Confirm Upload'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
