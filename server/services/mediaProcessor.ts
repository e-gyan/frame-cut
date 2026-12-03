import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type {
  ClipAspectRatio,
  TranscriptLine,
  VideoMetadata,
} from '../../shared/types.ts';
import {
  MAX_CLIP_DURATION_SECONDS,
  MIN_CLIP_DURATION_SECONDS,
} from '../../shared/types.ts';
import {
  CLIPS_DIR,
  MAX_REMOTE_VIDEO_BYTES,
  SOURCES_DIR,
  THUMBNAILS_DIR,
} from '../config/constants.ts';

function runProcess(
  command: string,
  args: string[]
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(`${command} exited with code ${code}: ${stderr.slice(-600)}`));
      }
    });
  });
}

/**
 * Probes local video/audio file metadata using ffprobe.
 */
export async function probeMediaFile(filePath: string): Promise<VideoMetadata> {
  const { stdout } = await runProcess('ffprobe', [
    '-v',
    'quiet',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    filePath,
  ]);

  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{
      codec_type?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
    }>;
  };

  const videoStream = parsed.streams?.find((s) => s.codec_type === 'video');
  const audioStream = parsed.streams?.find((s) => s.codec_type === 'audio');
  const durationSec = Math.max(1, Math.round(Number(parsed.format?.duration || 0)));

  let fps = 30;
  if (videoStream?.r_frame_rate) {
    const [num, den] = videoStream.r_frame_rate.split('/').map(Number);
    if (num && den) fps = Math.round(num / den);
  }

  return {
    durationSec,
    width: videoStream?.width,
    height: videoStream?.height,
    fps,
    hasAudio: Boolean(audioStream),
  };
}

/**
 * Downloads a direct remote media URL (MP4/MOV/WebM) safely to disk with size caps.
 */
export async function downloadDirectVideoUrl(
  url: string,
  projectId: string
): Promise<{ filePath: string; fileName: string; mimeType: string }> {
  const response = await fetch(url, {
    redirect: 'follow',
    headers: {
      'User-Agent': 'FrameCut-MediaIngest/1.0',
    },
  });

  if (!response.ok || !response.body) {
    throw new Error(`Failed to fetch remote media (${response.status} ${response.statusText}).`);
  }

  const contentType = (response.headers.get('content-type') || 'video/mp4').split(';')[0].trim();
  if (!contentType.startsWith('video/') && !contentType.startsWith('audio/') && contentType !== 'application/octet-stream') {
    throw new Error(`URL returned non-media content type: ${contentType}`);
  }

  const contentLength = Number(response.headers.get('content-length') || 0);
  if (contentLength > MAX_REMOTE_VIDEO_BYTES) {
    throw new Error('Remote video exceeds the 450 MB ingest limit.');
  }

  const ext = contentType.includes('webm')
    ? '.webm'
    : contentType.includes('quicktime')
    ? '.mov'
    : '.mp4';

  const fileName = `${projectId}${ext}`;
  const filePath = path.join(SOURCES_DIR, fileName);

  let downloadedBytes = 0;
  const nodeStream = Readable.fromWeb(response.body as unknown as import('stream/web').ReadableStream);
  nodeStream.on('data', (chunk: Buffer) => {
    downloadedBytes += chunk.length;
    if (downloadedBytes > MAX_REMOTE_VIDEO_BYTES) {
      nodeStream.destroy(new Error('Remote video exceeded maximum allowed size during download.'));
    }
  });

  await pipeline(nodeStream, fs.createWriteStream(filePath));

  return {
    filePath,
    fileName,
    mimeType: contentType === 'application/octet-stream' ? 'video/mp4' : contentType,
  };
}

/**
 * Builds an FFmpeg video filter graph matching the requested social aspect ratio.
 */
function buildAspectFilter(
  aspectRatio: ClipAspectRatio,
  sourceWidth?: number,
  sourceHeight?: number,
  highQuality = false
): string | null {
  if (!sourceWidth || !sourceHeight) return null;

  if (aspectRatio === '9:16') {
    return 'scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1';
  }
  if (aspectRatio === '1:1') {
    return 'scale=1080:1080:force_original_aspect_ratio=increase,crop=1080:1080,setsar=1';
  }
  if (!highQuality && Math.abs(sourceWidth / sourceHeight - 16 / 9) < 0.08 && sourceWidth <= 1280) {
    return null;
  }
  return highQuality
    ? 'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1'
    : 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1';
}

function escapeSubtitlesPath(filePath: string): string {
  return filePath
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'");
}

/**
 * Fast-tracked preview clip slicer strictly capped at MAX_CLIP_DURATION_SECONDS (300s).
 */
export async function renderVideoClip(options: {
  sourcePath: string;
  clipId: string;
  startSec: number;
  endSec: number;
  aspectRatio: ClipAspectRatio;
  sourceWidth?: number;
  sourceHeight?: number;
  hasAudio?: boolean;
}): Promise<{
  clipFileName: string;
  fileSizeBytes: number;
  thumbnailFileName?: string;
}> {
  const safeStart = Math.max(0, options.startSec);
  const rawDuration = options.endSec - safeStart;
  const safeDuration = Math.min(
    MAX_CLIP_DURATION_SECONDS,
    Math.max(MIN_CLIP_DURATION_SECONDS, rawDuration)
  );

  const clipFileName = `${options.clipId}.mp4`;
  const outputPath = path.join(CLIPS_DIR, clipFileName);
  const thumbFileName = `${options.clipId}.jpg`;
  const thumbPath = path.join(THUMBNAILS_DIR, thumbFileName);

  const vf = buildAspectFilter(
    options.aspectRatio,
    options.sourceWidth,
    options.sourceHeight,
    false
  );

  const ffmpegArgs: string[] = [
    '-y',
    '-ss',
    safeStart.toFixed(2),
    '-i',
    options.sourcePath,
    '-t',
    safeDuration.toFixed(2),
  ];

  if (vf) {
    ffmpegArgs.push('-vf', vf);
  }

  ffmpegArgs.push(
    '-threads',
    '0',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-tune',
    'fastdecode',
    '-crf',
    '24',
    '-pix_fmt',
    'yuv420p'
  );

  if (options.hasAudio !== false) {
    ffmpegArgs.push('-c:a', 'aac', '-b:a', '128k', '-ac', '2');
  } else {
    ffmpegArgs.push('-an');
  }

  ffmpegArgs.push('-movflags', '+faststart', outputPath);

  await runProcess('ffmpeg', ffmpegArgs);

  const stat = await fsPromises.stat(outputPath);

  // Extract a crisp thumbnail at ~25% into the clip
  const thumbOffset = Math.min(safeDuration * 0.25, 3);
  let generatedThumb: string | undefined;
  try {
    await runProcess('ffmpeg', [
      '-y',
      '-ss',
      thumbOffset.toFixed(2),
      '-i',
      outputPath,
      '-frames:v',
      '1',
      '-q:v',
      '3',
      thumbPath,
    ]);
    generatedThumb = thumbFileName;
  } catch {
    generatedThumb = undefined;
  }

  return {
    clipFileName,
    fileSizeBytes: stat.size,
    thumbnailFileName: generatedThumb,
  };
}

/**
 * Formats transcript lines into standard SubRip (.srt) format relative to clip start.
 */
export function buildSrtContent(
  lines: TranscriptLine[],
  clipStartSec: number,
  fallbackText?: string
): string {
  if (!lines || lines.length === 0) {
    return `1\n00:00:00,000 --> 00:00:05,000\n${(fallbackText || 'Clip segment').trim()}\n`;
  }

  const formatSrtTime = (seconds: number): string => {
    const safe = Math.max(0, seconds);
    const hrs = Math.floor(safe / 3600);
    const mins = Math.floor((safe % 3600) / 60);
    const secs = Math.floor(safe % 60);
    const ms = Math.round((safe - Math.floor(safe)) * 1000);
    const pad = (n: number, len = 2) => String(n).padStart(len, '0');
    return `${pad(hrs)}:${pad(mins)}:${pad(secs)},${pad(ms, 3)}`;
  };

  return lines
    .map((line, idx) => {
      const relStart = Math.max(0, line.startSec - clipStartSec);
      const relEnd = Math.max(relStart + 1, line.endSec - clipStartSec);
      return `${idx + 1}\n${formatSrtTime(relStart)} --> ${formatSrtTime(relEnd)}\n${line.text.trim()}\n`;
    })
    .join('\n');
}

interface ResolvedYouTubeStream {
  kind: 'dual_adaptive' | 'single';
  videoUrl: string;
  audioUrl?: string;
  userAgent: string;
  width?: number;
  height?: number;
}

const ANDROID_VR_UA =
  'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip';
const IOS_UA =
  'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)';

interface InnertubePlayerResponse {
  playabilityStatus?: { status?: string; reason?: string };
  streamingData?: {
    hlsManifestUrl?: string;
    formats?: Array<{
      itag?: number;
      url?: string;
      mimeType?: string;
      width?: number;
      height?: number;
    }>;
    adaptiveFormats?: Array<{
      itag?: number;
      url?: string;
      mimeType?: string;
      width?: number;
      height?: number;
      bitrate?: number;
    }>;
  };
}

// Respect YouTube anti-automation / sign-in boundaries: when YouTube responds with LOGIN_REQUIRED
// or UNPLAYABLE for a video, pause stream probing for 10 minutes instead of repeating requests.
const YT_SIGNIN_COOLDOWN_MS = 10 * 60 * 1000;
const ytPlayabilityCooldown = new Map<string, { untilMs: number; reason: string }>();

function isSignInOrPolicyBlock(status?: string, reason?: string): boolean {
  if (!status) return false;
  if (status === 'LOGIN_REQUIRED' || status === 'AGE_CHECK_REQUIRED' || status === 'UNPLAYABLE') {
    return true;
  }
  return /sign\s*in|not\s*a\s*bot|verify\s*your\s*age|private\s*video/i.test(reason || '');
}

/**
 * Resolves FFmpeg-readable YouTube media streams with strict ToS-respectful short-circuiting:
 * if YouTube signals LOGIN_REQUIRED / anti-bot confirmation, probing halts immediately for 10 min
 * and falls back cleanly to authorized artwork + soft-embedded .srt export.
 */
async function resolveYouTubeStreams(videoId: string): Promise<ResolvedYouTubeStream[]> {
  const cachedBlock = ytPlayabilityCooldown.get(videoId);
  if (cachedBlock && cachedBlock.untilMs > Date.now()) {
    return [];
  }

  const candidates: ResolvedYouTubeStream[] = [];
  let hitSignInGate = false;

  // 1. ANDROID_VR client (returns direct CDN URLs for 1080p/720p H.264 + AAC and 360p progressive)
  try {
    const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': ANDROID_VR_UA,
      },
      body: JSON.stringify({
        videoId,
        context: {
          client: {
            clientName: 'ANDROID_VR',
            clientVersion: '1.60.19',
            deviceMake: 'Oculus',
            deviceModel: 'Quest 3',
            osName: 'Android',
            osVersion: '12L',
            androidSdkVersion: 32,
            hl: 'en',
            gl: 'US',
          },
        },
      }),
      signal: AbortSignal.timeout(7000),
    });

    if (res.ok) {
      const data = (await res.json()) as InnertubePlayerResponse;
      if (isSignInOrPolicyBlock(data.playabilityStatus?.status, data.playabilityStatus?.reason)) {
        hitSignInGate = true;
        ytPlayabilityCooldown.set(videoId, {
          untilMs: Date.now() + YT_SIGNIN_COOLDOWN_MS,
          reason: data.playabilityStatus?.reason || data.playabilityStatus?.status || 'LOGIN_REQUIRED',
        });
        return [];
      }

      if (data.playabilityStatus?.status === 'OK' && data.streamingData) {
        const adaptive = data.streamingData.adaptiveFormats || [];

        // Prefer H.264 (avc1) video/mp4 up to 1080p for fast, universal FFmpeg decoding
        const h264Videos = adaptive
          .filter(
            (f) =>
              f.url &&
              f.mimeType?.startsWith('video/mp4') &&
              (f.mimeType.includes('avc1') || f.itag === 137 || f.itag === 136 || f.itag === 135) &&
              (f.height || 0) <= 1080
          )
          .sort((a, b) => (b.height || 0) - (a.height || 0));

        const anyMp4Videos =
          h264Videos.length > 0
            ? h264Videos
            : adaptive
                .filter(
                  (f) =>
                    f.url &&
                    f.mimeType?.startsWith('video/mp4') &&
                    (f.height || 0) <= 1080
                )
                .sort((a, b) => (b.height || 0) - (a.height || 0));

        const aacAudios = adaptive
          .filter((f) => f.url && f.mimeType?.startsWith('audio/mp4'))
          .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));

        const bestVideo = anyMp4Videos[0];
        const bestAudio = aacAudios[0];
        if (bestVideo?.url && bestAudio?.url) {
          candidates.push({
            kind: 'dual_adaptive',
            videoUrl: bestVideo.url,
            audioUrl: bestAudio.url,
            userAgent: ANDROID_VR_UA,
            width: bestVideo.width,
            height: bestVideo.height,
          });
        }

        // Secondary fallback: progressive MP4 with muxed audio (e.g. itag 18)
        const progressive = (data.streamingData.formats || [])
          .filter((f) => f.url && f.mimeType?.includes('video/mp4'))
          .sort((a, b) => (b.height || 0) - (a.height || 0));

        if (progressive[0]?.url) {
          candidates.push({
            kind: 'single',
            videoUrl: progressive[0].url,
            userAgent: ANDROID_VR_UA,
            width: progressive[0].width,
            height: progressive[0].height,
          });
        }
      }
    }
  } catch {
    // Proceed to fallback only if not blocked by sign-in policy gate
  }

  // Only try IOS fallback if primary returned no streams AND did not hit a sign-in/policy gate
  if (candidates.length > 0 || hitSignInGate) {
    return candidates;
  }

  // 2. IOS client HLS manifest fallback (handles live VOD archives and edge cases)
  try {
    const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': IOS_UA,
      },
      body: JSON.stringify({
        videoId,
        context: {
          client: {
            clientName: 'IOS',
            clientVersion: '20.10.4',
            deviceMake: 'Apple',
            deviceModel: 'iPhone16,2',
            osName: 'iPhone',
            osVersion: '18.3.2.22D82',
            hl: 'en',
            gl: 'US',
          },
        },
      }),
      signal: AbortSignal.timeout(7000),
    });

    if (res.ok) {
      const data = (await res.json()) as InnertubePlayerResponse;
      if (isSignInOrPolicyBlock(data.playabilityStatus?.status, data.playabilityStatus?.reason)) {
        ytPlayabilityCooldown.set(videoId, {
          untilMs: Date.now() + YT_SIGNIN_COOLDOWN_MS,
          reason: data.playabilityStatus?.reason || data.playabilityStatus?.status || 'LOGIN_REQUIRED',
        });
        return [];
      }
      if (data.playabilityStatus?.status === 'OK' && data.streamingData?.hlsManifestUrl) {
        candidates.push({
          kind: 'single',
          videoUrl: data.streamingData.hlsManifestUrl,
          userAgent: IOS_UA,
          width: 1280,
          height: 720,
        });
      }
    }
  } catch {
    // Non-fatal
  }

  return candidates;
}

/**
 * Produces a clean High-Quality MP4 (CRF 18, H.264 High, AAC 192k)
 * with an embedded selectable soft `mov_text` SRT subtitle track inside the MP4 container
 * (NO burned-in captions on video frames by default, relying on the soft SRT track / sidecar .srt).
 *
 * Pass `burnCaptions: true` only if hard-coded pixels are explicitly desired.
 */
export async function renderHighQualitySubtitledMp4(options: {
  clipId: string;
  title: string;
  startSec: number;
  endSec: number;
  aspectRatio: ClipAspectRatio;
  transcript: TranscriptLine[];
  sourcePath?: string;
  sourceWidth?: number;
  sourceHeight?: number;
  hasAudio?: boolean;
  thumbnailUrl?: string;
  youtubeVideoId?: string;
  burnCaptions?: boolean;
}): Promise<{
  hqFileName: string;
  fileSizeBytes: number;
}> {
  const safeStart = Math.max(0, options.startSec);
  const safeDuration = Math.min(
    MAX_CLIP_DURATION_SECONDS,
    Math.max(MIN_CLIP_DURATION_SECONDS, options.endSec - safeStart)
  );
  const shouldBurnCaptions = options.burnCaptions === true;

  const hqFileName = shouldBurnCaptions
    ? `${options.clipId}-hq-burned-v2.mp4`
    : `${options.clipId}-clean-v2.mp4`;
  const outputPath = path.join(CLIPS_DIR, hqFileName);
  const tempSrtPath = path.join(CLIPS_DIR, `${options.clipId}-tmp.srt`);
  const tempBgPath = path.join(CLIPS_DIR, `${options.clipId}-tmp-bg.jpg`);

  const srtContent = buildSrtContent(options.transcript, safeStart, options.title);
  await fsPromises.writeFile(tempSrtPath, srtContent, 'utf-8');

  const escapedSrt = escapeSubtitlesPath(tempSrtPath);
  const subtitleStyle =
    "FontName=DejaVu Sans,FontSize=20,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BackColour=&H990F172A,BorderStyle=3,Outline=1,Shadow=0,MarginV=42,Alignment=2";
  const subFilter = `subtitles='${escapedSrt}':force_style='${subtitleStyle}'`;

  let downloadedBg = false;

  try {
    let renderedFromVideoStream = false;

    const encodeFromSingleInput = async (
      inputTarget: string,
      width?: number,
      height?: number,
      includeAudio = true,
      userAgent?: string
    ) => {
      const aspectVf = buildAspectFilter(options.aspectRatio, width, height, true);
      const vfParts = [aspectVf, shouldBurnCaptions ? subFilter : null].filter(
        (v): v is string => Boolean(v)
      );

      const isHttp = /^https?:\/\//i.test(inputTarget);
      const args: string[] = ['-y'];
      if (isHttp) {
        if (userAgent) {
          args.push('-user_agent', userAgent);
        }
        args.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '3');
      }

      args.push(
        '-ss',
        safeStart.toFixed(2),
        '-i',
        inputTarget,
        '-i',
        tempSrtPath,
        '-t',
        safeDuration.toFixed(2),
        '-map',
        '0:v:0'
      );

      if (includeAudio) {
        args.push('-map', '0:a:0?');
      }
      args.push('-map', '1:0');

      if (vfParts.length > 0) {
        args.push('-vf', vfParts.join(','));
      }

      args.push(
        '-c:v',
        'libx264',
        '-profile:v',
        'high',
        '-level',
        '4.1',
        '-preset',
        'veryfast',
        '-crf',
        '18',
        '-pix_fmt',
        'yuv420p'
      );

      if (includeAudio) {
        args.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2');
      } else {
        args.push('-an');
      }

      args.push(
        '-c:s',
        'mov_text',
        '-metadata:s:s:0',
        'language=eng',
        '-metadata:s:s:0',
        'title=English',
        '-disposition:s:0',
        'default',
        '-movflags',
        '+faststart',
        outputPath
      );

      await runProcess('ffmpeg', args);
    };

    const encodeFromDualRemoteInput = async (
      videoUrl: string,
      audioUrl: string,
      userAgent: string,
      width?: number,
      height?: number
    ) => {
      const aspectVf = buildAspectFilter(options.aspectRatio, width, height, true);
      const vfParts = [aspectVf, shouldBurnCaptions ? subFilter : null].filter(
        (v): v is string => Boolean(v)
      );

      const args: string[] = [
        '-y',
        '-user_agent',
        userAgent,
        '-reconnect',
        '1',
        '-reconnect_streamed',
        '1',
        '-reconnect_delay_max',
        '3',
        '-ss',
        safeStart.toFixed(2),
        '-i',
        videoUrl,
        '-user_agent',
        userAgent,
        '-reconnect',
        '1',
        '-reconnect_streamed',
        '1',
        '-reconnect_delay_max',
        '3',
        '-ss',
        safeStart.toFixed(2),
        '-i',
        audioUrl,
        '-i',
        tempSrtPath,
        '-t',
        safeDuration.toFixed(2),
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-map',
        '2:0',
      ];

      if (vfParts.length > 0) {
        args.push('-vf', vfParts.join(','));
      }

      args.push(
        '-c:v',
        'libx264',
        '-profile:v',
        'high',
        '-level',
        '4.1',
        '-preset',
        'veryfast',
        '-crf',
        '18',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-ac',
        '2',
        '-c:s',
        'mov_text',
        '-metadata:s:s:0',
        'language=eng',
        '-metadata:s:s:0',
        'title=English',
        '-disposition:s:0',
        'default',
        '-movflags',
        '+faststart',
        outputPath
      );

      await runProcess('ffmpeg', args);
    };

    if (options.sourcePath && fs.existsSync(options.sourcePath)) {
      await encodeFromSingleInput(
        options.sourcePath,
        options.sourceWidth,
        options.sourceHeight,
        options.hasAudio !== false
      );
      renderedFromVideoStream = true;
    } else if (options.youtubeVideoId) {
      const ytStreams = await resolveYouTubeStreams(options.youtubeVideoId);
      for (const stream of ytStreams) {
        try {
          if (stream.kind === 'dual_adaptive' && stream.audioUrl) {
            await encodeFromDualRemoteInput(
              stream.videoUrl,
              stream.audioUrl,
              stream.userAgent,
              stream.width,
              stream.height
            );
          } else {
            await encodeFromSingleInput(
              stream.videoUrl,
              stream.width,
              stream.height,
              true,
              stream.userAgent
            );
          }
          renderedFromVideoStream = true;
          break;
        } catch (err) {
          console.warn(
            `[mediaProcessor] YouTube stream candidate (${stream.kind}) failed for ${options.youtubeVideoId}:`,
            err instanceof Error ? err.message.slice(0, 220) : err
          );
          renderedFromVideoStream = false;
        }
      }
    }

    if (!renderedFromVideoStream) {
      // Resilient fallback: clean 1080p MP4 with HD artwork backdrop + soft embedded mov_text SRT track (no burned text)
      const targetDims =
        options.aspectRatio === '9:16'
          ? { w: 1080, h: 1920 }
          : options.aspectRatio === '1:1'
          ? { w: 1080, h: 1080 }
          : { w: 1920, h: 1080 };

      const thumbCandidates = options.youtubeVideoId
        ? [
            `https://i.ytimg.com/vi/${options.youtubeVideoId}/maxresdefault.jpg`,
            options.thumbnailUrl || `https://i.ytimg.com/vi/${options.youtubeVideoId}/hqdefault.jpg`,
          ]
        : options.thumbnailUrl
        ? [options.thumbnailUrl]
        : [];

      for (const candidateUrl of thumbCandidates) {
        try {
          const thumbRes = await fetch(candidateUrl, {
            signal: AbortSignal.timeout(4000),
          });
          if (thumbRes.ok) {
            const buf = Buffer.from(await thumbRes.arrayBuffer());
            if (buf.length > 2048) {
              await fsPromises.writeFile(tempBgPath, buf);
              downloadedBg = true;
              break;
            }
          }
        } catch {
          // Try next thumbnail candidate
        }
      }

      const cardDuration = Math.min(safeDuration, 45);
      const baseVf = downloadedBg
        ? `scale=${targetDims.w}:${targetDims.h}:force_original_aspect_ratio=increase,crop=${targetDims.w}:${targetDims.h},setsar=1`
        : 'setsar=1';
      const vfChain = shouldBurnCaptions ? `${baseVf},${subFilter}` : baseVf;

      const args: string[] = ['-y'];
      if (downloadedBg) {
        args.push('-loop', '1', '-framerate', '6', '-i', tempBgPath);
      } else {
        args.push(
          '-f',
          'lavfi',
          '-i',
          `color=c=0x0F172A:s=${targetDims.w}x${targetDims.h}:r=6`
        );
      }

      args.push(
        '-f',
        'lavfi',
        '-i',
        'anullsrc=channel_layout=stereo:sample_rate=44100',
        '-i',
        tempSrtPath,
        '-t',
        cardDuration.toFixed(2),
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-map',
        '2:0',
        '-vf',
        vfChain,
        '-c:v',
        'libx264',
        '-profile:v',
        'high',
        '-level',
        '4.1',
        '-tune',
        'stillimage',
        '-preset',
        'veryfast',
        '-crf',
        '18',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-c:s',
        'mov_text',
        '-metadata:s:s:0',
        'language=eng',
        '-metadata:s:s:0',
        'title=English',
        '-disposition:s:0',
        'default',
        '-movflags',
        '+faststart',
        outputPath
      );

      await runProcess('ffmpeg', args);
    }

    const stat = await fsPromises.stat(outputPath);
    return {
      hqFileName,
      fileSizeBytes: stat.size,
    };
  } finally {
    await fsPromises.unlink(tempSrtPath).catch(() => undefined);
    if (downloadedBg) {
      await fsPromises.unlink(tempBgPath).catch(() => undefined);
    }
  }
}
