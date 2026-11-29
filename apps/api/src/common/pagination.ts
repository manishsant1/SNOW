import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class PageQuery {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100_000) page: number = 1;
  @ApiPropertyOptional({ default: 25 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) pageSize: number = 25;
  @ApiPropertyOptional({ description: 'Free-text filter' }) @IsOptional() @IsString() q?: string;
}

export const paged = <T>(items: T[], total: number, q: PageQuery) => ({
  items,
  total,
  page: q.page,
  pageSize: q.pageSize,
  pages: Math.ceil(total / q.pageSize),
});
export const skipTake = (q: PageQuery) => ({ skip: (q.page - 1) * q.pageSize, take: q.pageSize });
