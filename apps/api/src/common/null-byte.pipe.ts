import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';

/**
 * PostgreSQL cannot store the NUL character in text. Without this guard a "\u0000" in a path
 * parameter, query string or JSON body reaches the database and surfaces as an HTTP 500.
 * Registered globally, before validation, so every endpoint answers 400 instead.
 */
@Injectable()
export class NoNullBytesPipe implements PipeTransform {
  transform(value: unknown) {
    if (containsNul(value)) throw new BadRequestException('Input contains an invalid character');
    return value;
  }
}

function containsNul(v: unknown, depth = 0): boolean {
  if (typeof v === 'string') return v.includes('\u0000');
  if (depth > 10 || v === null || typeof v !== 'object') return false;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (k.includes('\u0000') || containsNul(x, depth + 1)) return true;
  }
  return false;
}
