import { Router } from 'express';
import type { ChannelContentTab } from '../../shared/types.ts';
import { channelStore } from '../repositories/channelRepository.ts';
import {
  fetchChannelTabContent,
  fetchPlaylistVideos,
  searchYouTubeChannels,
} from '../services/youtubeChannels.ts';

export const channelsRouter = Router();

channelsRouter.get('/', async (_req, res) => {
  try {
    const channels = await channelStore.listChannels();
    res.json({ channels });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load saved channels.',
    });
  }
});

channelsRouter.get('/search', async (req, res) => {
  try {
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!query || query.length < 2) {
      res.json({ results: [] });
      return;
    }
    const results = await searchYouTubeChannels(query);
    res.json({ results });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Channel search failed.',
    });
  }
});

channelsRouter.get('/playlists/:playlistId/videos', async (req, res) => {
  try {
    const continuationToken =
      typeof req.query.continuation === 'string' ? req.query.continuation : undefined;
    const apiKey = typeof req.query.apiKey === 'string' ? req.query.apiKey : undefined;
    const clientVersion =
      typeof req.query.clientVersion === 'string' ? req.query.clientVersion : undefined;

    const page = await fetchPlaylistVideos({
      playlistId: req.params.playlistId,
      continuationToken,
      apiKey,
      clientVersion,
    });
    res.json(page);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load playlist videos.',
    });
  }
});

channelsRouter.post('/', async (req, res) => {
  try {
    const body = (req.body || {}) as {
      channelId?: string;
      title?: string;
      handle?: string;
      channelUrl?: string;
      thumbnailUrl?: string;
      subscriberText?: string;
      description?: string;
    };

    if (!body.channelId || !/^UC[\w-]{10,}$/.test(body.channelId.trim())) {
      res.status(400).json({ error: 'Valid YouTube channelId is required.' });
      return;
    }

    const channel = await channelStore.addChannel({
      channelId: body.channelId.trim(),
      title: (body.title || 'YouTube Channel').trim(),
      handle: body.handle?.trim() || undefined,
      channelUrl:
        body.channelUrl?.trim() ||
        `https://www.youtube.com/channel/${body.channelId.trim()}`,
      thumbnailUrl: body.thumbnailUrl?.trim() || undefined,
      subscriberText: body.subscriberText?.trim() || undefined,
      description: body.description?.trim() || undefined,
    });

    res.status(201).json({ channel });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to save channel.',
    });
  }
});

channelsRouter.delete('/:channelId', async (req, res) => {
  try {
    const removed = await channelStore.removeChannel(req.params.channelId);
    if (!removed) {
      res.status(404).json({ error: 'Channel not found.' });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to remove channel.',
    });
  }
});

channelsRouter.get('/:channelId/content', async (req, res) => {
  try {
    const rawTab = typeof req.query.tab === 'string' ? req.query.tab : 'videos';
    const tab: ChannelContentTab =
      rawTab === 'live' || rawTab === 'playlists' ? rawTab : 'videos';
    const continuationToken =
      typeof req.query.continuation === 'string' ? req.query.continuation : undefined;
    const apiKey = typeof req.query.apiKey === 'string' ? req.query.apiKey : undefined;
    const clientVersion =
      typeof req.query.clientVersion === 'string' ? req.query.clientVersion : undefined;

    const page = await fetchChannelTabContent({
      channelId: req.params.channelId,
      tab,
      continuationToken,
      apiKey,
      clientVersion,
    });
    res.json(page);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load channel content.',
    });
  }
});

channelsRouter.get('/:channelId/videos', async (req, res) => {
  try {
    const page = await fetchChannelTabContent({
      channelId: req.params.channelId,
      tab: 'videos',
    });
    res.json({ videos: page.videos });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to fetch channel videos.',
    });
  }
});
