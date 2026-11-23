import type {
  AddMoreClipsRequest,
  BulkZipExportRequest,
  ChannelContentPage,
  ChannelContentTab,
  ChannelVideoItem,
  ClipPreferences,
  ClipSentimentAnalysis,
  CreatorAccountOverview,
  CreatorPublishClipRequest,
  CreatorPublishRecord,
  DriveSyncProjectResult,
  PipelineEvent,
  UpdateClipRequest,
  VideoClip,
  VideoProject,
  WhatsAppExportPackage,
  WhatsAppExportRequest,
  YouTubeChannel,
  YouTubeChannelSearchResult,
} from '../../shared/types.ts';

export class ApiRequestError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
  }
}

async function parseJsonResponse<T>(res: Response): Promise<T> {
  let data: ({ error?: string; code?: string } & Record<string, unknown>) | null = null;
  try {
    data = (await res.json()) as { error?: string; code?: string } & Record<string, unknown>;
  } catch {
    data = null;
  }
  if (!res.ok) {
    throw new ApiRequestError(
      data?.error || `Request failed (${res.status})`,
      res.status,
      data?.code
    );
  }
  if (!data) {
    throw new ApiRequestError('Unexpected server response. Please try again.', res.status);
  }
  return data as T;
}

export async function listProjects(): Promise<VideoProject[]> {
  const res = await fetch('/api/projects');
  const data = await parseJsonResponse<{ projects?: VideoProject[] }>(res);
  return Array.isArray(data.projects) ? data.projects.filter((p) => Boolean(p?.id)) : [];
}

export async function getProject(projectId: string): Promise<VideoProject> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`);
  const data = await parseJsonResponse<{ project?: VideoProject }>(res);
  if (!data.project?.id) {
    throw new ApiRequestError('Project data was missing from the server response.', res.status);
  }
  return data.project;
}

export function uploadVideoFile(
  file: File,
  title: string,
  preferences: ClipPreferences,
  onUploadProgress?: (percent: number) => void
): Promise<VideoProject> {
  return new Promise((resolve, reject) => {
    const formData = new FormData();
    formData.append('video', file);
    if (title.trim()) formData.append('title', title.trim());
    formData.append('preferences', JSON.stringify(preferences));

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/projects/upload');

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onUploadProgress) {
        onUploadProgress(Math.round((event.loaded / event.total) * 100));
      }
    };

    xhr.onload = () => {
      try {
        const json = JSON.parse(xhr.responseText || '{}') as {
          project?: VideoProject;
          error?: string;
        };
        if (xhr.status >= 200 && xhr.status < 300 && json.project) {
          resolve(json.project);
        } else {
          reject(new Error(json.error || `Upload failed (${xhr.status})`));
        }
      } catch {
        reject(new Error('Unexpected server response during upload.'));
      }
    };

    xhr.onerror = () => reject(new Error('Network error while uploading video.'));
    xhr.send(formData);
  });
}

export async function createUrlProject(params: {
  url: string;
  title?: string;
  preferences: ClipPreferences;
}): Promise<VideoProject> {
  const res = await fetch('/api/projects/url', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseJsonResponse<{ project: VideoProject }>(res);
  return data.project;
}

export async function createTranscriptProject(params: {
  title?: string;
  transcriptText: string;
  sourceUrl?: string;
  preferences: ClipPreferences;
}): Promise<VideoProject> {
  const res = await fetch('/api/projects/transcript', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseJsonResponse<{ project: VideoProject }>(res);
  return data.project;
}

export function subscribeProjectEvents(
  projectId: string,
  onEvent: (event: PipelineEvent) => void,
  onError?: () => void
): () => void {
  const source = new EventSource(`/api/projects/${encodeURIComponent(projectId)}/events`);
  source.onmessage = (msg) => {
    try {
      const parsed = JSON.parse(msg.data) as PipelineEvent;
      onEvent(parsed);
      if (parsed.stage === 'ready' || parsed.stage === 'error' || parsed.stage === 'stopped') {
        source.close();
      }
    } catch {
      // Ignore malformed heartbeat frames
    }
  };
  source.onerror = () => {
    if (source.readyState === EventSource.CLOSED) {
      onError?.();
    }
  };
  return () => source.close();
}

export async function pauseProject(projectId: string): Promise<VideoProject> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/pause`, {
    method: 'POST',
  });
  const data = await parseJsonResponse<{ project: VideoProject }>(res);
  return data.project;
}

export async function resumeProject(projectId: string): Promise<VideoProject> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/resume`, {
    method: 'POST',
  });
  const data = await parseJsonResponse<{ project: VideoProject }>(res);
  return data.project;
}

export async function stopProject(projectId: string): Promise<VideoProject> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/stop`, {
    method: 'POST',
  });
  const data = await parseJsonResponse<{ project: VideoProject }>(res);
  return data.project;
}

export async function retryProject(projectId: string): Promise<VideoProject> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/retry`, {
    method: 'POST',
  });
  const data = await parseJsonResponse<{ project: VideoProject }>(res);
  return data.project;
}

export async function syncClipToDrive(
  accessToken: string,
  params: { projectId: string; clipId: string; overwriteExisting?: boolean }
): Promise<DriveSyncProjectResult> {
  const res = await fetch('/api/drive/sync-clip', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Google-Access-Token': accessToken,
    },
    body: JSON.stringify(params),
  });
  return parseJsonResponse<DriveSyncProjectResult>(res);
}

export async function syncProjectToDrive(
  accessToken: string,
  params: { projectId: string; clipIds?: string[]; overwriteExisting?: boolean }
): Promise<DriveSyncProjectResult> {
  const res = await fetch('/api/drive/sync-project', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Google-Access-Token': accessToken,
    },
    body: JSON.stringify(params),
  });
  return parseJsonResponse<DriveSyncProjectResult>(res);
}

export async function updateClip(
  projectId: string,
  clipId: string,
  payload: UpdateClipRequest
): Promise<{ project: VideoProject; clip: VideoClip }> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/clips/${encodeURIComponent(clipId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );
  return parseJsonResponse<{ project: VideoProject; clip: VideoClip }>(res);
}

export async function requestMoreClips(
  projectId: string,
  payload: AddMoreClipsRequest
): Promise<{ project: VideoProject; addedClips: VideoClip[] }> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/clips/more`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonResponse<{ project: VideoProject; addedClips: VideoClip[] }>(res);
}

export async function analyzeClipSentiment(
  projectId: string,
  clipId: string,
  forceRefresh = false
): Promise<{
  project: VideoProject;
  clip: VideoClip;
  sentimentAnalysis: ClipSentimentAnalysis;
}> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/clips/${encodeURIComponent(clipId)}/sentiment`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ forceRefresh }),
    }
  );
  return parseJsonResponse<{
    project: VideoProject;
    clip: VideoClip;
    sentimentAnalysis: ClipSentimentAnalysis;
  }>(res);
}

export async function prepareWhatsAppPackage(
  clipId: string,
  payload: WhatsAppExportRequest
): Promise<WhatsAppExportPackage> {
  const res = await fetch(
    `/api/media/clips/${encodeURIComponent(clipId)}/whatsapp-package`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );
  return parseJsonResponse<WhatsAppExportPackage>(res);
}

export async function deleteProject(projectId: string): Promise<void> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: 'DELETE',
  });
  await parseJsonResponse<{ ok: boolean }>(res);
}

export function getClipStreamUrl(clipId: string, cacheKey?: string): string {
  const suffix = cacheKey ? `?v=${encodeURIComponent(cacheKey)}` : '';
  return `/api/media/clips/${encodeURIComponent(clipId)}/stream${suffix}`;
}

export function getClipDownloadUrl(clipId: string): string {
  return `/api/media/clips/${encodeURIComponent(clipId)}/download`;
}

export function getClipHqDownloadUrl(clipId: string): string {
  return `/api/media/clips/${encodeURIComponent(clipId)}/download-hq`;
}

export function getClipSrtUrl(clipId: string): string {
  return `/api/media/clips/${encodeURIComponent(clipId)}/captions.srt`;
}

export function getClipThumbnailUrl(clipId: string): string {
  return `/api/media/clips/${encodeURIComponent(clipId)}/thumbnail`;
}

export async function downloadClipsZip(
  payload: BulkZipExportRequest
): Promise<{ fileName: string }> {
  const res = await fetch('/api/media/clips/bulk-zip', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ burnCaptions: false, ...payload }),
  });

  if (!res.ok) {
    const errData = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errData.error || `Bulk export failed (${res.status}).`);
  }

  const disposition = res.headers.get('content-disposition') || '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const fileName = match?.[1] || `framecut-clips-${new Date().toISOString().slice(0, 10)}.zip`;

  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
  }

  return { fileName };
}

export async function listChannels(): Promise<YouTubeChannel[]> {
  const res = await fetch('/api/channels');
  const data = await parseJsonResponse<{ channels: YouTubeChannel[] }>(res);
  return data.channels;
}

export async function searchYouTubeChannelsApi(
  query: string
): Promise<YouTubeChannelSearchResult[]> {
  const res = await fetch(`/api/channels/search?q=${encodeURIComponent(query)}`);
  const data = await parseJsonResponse<{ results: YouTubeChannelSearchResult[] }>(res);
  return data.results;
}

export async function addYouTubeChannel(
  channel: YouTubeChannelSearchResult
): Promise<YouTubeChannel> {
  const res = await fetch('/api/channels', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(channel),
  });
  const data = await parseJsonResponse<{ channel: YouTubeChannel }>(res);
  return data.channel;
}

export async function removeYouTubeChannel(channelId: string): Promise<void> {
  const res = await fetch(`/api/channels/${encodeURIComponent(channelId)}`, {
    method: 'DELETE',
  });
  await parseJsonResponse<{ ok: boolean }>(res);
}

export async function getChannelContent(params: {
  channelId: string;
  tab: ChannelContentTab;
  continuationToken?: string;
  apiKey?: string;
  clientVersion?: string;
}): Promise<ChannelContentPage> {
  const query = new URLSearchParams({ tab: params.tab });
  if (params.continuationToken) query.set('continuation', params.continuationToken);
  if (params.apiKey) query.set('apiKey', params.apiKey);
  if (params.clientVersion) query.set('clientVersion', params.clientVersion);

  const res = await fetch(
    `/api/channels/${encodeURIComponent(params.channelId)}/content?${query.toString()}`
  );
  return parseJsonResponse<ChannelContentPage>(res);
}

export async function getPlaylistVideos(params: {
  playlistId: string;
  continuationToken?: string;
  apiKey?: string;
  clientVersion?: string;
}): Promise<ChannelContentPage> {
  const query = new URLSearchParams();
  if (params.continuationToken) query.set('continuation', params.continuationToken);
  if (params.apiKey) query.set('apiKey', params.apiKey);
  if (params.clientVersion) query.set('clientVersion', params.clientVersion);
  const qs = query.toString();

  const res = await fetch(
    `/api/channels/playlists/${encodeURIComponent(params.playlistId)}/videos${qs ? `?${qs}` : ''}`
  );
  return parseJsonResponse<ChannelContentPage>(res);
}

export async function getChannelVideos(channelId: string): Promise<ChannelVideoItem[]> {
  const res = await fetch(`/api/channels/${encodeURIComponent(channelId)}/videos`);
  const data = await parseJsonResponse<{ videos: ChannelVideoItem[] }>(res);
  return data.videos;
}

export async function getCreatorHistory(): Promise<CreatorPublishRecord[]> {
  const res = await fetch('/api/creator/history');
  const data = await parseJsonResponse<{ recentUploads: CreatorPublishRecord[] }>(res);
  return data.recentUploads;
}

export async function getCreatorAccount(accessToken: string): Promise<CreatorAccountOverview> {
  const res = await fetch('/api/creator/account', {
    headers: {
      'X-Google-Access-Token': accessToken,
    },
  });
  return parseJsonResponse<CreatorAccountOverview>(res);
}

export async function publishClipToYouTube(
  accessToken: string,
  payload: CreatorPublishClipRequest
): Promise<CreatorPublishRecord> {
  const res = await fetch('/api/creator/publish/clip', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Google-Access-Token': accessToken,
    },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonResponse<{ record: CreatorPublishRecord }>(res);
  return data.record;
}

export function publishLocalVideoToYouTube(
  accessToken: string,
  formData: FormData,
  onUploadProgress?: (percent: number) => void
): Promise<CreatorPublishRecord> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/creator/publish/upload');
    xhr.setRequestHeader('X-Google-Access-Token', accessToken);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onUploadProgress) {
        onUploadProgress(Math.round((event.loaded / event.total) * 100));
      }
    };

    xhr.onload = () => {
      try {
        const json = JSON.parse(xhr.responseText || '{}') as {
          record?: CreatorPublishRecord;
          error?: string;
          code?: string;
        };
        if (xhr.status >= 200 && xhr.status < 300 && json.record) {
          resolve(json.record);
        } else {
          reject(
            new ApiRequestError(
              json.error || `YouTube upload failed (${xhr.status}).`,
              xhr.status,
              json.code
            )
          );
        }
      } catch {
        reject(new ApiRequestError('Unexpected server response during YouTube upload.', xhr.status));
      }
    };

    xhr.onerror = () =>
      reject(new ApiRequestError('Network error while uploading video to YouTube.', 0));
    xhr.send(formData);
  });
}
