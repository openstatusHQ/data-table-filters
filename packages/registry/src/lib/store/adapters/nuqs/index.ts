/**
 * nuqs Adapter for BYOS
 *
 * This adapter uses nuqs for URL-based state management.
 * It supports SSR and URL synchronization.
 */

"use client";

import { useQueryStates, type ParserBuilder } from "nuqs";
import { useEffect, useMemo, useRef } from "react";
import type { InternalStoreAdapter } from "../../adapter/types";
import { getSchemaDefaults, validateState } from "../../schema/serialization";
import type { SchemaDefinition, StoreSnapshot } from "../../schema/types";
import { schemaToNuqsParsers } from "./parser-bridge";
import type { NuqsAdapterOptions } from "./types";

export type { NuqsAdapterOptions } from "./types";

/**
 * Create a nuqs adapter for URL-based state management
 *
 * @example
 * ```typescript
 * const schema = createSchema({
 *   regions: field.array(field.string()).default([]),
 *   host: field.string(),
 * });
 *
 * function MyComponent() {
 *   const adapter = useNuqsAdapter(schema.definition, { id: 'my-table' });
 *   return (
 *     <DataTableStoreProvider adapter={adapter}>
 *       <DataTable />
 *     </DataTableStoreProvider>
 *   );
 * }
 * ```
 */
export function useNuqsAdapter<T extends Record<string, unknown>>(
  schema: SchemaDefinition,
  options: NuqsAdapterOptions<T>,
): InternalStoreAdapter<T> {
  const {
    id,
    initialState,
    shallow = true,
    history = "push",
    scroll = false,
    throttleMs = 50,
  } = options;

  const parsers = useMemo(() => schemaToNuqsParsers(schema), [schema]);
  const defaults = useMemo(() => getSchemaDefaults(schema) as T, [schema]);

  // Use nuqs hook
  const [nuqsState, setNuqsState] = useQueryStates(
    parsers as Record<string, ParserBuilder<unknown>>,
    {
      shallow,
      history,
      scroll,
      throttleMs,
    },
  );

  // Store state and version
  const stateRef = useRef<T>(defaults);
  const versionRef = useRef(0);
  const listenersRef = useRef(new Set<() => void>());
  const pausedRef = useRef(false);
  const pendingStateRef = useRef<Partial<T> | null>(null);

  // Cache server snapshot to avoid infinite loop with useSyncExternalStore
  const serverSnapshotRef = useRef<StoreSnapshot<T>>({
    state: { ...defaults, ...initialState } as T,
    version: 0,
  });

  // Compute merged state once per render so validateState isn't called twice
  const currentState = useMemo(() => {
    const validated = validateState(schema, nuqsState) as T;
    return { ...defaults, ...initialState, ...validated } as T;
  }, [nuqsState, schema, defaults, initialState]);

  // Sync ref synchronously so getSnapshot() is always current during this render
  stateRef.current = currentState;

  // Notify listeners when state changes
  useEffect(() => {
    stateRef.current = currentState;
    versionRef.current++;
    listenersRef.current.forEach((listener) => listener());
  }, [currentState]);

  /**
   * REMINDER: nuqs rebuilds its setter on every render — its own `useAdapter()`
   * returns a fresh object literal, and that sits in the setter's dep array. So
   * keeping `setNuqsState` in the adapter's dep array below rebuilt the adapter
   * on every render, and the `useMemo` never held.
   *
   * That is not a local inefficiency: every consumer memoizes on the adapter
   * identity — `DataTableStoreProvider`'s context value, `useFilterActions`'
   * `setFilters`, `useFilterState`'s `subscribe` — and `setFilters` reaches the
   * dep array of the `onRowClick` that `DataTableInfinite` hands to every
   * memoized row. An unstable adapter therefore re-rendered every row in the
   * table on every render of the table. Read the setter through a ref instead.
   */
  const setNuqsStateRef = useRef(setNuqsState);
  setNuqsStateRef.current = setNuqsState;

  // Create stable adapter reference
  const adapter = useMemo<InternalStoreAdapter<T>>(() => {
    return {
      subscribe(listener: () => void) {
        listenersRef.current.add(listener);
        return () => {
          listenersRef.current.delete(listener);
        };
      },

      getSnapshot(): StoreSnapshot<T> {
        return {
          state: stateRef.current,
          version: versionRef.current,
        };
      },

      getServerSnapshot(): StoreSnapshot<T> {
        // Return cached snapshot to avoid infinite loop with useSyncExternalStore
        return serverSnapshotRef.current;
      },

      setState(partial: Partial<T>) {
        if (pausedRef.current) {
          pendingStateRef.current = {
            ...pendingStateRef.current,
            ...partial,
          };
          return;
        }

        // Convert undefined values to null for nuqs
        const nuqsPartial: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(partial)) {
          // An empty `field.multiSort()` list is no sort: `null` removes the
          // parameter, where an empty list would leave `?sort=` behind.
          const emptySort =
            schema[key]?._config.type === "multiSort" &&
            Array.isArray(value) &&
            value.length === 0;
          nuqsPartial[key] = value === undefined || emptySort ? null : value;
        }

        setNuqsStateRef.current((prev) => ({ ...prev, ...nuqsPartial }));
      },

      setField<K extends keyof T>(key: K, value: T[K]) {
        this.setState({ [key]: value } as unknown as Partial<T>);
      },

      reset(fields?: (keyof T)[]) {
        if (fields) {
          const resetPartial: Partial<T> = {};
          for (const field of fields) {
            resetPartial[field] = defaults[field];
          }
          this.setState(resetPartial);
        } else {
          this.setState(defaults);
        }
      },

      pause() {
        pausedRef.current = true;
      },

      resume() {
        pausedRef.current = false;
        if (pendingStateRef.current) {
          this.setState(pendingStateRef.current);
          pendingStateRef.current = null;
        }
      },

      isPaused() {
        return pausedRef.current;
      },

      destroy() {
        listenersRef.current.clear();
      },

      getTableId() {
        return id;
      },

      getSchema() {
        return schema;
      },

      getDefaults() {
        return defaults;
      },

      // Internal methods for provider sync
      _syncState(state: T) {
        stateRef.current = state;
        versionRef.current++;
        listenersRef.current.forEach((listener) => listener());
      },
    };
  }, [id, schema, defaults]);

  return adapter;
}

// Re-export parser bridge utilities for advanced use cases
export { schemaToNuqsParsers, createSchemaSerializer } from "./parser-bridge";

// Re-export nuqs types for components that need them
// This allows components to import from the adapter layer instead of nuqs directly
export type { ParserBuilder } from "nuqs";
