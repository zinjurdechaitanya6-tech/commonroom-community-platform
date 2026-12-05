import {
  Body,
  Controller,
  Get,
  Param,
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
import { PaginationQueryDto } from '../forum/dto/pagination-query.dto';
import { ChatService } from './chat.service';
import { CreateMessageDto } from './dto/create-message.dto';

@UseGuards(JwtAuthGuard)
@Controller()
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  @Get('workspaces/:workspaceId/rooms')
  listWorkspaceRooms(
    @Param('workspaceId') workspaceId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.chatService.listWorkspaceRooms(workspaceId, req.user.id);
  }

  @Get('rooms/:roomId/access')
  verifyAccess(
    @Param('roomId') roomId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.chatService.verifyRoomAccess(roomId, req.user.id);
  }

  @Get('rooms/:roomId/messages')
  listMessages(
    @Param('roomId') roomId: string,
    @Query() query: PaginationQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.chatService.listRoomMessages(roomId, req.user.id, query);
  }

  @UseGuards(RateLimitGuard)
  @RateLimit({ keyPrefix: 'messages:create', max: 30, windowMs: 60_000, scope: 'user' })
  @Post('rooms/:roomId/messages')
  createMessage(
    @Param('roomId') roomId: string,
    @Body() dto: CreateMessageDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.chatService.createMessage(roomId, req.user.id, dto);
  }
}
