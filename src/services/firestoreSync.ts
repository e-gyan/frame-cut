import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import type {
  ClipPreferences,
  CreatorPublishRecord,
  VideoClip,
  VideoProject,
  YouTubeChannel,
} from '../../shared/types.ts';
import { OperationType, db, handleFirestoreError } from './firebase.ts';

const MAX_CLIPS_JSON_LEN = 430_000;
const VALID_DOC_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function isValidFirestoreId(id: string | undefined | null): id is string {
  return typeof id === 'string' && VALID_DOC_ID_RE.test(id);
}

function compactClipsJson(clips: VideoClip[]): string {
  const serialize = (list: VideoClip[]) => JSON.stringify(list);
  let encoded = serialize(clips);
  if (encoded.length <= MAX_CLIPS_JSON_LEN) return encoded;

  // Trim verbose per-clip transcripts first while keeping titles, timings, copy, and Drive URLs intact
  const lighter = clips.map((c) => ({
    ...c,
    transcript: c.transcript.slice(0, 12),
    sentimentAnalysis: undefined,
  }));
  encoded = serialize(lighter);
  if (encoded.length <= MAX_CLIPS_JSON_LEN) return encoded;

  const minimal = clips.map((c) => ({
    ...c,
    transcript: [],
    sentimentAnalysis: undefined,
  }));
  return serialize(minimal).slice(0, MAX_CLIPS_JSON_LEN);
}

function optionalStr(val: string | undefined | null, maxLen: number): string | undefined {
  if (!val || typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

/**
 * Creates or updates the signed-in user's private profile document.
 */
export async function syncUserProfile(
  user: User,
  driveRootFolderId?: string
): Promise<void> {
  if (!user.uid || !user.email) return;
  const path = `users/${user.uid}`;
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await getDoc(ref);
    const baseFields: Record<string, unknown> = {
      displayName: (user.displayName || user.email.split('@')[0] || 'FrameCut User').slice(0, 160),
      email: user.email.slice(0, 254),
      updatedAt: serverTimestamp(),
    };
    const photo = optionalStr(user.photoURL, 2048);
    if (photo) baseFields.photoUrl = photo;
    const rootId = optionalStr(driveRootFolderId, 256);
    if (rootId) baseFields.driveRootFolderId = rootId;

    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: user.uid,
        ...baseFields,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, baseFields);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

/**
 * Persists a FrameCut project and its clips to the user's private Firestore collection.
 */
export async function saveProjectToCloud(
  uid: string,
  project: VideoProject
): Promise<void> {
  if (!isValidFirestoreId(uid) || !isValidFirestoreId(project.id)) return;
  const path = `users/${uid}/projects/${project.id}`;
  try {
    const ref = doc(db, 'users', uid, 'projects', project.id);
    const snap = await getDoc(ref);

    const mutableFields: Record<string, unknown> = {
      title: (project.title || 'Untitled Project').slice(0, 240),
      sourceType: project.sourceType,
      stage: project.stage,
      durationSec: Math.max(0, Math.min(86400, Math.round(project.metadata.durationSec || 0))),
      clipsCount: Math.max(0, Math.min(100, project.clips.length)),
      clipsJson: compactClipsJson(project.clips),
      preferencesJson: JSON.stringify(project.preferences).slice(0, 4096),
      updatedAt: serverTimestamp(),
    };

    const sourceUrl = optionalStr(project.sourceUrl, 2048);
    if (sourceUrl) mutableFields.sourceUrl = sourceUrl;
    const thumb = optionalStr(project.metadata.thumbnailUrl, 2048);
    if (thumb) mutableFields.thumbnailUrl = thumb;
    const author = optionalStr(project.metadata.authorName, 160);
    if (author) mutableFields.authorName = author;
    const ytId = optionalStr(project.metadata.youtubeVideoId, 64);
    if (ytId) mutableFields.youtubeVideoId = ytId;
    const driveFolderId = optionalStr(project.driveFolderId, 256);
    if (driveFolderId) mutableFields.driveFolderId = driveFolderId;
    const driveFolderUrl = optionalStr(project.driveFolderUrl, 2048);
    if (driveFolderUrl) mutableFields.driveFolderUrl = driveFolderUrl;
    const driveSyncedAt = optionalStr(project.driveSyncedAt, 64);
    if (driveSyncedAt) mutableFields.driveSyncedAt = driveSyncedAt;

    if (!snap.exists()) {
      await setDoc(ref, {
        id: project.id,
        ownerId: uid,
        ...mutableFields,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, mutableFields);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteProjectFromCloud(
  uid: string,
  projectId: string
): Promise<void> {
  if (!isValidFirestoreId(uid) || !isValidFirestoreId(projectId)) return;
  const path = `users/${uid}/projects/${projectId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'projects', projectId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

function hydrateCloudProject(raw: Record<string, unknown>): VideoProject | null {
  try {
    const id = String(raw.id || '');
    if (!id) return null;

    const clips = JSON.parse(String(raw.clipsJson || '[]')) as VideoClip[];
    const preferences = JSON.parse(String(raw.preferencesJson || '{}')) as ClipPreferences;
    const createdTs = raw.createdAt as { toDate?: () => Date } | undefined;
    const updatedTs = raw.updatedAt as { toDate?: () => Date } | undefined;
    const createdAt = createdTs?.toDate ? createdTs.toDate().toISOString() : new Date().toISOString();
    const updatedAt = updatedTs?.toDate ? updatedTs.toDate().toISOString() : createdAt;

    return {
      id,
      title: String(raw.title || 'Untitled Project'),
      sourceType: (raw.sourceType as VideoProject['sourceType']) || 'youtube',
      sourceUrl: typeof raw.sourceUrl === 'string' ? raw.sourceUrl : undefined,
      stage: (raw.stage as VideoProject['stage']) || 'ready',
      stageMessage: 'Synced from cloud',
      progressPercent: raw.stage === 'ready' ? 100 : 0,
      metadata: {
        durationSec: Number(raw.durationSec || 0),
        thumbnailUrl: typeof raw.thumbnailUrl === 'string' ? raw.thumbnailUrl : undefined,
        authorName: typeof raw.authorName === 'string' ? raw.authorName : undefined,
        youtubeVideoId: typeof raw.youtubeVideoId === 'string' ? raw.youtubeVideoId : undefined,
      },
      preferences: {
        clipCountMode: preferences.clipCountMode === 'custom' ? 'custom' : 'auto',
        targetClipCount: Number(preferences.targetClipCount) || 4,
        maxClipDurationSec: preferences.maxClipDurationSec,
        aspectRatio: preferences.aspectRatio,
        targetPlatforms: Array.isArray(preferences.targetPlatforms)
          ? preferences.targetPlatforms
          : [],
        tone: preferences.tone,
        tones: Array.isArray(preferences.tones) ? preferences.tones : [],
        focusPrompt: preferences.focusPrompt || '',
      },
      clips: Array.isArray(clips) ? clips : [],
      driveFolderId: typeof raw.driveFolderId === 'string' ? raw.driveFolderId : undefined,
      driveFolderUrl: typeof raw.driveFolderUrl === 'string' ? raw.driveFolderUrl : undefined,
      driveSyncedAt: typeof raw.driveSyncedAt === 'string' ? raw.driveSyncedAt : undefined,
      cloudOnly: true,
      createdAt,
      updatedAt,
    };
  } catch {
    return null;
  }
}

export function subscribeUserProjects(
  uid: string,
  onProjects: (projects: VideoProject[]) => void
): () => void {
  const path = `users/${uid}/projects`;
  const q = query(collection(db, 'users', uid, 'projects'), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const hydrated = snapshot.docs
        .map((d) => hydrateCloudProject(d.data() as Record<string, unknown>))
        .filter((p): p is VideoProject => p !== null)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      onProjects(hydrated);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // Logged via handleFirestoreError; keep UI operational
      }
    }
  );
}

export async function saveChannelToCloud(
  uid: string,
  channel: YouTubeChannel
): Promise<void> {
  if (!isValidFirestoreId(uid) || !isValidFirestoreId(channel.channelId)) return;
  const path = `users/${uid}/channels/${channel.channelId}`;
  try {
    const ref = doc(db, 'users', uid, 'channels', channel.channelId);
    const snap = await getDoc(ref);
    const mutableFields: Record<string, unknown> = {
      title: channel.title.slice(0, 200),
      channelUrl: channel.channelUrl.slice(0, 2048),
      addedAt: (channel.addedAt || new Date().toISOString()).slice(0, 64),
      updatedAt: serverTimestamp(),
    };
    const handle = optionalStr(channel.handle, 120);
    if (handle) mutableFields.handle = handle;
    const thumb = optionalStr(channel.thumbnailUrl, 2048);
    if (thumb) mutableFields.thumbnailUrl = thumb;
    const sub = optionalStr(channel.subscriberText, 80);
    if (sub) mutableFields.subscriberText = sub;

    if (!snap.exists()) {
      await setDoc(ref, {
        channelId: channel.channelId,
        ownerId: uid,
        ...mutableFields,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, mutableFields);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteChannelFromCloud(
  uid: string,
  channelId: string
): Promise<void> {
  if (!isValidFirestoreId(uid) || !isValidFirestoreId(channelId)) return;
  const path = `users/${uid}/channels/${channelId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'channels', channelId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function subscribeUserChannels(
  uid: string,
  onChannels: (channels: YouTubeChannel[]) => void
): () => void {
  const path = `users/${uid}/channels`;
  const q = query(collection(db, 'users', uid, 'channels'), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: YouTubeChannel[] = snapshot.docs.map((d) => {
        const data = d.data() as Record<string, unknown>;
        return {
          channelId: String(data.channelId || d.id),
          title: String(data.title || 'Channel'),
          handle: typeof data.handle === 'string' ? data.handle : undefined,
          channelUrl: String(data.channelUrl || ''),
          thumbnailUrl: typeof data.thumbnailUrl === 'string' ? data.thumbnailUrl : undefined,
          subscriberText: typeof data.subscriberText === 'string' ? data.subscriberText : undefined,
          addedAt: String(data.addedAt || new Date().toISOString()),
        };
      });
      list.sort((a, b) => b.addedAt.localeCompare(a.addedAt));
      onChannels(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // Logged via handleFirestoreError
      }
    }
  );
}

export async function savePublishToCloud(
  uid: string,
  record: CreatorPublishRecord
): Promise<void> {
  if (!isValidFirestoreId(uid) || !isValidFirestoreId(record.id)) return;
  const path = `users/${uid}/publishes/${record.id}`;
  try {
    const ref = doc(db, 'users', uid, 'publishes', record.id);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        id: record.id,
        ownerId: uid,
        youtubeVideoId: record.youtubeVideoId.slice(0, 64),
        youtubeWatchUrl: record.youtubeWatchUrl.slice(0, 2048),
        youtubeStudioUrl: record.youtubeStudioUrl.slice(0, 2048),
        channelTitle: (record.channelTitle || 'YouTube Channel').slice(0, 200),
        title: record.title.slice(0, 200),
        privacyStatus: record.privacyStatus,
        publishedAt: (record.publishedAt || new Date().toISOString()).slice(0, 64),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        title: record.title.slice(0, 200),
        privacyStatus: record.privacyStatus,
        channelTitle: (record.channelTitle || 'YouTube Channel').slice(0, 200),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function subscribeUserPublishes(
  uid: string,
  onPublishes: (records: CreatorPublishRecord[]) => void
): () => void {
  const path = `users/${uid}/publishes`;
  const q = query(collection(db, 'users', uid, 'publishes'), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const records: CreatorPublishRecord[] = snapshot.docs.map((d) => {
        const data = d.data() as Record<string, unknown>;
        return {
          id: String(data.id || d.id),
          sourceType: 'clip',
          youtubeVideoId: String(data.youtubeVideoId || ''),
          youtubeWatchUrl: String(data.youtubeWatchUrl || ''),
          youtubeStudioUrl: String(data.youtubeStudioUrl || ''),
          channelId: '',
          channelTitle: String(data.channelTitle || 'YouTube Channel'),
          title: String(data.title || 'Published Video'),
          privacyStatus:
            (data.privacyStatus as CreatorPublishRecord['privacyStatus']) || 'unlisted',
          srtAttached: true,
          publishedAt: String(data.publishedAt || new Date().toISOString()),
        };
      });
      records.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
      onPublishes(records);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // Logged via handleFirestoreError
      }
    }
  );
}
