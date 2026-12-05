import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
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
import { CreateReportDto } from './dto/create-report.dto';
import { ListReportsQueryDto } from './dto/list-reports-query.dto';
import { ResolveReportDto } from './dto/resolve-report.dto';
import { ModerationService } from './moderation.service';

@UseGuards(JwtAuthGuard, RateLimitGuard)
@Controller('workspaces/:workspaceId')
export class ModerationController {
  constructor(private readonly moderationService: ModerationService) {}

  @RateLimit({
    keyPrefix: 'reports:create',
    max: 10,
    windowMs: 60_000,
    scope: 'user',
  })
  @Post('reports')
  createReport(
    @Param('workspaceId') workspaceId: string,
    @Body() dto: CreateReportDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.moderationService.createReport(workspaceId, req.user.id, dto);
  }

  @RateLimit({
    keyPrefix: 'moderation:queue',
    max: 60,
    windowMs: 60_000,
    scope: 'user',
  })
  @Get('moderation/reports')
  listModerationQueue(
    @Param('workspaceId') workspaceId: string,
    @Query() query: ListReportsQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.moderationService.listModerationQueue(
      workspaceId,
      req.user.id,
      query,
    );
  }

  @RateLimit({
    keyPrefix: 'moderation:resolve',
    max: 60,
    windowMs: 60_000,
    scope: 'user',
  })
  @Post('moderation/reports/:reportId/resolve')
  @HttpCode(HttpStatus.OK)
  resolveReport(
    @Param('workspaceId') workspaceId: string,
    @Param('reportId') reportId: string,
    @Body() dto: ResolveReportDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.moderationService.resolveReport(
      workspaceId,
      reportId,
      req.user.id,
      dto,
    );
  }

  @RateLimit({
    keyPrefix: 'moderation:actions',
    max: 60,
    windowMs: 60_000,
    scope: 'user',
  })
  @Get('moderation/actions')
  listModerationActions(
    @Param('workspaceId') workspaceId: string,
    @Query() query: PaginationQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.moderationService.listModerationActions(
      workspaceId,
      req.user.id,
      query,
    );
  }
}
