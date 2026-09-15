/**
 * Photo Vault Manager for RcloneFlix.
 *
 * Provides high-speed retrieval, in-memory decryption, and disk caching
 * for photos stored on cloud remotes (with legacy Arweave fallback).
 */

import { invoke } from "@tauri-apps/api/core";
import { type GalleryPhoto } from "../store/appStore";
import {
  rcloneReadBytes,
  getCachedVaultPhoto,
  saveCachedVaultPhoto,
} from "./tauri";
import { createDecryptedObjectUrl, decryptBytes } from "./crypto";
import { fetchEncryptedBytes } from "./arweave";

/**
 * In-memory LRU cache of decrypted photo object URLs:
 * cacheKey -> { objectUrl, lastAccessed }
 */
const decryptedUrlCache = new Map<string, { url: string; lastAccessed: number }>();
const MAX_CACHED_URLS = 60; // Keep up to 60 photos decrypted in RAM

function evictOldestDecryptedUrls() {
  if (decryptedUrlCache.size <= MAX_CACHED_URLS) return;
  const entries = Array.from(decryptedUrlCache.entries()).sort(
    (a, b) => a[1].lastAccessed - b[1].lastAccessed
  );
  while (decryptedUrlCache.size > MAX_CACHED_URLS && entries.length > 0) {
    const [oldestId, item] = entries.shift()!;
    URL.revokeObjectURL(item.url);
    decryptedUrlCache.delete(oldestId);
  }
}

/**
 * Determine image MIME type from filename.
 */
export function mimeTypeFromFilename(filename: string): string {
  const ext = filename.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "webp":
      return "image/webp";
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "avif":
      return "image/avif";
    case "svg":
      return "image/svg+xml";
    default:
      return "image/jpeg";
  }
}

/**
 * Fetches encrypted bytes for a photo from local disk cache, cloud remote, or Arweave.
 */
async function fetchPhotoEncryptedBytes(
  photo: GalleryPhoto,
  configPath: string,
  cacheKey: string,
  forceOriginal: boolean,
  maxCacheMb = 200
): Promise<{ bytes: Uint8Array; mimeType: string }> {
  // 1. Check local disk cache
  try {
    const localBytes = await getCachedVaultPhoto(cacheKey);
    if (localBytes && localBytes.length > 0) {
      const mime = forceOriginal || photo.storageMode === "original"
        ? mimeTypeFromFilename(photo.filename)
        : "image/webp";
      return { bytes: localBytes, mimeType: mime };
    }
  } catch (err) {
    console.warn("Disk cache check failed:", err);
  }

  // 2. Fetch from cloud remote or Arweave
  let bytes: Uint8Array | null = null;
  let mimeType = "image/webp";

  if (forceOriginal && photo.remoteOriginalPath && configPath) {
    bytes = await rcloneReadBytes(configPath, photo.remoteOriginalPath);
    mimeType = mimeTypeFromFilename(photo.filename);
  } else if (photo.remotePreviewPath && configPath) {
    bytes = await rcloneReadBytes(configPath, photo.remotePreviewPath);
    mimeType = "image/webp";
  } else if (photo.remoteOriginalPath && configPath) {
    bytes = await rcloneReadBytes(configPath, photo.remoteOriginalPath);
    mimeType = mimeTypeFromFilename(photo.filename);
  } else if (photo.remotePath && configPath) {
    bytes = await rcloneReadBytes(configPath, photo.remotePath);
    mimeType = photo.remotePath.endsWith(".webp") || photo.remotePath.includes(".webp.")
      ? "image/webp"
      : mimeTypeFromFilename(photo.filename);
  } else if (photo.arweaveId) {
    // Fallback to Arweave for legacy uploads
    bytes = await fetchEncryptedBytes(photo.arweaveId);
    mimeType = "image/webp";
  }

  if (!bytes || bytes.length === 0) {
    throw new Error(`Unable to fetch photo bytes for ${photo.filename}`);
  }

  // 3. Save to local disk cache asynchronously
  saveCachedVaultPhoto(cacheKey, bytes, maxCacheMb).catch((err) => {
    console.warn("Failed saving photo to disk cache:", err);
  });

  return { bytes, mimeType };
}

/**
 * Loads and decrypts a photo in memory, returning an ephemeral Blob URL.
 */
export async function loadAndDecryptVaultPhoto(
  photo: GalleryPhoto,
  configPath: string,
  pin: string,
  forceOriginal = false,
  maxCacheMb = 200
): Promise<string> {
  const cacheKey = forceOriginal ? `${photo.id}-orig` : photo.id;

  const cached = decryptedUrlCache.get(cacheKey);
  if (cached) {
    cached.lastAccessed = Date.now();
    return cached.url;
  }

  const { bytes, mimeType } = await fetchPhotoEncryptedBytes(
    photo,
    configPath,
    cacheKey,
    forceOriginal,
    maxCacheMb
  );

  const objectUrl = await createDecryptedObjectUrl(bytes, pin, mimeType);
  decryptedUrlCache.set(cacheKey, { url: objectUrl, lastAccessed: Date.now() });
  evictOldestDecryptedUrls();

  return objectUrl;
}

/**
 * Prefetch a photo into RAM in the background.
 */
export async function prefetchVaultPhoto(
  photo: GalleryPhoto,
  configPath: string,
  pin: string,
  forceOriginal = false,
  maxCacheMb = 200
): Promise<void> {
  const cacheKey = forceOriginal ? `${photo.id}-orig` : photo.id;
  if (decryptedUrlCache.has(cacheKey)) return;
  try {
    await loadAndDecryptVaultPhoto(photo, configPath, pin, forceOriginal, maxCacheMb);
  } catch (err) {
    console.warn("Background prefetch failed for photo", photo.id, err);
  }
}

/**
 * Decrypts and initiates download of a photo with its proper filename.
 */
export async function downloadDecryptedPhoto(
  photo: GalleryPhoto,
  configPath: string,
  pin: string,
  preferOriginal = true
): Promise<void> {
  const canGetOriginal = preferOriginal && !!photo.remoteOriginalPath;
  const cacheKey = canGetOriginal ? `${photo.id}-orig` : photo.id;

  const { bytes, mimeType } = await fetchPhotoEncryptedBytes(
    photo,
    configPath,
    cacheKey,
    canGetOriginal
  );

  const decryptedBytes = await decryptBytes(bytes, pin);

  // Auto-heal RIFF header if WebP
  if (
    decryptedBytes.length >= 12 &&
    decryptedBytes[0] === 0x52 &&
    decryptedBytes[1] === 0x49 &&
    decryptedBytes[2] === 0x46 &&
    decryptedBytes[3] === 0x46
  ) {
    const view = new DataView(
      decryptedBytes.buffer,
      decryptedBytes.byteOffset,
      decryptedBytes.byteLength
    );
    if (view.getUint32(4, true) === 0) {
      view.setUint32(4, decryptedBytes.byteLength - 8, true);
    }
  }

  const blob = new Blob([decryptedBytes as any], { type: mimeType });
  const url = URL.createObjectURL(blob);

  const dlFilename = canGetOriginal
    ? photo.filename
    : photo.filename.replace(/\.[^/.]+$/, "") + ".webp";

  const a = document.createElement("a");
  a.href = url;
  a.download = dlFilename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);

  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Clears in-memory decrypted object URLs.
 */
export function clearVaultCache(): void {
  for (const item of decryptedUrlCache.values()) {
    URL.revokeObjectURL(item.url);
  }
  decryptedUrlCache.clear();
}
