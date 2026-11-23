import fsPromises from 'node:fs/promises';
import type { DriveSyncClipResult, VideoClip, VideoProject } from '../../shared/types.ts';
import { ensureHighQualitySubtitledFile } from '../routes/media.ts';
import { classifyGoogleUpstreamError } from './googleAuthGuard.ts';
import { buildSrtContent } from './mediaProcessor.ts';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const ROOT_FOLDER_NAME = 'FrameCut';

export class GoogleDriveApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'GoogleDriveApiError';
    this.status = status;
    this.code = code;
  }
}

function escapeDriveQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function sanitizeDriveName(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(/[\\/:*?"<>|\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
  return cleaned || fallback;
}

function slugifyDriveBase(index: number, title: string): string {
  const prefix = String(index).padStart(2, '0');
  const clean = sanitizeDriveName(title, 'Clip');
  return `${prefix} - ${clean}`;
}

async function parseDriveError(res: Response, fallback: string): Promise<GoogleDriveApiError> {
  let message = fallback;
  let code: string | undefined;
  try {
    const body = (await res.json()) as {
      error?: { message?: string; status?: string; errors?: Array<{ reason?: string }> };
    };
    if (body.error?.message) {
      message = body.error.message;
    }
    const reason = body.error?.errors?.[0]?.reason || body.error?.status;
    if (reason) code = reason;
  } catch {
    // Non-JSON body
  }

  const classified = classifyGoogleUpstreamError(res.status, message, code, 'Google Drive');
  return new GoogleDriveApiError(classified.message, classified.status, classified.code);
}

/**
 * Finds an existing non-trashed folder by name inside parentId, or creates it.
 */
export async function ensureDriveFolder(
  accessToken: string,
  folderName: string,
  parentId?: string
): Promise<{ id: string; webViewLink: string }> {
  const safeName = sanitizeDriveName(folderName, ROOT_FOLDER_NAME);
  const queryParts = [
    `name = '${escapeDriveQueryValue(safeName)}'`,
    `mimeType = 'application/vnd.google-apps.folder'`,
    'trashed = false',
  ];
  if (parentId) {
    queryParts.push(`'${escapeDriveQueryValue(parentId)}' in parents`);
  }

  const searchUrl = `${DRIVE_API_BASE}/files?q=${encodeURIComponent(
    queryParts.join(' and ')
  )}&fields=${encodeURIComponent('files(id,name,webViewLink)')}&pageSize=5`;

  const searchRes = await fetch(searchUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!searchRes.ok) {
    throw await parseDriveError(searchRes, 'Failed to query Google Drive folder.');
  }

  const searchData = (await searchRes.json()) as {
    files?: Array<{ id: string; webViewLink?: string }>;
  };
  const existing = searchData.files?.[0];
  if (existing?.id) {
    return {
      id: existing.id,
      webViewLink:
        existing.webViewLink || `https://drive.google.com/drive/folders/${existing.id}`,
    };
  }

  const createRes = await fetch(
    `${DRIVE_API_BASE}/files?fields=${encodeURIComponent('id,name,webViewLink')}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: safeName,
        mimeType: 'application/vnd.google-apps.folder',
        ...(parentId ? { parents: [parentId] } : {}),
      }),
    }
  );
  if (!createRes.ok) {
    throw await parseDriveError(createRes, 'Failed to create Google Drive folder.');
  }

  const created = (await createRes.json()) as { id: string; webViewLink?: string };
  return {
    id: created.id,
    webViewLink:
      created.webViewLink || `https://drive.google.com/drive/folders/${created.id}`,
  };
}

async function findExistingFileInFolder(
  accessToken: string,
  folderId: string,
  fileName: string
): Promise<string | null> {
  const q = `name = '${escapeDriveQueryValue(fileName)}' and '${escapeDriveQueryValue(
    folderId
  )}' in parents and trashed = false`;
  const url = `${DRIVE_API_BASE}/files?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=1`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { files?: Array<{ id: string }> };
  return data.files?.[0]?.id || null;
}

/**
 * Uploads small text files (.srt, project notes) via Drive multipart upload.
 */
async function uploadTextToDrive(params: {
  accessToken: string;
  folderId: string;
  fileName: string;
  mimeType: string;
  content: string;
  overwriteExisting?: boolean;
}): Promise<{ id: string; webViewLink: string }> {
  const existingId = params.overwriteExisting
    ? await findExistingFileInFolder(params.accessToken, params.folderId, params.fileName)
    : null;

  const boundary = `framecut_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  const metadata = existingId
    ? { name: params.fileName }
    : { name: params.fileName, parents: [params.folderId] };

  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${params.mimeType}\r\n\r\n` +
    `${params.content}\r\n` +
    `--${boundary}--`;

  const endpoint = existingId
    ? `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(existingId)}?uploadType=multipart&fields=id,webViewLink`
    : `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,webViewLink`;

  const res = await fetch(endpoint, {
    method: existingId ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body,
  });

  if (!res.ok) {
    throw await parseDriveError(res, `Failed to upload ${params.fileName} to Google Drive.`);
  }

  const data = (await res.json()) as { id: string; webViewLink?: string };
  return {
    id: data.id,
    webViewLink: data.webViewLink || `https://drive.google.com/file/d/${data.id}/view`,
  };
}

/**
 * Uploads binary MP4 clips via Google Drive Resumable Upload protocol.
 */
async function uploadBinaryFileToDrive(params: {
  accessToken: string;
  folderId: string;
  fileName: string;
  mimeType: string;
  filePath: string;
  overwriteExisting?: boolean;
}): Promise<{ id: string; webViewLink: string }> {
  const existingId = params.overwriteExisting
    ? await findExistingFileInFolder(params.accessToken, params.folderId, params.fileName)
    : null;

  const fileBuffer = await fsPromises.readFile(params.filePath);
  const metadata = existingId
    ? { name: params.fileName }
    : { name: params.fileName, parents: [params.folderId] };

  const initEndpoint = existingId
    ? `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(existingId)}?uploadType=resumable&fields=id,webViewLink`
    : `${DRIVE_UPLOAD_BASE}/files?uploadType=resumable&fields=id,webViewLink`;

  const initRes = await fetch(initEndpoint, {
    method: existingId ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': params.mimeType,
      'X-Upload-Content-Length': String(fileBuffer.byteLength),
    },
    body: JSON.stringify(metadata),
  });

  if (!initRes.ok) {
    throw await parseDriveError(
      initRes,
      `Failed to initialize Drive upload for ${params.fileName}.`
    );
  }

  const uploadUrl = initRes.headers.get('location');
  if (!uploadUrl) {
    throw new GoogleDriveApiError(
      'Google Drive did not return a resumable upload session URL.',
      502
    );
  }

  const putRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': params.mimeType,
      'Content-Length': String(fileBuffer.byteLength),
    },
    body: fileBuffer,
  });

  if (!putRes.ok) {
    throw await parseDriveError(putRes, `Failed to transfer ${params.fileName} to Google Drive.`);
  }

  const data = (await putRes.json()) as { id: string; webViewLink?: string };
  return {
    id: data.id,
    webViewLink: data.webViewLink || `https://drive.google.com/file/d/${data.id}/view`,
  };
}

function buildProjectNotesText(project: VideoProject): string {
  const lines = [
    `FrameCut Project Archive`,
    `========================`,
    `Project: ${project.title}`,
    project.sourceUrl ? `Source URL: ${project.sourceUrl}` : '',
    `Clips: ${project.clips.length}`,
    `Synced: ${new Date().toISOString()}`,
    '',
    `Clips & Social Copy`,
    `-------------------`,
  ];

  for (const clip of project.clips) {
    const primaryCopy = clip.socialCopy[clip.recommendedPlatform];
    lines.push(
      `#${clip.index} ${clip.title} (${clip.startSec}s - ${clip.endSec}s · ${clip.aspectRatio})`,
      clip.hook ? `Hook: ${clip.hook}` : '',
      clip.summary ? `Summary: ${clip.summary}` : '',
      primaryCopy?.caption ? `Caption (${clip.recommendedPlatform}): ${primaryCopy.caption}` : '',
      primaryCopy?.hashtags?.length ? `Hashtags: ${primaryCopy.hashtags.join(' ')}` : '',
      ''
    );
  }

  return lines.filter((line) => line !== undefined).join('\n');
}

export async function ensureProjectDriveFolder(
  accessToken: string,
  project: VideoProject
): Promise<{
  rootFolderId: string;
  folderId: string;
  folderUrl: string;
}> {
  const root = await ensureDriveFolder(accessToken, ROOT_FOLDER_NAME);
  const projectFolder = await ensureDriveFolder(
    accessToken,
    sanitizeDriveName(project.title, `Project ${project.id.slice(0, 8)}`),
    root.id
  );
  return {
    rootFolderId: root.id,
    folderId: projectFolder.id,
    folderUrl: projectFolder.webViewLink,
  };
}

export async function syncSingleClipToDrive(params: {
  accessToken: string;
  project: VideoProject;
  clip: VideoClip;
  folderId: string;
  overwriteExisting?: boolean;
}): Promise<DriveSyncClipResult> {
  const { accessToken, clip, folderId, overwriteExisting } = params;
  // Clean MP4 with soft embedded mov_text SRT track (no hard-coded burn-in)
  const hq = await ensureHighQualitySubtitledFile(clip.id, false);
  const baseName = slugifyDriveBase(clip.index, clip.title);

  const mp4 = await uploadBinaryFileToDrive({
    accessToken,
    folderId,
    fileName: `${baseName}.mp4`,
    mimeType: 'video/mp4',
    filePath: hq.filePath,
    overwriteExisting,
  });

  const srtContent = buildSrtContent(clip.transcript, clip.startSec, clip.title);
  const srt = await uploadTextToDrive({
    accessToken,
    folderId,
    fileName: `${baseName}.srt`,
    mimeType: 'application/x-subrip; charset=UTF-8',
    content: srtContent,
    overwriteExisting,
  });

  return {
    clipId: clip.id,
    title: clip.title,
    mp4FileId: mp4.id,
    mp4Url: mp4.webViewLink,
    srtFileId: srt.id,
    srtUrl: srt.webViewLink,
    syncedAt: new Date().toISOString(),
  };
}

export async function syncProjectNotesToDrive(params: {
  accessToken: string;
  project: VideoProject;
  folderId: string;
  overwriteExisting?: boolean;
}): Promise<{ id: string; webViewLink: string }> {
  return uploadTextToDrive({
    accessToken: params.accessToken,
    folderId: params.folderId,
    fileName: 'project-notes.txt',
    mimeType: 'text/plain; charset=UTF-8',
    content: buildProjectNotesText(params.project),
    overwriteExisting: params.overwriteExisting ?? true,
  });
}
