import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CommentsController } from './comments.controller';
import { CommentsService } from './comments.service';
import { PostsController } from './posts.controller';
import { PostsService } from './posts.service';
import { TaxonomyController } from './taxonomy.controller';
import { TaxonomyService } from './taxonomy.service';
import { VotesController } from './votes.controller';
import { VotesService } from './votes.service';

@Module({
  imports: [AuthModule],
  controllers: [
    PostsController,
    CommentsController,
    VotesController,
    TaxonomyController,
  ],
  providers: [PostsService, CommentsService, VotesService, TaxonomyService],
})
export class ForumModule {}
