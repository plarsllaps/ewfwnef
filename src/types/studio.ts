export type VoiceName = 'Kore' | 'Charon' | 'Puck' | 'Fenrir' | 'Zephyr';

export type VoiceMode = 'kokoro' | 'gemini' | 'browser';

export type VideoFormat = 'landscape' | 'shorts';

export type BackdropTheme = 'studio' | 'silicon' | 'holiday';

export type PrivacyStatus = 'private' | 'unlisted' | 'public';

export type EditionSlot = 'morning' | 'evening';

export interface NearestHoliday {
  name: string;
  dateISO: string;
  daysAway: number;
  summary: string;
}

export interface TechStory {
  title: string;
  category: string;
  summary: string;
  impact: string;
  narration?: string;
  sourceTitle: string;
  sourceUrl: string;
}

export interface BroadcastSegmentTiming {
  kind: 'intro' | 'story' | 'outro';
  storyIndex?: number;
  label: string;
  startSec: number;
  endSec: number;
}

export interface GroundingSource {
  title: string;
  uri: string;
}

export interface YouTubeUploadRecord {
  videoId: string;
  url: string;
  privacyStatus: PrivacyStatus;
  uploadedAt: string;
  channelTitle?: string;
}

export interface DailyEdition {
  id: string;
  dateISO: string;
  editionSlot?: EditionSlot;
  dayLabel: string;
  nearestHoliday: NearestHoliday;
  holidayTieIn: string;
  headline: string;
  youtubeDescription: string;
  tags: string[];
  stories: TechStory[];
  narrationScript: string;
  segments?: BroadcastSegmentTiming[];
  groundingSources: GroundingSource[];
  audioUrl: string | null;
  audioDurationSec: number;
  ttsWarning?: string | null;
  videoUrl: string | null;
  shortsVideoUrl?: string | null;
  backdropTheme: BackdropTheme;
  voiceName: VoiceName;
  voiceMode?: VoiceMode;
  youtubeUpload: YouTubeUploadRecord | null;
  shortsYoutubeUpload?: YouTubeUploadRecord | null;
  createdAt: string;
  triggerSource: 'manual' | 'scheduled' | 'initial';
}

export interface ScheduleConfig {
  enabled: boolean;
  dailyTimeLocal: string;
  eveningEnabled: boolean;
  eveningTimeLocal: string;
  timezone: string;
  autoRenderVideo: boolean;
  autoUploadToYouTube: boolean;
  defaultPrivacy: PrivacyStatus;
  voiceMode: VoiceMode;
  voiceName: VoiceName;
  backdropTheme: BackdropTheme;
}

export interface StudioState {
  scheduleConfig: ScheduleConfig;
  editions: DailyEdition[];
  lastScheduledRunDate: string | null;
  lastScheduledMorningDate?: string | null;
  lastScheduledEveningDate?: string | null;
  lastError: string | null;
}

export interface PersistentYouTubeChannel {
  id: string;
  title: string;
  thumbnailUrl: string;
  subscriberCount: string;
  videoCount: string;
}

export interface PersistentYouTubeStatus {
  oauthConfigured: boolean;
  connected: boolean;
  channel: PersistentYouTubeChannel | null;
  connectedAt: string | null;
  callbackUrl: string;
  lastRefreshError: string | null;
}

