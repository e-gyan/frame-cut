import path from 'node:path';
import fs from 'node:fs';

export const SERVER_PORT = Number(process.env.PORT || 3000);

export const STORAGE_ROOT = process.env.STORAGE_DIR
  ? path.resolve(process.env.STORAGE_DIR)
  : path.resolve(process.cwd(), 'storage');
export const SOURCES_DIR = path.join(STORAGE_ROOT, 'sources');
export const CLIPS_DIR = path.join(STORAGE_ROOT, 'clips');
export const THUMBNAILS_DIR = path.join(STORAGE_ROOT, 'thumbnails');
export const DB_FILE_PATH = path.join(STORAGE_ROOT, 'db.json');
export const CHANNELS_FILE_PATH = path.join(STORAGE_ROOT, 'channels.json');
export const PUBLISH_HISTORY_FILE_PATH = path.join(STORAGE_ROOT, 'publish-history.json');

export const MAX_UPLOAD_BYTES = 500 * 1024 * 1024; // 500 MB
export const MAX_REMOTE_VIDEO_BYTES = 450 * 1024 * 1024; // 450 MB
const parsedConcurrency = Number(process.env.MAX_FFMPEG_CONCURRENCY);
export const MAX_FFMPEG_CONCURRENCY =
  Number.isFinite(parsedConcurrency) && parsedConcurrency >= 1
    ? Math.min(8, Math.floor(parsedConcurrency))
    : 6;

export const SUPPORTED_VIDEO_MIME_TYPES = new Set([
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-matroska',
  'video/mpeg',
  'video/ogg',
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'audio/webm',
]);

export function ensureStorageDirectories(): void {
  for (const dir of [STORAGE_ROOT, SOURCES_DIR, CLIPS_DIR, THUMBNAILS_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}
