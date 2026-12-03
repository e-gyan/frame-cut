import type { VideoProject } from '../../shared/types.ts';

/**
 * Extracts a YouTube 11-character video ID from standard watch, short, live, embed, or youtu.be URLs.
 */
export function extractYouTubeIdFromUrl(rawUrl?: string): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'youtu.be') {
      const id = parsed.pathname.split('/').filter(Boolean)[0];
      return id || null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
      if (parsed.pathname === '/watch') {
        return parsed.searchParams.get('v');
      }
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (parts[0] === 'shorts' || parts[0] === 'live' || parts[0] === 'embed') {
        return parts[1] || null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Resolves the source YouTube video ID from project metadata or its original source URL.
 */
export function resolveProjectYouTubeVideoId(project?: VideoProject | null): string | null {
  if (!project) return null;
  if (project.metadata?.youtubeVideoId) {
    return project.metadata.youtubeVideoId;
  }
  return extractYouTubeIdFromUrl(project.sourceUrl);
}

/**
 * Builds a YouTube player link strictly bounded to [startSec, endSec] so playback starts
 * at the exact cut start and stops automatically at the exact cut end.
 */
export function buildYouTubeExactCutUrl(
  videoId: string,
  startSec: number,
  endSec: number
): string {
  const start = Math.max(0, Math.floor(startSec));
  const end = Math.max(start + 1, Math.ceil(endSec));
  return `https://www.youtube.com/embed/${encodeURIComponent(videoId)}?start=${start}&end=${end}&autoplay=1&rel=0`;
}

/**
 * Builds a direct YouTube watch link starting at the exact cut timestamp (opens natively in the YouTube app).
 */
export function buildYouTubeWatchAtStartUrl(videoId: string, startSec: number): string {
  const start = Math.max(0, Math.floor(startSec));
  return `https://youtu.be/${encodeURIComponent(videoId)}?t=${start}`;
}
