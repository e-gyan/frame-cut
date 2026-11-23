import { EventEmitter } from 'node:events';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import type {
  CompletedPipelineStage,
  PipelineEvent,
  PipelineStage,
  VideoClip,
  VideoProject,
} from '../../shared/types.ts';
import { CLIPS_DIR, MAX_FFMPEG_CONCURRENCY, SOURCES_DIR } from '../config/constants.ts';
import { projectStore } from '../repositories/projectRepository.ts';
import {
  downloadDirectVideoUrl,
  probeMediaFile,
  renderVideoClip,
} from '../services/mediaProcessor.ts';
import { inspectVideoUrl } from '../services/urlInspector.ts';
import {
  analyzeLocalVideoWithGemini,
  analyzeTranscriptWithGemini,
  analyzeUrlSourceWithGemini,
  parseTranscriptLines,
} from '../services/videoIntelligence.ts';

class PipelineStoppedError extends Error {
  constructor() {
    super('Generation stopped by user.');
    this.name = 'PipelineStoppedError';
  }
}

interface PipelineControlState {
  token: number;
  paused: boolean;
  stopped: boolean;
  lastActiveStage: PipelineStage;
  lastActiveMessage: string;
  lastActiveProgress: number;
  resumeResolvers: Array<() => void>;
}

function isRateLimitFailure(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /429|rate\s*limit|resource_exhausted|quota|too many requests/i.test(msg);
}

function formatPipelineError(err: unknown, fallback: string): {
  message: string;
  isRateLimited: boolean;
} {
  const isRateLimited = isRateLimitFailure(err);
  if (isRateLimited) {
    return {
      isRateLimited: true,
      message:
        'API rate limit reached. Wait a moment and click Continue from Here to resume without losing your source or options.',
    };
  }
  return {
    isRateLimited: false,
    message: err instanceof Error && err.message ? err.message : fallback,
  };
}

class JobOrchestrator {
  private emitter = new EventEmitter();
  private controls = new Map<string, PipelineControlState>();
  private tokenCounter = 1;

  subscribe(
    projectId: string,
    listener: (event: PipelineEvent) => void
  ): () => void {
    const channel = `project:${projectId}`;
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }

  private createControl(projectId: string): PipelineControlState {
    const prev = this.controls.get(projectId);
    if (prev) {
      prev.stopped = true;
      for (const resolve of prev.resumeResolvers) resolve();
      prev.resumeResolvers = [];
    }
    const state: PipelineControlState = {
      token: this.tokenCounter++,
      paused: false,
      stopped: false,
      lastActiveStage: 'queued',
      lastActiveMessage: 'Starting pipeline',
      lastActiveProgress: 5,
      resumeResolvers: [],
    };
    this.controls.set(projectId, state);
    return state;
  }

  private clearControlIfActive(projectId: string, token: number): void {
    const current = this.controls.get(projectId);
    if (current && current.token === token) {
      this.controls.delete(projectId);
    }
  }

  private buildStreamHooks(
    projectId: string,
    token: number,
    basePct: number,
    maxPct: number
  ) {
    return {
      shouldAbort: () => {
        const ctrl = this.controls.get(projectId);
        return !ctrl || ctrl.token !== token || ctrl.stopped;
      },
      onClipDiscovered: (count: number, latestTitle: string) => {
        const ctrl = this.controls.get(projectId);
        if (!ctrl || ctrl.token !== token || ctrl.stopped || ctrl.paused) return;
        const pct = Math.min(maxPct, basePct + count * 4);
        const safeTitle = latestTitle.length > 52 ? `${latestTitle.slice(0, 49)}...` : latestTitle;
        void this.emitStage(
          projectId,
          'analyzing',
          `Found clip ${count}: "${safeTitle}"`,
          pct
        );
      },
    };
  }

  private async checkpoint(projectId: string, token: number): Promise<void> {
    const ctrl = this.controls.get(projectId);
    if (!ctrl || ctrl.token !== token || ctrl.stopped) {
      throw new PipelineStoppedError();
    }
    while (ctrl.paused && !ctrl.stopped && ctrl.token === token) {
      await new Promise<void>((resolve) => {
        ctrl.resumeResolvers.push(resolve);
      });
    }
    if (ctrl.stopped || ctrl.token !== token) {
      throw new PipelineStoppedError();
    }
  }

  async pauseProject(projectId: string): Promise<VideoProject | undefined> {
    const ctrl = this.controls.get(projectId);
    const existing = await projectStore.getProject(projectId);
    if (!existing) return undefined;

    if (
      existing.stage === 'ready' ||
      existing.stage === 'error' ||
      existing.stage === 'stopped'
    ) {
      return existing;
    }

    if (ctrl && !ctrl.paused && !ctrl.stopped) {
      ctrl.paused = true;
    }

    return this.emitStage(
      projectId,
      'paused',
      'Generation paused — click Continue to resume right where you left off',
      existing.progressPercent
    );
  }

  async resumeProject(projectId: string): Promise<VideoProject | undefined> {
    const existing = await projectStore.getProject(projectId);
    if (!existing) return undefined;

    const ctrl = this.controls.get(projectId);
    if (ctrl && ctrl.paused && !ctrl.stopped) {
      ctrl.paused = false;
      const resolvers = ctrl.resumeResolvers.splice(0);
      for (const resolve of resolvers) resolve();

      return this.emitStage(
        projectId,
        ctrl.lastActiveStage === 'paused' ? 'analyzing' : ctrl.lastActiveStage,
        ctrl.lastActiveMessage || 'Resuming generation',
        ctrl.lastActiveProgress || existing.progressPercent
      );
    }

    // If control state is no longer live (e.g., server restarted or project stopped/errored), resume from checkpoint
    if (
      existing.stage === 'paused' ||
      existing.stage === 'stopped' ||
      existing.stage === 'error'
    ) {
      return this.retryFromCheckpoint(projectId);
    }

    return existing;
  }

  async stopProject(projectId: string): Promise<VideoProject | undefined> {
    const ctrl = this.controls.get(projectId);
    if (ctrl) {
      ctrl.stopped = true;
      ctrl.paused = false;
      const resolvers = ctrl.resumeResolvers.splice(0);
      for (const resolve of resolvers) resolve();
      this.controls.delete(projectId);
    }

    const existing = await projectStore.getProject(projectId);
    if (!existing) return undefined;
    if (existing.stage === 'ready') return existing;

    return this.emitStage(
      projectId,
      'stopped',
      'Generation stopped — your source and options are preserved',
      existing.progressPercent
    );
  }

  /**
   * Resumes a failed (e.g. rate-limited) or stopped project directly from its last completed stage
   * without losing uploaded files, source URLs, extracted captions, or user preferences.
   */
  async retryFromCheckpoint(projectId: string): Promise<VideoProject | undefined> {
    const existing = await projectStore.getProject(projectId);
    if (!existing) return undefined;
    if (existing.stage === 'ready') return existing;

    const updated = await this.emitStage(
      projectId,
      'queued',
      'Resuming from saved checkpoint...',
      Math.max(10, existing.progressPercent || 10),
      undefined,
      false
    );

    if (existing.sourceType === 'upload' && existing.sourceFileName) {
      const filePath = path.join(SOURCES_DIR, existing.sourceFileName);
      void this.startUploadedFilePipeline(
        projectId,
        filePath,
        existing.sourceMimeType || 'video/mp4'
      );
    } else if (existing.sourceType === 'transcript') {
      void this.startTranscriptPipeline(projectId);
    } else if (existing.sourceUrl) {
      void this.startUrlPipeline(projectId);
    }

    return updated;
  }

  private async emitStage(
    projectId: string,
    stage: PipelineStage,
    stageMessage: string,
    progressPercent: number,
    errorMessage?: string,
    isRateLimited?: boolean,
    lastCompletedStage?: CompletedPipelineStage
  ): Promise<VideoProject | undefined> {
    const ctrl = this.controls.get(projectId);
    if (
      ctrl &&
      stage !== 'paused' &&
      stage !== 'stopped' &&
      stage !== 'error'
    ) {
      ctrl.lastActiveStage = stage;
      ctrl.lastActiveMessage = stageMessage;
      ctrl.lastActiveProgress = progressPercent;
    }

    const updated = await projectStore.updateProject(projectId, (p) => ({
      ...p,
      stage,
      stageMessage,
      progressPercent,
      errorMessage,
      isRateLimited: isRateLimited ?? (stage === 'error' ? p.isRateLimited : false),
      lastCompletedStage: lastCompletedStage ?? p.lastCompletedStage,
    }));

    this.emitter.emit(`project:${projectId}`, {
      projectId,
      stage,
      stageMessage,
      progressPercent,
      isRateLimited: updated?.isRateLimited,
      errorMessage,
      project: updated,
    } satisfies PipelineEvent);

    return updated;
  }

  /**
   * Executes FFmpeg rendering with bounded concurrency and pause/stop checkpoints between batches.
   */
  private async renderClipsConcurrently(
    project: VideoProject,
    sourcePath: string,
    targetClipIds?: Set<string>,
    controlToken?: number
  ): Promise<VideoClip[]> {
    const clips = [...project.clips];
    const indicesToRender = clips
      .map((clip, idx) => ({ clip, idx }))
      .filter(
        ({ clip }) =>
          (!targetClipIds || targetClipIds.has(clip.id)) &&
          clip.renderStatus !== 'rendered'
      )
      .map(({ idx }) => idx);

    let completed = 0;

    const worker = async (clipIndex: number) => {
      const clip = clips[clipIndex];
      try {
        const result = await renderVideoClip({
          sourcePath,
          clipId: clip.id,
          startSec: clip.startSec,
          endSec: clip.endSec,
          aspectRatio: clip.aspectRatio,
          sourceWidth: project.metadata.width,
          sourceHeight: project.metadata.height,
          hasAudio: project.metadata.hasAudio,
        });
        clips[clipIndex] = {
          ...clip,
          renderStatus: 'rendered',
          fileName: result.clipFileName,
          fileSizeBytes: result.fileSizeBytes,
          thumbnailFileName: result.thumbnailFileName,
          updatedAt: new Date().toISOString(),
        };
      } catch (err) {
        console.error(`[JobOrchestrator] Clip render error (${clip.id}):`, err);
        clips[clipIndex] = {
          ...clip,
          renderStatus: 'error',
          updatedAt: new Date().toISOString(),
        };
      } finally {
        completed += 1;
        if (!targetClipIds) {
          const pct = 65 + Math.round((completed / Math.max(1, indicesToRender.length)) * 32);
          await this.emitStage(
            project.id,
            'rendering',
            `Rendered ${completed} of ${indicesToRender.length} clips`,
            pct
          );
        }
      }
    };

    for (let i = 0; i < indicesToRender.length; i += MAX_FFMPEG_CONCURRENCY) {
      if (controlToken !== undefined) {
        await this.checkpoint(project.id, controlToken);
      }
      const batch = indicesToRender
        .slice(i, i + MAX_FFMPEG_CONCURRENCY)
        .map((clipIdx) => worker(clipIdx));
      await Promise.all(batch);
      await projectStore.updateProject(project.id, (p) => ({
        ...p,
        clips: [...clips],
      }));
    }

    return clips;
  }

  /**
   * Pipeline A: Uploaded video file -> FFprobe -> Fast-track Gemini -> FFmpeg rendering.
   * Supports checkpoint resume, pause, continue, and stop.
   */
  async startUploadedFilePipeline(
    projectId: string,
    filePath: string,
    mimeType: string
  ): Promise<void> {
    const ctrl = this.createControl(projectId);
    const token = ctrl.token;
    try {
      let project = await projectStore.getProject(projectId);
      if (!project) return;

      await this.checkpoint(projectId, token);

      // Step 1: Probe metadata unless already probed
      if (
        !project.metadata.durationSec ||
        project.lastCompletedStage === undefined ||
        project.lastCompletedStage === 'queued'
      ) {
        await this.emitStage(projectId, 'ingesting', 'Inspecting uploaded video metadata', 15);
        const metadata = await probeMediaFile(filePath);

        project = await projectStore.updateProject(projectId, (p) => ({
          ...p,
          metadata: { ...p.metadata, ...metadata, mimeType },
          lastCompletedStage: 'ingesting',
        }));
        if (!project) return;
      }

      await this.checkpoint(projectId, token);

      // Step 2: Analyze and name clips unless clips already generated
      if (project.clips.length === 0) {
        await this.emitStage(
          projectId,
          'analyzing',
          'Analyzing moments and naming clips to your preferences',
          38
        );

        const analysis = await analyzeLocalVideoWithGemini({
          projectId,
          filePath,
          mimeType,
          durationSec: project.metadata.durationSec,
          originalTitle: project.title,
          preferences: project.preferences,
          streamHooks: this.buildStreamHooks(projectId, token, 40, 62),
        });

        await this.checkpoint(projectId, token);

        project = await projectStore.updateProject(projectId, (p) => ({
          ...p,
          title: analysis.projectTitle,
          clips: analysis.clips,
          lastCompletedStage: 'analyzing',
        }));
        if (!project) return;
      }

      await this.checkpoint(projectId, token);

      // Step 3: Render MP4 clips concurrently
      await this.emitStage(
        projectId,
        'rendering',
        `Slicing ${project.clips.length} clips (max 5:00 each)`,
        65
      );

      const renderedClips = await this.renderClipsConcurrently(
        project,
        filePath,
        undefined,
        token
      );
      await projectStore.updateProject(projectId, (p) => ({
        ...p,
        clips: renderedClips,
        lastCompletedStage: 'rendering',
      }));

      await this.emitStage(projectId, 'ready', 'Clips ready for review and export', 100);
    } catch (err) {
      if (
        err instanceof PipelineStoppedError ||
        (err instanceof Error && err.message.includes('PIPELINE_ABORTED'))
      ) {
        return;
      }
      const { message, isRateLimited } = formatPipelineError(err, 'Processing failed.');
      const current = await projectStore.getProject(projectId);
      await this.emitStage(
        projectId,
        'error',
        isRateLimited ? 'API rate limit reached' : 'Processing failed',
        current?.progressPercent || 20,
        message,
        isRateLimited
      );
    } finally {
      this.clearControlIfActive(projectId, token);
    }
  }

  /**
   * Pipeline B: Video URL (YouTube, direct MP4/WebM, or web video) -> Parallel Inspect -> Fast Gemini -> Render if binary.
   * Supports checkpoint resume, pause, continue, and stop.
   */
  async startUrlPipeline(projectId: string): Promise<void> {
    const ctrl = this.createControl(projectId);
    const token = ctrl.token;
    try {
      let existing = await projectStore.getProject(projectId);
      if (!existing?.sourceUrl) return;

      await this.checkpoint(projectId, token);

      const alreadyIngested =
        existing.lastCompletedStage === 'ingesting' ||
        existing.lastCompletedStage === 'analyzing' ||
        existing.lastCompletedStage === 'rendering';

      // Fast path when resuming after direct media download already completed
      if (alreadyIngested && existing.sourceFileName) {
        const downloadedPath = path.join(SOURCES_DIR, existing.sourceFileName);
        if (existing.clips.length === 0) {
          await this.emitStage(
            projectId,
            'analyzing',
            'Analyzing moments and naming clips to your preferences',
            48
          );
          const analysis = await analyzeLocalVideoWithGemini({
            projectId,
            filePath: downloadedPath,
            mimeType: existing.sourceMimeType || 'video/mp4',
            durationSec: existing.metadata.durationSec,
            originalTitle: existing.title,
            preferences: existing.preferences,
            streamHooks: this.buildStreamHooks(projectId, token, 50, 68),
          });
          await this.checkpoint(projectId, token);
          existing = await projectStore.updateProject(projectId, (p) => ({
            ...p,
            title: analysis.projectTitle,
            clips: analysis.clips,
            lastCompletedStage: 'analyzing',
          }));
          if (!existing) return;
        }

        await this.checkpoint(projectId, token);
        await this.emitStage(
          projectId,
          'rendering',
          `Rendering ${existing.clips.length} MP4 clips`,
          70
        );
        const renderedClips = await this.renderClipsConcurrently(
          existing,
          downloadedPath,
          undefined,
          token
        );
        await projectStore.updateProject(projectId, (p) => ({
          ...p,
          clips: renderedClips,
          lastCompletedStage: 'rendering',
        }));
        await this.emitStage(projectId, 'ready', 'Clips ready for review and export', 100);
        return;
      }

      // Fast path when resuming YouTube / web URL after metadata & captions were already extracted
      if (alreadyIngested && !existing.sourceFileName) {
        await this.emitStage(
          projectId,
          'analyzing',
          'Resuming clip analysis and naming from saved source data',
          55
        );
        const analysis = await analyzeUrlSourceWithGemini({
          projectId,
          url: existing.sourceUrl,
          kind: existing.sourceType === 'youtube' ? 'youtube' : 'web_video',
          title: existing.title,
          authorName: existing.metadata.authorName,
          durationSec: existing.metadata.durationSec || undefined,
          extractedTranscript: existing.transcriptText,
          extractedTranscriptLines: existing.fullTranscript,
          preferences: existing.preferences,
          streamHooks: this.buildStreamHooks(projectId, token, 58, 92),
        });

        await this.checkpoint(projectId, token);

        await projectStore.updateProject(projectId, (p) => ({
          ...p,
          title: analysis.projectTitle,
          metadata: {
            ...p.metadata,
            durationSec: analysis.durationSec,
          },
          clips: analysis.clips,
          lastCompletedStage: 'analyzing',
        }));

        await this.emitStage(projectId, 'ready', 'Clips ready for playback and sharing', 100);
        return;
      }

      await this.emitStage(projectId, 'ingesting', 'Reading video URL metadata and captions', 18);
      const inspected = await inspectVideoUrl(existing.sourceUrl);
      await this.checkpoint(projectId, token);

      if (inspected.kind === 'direct_media') {
        await this.emitStage(projectId, 'ingesting', 'Downloading remote video stream', 28);
        const downloaded = await downloadDirectVideoUrl(inspected.normalizedUrl, projectId);
        const metadata = await probeMediaFile(downloaded.filePath);

        const updated = await projectStore.updateProject(projectId, (p) => ({
          ...p,
          sourceType: 'direct_url',
          sourceFileName: downloaded.fileName,
          sourceMimeType: downloaded.mimeType,
          title: inspected.title,
          metadata: { ...p.metadata, ...metadata },
          lastCompletedStage: 'ingesting',
        }));
        if (!updated) return;

        await this.checkpoint(projectId, token);

        await this.emitStage(
          projectId,
          'analyzing',
          'Analyzing moments and naming clips to your preferences',
          48
        );

        const analysis = await analyzeLocalVideoWithGemini({
          projectId,
          filePath: downloaded.filePath,
          mimeType: downloaded.mimeType,
          durationSec: metadata.durationSec,
          originalTitle: updated.title,
          preferences: updated.preferences,
          streamHooks: this.buildStreamHooks(projectId, token, 50, 68),
        });

        await this.checkpoint(projectId, token);

        const withClips = await projectStore.updateProject(projectId, (p) => ({
          ...p,
          title: analysis.projectTitle,
          clips: analysis.clips,
          lastCompletedStage: 'analyzing',
        }));
        if (!withClips) return;

        await this.checkpoint(projectId, token);

        await this.emitStage(
          projectId,
          'rendering',
          `Rendering ${withClips.clips.length} MP4 clips`,
          70
        );
        const renderedClips = await this.renderClipsConcurrently(
          withClips,
          downloaded.filePath,
          undefined,
          token
        );
        await projectStore.updateProject(projectId, (p) => ({
          ...p,
          clips: renderedClips,
          lastCompletedStage: 'rendering',
        }));

        await this.emitStage(projectId, 'ready', 'Clips ready for review and export', 100);
        return;
      }

      // YouTube or Web Video URL flow
      await projectStore.updateProject(projectId, (p) => ({
        ...p,
        sourceType: inspected.kind === 'youtube' ? 'youtube' : 'direct_url',
        title: inspected.title,
        transcriptText: inspected.extractedTranscript,
        fullTranscript: inspected.extractedTranscriptLines,
        metadata: {
          ...p.metadata,
          durationSec: inspected.durationSec || p.metadata.durationSec,
          youtubeVideoId: inspected.youtubeVideoId,
          authorName: inspected.authorName,
          thumbnailUrl: inspected.thumbnailUrl,
        },
        lastCompletedStage: 'ingesting',
      }));

      await this.checkpoint(projectId, token);

      await this.emitStage(
        projectId,
        'analyzing',
        'Analyzing moments and naming clips to your preferences',
        55
      );

      const latest = await projectStore.getProject(projectId);
      if (!latest) return;

      const analysis = await analyzeUrlSourceWithGemini({
        projectId,
        url: inspected.normalizedUrl,
        kind: inspected.kind === 'youtube' ? 'youtube' : 'web_video',
        title: inspected.title,
        authorName: inspected.authorName,
        durationSec: inspected.durationSec,
        extractedTranscript: inspected.extractedTranscript,
        extractedTranscriptLines: inspected.extractedTranscriptLines,
        preferences: latest.preferences,
        streamHooks: this.buildStreamHooks(projectId, token, 58, 92),
      });

      await this.checkpoint(projectId, token);

      await projectStore.updateProject(projectId, (p) => ({
        ...p,
        title: analysis.projectTitle,
        metadata: {
          ...p.metadata,
          durationSec: analysis.durationSec,
        },
        clips: analysis.clips,
        lastCompletedStage: 'analyzing',
      }));

      await this.emitStage(projectId, 'ready', 'Clips ready for playback and sharing', 100);
    } catch (err) {
      if (
        err instanceof PipelineStoppedError ||
        (err instanceof Error && err.message.includes('PIPELINE_ABORTED'))
      ) {
        return;
      }
      const { message, isRateLimited } = formatPipelineError(err, 'URL ingestion failed.');
      const current = await projectStore.getProject(projectId);
      await this.emitStage(
        projectId,
        'error',
        isRateLimited ? 'API rate limit reached' : 'URL ingestion failed',
        current?.progressPercent || 20,
        message,
        isRateLimited
      );
    } finally {
      this.clearControlIfActive(projectId, token);
    }
  }

  /**
   * Pipeline C: Pasted transcript / timestamps -> Fast Gemini segmentation.
   */
  async startTranscriptPipeline(projectId: string): Promise<void> {
    const ctrl = this.createControl(projectId);
    const token = ctrl.token;
    try {
      const existing = await projectStore.getProject(projectId);
      if (!existing?.transcriptText) return;

      await this.checkpoint(projectId, token);

      const parsedFullTranscript = parseTranscriptLines(existing.transcriptText);

      await this.emitStage(
        projectId,
        'analyzing',
        'Analyzing transcript and naming clips to your preferences',
        45,
        undefined,
        false,
        'ingesting'
      );

      const analysis = await analyzeTranscriptWithGemini({
        projectId,
        title: existing.title,
        transcriptText: existing.transcriptText,
        fullTranscript: parsedFullTranscript,
        preferences: existing.preferences,
        streamHooks: this.buildStreamHooks(projectId, token, 48, 92),
      });

      await this.checkpoint(projectId, token);

      await projectStore.updateProject(projectId, (p) => ({
        ...p,
        title: analysis.projectTitle,
        fullTranscript: parsedFullTranscript.length > 0 ? parsedFullTranscript : p.fullTranscript,
        metadata: {
          ...p.metadata,
          durationSec: analysis.durationSec,
        },
        clips: analysis.clips,
        lastCompletedStage: 'analyzing',
      }));

      await this.emitStage(projectId, 'ready', 'Clip plan and social copy ready', 100);
    } catch (err) {
      if (
        err instanceof PipelineStoppedError ||
        (err instanceof Error && err.message.includes('PIPELINE_ABORTED'))
      ) {
        return;
      }
      const { message, isRateLimited } = formatPipelineError(err, 'Transcript analysis failed.');
      const current = await projectStore.getProject(projectId);
      await this.emitStage(
        projectId,
        'error',
        isRateLimited ? 'API rate limit reached' : 'Transcript analysis failed',
        current?.progressPercent || 35,
        message,
        isRateLimited
      );
    } finally {
      this.clearControlIfActive(projectId, token);
    }
  }

  /**
   * Renders newly added clips in the background without delaying the API response.
   */
  async renderNewClipsInBackground(projectId: string, newClipIds: string[]): Promise<void> {
    const project = await projectStore.getProject(projectId);
    if (!project || !project.sourceFileName || newClipIds.length === 0) return;

    const sourcePath = path.join(SOURCES_DIR, project.sourceFileName);
    const idSet = new Set(newClipIds);
    const renderedAll = await this.renderClipsConcurrently(project, sourcePath, idSet);

    await projectStore.updateProject(projectId, (p) => ({
      ...p,
      clips: p.clips.map((c) => {
        if (!idSet.has(c.id)) return c;
        return renderedAll.find((r) => r.id === c.id) || c;
      }),
    }));
  }

  /**
   * Re-renders a single user-trimmed clip on demand and invalidates any stale HQ subtitled cache.
   */
  async reRenderSingleClip(projectId: string, clipId: string): Promise<VideoClip | undefined> {
    const project = await projectStore.getProject(projectId);
    if (!project || !project.sourceFileName) return undefined;
    const clip = project.clips.find((c) => c.id === clipId);
    if (!clip) return undefined;

    if (clip.hqSubtitledFileName) {
      await fsPromises
        .unlink(path.join(CLIPS_DIR, clip.hqSubtitledFileName))
        .catch(() => undefined);
    }

    const sourcePath = path.join(SOURCES_DIR, project.sourceFileName);
    const result = await renderVideoClip({
      sourcePath,
      clipId: clip.id,
      startSec: clip.startSec,
      endSec: clip.endSec,
      aspectRatio: clip.aspectRatio,
      sourceWidth: project.metadata.width,
      sourceHeight: project.metadata.height,
      hasAudio: project.metadata.hasAudio,
    });

    let updatedClip: VideoClip | undefined;
    await projectStore.updateProject(projectId, (p) => ({
      ...p,
      clips: p.clips.map((c) => {
        if (c.id !== clipId) return c;
        updatedClip = {
          ...c,
          renderStatus: 'rendered',
          fileName: result.clipFileName,
          fileSizeBytes: result.fileSizeBytes,
          hqSubtitledFileName: undefined,
          hqSubtitledSizeBytes: undefined,
          thumbnailFileName: result.thumbnailFileName,
          updatedAt: new Date().toISOString(),
        };
        return updatedClip;
      }),
    }));

    return updatedClip;
  }
}

export const jobOrchestrator = new JobOrchestrator();
