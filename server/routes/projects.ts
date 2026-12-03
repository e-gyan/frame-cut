import { Router } from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import { v4 as uuidv4 } from 'uuid';
import type {
  AddMoreClipsRequest,
  ClipPreferences,
  ClipTone,
  GeminiModelId,
  GeminiThinkingLevel,
  PipelineEvent,
  UpdateClipRequest,
  VideoProject,
} from '../../shared/types.ts';
import {
  ALL_CLIP_TONES,
  DEFAULT_GEMINI_MODEL,
  GEMINI_MODEL_OPTIONS,
  MAX_CLIP_DURATION_SECONDS,
  MIN_CLIP_DURATION_SECONDS,
  resolveCompatibleThinkingLevel,
} from '../../shared/types.ts';
import {
  CLIPS_DIR,
  MAX_UPLOAD_BYTES,
  SOURCES_DIR,
  SUPPORTED_VIDEO_MIME_TYPES,
  THUMBNAILS_DIR,
  ensureStorageDirectories,
} from '../config/constants.ts';
import { projectStore } from '../repositories/projectRepository.ts';
import { jobOrchestrator } from '../pipeline/jobOrchestrator.ts';
import {
  analyzeClipSentimentWithGemini,
  generateAdditionalClipsWithGemini,
  syncSegmentTranscript,
} from '../services/videoIntelligence.ts';

ensureStorageDirectories();

const uploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, SOURCES_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname) || '.mp4';
    cb(null, `${uuidv4()}${ext}`);
  },
});

const uploadMiddleware = multer({
  storage: uploadStorage,
  limits: { fileSize: MAX_UPLOAD_BYTES },
  fileFilter: (_req, file, cb) => {
    if (
      SUPPORTED_VIDEO_MIME_TYPES.has(file.mimetype) ||
      /\.(mp4|mov|webm|mkv|m4v|mp3|wav|m4a)$/i.test(file.originalname)
    ) {
      cb(null, true);
    } else {
      cb(new Error('Unsupported media format. Upload MP4, MOV, WebM, MKV, MP3, or WAV.'));
    }
  },
});

const VALID_TONES = new Set<ClipTone>(ALL_CLIP_TONES);
const VALID_MODELS = new Set<GeminiModelId>(GEMINI_MODEL_OPTIONS.map((m) => m.id));
const VALID_THINKING_LEVELS = new Set<GeminiThinkingLevel>([
  'MINIMAL',
  'LOW',
  'MEDIUM',
  'HIGH',
  'XHIGH',
]);

function sanitizeTones(rawTones: unknown, rawSingleTone?: unknown): ClipTone[] {
  const collected: ClipTone[] = [];
  if (Array.isArray(rawTones)) {
    for (const item of rawTones) {
      if (typeof item === 'string' && VALID_TONES.has(item as ClipTone) && !collected.includes(item as ClipTone)) {
        collected.push(item as ClipTone);
      }
    }
  }
  if (collected.length === 0 && typeof rawSingleTone === 'string' && VALID_TONES.has(rawSingleTone as ClipTone)) {
    collected.push(rawSingleTone as ClipTone);
  }
  return collected;
}

function sanitizePreferences(raw: unknown): ClipPreferences {
  const input = (typeof raw === 'string' ? JSON.parse(raw) : raw || {}) as Partial<ClipPreferences>;
  const rawMax = Number(input.maxClipDurationSec);
  const maxDur =
    Number.isFinite(rawMax) && rawMax > 0
      ? Math.min(MAX_CLIP_DURATION_SECONDS, Math.max(15, Math.round(rawMax)))
      : undefined;
  const clipCountMode = input.clipCountMode === 'custom' ? 'custom' : 'auto';
  const targetClipCount = Math.min(12, Math.max(1, Number(input.targetClipCount) || 4));
  const aspectRatio =
    input.aspectRatio === '9:16' || input.aspectRatio === '1:1' || input.aspectRatio === '16:9'
      ? input.aspectRatio
      : undefined;
  const tones = sanitizeTones(input.tones, input.tone);
  const targetPlatforms = Array.isArray(input.targetPlatforms)
    ? input.targetPlatforms.filter(
        (p): p is ClipPreferences['targetPlatforms'][number] =>
          typeof p === 'string' &&
          ['youtube_shorts', 'tiktok', 'instagram_reels', 'linkedin', 'x'].includes(p)
      )
    : [];
  const geminiModel: GeminiModelId =
    typeof input.geminiModel === 'string' && VALID_MODELS.has(input.geminiModel as GeminiModelId)
      ? (input.geminiModel as GeminiModelId)
      : DEFAULT_GEMINI_MODEL;
  const rawThinking =
    typeof input.thinkingLevel === 'string' &&
    VALID_THINKING_LEVELS.has(input.thinkingLevel as GeminiThinkingLevel)
      ? (input.thinkingLevel as GeminiThinkingLevel)
      : undefined;
  const thinkingLevel = resolveCompatibleThinkingLevel(geminiModel, rawThinking);

  return {
    clipCountMode,
    targetClipCount,
    maxClipDurationSec: maxDur,
    aspectRatio,
    targetPlatforms,
    tone: tones[0],
    tones,
    focusPrompt: typeof input.focusPrompt === 'string' ? input.focusPrompt.slice(0, 400) : '',
    geminiModel,
    thinkingLevel,
  };
}

export const projectsRouter = Router();

projectsRouter.get('/', async (_req, res) => {
  try {
    const projects = await projectStore.listProjects();
    res.json({ projects });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list projects.' });
  }
});

projectsRouter.get('/:id', async (req, res) => {
  try {
    const project = await projectStore.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    res.json({ project });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load project.' });
  }
});

/**
 * Server-Sent Events endpoint streaming live pipeline stage transitions for a project.
 */
projectsRouter.get('/:id/events', async (req, res) => {
  const project = await projectStore.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (payload: PipelineEvent) => {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  sendEvent({
    projectId: project.id,
    stage: project.stage,
    stageMessage: project.stageMessage,
    progressPercent: project.progressPercent,
    isRateLimited: project.isRateLimited,
    errorMessage: project.errorMessage,
    project,
  });

  if (project.stage === 'ready' || project.stage === 'error' || project.stage === 'stopped') {
    res.end();
    return;
  }

  const unsubscribe = jobOrchestrator.subscribe(project.id, (event) => {
    sendEvent(event);
    if (event.stage === 'ready' || event.stage === 'error' || event.stage === 'stopped') {
      unsubscribe();
      res.end();
    }
  });

  req.on('close', () => {
    unsubscribe();
  });
});

projectsRouter.post('/:id/pause', async (req, res) => {
  try {
    const project = await jobOrchestrator.pauseProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    res.json({ project });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to pause generation.' });
  }
});

projectsRouter.post('/:id/resume', async (req, res) => {
  try {
    const project = await jobOrchestrator.resumeProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    res.json({ project });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to resume generation.' });
  }
});

projectsRouter.post('/:id/stop', async (req, res) => {
  try {
    const project = await jobOrchestrator.stopProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    res.json({ project });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to stop generation.' });
  }
});

projectsRouter.post('/:id/retry', async (req, res) => {
  try {
    const project = await jobOrchestrator.retryFromCheckpoint(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    res.json({ project });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to resume project.' });
  }
});

projectsRouter.post('/upload', uploadMiddleware.single('video'), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Please attach a video file to upload.' });
      return;
    }

    const preferences = sanitizePreferences(req.body.preferences);
    const projectId = uuidv4();
    const now = new Date().toISOString();
    const baseName = path.basename(req.file.originalname, path.extname(req.file.originalname));
    const title = (typeof req.body.title === 'string' && req.body.title.trim()) || baseName || 'Uploaded Video';

    const project: VideoProject = {
      id: projectId,
      title,
      sourceType: 'upload',
      sourceFileName: req.file.filename,
      sourceMimeType: req.file.mimetype,
      stage: 'queued',
      stageMessage: 'Upload received, starting pipeline',
      progressPercent: 5,
      metadata: { durationSec: 0, mimeType: req.file.mimetype },
      preferences,
      clips: [],
      createdAt: now,
      updatedAt: now,
    };

    await projectStore.saveProject(project);
    void jobOrchestrator.startUploadedFilePipeline(projectId, req.file.path, req.file.mimetype);

    res.status(201).json({ project });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Upload failed.' });
  }
});

projectsRouter.post('/url', async (req, res) => {
  try {
    const { url, title, preferences: rawPrefs } = req.body as {
      url?: string;
      title?: string;
      preferences?: unknown;
    };

    if (!url || !url.trim()) {
      res.status(400).json({ error: 'Please provide a valid video URL.' });
      return;
    }

    const preferences = sanitizePreferences(rawPrefs);
    const projectId = uuidv4();
    const now = new Date().toISOString();

    const project: VideoProject = {
      id: projectId,
      title: title?.trim() || 'Video from URL',
      sourceType: 'youtube',
      sourceUrl: url.trim(),
      stage: 'queued',
      stageMessage: 'URL queued for inspection',
      progressPercent: 5,
      metadata: { durationSec: 0 },
      preferences,
      clips: [],
      createdAt: now,
      updatedAt: now,
    };

    await projectStore.saveProject(project);
    void jobOrchestrator.startUrlPipeline(projectId);

    res.status(201).json({ project });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to start URL job.' });
  }
});

projectsRouter.post('/transcript', async (req, res) => {
  try {
    const { title, transcriptText, sourceUrl, preferences: rawPrefs } = req.body as {
      title?: string;
      transcriptText?: string;
      sourceUrl?: string;
      preferences?: unknown;
    };

    if (!transcriptText || transcriptText.trim().length < 40) {
      res.status(400).json({
        error: 'Please paste at least 40 characters of transcript or video notes.',
      });
      return;
    }

    const preferences = sanitizePreferences(rawPrefs);
    const projectId = uuidv4();
    const now = new Date().toISOString();

    const project: VideoProject = {
      id: projectId,
      title: title?.trim() || 'Transcript Clip Session',
      sourceType: 'transcript',
      sourceUrl: sourceUrl?.trim() || undefined,
      transcriptText: transcriptText.trim(),
      stage: 'queued',
      stageMessage: 'Transcript queued for analysis',
      progressPercent: 10,
      metadata: { durationSec: 0 },
      preferences,
      clips: [],
      createdAt: now,
      updatedAt: now,
    };

    await projectStore.saveProject(project);
    void jobOrchestrator.startTranscriptPipeline(projectId);

    res.status(201).json({ project });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to analyze transcript.',
    });
  }
});

/**
 * Generates additional clips on demand from an existing project without full re-ingestion.
 */
projectsRouter.post('/:id/clips/more', async (req, res) => {
  try {
    const project = await projectStore.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    const body = (req.body || {}) as AddMoreClipsRequest;
    const count = Math.min(6, Math.max(1, Number(body.count) || 2));

    let customStart: number | undefined;
    let customEnd: number | undefined;
    if (typeof body.startSec === 'number' && typeof body.endSec === 'number') {
      customStart = Math.max(0, Math.round(body.startSec));
      customEnd = Math.round(body.endSec);
      const dur = customEnd - customStart;
      if (dur < MIN_CLIP_DURATION_SECONDS) {
        res.status(400).json({
          error: `Clip must be at least ${MIN_CLIP_DURATION_SECONDS} seconds long.`,
        });
        return;
      }
      if (dur > MAX_CLIP_DURATION_SECONDS) {
        res.status(400).json({
          error: 'Clips cannot exceed 5 minutes (300 seconds).',
        });
        return;
      }
    }

    const requestedTones = Array.isArray(body.tones) && body.tones.length > 0
      ? sanitizeTones(body.tones)
      : undefined;

    const { clips: addedClips, generationStats } = await generateAdditionalClipsWithGemini({
      project,
      count,
      focusPrompt: body.focusPrompt,
      maxClipDurationSec: body.maxClipDurationSec,
      tones: requestedTones,
      customStartSec: customStart,
      customEndSec: customEnd,
    });

    if (addedClips.length === 0) {
      res.status(400).json({
        error: 'Could not find additional distinct segments in this video.',
      });
      return;
    }

    const updatedProject = await projectStore.updateProject(project.id, (p) => ({
      ...p,
      clips: [...p.clips, ...addedClips],
      generationStats,
    }));

    // Kick off non-blocking preview MP4 render for newly added clips if local source exists
    if (project.sourceFileName) {
      void jobOrchestrator.renderNewClipsInBackground(
        project.id,
        addedClips.map((c) => c.id)
      );
    }

    res.status(201).json({
      project: updatedProject,
      addedClips,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to generate more clips.',
    });
  }
});

projectsRouter.patch('/:id/clips/:clipId', async (req, res) => {
  try {
    const body = req.body as UpdateClipRequest;
    const project = await projectStore.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    const targetClip = project.clips.find((c) => c.id === req.params.clipId);
    if (!targetClip) {
      res.status(404).json({ error: 'Clip not found.' });
      return;
    }

    const nextStart =
      typeof body.startSec === 'number' ? Math.max(0, Math.round(body.startSec)) : targetClip.startSec;
    const nextEnd =
      typeof body.endSec === 'number' ? Math.round(body.endSec) : targetClip.endSec;

    if (nextEnd <= nextStart) {
      res.status(400).json({ error: 'End time must be greater than start time.' });
      return;
    }

    const nextDuration = nextEnd - nextStart;
    if (nextDuration < MIN_CLIP_DURATION_SECONDS) {
      res.status(400).json({
        error: `Clip must be at least ${MIN_CLIP_DURATION_SECONDS} seconds long.`,
      });
      return;
    }
    if (nextDuration > MAX_CLIP_DURATION_SECONDS) {
      res.status(400).json({
        error: 'Clips cannot exceed 5 minutes (300 seconds).',
      });
      return;
    }

    const timingChanged =
      nextStart !== targetClip.startSec || nextEnd !== targetClip.endSec;
    const aspectChanged = Boolean(body.aspectRatio && body.aspectRatio !== targetClip.aspectRatio);

    // Automatically synchronize segment transcript when start or end time changes
    let nextTranscript = targetClip.transcript;
    if (timingChanged) {
      nextTranscript = await syncSegmentTranscript({
        project,
        clip: targetClip,
        startSec: nextStart,
        endSec: nextEnd,
      });
    }

    // Invalidate any cached HQ subtitled MP4 when timing or aspect changes
    if ((timingChanged || aspectChanged) && targetClip.hqSubtitledFileName) {
      await fs
        .unlink(path.join(CLIPS_DIR, targetClip.hqSubtitledFileName))
        .catch(() => undefined);
    }

    const updatedProject = await projectStore.updateProject(project.id, (p) => ({
      ...p,
      clips: p.clips.map((c) => {
        if (c.id !== targetClip.id) return c;
        return {
          ...c,
          title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : c.title,
          hook: typeof body.hook === 'string' ? body.hook.trim() : c.hook,
          summary: typeof body.summary === 'string' ? body.summary.trim() : c.summary,
          startSec: nextStart,
          endSec: nextEnd,
          durationSec: nextDuration,
          aspectRatio: body.aspectRatio || c.aspectRatio,
          transcript: nextTranscript,
          hqSubtitledFileName:
            timingChanged || aspectChanged ? undefined : c.hqSubtitledFileName,
          hqSubtitledSizeBytes:
            timingChanged || aspectChanged ? undefined : c.hqSubtitledSizeBytes,
          sentimentAnalysis: timingChanged ? undefined : c.sentimentAnalysis,
          socialCopy: body.socialCopy
            ? { ...c.socialCopy, ...body.socialCopy }
            : c.socialCopy,
          updatedAt: new Date().toISOString(),
        };
      }),
    }));

    if ((body.reRender || timingChanged || aspectChanged) && project.sourceFileName) {
      await jobOrchestrator.reRenderSingleClip(project.id, targetClip.id);
    }

    const fresh = await projectStore.getProject(project.id);
    const clip =
      fresh?.clips.find((c) => c.id === targetClip.id) ||
      updatedProject?.clips.find((c) => c.id === targetClip.id);
    res.json({ project: fresh || updatedProject, clip });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update clip.' });
  }
});

/**
 * Analyzes emotional intensity and engagement probability for key moments inside a clip.
 * Returns cached analysis unless forceRefresh is true.
 */
projectsRouter.post('/:id/clips/:clipId/sentiment', async (req, res) => {
  try {
    const project = await projectStore.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    const targetClip = project.clips.find((c) => c.id === req.params.clipId);
    if (!targetClip) {
      res.status(404).json({ error: 'Clip not found.' });
      return;
    }

    const forceRefresh = Boolean((req.body as { forceRefresh?: boolean } | undefined)?.forceRefresh);
    if (targetClip.sentimentAnalysis && !forceRefresh) {
      res.json({
        project,
        clip: targetClip,
        sentimentAnalysis: targetClip.sentimentAnalysis,
      });
      return;
    }

    const sentimentAnalysis = await analyzeClipSentimentWithGemini({
      project,
      clip: targetClip,
    });

    const updatedProject = await projectStore.updateProject(project.id, (p) => ({
      ...p,
      clips: p.clips.map((c) =>
        c.id === targetClip.id
          ? {
              ...c,
              sentimentAnalysis,
              updatedAt: new Date().toISOString(),
            }
          : c
      ),
    }));

    const updatedClip =
      updatedProject?.clips.find((c) => c.id === targetClip.id) || {
        ...targetClip,
        sentimentAnalysis,
      };

    res.json({
      project: updatedProject || project,
      clip: updatedClip,
      sentimentAnalysis,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Sentiment analysis failed.',
    });
  }
});

projectsRouter.delete('/:id', async (req, res) => {
  try {
    const deleted = await projectStore.deleteProject(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    const filesToDelete: string[] = [];
    if (deleted.sourceFileName) {
      filesToDelete.push(path.join(SOURCES_DIR, deleted.sourceFileName));
    }
    for (const clip of deleted.clips) {
      if (clip.fileName) filesToDelete.push(path.join(CLIPS_DIR, clip.fileName));
      if (clip.hqSubtitledFileName) {
        filesToDelete.push(path.join(CLIPS_DIR, clip.hqSubtitledFileName));
      }
      if (clip.thumbnailFileName) {
        filesToDelete.push(path.join(THUMBNAILS_DIR, clip.thumbnailFileName));
      }
    }
    await Promise.all(
      filesToDelete.map((fp) => fs.unlink(fp).catch(() => undefined))
    );

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete project.' });
  }
});
