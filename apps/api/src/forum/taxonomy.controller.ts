import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  type AuthenticatedRequest,
  JwtAuthGuard,
} from '../auth/guards/jwt-auth.guard';
import { CreateTagDto } from './dto/create-tag.dto';
import { UpdateTagDto } from './dto/update-tag.dto';
import { TaxonomyService } from './taxonomy.service';

@UseGuards(JwtAuthGuard)
@Controller('workspaces/:workspaceId')
export class TaxonomyController {
  constructor(private readonly taxonomyService: TaxonomyService) {}

  @Get('categories')
  listCategories(
    @Param('workspaceId') workspaceId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.taxonomyService.listCategories(workspaceId, req.user.id);
  }

  @Get('tags')
  listTags(
    @Param('workspaceId') workspaceId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.taxonomyService.listTags(workspaceId, req.user.id);
  }

  @Post('tags')
  createTag(
    @Param('workspaceId') workspaceId: string,
    @Body() dto: CreateTagDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.taxonomyService.createTag(workspaceId, req.user.id, dto);
  }

  @Patch('tags/:tagId')
  updateTag(
    @Param('workspaceId') workspaceId: string,
    @Param('tagId') tagId: string,
    @Body() dto: UpdateTagDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.taxonomyService.updateTag(workspaceId, tagId, req.user.id, dto);
  }

  @Delete('tags/:tagId')
  deleteTag(
    @Param('workspaceId') workspaceId: string,
    @Param('tagId') tagId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.taxonomyService.deleteTag(workspaceId, tagId, req.user.id);
  }
}
