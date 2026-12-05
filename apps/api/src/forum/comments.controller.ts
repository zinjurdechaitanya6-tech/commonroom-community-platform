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
import { CommentsService } from './comments.service';
import { CreateCommentDto } from './dto/create-comment.dto';
import { PaginationQueryDto } from './dto/pagination-query.dto';
import { UpdateCommentDto } from './dto/update-comment.dto';

@UseGuards(JwtAuthGuard)
@Controller()
export class CommentsController {
  constructor(private readonly commentsService: CommentsService) {}

  @Get('posts/:postId/comments')
  listPostComments(
    @Param('postId') postId: string,
    @Query() query: PaginationQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.commentsService.listPostComments(postId, req.user.id, query);
  }

  @UseGuards(RateLimitGuard)
  @RateLimit({ keyPrefix: 'comments:create', max: 30, windowMs: 60_000, scope: 'user' })
  @Post('posts/:postId/comments')
  createComment(
    @Param('postId') postId: string,
    @Body() dto: CreateCommentDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.commentsService.createComment(postId, req.user.id, dto);
  }

  @Patch('comments/:id')
  updateComment(
    @Param('id') id: string,
    @Body() dto: UpdateCommentDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.commentsService.updateComment(id, req.user.id, dto);
  }

  @Delete('comments/:id')
  deleteComment(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.commentsService.softDeleteComment(id, req.user.id);
  }
}
