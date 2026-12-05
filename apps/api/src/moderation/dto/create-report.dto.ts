import { Transform } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import type { ModerationTargetType } from '../../generated/prisma/client';

export class CreateReportDto {
  @IsIn(['POST', 'COMMENT', 'MESSAGE', 'USER'])
  targetType!: ModerationTargetType;

  @IsString()
  @MinLength(1)
  targetId!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(2000)
  details?: string;
}
