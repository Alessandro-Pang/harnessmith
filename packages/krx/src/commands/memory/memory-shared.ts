import {
  type SharedWriteOptions,
  type SharedWriteResult,
  writeGlobalShared,
} from '../../lib/memory/shared/global-shared-writer.js';
import type { Io, Runtime } from '../../types.js';

/** Explicit global shared finding/experience writer (never auto-imports). */
export function memorySharedWrite(
  runtime: Runtime,
  options: SharedWriteOptions,
  io: Io = console,
): SharedWriteResult {
  return writeGlobalShared(runtime, options, io);
}
