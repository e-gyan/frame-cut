import type {
  ChannelContentPage,
  ChannelContentTab,
  ChannelPlaylistItem,
  ChannelVideoItem,
  YouTubeChannelSearchResult,
} from '../../shared/types.ts';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

function normalizeThumbUrl(url?: string): string | undefined {
  if (!url) return undefined;
  if (url.startsWith('//')) return `https:${url}`;
  return url;
}

function extractTextFromRuns(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const obj = node as { simpleText?: string; runs?: Array<{ text?: string }>; content?: string };
  if (typeof obj.simpleText === 'string') return obj.simpleText.trim();
  if (typeof obj.content === 'string') return obj.content.trim();
  if (Array.isArray(obj.runs)) {
    return obj.runs.map((r) => r.text || '').join('').trim();
  }
  return '';
}

function normalizeChannelSearchQuery(rawQuery: string): string {
  const trimmed = rawQuery.trim();
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'youtube.com' || host === 'm.youtube.com') {
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (parts[0]?.startsWith('@')) return parts[0];
      if ((parts[0] === 'channel' || parts[0] === 'c' || parts[0] === 'user') && parts[1]) {
        return parts[1];
      }
    }
  } catch {
    // Plain text query or @handle
  }
  return trimmed;
}

/**
 * Searches public YouTube channels directly via YouTube's channel-filtered search results.
 */
export async function searchYouTubeChannels(
  rawQuery: string
): Promise<YouTubeChannelSearchResult[]> {
  const query = normalizeChannelSearchQuery(rawQuery);
  if (!query || query.length < 2) return [];

  const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(
    query
  )}&sp=EgIQAg%253D%253D`;

  const response = await fetch(searchUrl, {
    headers: {
      'User-Agent': BROWSER_UA,
      'Accept-Language': 'en-US,en;q=0.9',
    },
    signal: AbortSignal.timeout(7500),
  });

  if (!response.ok) {
    throw new Error(`YouTube channel search failed (${response.status}).`);
  }

  const html = await response.text();
  const dataMatch = html.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
  if (!dataMatch?.[1]) {
    return [];
  }

  const parsed = JSON.parse(dataMatch[1]) as {
    contents?: {
      twoColumnSearchResultsRenderer?: {
        primaryContents?: {
          sectionListRenderer?: {
            contents?: Array<{
              itemSectionRenderer?: {
                contents?: Array<{
                  channelRenderer?: {
                    channelId?: string;
                    title?: unknown;
                    navigationEndpoint?: {
                      browseEndpoint?: { canonicalBaseUrl?: string };
                    };
                    subscriberCountText?: unknown;
                    videoCountText?: unknown;
                    descriptionSnippet?: unknown;
                    thumbnail?: {
                      thumbnails?: Array<{ url?: string }>;
                    };
                  };
                }>;
              };
            }>;
          };
        };
      };
    };
  };

  const sections =
    parsed.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer
      ?.contents || [];

  const results: YouTubeChannelSearchResult[] = [];
  const seen = new Set<string>();

  for (const section of sections) {
    const items = section.itemSectionRenderer?.contents || [];
    for (const item of items) {
      const ch = item.channelRenderer;
      if (!ch?.channelId || seen.has(ch.channelId)) continue;
      seen.add(ch.channelId);

      const title = extractTextFromRuns(ch.title) || 'YouTube Channel';
      const canonicalPath = ch.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl || '';
      const handle = canonicalPath.startsWith('/@') ? canonicalPath.slice(1) : undefined;
      const channelUrl = canonicalPath
        ? `https://www.youtube.com${canonicalPath}`
        : `https://www.youtube.com/channel/${ch.channelId}`;

      const subCandidateA = extractTextFromRuns(ch.videoCountText);
      const subCandidateB = extractTextFromRuns(ch.subscriberCountText);
      const subscriberText =
        (subCandidateA.toLowerCase().includes('subscriber') ? subCandidateA : '') ||
        (subCandidateB.toLowerCase().includes('subscriber') ? subCandidateB : '') ||
        subCandidateA ||
        undefined;

      const description = extractTextFromRuns(ch.descriptionSnippet) || undefined;
      const thumbs = ch.thumbnail?.thumbnails || [];
      const thumbnailUrl = normalizeThumbUrl(thumbs[thumbs.length - 1]?.url);

      results.push({
        channelId: ch.channelId,
        title,
        handle,
        channelUrl,
        thumbnailUrl,
        subscriberText,
        description,
      });

      if (results.length >= 10) break;
    }
    if (results.length >= 10) break;
  }

  return results;
}

interface ParsedItemCollector {
  videos: ChannelVideoItem[];
  playlists: ChannelPlaylistItem[];
  seenVideoIds: Set<string>;
  seenPlaylistIds: Set<string>;
  continuationToken?: string;
}

function parseVideoRenderer(
  vr: Record<string, unknown>,
  channelId: string,
  channelTitle: string,
  isLiveTab: boolean
): ChannelVideoItem | null {
  const videoId = typeof vr.videoId === 'string' ? vr.videoId.trim() : '';
  if (!videoId) return null;
  const title = extractTextFromRuns(vr.title) || 'Untitled Video';
  const durationText = extractTextFromRuns(vr.lengthText) || undefined;
  const publishedText = extractTextFromRuns(vr.publishedTimeText) || undefined;
  const viewsText =
    extractTextFromRuns(vr.viewCountText) ||
    extractTextFromRuns(vr.shortViewCountText) ||
    undefined;

  const thumbs = (vr.thumbnail as { thumbnails?: Array<{ url?: string }> } | undefined)
    ?.thumbnails;
  const thumbUrl =
    normalizeThumbUrl(thumbs?.[thumbs.length - 1]?.url) ||
    `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  const badges = (vr.badges as Array<{ metadataBadgeRenderer?: { label?: string } }> | undefined) || [];
  const hasLiveBadge =
    isLiveTab ||
    badges.some((b) => (b.metadataBadgeRenderer?.label || '').toUpperCase().includes('LIVE'));

  return {
    videoId,
    channelId,
    channelTitle,
    title,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    thumbnailUrl: thumbUrl,
    publishedText,
    durationText,
    viewsText,
    isLive: hasLiveBadge,
  };
}

function parseLockupViewModel(
  lvm: Record<string, unknown>,
  channelId: string,
  channelTitle: string,
  tab: ChannelContentTab
): { video?: ChannelVideoItem; playlist?: ChannelPlaylistItem } {
  const contentId = typeof lvm.contentId === 'string' ? lvm.contentId.trim() : '';
  const contentType = typeof lvm.contentType === 'string' ? lvm.contentType : '';
  if (!contentId) return {};

  const meta = lvm.metadata as
    | {
        lockupMetadataViewModel?: {
          title?: { content?: string };
          metadata?: {
            contentMetadataViewModel?: {
              metadataRows?: Array<{
                metadataParts?: Array<{ text?: { content?: string } }>;
              }>;
            };
          };
        };
      }
    | undefined;

  const title = meta?.lockupMetadataViewModel?.title?.content?.trim() || 'Untitled';
  const rows =
    meta?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows || [];
  const flatMetaParts = rows
    .flatMap((row) => row.metadataParts || [])
    .map((p) => p.text?.content?.trim() || '')
    .filter(Boolean);

  // Extract playlist lockup
  if (contentType === 'LOCKUP_CONTENT_TYPE_PLAYLIST' || tab === 'playlists') {
    const colThumb = (
      lvm.contentImage as
        | {
            collectionThumbnailViewModel?: {
              primaryThumbnail?: {
                thumbnailViewModel?: {
                  image?: { sources?: Array<{ url?: string }> };
                  overlays?: Array<{
                    thumbnailOverlayBadgeViewModel?: {
                      thumbnailBadges?: Array<{
                        thumbnailBadgeViewModel?: { text?: string };
                      }>;
                    };
                  }>;
                };
              };
            };
          }
        | undefined
    )?.collectionThumbnailViewModel?.primaryThumbnail?.thumbnailViewModel;

    const sources = colThumb?.image?.sources || [];
    const thumbnailUrl = normalizeThumbUrl(sources[sources.length - 1]?.url);
    const badgeTexts = (colThumb?.overlays || [])
      .flatMap((o) => o.thumbnailOverlayBadgeViewModel?.thumbnailBadges || [])
      .map((b) => b.thumbnailBadgeViewModel?.text?.trim() || '')
      .filter(Boolean);

    const videoCountText =
      badgeTexts.find((t) => /video/i.test(t) || /^\d+$/.test(t)) || badgeTexts[0];
    const updatedText = flatMetaParts.find(
      (t) => !/^playlist$/i.test(t) && !/^view full playlist$/i.test(t)
    );

    return {
      playlist: {
        playlistId: contentId,
        channelId,
        title,
        url: `https://www.youtube.com/playlist?list=${contentId}`,
        thumbnailUrl,
        videoCountText,
        updatedText,
      },
    };
  }

  // Extract video / live stream lockup
  const thumbVm = (
    lvm.contentImage as
      | {
          thumbnailViewModel?: {
            image?: { sources?: Array<{ url?: string }> };
            overlays?: Array<{
              thumbnailOverlayBadgeViewModel?: {
                thumbnailBadges?: Array<{
                  thumbnailBadgeViewModel?: { text?: string };
                }>;
              };
            }>;
          };
        }
      | undefined
  )?.thumbnailViewModel;

  const sources = thumbVm?.image?.sources || [];
  const thumbnailUrl =
    normalizeThumbUrl(sources[sources.length - 1]?.url) ||
    `https://i.ytimg.com/vi/${contentId}/hqdefault.jpg`;

  const badgeTexts = (thumbVm?.overlays || [])
    .flatMap((o) => o.thumbnailOverlayBadgeViewModel?.thumbnailBadges || [])
    .map((b) => b.thumbnailBadgeViewModel?.text?.trim() || '')
    .filter(Boolean);

  const durationText = badgeTexts.find((t) => /^\d{1,2}:\d{2}/.test(t));
  const viewsText = flatMetaParts.find((t) =>
    /(views|watching|waiting)/i.test(t)
  );
  const publishedText = flatMetaParts.find(
    (t) =>
      t !== viewsText &&
      /(ago|streamed|scheduled|premiered|\d{4}|\d{1,2}\/\d{1,2})/i.test(t)
  );

  return {
    video: {
      videoId: contentId,
      channelId,
      channelTitle,
      title,
      url: `https://www.youtube.com/watch?v=${contentId}`,
      thumbnailUrl,
      durationText,
      viewsText,
      publishedText: publishedText || flatMetaParts.find((t) => t !== viewsText),
      isLive: tab === 'live' || badgeTexts.some((t) => /live/i.test(t)),
    },
  };
}

function parseGridPlaylistRenderer(
  gpr: Record<string, unknown>,
  channelId: string
): ChannelPlaylistItem | null {
  const playlistId = typeof gpr.playlistId === 'string' ? gpr.playlistId.trim() : '';
  if (!playlistId) return null;
  const title = extractTextFromRuns(gpr.title) || 'Playlist';
  const thumbs = (gpr.thumbnail as { thumbnails?: Array<{ url?: string }> } | undefined)
    ?.thumbnails;
  const thumbnailUrl = normalizeThumbUrl(thumbs?.[thumbs.length - 1]?.url);
  const videoCountText = extractTextFromRuns(gpr.videoCountText) || undefined;
  const updatedText = extractTextFromRuns(gpr.publishedTimeText) || undefined;

  return {
    playlistId,
    channelId,
    title,
    url: `https://www.youtube.com/playlist?list=${playlistId}`,
    thumbnailUrl,
    videoCountText,
    updatedText,
  };
}

function collectItemsFromNodes(
  node: unknown,
  channelId: string,
  channelTitle: string,
  tab: ChannelContentTab,
  collector: ParsedItemCollector
): void {
  if (!node || typeof node !== 'object') return;

  if (Array.isArray(node)) {
    for (const item of node) {
      collectItemsFromNodes(item, channelId, channelTitle, tab, collector);
    }
    return;
  }

  const obj = node as Record<string, unknown>;

  if (obj.continuationItemRenderer && typeof obj.continuationItemRenderer === 'object') {
    const token = (
      obj.continuationItemRenderer as {
        continuationEndpoint?: { continuationCommand?: { token?: string } };
      }
    )?.continuationEndpoint?.continuationCommand?.token;
    if (token && !collector.continuationToken) {
      collector.continuationToken = token;
    }
    return;
  }

  if (obj.videoRenderer && typeof obj.videoRenderer === 'object') {
    const vid = parseVideoRenderer(
      obj.videoRenderer as Record<string, unknown>,
      channelId,
      channelTitle,
      tab === 'live'
    );
    if (vid && !collector.seenVideoIds.has(vid.videoId)) {
      collector.seenVideoIds.add(vid.videoId);
      collector.videos.push(vid);
    }
    return;
  }

  if (obj.playlistVideoRenderer && typeof obj.playlistVideoRenderer === 'object') {
    const vid = parseVideoRenderer(
      obj.playlistVideoRenderer as Record<string, unknown>,
      channelId,
      channelTitle,
      false
    );
    if (vid && !collector.seenVideoIds.has(vid.videoId)) {
      collector.seenVideoIds.add(vid.videoId);
      collector.videos.push(vid);
    }
    return;
  }

  if (obj.gridPlaylistRenderer && typeof obj.gridPlaylistRenderer === 'object') {
    const pl = parseGridPlaylistRenderer(
      obj.gridPlaylistRenderer as Record<string, unknown>,
      channelId
    );
    if (pl && !collector.seenPlaylistIds.has(pl.playlistId)) {
      collector.seenPlaylistIds.add(pl.playlistId);
      collector.playlists.push(pl);
    }
    return;
  }

  if (obj.lockupViewModel && typeof obj.lockupViewModel === 'object') {
    const parsed = parseLockupViewModel(
      obj.lockupViewModel as Record<string, unknown>,
      channelId,
      channelTitle,
      tab
    );
    if (parsed.playlist && !collector.seenPlaylistIds.has(parsed.playlist.playlistId)) {
      collector.seenPlaylistIds.add(parsed.playlist.playlistId);
      collector.playlists.push(parsed.playlist);
    } else if (parsed.video && !collector.seenVideoIds.has(parsed.video.videoId)) {
      collector.seenVideoIds.add(parsed.video.videoId);
      collector.videos.push(parsed.video);
    }
    return;
  }

  for (const value of Object.values(obj)) {
    if (value && typeof value === 'object') {
      collectItemsFromNodes(value, channelId, channelTitle, tab, collector);
    }
  }
}

const TAB_PATH_MAP: Record<ChannelContentTab, string> = {
  videos: 'videos',
  live: 'streams',
  playlists: 'playlists',
};

/**
 * Fetches full channel content grouped by tab (`videos`, `live`, `playlists`) with
 * YouTube continuation pagination so users are no longer limited to 15 RSS items.
 */
export async function fetchChannelTabContent(params: {
  channelId: string;
  tab: ChannelContentTab;
  continuationToken?: string;
  apiKey?: string;
  clientVersion?: string;
}): Promise<ChannelContentPage> {
  const cleanId = params.channelId.trim();
  if (!/^UC[\w-]{10,}$/.test(cleanId)) {
    throw new Error('Invalid YouTube channel ID.');
  }

  const tab = params.tab;
  const collector: ParsedItemCollector = {
    videos: [],
    playlists: [],
    seenVideoIds: new Set(),
    seenPlaylistIds: new Set(),
  };

  // Continuation page fetch via Innertube browse endpoint
  if (params.continuationToken && params.apiKey) {
    const res = await fetch(
      `https://www.youtube.com/youtubei/v1/browse?key=${encodeURIComponent(params.apiKey)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': BROWSER_UA,
          'Accept-Language': 'en-US,en;q=0.9',
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'WEB',
              clientVersion: params.clientVersion || '2.20240501.00.00',
              hl: 'en',
              gl: 'US',
            },
          },
          continuation: params.continuationToken,
        }),
        signal: AbortSignal.timeout(8000),
      }
    );

    if (!res.ok) {
      throw new Error(`Failed to load more channel content (${res.status}).`);
    }

    const json = (await res.json()) as {
      onResponseReceivedActions?: Array<{
        appendContinuationItemsAction?: { continuationItems?: unknown[] };
      }>;
    };

    const appended =
      json.onResponseReceivedActions?.[0]?.appendContinuationItemsAction?.continuationItems || [];
    collectItemsFromNodes(appended, cleanId, 'YouTube Channel', tab, collector);

    return {
      tab,
      videos: collector.videos,
      playlists: collector.playlists,
      continuationToken: collector.continuationToken,
      apiKey: params.apiKey,
      clientVersion: params.clientVersion,
    };
  }

  // Initial page load from YouTube channel tab URL
  const tabSegment = TAB_PATH_MAP[tab] || 'videos';
  const pageUrl = `https://www.youtube.com/channel/${encodeURIComponent(cleanId)}/${tabSegment}`;
  const res = await fetch(pageUrl, {
    headers: {
      'User-Agent': BROWSER_UA,
      'Accept-Language': 'en-US,en;q=0.9',
    },
    signal: AbortSignal.timeout(8500),
  });

  if (!res.ok) {
    throw new Error(`Could not load channel ${tab} (${res.status}).`);
  }

  const html = await res.text();
  const dataMatch = html.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
  const apiKey = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1];
  const clientVersion = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/)?.[1];

  if (!dataMatch?.[1]) {
    return { tab, videos: [], playlists: [], apiKey, clientVersion };
  }

  const parsed = JSON.parse(dataMatch[1]) as {
    metadata?: { channelMetadataRenderer?: { title?: string } };
    contents?: {
      twoColumnBrowseResultsRenderer?: {
        tabs?: Array<{
          tabRenderer?: {
            selected?: boolean;
            title?: string;
            content?: unknown;
          };
        }>;
      };
    };
  };

  const channelTitle = parsed.metadata?.channelMetadataRenderer?.title || 'YouTube Channel';
  const tabs = parsed.contents?.twoColumnBrowseResultsRenderer?.tabs || [];
  const selectedTab = tabs.find((t) => t.tabRenderer?.selected)?.tabRenderer;

  // Guard against YouTube redirecting missing Live/Playlists tabs back to the Home tab
  const selectedTitleLower = (selectedTab?.title || '').toLowerCase();
  const expectedMatches =
    (tab === 'videos' && (selectedTitleLower === 'videos' || selectedTitleLower === '')) ||
    (tab === 'live' && selectedTitleLower === 'live') ||
    (tab === 'playlists' && selectedTitleLower === 'playlists');

  if (selectedTab?.content && expectedMatches) {
    collectItemsFromNodes(selectedTab.content, cleanId, channelTitle, tab, collector);
  }

  return {
    tab,
    videos: collector.videos,
    playlists: collector.playlists,
    continuationToken: collector.continuationToken,
    apiKey,
    clientVersion,
  };
}

/**
 * Fetches all videos inside a specific YouTube playlist with continuation support.
 */
export async function fetchPlaylistVideos(params: {
  playlistId: string;
  continuationToken?: string;
  apiKey?: string;
  clientVersion?: string;
}): Promise<{
  videos: ChannelVideoItem[];
  continuationToken?: string;
  apiKey?: string;
  clientVersion?: string;
}> {
  const cleanListId = params.playlistId.trim();
  if (!cleanListId || cleanListId.length < 6) {
    throw new Error('Invalid playlist ID.');
  }

  const collector: ParsedItemCollector = {
    videos: [],
    playlists: [],
    seenVideoIds: new Set(),
    seenPlaylistIds: new Set(),
  };

  if (params.continuationToken && params.apiKey) {
    const res = await fetch(
      `https://www.youtube.com/youtubei/v1/browse?key=${encodeURIComponent(params.apiKey)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': BROWSER_UA,
          'Accept-Language': 'en-US,en;q=0.9',
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'WEB',
              clientVersion: params.clientVersion || '2.20240501.00.00',
              hl: 'en',
              gl: 'US',
            },
          },
          continuation: params.continuationToken,
        }),
        signal: AbortSignal.timeout(8000),
      }
    );

    if (!res.ok) {
      throw new Error(`Could not load more playlist videos (${res.status}).`);
    }

    const json = (await res.json()) as {
      onResponseReceivedActions?: Array<{
        appendContinuationItemsAction?: { continuationItems?: unknown[] };
      }>;
    };
    const appended =
      json.onResponseReceivedActions?.[0]?.appendContinuationItemsAction?.continuationItems || [];
    collectItemsFromNodes(appended, '', 'YouTube Playlist', 'videos', collector);

    return {
      videos: collector.videos,
      continuationToken: collector.continuationToken,
      apiKey: params.apiKey,
      clientVersion: params.clientVersion,
    };
  }

  const res = await fetch(
    `https://www.youtube.com/playlist?list=${encodeURIComponent(cleanListId)}`,
    {
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(8500),
    }
  );

  if (!res.ok) {
    throw new Error(`Could not load playlist (${res.status}).`);
  }

  const html = await res.text();
  const dataMatch = html.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
  const apiKey = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1];
  const clientVersion = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/)?.[1];

  if (dataMatch?.[1]) {
    const parsed = JSON.parse(dataMatch[1]) as { contents?: unknown };
    collectItemsFromNodes(parsed.contents, '', 'YouTube Playlist', 'videos', collector);
  }

  return {
    videos: collector.videos,
    continuationToken: collector.continuationToken,
    apiKey,
    clientVersion,
  };
}
