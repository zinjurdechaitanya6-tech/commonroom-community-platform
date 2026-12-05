import { IsOptional, IsString, MinLength } from 'class-validator';
import { PaginationQueryDto } from './pagination-query.dto';

export class ListPostsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  categoryId?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  tagId?: string;
}
