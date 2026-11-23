import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import type { YouTubeChannel } from '../../shared/types.ts';
import { CHANNELS_FILE_PATH, ensureStorageDirectories } from '../config/constants.ts';

interface PersistedChannelsSchema {
  version: number;
  channels: YouTubeChannel[];
}

/**
 * Atomic JSON-backed repository for saved YouTube channels with an async write mutex.
 */
class ChannelRepository {
  private cache: Map<string, YouTubeChannel> = new Map();
  private initialized = false;
  private writeQueue: Promise<void> = Promise.resolve();

  async init(): Promise<void> {
    if (this.initialized) return;
    ensureStorageDirectories();

    if (fsSync.existsSync(CHANNELS_FILE_PATH)) {
      try {
        const raw = await fs.readFile(CHANNELS_FILE_PATH, 'utf-8');
        const parsed = JSON.parse(raw) as PersistedChannelsSchema;
        if (Array.isArray(parsed.channels)) {
          for (const channel of parsed.channels) {
            if (channel?.channelId) {
              this.cache.set(channel.channelId, channel);
            }
          }
        }
      } catch (err) {
        console.error('[ChannelRepository] Failed to parse channels.json, starting clean:', err);
      }
    }
    this.initialized = true;
  }

  private async persist(): Promise<void> {
    const payload: PersistedChannelsSchema = {
      version: 1,
      channels: Array.from(this.cache.values()).sort(
        (a, b) => new Date(b.addedAt).getTime() - new Date(a.addedAt).getTime()
      ),
    };

    const tempPath = `${CHANNELS_FILE_PATH}.tmp`;
    this.writeQueue = this.writeQueue.then(async () => {
      await fs.mkdir(path.dirname(CHANNELS_FILE_PATH), { recursive: true });
      await fs.writeFile(tempPath, JSON.stringify(payload, null, 2), 'utf-8');
      await fs.rename(tempPath, CHANNELS_FILE_PATH);
    });

    return this.writeQueue;
  }

  async listChannels(): Promise<YouTubeChannel[]> {
    await this.init();
    return Array.from(this.cache.values()).sort(
      (a, b) => new Date(b.addedAt).getTime() - new Date(a.addedAt).getTime()
    );
  }

  async getChannel(channelId: string): Promise<YouTubeChannel | undefined> {
    await this.init();
    return this.cache.get(channelId);
  }

  async addChannel(channel: Omit<YouTubeChannel, 'addedAt'>): Promise<YouTubeChannel> {
    await this.init();
    const existing = this.cache.get(channel.channelId);
    const saved: YouTubeChannel = {
      ...channel,
      addedAt: existing?.addedAt || new Date().toISOString(),
    };
    this.cache.set(saved.channelId, saved);
    await this.persist();
    return saved;
  }

  async removeChannel(channelId: string): Promise<YouTubeChannel | undefined> {
    await this.init();
    const existing = this.cache.get(channelId);
    if (!existing) return undefined;
    this.cache.delete(channelId);
    await this.persist();
    return existing;
  }
}

export const channelStore = new ChannelRepository();
