import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export interface RecentUpload {
  key: string;
  size: number;
  uploaded: Date;
}

interface BucketUploadsContextValue {
  recentUploads: RecentUpload[];
  notifyUploaded: (upload: { key: string; size: number }) => void;
  removeRecentUploads: (keys: string[]) => void;
  renameRecentUpload: (oldKey: string, newKey: string) => void;
  clearRecentUploads: () => void;
}

const BucketUploadsContext =
  createContext<BucketUploadsContextValue | null>(null);

export function BucketUploadsProvider({ children }: { children: ReactNode }) {
  const [recentUploads, setRecentUploads] = useState<RecentUpload[]>([]);

  const notifyUploaded = useCallback(
    (upload: { key: string; size: number }) => {
      const next: RecentUpload = {
        key: upload.key,
        size: upload.size,
        uploaded: new Date(),
      };
      setRecentUploads((prev) => [
        next,
        ...prev.filter((item) => item.key !== upload.key),
      ]);
    },
    [],
  );

  const removeRecentUploads = useCallback((keys: string[]) => {
    if (!keys.length) return;
    const remove = new Set(keys);
    setRecentUploads((prev) => {
      const next = prev.filter((item) => !remove.has(item.key));
      return next.length === prev.length ? prev : next;
    });
  }, []);

  const renameRecentUpload = useCallback((oldKey: string, newKey: string) => {
    setRecentUploads((prev) =>
      prev.map((item) =>
        item.key === oldKey ? { ...item, key: newKey } : item,
      ),
    );
  }, []);

  const clearRecentUploads = useCallback(() => {
    setRecentUploads((prev) => (prev.length ? [] : prev));
  }, []);

  const value = useMemo(
    () => ({
      recentUploads,
      notifyUploaded,
      removeRecentUploads,
      renameRecentUpload,
      clearRecentUploads,
    }),
    [
      recentUploads,
      notifyUploaded,
      removeRecentUploads,
      renameRecentUpload,
      clearRecentUploads,
    ],
  );

  return (
    <BucketUploadsContext.Provider value={value}>
      {children}
    </BucketUploadsContext.Provider>
  );
}

export function useBucketUploads(): BucketUploadsContextValue {
  const context = useContext(BucketUploadsContext);
  if (!context) {
    throw new Error(
      "useBucketUploads must be used within BucketUploadsProvider",
    );
  }
  return context;
}
