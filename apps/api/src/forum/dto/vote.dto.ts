import { IsIn } from 'class-validator';

export type VoteDirection = 'UP' | 'DOWN';

export class VoteDto {
  @IsIn(['UP', 'DOWN'])
  direction!: VoteDirection;
}
