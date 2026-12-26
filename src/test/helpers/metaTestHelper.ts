import { applyMetaFile } from '../../core/registry';
import { DEFAULT_META_FILE } from '../../core/registry/metaSpecs';
import type { MetaFile } from '../../core/registry/metaSpecs';

export { DEFAULT_META_FILE };

export function applyMetaFileForTestSafe(meta: MetaFile): number {
  return applyMetaFile(meta);
}
