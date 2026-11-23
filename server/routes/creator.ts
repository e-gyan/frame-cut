import { Router, type Request } from 'express';
import multer from 'multer';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import type {
  CreatorAccountOverview,
  CreatorPublishClipRequest,
  CreatorPublishRecord,
  YouTubePrivacyStatus,
} from '../../shared/types.ts';
import { MAX_CLIP_DURATION_SECONDS } from '../../shared/types.ts';
import {
  MAX_UPLOAD_BYTES,
  SOURCES_DIR,
  SUPPORTED_VIDEO_MIME_TYPES,
  ensureStorageDirectories,
} from '../config/constants.ts';
import { projectStore } from '../repositories/projectRepository.ts';
import { publishStore } from '../repositories/publishRepository.ts';
import { buildSrtContent } from '../services/mediaProcessor.ts';
import {
  GoogleAuthPolicyError,
  extractGoogleAccessToken,
  invalidateVerifiedTokenCache,
  recordAuthFailure,
  verifyGoogleAccessTokenForService,
} from '../services/googleAuthGuard.ts';
import {
  YouTubeApiError,
  addVideoToPlaylist,
  fetchMyYouTubeChannel,
  fetchMyYouTubePlaylists,
  trimVideoSegmentForUpload,
  uploadCaptionSrt,
  uploadVideoResumable,
} from '../services/youtubeCreator.ts';
import { ensureHighQualitySubtitledFile } from './media.ts';

function extractBearerToken(req: Request): string | null {
  return extractGoogleAccessToken(req.headers);
}

function sanitizePrivacy(value: unknown): YouTubePrivacyStatus {
  return value === 'public' || value === 'private' || value === 'unlisted'
    ? value
    : 'unlisted';
}

function sanitizeTags(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .map((item) => String(item).replace(/^#/, '').trim())
      .filter(Boolean)
      .slice(0, 30);
  }
  if (typeof raw === 'string') {
    return raw
      .split(',')
      .map((item) => item.replace(/^#/, '').trim())
      .filter(Boolean)
      .slice(0, 30);
  }
  return [];
}

const directUploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    ensureStorageDirectories();
    cb(null, SOURCES_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase() || '.mp4';
    cb(null, `creator-direct-${uuidv4()}${ext}`);
  },
});

const directUpload = multer({
  storage: directUploadStorage,
  limits: { fileSize: MAX_UPLOAD_BYTES },
  fileFilter: (_req, file, cb) => {
    if (file.fieldname === 'srt') {
      cb(null, true);
      return;
    }
    if (
      SUPPORTED_VIDEO_MIME_TYPES.has(file.mimetype) ||
      /\.(mp4|mov|webm|mkv|m4v)$/i.test(file.originalname)
    ) {
      cb(null, true);
      return;
    }
    cb(new Error('Unsupported video format. Upload MP4, MOV, WebM, or MKV.'));
  },
});

export const creatorRouter = Router();

creatorRouter.get('/history', async (_req, res) => {
  try {
    const recentUploads = await publishStore.listRecords();
    res.json({ recentUploads });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load publish history.',
    });
  }
});

creatorRouter.get('/account', async (req, res) => {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Sign in with Google to connect your YouTube account.' });
    return;
  }

  try {
    await verifyGoogleAccessTokenForService(token, 'youtube_read');

    const [channel, playlists, recentUploads] = await Promise.all([
      fetchMyYouTubeChannel(token),
      fetchMyYouTubePlaylists(token).catch(() => []),
      publishStore.listRecords(),
    ]);

    const payload: CreatorAccountOverview = {
      channel,
      playlists,
      recentUploads,
    };
    res.json(payload);
  } catch (err) {
    if (err instanceof GoogleAuthPolicyError) {
      res.status(err.status).json({
        error: err.message,
        code: err.code,
        recoveryAction: err.recoveryAction,
      });
      return;
    }
    const status = err instanceof YouTubeApiError ? err.status : 500;
    if (status === 401 || status === 403) {
      invalidateVerifiedTokenCache(token);
      recordAuthFailure(token, err instanceof YouTubeApiError ? err.reason || 'youtube_auth' : 'youtube_auth');
    }
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Unable to load YouTube creator account.',
      code: err instanceof YouTubeApiError ? err.reason : undefined,
    });
  }
});

creatorRouter.post('/publish/clip', async (req, res) => {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'YouTube session expired. Please sign in again.' });
    return;
  }

  let tempTrimPath: string | null = null;

  try {
    await verifyGoogleAccessTokenForService(token, 'youtube_publish');

    const body = (req.body || {}) as CreatorPublishClipRequest;
    if (!body.clipId || typeof body.clipId !== 'string') {
      res.status(400).json({ error: 'A generated clip must be selected.' });
      return;
    }

    const found = await projectStore.findClipById(body.clipId);
    if (!found) {
      res.status(404).json({ error: 'Selected clip was not found.' });
      return;
    }

    const { project, clip } = found;
    const channel = await fetchMyYouTubeChannel(token);
    if (!channel) {
      res.status(400).json({
        error:
          'No YouTube channel is associated with this Google account. Create a channel in YouTube Studio first.',
      });
      return;
    }

    // Ensure clean MP4 (zero burned-in captions)
    const cleanHq = await ensureHighQualitySubtitledFile(clip.id, false);
    let uploadFilePath = cleanHq.filePath;
    let srtOffsetSec = clip.startSec;
    let srtTranscript = clip.transcript;

    // Optional quick trim relative to the clip's own timeline (0..clip.durationSec)
    const hasCustomTrim =
      typeof body.trimStartSec === 'number' &&
      typeof body.trimEndSec === 'number' &&
      (body.trimStartSec > 0.25 || body.trimEndSec < clip.durationSec - 0.25);

    if (hasCustomTrim) {
      const startRel = Math.max(0, Math.min(clip.durationSec - 1, Number(body.trimStartSec)));
      const endRel = Math.max(
        startRel + 1,
        Math.min(clip.durationSec, startRel + MAX_CLIP_DURATION_SECONDS, Number(body.trimEndSec))
      );

      tempTrimPath = await trimVideoSegmentForUpload({
        inputPath: cleanHq.filePath,
        startSec: startRel,
        endSec: endRel,
        tempId: uuidv4(),
      });
      uploadFilePath = tempTrimPath;

      const absStart = clip.startSec + startRel;
      const absEnd = clip.startSec + endRel;
      srtOffsetSec = absStart;
      srtTranscript = clip.transcript
        .filter((line) => line.endSec > absStart && line.startSec < absEnd)
        .map((line) => ({
          startSec: Math.max(absStart, line.startSec),
          endSec: Math.min(absEnd, line.endSec),
          text: line.text,
        }));
    }

    const title = (body.title || clip.title).trim().slice(0, 100);
    if (!title) {
      res.status(400).json({ error: 'Video title is required.' });
      return;
    }

    const uploaded = await uploadVideoResumable({
      accessToken: token,
      filePath: uploadFilePath,
      mimeType: 'video/mp4',
      title,
      description: body.description || '',
      tags: sanitizeTags(body.tags),
      categoryId: body.categoryId || '22',
      privacyStatus: sanitizePrivacy(body.privacyStatus),
      publishAt: body.publishAt,
      selfDeclaredMadeForKids: Boolean(body.selfDeclaredMadeForKids),
    });

    let srtAttached = false;
    let srtWarning: string | undefined;
    if (body.attachSrt !== false) {
      const srtContent = buildSrtContent(srtTranscript, srtOffsetSec, title);
      const capResult = await uploadCaptionSrt({
        accessToken: token,
        videoId: uploaded.videoId,
        srtContent,
      });
      srtAttached = capResult.ok;
      srtWarning = capResult.warning;
    }

    let playlistWarning: string | undefined;
    if (body.playlistId && body.playlistId.trim()) {
      const plResult = await addVideoToPlaylist({
        accessToken: token,
        playlistId: body.playlistId.trim(),
        videoId: uploaded.videoId,
      });
      playlistWarning = plResult.warning;
    }

    const record: CreatorPublishRecord = {
      id: uuidv4(),
      sourceType: 'clip',
      sourceClipId: clip.id,
      projectId: project.id,
      projectTitle: project.title,
      youtubeVideoId: uploaded.videoId,
      youtubeWatchUrl: `https://youtu.be/${uploaded.videoId}`,
      youtubeStudioUrl: `https://studio.youtube.com/video/${uploaded.videoId}/edit`,
      channelId: channel.channelId,
      channelTitle: channel.title,
      title: uploaded.title,
      privacyStatus: uploaded.privacyStatus,
      publishAt: uploaded.publishAt,
      srtAttached,
      srtWarning,
      playlistId: body.playlistId?.trim() || undefined,
      playlistTitle: body.playlistTitle?.trim() || undefined,
      playlistWarning,
      publishedAt: new Date().toISOString(),
    };

    await publishStore.addRecord(record);
    res.status(201).json({ record });
  } catch (err) {
    if (err instanceof GoogleAuthPolicyError) {
      res.status(err.status).json({
        error: err.message,
        code: err.code,
        recoveryAction: err.recoveryAction,
      });
      return;
    }
    const status = err instanceof YouTubeApiError ? err.status : 500;
    if (status === 401 || status === 403) {
      invalidateVerifiedTokenCache(token);
      recordAuthFailure(token, err instanceof YouTubeApiError ? err.reason || 'youtube_auth' : 'youtube_auth');
    }
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Failed to publish clip to YouTube.',
      code: err instanceof YouTubeApiError ? err.reason : undefined,
    });
  } finally {
    if (tempTrimPath) {
      await fsPromises.unlink(tempTrimPath).catch(() => undefined);
    }
  }
});

creatorRouter.post(
  '/publish/upload',
  directUpload.fields([
    { name: 'video', maxCount: 1 },
    { name: 'srt', maxCount: 1 },
  ]),
  async (req, res) => {
    const token = extractBearerToken(req);
    const files = (req.files || {}) as Record<string, Express.Multer.File[]>;
    const videoFile = files.video?.[0];
    const srtFile = files.srt?.[0];
    let tempTrimPath: string | null = null;

    try {
      if (!token) {
        res.status(401).json({ error: 'YouTube session expired. Please sign in again.' });
        return;
      }

      await verifyGoogleAccessTokenForService(token, 'youtube_publish');

      if (!videoFile) {
        res.status(400).json({ error: 'Please select a video file to upload.' });
        return;
      }

      const channel = await fetchMyYouTubeChannel(token);
      if (!channel) {
        res.status(400).json({
          error:
            'No YouTube channel is associated with this Google account. Create a channel in YouTube Studio first.',
        });
        return;
      }

      const body = (req.body || {}) as Record<string, string | undefined>;
      const title = (body.title || path.parse(videoFile.originalname).name)
        .trim()
        .slice(0, 100);
      if (!title) {
        res.status(400).json({ error: 'Video title is required.' });
        return;
      }

      let uploadFilePath = videoFile.path;
      let uploadMime = videoFile.mimetype || 'video/mp4';

      const trimStart = body.trimStartSec !== undefined ? Number(body.trimStartSec) : NaN;
      const trimEnd = body.trimEndSec !== undefined ? Number(body.trimEndSec) : NaN;
      if (Number.isFinite(trimStart) && Number.isFinite(trimEnd) && trimEnd > trimStart) {
        tempTrimPath = await trimVideoSegmentForUpload({
          inputPath: videoFile.path,
          startSec: trimStart,
          endSec: trimEnd,
          tempId: uuidv4(),
        });
        uploadFilePath = tempTrimPath;
        uploadMime = 'video/mp4';
      }

      const uploaded = await uploadVideoResumable({
        accessToken: token,
        filePath: uploadFilePath,
        mimeType: uploadMime,
        title,
        description: body.description || '',
        tags: sanitizeTags(body.tags),
        categoryId: body.categoryId || '22',
        privacyStatus: sanitizePrivacy(body.privacyStatus),
        publishAt: body.publishAt || undefined,
        selfDeclaredMadeForKids: body.selfDeclaredMadeForKids === 'true',
      });

      let srtAttached = false;
      let srtWarning: string | undefined;
      if (srtFile && body.attachSrt !== 'false') {
        const srtContent = await fsPromises.readFile(srtFile.path, 'utf8');
        const capResult = await uploadCaptionSrt({
          accessToken: token,
          videoId: uploaded.videoId,
          srtContent,
        });
        srtAttached = capResult.ok;
        srtWarning = capResult.warning;
      }

      let playlistWarning: string | undefined;
      if (body.playlistId && body.playlistId.trim()) {
        const plResult = await addVideoToPlaylist({
          accessToken: token,
          playlistId: body.playlistId.trim(),
          videoId: uploaded.videoId,
        });
        playlistWarning = plResult.warning;
      }

      const record: CreatorPublishRecord = {
        id: uuidv4(),
        sourceType: 'upload',
        youtubeVideoId: uploaded.videoId,
        youtubeWatchUrl: `https://youtu.be/${uploaded.videoId}`,
        youtubeStudioUrl: `https://studio.youtube.com/video/${uploaded.videoId}/edit`,
        channelId: channel.channelId,
        channelTitle: channel.title,
        title: uploaded.title,
        privacyStatus: uploaded.privacyStatus,
        publishAt: uploaded.publishAt,
        srtAttached,
        srtWarning,
        playlistId: body.playlistId?.trim() || undefined,
        playlistTitle: body.playlistTitle?.trim() || undefined,
        playlistWarning,
        publishedAt: new Date().toISOString(),
      };

      await publishStore.addRecord(record);
      res.status(201).json({ record });
    } catch (err) {
      if (err instanceof GoogleAuthPolicyError) {
        res.status(err.status).json({
          error: err.message,
          code: err.code,
          recoveryAction: err.recoveryAction,
        });
        return;
      }
      const status = err instanceof YouTubeApiError ? err.status : 500;
      if (token && (status === 401 || status === 403)) {
        invalidateVerifiedTokenCache(token);
        recordAuthFailure(token, err instanceof YouTubeApiError ? err.reason || 'youtube_auth' : 'youtube_auth');
      }
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Failed to upload video to YouTube.',
        code: err instanceof YouTubeApiError ? err.reason : undefined,
      });
    } finally {
      if (videoFile?.path) {
        await fsPromises.unlink(videoFile.path).catch(() => undefined);
      }
      if (srtFile?.path) {
        await fsPromises.unlink(srtFile.path).catch(() => undefined);
      }
      if (tempTrimPath) {
        await fsPromises.unlink(tempTrimPath).catch(() => undefined);
      }
    }
  }
);
