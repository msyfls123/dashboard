export const SINGLE_PUT_MAX_BYTES = 32 * 1024 * 1024;
export const DEFAULT_PART_SIZE = 16 * 1024 * 1024;
export const MIN_PART_SIZE = 5 * 1024 * 1024;
export const MAX_PART_COUNT = 10000;
export const MAX_UPLOAD_SIZE = 5 * 1024 * 1024 * 1024 * 1024;

const MiB = 1024 * 1024;

/**
 * Calculate a multipart plan that stays within R2/S3 part count limits while
 * keeping the default part size as small as practical to limit Class A calls.
 */
export function getMultipartPlan(size: number): {
  partSize: number;
  partCount: number;
} {
  let partSize = DEFAULT_PART_SIZE;
  if (Math.ceil(size / partSize) > MAX_PART_COUNT) {
    partSize = Math.ceil(Math.ceil(size / MAX_PART_COUNT) / MiB) * MiB;
  }
  if (partSize < MIN_PART_SIZE) partSize = MIN_PART_SIZE;
  return {
    partSize,
    partCount: Math.max(1, Math.ceil(size / partSize)),
  };
}
