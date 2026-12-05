import { IsIn, IsOptional } from 'class-validator';
import { PaginationQueryDto } from '../../forum/dto/pagination-query.dto';
import type { ReportStatus } from '../../generated/prisma/client';

export class ListReportsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsIn(['OPEN', 'UNDER_REVIEW', 'RESOLVED', 'DISMISSED'])
  status?: ReportStatus;
}
