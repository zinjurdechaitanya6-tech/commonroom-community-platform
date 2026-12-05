import { Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common';
import {
  type AuthenticatedRequest,
  JwtAuthGuard,
} from '../auth/guards/jwt-auth.guard';
import { SearchQueryDto } from './dto/search-query.dto';
import { SearchService } from './search.service';

@UseGuards(JwtAuthGuard)
@Controller('workspaces/:workspaceId/search')
export class SearchController {
  constructor(private readonly searchService: SearchService) {}

  @Get()
  search(
    @Param('workspaceId') workspaceId: string,
    @Query() query: SearchQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.searchService.searchWorkspace(workspaceId, req.user.id, query);
  }
}
