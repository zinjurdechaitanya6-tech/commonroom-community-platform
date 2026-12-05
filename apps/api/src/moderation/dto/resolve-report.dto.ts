import { Transform } from 'class-transformer';
import {
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import type { ModerationActionType } from '../../generated/prisma/client';

export class ResolveReportDto {
  @IsIn(['RESOLVED', 'DISMISSED'])
  resolution!: 'RESOLVED' | 'DISMISSED';

  @IsIn(['HIDE', 'DELETE', 'LOCK', 'UNLOCK', 'DISMISS_REPORT'])
  actionType!: ModerationActionType;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(500)
  reason?: string;

  @IsOptional()
  @IsISO8601()
  expiresAt?: string;
}
