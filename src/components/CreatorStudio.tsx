import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileText,
  Film,
  Link2,
  Loader2,
  LogOut,
  RefreshCw,
  Scissors,
  Search,
  Subtitles,
  Upload,
  X,
} from 'lucide-react';
import type {
  CreatorChannelProfile,
  CreatorPlaylistOption,
  CreatorPublishRecord,
  VideoClip,
  VideoProject,
  YouTubePrivacyStatus,
} from '../../shared/types.ts';
import { MAX_CLIP_DURATION_SECONDS } from '../../shared/types.ts';
import {
  ApiRequestError,
  getClipStreamUrl,
  getClipThumbnailUrl,
  getCreatorAccount,
  getCreatorHistory,
  publishClipToYouTube,
  publishLocalVideoToYouTube,
} from '../services/api.ts';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  clearYouTubeAccessToken,
  getYouTubeAccessToken,
  initGoogleAuth,
  signInWithYouTube,
  signOutYouTube,
} from '../services/googleAuth.ts';
import {
  savePublishToCloud,
  subscribeUserPublishes,
} from '../services/firestoreSync.ts';
import { formatDurationLabel, formatTimecode } from '../utils/time.ts';

interface CreatorStudioProps {
  projects: VideoProject[];
  onOpenStudio: () => void;
}

type SourceMode = 'clips' | 'upload';
type VisibilityChoice = YouTubePrivacyStatus | 'scheduled';
type ClipSortOption = 'newest' | 'title_asc' | 'duration_asc' | 'duration_desc';
type ClipStatusFilter = 'all' | 'unpublished' | 'published';
type ClipFormatFilter = 'all' | '9:16' | '1:1' | '16:9' | 'shorts_60';

interface FlattenedClipItem {
  clip: VideoClip;
  project: VideoProject;
}

interface GroupedClipBucket {
  project: VideoProject;
  items: FlattenedClipItem[];
}

const YOUTUBE_API_ENABLE_URL = `https://console.cloud.google.com/apis/library/youtube.googleapis.com?project=${firebaseConfig.projectId}`;

const YOUTUBE_CATEGORIES: Array<{ id: string; label: string }> = [
  { id: '22', label: 'People & Blogs' },
  { id: '27', label: 'Education' },
  { id: '24', label: 'Entertainment' },
  { id: '28', label: 'Science & Technology' },
  { id: '25', label: 'News & Politics' },
  { id: '1', label: 'Film & Animation' },
  { id: '26', label: 'Howto & Style' },
  { id: '20', label: 'Gaming' },
  { id: '10', label: 'Music' },
];

const GoogleSignInButton: React.FC<{
  onClick: () => void;
  disabled?: boolean;
  label?: string;
}> = ({ onClick, disabled, label = 'Sign in with Google' }) => (
  <motion.button
    type="button"
    onClick={onClick}
    disabled={disabled}
    whileHover={{ y: -1 }}
    whileTap={{ scale: 0.98 }}
    className="inline-flex items-center justify-center gap-3 px-4 py-2.5 bg-white hover:bg-slate-50 active:bg-slate-100 disabled:opacity-60 text-slate-800 border border-slate-300 rounded-lg text-sm font-medium shadow-2xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
  >
    <svg
      version="1.1"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 48 48"
      className="w-[18px] h-[18px] shrink-0 block"
      aria-hidden="true"
    >
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
      <path fill="none" d="M0 0h48v48H0z" />
    </svg>
    <span>{label}</span>
  </motion.button>
);

function formatCompactStat(raw?: string, suffix = ''): string {
  if (!raw) return '';
  const num = Number(raw);
  if (!Number.isFinite(num)) return '';
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M${suffix}`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K${suffix}`;
  return `${num}${suffix}`;
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function defaultScheduleDateTime(): string {
  const d = new Date(Date.now() + 2 * 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

export const CreatorStudio: React.FC<CreatorStudioProps> = ({ projects, onOpenStudio }) => {
  // Auth & connected YouTube channel state
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(() => getYouTubeAccessToken());
  const [signingIn, setSigningIn] = useState(false);
  const [loadingAccount, setLoadingAccount] = useState(false);
  const [channel, setChannel] = useState<CreatorChannelProfile | null>(null);
  const [playlists, setPlaylists] = useState<CreatorPlaylistOption[]>([]);
  const [recentUploads, setRecentUploads] = useState<CreatorPublishRecord[]>([]);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authErrorCode, setAuthErrorCode] = useState<string | undefined>(undefined);

  // Source picker state
  const [sourceMode, setSourceMode] = useState<SourceMode>('clips');
  const [clipFilter, setClipFilter] = useState('');
  const [sortBy, setSortBy] = useState<ClipSortOption>('newest');
  const [statusFilter, setStatusFilter] = useState<ClipStatusFilter>('all');
  const [formatFilter, setFormatFilter] = useState<ClipFormatFilter>('all');
  const [collapsedGroupIds, setCollapsedGroupIds] = useState<Set<string>>(new Set());
  const [selectedClipId, setSelectedClipId] = useState<string>('');
  const [localVideoFile, setLocalVideoFile] = useState<File | null>(null);
  const [localVideoPreviewUrl, setLocalVideoPreviewUrl] = useState<string | null>(null);
  const [localVideoDuration, setLocalVideoDuration] = useState<number>(0);
  const [localSrtFile, setLocalSrtFile] = useState<File | null>(null);

  // Composer form state
  const [title, setTitle] = useState('');
  const [fullMessageUrl, setFullMessageUrl] = useState('');
  const [description, setDescription] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [categoryId, setCategoryId] = useState('22');
  const [visibility, setVisibility] = useState<VisibilityChoice>('unlisted');
  const [scheduleLocal, setScheduleLocal] = useState<string>(defaultScheduleDateTime);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState('');
  const [attachSrt, setAttachSrt] = useState(true);
  const [madeForKids, setMadeForKids] = useState(false);

  // Optional Quick Trim state
  const [trimOpen, setTrimOpen] = useState(false);
  const [trimStartSec, setTrimStartSec] = useState<number>(0);
  const [trimEndSec, setTrimEndSec] = useState<number>(0);

  // Confirmation & publishing state
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishStage, setPublishStage] = useState('');
  const [uploadPercent, setUploadPercent] = useState<number | null>(null);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [lastPublished, setLastPublished] = useState<CreatorPublishRecord | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);

  // Flatten all generated clips across ready projects
  const allClips = useMemo<FlattenedClipItem[]>(() => {
    const items: FlattenedClipItem[] = [];
    for (const project of projects) {
      for (const clip of project.clips || []) {
        items.push({ clip, project });
      }
    }
    return items;
  }, [projects]);

  const publishedByClipId = useMemo(() => {
    const map = new Map<string, CreatorPublishRecord>();
    for (const rec of recentUploads) {
      if (rec.sourceClipId && !map.has(rec.sourceClipId)) {
        map.set(rec.sourceClipId, rec);
      }
    }
    return map;
  }, [recentUploads]);

  const filteredClips = useMemo(() => {
    const q = clipFilter.trim().toLowerCase();
    return allClips.filter(({ clip, project }) => {
      if (
        q &&
        !clip.title.toLowerCase().includes(q) &&
        !project.title.toLowerCase().includes(q)
      ) {
        return false;
      }

      const isPublished = publishedByClipId.has(clip.id);
      if (statusFilter === 'published' && !isPublished) return false;
      if (statusFilter === 'unpublished' && isPublished) return false;

      if (formatFilter === 'shorts_60' && clip.durationSec > 60) return false;
      if (
        (formatFilter === '9:16' || formatFilter === '1:1' || formatFilter === '16:9') &&
        clip.aspectRatio !== formatFilter
      ) {
        return false;
      }

      return true;
    });
  }, [allClips, clipFilter, statusFilter, formatFilter, publishedByClipId]);

  const groupedClips = useMemo<GroupedClipBucket[]>(() => {
    const map = new Map<string, GroupedClipBucket>();
    for (const entry of filteredClips) {
      let bucket = map.get(entry.project.id);
      if (!bucket) {
        bucket = { project: entry.project, items: [] };
        map.set(entry.project.id, bucket);
      }
      bucket.items.push(entry);
    }

    const buckets = Array.from(map.values());
    for (const bucket of buckets) {
      bucket.items.sort((a, b) => {
        if (sortBy === 'title_asc') return a.clip.title.localeCompare(b.clip.title);
        if (sortBy === 'duration_asc') return a.clip.durationSec - b.clip.durationSec;
        if (sortBy === 'duration_desc') return b.clip.durationSec - a.clip.durationSec;
        return a.clip.index - b.clip.index;
      });
    }

    buckets.sort((a, b) => {
      if (sortBy === 'title_asc') return a.project.title.localeCompare(b.project.title);
      if (sortBy === 'duration_asc') {
        const minA = Math.min(...a.items.map((i) => i.clip.durationSec));
        const minB = Math.min(...b.items.map((i) => i.clip.durationSec));
        return minA - minB;
      }
      if (sortBy === 'duration_desc') {
        const maxA = Math.max(...a.items.map((i) => i.clip.durationSec));
        const maxB = Math.max(...b.items.map((i) => i.clip.durationSec));
        return maxB - maxA;
      }
      return new Date(b.project.createdAt).getTime() - new Date(a.project.createdAt).getTime();
    });

    return buckets;
  }, [filteredClips, sortBy]);

  const hasActiveClipFilters =
    clipFilter.trim().length > 0 ||
    statusFilter !== 'all' ||
    formatFilter !== 'all' ||
    sortBy !== 'newest';

  const toggleGroupCollapse = (projectId: string) => {
    setCollapsedGroupIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  const selectedClipEntry = useMemo(
    () => allClips.find((item) => item.clip.id === selectedClipId) || null,
    [allClips, selectedClipId]
  );

  // Clean up local preview blob URL
  useEffect(() => {
    if (!localVideoFile) {
      setLocalVideoPreviewUrl(null);
      setLocalVideoDuration(0);
      return;
    }
    const url = URL.createObjectURL(localVideoFile);
    setLocalVideoPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [localVideoFile]);

  const loadAccountOverview = useCallback(async (token: string) => {
    try {
      setLoadingAccount(true);
      setAuthError(null);
      setAuthErrorCode(undefined);
      const data = await getCreatorAccount(token);
      setChannel(data.channel);
      setPlaylists(data.playlists);
      setRecentUploads(data.recentUploads);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) {
        clearYouTubeAccessToken();
        setAccessToken(null);
        setChannel(null);
        setPlaylists([]);
        setAuthError('Your Google session expired. Sign in again to reconnect YouTube.');
        setAuthErrorCode('sessionExpired');
      } else {
        setChannel(null);
        setAuthError(
          err instanceof Error ? err.message : 'Unable to load connected YouTube channel.'
        );
        setAuthErrorCode(err instanceof ApiRequestError ? err.code : undefined);
      }
    } finally {
      setLoadingAccount(false);
    }
  }, []);

  // Load persisted publish history immediately & bind Firebase Auth listener
  useEffect(() => {
    getCreatorHistory()
      .then((records) => setRecentUploads(records))
      .catch(() => undefined);

    const unsubscribe = initGoogleAuth(
      (user, token) => {
        setAuthUser(user);
        setAccessToken(token);
        void loadAccountOverview(token);
      },
      (user) => {
        setAuthUser(user);
        setAccessToken(null);
        setChannel(null);
        setPlaylists([]);
      },
      { requiredScopeGroup: 'youtube' }
    );

    const existingToken = getYouTubeAccessToken();
    if (existingToken) {
      setAccessToken(existingToken);
      void loadAccountOverview(existingToken);
    }

    return unsubscribe;
  }, [loadAccountOverview]);

  // Merge cloud-synced YouTube publish history for the signed-in Google user
  useEffect(() => {
    if (!authUser?.uid) return;
    return subscribeUserPublishes(authUser.uid, (cloudRecords) => {
      setRecentUploads((prev) => {
        const byId = new Map<string, CreatorPublishRecord>();
        for (const rec of prev) byId.set(rec.id, rec);
        for (const rec of cloudRecords) {
          if (!byId.has(rec.id)) byId.set(rec.id, rec);
        }
        return Array.from(byId.values()).sort((a, b) =>
          b.publishedAt.localeCompare(a.publishedAt)
        );
      });
    });
  }, [authUser?.uid]);

  // Auto-select first available clip when clips load
  useEffect(() => {
    if (sourceMode === 'clips' && !selectedClipId && allClips.length > 0) {
      setSelectedClipId(allClips[0].clip.id);
    }
  }, [sourceMode, selectedClipId, allClips]);

  // Populate composer metadata whenever selected clip changes (including full message link)
  useEffect(() => {
    if (sourceMode !== 'clips' || !selectedClipEntry) return;
    const { clip, project } = selectedClipEntry;
    const ytCopy = clip.socialCopy?.youtube_shorts || clip.socialCopy?.[clip.recommendedPlatform];
    const tags = Array.from(
      new Set([
        ...(ytCopy?.hashtags || []).map((h) => h.replace(/^#/, '')),
        ...(clip.topics || []),
      ])
    ).filter(Boolean);
    const hashtagLine = (ytCopy?.hashtags || [])
      .map((h) => (h.startsWith('#') ? h : `#${h}`))
      .join(' ');
    const sourceLink =
      project.sourceUrl?.trim() ||
      (project.metadata.youtubeVideoId
        ? `https://www.youtube.com/watch?v=${project.metadata.youtubeVideoId}`
        : '');
    const fullMessageLine = sourceLink ? `Watch the full message: ${sourceLink}` : '';
    const fullDesc = [
      ytCopy?.caption || clip.summary || clip.hook,
      fullMessageLine,
      hashtagLine,
    ]
      .filter(Boolean)
      .join('\n\n');

    setTitle(clip.title.slice(0, 100));
    setFullMessageUrl(sourceLink);
    setDescription(fullDesc);
    setTagsText(tags.slice(0, 15).join(', '));
    setAttachSrt(true);
    setTrimOpen(false);
    setTrimStartSec(0);
    setTrimEndSec(Math.round(clip.durationSec * 10) / 10);
    setPublishError(null);
    setLastPublished(null);
  }, [sourceMode, selectedClipEntry]);

  const handleInsertFullMessageLink = () => {
    const cleanUrl = fullMessageUrl.trim();
    if (!cleanUrl) return;
    setDescription((prev) => {
      if (prev.includes(cleanUrl)) return prev;
      const line = `Watch the full message: ${cleanUrl}`;
      return prev.trim() ? `${prev.trim()}\n\n${line}` : line;
    });
  };

  const handleGoogleSignIn = async (forceConsent = false) => {
    try {
      setSigningIn(true);
      setAuthError(null);
      setAuthErrorCode(undefined);
      const { user, accessToken: token } = await signInWithYouTube({ forceConsent });
      setAuthUser(user);
      setAccessToken(token);
      await loadAccountOverview(token);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google sign-in failed.';
      if (!msg.includes('popup-closed-by-user')) {
        setAuthError(msg);
      }
    } finally {
      setSigningIn(false);
    }
  };

  const handleDisconnect = async () => {
    await signOutYouTube();
    setAuthUser(null);
    setAccessToken(null);
    setChannel(null);
    setPlaylists([]);
    setSelectedPlaylistId('');
    setAuthError(null);
    setAuthErrorCode(undefined);
  };

  const handleSelectLocalVideo = (file: File | null) => {
    setLocalVideoFile(file);
    setPublishError(null);
    setLastPublished(null);
    setTrimOpen(false);
    setTrimStartSec(0);
    setTrimEndSec(0);
    if (file) {
      const cleanName = file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
      setTitle(cleanName.slice(0, 100));
      setDescription('');
      setTagsText('');
    }
  };

  const activeDurationSec =
    sourceMode === 'clips' ? selectedClipEntry?.clip.durationSec || 0 : localVideoDuration;

  const isTrimModified = useMemo(() => {
    if (!trimOpen || activeDurationSec <= 0) return false;
    return trimStartSec > 0.25 || (trimEndSec > 0 && trimEndSec < activeDurationSec - 0.25);
  }, [trimOpen, activeDurationSec, trimStartSec, trimEndSec]);

  const effectiveTrimLength = useMemo(() => {
    if (!isTrimModified) return activeDurationSec;
    return Math.max(0, trimEndSec - trimStartSec);
  }, [isTrimModified, activeDurationSec, trimStartSec, trimEndSec]);

  const scheduleIso = useMemo(() => {
    if (visibility !== 'scheduled') return undefined;
    const d = new Date(scheduleLocal);
    if (Number.isNaN(d.getTime())) return undefined;
    return d.toISOString();
  }, [visibility, scheduleLocal]);

  const validationError = useMemo(() => {
    if (!accessToken) return 'Connect your Google account first.';
    if (!channel) return 'No YouTube channel found on this Google account.';
    if (sourceMode === 'clips' && !selectedClipEntry) return 'Select a generated clip to upload.';
    if (sourceMode === 'upload' && !localVideoFile) return 'Choose a local video file to upload.';
    if (!title.trim()) return 'Enter a video title.';
    if (title.trim().length > 100) return 'YouTube titles must be 100 characters or fewer.';
    if (visibility === 'scheduled') {
      if (!scheduleIso || new Date(scheduleIso).getTime() <= Date.now() + 60_000) {
        return 'Scheduled publish time must be in the future.';
      }
    }
    if (isTrimModified) {
      if (trimEndSec <= trimStartSec + 1) {
        return 'Trim end time must be at least 1 second after start time.';
      }
      if (trimEndSec - trimStartSec > MAX_CLIP_DURATION_SECONDS) {
        return 'Quick trim duration must be 5 minutes (300s) or less.';
      }
    }
    return null;
  }, [
    accessToken,
    channel,
    sourceMode,
    selectedClipEntry,
    localVideoFile,
    title,
    visibility,
    scheduleIso,
    isTrimModified,
    trimStartSec,
    trimEndSec,
  ]);

  const selectedPlaylist = useMemo(
    () => playlists.find((p) => p.playlistId === selectedPlaylistId) || null,
    [playlists, selectedPlaylistId]
  );

  const handleConfirmPublish = async () => {
    const token = getYouTubeAccessToken() || accessToken;
    if (!token) {
      setConfirmOpen(false);
      setAuthError('Your Google session expired. Sign in again to upload.');
      return;
    }

    setConfirmOpen(false);
    setPublishing(true);
    setPublishError(null);
    setLastPublished(null);
    setUploadPercent(null);

    try {
      const effectivePrivacy: YouTubePrivacyStatus =
        visibility === 'scheduled' ? 'private' : visibility;
      const parsedTags = tagsText
        .split(',')
        .map((t) => t.replace(/^#/, '').trim())
        .filter(Boolean);

      let record: CreatorPublishRecord;

      if (sourceMode === 'clips' && selectedClipEntry) {
        setPublishStage(
          isTrimModified
            ? 'Trimming clean MP4 and uploading to YouTube...'
            : 'Streaming clean MP4 and captions to YouTube...'
        );
        record = await publishClipToYouTube(token, {
          clipId: selectedClipEntry.clip.id,
          title: title.trim(),
          description: description.trim(),
          tags: parsedTags,
          categoryId,
          privacyStatus: effectivePrivacy,
          publishAt: scheduleIso,
          selfDeclaredMadeForKids: madeForKids,
          attachSrt,
          playlistId: selectedPlaylist?.playlistId,
          playlistTitle: selectedPlaylist?.title,
          ...(isTrimModified ? { trimStartSec, trimEndSec } : {}),
        });
      } else if (sourceMode === 'upload' && localVideoFile) {
        setPublishStage('Uploading video to YouTube Creator Studio...');
        const formData = new FormData();
        formData.append('video', localVideoFile);
        if (localSrtFile && attachSrt) {
          formData.append('srt', localSrtFile);
        }
        formData.append('title', title.trim());
        formData.append('description', description.trim());
        formData.append('tags', parsedTags.join(','));
        formData.append('categoryId', categoryId);
        formData.append('privacyStatus', effectivePrivacy);
        if (scheduleIso) formData.append('publishAt', scheduleIso);
        formData.append('selfDeclaredMadeForKids', String(madeForKids));
        formData.append('attachSrt', String(Boolean(localSrtFile && attachSrt)));
        if (selectedPlaylist) {
          formData.append('playlistId', selectedPlaylist.playlistId);
          formData.append('playlistTitle', selectedPlaylist.title);
        }
        if (isTrimModified) {
          formData.append('trimStartSec', String(trimStartSec));
          formData.append('trimEndSec', String(trimEndSec));
        }

        record = await publishLocalVideoToYouTube(token, formData, (pct) => {
          setUploadPercent(pct);
          if (pct >= 100) {
            setPublishStage('Finalizing upload and captions with YouTube...');
          }
        });
      } else {
        throw new Error('Select a clip or video file to upload.');
      }

      setLastPublished(record);
      setRecentUploads((prev) => [record, ...prev]);
      if (authUser?.uid) {
        void savePublishToCloud(authUser.uid, record).catch(() => undefined);
      }
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) {
        clearYouTubeAccessToken();
        setAccessToken(null);
        setAuthError('Your Google session expired during upload. Sign in again and retry.');
      }
      setPublishError(err instanceof Error ? err.message : 'Upload to YouTube failed.');
    } finally {
      setPublishing(false);
      setPublishStage('');
      setUploadPercent(null);
    }
  };

  const setTrimFromPlayhead = (edge: 'start' | 'end') => {
    const current = videoRef.current?.currentTime;
    if (typeof current !== 'number' || !Number.isFinite(current)) return;
    const rounded = Math.round(current * 10) / 10;
    if (edge === 'start') {
      setTrimStartSec(Math.max(0, Math.min(rounded, Math.max(0, trimEndSec - 1))));
    } else {
      setTrimEndSec(Math.min(activeDurationSec, Math.max(rounded, trimStartSec + 1)));
    }
  };

  const isConnected = Boolean(accessToken);

  return (
    <div className="max-w-[1440px] mx-auto py-5 sm:py-8 px-3 sm:px-6 space-y-5 sm:space-y-6">
      {/* Header Bar */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-4 sm:pb-5 border-b border-slate-200">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-950 text-balance">
            Creator Studio
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 mt-1">
            Connect your YouTube account, quick-trim any clip or video, and publish clean MP4 files with native SRT captions.
          </p>
        </div>

        {isConnected && (
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
            {channel && (
              <a
                href={channel.studioUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                YouTube Studio
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
            <button
              type="button"
              onClick={() => accessToken && loadAccountOverview(accessToken)}
              disabled={loadingAccount}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingAccount ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => void handleGoogleSignIn(false)}
              disabled={signingIn}
              className="inline-flex items-center justify-center px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Switch Account
            </button>
            <button
              type="button"
              onClick={handleDisconnect}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-600 hover:text-red-600 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Disconnect
            </button>
          </div>
        )}
      </div>

      {/* Connected Account Strip OR Sign-In Gate */}
      {!isConnected ? (
        <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-5 sm:gap-6">
          <div className="space-y-2 max-w-2xl">
            <h2 className="text-base sm:text-lg font-semibold text-slate-950">
              Connect your YouTube Creator Account
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              Sign in with Google to load your channel profile and playlists, stream clean MP4 clips straight to YouTube Creator Studio, and attach toggleable SRT closed captions.
            </p>
            <p className="text-xs text-slate-500">
              If your channel is a YouTube Brand Account, choose your channel on step 2 of Google&apos;s sign-in screen · Default visibility is Unlisted.
            </p>
            {authError && (
              <div className="mt-3 p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{authError}</span>
              </div>
            )}
          </div>

          <div className="shrink-0">
            <GoogleSignInButton
              onClick={() => void handleGoogleSignIn(false)}
              disabled={signingIn}
              label={signingIn ? 'Connecting...' : 'Sign in with Google'}
            />
          </div>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl px-4 sm:px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          {loadingAccount && !channel ? (
            <div className="flex items-center gap-3 animate-pulse">
              <div className="w-11 h-11 rounded-full bg-slate-200 shrink-0" />
              <div className="space-y-1.5">
                <div className="h-4 w-44 bg-slate-200 rounded" />
                <div className="h-3 w-56 bg-slate-100 rounded" />
              </div>
            </div>
          ) : channel ? (
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-11 h-11 rounded-full bg-slate-900 ring-2 ring-emerald-200 overflow-hidden shrink-0 flex items-center justify-center text-white text-xs font-semibold">
                {channel.avatarUrl ? (
                  <img
                    src={channel.avatarUrl}
                    alt={channel.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  channel.title.slice(0, 2).toUpperCase()
                )}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-semibold text-slate-950 truncate">{channel.title}</p>
                  <span className="text-xs font-medium text-emerald-700 shrink-0">Connected</span>
                </div>
                <p className="text-xs text-slate-500 tabular-nums truncate">
                  {[
                    channel.handle,
                    formatCompactStat(channel.subscriberCount, ' subscribers'),
                    formatCompactStat(channel.videoCount, ' videos'),
                    `${playlists.length} playlists`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
            </div>
          ) : authError ? (
            <div className="text-xs sm:text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg px-3.5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 w-full">
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                <div className="min-w-0">
                  <p className="font-semibold text-red-900">Unable to load your YouTube channel</p>
                  <p className="text-xs text-red-700 mt-0.5 leading-relaxed">{authError}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {authErrorCode === 'accessNotConfigured' && (
                  <a
                    href={YOUTUBE_API_ENABLE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors whitespace-nowrap"
                  >
                    Enable YouTube API
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => void handleGoogleSignIn(true)}
                  disabled={signingIn}
                  className="px-3 py-1.5 text-xs font-medium text-red-800 bg-white border border-red-300 hover:bg-red-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                >
                  Reconnect & Grant Access
                </button>
              </div>
            </div>
          ) : (
            <div className="text-xs sm:text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3.5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 w-full">
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                <div>
                  <p className="font-medium">
                    No YouTube channel attached to the selected Google profile ({authUser?.email || 'this account'}).
                  </p>
                  <p className="text-xs text-amber-800 mt-0.5 leading-relaxed">
                    If your channel is under a YouTube Brand Account, click Select Channel Account and pick your Brand Account on Google&apos;s chooser.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleGoogleSignIn(true)}
                disabled={signingIn}
                className="px-3 py-1.5 text-xs font-medium text-amber-950 bg-white border border-amber-300 hover:bg-amber-100/60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Select Channel Account
              </button>
            </div>
          )}
        </div>
      )}

      {/* Main Publishing Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 items-start">
        {/* Left Sticky Column: Publishing Source Picker */}
        <aside className="lg:col-span-4 lg:sticky lg:top-20 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col max-h-[460px] lg:max-h-[calc(100vh-6.5rem)]">
          <div className="p-3.5 sm:p-4 border-b border-slate-200 space-y-2.5 shrink-0">
            <div
              role="tablist"
              aria-label="Publishing source"
              className="grid grid-cols-2 p-1 bg-slate-100 rounded-lg border border-slate-200/80"
            >
              <button
                type="button"
                role="tab"
                aria-selected={sourceMode === 'clips'}
                onClick={() => setSourceMode('clips')}
                className={`relative inline-flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  sourceMode === 'clips'
                    ? 'text-slate-950'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {sourceMode === 'clips' && (
                  <motion.span
                    layoutId="creator-source-tab"
                    transition={{ type: 'spring', stiffness: 450, damping: 35 }}
                    className="absolute inset-0 bg-white rounded-md shadow-2xs"
                  />
                )}
                <Film className={`relative z-10 w-3.5 h-3.5 ${sourceMode === 'clips' ? 'text-red-600' : ''}`} />
                <span className="relative z-10">Generated Clips</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sourceMode === 'upload'}
                onClick={() => setSourceMode('upload')}
                className={`relative inline-flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  sourceMode === 'upload'
                    ? 'text-slate-950'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {sourceMode === 'upload' && (
                  <motion.span
                    layoutId="creator-source-tab"
                    transition={{ type: 'spring', stiffness: 450, damping: 35 }}
                    className="absolute inset-0 bg-white rounded-md shadow-2xs"
                  />
                )}
                <Upload className={`relative z-10 w-3.5 h-3.5 ${sourceMode === 'upload' ? 'text-red-600' : ''}`} />
                <span className="relative z-10">Direct Upload</span>
              </button>
            </div>

            {sourceMode === 'clips' && allClips.length > 0 && (
              <div className="space-y-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={clipFilter}
                    onChange={(e) => setClipFilter(e.target.value)}
                    placeholder="Search clip or video title"
                    aria-label="Search generated clips"
                    className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600 focus:border-red-600"
                  />
                </div>

                {/* Sort & Filters */}
                <div className="grid grid-cols-3 gap-1.5">
                  <select
                    aria-label="Sort clips"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as ClipSortOption)}
                    className="w-full px-2 py-1.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600"
                  >
                    <option value="newest">Newest</option>
                    <option value="title_asc">Title A–Z</option>
                    <option value="duration_asc">Shortest</option>
                    <option value="duration_desc">Longest</option>
                  </select>

                  <select
                    aria-label="Filter by upload status"
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value as ClipStatusFilter)}
                    className="w-full px-2 py-1.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600"
                  >
                    <option value="all">All Status</option>
                    <option value="unpublished">Not Uploaded</option>
                    <option value="published">Uploaded</option>
                  </select>

                  <select
                    aria-label="Filter by format"
                    value={formatFilter}
                    onChange={(e) => setFormatFilter(e.target.value as ClipFormatFilter)}
                    className="w-full px-2 py-1.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600"
                  >
                    <option value="all">All Formats</option>
                    <option value="shorts_60">Shorts ≤60s</option>
                    <option value="9:16">9:16</option>
                    <option value="1:1">1:1</option>
                    <option value="16:9">16:9</option>
                  </select>
                </div>

                <div className="flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
                  <span>
                    {filteredClips.length} of {allClips.length}{' '}
                    {allClips.length === 1 ? 'clip' : 'clips'} · {groupedClips.length}{' '}
                    {groupedClips.length === 1 ? 'title' : 'titles'}
                  </span>
                  {hasActiveClipFilters && (
                    <button
                      type="button"
                      onClick={() => {
                        setClipFilter('');
                        setSortBy('newest');
                        setStatusFilter('all');
                        setFormatFilter('all');
                      }}
                      className="font-medium text-red-600 hover:text-red-700 cursor-pointer"
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {sourceMode === 'clips' ? (
            <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-slate-200/80">
              {allClips.length === 0 ? (
                <div className="p-8 text-center space-y-3">
                  <Film className="w-7 h-7 text-slate-400 mx-auto" />
                  <p className="text-sm font-medium text-slate-900">No generated clips yet</p>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    Generate clips in Studio first, or switch to Direct Upload to publish any video file directly.
                  </p>
                  <button
                    type="button"
                    onClick={onOpenStudio}
                    className="px-3.5 py-1.5 text-xs font-medium text-white bg-slate-950 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
                  >
                    Go to Studio
                  </button>
                </div>
              ) : groupedClips.length === 0 ? (
                <div className="p-6 text-center space-y-2">
                  <p className="text-xs text-slate-500">No clips match your current filters.</p>
                  <button
                    type="button"
                    onClick={() => {
                      setClipFilter('');
                      setSortBy('newest');
                      setStatusFilter('all');
                      setFormatFilter('all');
                    }}
                    className="text-xs font-medium text-red-600 hover:text-red-700 cursor-pointer"
                  >
                    Clear filters
                  </button>
                </div>
              ) : (
                groupedClips.map(({ project, items }) => {
                  const isCollapsed = collapsedGroupIds.has(project.id);
                  return (
                    <div key={project.id} className="bg-white">
                      {/* Collapsible Video Title Group Header */}
                      <button
                        type="button"
                        onClick={() => toggleGroupCollapse(project.id)}
                        className="w-full px-3.5 py-2.5 bg-slate-50/90 hover:bg-slate-100/80 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer sticky top-0 z-10 border-b border-slate-100"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {isCollapsed ? (
                            <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                          )}
                          <span className="text-xs font-semibold text-slate-900 truncate">
                            {project.title}
                          </span>
                        </div>
                        <span className="text-[11px] font-mono tabular-nums text-slate-500 shrink-0">
                          {items.length}
                        </span>
                      </button>

                      {!isCollapsed && (
                        <div className="divide-y divide-slate-100">
                          {items.map(({ clip }) => {
                            const isSelected = clip.id === selectedClipId;
                            const publishedRec = publishedByClipId.get(clip.id);
                            const thumb = clip.thumbnailFileName
                              ? getClipThumbnailUrl(clip.id)
                              : project.metadata.thumbnailUrl;

                            return (
                              <button
                                key={clip.id}
                                type="button"
                                onClick={() => setSelectedClipId(clip.id)}
                                className={`group w-full p-3 flex items-start gap-3 text-left transition-colors cursor-pointer ${
                                  isSelected ? 'bg-red-50/60' : 'hover:bg-slate-50'
                                }`}
                              >
                                <div className="relative w-20 aspect-video rounded-md bg-slate-900 overflow-hidden shrink-0">
                                  {thumb ? (
                                    <img
                                      src={thumb}
                                      alt={clip.title}
                                      referrerPolicy="no-referrer"
                                      className="w-full h-full object-cover transition-transform duration-300 ease-out group-hover:scale-105"
                                    />
                                  ) : (
                                    <div className="w-full h-full flex items-center justify-center text-slate-500">
                                      <Film className="w-4 h-4" />
                                    </div>
                                  )}
                                  <span className="absolute bottom-1 right-1 px-1 py-0.5 text-[10px] font-mono tabular-nums text-white bg-slate-950/85 rounded">
                                    {formatDurationLabel(clip.durationSec)}
                                  </span>
                                </div>

                                <div className="min-w-0 flex-1">
                                  <p
                                    className={`text-xs font-semibold leading-snug line-clamp-2 transition-colors ${
                                      isSelected ? 'text-red-700' : 'text-slate-950'
                                    }`}
                                  >
                                    {clip.index}. {clip.title}
                                  </p>
                                  <p className="text-[11px] text-slate-500 truncate mt-1 tabular-nums">
                                    {[
                                      clip.aspectRatio,
                                      formatTimecode(clip.startSec) + '–' + formatTimecode(clip.endSec),
                                      publishedRec ? 'Uploaded' : null,
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </p>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          ) : (
            <div className="p-5 space-y-4">
              <label
                className={`block border-2 border-dashed rounded-xl p-6 text-center cursor-pointer transition-colors ${
                  localVideoFile
                    ? 'border-emerald-300 bg-emerald-50/40'
                    : 'border-slate-300 hover:border-red-400 hover:bg-red-50/20'
                }`}
              >
                <input
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.webm,.mkv"
                  className="hidden"
                  onChange={(e) => handleSelectLocalVideo(e.target.files?.[0] || null)}
                />
                <Upload className={`w-6 h-6 mx-auto mb-2 ${localVideoFile ? 'text-emerald-600' : 'text-slate-400'}`} />
                <p className="text-sm font-medium text-slate-900">
                  {localVideoFile ? localVideoFile.name : 'Choose video file'}
                </p>
                <p className="text-xs text-slate-500 mt-1 tabular-nums">
                  {localVideoFile
                    ? formatFileSize(localVideoFile.size)
                    : 'MP4, MOV, WebM, or MKV up to 500 MB'}
                </p>
              </label>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-700">
                  Optional SRT Subtitle File
                </label>
                <div className="flex items-center gap-2">
                  <label className="flex-1 flex items-center gap-2 px-3 py-2 text-xs text-slate-700 bg-slate-50 border border-slate-300 hover:bg-slate-100 rounded-lg cursor-pointer truncate">
                    <FileText className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span className="truncate">
                      {localSrtFile ? localSrtFile.name : 'Attach .srt caption file'}
                    </span>
                    <input
                      type="file"
                      accept=".srt,text/plain"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0] || null;
                        setLocalSrtFile(f);
                        if (f) setAttachSrt(true);
                      }}
                    />
                  </label>
                  {localSrtFile && (
                    <button
                      type="button"
                      onClick={() => setLocalSrtFile(null)}
                      aria-label="Remove subtitle file"
                      className="p-2 text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </aside>

        {/* Right Column: YouTube Publish Composer + Recent Uploads */}
        <section className="lg:col-span-8 space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            {/* Preview + Quick Trim */}
            <div className="p-5 border-b border-slate-200 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-950">Publish to YouTube</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Clean MP4 video with optional native SRT caption track.
                  </p>
                </div>

                {activeDurationSec > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setTrimOpen((prev) => {
                        const next = !prev;
                        if (next && trimEndSec <= 0) {
                          setTrimStartSec(0);
                          setTrimEndSec(
                            Math.min(MAX_CLIP_DURATION_SECONDS, Math.round(activeDurationSec * 10) / 10)
                          );
                        }
                        return next;
                      });
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                      trimOpen
                        ? 'text-red-700 bg-red-50 border-red-200'
                        : 'text-slate-700 bg-white border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <Scissors className="w-3.5 h-3.5" />
                    {trimOpen ? 'Hide Quick Trim' : 'Quick Trim'}
                  </button>
                )}
              </div>

              {sourceMode === 'clips' && selectedClipEntry ? (
                <div className="rounded-lg bg-slate-950 overflow-hidden aspect-video max-h-[340px] flex items-center justify-center">
                  {selectedClipEntry.clip.fileName ? (
                    <video
                      key={selectedClipEntry.clip.id}
                      ref={videoRef}
                      src={getClipStreamUrl(
                        selectedClipEntry.clip.id,
                        selectedClipEntry.clip.updatedAt
                      )}
                      controls
                      playsInline
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <div className="p-6 text-center space-y-1.5">
                      <p className="text-xs font-medium text-white">
                        {selectedClipEntry.clip.title}
                      </p>
                      <p className="text-xs text-slate-400 tabular-nums">
                        Clean MP4 ({formatDurationLabel(selectedClipEntry.clip.durationSec)}) will be rendered automatically before upload.
                      </p>
                    </div>
                  )}
                </div>
              ) : sourceMode === 'upload' && localVideoPreviewUrl ? (
                <div className="rounded-lg bg-slate-950 overflow-hidden aspect-video max-h-[340px] flex items-center justify-center">
                  <video
                    ref={videoRef}
                    src={localVideoPreviewUrl}
                    controls
                    playsInline
                    onLoadedMetadata={(e) => {
                      const dur = e.currentTarget.duration;
                      if (Number.isFinite(dur) && dur > 0) {
                        setLocalVideoDuration(dur);
                        setTrimStartSec(0);
                        setTrimEndSec(Math.min(MAX_CLIP_DURATION_SECONDS, Math.round(dur * 10) / 10));
                      }
                    }}
                    className="w-full h-full object-contain"
                  />
                </div>
              ) : (
                <div className="rounded-lg bg-slate-50 border border-slate-200 p-8 text-center text-xs text-slate-500">
                  Select a generated clip or upload a local video on the left to preview and publish.
                </div>
              )}

              {/* Quick Trim Controls */}
              <AnimatePresence initial={false}>
                {trimOpen && activeDurationSec > 0 && (
                  <motion.div
                    key="quick-trim-panel"
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                    className="overflow-hidden"
                  >
                    <div className="p-3.5 bg-red-50/40 border border-red-200/70 rounded-lg space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-medium text-slate-900">
                          Quick Trim Before Upload (max 5:00)
                        </span>
                        <span className="text-xs font-mono tabular-nums text-red-700 font-medium">
                          Output: {formatTimecode(effectiveTrimLength)}
                        </span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="text-xs text-slate-600 w-14 shrink-0">Start (s)</label>
                          <input
                            type="number"
                            min={0}
                            max={Math.max(0, activeDurationSec - 1)}
                            step={0.5}
                            value={trimStartSec}
                            onChange={(e) => setTrimStartSec(Math.max(0, Number(e.target.value) || 0))}
                            className="w-24 px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-md"
                          />
                          <button
                            type="button"
                            onClick={() => setTrimFromPlayhead('start')}
                            className="px-2 py-1.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md cursor-pointer"
                          >
                            Use Playhead
                          </button>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="text-xs text-slate-600 w-14 shrink-0">End (s)</label>
                          <input
                            type="number"
                            min={1}
                            max={activeDurationSec}
                            step={0.5}
                            value={trimEndSec}
                            onChange={(e) =>
                              setTrimEndSec(Math.min(activeDurationSec, Number(e.target.value) || 0))
                            }
                            className="w-24 px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-md"
                          />
                          <button
                            type="button"
                            onClick={() => setTrimFromPlayhead('end')}
                            className="px-2 py-1.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md cursor-pointer"
                          >
                            Use Playhead
                          </button>
                        </div>
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Metadata Form */}
            <div className="p-4 sm:p-5 space-y-5">
              {/* Title */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="yt-title" className="text-xs font-medium text-slate-700">
                    Title
                  </label>
                  <span
                    className={`text-xs font-mono tabular-nums ${
                      title.length > 100 ? 'text-red-600' : 'text-slate-400'
                    }`}
                  >
                    {title.length} / 100
                  </span>
                </div>
                <input
                  id="yt-title"
                  type="text"
                  maxLength={100}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Enter YouTube video or Short title"
                  className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600"
                />
              </div>

              {/* Full Message Link */}
              <div className="space-y-1.5">
                <label htmlFor="yt-full-link" className="text-xs font-medium text-slate-700">
                  Full message link (included in description)
                </label>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <div className="relative flex-1">
                    <Link2 className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="yt-full-link"
                      type="url"
                      value={fullMessageUrl}
                      onChange={(e) => setFullMessageUrl(e.target.value)}
                      placeholder="https://www.youtube.com/watch?v=..."
                      className="w-full pl-8 pr-3 py-2 text-xs sm:text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={!fullMessageUrl.trim() || description.includes(fullMessageUrl.trim())}
                    onClick={handleInsertFullMessageLink}
                    className="px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-45 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {fullMessageUrl.trim() && description.includes(fullMessageUrl.trim())
                      ? 'Link Included'
                      : 'Insert Link'}
                  </button>
                </div>
              </div>

              {/* Description */}
              <div className="space-y-1.5">
                <label htmlFor="yt-desc" className="text-xs font-medium text-slate-700">
                  Description, Full Message Link & Hashtags
                </label>
                <textarea
                  id="yt-desc"
                  rows={5}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Add description, full message link, and #Shorts or topic hashtags"
                  className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600 resize-y"
                />
              </div>

              {/* Tags + Category + Playlist */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5 sm:col-span-2">
                  <label htmlFor="yt-tags" className="text-xs font-medium text-slate-700">
                    Tags (comma separated)
                  </label>
                  <input
                    id="yt-tags"
                    type="text"
                    value={tagsText}
                    onChange={(e) => setTagsText(e.target.value)}
                    placeholder="shorts, podcast, highlights"
                    className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="yt-category" className="text-xs font-medium text-slate-700">
                    Category
                  </label>
                  <select
                    id="yt-category"
                    value={categoryId}
                    onChange={(e) => setCategoryId(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  >
                    {YOUTUBE_CATEGORIES.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="yt-playlist" className="text-xs font-medium text-slate-700">
                    Add to Playlist (optional)
                  </label>
                  <select
                    id="yt-playlist"
                    value={selectedPlaylistId}
                    onChange={(e) => setSelectedPlaylistId(e.target.value)}
                    disabled={!isConnected || playlists.length === 0}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50 disabled:text-slate-400"
                  >
                    <option value="">
                      {!isConnected
                        ? 'Sign in to load playlists'
                        : playlists.length === 0
                          ? 'No playlists on channel'
                          : 'Do not add to a playlist'}
                    </option>
                    {playlists.map((pl) => (
                      <option key={pl.playlistId} value={pl.playlistId}>
                        {pl.title} ({pl.itemCount})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Visibility */}
              <div className="space-y-2">
                <span className="block text-xs font-medium text-slate-700">Visibility</span>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(
                    [
                      { id: 'unlisted', label: 'Unlisted', note: 'Anyone with link' },
                      { id: 'private', label: 'Private', note: 'Only you' },
                      { id: 'public', label: 'Public', note: 'Live immediately' },
                      { id: 'scheduled', label: 'Scheduled', note: 'Pick publish time' },
                    ] as Array<{ id: VisibilityChoice; label: string; note: string }>
                  ).map((opt) => {
                    const active = visibility === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setVisibility(opt.id)}
                        className={`p-2.5 text-left rounded-lg border transition-colors cursor-pointer ${
                          active
                            ? 'border-red-600 bg-red-50/60'
                            : 'border-slate-200 hover:border-slate-300 bg-white'
                        }`}
                      >
                        <p
                          className={`text-xs font-semibold ${
                            active ? 'text-red-700' : 'text-slate-900'
                          }`}
                        >
                          {opt.label}
                        </p>
                        <p className="text-[11px] text-slate-500 mt-0.5">{opt.note}</p>
                      </button>
                    );
                  })}
                </div>

                {visibility === 'scheduled' && (
                  <div className="pt-1 flex items-center gap-2.5">
                    <CalendarClock className="w-4 h-4 text-slate-500 shrink-0" />
                    <input
                      type="datetime-local"
                      value={scheduleLocal}
                      onChange={(e) => setScheduleLocal(e.target.value)}
                      className="px-3 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600"
                    />
                  </div>
                )}
              </div>

              {/* Captions + Audience Compliance */}
              <div className="pt-1 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-slate-100">
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={attachSrt}
                    disabled={sourceMode === 'upload' && !localSrtFile}
                    onChange={(e) => setAttachSrt(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 text-red-600 focus:ring-red-600"
                  />
                  <Subtitles className="w-4 h-4 text-slate-500" />
                  <span>
                    {sourceMode === 'clips'
                      ? 'Attach native English .srt caption track'
                      : localSrtFile
                        ? `Attach ${localSrtFile.name} caption track`
                        : 'Attach .srt caption track (select file on left)'}
                  </span>
                </label>

                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={madeForKids}
                    onChange={(e) => setMadeForKids(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 text-red-600 focus:ring-red-600"
                  />
                  <span>Made for Kids</span>
                </label>
              </div>

              {/* Progress / Error / Receipt Banners */}
              <AnimatePresence initial={false}>
                {publishing && (
                  <motion.div
                    key="youtube-upload-progress"
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                    className="p-3.5 bg-red-50/75 border border-red-200 rounded-lg space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs font-medium text-red-950">
                      <span className="inline-flex items-center gap-2">
                        <Loader2 className="w-3.5 h-3.5 text-red-600 animate-spin" />
                        {publishStage || 'Uploading to YouTube...'}
                      </span>
                      {uploadPercent !== null && (
                        <span className="font-mono tabular-nums">{uploadPercent}%</span>
                      )}
                    </div>
                    <div className="relative h-2 bg-red-100 rounded-full overflow-hidden">
                      <div
                        className="relative h-full bg-gradient-to-r from-red-600 to-rose-500 rounded-full transition-all duration-300 overflow-hidden"
                        style={{ width: `${uploadPercent !== null ? uploadPercent : 65}%` }}
                      >
                        <div className="absolute inset-0 animate-progress-sheen" />
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {publishError && (
                <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{publishError}</span>
                </div>
              )}

              <AnimatePresence initial={false}>
                {lastPublished && (
                  <motion.div
                    key={`published-${lastPublished.id}`}
                    initial={{ opacity: 0, y: 8, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                    className="p-4 bg-emerald-50 border border-emerald-200 rounded-lg space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                        <div>
                          <p className="text-xs font-semibold text-emerald-950">
                            Uploaded to {lastPublished.channelTitle}
                          </p>
                          <p className="text-xs text-emerald-800 mt-0.5">
                            {lastPublished.title} · {lastPublished.privacyStatus}
                            {lastPublished.srtAttached ? ' · SRT captions attached' : ''}
                          </p>
                        </div>
                      </div>
                    </div>
                    {(lastPublished.srtWarning || lastPublished.playlistWarning) && (
                      <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5">
                        {[lastPublished.srtWarning, lastPublished.playlistWarning]
                          .filter(Boolean)
                          .join(' ')}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-2.5">
                      <a
                        href={lastPublished.youtubeStudioUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-950 hover:bg-slate-800 rounded-lg transition-colors"
                      >
                        Open in YouTube Studio
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                      <a
                        href={lastPublished.youtubeWatchUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-900 bg-white border border-emerald-300 hover:bg-emerald-100/50 rounded-lg transition-colors"
                      >
                        Watch Video
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Primary Action Row */}
              <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <p className="text-xs text-slate-500">
                  {validationError ? validationError : 'Ready to upload to your connected channel.'}
                </p>

                <motion.button
                  type="button"
                  whileHover={{ y: -1 }}
                  whileTap={{ scale: 0.98 }}
                  disabled={Boolean(validationError) || publishing}
                  onClick={() => setConfirmOpen(true)}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 rounded-lg shadow-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {publishing ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Uploading...
                    </>
                  ) : (
                    <>
                      <Upload className="w-4 h-4" />
                      Upload to YouTube
                    </>
                  )}
                </motion.button>
              </div>
            </div>
          </div>

          {/* Recent Uploads Ledger */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-950">Recent YouTube Uploads</h2>
              <span className="text-xs text-slate-500 tabular-nums">
                {recentUploads.length} {recentUploads.length === 1 ? 'upload' : 'uploads'}
              </span>
            </div>

            {recentUploads.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Clips and videos you upload to YouTube Creator Studio will be tracked here.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {recentUploads.slice(0, 15).map((item) => (
                  <div
                    key={item.id}
                    className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-950 truncate">{item.title}</p>
                      <p className="text-xs text-slate-500 mt-0.5 tabular-nums truncate">
                        {[
                          item.channelTitle,
                          item.publishAt
                            ? `Scheduled ${formatDateTime(item.publishAt)}`
                            : item.privacyStatus,
                          item.srtAttached ? 'SRT attached' : null,
                          item.playlistTitle ? `Playlist: ${item.playlistTitle}` : null,
                          formatDateTime(item.publishedAt),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <a
                        href={item.youtubeStudioUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
                      >
                        YouTube Studio
                        <ExternalLink className="w-3 h-3" />
                      </a>
                      <a
                        href={item.youtubeWatchUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap"
                      >
                        Watch
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Mandatory Pre-Publish Confirmation Modal */}
      <AnimatePresence>
        {confirmOpen && channel && (
          <motion.div
            key="confirm-upload-backdrop"
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-upload-title"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
          >
            <motion.div
              key="confirm-upload-dialog"
              initial={{ opacity: 0, scale: 0.96, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ type: 'spring', stiffness: 440, damping: 32 }}
              className="bg-white border border-slate-200 rounded-xl max-w-md w-full max-h-[90vh] overflow-y-auto shadow-xl"
            >
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                <h3 id="confirm-upload-title" className="text-base font-semibold text-slate-950">
                  Confirm Upload to YouTube
                </h3>
                <button
                  type="button"
                  onClick={() => setConfirmOpen(false)}
                  aria-label="Close confirmation dialog"
                  className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-3 text-xs text-slate-600">
                <p>
                  This will publish a video directly to your connected YouTube channel. Review the details below before uploading:
                </p>

                <dl className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-2">
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500">Channel</dt>
                    <dd className="font-medium text-slate-950 text-right truncate">{channel.title}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500">Title</dt>
                    <dd className="font-medium text-slate-950 text-right line-clamp-2">{title.trim()}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500">Visibility</dt>
                    <dd className="font-medium text-slate-950 text-right capitalize">
                      {visibility === 'scheduled' && scheduleIso
                        ? `Scheduled (${formatDateTime(scheduleIso)})`
                        : visibility}
                    </dd>
                  </div>
                  {isTrimModified && (
                    <div className="flex justify-between gap-3">
                      <dt className="text-slate-500">Quick Trim</dt>
                      <dd className="font-mono tabular-nums font-medium text-slate-950">
                        {formatTimecode(trimStartSec)} – {formatTimecode(trimEndSec)}
                      </dd>
                    </div>
                  )}
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500">SRT Captions</dt>
                    <dd className="font-medium text-slate-950 text-right">
                      {attachSrt && (sourceMode === 'clips' || localSrtFile)
                        ? 'Attach native English .srt'
                        : 'None'}
                    </dd>
                  </div>
                  {selectedPlaylist && (
                    <div className="flex justify-between gap-3">
                      <dt className="text-slate-500">Playlist</dt>
                      <dd className="font-medium text-slate-950 text-right truncate">
                        {selectedPlaylist.title}
                      </dd>
                    </div>
                  )}
                </dl>
              </div>

              <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setConfirmOpen(false)}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  onClick={handleConfirmPublish}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  Confirm & Upload
                </motion.button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
