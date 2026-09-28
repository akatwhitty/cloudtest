import { invoke } from "@tauri-apps/api/core";
import type { MediaItem, Library } from "../store/appStore";
import { getDownloadedFilePath } from "./downloadManager";

/**
 * Normalizes title string for robust cross-format matching between Ebooks and Audiobooks.
 * Removes common metadata tokens, brackets, subtitle markers, and punctuation.
 */
export function normalizeBookTitle(title: string): string {
  if (!title) return "";
  let clean = title.toLowerCase();

  // Strip file extensions if present in title
  clean = clean.replace(/\.(epub|pdf|mobi|m4b|mp3|m4a|aac|flac|opus)$/i, "");

  // Strip common audiobook and release markers
  clean = clean.replace(/\[(?:unabridged|abridged|audiobook|ebook|retail|digital)\]/gi, "");
  clean = clean.replace(/\((?:unabridged|abridged|audiobook|ebook|retail|digital)\)/gi, "");
  clean = clean.replace(/\b(unabridged|audiobook|audible)\b/gi, "");

  // Strip volume/part indicators for core matching
  clean = clean.replace(/book\s*\d+/gi, "");
  clean = clean.replace(/part\s*\d+/gi, "");
  clean = clean.replace(/volume\s*\d+/gi, "");
  clean = clean.replace(/vol\.?\s*\d+/gi, "");

  // Remove punctuation and multiple spaces
  clean = clean.replace(/[^\w\s]/g, " ").replace(/\s+/g, " ").trim();
  return clean;
}

export function normalizeAuthor(author?: string): string {
  if (!author) return "";
  return author
    .toLowerCase()
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Calculates similarity between two book titles (0.0 to 1.0)
 */
export function calculateTitleSimilarity(titleA: string, titleB: string): number {
  const normA = normalizeBookTitle(titleA);
  const normB = normalizeBookTitle(titleB);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1.0;
  if (normA.includes(normB) || normB.includes(normA)) {
    const longer = Math.max(normA.length, normB.length);
    const shorter = Math.min(normA.length, normB.length);
    return shorter / longer;
  }

  // Token overlap (Jaccard similarity)
  const wordsA = new Set(normA.split(" ").filter((w) => w.length > 2));
  const wordsB = new Set(normB.split(" ").filter((w) => w.length > 2));
  if (wordsA.size === 0 || wordsB.size === 0) return 0;

  let intersection = 0;
  for (const w of wordsA) {
    if (wordsB.has(w)) intersection++;
  }

  const union = new Set([...wordsA, ...wordsB]).size;
  return union > 0 ? intersection / union : 0;
}

/**
 * Checks if an item is an audiobook based on libraryType, filename extension, or mediaType.
 */
export function isAudiobookItem(item: MediaItem): boolean {
  if (item.libraryType === "audiobooks") return true;
  if (item.groupType === "book" && item.libraryType === "music") return true;
  const fn = item.filename.toLowerCase();
  return fn.endsWith(".m4b") || fn.endsWith(".aax") || (item.libraryType === "music" && Boolean(item.author));
}

/**
 * Checks if an item is an ebook (EPUB/PDF/MOBI).
 */
export function isEbookItem(item: MediaItem): boolean {
  if (item.libraryType === "books") return true;
  const fn = item.filename.toLowerCase();
  return fn.endsWith(".epub") || fn.endsWith(".pdf") || fn.endsWith(".mobi");
}

/**
 * Finds a matching audiobook in the library for a given ebook item.
 */
export function findMatchingAudiobook(
  ebook: MediaItem,
  allItems: MediaItem[],
  manualPairs?: Record<string, string>
): MediaItem | undefined {
  if (!ebook) return undefined;

  // 1. Manual user override
  if (manualPairs && manualPairs[ebook.id]) {
    const pairId = manualPairs[ebook.id];
    const match = allItems.find((i) => i.id === pairId);
    if (match) return match;
  }

  const normEbookTitle = normalizeBookTitle(ebook.title);
  const normEbookAuthor = normalizeAuthor(ebook.author);

  let bestMatch: MediaItem | undefined;
  let highestScore = 0.55; // Threshold for confident pairing

  for (const item of allItems) {
    if (item.id === ebook.id) continue;
    if (!isAudiobookItem(item)) continue;

    const score = calculateTitleSimilarity(ebook.title, item.title);
    let authorBonus = 0;

    if (normEbookAuthor && item.author) {
      const normAudioAuthor = normalizeAuthor(item.author);
      if (normEbookAuthor === normAudioAuthor || normAudioAuthor.includes(normEbookAuthor) || normEbookAuthor.includes(normAudioAuthor)) {
        authorBonus = 0.3;
      }
    }

    const totalScore = score + authorBonus;
    if (totalScore > highestScore) {
      highestScore = totalScore;
      bestMatch = item;
    }
  }

  return bestMatch;
}

/**
 * Finds a matching ebook in the library for a given audiobook item.
 */
export function findMatchingEbook(
  audiobook: MediaItem,
  allItems: MediaItem[],
  manualPairs?: Record<string, string>
): MediaItem | undefined {
  if (!audiobook) return undefined;

  // 1. Manual user override
  if (manualPairs) {
    // Check direct pairing or reverse pairing
    const directTarget = manualPairs[audiobook.id];
    if (directTarget) {
      const match = allItems.find((i) => i.id === directTarget);
      if (match) return match;
    }
    const reverseKey = Object.keys(manualPairs).find((k) => manualPairs[k] === audiobook.id);
    if (reverseKey) {
      const match = allItems.find((i) => i.id === reverseKey);
      if (match) return match;
    }
  }

  const normAudioTitle = normalizeBookTitle(audiobook.title);
  const normAudioAuthor = normalizeAuthor(audiobook.author);

  let bestMatch: MediaItem | undefined;
  let highestScore = 0.55;

  for (const item of allItems) {
    if (item.id === audiobook.id) continue;
    if (!isEbookItem(item)) continue;

    const score = calculateTitleSimilarity(audiobook.title, item.title);
    let authorBonus = 0;

    if (normAudioAuthor && item.author) {
      const normEbookAuthor = normalizeAuthor(item.author);
      if (normAudioAuthor === normEbookAuthor || normAudioAuthor.includes(normEbookAuthor) || normEbookAuthor.includes(normAudioAuthor)) {
        authorBonus = 0.3;
      }
    }

    const totalScore = score + authorBonus;
    if (totalScore > highestScore) {
      highestScore = totalScore;
      bestMatch = item;
    }
  }

  return bestMatch;
}

/**
 * Converts a reading progress percentage (0.0 to 1.0) to audio playback timestamp in seconds.
 */
export function percentToAudioSeconds(percent: number, durationSec: number): number {
  if (!durationSec || durationSec <= 0) return 0;
  const clamped = Math.max(0, Math.min(1, percent));
  return Math.round(clamped * durationSec);
}

/**
 * Converts audio playback position in seconds to a progress percentage (0.0 to 1.0).
 */
export function audioSecondsToPercent(currentSec: number, durationSec: number): number {
  if (!durationSec || durationSec <= 0) return 0;
  return Math.max(0, Math.min(1, currentSec / durationSec));
}

/**
 * Resolves the streaming HTTP URL for an audiobook MediaItem.
 * Checks local downloaded cache first, then active local FUSE mount, then rclone serve.
 */
export async function resolveAudiobookStreamUrl(
  item: MediaItem,
  rcloneConfigPath: string,
  libraries: Library[]
): Promise<string> {
  // 1. Downloaded file on disk
  const local = await getDownloadedFilePath(item);
  if (local) {
    const res = await invoke<{ file_url: string }>("start_local_file_stream", {
      filePath: local,
    });
    return res.file_url;
  }

  // 2. Local FUSE mount or Remote rclone HTTP stream
  const parentLib = libraries.find((l) => l.id === item.libraryId);
  const matchingRoot =
    parentLib?.remotePaths.find((p) =>
      item.remotePath.startsWith(p.replace(/\/$/, "") + "/")
    ) ?? parentLib?.remotePaths[0] ?? "";

  const libRoot = matchingRoot.replace(/\/$/, "");
  const relPath = item.remotePath.startsWith(libRoot + "/")
    ? item.remotePath.slice(libRoot.length + 1)
    : item.remotePath.split("/").pop() ?? item.filename;

  const res = await invoke<{ file_url: string }>("start_stream_session", {
    configPath: rcloneConfigPath,
    remoteRoot: matchingRoot,
    filePath: relPath,
    sessionId: `whispersync-${item.id}`,
  });

  return res.file_url;
}

const LOCATION_CACHE_PREFIX = "rcloneflix_epub_locations_";

/**
 * Retrieves serialized EPUB locations from local cache for instant CFI <-> percentage translation.
 */
export function getCachedBookLocations(bookId: string): string | null {
  try {
    return localStorage.getItem(`${LOCATION_CACHE_PREFIX}${bookId}`);
  } catch {
    return null;
  }
}

/**
 * Saves serialized EPUB locations to local cache.
 */
export function saveCachedBookLocations(bookId: string, locationsJson: string): void {
  try {
    localStorage.setItem(`${LOCATION_CACHE_PREFIX}${bookId}`, locationsJson);
  } catch (e) {
    console.warn("Failed caching EPUB locations to localStorage:", e);
  }
}

