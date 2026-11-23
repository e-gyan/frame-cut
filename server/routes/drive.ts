import { Router, type Request } from 'express';
import type { DriveSyncClipResult, DriveSyncProjectResult } from '../../shared/types.ts';
import { projectStore } from '../repositories/projectRepository.ts';
import {
  GoogleAuthPolicyError,
  extractGoogleAccessToken,
  invalidateVerifiedTokenCache,
  recordAuthFailure,
  verifyGoogleAccessTokenForService,
} from '../services/googleAuthGuard.ts';
import {
  GoogleDriveApiError,
  ensureProjectDriveFolder,
  syncProjectNotesToDrive,
  syncSingleClipToDrive,
} from '../services/googleDrive.ts';

function extractBearerToken(req: Request): string | null {
  return extractGoogleAccessToken(req.headers);
}

export const driveRouter = Router();

/**
 * Syncs a single clip (.mp4 + .srt) into Google Drive: FrameCut / <Project Title>.
 */
driveRouter.post('/sync-clip', async (req, res) => {
  try {
    const accessToken = extractBearerToken(req);
    if (!accessToken) {
      res.status(401).json({
        error: 'Sign in with Google to save clips to Google Drive.',
        code: 'auth_required',
      });
      return;
    }

    await verifyGoogleAccessTokenForService(accessToken, 'drive');

    const { projectId, clipId, overwriteExisting } = (req.body || {}) as {
      projectId?: string;
      clipId?: string;
      overwriteExisting?: boolean;
    };

    if (!clipId) {
      res.status(400).json({ error: 'Missing clipId.' });
      return;
    }

    const found = await projectStore.findClipById(clipId);
    if (!found || (projectId && found.project.id !== projectId)) {
      res.status(404).json({ error: 'Clip not found on this server.' });
      return;
    }

    const { project, clip } = found;
    const folder = await ensureProjectDriveFolder(accessToken, project);
    const clipResult = await syncSingleClipToDrive({
      accessToken,
      project,
      clip,
      folderId: folder.folderId,
      overwriteExisting: overwriteExisting ?? true,
    });

    const syncedAt = new Date().toISOString();
    const updatedProject = await projectStore.updateProject(project.id, (p) => ({
      ...p,
      driveFolderId: folder.folderId,
      driveFolderUrl: folder.folderUrl,
      driveSyncedAt: syncedAt,
      clips: p.clips.map((c) =>
        c.id === clip.id
          ? {
              ...c,
              driveMp4FileId: clipResult.mp4FileId,
              driveMp4Url: clipResult.mp4Url,
              driveSrtFileId: clipResult.srtFileId,
              driveSrtUrl: clipResult.srtUrl,
              driveSyncedAt: clipResult.syncedAt,
              updatedAt: syncedAt,
            }
          : c
      ),
    }));

    const payload: DriveSyncProjectResult = {
      project: updatedProject || project,
      rootFolderId: folder.rootFolderId,
      folderId: folder.folderId,
      folderUrl: folder.folderUrl,
      syncedClips: [clipResult],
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
    if (err instanceof GoogleDriveApiError) {
      const tok = extractBearerToken(req);
      if (tok && (err.status === 401 || err.status === 403)) {
        invalidateVerifiedTokenCache(tok);
        recordAuthFailure(tok, err.code || 'drive_forbidden');
      }
      res.status(err.status).json({ error: err.message, code: err.code });
      return;
    }
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to save clip to Google Drive.',
    });
  }
});

/**
 * Syncs an entire project (all or selected clips' .mp4 + .srt + project-notes.txt)
 * into Google Drive: FrameCut / <Project Title>.
 */
driveRouter.post('/sync-project', async (req, res) => {
  try {
    const accessToken = extractBearerToken(req);
    if (!accessToken) {
      res.status(401).json({
        error: 'Sign in with Google to save projects to Google Drive.',
        code: 'auth_required',
      });
      return;
    }

    await verifyGoogleAccessTokenForService(accessToken, 'drive');

    const { projectId, clipIds, overwriteExisting } = (req.body || {}) as {
      projectId?: string;
      clipIds?: string[];
      overwriteExisting?: boolean;
    };

    if (!projectId) {
      res.status(400).json({ error: 'Missing projectId.' });
      return;
    }

    const project = await projectStore.getProject(projectId);
    if (!project) {
      res.status(404).json({ error: 'Project not found on this server.' });
      return;
    }

    const clipFilter =
      Array.isArray(clipIds) && clipIds.length > 0 ? new Set(clipIds) : null;
    const targetClips = project.clips.filter((c) => !clipFilter || clipFilter.has(c.id));

    if (targetClips.length === 0) {
      res.status(400).json({ error: 'No clips available to save to Google Drive.' });
      return;
    }

    const folder = await ensureProjectDriveFolder(accessToken, project);
    const syncedClips: DriveSyncClipResult[] = [];

    for (const clip of targetClips) {
      const result = await syncSingleClipToDrive({
        accessToken,
        project,
        clip,
        folderId: folder.folderId,
        overwriteExisting: overwriteExisting ?? true,
      });
      syncedClips.push(result);
    }

    const notesFile = await syncProjectNotesToDrive({
      accessToken,
      project,
      folderId: folder.folderId,
      overwriteExisting: overwriteExisting ?? true,
    });

    const syncedById = new Map(syncedClips.map((s) => [s.clipId, s]));
    const syncedAt = new Date().toISOString();

    const updatedProject = await projectStore.updateProject(project.id, (p) => ({
      ...p,
      driveFolderId: folder.folderId,
      driveFolderUrl: folder.folderUrl,
      driveSyncedAt: syncedAt,
      clips: p.clips.map((c) => {
        const synced = syncedById.get(c.id);
        if (!synced) return c;
        return {
          ...c,
          driveMp4FileId: synced.mp4FileId,
          driveMp4Url: synced.mp4Url,
          driveSrtFileId: synced.srtFileId,
          driveSrtUrl: synced.srtUrl,
          driveSyncedAt: synced.syncedAt,
          updatedAt: syncedAt,
        };
      }),
    }));

    const payload: DriveSyncProjectResult = {
      project: updatedProject || project,
      rootFolderId: folder.rootFolderId,
      folderId: folder.folderId,
      folderUrl: folder.folderUrl,
      syncedClips,
      notesFileId: notesFile.id,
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
    if (err instanceof GoogleDriveApiError) {
      const tok = extractBearerToken(req);
      if (tok && (err.status === 401 || err.status === 403)) {
        invalidateVerifiedTokenCache(tok);
        recordAuthFailure(tok, err.code || 'drive_forbidden');
      }
      res.status(err.status).json({ error: err.message, code: err.code });
      return;
    }
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to save project to Google Drive.',
    });
  }
});
