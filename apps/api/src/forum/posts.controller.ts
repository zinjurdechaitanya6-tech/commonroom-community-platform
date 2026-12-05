import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  type AuthenticatedRequest,
  JwtAuthGuard,
} from '../auth/guards/jwt-auth.guard';
import {
  RateLimit,
  RateLimitGuard,
} from '../common/rate-limit/rate-limit.guard';
import { CreatePostDto } from './dto/create-post.dto';
import { ListPostsQueryDto } from './dto/list-posts-query.dto';
import { UpdatePostDto } from './dto/update-post.dto';
import { PostsService } from './posts.service';

@UseGuards(JwtAuthGuard)
@Controller()
export class PostsController {
  constructor(private readonly postsService: PostsService) {}

  @Get('workspaces/:workspaceId/posts')
  listWorkspacePosts(
    @Param('workspaceId') workspaceId: string,
    @Query() query: ListPostsQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.postsService.listWorkspacePosts(
      workspaceId,
      req.user.id,
      query,
    );
  }

  @Get('posts/:id')
  getPost(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.postsService.getPostById(id, req.user.id);
  }

  @UseGuards(RateLimitGuard)
  @RateLimit({ keyPrefix: 'posts:create', max: 20, windowMs: 60_000, scope: 'user' })
  @Post('workspaces/:workspaceId/posts')
  createPost(
    @Param('workspaceId') workspaceId: string,
    @Body() dto: CreatePostDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.postsService.createPost(workspaceId, req.user.id, dto);
  }

  @Patch('posts/:id')
  updatePost(
    @Param('id') id: string,
    @Body() dto: UpdatePostDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.postsService.updatePost(id, req.user.id, dto);
  }

  @Delete('posts/:id')
  deletePost(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.postsService.softDeletePost(id, req.user.id);
  }
}
