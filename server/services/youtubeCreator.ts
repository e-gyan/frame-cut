import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import type {
  CreatorChannelProfile,
  CreatorPlaylistOption,
  YouTubePrivacyStatus,
} from '../../shared/types.ts';
import { MAX_CLIP_DURATION_SECONDS } from '../../shared/types.ts';
import { CLIPS_DIR } from '../config/constants.ts';
import { classifyGoogleUpstreamError } from './googleAuthGuard.ts';

const execFileAsync = promisify(execFile);

export class YouTubeApiError extends Error {
  status: number;
  reason?: string;

  constructor(message: string, status: number, reason?: string) {
    super(message);
    this.name = 'YouTubeApiError';
    this.status = status;
    this.reason = reason;
  }
}

interface GoogleErrorBody {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    errors?: Array<{ reason?: string; message?: string; domain?: string }>;
    details?: Array<{ reason?: string; metadata?: { activationUrl?: string; service?: string } }>;
  };
}

function parseGoogleError(rawText: string, fallbackStatus: number): YouTubeApiError {
  try {
    const parsed = JSON.parse(rawText) as GoogleErrorBody;
    const rawMessage =
      parsed.error?.message ||
      parsed.error?.errors?.[0]?.message ||
      `YouTube API request failed (${fallbackStatus}).`;
    const primaryReason =
      parsed.error?.errors?.[0]?.reason ||
      parsed.error?.details?.find((d) => d.reason)?.reason ||
      parsed.error?.status;

    const classified = classifyGoogleUpstreamError(
      fallbackStatus,
      rawMessage,
      primaryReason,
      'YouTube'
    );
    return new YouTubeApiError(classified.message, classified.status, classified.code);
  } catch {
    return new YouTubeApiError(
      rawText.trim().slice(0, 240) || `YouTube API request failed (${fallbackStatus}).`,
      fallbackStatus
    );
  }
}

async function verifyTokenHasYouTubeScope(accessToken: string): Promise<boolean> {
  try {
    const res = await fetch(
      `https://www.googleapis.com/oauth2/v3/tokeninfo?access_token=${encodeURIComponent(accessToken)}`,
      { signal: AbortSignal.timeout(4000) }
    );
    if (!res.ok) return true; // Don't misdiagnose if tokeninfo itself fails
    const info = (await res.json()) as { scope?: string };
    const scopes = (info.scope || '').split(/\s+/);
    return scopes.some(
      (s) =>
        s === 'https://www.googleapis.com/auth/youtube.force-ssl' ||
        s === 'https://www.googleapis.com/auth/youtube.readonly' ||
        s === 'https://www.googleapis.com/auth/youtube'
    );
  } catch {
    return true;
  }
}

export async function fetchMyYouTubeChannel(
  accessToken: string
): Promise<CreatorChannelProfile | null> {
  const res = await fetch(
    'https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&mine=true&maxResults=50',
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    }
  );

  if (!res.ok) {
    throw parseGoogleError(await res.text(), res.status);
  }

  const data = (await res.json()) as {
    items?: Array<{
      id?: string;
      snippet?: {
        title?: string;
        customUrl?: string;
        description?: string;
        thumbnails?: {
          medium?: { url?: string };
          default?: { url?: string };
          high?: { url?: string };
        };
      };
      statistics?: {
        subscriberCount?: string;
        hiddenSubscriberCount?: boolean;
        videoCount?: string;
        viewCount?: string;
      };
    }>;
  };

  const item = data.items?.[0];
  if (!item?.id) {
    const hasScope = await verifyTokenHasYouTubeScope(accessToken);
    if (!hasScope) {
      throw new YouTubeApiError(
        'YouTube read/manage permission was not granted during Google sign-in. Click Reconnect and check the YouTube permission boxes.',
        403,
        'insufficientPermissions'
      );
    }
    return null;
  }

  const channelId = item.id;
  const avatarUrl =
    item.snippet?.thumbnails?.medium?.url ||
    item.snippet?.thumbnails?.high?.url ||
    item.snippet?.thumbnails?.default?.url;

  return {
    channelId,
    title: item.snippet?.title || 'My YouTube Channel',
    handle: item.snippet?.customUrl || undefined,
    description: item.snippet?.description || undefined,
    avatarUrl,
    subscriberCount: item.statistics?.hiddenSubscriberCount
      ? undefined
      : item.statistics?.subscriberCount,
    videoCount: item.statistics?.videoCount,
    viewCount: item.statistics?.viewCount,
    studioUrl: `https://studio.youtube.com/channel/${channelId}`,
  };
}

export async function fetchMyYouTubePlaylists(
  accessToken: string
): Promise<CreatorPlaylistOption[]> {
  const res = await fetch(
    'https://www.googleapis.com/youtube/v3/playlists?part=snippet,contentDetails,status&mine=true&maxResults=50',
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    }
  );

  if (!res.ok) {
    if (res.status === 404) return [];
    throw parseGoogleError(await res.text(), res.status);
  }

  const data = (await res.json()) as {
    items?: Array<{
      id?: string;
      snippet?: {
        title?: string;
        thumbnails?: {
          medium?: { url?: string };
          default?: { url?: string };
        };
      };
      contentDetails?: { itemCount?: number };
      status?: { privacyStatus?: string };
    }>;
  };

  return (data.items || [])
    .filter((item): item is NonNullable<typeof item> & { id: string } => Boolean(item.id))
    .map((item) => ({
      playlistId: item.id,
      title: item.snippet?.title || 'Untitled Playlist',
      itemCount: Number(item.contentDetails?.itemCount || 0),
      privacyStatus: item.status?.privacyStatus || 'private',
      thumbnailUrl:
        item.snippet?.thumbnails?.medium?.url || item.snippet?.thumbnails?.default?.url,
    }));
}

export async function trimVideoSegmentForUpload(params: {
  inputPath: string;
  startSec: number;
  endSec: number;
  tempId: string;
}): Promise<string> {
  const safeStart = Math.max(0, Number(params.startSec) || 0);
  const requestedEnd = Number(params.endSec) || safeStart + 5;
  const duration = Math.min(MAX_CLIP_DURATION_SECONDS, Math.max(1, requestedEnd - safeStart));
  const outPath = path.join(CLIPS_DIR, `creator-trim-${params.tempId}.mp4`);

  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-ss',
      safeStart.toFixed(3),
      '-i',
      params.inputPath,
      '-t',
      duration.toFixed(3),
      '-c:v',
      'libx264',
      '-preset',
      'fast',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-movflags',
      '+faststart',
      outPath,
    ],
    { maxBuffer: 10 * 1024 * 1024 }
  );

  return outPath;
}

export async function uploadVideoResumable(params: {
  accessToken: string;
  filePath: string;
  mimeType?: string;
  title: string;
  description: string;
  tags?: string[];
  categoryId?: string;
  privacyStatus: YouTubePrivacyStatus;
  publishAt?: string;
  selfDeclaredMadeForKids?: boolean;
}): Promise<{
  videoId: string;
  title: string;
  privacyStatus: YouTubePrivacyStatus;
  publishAt?: string;
}> {
  const stat = await fsPromises.stat(params.filePath);
  if (stat.size <= 0) {
    throw new YouTubeApiError('Video file is empty and cannot be uploaded.', 400);
  }

  const contentType = params.mimeType || 'video/mp4';
  const cleanTitle = params.title.trim().slice(0, 100) || 'FrameCut Clip';
  const cleanDescription = params.description.trim().slice(0, 5000);
  const cleanTags = (params.tags || [])
    .map((t) => t.replace(/^#/, '').trim())
    .filter((t) => t.length > 0)
    .slice(0, 30);

  // YouTube Data API requires privacyStatus === 'private' whenever publishAt is set
  const effectivePublishAt = params.publishAt?.trim() || undefined;
  const effectivePrivacy: YouTubePrivacyStatus = effectivePublishAt
    ? 'private'
    : params.privacyStatus;

  const metadataBody = {
    snippet: {
      title: cleanTitle,
      description: cleanDescription,
      tags: cleanTags.length > 0 ? cleanTags : undefined,
      categoryId: params.categoryId || '22',
    },
    status: {
      privacyStatus: effectivePrivacy,
      ...(effectivePublishAt ? { publishAt: effectivePublishAt } : {}),
      selfDeclaredMadeForKids: Boolean(params.selfDeclaredMadeForKids),
    },
  };

  // Phase 1: Initialize resumable upload session
  const initRes = await fetch(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(stat.size),
        'X-Upload-Content-Type': contentType,
      },
      body: JSON.stringify(metadataBody),
    }
  );

  if (!initRes.ok) {
    throw parseGoogleError(await initRes.text(), initRes.status);
  }

  const uploadUrl = initRes.headers.get('location');
  if (!uploadUrl) {
    throw new YouTubeApiError('YouTube did not return a resumable upload session URL.', 502);
  }

  // Phase 2: Stream binary video payload to resumable session URL
  const fileStream = Readable.toWeb(fs.createReadStream(params.filePath)) as unknown as BodyInit;
  const uploadInit: RequestInit & { duplex: 'half' } = {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Length': String(stat.size),
      'Content-Type': contentType,
    },
    body: fileStream,
    duplex: 'half',
  };

  const uploadRes = await fetch(uploadUrl, uploadInit);
  if (!uploadRes.ok) {
    throw parseGoogleError(await uploadRes.text(), uploadRes.status);
  }

  const uploaded = (await uploadRes.json()) as {
    id?: string;
    snippet?: { title?: string };
    status?: { privacyStatus?: YouTubePrivacyStatus; publishAt?: string };
  };

  if (!uploaded.id) {
    throw new YouTubeApiError('YouTube upload succeeded without returning a video ID.', 502);
  }

  return {
    videoId: uploaded.id,
    title: uploaded.snippet?.title || cleanTitle,
    privacyStatus: uploaded.status?.privacyStatus || effectivePrivacy,
    publishAt: uploaded.status?.publishAt || effectivePublishAt,
  };
}

export async function uploadCaptionSrt(params: {
  accessToken: string;
  videoId: string;
  srtContent: string;
  name?: string;
  language?: string;
}): Promise<{ ok: boolean; warning?: string }> {
  const trimmed = params.srtContent.trim();
  if (!trimmed) {
    return { ok: false, warning: 'No SRT caption lines were available for this clip.' };
  }

  const boundary = `framecut_srt_${Date.now().toString(36)}`;
  const snippetJson = JSON.stringify({
    snippet: {
      videoId: params.videoId,
      language: params.language || 'en',
      name: params.name || 'English',
      isDraft: false,
    },
  });

  const bodyString = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    snippetJson,
    `--${boundary}`,
    'Content-Type: application/octet-stream',
    '',
    trimmed,
    `--${boundary}--`,
    '',
  ].join('\r\n');

  const bodyBuffer = Buffer.from(bodyString, 'utf8');

  const res = await fetch(
    'https://www.googleapis.com/upload/youtube/v3/captions?uploadType=multipart&part=snippet',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
        'Content-Length': String(bodyBuffer.length),
      },
      body: bodyBuffer,
    }
  );

  if (!res.ok) {
    const err = parseGoogleError(await res.text(), res.status);
    return { ok: false, warning: `Video uploaded, but caption track failed: ${err.message}` };
  }

  return { ok: true };
}

export async function addVideoToPlaylist(params: {
  accessToken: string;
  playlistId: string;
  videoId: string;
}): Promise<{ ok: boolean; warning?: string }> {
  const res = await fetch('https://www.googleapis.com/youtube/v3/playlistItems?part=snippet', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: JSON.stringify({
      snippet: {
        playlistId: params.playlistId,
        resourceId: {
          kind: 'youtube#video',
          videoId: params.videoId,
        },
      },
    }),
  });

  if (!res.ok) {
    const err = parseGoogleError(await res.text(), res.status);
    return { ok: false, warning: `Video uploaded, but playlist insert failed: ${err.message}` };
  }

  return { ok: true };
}
