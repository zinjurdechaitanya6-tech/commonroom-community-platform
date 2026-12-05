import {
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  type AuthenticatedRequest,
  JwtAuthGuard,
} from '../auth/guards/jwt-auth.guard';
import { VoteDto } from './dto/vote.dto';
import { VotesService } from './votes.service';

@UseGuards(JwtAuthGuard)
@Controller()
export class VotesController {
  constructor(private readonly votesService: VotesService) {}

  @Post('posts/:id/votes')
  @HttpCode(HttpStatus.OK)
  votePost(
    @Param('id') id: string,
    @Body() dto: VoteDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.votesService.votePost(id, req.user.id, dto.direction);
  }

  @Delete('posts/:id/votes')
  removePostVote(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.votesService.removePostVote(id, req.user.id);
  }

  @Post('comments/:id/votes')
  @HttpCode(HttpStatus.OK)
  voteComment(
    @Param('id') id: string,
    @Body() dto: VoteDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.votesService.voteComment(id, req.user.id, dto.direction);
  }

  @Delete('comments/:id/votes')
  removeCommentVote(
    @Param('id') id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.votesService.removeCommentVote(id, req.user.id);
  }
}
