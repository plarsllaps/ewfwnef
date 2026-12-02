import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  DailyEdition,
  PersistentYouTubeChannel,
  PrivacyStatus,
  VideoFormat,
  YouTubeUploadRecord,
} from '../src/types/studio.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const OAUTH_STORE_FILE = path.resolve(DATA_DIR, 'youtube-oauth.json');

const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
];

const AI_DISCLOSURE_LINE =
  'AI Disclosure: This automated daily tech briefing uses AI-assisted news summarization, synthetic voice narration, and AI-generated studio visuals based on the cited news sources.';

interface EncryptedOAuthStore {
  iv: string;
  authTag: string;
  ciphertext: string;
  channel: PersistentYouTubeChannel | null;
  connectedAt: string;
  updatedAt: string;
  lastRefreshError?: string | null;
}

interface CachedAccessToken {
  accessToken: string;
  expiresAtMs: number;
}

const ephemeralFallbackKey = crypto.randomBytes(32);
let cachedServerAccessToken: CachedAccessToken | null = null;

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function getGoogleOAuthCredentials(): {
  clientId: string;
  clientSecret: string;
} | null {
  const clientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

export function getAppBaseUrl(): string {
  const raw = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (raw && /^https?:\/\//i.test(raw)) {
    return raw;
  }
  const port = Number(process.env.PORT) || 3000;
  return `http://localhost:${port}`;
}

export function getOAuthCallbackUrl(): string {
  return `${getAppBaseUrl()}/api/youtube/oauth/callback`;
}

export function getCronEndpointUrl(): string {
  return `${getAppBaseUrl()}/api/cron/daily`;
}

export function isCronConfigured(): boolean {
  return Boolean((process.env.CRON_SECRET || '').trim());
}

export function verifyCronSecretHeader(provided: string | undefined): boolean {
  const expected = (process.env.CRON_SECRET || '').trim();
  if (!expected || !provided) return false;
  const trimmed = provided.trim();
  const a = Buffer.from(expected, 'utf-8');
  const b = Buffer.from(trimmed, 'utf-8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function getEncryptionKey(): Buffer {
  const raw = (
    process.env.TOKEN_ENCRYPTION_KEY ||
    process.env.GOOGLE_CLIENT_SECRET ||
    ''
  ).trim();
  if (!raw) {
    throw new Error(
      'TOKEN_ENCRYPTION_KEY or GOOGLE_CLIENT_SECRET must be set to encrypt refresh tokens.'
    );
  }
  return crypto.createHash('sha256').update(raw, 'utf-8').digest();
}

function getStateSigningKey(): Buffer {
  const raw = (
    process.env.TOKEN_ENCRYPTION_KEY ||
    process.env.GOOGLE_CLIENT_SECRET ||
    ''
  ).trim();
  if (!raw) return ephemeralFallbackKey;
  return crypto.createHash('sha256').update(`state:${raw}`, 'utf-8').digest();
}

export function createSignedOAuthState(): string {
  const payload = JSON.stringify({
    nonce: crypto.randomBytes(16).toString('hex'),
    exp: Date.now() + 10 * 60 * 1000,
  });
  const encoded = Buffer.from(payload, 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getStateSigningKey())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySignedOAuthState(stateParam: string): boolean {
  const parts = stateParam.split('.');
  if (parts.length !== 2) return false;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return false;

  const expectedSig = crypto
    .createHmac('sha256', getStateSigningKey())
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf-8');
  const expectedBuf = Buffer.from(expectedSig, 'utf-8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as {
      exp?: number;
    };
    return typeof parsed.exp === 'number' && Date.now() < parsed.exp;
  } catch {
    return false;
  }
}

function readEncryptedStore(): EncryptedOAuthStore | null {
  ensureDataDir();
  if (!fs.existsSync(OAUTH_STORE_FILE)) return null;
  try {
    const raw = fs.readFileSync(OAUTH_STORE_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as EncryptedOAuthStore;
    if (!parsed.iv || !parsed.authTag || !parsed.ciphertext) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeEncryptedStore(store: EncryptedOAuthStore): void {
  ensureDataDir();
  const tmpPath = path.resolve(
    DATA_DIR,
    `youtube-oauth.${process.pid}.${Date.now()}.tmp.json`
  );
  fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), {
    encoding: 'utf-8',
    mode: 0o600,
  });
  fs.renameSync(tmpPath, OAUTH_STORE_FILE);
  try {
    fs.chmodSync(OAUTH_STORE_FILE, 0o600);
  } catch {
    // Ignore chmod issues on restricted filesystems
  }
}

function encryptRefreshToken(refreshToken: string): {
  iv: string;
  authTag: string;
  ciphertext: string;
} {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(refreshToken, 'utf-8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  };
}

function decryptRefreshToken(store: EncryptedOAuthStore): string {
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(store.iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(store.authTag, 'base64'));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(store.ciphertext, 'base64')),
    decipher.final(),
  ]);
  return plain.toString('utf-8');
}

export function getStoredOAuthMeta(): {
  connected: boolean;
  channel: PersistentYouTubeChannel | null;
  connectedAt: string | null;
  lastRefreshError: string | null;
} {
  const store = readEncryptedStore();
  if (!store) {
    return {
      connected: false,
      channel: null,
      connectedAt: null,
      lastRefreshError: null,
    };
  }
  return {
    connected: true,
    channel: store.channel,
    connectedAt: store.connectedAt,
    lastRefreshError: store.lastRefreshError ?? null,
  };
}

export function clearStoredRefreshToken(): void {
  cachedServerAccessToken = null;
  if (fs.existsSync(OAUTH_STORE_FILE)) {
    fs.unlinkSync(OAUTH_STORE_FILE);
  }
}

export function buildGoogleOfflineAuthUrl(): string {
  const creds = getGoogleOAuthCredentials();
  if (!creds) {
    throw new Error(
      'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured on the server.'
    );
  }
  const params = new URLSearchParams({
    client_id: creds.clientId,
    redirect_uri: getOAuthCallbackUrl(),
    response_type: 'code',
    access_type: 'offline',
    prompt: 'consent select_account',
    include_granted_scopes: 'true',
    scope: YOUTUBE_SCOPES.join(' '),
    state: createSignedOAuthState(),
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export async function fetchYouTubeChannelWithToken(
  accessToken: string
): Promise<PersistentYouTubeChannel | null> {
  const res = await fetch(
    'https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true',
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  const data = (await res.json().catch(() => ({}))) as {
    items?: Array<{
      id: string;
      snippet?: { title?: string; thumbnails?: { default?: { url?: string } } };
      statistics?: { subscriberCount?: string; videoCount?: string };
    }>;
    error?: { message?: string; errors?: Array<{ reason?: string; message?: string }> };
  };

  if (!res.ok) {
    throw new Error(formatGoogleYouTubeError(res.status, data));
  }

  const ch = data.items?.[0];
  if (!ch) return null;
  return {
    id: ch.id,
    title: ch.snippet?.title || 'YouTube Channel',
    thumbnailUrl: ch.snippet?.thumbnails?.default?.url || '',
    subscriberCount: ch.statistics?.subscriberCount || '0',
    videoCount: ch.statistics?.videoCount || '0',
  };
}

export async function exchangeCodeAndSaveRefreshToken(
  code: string
): Promise<PersistentYouTubeChannel | null> {
  const creds = getGoogleOAuthCredentials();
  if (!creds) {
    throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured.');
  }

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      redirect_uri: getOAuthCallbackUrl(),
      grant_type: 'authorization_code',
    }),
  });

  const tokenData = (await tokenRes.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };

  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(
      tokenData.error_description ||
        tokenData.error ||
        `OAuth token exchange failed (HTTP ${tokenRes.status}).`
    );
  }

  let refreshToken = tokenData.refresh_token;
  const existing = readEncryptedStore();
  if (!refreshToken && existing) {
    try {
      refreshToken = decryptRefreshToken(existing);
    } catch {
      refreshToken = undefined;
    }
  }

  if (!refreshToken) {
    throw new Error(
      'Google did not return an offline refresh token. Remove this app in Google Account permissions and reconnect with consent.'
    );
  }

  const channel = await fetchYouTubeChannelWithToken(tokenData.access_token).catch(
    () => existing?.channel ?? null
  );
  const encrypted = encryptRefreshToken(refreshToken);
  const now = new Date().toISOString();

  writeEncryptedStore({
    ...encrypted,
    channel,
    connectedAt: existing?.connectedAt || now,
    updatedAt: now,
    lastRefreshError: null,
  });

  cachedServerAccessToken = {
    accessToken: tokenData.access_token,
    expiresAtMs: Date.now() + (Number(tokenData.expires_in) || 3600) * 1000,
  };

  return channel;
}

export async function getFreshServerAccessToken(
  forceRefresh = false
): Promise<string> {
  if (
    !forceRefresh &&
    cachedServerAccessToken &&
    Date.now() < cachedServerAccessToken.expiresAtMs - 60_000
  ) {
    return cachedServerAccessToken.accessToken;
  }

  const creds = getGoogleOAuthCredentials();
  if (!creds) {
    throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured.');
  }

  const store = readEncryptedStore();
  if (!store) {
    throw new Error(
      'No persistent YouTube refresh token is stored. Enable Persistent Offline Access first.'
    );
  }

  let refreshToken: string;
  try {
    refreshToken = decryptRefreshToken(store);
  } catch {
    throw new Error(
      'Stored refresh token could not be decrypted. Reconnect Persistent Offline Access.'
    );
  }

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });

  const tokenData = (await tokenRes.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };

  if (!tokenRes.ok || !tokenData.access_token) {
    const errMsg =
      tokenData.error === 'invalid_grant'
        ? 'Your stored YouTube refresh token expired or was revoked. Reconnect Persistent Offline Access.'
        : tokenData.error_description ||
          tokenData.error ||
          `Failed to refresh YouTube access token (HTTP ${tokenRes.status}).`;

    writeEncryptedStore({
      ...store,
      updatedAt: new Date().toISOString(),
      lastRefreshError: errMsg,
    });
    cachedServerAccessToken = null;
    throw new Error(errMsg);
  }

  if (store.lastRefreshError) {
    writeEncryptedStore({
      ...store,
      updatedAt: new Date().toISOString(),
      lastRefreshError: null,
    });
  }

  cachedServerAccessToken = {
    accessToken: tokenData.access_token,
    expiresAtMs: Date.now() + (Number(tokenData.expires_in) || 3600) * 1000,
  };
  return tokenData.access_token;
}

export async function refreshStoredChannelInfo(): Promise<PersistentYouTubeChannel | null> {
  const token = await getFreshServerAccessToken(true);
  const channel = await fetchYouTubeChannelWithToken(token);
  const store = readEncryptedStore();
  if (store) {
    writeEncryptedStore({
      ...store,
      channel,
      updatedAt: new Date().toISOString(),
      lastRefreshError: null,
    });
  }
  return channel;
}

export function formatGoogleYouTubeError(
  status: number,
  payload: { error?: { message?: string; errors?: Array<{ reason?: string; message?: string }> } }
): string {
  const reason = payload.error?.errors?.[0]?.reason || '';
  const rawMsg = payload.error?.message || payload.error?.errors?.[0]?.message || '';
  const lower = `${reason} ${rawMsg}`.toLowerCase();

  if (
    status === 401 ||
    lower.includes('invalid authentication credentials') ||
    lower.includes('invalid credentials')
  ) {
    return 'Google authorization token expired or is invalid. Reconnect your Google account and retry.';
  }
  if (
    lower.includes('insufficientpermissions') ||
    lower.includes('insufficient authentication scopes')
  ) {
    return 'YouTube upload permission was not granted. Reconnect and approve both YouTube permissions.';
  }
  if (
    lower.includes('accessnotconfigured') ||
    lower.includes('has not been used in project') ||
    lower.includes('it is disabled')
  ) {
    return 'YouTube Data API v3 is disabled in Google Cloud project 109787854293. Enable it in Cloud Console and retry.';
  }
  if (lower.includes('youtubesignuprequired') || lower.includes('channelnotfound')) {
    return 'This Google account does not have a YouTube channel yet.';
  }
  if (lower.includes('uploadlimitexceeded') || lower.includes('quotaexceeded')) {
    return 'YouTube channel upload limit or daily API quota was reached.';
  }
  return rawMsg || `YouTube API request failed (HTTP ${status}).`;
}

export function appendAiDisclosure(description: string): string {
  const trimmed = description.trim();
  if (/ai disclosure:/i.test(trimmed)) return trimmed;
  return trimmed ? `${trimmed}\n\n${AI_DISCLOSURE_LINE}` : AI_DISCLOSURE_LINE;
}

export async function uploadEditionFileWithPersistentOAuth(params: {
  edition: DailyEdition;
  videoFilePath: string;
  format: VideoFormat;
  privacyStatus: PrivacyStatus;
  titleOverride?: string;
  descriptionOverride?: string;
}): Promise<YouTubeUploadRecord> {
  const { edition, videoFilePath, format, privacyStatus } = params;
  const videoBuffer = fs.readFileSync(videoFilePath);
  const accessToken = await getFreshServerAccessToken();
  const meta = getStoredOAuthMeta();

  let title = (params.titleOverride || edition.headline).replace(/[<>]/g, '').trim();
  if (format === 'shorts' && !title.toLowerCase().includes('#shorts')) {
    title = `${title.slice(0, 91)} #Shorts`;
  }
  title = title.slice(0, 100) || `Daybreak Tech ${edition.dateISO}`;

  let description = appendAiDisclosure(
    (params.descriptionOverride || edition.youtubeDescription).replace(/[<>]/g, '').trim()
  );
  if (format === 'shorts' && !description.toLowerCase().includes('#shorts')) {
    description = `${description}\n\n#Shorts`;
  }
  description = description.slice(0, 4800);

  const tags = edition.tags
    .map((t) => String(t).replace(/[<>]/g, '').trim())
    .filter((t) => t.length > 0 && t.length <= 40)
    .slice(0, 12);
  if (format === 'shorts' && !tags.some((t) => t.toLowerCase() === 'shorts')) {
    tags.push('Shorts');
  }

  const initRes = await fetch(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(videoBuffer.length),
        'X-Upload-Content-Type': 'video/webm',
      },
      body: JSON.stringify({
        snippet: {
          title,
          description,
          tags,
          categoryId: '28',
        },
        status: {
          privacyStatus,
          selfDeclaredMadeForKids: false,
          containsSyntheticMedia: true,
        },
      }),
    }
  );

  if (!initRes.ok) {
    const errPayload = (await initRes.json().catch(() => ({}))) as {
      error?: { message?: string; errors?: Array<{ reason?: string; message?: string }> };
    };
    throw new Error(formatGoogleYouTubeError(initRes.status, errPayload));
  }

  const uploadLocation = initRes.headers.get('location');
  if (!uploadLocation) {
    throw new Error('YouTube did not return a resumable upload location.');
  }

  const putRes = await fetch(uploadLocation, {
    method: 'PUT',
    headers: {
      'Content-Type': 'video/webm',
      'Content-Length': String(videoBuffer.length),
    },
    body: new Uint8Array(videoBuffer),
  });

  const putData = (await putRes.json().catch(() => ({}))) as {
    id?: string;
    error?: { message?: string; errors?: Array<{ reason?: string; message?: string }> };
  };

  if (!putRes.ok || !putData.id) {
    throw new Error(formatGoogleYouTubeError(putRes.status || 502, putData));
  }

  return {
    videoId: putData.id,
    url:
      format === 'shorts'
        ? `https://www.youtube.com/shorts/${putData.id}`
        : `https://www.youtube.com/watch?v=${putData.id}`,
    privacyStatus,
    uploadedAt: new Date().toISOString(),
    channelTitle: meta.channel?.title,
  };
}
