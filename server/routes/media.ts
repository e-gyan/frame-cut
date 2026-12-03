import { ZipArchive } from 'archiver';
import { Router, type Request, type Response } from 'express';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import type {
  BulkZipExportRequest,
  WhatsAppExportPackage,
  WhatsAppExportRequest,
} from '../../shared/types.ts';
import { CLIPS_DIR, SOURCES_DIR, THUMBNAILS_DIR } from '../config/constants.ts';
import {
  buildSrtContent,
  renderHighQualitySubtitledMp4,
} from '../services/mediaProcessor.ts';
import { projectStore } from '../repositories/projectRepository.ts';

async function streamFileWithRange(
  req: Request,
  res: Response,
  filePath: string,
  mimeType: string
): Promise<void> {
  const stat = await fsPromises.stat(filePath);
  const fileSize = stat.size;
  const range = req.headers.range;

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;

    if (Number.isNaN(start) || start >= fileSize || end >= fileSize) {
      res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
      return;
    }

    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': mimeType,
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    'Content-Length': fileSize,
    'Content-Type': mimeType,
    'Accept-Ranges': 'bytes',
  });
  fs.createReadStream(filePath).pipe(res);
}

function slugifyFileName(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'clip'
  );
}

function getPublicOrigin(req: Request): string {
  const configured = process.env.APP_URL?.trim();
  if (configured && configured.startsWith('http') && !configured.includes('MY_APP_URL')) {
    return configured.replace(/\/+$/, '');
  }
  const proto = (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim() || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string)?.split(',')[0]?.trim() || req.get('host') || 'localhost:3000';
  return `${proto}://${host}`;
}

/**
 * Ensures a high-quality MP4 with a selectable soft mov_text SRT subtitle track exists on disk.
 * Defaults to clean video (burnCaptions = false) so players pick up the SRT track without hard-coded text.
 */
export async function ensureHighQualitySubtitledFile(
  clipId: string,
  burnCaptions = false
): Promise<{
  filePath: string;
  fileName: string;
  fileSizeBytes: number;
  title: string;
}> {
  const found = await projectStore.findClipById(clipId);
  if (!found) {
    throw new Error('Clip not found.');
  }

  const { project, clip } = found;
  const expectedFileName = burnCaptions
    ? `${clip.id}-hq-burned-v2.mp4`
    : `${clip.id}-clean-v2.mp4`;

  if (clip.hqSubtitledFileName === expectedFileName) {
    const cachedPath = path.join(CLIPS_DIR, clip.hqSubtitledFileName);
    try {
      const stat = await fsPromises.stat(cachedPath);
      return {
        filePath: cachedPath,
        fileName: clip.hqSubtitledFileName,
        fileSizeBytes: stat.size,
        title: clip.title,
      };
    } catch {
      // Cache missing on disk, regenerate below
    }
  }

  const sourcePath = project.sourceFileName
    ? path.join(SOURCES_DIR, project.sourceFileName)
    : undefined;

  const rendered = await renderHighQualitySubtitledMp4({
    clipId: clip.id,
    title: clip.title,
    startSec: clip.startSec,
    endSec: clip.endSec,
    aspectRatio: clip.aspectRatio,
    transcript: clip.transcript,
    sourcePath,
    sourceWidth: project.metadata.width,
    sourceHeight: project.metadata.height,
    hasAudio: project.metadata.hasAudio,
    thumbnailUrl: project.metadata.thumbnailUrl,
    youtubeVideoId: project.metadata.youtubeVideoId,
    burnCaptions,
  });

  await projectStore.updateProject(project.id, (p) => ({
    ...p,
    clips: p.clips.map((c) =>
      c.id === clip.id
        ? {
            ...c,
            hqSubtitledFileName: rendered.hqFileName,
            hqSubtitledSizeBytes: rendered.fileSizeBytes,
          }
        : c
    ),
  }));

  return {
    filePath: path.join(CLIPS_DIR, rendered.hqFileName),
    fileName: rendered.hqFileName,
    fileSizeBytes: rendered.fileSizeBytes,
    title: clip.title,
  };
}

export const mediaRouter = Router();

/**
 * Bulk downloads multiple selected clips as a streamed ZIP archive containing
 * each clip's .mp4 video file and matching .srt subtitle file.
 */
mediaRouter.post('/clips/bulk-zip', async (req, res) => {
  try {
    const body = (req.body || {}) as BulkZipExportRequest;
    const rawIds = Array.isArray(body.clipIds) ? body.clipIds : [];
    const uniqueIds = Array.from(
      new Set(rawIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))
    ).slice(0, 25);

    if (uniqueIds.length === 0) {
      res.status(400).json({ error: 'Select at least one clip to export.' });
      return;
    }

    const preferHq = body.includeHqSubtitled !== false;
    const burnCaptions = body.burnCaptions === true;
    const resolvedEntries: Array<{
      projectTitle: string;
      clipIndex: number;
      clipTitle: string;
      mp4Path: string;
      srtContent: string;
    }> = [];

    for (const clipId of uniqueIds) {
      const found = await projectStore.findClipById(clipId);
      if (!found) continue;
      const { project, clip } = found;

      let mp4Path: string | null = null;
      if (!preferHq && clip.fileName) {
        const previewPath = path.join(CLIPS_DIR, clip.fileName);
        if (fs.existsSync(previewPath)) {
          mp4Path = previewPath;
        }
      }

      if (!mp4Path) {
        const hq = await ensureHighQualitySubtitledFile(clip.id, burnCaptions);
        mp4Path = hq.filePath;
      }

      const srtContent = buildSrtContent(clip.transcript, clip.startSec, clip.title);
      resolvedEntries.push({
        projectTitle: project.title,
        clipIndex: clip.index,
        clipTitle: clip.title,
        mp4Path,
        srtContent,
      });
    }

    if (resolvedEntries.length === 0) {
      res.status(404).json({ error: 'None of the selected clips were found.' });
      return;
    }

    const distinctProjects = new Set(resolvedEntries.map((e) => e.projectTitle));
    const useFolders = distinctProjects.size > 1;
    const dateStamp = new Date().toISOString().slice(0, 10);
    const zipName = `framecut-clips-${dateStamp}.zip`;

    const archive = new ZipArchive({ zlib: { level: 6 } });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${zipName}"`);

    archive.on('error', (err: Error) => {
      console.error('[mediaRouter] Bulk ZIP archive error:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to build ZIP archive.' });
      } else {
        res.end();
      }
    });

    archive.pipe(res);

    const usedBaseNames = new Set<string>();
    for (const entry of resolvedEntries) {
      const prefix = String(entry.clipIndex).padStart(2, '0');
      const clipSlug = slugifyFileName(entry.clipTitle);
      const folderPrefix = useFolders ? `${slugifyFileName(entry.projectTitle)}/` : '';
      let baseName = `${folderPrefix}${prefix}-${clipSlug}`;
      let suffix = 2;
      while (usedBaseNames.has(baseName)) {
        baseName = `${folderPrefix}${prefix}-${clipSlug}-${suffix}`;
        suffix += 1;
      }
      usedBaseNames.add(baseName);

      archive.file(entry.mp4Path, { name: `${baseName}.mp4` });
      archive.append(entry.srtContent, { name: `${baseName}.srt` });
    }

    await archive.finalize();
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to create bulk ZIP export.',
      });
    }
  }
});

mediaRouter.get('/clips/:clipId/stream', async (req, res) => {
  try {
    const found = await projectStore.findClipById(req.params.clipId);
    const activeFile = found?.clip.fileName || found?.clip.hqSubtitledFileName;
    if (!found || !activeFile) {
      res.status(404).json({ error: 'Rendered clip file not found.' });
      return;
    }
    const filePath = path.join(CLIPS_DIR, activeFile);
    await streamFileWithRange(req, res, filePath, 'video/mp4');
  } catch {
    res.status(404).json({ error: 'Clip stream unavailable.' });
  }
});

mediaRouter.get('/clips/:clipId/download', async (req, res) => {
  try {
    const found = await projectStore.findClipById(req.params.clipId);
    if (!found || !found.clip.fileName) {
      res.status(404).json({ error: 'Rendered clip file not found.' });
      return;
    }
    const filePath = path.join(CLIPS_DIR, found.clip.fileName);
    const downloadName = `${slugifyFileName(found.clip.title)}.mp4`;
    res.download(filePath, downloadName);
  } catch {
    res.status(404).json({ error: 'Clip download unavailable.' });
  }
});

/**
 * Generates (or serves cached) clean high-quality MP4 with soft embedded mov_text SRT track.
 * Pass ?burn=true only if hard-coded captions are explicitly requested.
 */
mediaRouter.get('/clips/:clipId/download-hq', async (req, res) => {
  try {
    const burn = req.query.burn === 'true';
    const hq = await ensureHighQualitySubtitledFile(req.params.clipId, burn);
    const downloadName = `${slugifyFileName(hq.title)}.mp4`;
    res.download(hq.filePath, downloadName);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to prepare high-quality MP4.',
    });
  }
});

/**
 * Prepares a WhatsApp distribution package:
 * - High-quality MP4 with embedded SRT + burned-in captions
 * - Formatted WhatsApp message with social caption, hashtags, and direct HQ MP4 download URL
 */
mediaRouter.post('/clips/:clipId/whatsapp-package', async (req, res) => {
  try {
    const found = await projectStore.findClipById(req.params.clipId);
    if (!found) {
      res.status(404).json({ error: 'Clip not found.' });
      return;
    }

    const { project, clip } = found;
    const body = (req.body || {}) as WhatsAppExportRequest;
    const platform = body.platform || clip.recommendedPlatform;
    const copy = clip.socialCopy[platform] || clip.socialCopy[clip.recommendedPlatform];

    const title = body.title?.trim() || clip.title;
    const caption = body.caption?.trim() || copy?.caption || clip.summary || clip.hook;
    const hashtags =
      Array.isArray(body.hashtags) && body.hashtags.length > 0
        ? body.hashtags.map((h) => (h.startsWith('#') ? h : `#${h}`))
        : copy?.hashtags || [];

    const hq = await ensureHighQualitySubtitledFile(clip.id);
    const hqDownloadUrl = `/api/media/clips/${encodeURIComponent(clip.id)}/download-hq`;
    const hqPublicDownloadUrl = `${getPublicOrigin(req)}${hqDownloadUrl}`;

    const ytId = project.metadata.youtubeVideoId;
    const youtubeClipUrl = ytId
      ? `https://www.youtube.com/embed/${encodeURIComponent(ytId)}?start=${Math.max(
          0,
          Math.floor(clip.startSec)
        )}&end=${Math.max(Math.floor(clip.startSec) + 1, Math.ceil(clip.endSec))}&autoplay=1&rel=0`
      : undefined;

    const messageParts = [
      `*${title}*`,
      '',
      caption,
      hashtags.length > 0 ? '' : null,
      hashtags.length > 0 ? hashtags.join(' ') : null,
      '',
      youtubeClipUrl ? `Watch exact YouTube clip: ${youtubeClipUrl}` : null,
      `HD MP4 (with SRT subtitles embedded): ${hqPublicDownloadUrl}`,
    ].filter((part): part is string => part !== null);

    const whatsappText = messageParts.join('\n');
    const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(whatsappText)}`;

    const payload: WhatsAppExportPackage = {
      clipId: clip.id,
      title,
      caption,
      hashtags,
      whatsappText,
      whatsappUrl,
      youtubeClipUrl,
      hqDownloadUrl,
      hqPublicDownloadUrl,
      hqFileSizeBytes: hq.fileSizeBytes,
      srtEmbedded: true,
    };

    res.json(payload);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to prepare WhatsApp export package.',
    });
  }
});

mediaRouter.get('/clips/:clipId/captions.srt', async (req, res) => {
  const found = await projectStore.findClipById(req.params.clipId);
  if (!found) {
    res.status(404).json({ error: 'Clip not found.' });
    return;
  }
  const srt = buildSrtContent(found.clip.transcript, found.clip.startSec, found.clip.title);
  const fileName = `${slugifyFileName(found.clip.title)}.srt`;
  res.setHeader('Content-Type', 'application/x-subrip; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.send(srt);
});

mediaRouter.get('/clips/:clipId/thumbnail', async (req, res) => {
  try {
    const found = await projectStore.findClipById(req.params.clipId);
    if (!found || !found.clip.thumbnailFileName) {
      res.status(404).end();
      return;
    }
    const thumbPath = path.join(THUMBNAILS_DIR, found.clip.thumbnailFileName);
    res.sendFile(thumbPath);
  } catch {
    res.status(404).end();
  }
});

mediaRouter.get('/sources/:projectId/stream', async (req, res) => {
  try {
    const project = await projectStore.getProject(req.params.projectId);
    if (!project || !project.sourceFileName) {
      res.status(404).json({ error: 'Source video not found.' });
      return;
    }
    const filePath = path.join(SOURCES_DIR, project.sourceFileName);
    await streamFileWithRange(
      req,
      res,
      filePath,
      project.sourceMimeType || 'video/mp4'
    );
  } catch {
    res.status(404).json({ error: 'Source stream unavailable.' });
  }
});
