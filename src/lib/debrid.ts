import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { useAppStore } from "../store/appStore";

export type DebridResolvedStream = {
  streamUrl: string;
  filename: string;
  sizeBytes?: number;
  provider: "real-debrid" | "premiumize" | "offcloud";
};

async function httpFetch(url: string, init?: RequestInit): Promise<Response> {
  if (typeof window !== "undefined" && (window as any).__TAURI_INTERNALS__) {
    try {
      const res = await tauriFetch(url as any, init as any);
      return res as unknown as Response;
    } catch {
      // Fallback to fetch
    }
  }
  return await window.fetch(url, init);
}

const SUPPORTED_HOSTERS_REGEX = /(?:rapidgator\.net|1fichier\.com|gofile\.io|pixeldrain\.com|turbobit\.net|nitroflare\.com|uploaded\.net|scribd\.com|mega\.nz|uptobox\.com|ddownload\.com|filefactory\.com|alfafile\.net|katfile\.com|dropapk\.to|clicknupload\.(?:org|click)|fastclick\.to|mexashare\.com|rosefile\.net|send\.cm|streamtape\.com|vidoza\.net|mixdrop\.(?:co|to)|voe\.sx)/i;

/**
 * Checks if a given URL is a torrent magnet or cyberlocker hoster link.
 */
export function isDebridResolvableUrl(url: string): boolean {
  const trimmed = url.trim();
  if (trimmed.startsWith("magnet:?")) return true;
  return SUPPORTED_HOSTERS_REGEX.test(trimmed);
}

// ─── Real-Debrid ─────────────────────────────────────────────────────────────

export async function testRealDebridKey(apiKey: string): Promise<{ ok: boolean; message: string }> {
  try {
    const res = await httpFetch("https://api.real-debrid.com/rest/1.0/user", {
      headers: { Authorization: `Bearer ${apiKey.trim()}` },
    });
    if (res.ok) {
      const data = await res.json();
      return {
        ok: true,
        message: `Connected as ${data.username || "User"} (${data.type === "premium" ? "Premium Active" : "Free Account"})`,
      };
    }
    return { ok: false, message: `Invalid API token (HTTP ${res.status})` };
  } catch (err: any) {
    return { ok: false, message: err?.message || "Failed to reach Real-Debrid API." };
  }
}

export async function unrestrictRealDebrid(url: string, apiKey: string): Promise<DebridResolvedStream> {
  const trimmed = url.trim();

  // 1. Magnet links
  if (trimmed.startsWith("magnet:?")) {
    const form = new URLSearchParams();
    form.set("magnet", trimmed);

    const addRes = await httpFetch("https://api.real-debrid.com/rest/1.0/torrents/addMagnet", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey.trim()}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
    });

    if (!addRes.ok) {
      throw new Error(`Real-Debrid failed to add magnet (HTTP ${addRes.status})`);
    }

    const { id } = await addRes.json();
    if (!id) throw new Error("Missing torrent ID from Real-Debrid addMagnet response");

    // Select all files
    await httpFetch(`https://api.real-debrid.com/rest/1.0/torrents/selectFiles/${id}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey.trim()}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "files=all",
    });

    // Check torrent status
    const infoRes = await httpFetch(`https://api.real-debrid.com/rest/1.0/torrents/info/${id}`, {
      headers: { Authorization: `Bearer ${apiKey.trim()}` },
    });
    const info = await infoRes.json();

    const links: string[] = info?.links || [];
    if (!links.length) {
      throw new Error("Torrent added to Real-Debrid cloud, but no downloadable stream links returned yet.");
    }

    // Unrestrict first streamable link
    return await unrestrictRealDebrid(links[0], apiKey);
  }

  // 2. Cyberlocker / Hoster links
  const form = new URLSearchParams();
  form.set("link", trimmed);

  const res = await httpFetch("https://api.real-debrid.com/rest/1.0/unrestrict/link", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey.trim()}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
  });

  if (!res.ok) {
    throw new Error(`Real-Debrid unrestrict failed (HTTP ${res.status})`);
  }

  const data = await res.json();
  const streamUrl = data.download || data.link;
  if (!streamUrl) {
    throw new Error("No download stream URL returned by Real-Debrid.");
  }

  return {
    streamUrl,
    filename: data.filename || "RealDebrid_Stream",
    sizeBytes: data.filesize || undefined,
    provider: "real-debrid",
  };
}

// ─── Premiumize.me ───────────────────────────────────────────────────────────

export async function testPremiumizeKey(apiKey: string): Promise<{ ok: boolean; message: string }> {
  try {
    const res = await httpFetch(`https://www.premiumize.me/api/account/info?apikey=${encodeURIComponent(apiKey.trim())}`);
    if (res.ok) {
      const data = await res.json();
      if (data.status === "success") {
        return {
          ok: true,
          message: `Connected to Premiumize (${data.premium_until ? "Premium Active" : "Active"})`,
        };
      }
    }
    return { ok: false, message: "Invalid Premiumize API key." };
  } catch (err: any) {
    return { ok: false, message: err?.message || "Failed to reach Premiumize.me API." };
  }
}

export async function unrestrictPremiumize(url: string, apiKey: string): Promise<DebridResolvedStream> {
  const form = new URLSearchParams();
  form.set("src", url.trim());
  form.set("apikey", apiKey.trim());

  const res = await httpFetch("https://www.premiumize.me/api/transfer/directdl", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });

  if (!res.ok) {
    throw new Error(`Premiumize directdl failed (HTTP ${res.status})`);
  }

  const data = await res.json();
  if (data.status !== "success") {
    throw new Error(data.message || "Failed to unrestrict link via Premiumize.");
  }

  const firstContent = Array.isArray(data.content) && data.content.length > 0
    ? (data.content.find((c: any) => c.stream_link || c.link) || data.content[0])
    : null;

  const streamUrl =
    data.location ||
    data.link ||
    data.stream_link ||
    firstContent?.stream_link ||
    firstContent?.link;

  if (!streamUrl) {
    throw new Error(data.message || "No playable stream URL returned by Premiumize.");
  }

  return {
    streamUrl,
    filename: data.filename || firstContent?.path || firstContent?.name || "Premiumize_Stream",
    sizeBytes: data.filesize || firstContent?.size || undefined,
    provider: "premiumize",
  };
}

// ─── Offcloud ────────────────────────────────────────────────────────────────

export async function testOffcloudKey(apiKey: string): Promise<{ ok: boolean; message: string }> {
  try {
    const res = await httpFetch(`https://offcloud.com/api/cloud/history?key=${encodeURIComponent(apiKey.trim())}`);
    if (res.ok) {
      const data = await res.json();
      if (data && !data.error) {
        return {
          ok: true,
          message: "Connected to Offcloud (Active Account)",
        };
      }
    }
    return { ok: false, message: "Invalid Offcloud API key." };
  } catch (err: any) {
    return { ok: false, message: err?.message || "Failed to reach Offcloud API." };
  }
}

export async function unrestrictOffcloud(url: string, apiKey: string): Promise<DebridResolvedStream> {
  const trimmed = url.trim();
  const key = apiKey.trim();

  // 1. Check if the URL is already cached / downloaded in user's Offcloud cloud history
  try {
    const historyRes = await httpFetch(`https://offcloud.com/api/cloud/history?key=${encodeURIComponent(key)}`);
    if (historyRes.ok) {
      const history = await historyRes.json();
      if (Array.isArray(history)) {
        const cleanUrl = trimmed.toLowerCase();
        const cachedItem = history.find((it: any) => {
          const orig = String(it.originalLink || it.url || "").toLowerCase();
          return orig === cleanUrl || (orig.length > 10 && cleanUrl.includes(orig));
        });

        if (cachedItem && (cachedItem.status === "downloaded" || cachedItem.downloadUrl)) {
          const streamUrl =
            cachedItem.downloadUrl ||
            `https://offcloud.com/cloud/download/${cachedItem.requestId}/${encodeURIComponent(cachedItem.fileName || "Offcloud_Stream")}`;
          return {
            streamUrl,
            filename: cachedItem.fileName || "Offcloud_Stream",
            sizeBytes: cachedItem.fileSize || undefined,
            provider: "offcloud",
          };
        }
      }
    }
  } catch (e) {
    console.warn("Offcloud history check failed:", e);
  }

  // 2. Try Offcloud instant download
  try {
    const instantRes = await httpFetch(`https://offcloud.com/api/instant?key=${encodeURIComponent(key)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: trimmed }),
    });
    if (instantRes.ok) {
      const instantData = await instantRes.json();
      const instantUrl = instantData.url || instantData.downloadUrl;
      if (instantUrl) {
        return {
          streamUrl: instantUrl,
          filename: instantData.fileName || instantData.filename || "Offcloud_Stream",
          sizeBytes: instantData.fileSize || instantData.filesize || undefined,
          provider: "offcloud",
        };
      }
    }
  } catch (e) {
    console.warn("Offcloud instant check failed:", e);
  }

  // 3. Fallback to /api/cloud/download
  const res = await httpFetch("https://offcloud.com/api/cloud/download", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: trimmed, key }),
  });

  if (!res.ok) {
    throw new Error(`Offcloud download request failed (HTTP ${res.status})`);
  }

  const data = await res.json();
  const streamUrl =
    data.url ||
    data.downloadUrl ||
    (data.requestId && data.fileName
      ? `https://offcloud.com/cloud/download/${data.requestId}/${encodeURIComponent(data.fileName)}`
      : null);

  if (!streamUrl) {
    throw new Error(data.error || data.message || "No stream URL returned by Offcloud.");
  }

  return {
    streamUrl,
    filename: data.fileName || data.filename || "Offcloud_Stream",
    sizeBytes: data.fileSize || data.filesize || undefined,
    provider: "offcloud",
  };
}

// ─── Master Resolver ─────────────────────────────────────────────────────────

/**
 * Tries to resolve a cyberlocker or magnet link with any configured debrid service.
 */
export async function resolveDebridLink(url: string): Promise<DebridResolvedStream | null> {
  const { debridConfig } = useAppStore.getState();

  // 1. Real-Debrid
  if (debridConfig?.realDebridApiKey?.trim()) {
    try {
      return await unrestrictRealDebrid(url, debridConfig.realDebridApiKey);
    } catch (e) {
      console.warn("Real-Debrid unrestrict failed:", e);
    }
  }

  // 2. Premiumize
  if (debridConfig?.premiumizeApiKey?.trim()) {
    try {
      return await unrestrictPremiumize(url, debridConfig.premiumizeApiKey);
    } catch (e) {
      console.warn("Premiumize unrestrict failed:", e);
    }
  }

  // 3. Offcloud
  if (debridConfig?.offcloudApiKey?.trim()) {
    try {
      return await unrestrictOffcloud(url, debridConfig.offcloudApiKey);
    } catch (e) {
      console.warn("Offcloud unrestrict failed:", e);
    }
  }

  // 4. Pixeldrain Direct API Fallback
  if (url.includes("pixeldrain.com/")) {
    const fileId =
      url.split("/u/")[1]?.split(/[?#/]/)[0] ||
      url.split("/api/file/")[1]?.split(/[?#/]/)[0] ||
      url.split("/file/")[1]?.split(/[?#/]/)[0];
    if (fileId) {
      return {
        streamUrl: `https://pixeldrain.com/api/file/${fileId}`,
        filename: `Pixeldrain_${fileId}`,
        provider: "premiumize",
      };
    }
  }

  return null;
}
