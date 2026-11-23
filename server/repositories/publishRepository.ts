import fs from 'node:fs/promises';
import type { CreatorPublishRecord } from '../../shared/types.ts';
import { PUBLISH_HISTORY_FILE_PATH, ensureStorageDirectories } from '../config/constants.ts';

interface PublishLedgerSchema {
  version: number;
  records: CreatorPublishRecord[];
}

class PublishRepository {
  private writeQueue: Promise<void> = Promise.resolve();
  private cache: PublishLedgerSchema = { version: 1, records: [] };
  private initialized = false;

  async init(): Promise<void> {
    if (this.initialized) return;
    ensureStorageDirectories();
    try {
      const raw = await fs.readFile(PUBLISH_HISTORY_FILE_PATH, 'utf8');
      const parsed = JSON.parse(raw) as PublishLedgerSchema;
      if (parsed && Array.isArray(parsed.records)) {
        this.cache = { version: 1, records: parsed.records };
      }
    } catch {
      await this.persist();
    }
    this.initialized = true;
  }

  private async persist(): Promise<void> {
    const tmpPath = `${PUBLISH_HISTORY_FILE_PATH}.tmp`;
    const serialized = JSON.stringify(this.cache, null, 2);
    await fs.writeFile(tmpPath, serialized, 'utf8');
    await fs.rename(tmpPath, PUBLISH_HISTORY_FILE_PATH);
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.writeQueue.then(operation, operation);
    this.writeQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  async listRecords(): Promise<CreatorPublishRecord[]> {
    await this.init();
    return [...this.cache.records].sort(
      (a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime()
    );
  }

  async addRecord(record: CreatorPublishRecord): Promise<CreatorPublishRecord> {
    await this.init();
    return this.enqueue(async () => {
      this.cache.records.unshift(record);
      if (this.cache.records.length > 200) {
        this.cache.records = this.cache.records.slice(0, 200);
      }
      await this.persist();
      return record;
    });
  }
}

export const publishStore = new PublishRepository();
