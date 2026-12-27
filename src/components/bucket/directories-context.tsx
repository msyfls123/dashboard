import { actions } from "astro:actions";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { normalizeDirectory } from "@/lib/bucket";

const DIRECTORY_CACHE_TTL_MS = 20 * 60 * 1000;

function mergeWithRoot(list: string[]): string[] {
  const merged = Array.from(new Set(["/", ...list]));
  merged.sort((a, b) => {
    if (a === "/") return -1;
    if (b === "/") return 1;
    return a.localeCompare(b);
  });
  return merged;
}

interface BucketDirectoriesContextValue {
  directories: string[];
  loadDirectories: (options?: { force?: boolean }) => Promise<string[]>;
  notifyPrefixUsed: (prefix: string) => void;
}

const BucketDirectoriesContext =
  createContext<BucketDirectoriesContextValue | null>(null);

export function BucketDirectoriesProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [directories, setDirectories] = useState<string[]>(["/"]);
  const directoriesRef = useRef<string[]>(["/"]);
  const lastLoadedAtRef = useRef(0);
  const inFlightRef = useRef<Promise<string[]> | null>(null);

  const loadDirectories = useCallback(
    async (options?: { force?: boolean }): Promise<string[]> => {
      const now = Date.now();
      const fresh =
        lastLoadedAtRef.current > 0 &&
        now - lastLoadedAtRef.current < DIRECTORY_CACHE_TTL_MS;
      if (!options?.force && fresh) {
        return directoriesRef.current;
      }
      if (inFlightRef.current) {
        return inFlightRef.current;
      }

      const request = (async () => {
        try {
          const { data, error } = await actions.bucket.directories();
          if (error || !data) return directoriesRef.current;
          const merged = mergeWithRoot(data.directories);
          directoriesRef.current = merged;
          lastLoadedAtRef.current = Date.now();
          setDirectories(merged);
          return merged;
        } catch {
          return directoriesRef.current;
        } finally {
          inFlightRef.current = null;
        }
      })();
      inFlightRef.current = request;
      return request;
    },
    [],
  );

  const notifyPrefixUsed = useCallback(
    (prefix: string) => {
      const directory = normalizeDirectory(prefix);
      if (directory === "/") return;
      if (!directoriesRef.current.includes(directory)) {
        void loadDirectories({ force: true });
      }
    },
    [loadDirectories],
  );

  const value = useMemo(
    () => ({ directories, loadDirectories, notifyPrefixUsed }),
    [directories, loadDirectories, notifyPrefixUsed],
  );

  return (
    <BucketDirectoriesContext.Provider value={value}>
      {children}
    </BucketDirectoriesContext.Provider>
  );
}

export function useBucketDirectories(): BucketDirectoriesContextValue {
  const context = useContext(BucketDirectoriesContext);
  if (!context) {
    throw new Error(
      "useBucketDirectories must be used within BucketDirectoriesProvider",
    );
  }
  return context;
}
