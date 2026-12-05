import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Index } from 'meilisearch/dist/index';

export const COMMUNITY_INDEX_NAME = 'community_content';

export type SearchDocument = {
  docId: string;
  kind: 'POST' | 'COMMENT';
  entityId: string;
  workspaceId: string;
  title?: string;
  body: string;
  createdAt: string;
};

export interface SearchClientAdapter {
  search(
    query: string,
    options: { filter: string; offset: number; limit: number },
  ): Promise<{ hits: SearchDocument[]; estimatedTotalHits: number }>;
  upsertDocument(doc: SearchDocument): Promise<void>;
  deleteDocument(docId: string): Promise<void>;
}

@Injectable()
export class MeilisearchService implements SearchClientAdapter, OnModuleInit {
  private readonly logger = new Logger(MeilisearchService.name);
  private readonly host: string | undefined;
  private readonly apiKey: string | undefined;
  private indexPromise: Promise<Index<SearchDocument> | null> | null = null;

  constructor(configService: ConfigService) {
    this.host = configService.get<string>('MEILISEARCH_HOST');
    this.apiKey = configService.get<string>('MEILISEARCH_API_KEY');
  }

  private getIndex(): Promise<Index<SearchDocument> | null> {
    if (!this.host) {
      return Promise.resolve(null);
    }
    if (!this.indexPromise) {
      const host = this.host;
      const apiKey = this.apiKey;
      type MeiliCtor = new (opts: {
        host: string;
        apiKey?: string;
      }) => { index: <T extends Record<string, unknown>>(name: string) => Index<T> };
      this.indexPromise = (
        Function('return import("meilisearch")')() as Promise<{
          MeiliSearch?: MeiliCtor;
          Meilisearch?: MeiliCtor;
          default?: MeiliCtor | { MeiliSearch?: MeiliCtor; Meilisearch?: MeiliCtor };
        }>
      ).then((mod) => {
        const MeiliSearchCtor =
          mod.MeiliSearch ??
          mod.Meilisearch ??
          (typeof mod.default === 'function'
            ? mod.default
            : (mod.default?.MeiliSearch ?? mod.default?.Meilisearch));
        if (!MeiliSearchCtor) {
          throw new Error('MeiliSearch constructor not found in meilisearch module');
        }
        const client = new MeiliSearchCtor({ host, apiKey });
        return client.index<SearchDocument>(COMMUNITY_INDEX_NAME);
      });
    }
    return this.indexPromise;
  }

  async onModuleInit(): Promise<void> {
    const index = await this.getIndex();
    if (!index) return;
    try {
      await index.updateFilterableAttributes(['workspaceId', 'kind']);
      await index.updateSearchableAttributes(['title', 'body']);
      await index.updateSortableAttributes(['createdAt']);
    } catch (error: unknown) {
      this.logger.warn(
        `Meilisearch index setup skipped: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async search(
    query: string,
    options: { filter: string; offset: number; limit: number },
  ): Promise<{ hits: SearchDocument[]; estimatedTotalHits: number }> {
    const index = await this.getIndex();
    if (!index) {
      return { hits: [], estimatedTotalHits: 0 };
    }

    const res = await index.search(query, {
      filter: options.filter,
      offset: options.offset,
      limit: options.limit,
    });

    return {
      hits: res.hits,
      estimatedTotalHits: res.estimatedTotalHits ?? res.hits.length,
    };
  }

  async upsertDocument(doc: SearchDocument): Promise<void> {
    const index = await this.getIndex();
    if (!index) return;
    await index.addDocuments([doc], { primaryKey: 'docId' });
  }

  async deleteDocument(docId: string): Promise<void> {
    const index = await this.getIndex();
    if (!index) return;
    await index.deleteDocument(docId);
  }
}
