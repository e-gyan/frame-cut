import type { TranscriptLine } from '../../shared/types.ts';

export interface InspectedUrlSource {
  kind: 'youtube' | 'direct_media' | 'web_video';
  normalizedUrl: string;
  title: string;
  authorName?: string;
  youtubeVideoId?: string;
  durationSec?: number;
  thumbnailUrl?: string;
  extractedTranscript?: string;
  extractedTranscriptLines?: TranscriptLine[];
}

const DIRECT_VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v|mkv|mp3|wav|m4a)(\?.*)?$/i;

export function extractYouTubeVideoId(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'youtu.be') {
      const id = u.pathname.split('/').filter(Boolean)[0];
      return id || null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com') {
      if (u.pathname === '/watch') {
        return u.searchParams.get('v');
      }
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts[0] === 'shorts' || parts[0] === 'live' || parts[0] === 'embed') {
        return parts[1] || null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'");
}

function formatSecondsStamp(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

/**
 * Inspects a user-provided video URL (YouTube, direct MP4/WebM, or generic web video page).
 * Runs metadata and caption requests in parallel with strict timeouts to fast-track ingestion.
 */
export async function inspectVideoUrl(rawUrl: string): Promise<InspectedUrlSource> {
  const normalizedUrl = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(normalizedUrl);
  } catch {
    throw new Error('Please enter a valid http(s) video URL.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https video URLs are supported.');
  }

  const youtubeId = extractYouTubeVideoId(normalizedUrl);
  if (youtubeId) {
    const canonicalWatch = `https://www.youtube.com/watch?v=${youtubeId}`;
    let title = `YouTube Video (${youtubeId})`;
    let authorName: string | undefined;
    let thumbnailUrl = `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`;
    let durationSec: number | undefined;
    let extractedTranscript: string | undefined;
    let extractedTranscriptLines: TranscriptLine[] | undefined;

    // Fetch oEmbed and watch page concurrently with tight timeouts for swift URL inspection
    const [oembedResult, pageResult] = await Promise.allSettled([
      fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalWatch)}&format=json`,
        {
          headers: { 'User-Agent': 'FrameCut/1.0' },
          signal: AbortSignal.timeout(3500),
        }
      ).then((r) => (r.ok ? r.json() : null)),
      fetch(canonicalWatch, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: AbortSignal.timeout(4500),
      }).then((r) => (r.ok ? r.text() : null)),
    ]);

    if (oembedResult.status === 'fulfilled' && oembedResult.value) {
      const oembed = oembedResult.value as {
        title?: string;
        author_name?: string;
        thumbnail_url?: string;
      };
      if (oembed.title) title = oembed.title;
      if (oembed.author_name) authorName = oembed.author_name;
      if (oembed.thumbnail_url) thumbnailUrl = oembed.thumbnail_url;
    }

    if (pageResult.status === 'fulfilled' && typeof pageResult.value === 'string') {
      const html = pageResult.value;
      const lenMatch = html.match(/"lengthSeconds":"(\d+)"/);
      if (lenMatch?.[1]) {
        durationSec = Number(lenMatch[1]);
      }

      const captionMatch = html.match(/"captionTracks":(\[.*?\])/);
      if (captionMatch?.[1]) {
        try {
          const tracks = JSON.parse(captionMatch[1]) as Array<{
            baseUrl?: string;
            languageCode?: string;
          }>;
          const preferred =
            tracks.find((t) => t.languageCode?.startsWith('en')) || tracks[0];
          if (preferred?.baseUrl) {
            const xmlRes = await fetch(preferred.baseUrl, {
              signal: AbortSignal.timeout(3500),
            });
            if (xmlRes.ok) {
              const xml = await xmlRes.text();
              const lines: string[] = [];
              const structuredLines: TranscriptLine[] = [];
              const textTagRe = /<text start="([^"]+)" dur="([^"]+)"[^>]*>([\s\S]*?)<\/text>/g;
              let m: RegExpExecArray | null;
              while ((m = textTagRe.exec(xml)) !== null) {
                const start = Math.max(0, Number(m[1]) || 0);
                const dur = Math.max(0.5, Number(m[2]) || 2);
                const text = decodeHtmlEntities(
                  m[3].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
                );
                if (text) {
                  lines.push(`[${formatSecondsStamp(start)}] ${text}`);
                  structuredLines.push({
                    startSec: Math.round(start * 10) / 10,
                    endSec: Math.round((start + dur) * 10) / 10,
                    text,
                  });
                }
              }
              if (lines.length > 0) {
                extractedTranscript = lines.join('\n').slice(0, 60000);
                extractedTranscriptLines = structuredLines;
              }
            }
          }
        } catch {
          // Non-fatal if caption XML cannot be parsed
        }
      }
    }

    return {
      kind: 'youtube',
      normalizedUrl: canonicalWatch,
      title,
      authorName,
      youtubeVideoId: youtubeId,
      durationSec,
      thumbnailUrl,
      extractedTranscript,
      extractedTranscriptLines,
    };
  }

  // Check if direct downloadable media file via extension or HEAD Content-Type
  if (DIRECT_VIDEO_EXT_RE.test(normalizedUrl)) {
    const pathBase = parsed.pathname.split('/').pop() || 'Remote Video';
    return {
      kind: 'direct_media',
      normalizedUrl,
      title: decodeURIComponent(pathBase.replace(/\.[^.]+$/, '')),
    };
  }

  try {
    const headRes = await fetch(normalizedUrl, {
      method: 'HEAD',
      redirect: 'follow',
      signal: AbortSignal.timeout(4000),
    });
    const ct = (headRes.headers.get('content-type') || '').toLowerCase();
    if (ct.startsWith('video/') || ct.startsWith('audio/')) {
      return {
        kind: 'direct_media',
        normalizedUrl,
        title: parsed.hostname.replace(/^www\./, ''),
      };
    }
  } catch {
    // Fall through to web_video
  }

  // Generic web page URL (Vimeo, Loom, blog, webinar page)
  let pageTitle = parsed.hostname.replace(/^www\./, '');
  try {
    const htmlRes = await fetch(normalizedUrl, {
      headers: { 'User-Agent': 'FrameCut/1.0' },
      signal: AbortSignal.timeout(4500),
    });
    if (htmlRes.ok) {
      const html = await htmlRes.text();
      const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
      if (titleMatch?.[1]) {
        pageTitle = decodeHtmlEntities(titleMatch[1].trim());
      }
    }
  } catch {
    // Non-fatal
  }

  return {
    kind: 'web_video',
    normalizedUrl,
    title: pageTitle,
  };
}
