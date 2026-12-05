import {
  Body,
  Controller,
  Get,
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
import {
  RateLimit,
  RateLimitGuard,
} from '../common/rate-limit/rate-limit.guard';
import { PresignUploadDto } from './dto/presign-upload.dto';
import { FilesService } from './files.service';

@UseGuards(JwtAuthGuard, RateLimitGuard)
@Controller('workspaces/:workspaceId/files')
export class FilesController {
  constructor(private readonly filesService: FilesService) {}

  @RateLimit({
    keyPrefix: 'files:presign',
    max: 20,
    windowMs: 60_000,
    scope: 'user',
  })
  @Post('presign')
  presignUpload(
    @Param('workspaceId') workspaceId: string,
    @Body() dto: PresignUploadDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.filesService.presignUpload(workspaceId, req.user.id, dto);
  }

  @RateLimit({
    keyPrefix: 'files:complete',
    max: 20,
    windowMs: 60_000,
    scope: 'user',
  })
  @Post(':fileId/complete')
  @HttpCode(HttpStatus.OK)
  completeUpload(
    @Param('workspaceId') workspaceId: string,
    @Param('fileId') fileId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.filesService.completeUpload(workspaceId, fileId, req.user.id);
  }

  @RateLimit({
    keyPrefix: 'files:download',
    max: 60,
    windowMs: 60_000,
    scope: 'user',
  })
  @Get(':fileId/download')
  getDownloadUrl(
    @Param('workspaceId') workspaceId: string,
    @Param('fileId') fileId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.filesService.getDownloadUrl(workspaceId, fileId, req.user.id);
  }
}
