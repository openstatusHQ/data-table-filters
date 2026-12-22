import type { SchemaJSON } from "@dtf/registry/lib/table-schema";

type BuilderCacheEntry = {
  data: Record<string, unknown>[];
  schemaJson: SchemaJSON;
};

/** Each visit to the builder stores a dataset, so keep only the latest ones. */
export const MAX_DATASETS = 100;

const cache = new Map<string, BuilderCacheEntry>();

export function storeBuilderData(
  data: Record<string, unknown>[],
  schemaJson: SchemaJSON,
): string {
  const dataId = crypto.randomUUID();
  // Stamp each row with a stable ID based on its original index
  const stamped = data.map((row, i) => ({ ...row, __rowId: `${i}` }));
  cache.set(dataId, { data: stamped, schemaJson });
  if (cache.size > MAX_DATASETS) {
    cache.delete(cache.keys().next().value!);
  }
  return dataId;
}

export function getBuilderData(dataId: string): BuilderCacheEntry | undefined {
  const entry = cache.get(dataId);
  if (entry) {
    // Move it to the end, so the least recently used dataset is dropped first
    cache.delete(dataId);
    cache.set(dataId, entry);
  }
  return entry;
}

export function updateBuilderData(
  dataId: string,
  data: Record<string, unknown>[],
): boolean {
  const entry = getBuilderData(dataId);
  if (!entry) return false;
  const stamped = data.map((row, i) => ({ ...row, __rowId: `${i}` }));
  entry.data = stamped;
  return true;
}

export function updateBuilderSchema(
  dataId: string,
  schemaJson: SchemaJSON,
): boolean {
  const entry = getBuilderData(dataId);
  if (!entry) return false;
  entry.schemaJson = schemaJson;
  return true;
}
