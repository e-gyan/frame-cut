import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Copy,
  ListVideo,
  Loader2,
  Plus,
  Radio,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  Tv,
  Video,
} from 'lucide-react';
import type {
  ChannelContentTab,
  ChannelPlaylistItem,
  ChannelVideoItem,
  ClipPreferences,
  VideoProject,
  YouTubeChannel,
  YouTubeChannelSearchResult,
} from '../../shared/types.ts';
import {
  addYouTubeChannel,
  createUrlProject,
  getChannelContent,
  getPlaylistVideos,
  listChannels,
  removeYouTubeChannel,
  searchYouTubeChannelsApi,
} from '../services/api.ts';
import {
  deleteChannelFromCloud,
  saveChannelToCloud,
  subscribeUserChannels,
} from '../services/firestoreSync.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';

interface ChannelsHubProps {
  authUserId?: string | null;
  onProjectStarted: (project: VideoProject) => void;
  onCustomizeInStudio: (prefill: { url: string; title: string }) => void;
}

const DEFAULT_CHANNEL_PREFERENCES: ClipPreferences = {
  clipCountMode: 'auto',
  targetClipCount: 4,
  maxClipDurationSec: undefined,
  aspectRatio: undefined,
  targetPlatforms: [],
  tone: undefined,
  tones: [],
  focusPrompt: '',
};

const CONTENT_TABS: Array<{ id: ChannelContentTab; label: string; icon: React.ReactNode }> = [
  { id: 'videos', label: 'Videos', icon: <Video className="w-3.5 h-3.5" /> },
  { id: 'live', label: 'Live', icon: <Radio className="w-3.5 h-3.5" /> },
  { id: 'playlists', label: 'Playlists', icon: <ListVideo className="w-3.5 h-3.5" /> },
];

interface ContinuationState {
  token?: string;
  apiKey?: string;
  clientVersion?: string;
}

function formatViews(views?: number): string {
  if (!views || Number.isNaN(views)) return '';
  if (views >= 1_000_000) return `${(views / 1_000_000).toFixed(1)}M views`;
  if (views >= 1_000) return `${Math.round(views / 1_000)}K views`;
  return `${views} views`;
}

function formatDate(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function mergeUniqueVideos(existing: ChannelVideoItem[], incoming: ChannelVideoItem[]): ChannelVideoItem[] {
  const seen = new Set(existing.map((item) => item.videoId));
  const merged = [...existing];
  for (const item of incoming) {
    if (!seen.has(item.videoId)) {
      seen.add(item.videoId);
      merged.push(item);
    }
  }
  return merged;
}

function mergeUniquePlaylists(
  existing: ChannelPlaylistItem[],
  incoming: ChannelPlaylistItem[]
): ChannelPlaylistItem[] {
  const seen = new Set(existing.map((item) => item.playlistId));
  const merged = [...existing];
  for (const item of incoming) {
    if (!seen.has(item.playlistId)) {
      seen.add(item.playlistId);
      merged.push(item);
    }
  }
  return merged;
}

export const ChannelsHub: React.FC<ChannelsHubProps> = ({
  authUserId,
  onProjectStarted,
  onCustomizeInStudio,
}) => {
  const [savedChannels, setSavedChannels] = useState<YouTubeChannel[]>([]);
  const [loadingSaved, setLoadingSaved] = useState(true);
  const [selectedChannelId, setSelectedChannelId] = useState<string>('');
  const [activeTab, setActiveTab] = useState<ChannelContentTab>('videos');
  const [pendingRemoveChannel, setPendingRemoveChannel] = useState<YouTubeChannel | null>(null);
  const [removingChannel, setRemovingChannel] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<YouTubeChannelSearchResult[]>([]);
  const [searchTouched, setSearchTouched] = useState(false);
  const [addingId, setAddingId] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [videos, setVideos] = useState<ChannelVideoItem[]>([]);
  const [playlists, setPlaylists] = useState<ChannelPlaylistItem[]>([]);
  const [tabContinuation, setTabContinuation] = useState<ContinuationState>({});
  const [loadingContent, setLoadingContent] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [contentFilter, setContentFilter] = useState('');
  const [contentError, setContentError] = useState<string | null>(null);

  // Playlist drill-down state
  const [activePlaylist, setActivePlaylist] = useState<ChannelPlaylistItem | null>(null);
  const [playlistVideos, setPlaylistVideos] = useState<ChannelVideoItem[]>([]);
  const [playlistContinuation, setPlaylistContinuation] = useState<ContinuationState>({});
  const [loadingPlaylist, setLoadingPlaylist] = useState(false);
  const [loadingMorePlaylist, setLoadingMorePlaylist] = useState(false);

  const [generatingVideoId, setGeneratingVideoId] = useState<string | null>(null);
  const [copiedVideoId, setCopiedVideoId] = useState<string | null>(null);
  const [selectedVideoIds, setSelectedVideoIds] = useState<Set<string>>(new Set());
  const [batchGenerating, setBatchGenerating] = useState(false);

  const tabRequestIdRef = useRef(0);
  const playlistRequestIdRef = useRef(0);

  const savedIdSet = useMemo(
    () => new Set(savedChannels.map((c) => c.channelId)),
    [savedChannels]
  );

  const activeChannel = useMemo(
    () => savedChannels.find((c) => c.channelId === selectedChannelId) || null,
    [savedChannels, selectedChannelId]
  );

  const loadSavedChannels = useCallback(async () => {
    try {
      setLoadingSaved(true);
      const list = await listChannels();
      setSavedChannels(list);
      if (list.length > 0) {
        setSelectedChannelId((prev) =>
          prev && list.some((c) => c.channelId === prev) ? prev : list[0].channelId
        );
      }
    } catch {
      // Keep existing state if offline
    } finally {
      setLoadingSaved(false);
    }
  }, []);

  useEffect(() => {
    void loadSavedChannels();
  }, [loadSavedChannels]);

  useEffect(() => {
    if (!authUserId) return;
    return subscribeUserChannels(authUserId, (cloudChannels) => {
      setSavedChannels((prev) => {
        const byId = new Map<string, YouTubeChannel>();
        for (const ch of cloudChannels) byId.set(ch.channelId, ch);
        for (const ch of prev) {
          if (!byId.has(ch.channelId)) byId.set(ch.channelId, ch);
        }
        const merged = Array.from(byId.values()).sort((a, b) =>
          b.addedAt.localeCompare(a.addedAt)
        );
        if (merged.length > 0) {
          setSelectedChannelId((curr) =>
            curr && merged.some((c) => c.channelId === curr) ? curr : merged[0].channelId
          );
        }
        return merged;
      });
    });
  }, [authUserId]);

  const loadChannelTab = useCallback(async (channelId: string, tab: ChannelContentTab) => {
    const reqId = ++tabRequestIdRef.current;
    if (!channelId) {
      setVideos([]);
      setPlaylists([]);
      setTabContinuation({});
      return;
    }

    try {
      setLoadingContent(true);
      setContentError(null);
      setSelectedVideoIds(new Set());
      setActivePlaylist(null);
      setPlaylistVideos([]);
      setPlaylistContinuation({});

      const page = await getChannelContent({ channelId, tab });
      if (tabRequestIdRef.current !== reqId) return;

      if (tab === 'playlists') {
        setPlaylists(page.playlists);
        setVideos([]);
      } else {
        setVideos(page.videos);
        setPlaylists([]);
      }

      setTabContinuation({
        token: page.continuationToken,
        apiKey: page.apiKey,
        clientVersion: page.clientVersion,
      });
    } catch (err) {
      if (tabRequestIdRef.current !== reqId) return;
      setContentError(err instanceof Error ? err.message : 'Unable to load channel content.');
      setVideos([]);
      setPlaylists([]);
      setTabContinuation({});
    } finally {
      if (tabRequestIdRef.current === reqId) {
        setLoadingContent(false);
      }
    }
  }, []);

  useEffect(() => {
    if (selectedChannelId) {
      void loadChannelTab(selectedChannelId, activeTab);
    } else {
      setVideos([]);
      setPlaylists([]);
      setTabContinuation({});
    }
  }, [selectedChannelId, activeTab, loadChannelTab]);

  const handleLoadMoreTab = async () => {
    if (!activeChannel || !tabContinuation.token || loadingMore) return;
    const reqId = tabRequestIdRef.current;
    try {
      setLoadingMore(true);
      setContentError(null);
      const page = await getChannelContent({
        channelId: activeChannel.channelId,
        tab: activeTab,
        continuationToken: tabContinuation.token,
        apiKey: tabContinuation.apiKey,
        clientVersion: tabContinuation.clientVersion,
      });
      if (tabRequestIdRef.current !== reqId) return;

      if (activeTab === 'playlists') {
        setPlaylists((prev) => mergeUniquePlaylists(prev, page.playlists));
      } else {
        setVideos((prev) => mergeUniqueVideos(prev, page.videos));
      }

      setTabContinuation({
        token: page.continuationToken,
        apiKey: page.apiKey || tabContinuation.apiKey,
        clientVersion: page.clientVersion || tabContinuation.clientVersion,
      });
    } catch (err) {
      if (tabRequestIdRef.current !== reqId) return;
      setContentError(err instanceof Error ? err.message : 'Unable to load more items.');
    } finally {
      if (tabRequestIdRef.current === reqId) {
        setLoadingMore(false);
      }
    }
  };

  const handleOpenPlaylist = async (playlist: ChannelPlaylistItem) => {
    const reqId = ++playlistRequestIdRef.current;
    setActivePlaylist(playlist);
    setSelectedVideoIds(new Set());
    setContentFilter('');
    setContentError(null);

    try {
      setLoadingPlaylist(true);
      const page = await getPlaylistVideos({ playlistId: playlist.playlistId });
      if (playlistRequestIdRef.current !== reqId) return;

      setPlaylistVideos(page.videos);
      setPlaylistContinuation({
        token: page.continuationToken,
        apiKey: page.apiKey,
        clientVersion: page.clientVersion,
      });
    } catch (err) {
      if (playlistRequestIdRef.current !== reqId) return;
      setContentError(err instanceof Error ? err.message : 'Unable to load playlist videos.');
      setPlaylistVideos([]);
      setPlaylistContinuation({});
    } finally {
      if (playlistRequestIdRef.current === reqId) {
        setLoadingPlaylist(false);
      }
    }
  };

  const handleLoadMorePlaylist = async () => {
    if (!activePlaylist || !playlistContinuation.token || loadingMorePlaylist) return;
    const reqId = playlistRequestIdRef.current;
    try {
      setLoadingMorePlaylist(true);
      setContentError(null);
      const page = await getPlaylistVideos({
        playlistId: activePlaylist.playlistId,
        continuationToken: playlistContinuation.token,
        apiKey: playlistContinuation.apiKey,
        clientVersion: playlistContinuation.clientVersion,
      });
      if (playlistRequestIdRef.current !== reqId) return;

      setPlaylistVideos((prev) => mergeUniqueVideos(prev, page.videos));
      setPlaylistContinuation({
        token: page.continuationToken,
        apiKey: page.apiKey || playlistContinuation.apiKey,
        clientVersion: page.clientVersion || playlistContinuation.clientVersion,
      });
    } catch (err) {
      if (playlistRequestIdRef.current !== reqId) return;
      setContentError(err instanceof Error ? err.message : 'Unable to load more playlist videos.');
    } finally {
      if (playlistRequestIdRef.current === reqId) {
        setLoadingMorePlaylist(false);
      }
    }
  };

  const handleClosePlaylist = () => {
    playlistRequestIdRef.current += 1;
    setActivePlaylist(null);
    setPlaylistVideos([]);
    setPlaylistContinuation({});
    setSelectedVideoIds(new Set());
    setContentFilter('');
    setContentError(null);
  };

  const handleSelectChannel = (channelId: string) => {
    if (channelId === selectedChannelId) return;
    setSelectedChannelId(channelId);
    setActiveTab('videos');
    setContentFilter('');
    setActivePlaylist(null);
  };

  const handleSelectTab = (tab: ChannelContentTab) => {
    setActiveTab(tab);
    setContentFilter('');
    setSelectedVideoIds(new Set());
    if (activePlaylist) {
      handleClosePlaylist();
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (q.length < 2) return;
    try {
      setSearching(true);
      setSearchError(null);
      setSearchTouched(true);
      const results = await searchYouTubeChannelsApi(q);
      setSearchResults(results);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Channel search failed.');
      setSearchResults([]);
    } finally {
      setSearching(false);
    }
  };

  const handleAddChannel = async (result: YouTubeChannelSearchResult) => {
    try {
      setAddingId(result.channelId);
      const saved = await addYouTubeChannel(result);
      if (authUserId) {
        void saveChannelToCloud(authUserId, saved).catch(() => undefined);
      }
      setSavedChannels((prev) => {
        const exists = prev.some((c) => c.channelId === saved.channelId);
        return exists ? prev : [saved, ...prev];
      });
      setSelectedChannelId(saved.channelId);
      setActiveTab('videos');
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Could not add channel.');
    } finally {
      setAddingId(null);
    }
  };

  const handleConfirmRemoveChannel = async () => {
    if (!pendingRemoveChannel) return;
    const channelId = pendingRemoveChannel.channelId;
    try {
      setRemovingChannel(true);
      await removeYouTubeChannel(channelId).catch(() => undefined);
      if (authUserId) {
        await deleteChannelFromCloud(authUserId, channelId).catch(() => undefined);
      }
      setSavedChannels((prev) => {
        const next = prev.filter((c) => c.channelId !== channelId);
        if (selectedChannelId === channelId) {
          setSelectedChannelId(next[0]?.channelId || '');
        }
        return next;
      });
      setPendingRemoveChannel(null);
    } finally {
      setRemovingChannel(false);
    }
  };

  const handleQuickGenerate = async (video: ChannelVideoItem) => {
    try {
      setGeneratingVideoId(video.videoId);
      setContentError(null);
      const project = await createUrlProject({
        url: video.url,
        title: video.title,
        preferences: DEFAULT_CHANNEL_PREFERENCES,
      });
      onProjectStarted(project);
    } catch (err) {
      setContentError(err instanceof Error ? err.message : 'Could not start clip generation.');
    } finally {
      setGeneratingVideoId(null);
    }
  };

  const currentVideoList = activePlaylist ? playlistVideos : videos;

  const handleQueueSelected = async () => {
    const picked = currentVideoList.filter((v) => selectedVideoIds.has(v.videoId));
    if (picked.length === 0) return;

    try {
      setBatchGenerating(true);
      setContentError(null);
      let firstProject: VideoProject | null = null;
      for (const video of picked) {
        const project = await createUrlProject({
          url: video.url,
          title: video.title,
          preferences: DEFAULT_CHANNEL_PREFERENCES,
        });
        if (!firstProject) firstProject = project;
      }
      setSelectedVideoIds(new Set());
      if (firstProject) {
        onProjectStarted(firstProject);
      }
    } catch (err) {
      setContentError(err instanceof Error ? err.message : 'Batch generation failed.');
    } finally {
      setBatchGenerating(false);
    }
  };

  const handleCopyUrl = async (video: ChannelVideoItem) => {
    try {
      await navigator.clipboard.writeText(video.url);
      setCopiedVideoId(video.videoId);
      setTimeout(() => setCopiedVideoId((curr) => (curr === video.videoId ? null : curr)), 1800);
    } catch {
      // Clipboard blocked
    }
  };

  const toggleVideoSelection = (videoId: string) => {
    setSelectedVideoIds((prev) => {
      const next = new Set(prev);
      if (next.has(videoId)) next.delete(videoId);
      else next.add(videoId);
      return next;
    });
  };

  const filteredVideos = useMemo(() => {
    const q = contentFilter.trim().toLowerCase();
    if (!q) return currentVideoList;
    return currentVideoList.filter((v) => v.title.toLowerCase().includes(q));
  }, [currentVideoList, contentFilter]);

  const filteredPlaylists = useMemo(() => {
    const q = contentFilter.trim().toLowerCase();
    if (!q) return playlists;
    return playlists.filter((p) => p.title.toLowerCase().includes(q));
  }, [playlists, contentFilter]);

  const loadedCountLabel = useMemo(() => {
    if (activePlaylist) {
      const suffix = playlistContinuation.token ? '+' : '';
      return `${playlistVideos.length}${suffix} ${playlistVideos.length === 1 ? 'video' : 'videos'} loaded`;
    }
    const suffix = tabContinuation.token ? '+' : '';
    if (activeTab === 'playlists') {
      return `${playlists.length}${suffix} ${playlists.length === 1 ? 'playlist' : 'playlists'}`;
    }
    if (activeTab === 'live') {
      return `${videos.length}${suffix} ${videos.length === 1 ? 'stream' : 'streams'}`;
    }
    return `${videos.length}${suffix} ${videos.length === 1 ? 'video' : 'videos'}`;
  }, [
    activePlaylist,
    activeTab,
    playlistContinuation.token,
    playlistVideos.length,
    playlists.length,
    tabContinuation.token,
    videos.length,
  ]);

  const renderVideoList = (
    list: ChannelVideoItem[],
    isLoading: boolean,
    hasMore: boolean,
    isLoadingMore: boolean,
    onLoadMore: () => void,
    emptyMessage: string
  ) => {
    if (isLoading) {
      return (
        <div className="divide-y divide-slate-100">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="p-5 flex items-start gap-4 animate-pulse">
              <div className="w-40 h-24 rounded-lg bg-slate-200 shrink-0" />
              <div className="flex-1 space-y-2.5">
                <div className="h-4 w-3/4 bg-slate-200 rounded" />
                <div className="h-3 w-44 bg-slate-100 rounded" />
                <div className="h-8 w-44 bg-slate-100 rounded" />
              </div>
            </div>
          ))}
        </div>
      );
    }

    if (list.length === 0) {
      return (
        <div className="p-10 text-center text-sm text-slate-500">
          {contentFilter.trim() ? 'No items match your filter.' : emptyMessage}
        </div>
      );
    }

    return (
      <>
        <div className="divide-y divide-slate-100">
          {list.map((video) => {
            const checked = selectedVideoIds.has(video.videoId);
            const isGenerating = generatingVideoId === video.videoId;
            const isCopied = copiedVideoId === video.videoId;
            const metaParts = [
              video.isLive ? 'Live' : null,
              video.publishedText || formatDate(video.publishedAt),
              video.viewsText || formatViews(video.views),
            ].filter(Boolean);

            return (
              <div
                key={video.videoId}
                className={`group p-4 sm:p-5 flex flex-col sm:flex-row items-start gap-4 transition-colors ${
                  checked ? 'bg-rose-50/45' : 'hover:bg-slate-50/70'
                }`}
              >
                <div className="flex items-start gap-3 shrink-0 w-full sm:w-auto">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleVideoSelection(video.videoId)}
                    aria-label={`Select ${video.title}`}
                    className="mt-1 w-4 h-4 rounded border-slate-300 text-rose-600 focus:ring-rose-600 cursor-pointer"
                  />
                  <div className="relative w-full sm:w-44 aspect-video rounded-lg bg-slate-900 overflow-hidden shrink-0">
                    <img
                      src={video.thumbnailUrl}
                      alt={video.title}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03]"
                    />
                    {video.durationText && (
                      <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 text-[11px] font-mono font-medium tabular-nums text-white bg-slate-950/85 rounded">
                        {video.durationText}
                      </span>
                    )}
                  </div>
                </div>

                <div className="min-w-0 flex-1 space-y-2">
                  <h3 className="text-sm sm:text-base font-semibold text-slate-950 leading-snug line-clamp-2 group-hover:text-rose-700 transition-colors">
                    {video.title}
                  </h3>

                  {metaParts.length > 0 && (
                    <p className="text-xs text-slate-500 tabular-nums">{metaParts.join(' · ')}</p>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <motion.button
                      type="button"
                      disabled={isGenerating}
                      whileHover={{ y: -1 }}
                      whileTap={{ scale: 0.97 }}
                      onClick={() => handleQuickGenerate(video)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 disabled:opacity-50 rounded-lg shadow-2xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {isGenerating ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          Starting...
                        </>
                      ) : (
                        'Generate Clips'
                      )}
                    </motion.button>

                    <button
                      type="button"
                      onClick={() =>
                        onCustomizeInStudio({ url: video.url, title: video.title })
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" />
                      Customize in Studio
                    </button>

                    <button
                      type="button"
                      onClick={() => handleCopyUrl(video)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-950 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {isCopied ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          Copy URL
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {hasMore && (
          <div className="p-4 border-t border-slate-100 flex justify-center">
            <button
              type="button"
              disabled={isLoadingMore}
              onClick={onLoadMore}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
            >
              {isLoadingMore ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Loading more...
                </>
              ) : (
                'Load More'
              )}
            </button>
          </div>
        )}
      </>
    );
  };

  return (
    <div className="max-w-[1440px] mx-auto py-5 sm:py-8 px-3 sm:px-6 space-y-5 sm:space-y-6">
      {/* Header & Search Bar */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-5 border-b border-slate-200">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-950 text-balance">
            YouTube Channels
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Browse full channel libraries across Videos, Live streams, and Playlists, then generate clips directly.
          </p>
        </div>

        <form onSubmit={handleSearch} className="flex items-center gap-2 w-full lg:w-[460px]">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search channel name, @handle, or YouTube URL"
              aria-label="Search YouTube channels"
              className="w-full pl-10 pr-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-600 focus:border-rose-600"
            />
          </div>
          <motion.button
            type="submit"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.97 }}
            disabled={searching || searchQuery.trim().length < 2}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-50 rounded-lg shadow-2xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {searching ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Search'}
          </motion.button>
        </form>
      </div>

      {/* Live Channel Search Results Drawer */}
      <AnimatePresence initial={false}>
      {(searching || searchTouched) && (
        <motion.div
          key="channel-search-results"
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
          className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs"
        >
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
            <p className="text-xs font-medium text-slate-600">
              {searching
                ? `Searching YouTube for "${searchQuery.trim()}"...`
                : `${searchResults.length} channel ${searchResults.length === 1 ? 'result' : 'results'} for "${searchQuery.trim()}"`}
            </p>
            <button
              type="button"
              onClick={() => {
                setSearchTouched(false);
                setSearchResults([]);
                setSearchError(null);
              }}
              className="text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
            >
              Dismiss
            </button>
          </div>

          {searchError && (
            <div className="p-4 text-sm text-red-700 bg-red-50 border-b border-red-100">
              {searchError}
            </div>
          )}

          {searching ? (
            <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-4 animate-pulse">
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="flex items-center gap-3.5">
                  <div className="w-11 h-11 rounded-full bg-slate-200 shrink-0" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3.5 w-36 bg-slate-200 rounded" />
                    <div className="h-3 w-52 bg-slate-100 rounded" />
                  </div>
                </div>
              ))}
            </div>
          ) : searchResults.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500">
              No channels matched that query. Try a channel name or exact @handle.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 grid grid-cols-1 md:grid-cols-2">
              {searchResults.map((result) => {
                const isAdded = savedIdSet.has(result.channelId);
                return (
                  <div
                    key={result.channelId}
                    className="p-4 flex items-center justify-between gap-3.5 hover:bg-slate-50 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-11 h-11 rounded-full bg-slate-900 overflow-hidden shrink-0 flex items-center justify-center text-white text-xs font-semibold">
                        {result.thumbnailUrl ? (
                          <img
                            src={result.thumbnailUrl}
                            alt={result.title}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          result.title.slice(0, 2).toUpperCase()
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-950 truncate">
                          {result.title}
                        </p>
                        <p className="text-xs text-slate-500 truncate">
                          {[result.handle, result.subscriberText].filter(Boolean).join(' · ') ||
                            result.channelId}
                        </p>
                      </div>
                    </div>

                    {isAdded ? (
                      <button
                        type="button"
                        onClick={() => handleSelectChannel(result.channelId)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                        Added
                      </button>
                    ) : (
                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.96 }}
                        disabled={addingId === result.channelId}
                        onClick={() => handleAddChannel(result)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {addingId === result.channelId ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Plus className="w-3.5 h-3.5" />
                        )}
                        Add Channel
                      </motion.button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </motion.div>
      )}
      </AnimatePresence>

      {/* Main Split: Saved Channels + Tabbed Channel Catalog */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Saved Channels Sidebar */}
        <aside className="lg:col-span-4 lg:sticky lg:top-20 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col max-h-[280px] lg:max-h-[calc(100vh-6.5rem)]">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-950">Saved Channels</h2>
              <p className="text-xs text-slate-500 tabular-nums mt-0.5">
                {savedChannels.length} {savedChannels.length === 1 ? 'channel' : 'channels'}
              </p>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-slate-100">
            {loadingSaved ? (
              <div className="p-5 space-y-4 animate-pulse">
                {[1, 2, 3].map((row) => (
                  <div key={row} className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full bg-slate-200" />
                    <div className="space-y-1.5 flex-1">
                      <div className="h-3.5 w-32 bg-slate-200 rounded" />
                      <div className="h-3 w-24 bg-slate-100 rounded" />
                    </div>
                  </div>
                ))}
              </div>
            ) : savedChannels.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <Tv className="w-7 h-7 text-slate-400 mx-auto" />
                <p className="text-sm font-medium text-slate-900">No channels saved yet</p>
                <p className="text-xs text-slate-500 leading-relaxed">
                  Use the search bar above to find YouTube creators, podcasts, or news channels and add them here.
                </p>
              </div>
            ) : (
              savedChannels.map((ch) => {
                const isSelected = ch.channelId === selectedChannelId;
                return (
                  <div
                    key={ch.channelId}
                    className={`p-4 flex items-center justify-between gap-3 transition-colors ${
                      isSelected ? 'bg-rose-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectChannel(ch.channelId)}
                      className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <div
                        className={`w-10 h-10 rounded-full bg-slate-900 overflow-hidden shrink-0 flex items-center justify-center text-white text-xs font-semibold transition-shadow ${
                          isSelected ? 'ring-2 ring-rose-300' : ''
                        }`}
                      >
                        {ch.thumbnailUrl ? (
                          <img
                            src={ch.thumbnailUrl}
                            alt={ch.title}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          ch.title.slice(0, 2).toUpperCase()
                        )}
                      </div>
                      <div className="min-w-0">
                        <p
                          className={`text-sm font-semibold truncate transition-colors ${
                            isSelected ? 'text-rose-700' : 'text-slate-950'
                          }`}
                        >
                          {ch.title}
                        </p>
                        <p className="text-xs text-slate-500 truncate">
                          {[ch.handle, ch.subscriberText].filter(Boolean).join(' · ') || 'YouTube'}
                        </p>
                      </div>
                    </button>

                    <button
                      type="button"
                      aria-label={`Remove ${ch.title}`}
                      onClick={() => setPendingRemoveChannel(ch)}
                      className="p-1.5 text-slate-400 hover:text-red-600 active:scale-95 transition-all shrink-0 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* Channel Tabbed Catalog */}
        <section className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
          {!activeChannel ? (
            <div className="p-12 text-center space-y-2">
              <Video className="w-8 h-8 text-slate-400 mx-auto" />
              <p className="text-base font-medium text-slate-900">
                Select or add a YouTube channel
              </p>
              <p className="text-sm text-slate-500 max-w-md mx-auto">
                Once added, explore all videos, live streams, and playlists from the channel and start clipping in one click.
              </p>
            </div>
          ) : (
            <>
              {/* Channel Top Bar */}
              <div className="p-4 sm:p-5 border-b border-slate-200 space-y-4">
                <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-3 sm:gap-4">
                  <div className="min-w-0">
                    <h2 className="text-base font-semibold text-slate-950 truncate">
                      {activeChannel.title}
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                      {[activeChannel.handle, activeChannel.subscriberText, loadedCountLabel]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 w-full sm:w-auto">
                    <div className="relative flex-1 min-w-0 sm:flex-none sm:w-56">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="search"
                        value={contentFilter}
                        onChange={(e) => setContentFilter(e.target.value)}
                        placeholder={
                          activeTab === 'playlists' && !activePlaylist
                            ? 'Filter playlists'
                            : 'Filter loaded items'
                        }
                        aria-label="Filter channel content"
                        className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-600 focus:border-rose-600"
                      />
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        activePlaylist
                          ? handleOpenPlaylist(activePlaylist)
                          : loadChannelTab(activeChannel.channelId, activeTab)
                      }
                      disabled={loadingContent || loadingPlaylist}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${
                          loadingContent || loadingPlaylist ? 'animate-spin' : ''
                        }`}
                      />
                      Refresh
                    </button>
                  </div>
                </div>

                {/* Videos | Live | Playlists Segmented Tabs */}
                <div
                  role="tablist"
                  aria-label="Channel content sections"
                  className="grid grid-cols-3 w-full sm:w-auto sm:inline-flex items-center p-1 bg-slate-100 rounded-lg border border-slate-200/80"
                >
                  {CONTENT_TABS.map((tab) => {
                    const isActive = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        onClick={() => handleSelectTab(tab.id)}
                        className={`relative inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                          isActive
                            ? 'text-slate-950'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {isActive && (
                          <motion.span
                            layoutId="channel-content-tab"
                            transition={{ type: 'spring', stiffness: 450, damping: 35 }}
                            className="absolute inset-0 bg-white rounded-md shadow-xs"
                          />
                        )}
                        <span className={`relative z-10 ${isActive ? 'text-rose-600' : ''}`}>
                          {tab.icon}
                        </span>
                        <span className="relative z-10">{tab.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Active Playlist Breadcrumb Header */}
              <AnimatePresence initial={false}>
                {activePlaylist && (
                  <motion.div
                    key="playlist-breadcrumb"
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                    className="overflow-hidden"
                  >
                    <div className="px-5 py-3 bg-rose-50/50 border-b border-rose-200/70 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <button
                          type="button"
                          onClick={handleClosePlaylist}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors shrink-0 cursor-pointer"
                        >
                          <ArrowLeft className="w-3.5 h-3.5" />
                          Back to Playlists
                        </button>
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-950 truncate">
                            {activePlaylist.title}
                          </p>
                          {activePlaylist.videoCountText && (
                            <p className="text-xs text-slate-500 tabular-nums">
                              {activePlaylist.videoCountText}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Batch Selection Bar */}
              <AnimatePresence initial={false}>
                {selectedVideoIds.size > 0 && (
                  <motion.div
                    key="channel-batch-bar"
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                    className="overflow-hidden"
                  >
                    <div className="px-5 py-3 bg-rose-50/75 border-b border-rose-200/80 flex flex-wrap items-center justify-between gap-3">
                      <span className="text-xs font-medium text-rose-950 tabular-nums">
                        {selectedVideoIds.size}{' '}
                        {selectedVideoIds.size === 1 ? 'video' : 'videos'} selected
                      </span>
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => setSelectedVideoIds(new Set())}
                          className="text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                        >
                          Clear
                        </button>
                        <motion.button
                          type="button"
                          whileTap={{ scale: 0.97 }}
                          disabled={batchGenerating}
                          onClick={handleQueueSelected}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 disabled:opacity-50 rounded-lg shadow-2xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          {batchGenerating ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              Queueing...
                            </>
                          ) : (
                            `Generate Clips (${selectedVideoIds.size})`
                          )}
                        </motion.button>
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {contentError && (
                <div className="p-4 text-sm text-red-700 bg-red-50 border-b border-red-100">
                  {contentError}
                </div>
              )}

              {/* Tab Body */}
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={activePlaylist ? `pl-${activePlaylist.playlistId}` : `${activeChannel.channelId}-${activeTab}`}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                >
              {activePlaylist ? (
                renderVideoList(
                  filteredVideos,
                  loadingPlaylist,
                  Boolean(playlistContinuation.token),
                  loadingMorePlaylist,
                  handleLoadMorePlaylist,
                  'No videos found in this playlist.'
                )
              ) : activeTab === 'playlists' ? (
                loadingContent ? (
                  <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-4 animate-pulse">
                    {[1, 2, 3, 4].map((n) => (
                      <div key={n} className="space-y-2.5">
                        <div className="aspect-video rounded-lg bg-slate-200" />
                        <div className="h-4 w-3/4 bg-slate-200 rounded" />
                        <div className="h-3 w-28 bg-slate-100 rounded" />
                      </div>
                    ))}
                  </div>
                ) : filteredPlaylists.length === 0 ? (
                  <div className="p-10 text-center text-sm text-slate-500">
                    {contentFilter.trim()
                      ? 'No playlists match your filter.'
                      : 'This channel has no public playlists.'}
                  </div>
                ) : (
                  <>
                    <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {filteredPlaylists.map((playlist) => {
                        const meta = [playlist.videoCountText, playlist.updatedText]
                          .filter(Boolean)
                          .join(' · ');

                        return (
                          <button
                            key={playlist.playlistId}
                            type="button"
                            onClick={() => handleOpenPlaylist(playlist)}
                            className="group text-left border border-slate-200 rounded-xl overflow-hidden hover:border-rose-300 hover:bg-rose-50/30 transition-colors flex flex-col cursor-pointer"
                          >
                            <div className="relative aspect-video w-full bg-slate-900 overflow-hidden flex items-center justify-center">
                              {playlist.thumbnailUrl ? (
                                <img
                                  src={playlist.thumbnailUrl}
                                  alt={playlist.title}
                                  referrerPolicy="no-referrer"
                                  className="w-full h-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03]"
                                />
                              ) : (
                                <ListVideo className="w-8 h-8 text-slate-500" />
                              )}
                              {playlist.videoCountText && (
                                <span className="absolute bottom-2 right-2 px-2 py-0.5 text-[11px] font-medium tabular-nums text-white bg-slate-950/85 rounded">
                                  {playlist.videoCountText}
                                </span>
                              )}
                            </div>

                            <div className="p-3.5 flex-1 flex flex-col justify-between gap-2">
                              <div>
                                <h3 className="text-sm font-semibold text-slate-950 line-clamp-2 group-hover:text-rose-700 transition-colors">
                                  {playlist.title}
                                </h3>
                                {meta && (
                                  <p className="text-xs text-slate-500 mt-1 tabular-nums">{meta}</p>
                                )}
                              </div>
                              <span className="inline-flex items-center gap-1 text-xs font-medium text-rose-600">
                                Open Playlist
                                <ChevronRight className="w-3.5 h-3.5 transition-transform duration-200 group-hover:translate-x-0.5" />
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    {tabContinuation.token && (
                      <div className="p-4 border-t border-slate-100 flex justify-center">
                        <button
                          type="button"
                          disabled={loadingMore}
                          onClick={handleLoadMoreTab}
                          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                        >
                          {loadingMore ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              Loading more...
                            </>
                          ) : (
                            'Load More Playlists'
                          )}
                        </button>
                      </div>
                    )}
                  </>
                )
              ) : (
                renderVideoList(
                  filteredVideos,
                  loadingContent,
                  Boolean(tabContinuation.token),
                  loadingMore,
                  handleLoadMoreTab,
                  activeTab === 'live'
                    ? 'This channel has no archived or active live streams.'
                    : 'No videos found for this channel.'
                )
              )}
                </motion.div>
              </AnimatePresence>
            </>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={pendingRemoveChannel !== null}
        title="Remove saved channel?"
        description={
          pendingRemoveChannel
            ? `Remove "${pendingRemoveChannel.title}" from your Saved Channels list? You can re-add it anytime.`
            : ''
        }
        confirmLabel="Remove Channel"
        tone="danger"
        loading={removingChannel}
        onConfirm={handleConfirmRemoveChannel}
        onCancel={() => setPendingRemoveChannel(null)}
      />
    </div>
  );
};
