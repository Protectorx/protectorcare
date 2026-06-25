import { offlineDb, type CachedFile } from "./db";

const STORAGE_QUOTA_THRESHOLD = 0.8; // 80%

/**
 * Check storage quota and evict old files if needed.
 */
async function ensureStorageQuota(neededBytes: number): Promise<boolean> {
  if (!navigator.storage?.estimate) return true;
  try {
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    if (quota === 0) return true;
    const usageRatio = (usage + neededBytes) / quota;
    if (usageRatio > STORAGE_QUOTA_THRESHOLD) {
      // Evict oldest uploaded (non-critical) files
      const uploaded = await offlineDb.files
        .where("uploaded").equals(1)
        .sortBy("created_at");
      for (const file of uploaded) {
        await offlineDb.files.delete(file.id!);
        const newEstimate = await navigator.storage.estimate();
        if (((newEstimate.usage || 0) + neededBytes) / (newEstimate.quota || 1) < STORAGE_QUOTA_THRESHOLD) {
          break;
        }
      }
    }
    return true;
  } catch {
    return true; // Proceed anyway
  }
}

/**
 * Save a file locally for later upload.
 */
export async function cacheFileLocally(params: {
  tempId: string;
  file: File;
  storagePath: string;
}): Promise<string> {
  const blob = new Blob([await params.file.arrayBuffer()], { type: params.file.type });

  await ensureStorageQuota(params.file.size);

  // Compute SHA-256 hash for integrity
  const hashBuffer = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hash = hashArray.map(b => b.toString(16).padStart(2, "0")).join("");

  const entry: CachedFile = {
    temp_id: params.tempId,
    file_name: params.file.name,
    mime_type: params.file.type,
    blob,
    size: params.file.size,
    hash,
    storage_path: params.storagePath,
    uploaded: false,
    created_at: new Date().toISOString(),
    upload_progress: 0,
  };

  await offlineDb.files.add(entry);
  return params.tempId;
}

/**
 * Check if a cached file's integrity is intact before upload.
 */
export async function verifyFileIntegrity(tempId: string): Promise<boolean> {
  const file = await offlineDb.files.where("temp_id").equals(tempId).first();
  if (!file || !file.hash) return false;

  const hashBuffer = await crypto.subtle.digest("SHA-256", await file.blob.arrayBuffer());
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const currentHash = hashArray.map(b => b.toString(16).padStart(2, "0")).join("");

  return currentHash === file.hash;
}

export async function getPendingFileCount(): Promise<number> {
  return offlineDb.files.where("uploaded").equals(0).count();
}
