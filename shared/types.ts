/**
 * Shared domain contracts across FrameCut client and server layers.
 * Strictly enforces the 5-minute (300s) maximum clip boundary.
 */

export const MAX_CLIP_DURATION_SECONDS = 300;
export const MIN_CLIP_DURATION_SECONDS = 5;

export type ClipAspectRatio = '9:16' | '1:1' | '16:9';

export type SocialPlatform =
  | 'youtube_shorts'
  | 'tiktok'
  | 'instagram_reels'
  | 'linkedin'
  | 'x';

export type SourceType = 'upload' | 'youtube' | 'direct_url' | 'transcript';

export type PipelineStage =
  | 'queued'
  | 'ingesting'
  | 'analyzing'
  | 'rendering'
  | 'paused'
  | 'stopped'
  | 'ready'
  | 'error';

export type CompletedPipelineStage = 'queued' | 'ingesting' | 'analyzing' | 'rendering';

export type ClipTone =
  | 'punchy'
  | 'educational'
  | 'executive'
  | 'storytelling'
  | 'conversational'
  | 'investigative'
  | 'inspirational'
  | 'contrarian';

export const ALL_CLIP_TONES: ClipTone[] = [
  'punchy',
  'educational',
  'executive',
  'storytelling',
  'conversational',
  'investigative',
  'inspirational',
  'contrarian',
];

export type GeminiModelId = 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite';

export type GeminiThinkingLevel = 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH' | 'XHIGH';

export interface GeminiModelOption {
  id: GeminiModelId;
  label: string;
  summary: string;
  supportedThinkingLevels: GeminiThinkingLevel[];
  defaultThinkingLevel: GeminiThinkingLevel;
}

export const DEFAULT_GEMINI_MODEL: GeminiModelId = 'gemini-4-hydrogen';
export const DEFAULT_GEMINI_THINKING_LEVEL: GeminiThinkingLevel = 'MEDIUM';

export const GEMINI_MODEL_OPTIONS: GeminiModelOption[] = [
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Flash',
    summary: 'Balanced speed & editorial precision',
    supportedThinkingLevels: ['LOW', 'MEDIUM', 'HIGH', 'XHIGH'],
    defaultThinkingLevel: 'MEDIUM',
  },
  {
    id: 'gemini-3.1-flash-lite',
    label: 'Gemini 3.1 Flash Lite',
    summary: 'Fastest turnaround & lowest token use',
    supportedThinkingLevels: ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'],
    defaultThinkingLevel: 'MEDIUM',
  },
];

export function resolveCompatibleThinkingLevel(
  model: GeminiModelId,
  requested?: GeminiThinkingLevel
): GeminiThinkingLevel {
  const option =
    GEMINI_MODEL_OPTIONS.find((m) => m.id === model) || GEMINI_MODEL_OPTIONS[0];
  if (!requested) return option.defaultThinkingLevel;
  if (option.supportedThinkingLevels.includes(requested)) return requested;
  if (requested === 'XHIGH') return 'HIGH';
  if (requested === 'MINIMAL') return 'LOW';
  return option.defaultThinkingLevel;
}

export interface ClipPreferences {
  /** 'auto' lets the producer AI decide optimal segment count; numeric sets target count */
  clipCountMode: 'auto' | 'custom';
  targetClipCount: number;
  /** Optional user-selected cap <= 300 seconds; undefined lets FrameCut auto-adapt */
  maxClipDurationSec?: number;
  /** Optional user-selected framing; undefined lets FrameCut adapt to source/platform */
  aspectRatio?: ClipAspectRatio;
  /** User-selected target networks; empty array means auto-adapt across networks */
  targetPlatforms: SocialPlatform[];
  /** Primary tone kept for backwards compatibility with older saved projects */
  tone?: ClipTone;
  /** Multi-select editorial tones blended across clip hooks, titles, and captions */
  tones?: ClipTone[];
  /** Optional creative brief or topic focus from the user */
  focusPrompt: string;
  /** Selected Gemini model for generation */
  geminiModel?: GeminiModelId;
  /** Selected reasoning effort / thinking level */
  thinkingLevel?: GeminiThinkingLevel;
}

export interface IngestDraft {
  mode: 'upload' | 'url' | 'transcript';
  videoUrl: string;
  titleOverride: string;
  transcriptText: string;
  preferences: ClipPreferences;
  fileName?: string;
}

export interface TranscriptLine {
  startSec: number;
  endSec: number;
  text: string;
}

export interface SocialCopy {
  platform: SocialPlatform;
  caption: string;
  hashtags: string[];
}

export type ClipSentimentTone =
  | 'positive'
  | 'passionate'
  | 'urgent'
  | 'tense'
  | 'reflective';

export type ClipSentimentMetric = 'emotionalIntensity' | 'engagementProbability';

export interface ClipSentimentMoment {
  id: string;
  startSec: number;
  endSec: number;
  label: string;
  sentiment: ClipSentimentTone;
  /** 0-100 emotional intensity score */
  emotionalIntensity: number;
  /** 0-100 audience engagement / retention probability */
  engagementProbability: number;
  rationale: string;
}

export interface ClipSentimentAnalysis {
  overallTone: string;
  peakIntensityScore: number;
  peakEngagementScore: number;
  moments: ClipSentimentMoment[];
  analyzedAt: string;
}

export interface VideoClip {
  id: string;
  projectId: string;
  index: number;
  /** Auto-generated content-aware title */
  title: string;
  /** Opening 3-second verbal or visual hook */
  hook: string;
  /** Brief editorial summary of why this segment drives engagement */
  summary: string;
  /** Key topic tags (rendered unboxed in UI) */
  topics: string[];
  startSec: number;
  endSec: number;
  /** Guaranteed <= 300 seconds */
  durationSec: number;
  aspectRatio: ClipAspectRatio;
  recommendedPlatform: SocialPlatform;
  /** Engagement rationale from producer AI */
  engagementReason: string;
  /** Render state for physical MP4 extraction */
  renderStatus: 'rendered' | 'segment_only' | 'rendering' | 'error';
  fileName?: string;
  fileSizeBytes?: number;
  /** Cached high-quality MP4 with embedded mov_text SRT subtitles */
  hqSubtitledFileName?: string;
  hqSubtitledSizeBytes?: number;
  thumbnailFileName?: string;
  transcript: TranscriptLine[];
  socialCopy: Record<SocialPlatform, SocialCopy>;
  sentimentAnalysis?: ClipSentimentAnalysis;
  /** Google Drive synced asset links */
  driveMp4FileId?: string;
  driveMp4Url?: string;
  driveSrtFileId?: string;
  driveSrtUrl?: string;
  driveSyncedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface VideoMetadata {
  durationSec: number;
  width?: number;
  height?: number;
  fps?: number;
  hasAudio?: boolean;
  mimeType?: string;
  youtubeVideoId?: string;
  authorName?: string;
  thumbnailUrl?: string;
}

export interface PipelineProgressMeta {
  startedAt: string;
  stageStartedAt: string;
  estimatedRemainingSec?: number;
  discoveredClipTitles?: string[];
  renderedClipsCount?: number;
  totalClipsCount?: number;
}

export interface GenerationUsageStats {
  model: string;
  thinkingLevel: GeminiThinkingLevel;
  apiCalls: number;
  clipsGenerated: number;
  durationMs: number;
  promptTokens: number;
  thinkingTokens: number;
  outputTokens: number;
  totalTokens: number;
  avgTokensPerClip: number;
  avgDurationMsPerClip: number;
  recordedAt: string;
}

export interface VideoProject {
  id: string;
  title: string;
  sourceType: SourceType;
  sourceUrl?: string;
  sourceFileName?: string;
  sourceMimeType?: string;
  transcriptText?: string;
  /** Structured full source transcript for instant re-slicing when clip bounds change */
  fullTranscript?: TranscriptLine[];
  stage: PipelineStage;
  stageMessage: string;
  progressPercent: number;
  pipelineMeta?: PipelineProgressMeta;
  generationStats?: GenerationUsageStats;
  /** Tracks last completed phase so retries resume without re-ingesting */
  lastCompletedStage?: CompletedPipelineStage;
  isRateLimited?: boolean;
  errorMessage?: string;
  metadata: VideoMetadata;
  preferences: ClipPreferences;
  clips: VideoClip[];
  /** Google Drive project folder metadata */
  driveFolderId?: string;
  driveFolderUrl?: string;
  driveSyncedAt?: string;
  /** True when loaded from Firebase cloud on another device where local media files aren't cached */
  cloudOnly?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PipelineEvent {
  projectId: string;
  stage: PipelineStage;
  stageMessage: string;
  progressPercent: number;
  pipelineMeta?: PipelineProgressMeta;
  isRateLimited?: boolean;
  errorMessage?: string;
  project?: VideoProject;
}

export interface DriveSyncClipResult {
  clipId: string;
  title: string;
  mp4FileId: string;
  mp4Url: string;
  srtFileId: string;
  srtUrl: string;
  syncedAt: string;
}

export interface DriveSyncProjectResult {
  project: VideoProject;
  rootFolderId: string;
  folderId: string;
  folderUrl: string;
  syncedClips: DriveSyncClipResult[];
  notesFileId?: string;
}

export interface UpdateClipRequest {
  title?: string;
  hook?: string;
  summary?: string;
  startSec?: number;
  endSec?: number;
  aspectRatio?: ClipAspectRatio;
  socialCopy?: Partial<Record<SocialPlatform, SocialCopy>>;
  reRender?: boolean;
}

export interface AddMoreClipsRequest {
  count?: number;
  focusPrompt?: string;
  maxClipDurationSec?: number;
  tones?: ClipTone[];
  /** Optional explicit range if the user wants to clip a specific moment */
  startSec?: number;
  endSec?: number;
}

export interface WhatsAppExportRequest {
  platform?: SocialPlatform;
  caption?: string;
  hashtags?: string[];
  title?: string;
}

export interface WhatsAppExportPackage {
  clipId: string;
  title: string;
  caption: string;
  hashtags: string[];
  whatsappText: string;
  whatsappUrl: string;
  youtubeClipUrl?: string;
  hqDownloadUrl: string;
  hqPublicDownloadUrl: string;
  hqFileSizeBytes: number;
  srtEmbedded: boolean;
}

export interface BulkZipExportRequest {
  clipIds: string[];
  includeHqSubtitled?: boolean;
  /** When false (default), exports clean MP4 with soft embedded mov_text SRT track and zero burned-in text */
  burnCaptions?: boolean;
}

export type ChannelContentTab = 'videos' | 'live' | 'playlists';

export interface YouTubeChannel {
  channelId: string;
  title: string;
  handle?: string;
  channelUrl: string;
  thumbnailUrl?: string;
  subscriberText?: string;
  description?: string;
  addedAt: string;
}

export interface YouTubeChannelSearchResult {
  channelId: string;
  title: string;
  handle?: string;
  channelUrl: string;
  thumbnailUrl?: string;
  subscriberText?: string;
  description?: string;
}

export interface ChannelVideoItem {
  videoId: string;
  channelId: string;
  channelTitle: string;
  title: string;
  url: string;
  thumbnailUrl: string;
  publishedAt?: string;
  publishedText?: string;
  durationText?: string;
  views?: number;
  viewsText?: string;
  isLive?: boolean;
  description?: string;
}

export interface ChannelPlaylistItem {
  playlistId: string;
  channelId: string;
  title: string;
  url: string;
  thumbnailUrl?: string;
  videoCountText?: string;
  updatedText?: string;
}

export interface ChannelContentPage {
  tab: ChannelContentTab;
  videos: ChannelVideoItem[];
  playlists: ChannelPlaylistItem[];
  continuationToken?: string;
  apiKey?: string;
  clientVersion?: string;
}

export type YouTubePrivacyStatus = 'private' | 'unlisted' | 'public';

export interface CreatorChannelProfile {
  channelId: string;
  title: string;
  handle?: string;
  description?: string;
  avatarUrl?: string;
  subscriberCount?: string;
  videoCount?: string;
  viewCount?: string;
  studioUrl: string;
}

export interface CreatorPlaylistOption {
  playlistId: string;
  title: string;
  itemCount: number;
  privacyStatus: string;
  thumbnailUrl?: string;
}

export interface CreatorPublishRecord {
  id: string;
  sourceType: 'clip' | 'upload';
  sourceClipId?: string;
  projectId?: string;
  projectTitle?: string;
  youtubeVideoId: string;
  youtubeWatchUrl: string;
  youtubeStudioUrl: string;
  channelId: string;
  channelTitle: string;
  title: string;
  privacyStatus: YouTubePrivacyStatus;
  publishAt?: string;
  srtAttached: boolean;
  srtWarning?: string;
  playlistId?: string;
  playlistTitle?: string;
  playlistWarning?: string;
  publishedAt: string;
}

export interface CreatorAccountOverview {
  channel: CreatorChannelProfile | null;
  playlists: CreatorPlaylistOption[];
  recentUploads: CreatorPublishRecord[];
}

export interface CreatorPublishClipRequest {
  clipId: string;
  title: string;
  description: string;
  tags?: string[];
  categoryId?: string;
  privacyStatus: YouTubePrivacyStatus;
  publishAt?: string;
  selfDeclaredMadeForKids?: boolean;
  attachSrt?: boolean;
  playlistId?: string;
  playlistTitle?: string;
  trimStartSec?: number;
  trimEndSec?: number;
}
