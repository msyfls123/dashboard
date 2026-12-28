import { actions } from "astro:actions";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { normalizeDirectory } from "@/lib/bucket";

const DIRECTORY_CACHE_TTL_MS = 20 * 60 * 1000;
const PREFERRED_DIRECTORY = "/default/";

function pickDefaultDirectory(directories: string[]): string {
  return directories.includes(PREFERRED_DIRECTORY)
    ? PREFERRED_DIRECTORY
    : "/";
}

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
  defaultDirectory: string;
  ready: boolean;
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
  const [ready, setReady] = useState(false);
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
          setReady(true);
        }
      })();
      inFlightRef.current = request;
      return request;
    },
    [],
  );

  useEffect(() => {
    void loadDirectories();
  }, [loadDirectories]);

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

  const defaultDirectory = useMemo(
    () => pickDefaultDirectory(directories),
    [directories],
  );

  const value = useMemo(
    () => ({
      directories,
      defaultDirectory,
      ready,
      loadDirectories,
      notifyPrefixUsed,
    }),
    [directories, defaultDirectory, ready, loadDirectories, notifyPrefixUsed],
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

/**
 * Directory selection that follows a valid URL query prefix or the preferred
 * default directory until the user explicitly picks one. While directories are
 * still loading this is "/".
 */
export function useDirectorySelection(options?: { queryParam?: string }) {
  const { directories, defaultDirectory, ready } = useBucketDirectories();
  const [selected, setSelected] = useState<string | null>(null);
  const [queryDirectory] = useState<string | null>(() => {
    const param = options?.queryParam;
    if (!param || typeof window === "undefined") return null;
    const raw = new URLSearchParams(window.location.search).get(param);
    return raw ? normalizeDirectory(raw) : null;
  });
  const setDirectory = useCallback((value: string) => setSelected(value), []);
  const directory =
    selected ??
    (ready && queryDirectory && directories.includes(queryDirectory)
      ? queryDirectory
      : defaultDirectory);
  return [directory, setDirectory, ready] as const;
}
