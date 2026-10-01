import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { useAppStore } from "../store/appStore";
import { formatFileSize, formatDuration } from "./mediaInfo";

export type EasynewsFileType = "video" | "audio" | "document" | "archive" | "photo" | "all";

export type EasynewsSortOption =
  | "relevance"
  | "dtime_desc"
  | "dtime_asc"
  | "dsize_desc"
  | "dsize_asc";

export type EasynewsSearchResult = {
  id: string;
  filename: string;
  sizeBytes: number;
  sizeFormatted: string;
  extension: string;
  duration?: number;
  durationFormatted?: string;
  postDate?: number;
  dlUrl: string;
  mediaType: "video" | "audio" | "document" | "archive" | "photo";
  resolution?: string;
  codec?: string;
};

async function httpFetch(url: string, init?: RequestInit): Promise<Response> {
  if (typeof window !== "undefined" && (window as any).__TAURI_INTERNALS__) {
    try {
      const res = await tauriFetch(url as any, init as any);
      return res as unknown as Response;
    } catch {
      // Fallback to standard fetch
    }
  }
  return await window.fetch(url, init);
}

function getFtyValues(fileType: EasynewsFileType): string[] {
  switch (fileType) {
    case "video":
      return ["VIDEO"];
    case "audio":
      return ["AUDIO"];
    case "document":
      return ["DOCUMENT"];
    case "archive":
      return ["ARCHIVE"];
    case "photo":
      return ["IMAGE"];
    case "all":
    default:
      return [];
  }
}

function getFlyValue(fileType: EasynewsFileType): number {
  switch (fileType) {
    case "video":
      return 2;
    case "audio":
      return 1;
    case "document":
      return 4;
    case "archive":
      return 8;
    case "photo":
      return 16;
    case "all":
    default:
      return 0;
  }
}

function getMediaTypeFromExt(ext: string, fly: number): "video" | "audio" | "document" | "archive" | "photo" {
  const e = ext.toLowerCase().replace(/^\./, "");
  if (["mkv", "mp4", "avi", "mov", "wmv", "m4v", "webm", "ts"].includes(e)) return "video";
  if (["mp3", "flac", "m4a", "m4b", "aac", "ogg", "wav", "alac", "opus"].includes(e)) return "audio";
  if (["epub", "pdf", "mobi", "cbr", "cbz", "azw3", "txt", "djvu"].includes(e)) return "document";
  if (["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "iso"].includes(e)) return "archive";
  if (["jpg", "jpeg", "png", "webp", "gif", "bmp", "svg", "tiff", "avif"].includes(e)) return "photo";
  if (fly === 1) return "audio";
  if (fly === 4) return "document";
  if (fly === 8) return "archive";
  if (fly === 16) return "photo";
  return "video";
}

function extractTechFromFilename(fn: string) {
  const lower = fn.toLowerCase();
  let resolution: string | undefined;
  if (/\b(2160p|4k|uhd)\b/i.test(lower)) resolution = "4K";
  else if (/\b(1080p|1080i|fhd)\b/i.test(lower)) resolution = "1080p";
  else if (/\b(720p|hd)\b/i.test(lower)) resolution = "720p";
  else if (/\b(480p|576p|sd)\b/i.test(lower)) resolution = "480p";

  let codec: string | undefined;
  if (/\b(x265|h265|hevc)\b/i.test(lower)) codec = "HEVC";
  else if (/\b(x264|h264|avc)\b/i.test(lower)) codec = "H.264";
  else if (/\b(av1)\b/i.test(lower)) codec = "AV1";
  else if (/\b(flac)\b/i.test(lower)) codec = "FLAC";
  else if (/\b(mp3)\b/i.test(lower)) codec = "MP3";

  return { resolution, codec };
}

/**
 * Search Easynews Solr index across Videos, Audio, Documents, Photos, or Archives.
 */
export async function searchEasynews(
  query: string,
  fileType: EasynewsFileType = "video",
  sort: EasynewsSortOption = "relevance",
  maxSizeGb = 20,
  page = 1,
  pageSize = 50
): Promise<{ results: EasynewsSearchResult[]; total: number }> {
  const { easynewsConfig } = useAppStore.getState();
  const username = easynewsConfig?.username?.trim();
  const password = easynewsConfig?.password?.trim();

  if (!username || !password) {
    throw new Error("Easynews credentials not configured. Please add your username and password in Settings.");
  }

  const fly = getFlyValue(fileType);
  const ftyValues = getFtyValues(fileType);
  const solrUrl = new URL("https://members.easynews.com/2.0/search/solr-search/advanced");
  solrUrl.searchParams.set("gps", query.trim());

  // Set modern Solr 2.0 type filters (fty[]=VIDEO, AUDIO, DOCUMENT, ARCHIVE, IMAGE)
  for (const fty of ftyValues) {
    solrUrl.searchParams.append("fty[]", fty);
  }
  // Include legacy fly param for backwards-compatibility
  if (fly > 0) {
    solrUrl.searchParams.set("fly", String(fly));
  }

  // Server-side size cutoff so Solr returns only items within size threshold
  if (maxSizeGb > 0) {
    solrUrl.searchParams.set("b2", String(maxSizeGb));
    solrUrl.searchParams.set("b2t", "22"); // 22 is Gigabytes in Easynews Solr
  }

  solrUrl.searchParams.set("sbx", "1");
  solrUrl.searchParams.set("pby", String(pageSize));
  solrUrl.searchParams.set("pno", String(page));

  // Map sort options to Solr sort fields
  switch (sort) {
    case "dtime_desc":
      solrUrl.searchParams.set("s1", "dtime");
      solrUrl.searchParams.set("s1d", "-");
      break;
    case "dtime_asc":
      solrUrl.searchParams.set("s1", "dtime");
      solrUrl.searchParams.set("s1d", "+");
      break;
    case "dsize_desc":
      solrUrl.searchParams.set("s1", "dsize");
      solrUrl.searchParams.set("s1d", "-");
      break;
    case "dsize_asc":
      solrUrl.searchParams.set("s1", "dsize");
      solrUrl.searchParams.set("s1d", "+");
      break;
    case "relevance":
    default:
      solrUrl.searchParams.set("s1", "relevance");
      solrUrl.searchParams.set("s1d", "-");
      break;
  }

  const authHeader = `Basic ${btoa(`${username}:${password}`)}`;
  const res = await httpFetch(solrUrl.toString(), {
    headers: {
      Authorization: authHeader,
      Accept: "application/json",
    },
  });

  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new Error("Easynews authentication failed. Please verify your username and password.");
    }
    throw new Error(`Easynews search returned status ${res.status}`);
  }

  const json = await res.json();
  const rawData: any[] = json?.data || [];
  const results: EasynewsSearchResult[] = [];

  const rawDownUrl = json?.downURL ? String(json.downURL) : "https://members.easynews.com/dl";
  const downHost = rawDownUrl.replace(/^https?:\/\//, "").replace(/\/dl.*$/, "") || "members.easynews.com";
  const port = easynewsConfig.port === 444 ? ":444" : "";

  for (const row of rawData) {
    if (!row || typeof row !== "object") continue;

    // Handle both object-based Solr 2.0 response and legacy array structure
    const isArray = Array.isArray(row);
    const id = String(isArray ? row[0] || "" : row.id || row["0"] || row.hash || "");
    const rawFn = String(isArray ? row[1] || row[10] || "" : row.fn || row["10"] || row.subject || row["6"] || "");
    const rawExt = String(isArray ? row[3] || row[2] || "" : row.extension || row["2"] || "").trim().toLowerCase();
    const cleanExt = rawExt && rawExt !== "none" ? rawExt.replace(/^\./, "") : "";
    const filename = cleanExt && !rawFn.toLowerCase().endsWith("." + cleanExt) ? `${rawFn}.${cleanExt}` : rawFn;

    const sizeBytes = Number(isArray ? row[2] : row.rawSize || row.size) || 0;
    const postDate = Number(isArray ? row[4] : row.ts || row.timestamp) || undefined;
    const rawRuntime = isArray ? row[10] : row.runtime || row["14"];
    const duration = typeof rawRuntime === "number" ? rawRuntime : parseInt(String(rawRuntime || "0"), 10) || undefined;

    const hash = String(isArray ? row[0] : row.hash || row["0"] || id || "");
    const sig = !isArray && row.sig ? String(row.sig) : "";

    if (!filename || (!hash && !id)) continue;
    if (maxSizeGb > 0 && sizeBytes > maxSizeGb * 1024 * 1024 * 1024) continue;

    const dlUrl = `https://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${downHost}${port}/dl/${hash || id}/${encodeURIComponent(filename)}${sig ? `?sig=${encodeURIComponent(sig)}` : ""}`;

    const { resolution: detectedRes, codec: detectedCodec } = extractTechFromFilename(filename);
    const resolution = !isArray && row.fullres && row.fullres !== "0 x 0" ? String(row.fullres) : detectedRes;
    const codec = !isArray && row.vcodec && row.vcodec !== "NONE" ? String(row.vcodec) : (!isArray && row.acodec && row.acodec !== "NONE" ? String(row.acodec) : detectedCodec);

    results.push({
      id: id || hash || filename,
      filename,
      sizeBytes,
      sizeFormatted: formatFileSize(sizeBytes),
      extension: cleanExt || getMediaTypeFromExt(filename, fly),
      duration,
      durationFormatted: duration ? formatDuration(duration) : undefined,
      postDate,
      dlUrl,
      mediaType: getMediaTypeFromExt(cleanExt || filename, fly),
      resolution,
      codec,
    });
  }

  // Guarantee client-side ordering matches chosen sort option
  if (sort === "dsize_asc") {
    results.sort((a, b) => a.sizeBytes - b.sizeBytes);
  } else if (sort === "dsize_desc") {
    results.sort((a, b) => b.sizeBytes - a.sizeBytes);
  } else if (sort === "dtime_desc") {
    results.sort((a, b) => (b.postDate || 0) - (a.postDate || 0));
  } else if (sort === "dtime_asc") {
    results.sort((a, b) => (a.postDate || 0) - (b.postDate || 0));
  }

  return {
    results,
    total: json?.results || json?.recordsTotal || results.length,
  };
}

/**
 * Validates Easynews login credentials by executing a quick query.
 */
export async function testEasynewsConnection(
  username: string,
  pass: string,
  port = 443
): Promise<{ ok: boolean; message: string }> {
  try {
    const solrUrl = "https://members.easynews.com/2.0/search/solr-search/advanced?gps=test&fly=2&pby=1";
    const authHeader = `Basic ${btoa(`${username.trim()}:${pass.trim()}`)}`;
    const res = await httpFetch(solrUrl, {
      headers: {
        Authorization: authHeader,
        Accept: "application/json",
      },
    });

    if (res.ok) {
      const data = await res.json();
      if (data && (Array.isArray(data.data) || typeof data.results === "number")) {
        return { ok: true, message: `Connected to Easynews successfully! (${data.results?.toLocaleString() || "Active"} index records available)` };
      }
      return { ok: true, message: "Connected to Easynews successfully!" };
    }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, message: "Invalid username or password." };
    }
    return { ok: false, message: `Server error (HTTP ${res.status})` };
  } catch (err: any) {
    return { ok: false, message: err?.message || "Failed to reach Easynews servers." };
  }
}
