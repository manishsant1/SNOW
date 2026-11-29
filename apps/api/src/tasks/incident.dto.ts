import { ApiPropertyOptional } from '@nestjs/swagger';
import { CommentKind } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayNotEmpty, IsArray, IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID,
  Length, Max, Min, ValidateNested,
} from 'class-validator';
import { PageQuery } from '../common/pagination';
import { CONTACT_TYPES, RESOLUTION_CODES } from './tasks.constants';

export class CreateIncidentDto {
  @IsString() @Length(3, 200) shortDescription: string;
  @IsOptional() @IsString() @Length(0, 10000) description?: string;
  @IsOptional() @IsString() category?: string;
  @IsOptional() @IsString() subcategory?: string;
  @IsOptional() @IsInt() @Min(1) @Max(3) impact?: number;
  @IsOptional() @IsInt() @Min(1) @Max(3) urgency?: number;
  @IsOptional() @IsUUID() callerId?: string;
  @IsOptional() @IsUUID() assignmentGroupId?: string;
  @IsOptional() @IsUUID() assignedToId?: string;
  @IsOptional() @IsIn(CONTACT_TYPES) contactType?: string;
}

export class UpdateIncidentDto {
  @IsOptional() @IsString() @Length(3, 200) shortDescription?: string;
  @IsOptional() @IsString() @Length(0, 10000) description?: string;
  @IsOptional() @IsString() category?: string;
  @IsOptional() @IsString() subcategory?: string;
  @IsOptional() @IsInt() @Min(1) @Max(3) impact?: number;
  @IsOptional() @IsInt() @Min(1) @Max(3) urgency?: number;
  /** null clears the assignment */
  @IsOptional() @IsUUID() assignedToId?: string | null;
  @IsOptional() @IsUUID() assignmentGroupId?: string | null;
  @IsOptional() @IsString() state?: string;
  @IsOptional() @IsString() @Length(0, 500) onHoldReason?: string;
  @IsOptional() @IsIn(RESOLUTION_CODES) resolutionCode?: string;
  @IsOptional() @IsString() @Length(0, 5000) resolutionNotes?: string;
  @ApiPropertyOptional({ description: 'Optimistic concurrency: reject with 409 if the record changed' })
  @IsOptional() @IsInt() version?: number;
}

export class BulkPatchDto {
  @IsOptional() @IsUUID() assignedToId?: string | null;
  @IsOptional() @IsUUID() assignmentGroupId?: string | null;
  @IsOptional() @IsString() state?: string;
  @IsOptional() @IsString() onHoldReason?: string;
  @IsOptional() @IsIn(RESOLUTION_CODES) resolutionCode?: string;
  @IsOptional() @IsString() resolutionNotes?: string;
  @IsOptional() @IsInt() @Min(1) @Max(3) impact?: number;
  @IsOptional() @IsInt() @Min(1) @Max(3) urgency?: number;
}

export class BulkUpdateDto {
  @IsArray() @ArrayNotEmpty() @ArrayMaxSize(200) @IsString({ each: true }) ids: string[];
  @ValidateNested() @Type(() => BulkPatchDto) patch: BulkPatchDto;
}

export class CommentDto {
  @IsEnum(CommentKind) kind: CommentKind;
  @IsString() @Length(1, 10000) body: string;
}

export class IncidentListQuery extends PageQuery {
  @IsOptional() @IsString() state?: string; // csv
  @IsOptional() @IsString() priority?: string; // csv
  @IsOptional() @IsString() assignmentGroupId?: string;
  @IsOptional() @IsString() assignedToId?: string; // uuid | 'me' | 'unassigned'
  @IsOptional() @IsString() callerId?: string;
  @IsOptional() @IsString() category?: string;
  @IsOptional() @IsString() open?: string; // 'true' => exclude terminal states
  @IsOptional() @IsString() sort?: string; // e.g. "-priority"
}
