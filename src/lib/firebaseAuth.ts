import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import type { PrivacyStatus, VideoFormat, YouTubeUploadRecord } from '../types/studio';

const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
const auth = getAuth(app);

const provider = new GoogleAuthProvider();
provider.addScope('https://www.googleapis.com/auth/youtube.upload');
provider.addScope('https://www.googleapis.com/auth/youtube.readonly');

let isSigningIn = false;
let cachedAccessToken: string | null = null;

export interface YouTubeChannelInfo {
  id: string;
  title: string;
  thumbnailUrl: string;
  subscriberCount: string;
  videoCount: string;
}

interface GoogleErrorPayload {
  error?: {
    message?: string;
    errors?: Array<{ reason?: string; message?: string }>;
  };
}

export function formatYouTubeClientError(status: number, payload: GoogleErrorPayload): string {
  const reason = payload.error?.errors?.[0]?.reason || '';
  const rawMsg = payload.error?.message || payload.error?.errors?.[0]?.message || '';
  const lower = `${reason} ${rawMsg}`.toLowerCase();

  if (
    status === 401 ||
    lower.includes('invalid authentication credentials') ||
    lower.includes('invalid credentials')
  ) {
    return 'Your Google authorization token expired or is invalid. Click Reconnect Google Account and try again.';
  }
  if (
    lower.includes('insufficientpermissions') ||
    lower.includes('insufficient authentication scopes')
  ) {
    return 'YouTube permission was not granted. Sign out and sign back in with Google, checking the YouTube permissions.';
  }
  if (
    lower.includes('accessnotconfigured') ||
    lower.includes('has not been used in project') ||
    lower.includes('it is disabled')
  ) {
    return 'YouTube Data API v3 is not enabled yet in Google Cloud project 109787854293. Enable YouTube Data API v3 in Google Cloud Console, then retry.';
  }
  if (lower.includes('youtubesignuprequired') || lower.includes('channelnotfound')) {
    return 'This Google account does not have a YouTube channel yet. Create a channel at youtube.com first, then retry.';
  }
  if (lower.includes('uploadlimitexceeded') || lower.includes('quotaexceeded')) {
    return 'YouTube channel upload limit or daily API quota was reached. Please try again later.';
  }
  return rawMsg || `YouTube API request failed (HTTP ${status}).`;
}

export function initAuth(
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
) {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        onAuthSuccess?.(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        onAuthFailure?.();
      }
    } else {
      cachedAccessToken = null;
      onAuthFailure?.();
    }
  });
}

export async function googleSignIn(forceConsent = false): Promise<{
  user: User;
  accessToken: string;
}> {
  isSigningIn = true;
  try {
    provider.setCustomParameters(
      forceConsent
        ? { prompt: 'consent select_account', include_granted_scopes: 'true' }
        : { prompt: 'select_account', include_granted_scopes: 'true' }
    );
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Could not obtain YouTube authorization token from Google sign-in.');
    }
    cachedAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedAccessToken };
  } finally {
    isSigningIn = false;
  }
}

export function getAccessToken(): string | null {
  return cachedAccessToken;
}

export async function logoutGoogle(): Promise<void> {
  await auth.signOut();
  cachedAccessToken = null;
}

export async function fetchConnectedChannel(
  token: string
): Promise<YouTubeChannelInfo | null> {
  const res = await fetch(
    'https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true',
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );
  const data = (await res.json().catch(() => ({}))) as GoogleErrorPayload & {
    items?: Array<{
      id: string;
      snippet?: { title?: string; thumbnails?: { default?: { url?: string } } };
      statistics?: { subscriberCount?: string; videoCount?: string };
    }>;
  };

  if (!res.ok) {
    throw new Error(formatYouTubeClientError(res.status, data));
  }

  const channel = data.items?.[0];
  if (!channel) {
    return null;
  }

  return {
    id: channel.id,
    title: channel.snippet?.title || 'YouTube Channel',
    thumbnailUrl: channel.snippet?.thumbnails?.default?.url || '',
    subscriberCount: channel.statistics?.subscriberCount || '0',
    videoCount: channel.statistics?.videoCount || '0',
  };
}

const AI_DISCLOSURE_LINE =
  'AI Disclosure: This automated daily tech briefing uses AI-assisted news summarization, synthetic voice narration, and AI-generated studio visuals based on the cited news sources.';

export function withAiDisclosure(description: string): string {
  const trimmed = description.trim();
  if (/ai disclosure:/i.test(trimmed)) {
    return trimmed;
  }
  return trimmed ? `${trimmed}\n\n${AI_DISCLOSURE_LINE}` : AI_DISCLOSURE_LINE;
}

export async function uploadVideoDirectToYouTube(params: {
  token: string;
  videoUrl: string;
  format: VideoFormat;
  title: string;
  description: string;
  tags: string[];
  privacyStatus: PrivacyStatus;
  channelTitle?: string;
}): Promise<YouTubeUploadRecord> {
  const { token, videoUrl, format, privacyStatus, channelTitle } = params;

  const videoRes = await fetch(videoUrl);
  if (!videoRes.ok) {
    throw new Error(
      `The rendered ${format} video file is missing on the server. Click Render Both (16:9 + Shorts) and try uploading again.`
    );
  }
  const videoBlob = await videoRes.blob();

  let title = params.title.replace(/[<>]/g, '').trim();
  if (format === 'shorts' && !title.toLowerCase().includes('#shorts')) {
    title = `${title.slice(0, 91)} #Shorts`;
  }
  title = title.slice(0, 100) || 'Daybreak Tech Daily Briefing';

  let description = withAiDisclosure(params.description.replace(/[<>]/g, '').trim());
  if (format === 'shorts' && !description.toLowerCase().includes('#shorts')) {
    description = `${description}\n\n#Shorts`;
  }
  description = description.slice(0, 4800);

  const cleanTags = params.tags
    .map((t) => String(t).replace(/[<>]/g, '').trim())
    .filter((t) => t.length > 0 && t.length <= 40)
    .slice(0, 12);
  const tags =
    format === 'shorts' && !cleanTags.some((t) => t.toLowerCase() === 'shorts')
      ? [...cleanTags, 'Shorts']
      : cleanTags;

  const metadata = {
    snippet: {
      title,
      description,
      tags,
      categoryId: '28', // Science & Technology
    },
    status: {
      privacyStatus,
      selfDeclaredMadeForKids: false,
      containsSyntheticMedia: true,
    },
  };

  let uploadedId: string | undefined;

  // Attempt 1: Resumable upload directly to YouTube Upload API
  const initRes = await fetch(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(videoBlob.size),
        'X-Upload-Content-Type': 'video/webm',
      },
      body: JSON.stringify(metadata),
    }
  );

  if (!initRes.ok) {
    const errPayload = (await initRes.json().catch(() => ({}))) as GoogleErrorPayload;
    throw new Error(formatYouTubeClientError(initRes.status, errPayload));
  }

  const uploadLocation = initRes.headers.get('location');
  if (uploadLocation) {
    const putRes = await fetch(uploadLocation, {
      method: 'PUT',
      headers: {
        'Content-Type': 'video/webm',
      },
      body: videoBlob,
    });
    const putData = (await putRes.json().catch(() => ({}))) as GoogleErrorPayload & {
      id?: string;
    };
    if (!putRes.ok || !putData.id) {
      throw new Error(formatYouTubeClientError(putRes.status || 502, putData));
    }
    uploadedId = putData.id;
  } else {
    // Fallback if browser CORS hides Location header: multipart/related upload
    const boundary = `daybreak_yt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const multipartBody = new Blob(
      [
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(
          metadata
        )}\r\n`,
        `--${boundary}\r\nContent-Type: video/webm\r\n\r\n`,
        videoBlob,
        `\r\n--${boundary}--\r\n`,
      ],
      { type: `multipart/related; boundary=${boundary}` }
    );

    const multiRes = await fetch(
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=multipart&part=snippet,status',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body: multipartBody,
      }
    );
    const multiData = (await multiRes.json().catch(() => ({}))) as GoogleErrorPayload & {
      id?: string;
    };
    if (!multiRes.ok || !multiData.id) {
      throw new Error(formatYouTubeClientError(multiRes.status || 502, multiData));
    }
    uploadedId = multiData.id;
  }

  return {
    videoId: uploadedId,
    url:
      format === 'shorts'
        ? `https://www.youtube.com/shorts/${uploadedId}`
        : `https://www.youtube.com/watch?v=${uploadedId}`,
    privacyStatus,
    uploadedAt: new Date().toISOString(),
    channelTitle,
  };
}
