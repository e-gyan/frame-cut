import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import type { VideoClip, VideoProject } from '../../shared/types.ts';
import { DB_FILE_PATH, ensureStorageDirectories } from '../config/constants.ts';

interface PersistedSchema {
  version: number;
  projects: VideoProject[];
}

/**
 * Atomic JSON-backed repository with an async write mutex.
 * Designed behind clean async methods so it can be swapped for PostgreSQL or Firestore without route changes.
 */
class ProjectRepository {
  private cache: Map<string, VideoProject> = new Map();
  private initialized = false;
  private writeQueue: Promise<void> = Promise.resolve();

  async init(): Promise<void> {
    if (this.initialized) return;
    ensureStorageDirectories();

    if (fsSync.existsSync(DB_FILE_PATH)) {
      try {
        const raw = await fs.readFile(DB_FILE_PATH, 'utf-8');
        const parsed = JSON.parse(raw) as PersistedSchema;
        if (Array.isArray(parsed.projects)) {
          for (const project of parsed.projects) {
            this.cache.set(project.id, project);
          }
        }
      } catch (err) {
        console.error('[ProjectRepository] Failed to parse existing db.json, starting clean:', err);
      }
    }
    this.initialized = true;
  }

  private async persist(): Promise<void> {
    const payload: PersistedSchema = {
      version: 1,
      projects: Array.from(this.cache.values()).sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      ),
    };

    const tempPath = `${DB_FILE_PATH}.tmp`;
    this.writeQueue = this.writeQueue.then(async () => {
      await fs.mkdir(path.dirname(DB_FILE_PATH), { recursive: true });
      await fs.writeFile(tempPath, JSON.stringify(payload, null, 2), 'utf-8');
      await fs.rename(tempPath, DB_FILE_PATH);
    });

    return this.writeQueue;
  }

  async listProjects(): Promise<VideoProject[]> {
    await this.init();
    return Array.from(this.cache.values()).sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }

  async getProject(id: string): Promise<VideoProject | undefined> {
    await this.init();
    return this.cache.get(id);
  }

  async saveProject(project: VideoProject): Promise<VideoProject> {
    await this.init();
    project.updatedAt = new Date().toISOString();
    this.cache.set(project.id, project);
    await this.persist();
    return project;
  }

  async updateProject(
    id: string,
    updater: (current: VideoProject) => VideoProject
  ): Promise<VideoProject | undefined> {
    await this.init();
    const existing = this.cache.get(id);
    if (!existing) return undefined;
    const updated = updater({
      ...existing,
      updatedAt: new Date().toISOString(),
    });
    this.cache.set(id, updated);
    await this.persist();
    return updated;
  }

  async findClipById(clipId: string): Promise<{ project: VideoProject; clip: VideoClip } | undefined> {
    await this.init();
    for (const project of this.cache.values()) {
      const clip = project.clips.find((c) => c.id === clipId);
      if (clip) {
        return { project, clip };
      }
    }
    return undefined;
  }

  async deleteProject(id: string): Promise<VideoProject | undefined> {
    await this.init();
    const existing = this.cache.get(id);
    if (!existing) return undefined;
    this.cache.delete(id);
    await this.persist();
    return existing;
  }
}

export const projectStore = new ProjectRepository();
