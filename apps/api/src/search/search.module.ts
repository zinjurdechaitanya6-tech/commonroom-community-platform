import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MeilisearchService } from './meilisearch.service';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';

@Module({
  imports: [AuthModule],
  controllers: [SearchController],
  providers: [MeilisearchService, SearchService],
  exports: [SearchService],
})
export class SearchModule {}
