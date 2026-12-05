import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { PaginationQueryDto } from '../../forum/dto/pagination-query.dto';

export class SearchQueryDto extends PaginationQueryDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  q!: string;

  @IsOptional()
  @IsIn(['ALL', 'POST', 'COMMENT'])
  type: 'ALL' | 'POST' | 'COMMENT' = 'ALL';
}
