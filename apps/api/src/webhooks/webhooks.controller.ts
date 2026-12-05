import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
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
import { CreateWebhookDto } from './dto/create-webhook.dto';
import { WebhooksService } from './webhooks.service';

@UseGuards(JwtAuthGuard, RateLimitGuard)
@Controller('workspaces/:workspaceId/webhooks')
export class WebhooksController {
  constructor(private readonly webhooksService: WebhooksService) {}

  @RateLimit({
    keyPrefix: 'webhooks:create',
    max: 10,
    windowMs: 60_000,
    scope: 'user',
  })
  @Post()
  createWebhook(
    @Param('workspaceId') workspaceId: string,
    @Body() dto: CreateWebhookDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.webhooksService.createWebhook(workspaceId, req.user.id, dto);
  }

  @RateLimit({
    keyPrefix: 'webhooks:list',
    max: 60,
    windowMs: 60_000,
    scope: 'user',
  })
  @Get()
  listWebhooks(
    @Param('workspaceId') workspaceId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.webhooksService.listWebhooks(workspaceId, req.user.id);
  }

  @RateLimit({
    keyPrefix: 'webhooks:revoke',
    max: 20,
    windowMs: 60_000,
    scope: 'user',
  })
  @Delete(':webhookId')
  revokeWebhook(
    @Param('workspaceId') workspaceId: string,
    @Param('webhookId') webhookId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.webhooksService.revokeWebhook(
      workspaceId,
      webhookId,
      req.user.id,
    );
  }
}
