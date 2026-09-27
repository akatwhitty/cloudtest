/**
 * Serverless Encrypted .rflix Access Pass Engine
 *
 * Implements 1-Click Zero-Passphrase Sharing Passes:
 * - Scoped rclone.conf extraction (only necessary remotes, prefixed with shared_)
 * - Rich metadata ingest directly from grantor's cloud backup (.rcloneflix_backup.json.gz)
 * - Single-use token enforcement on cloud remote (${remote}:.rflix_passes/<pass_id>.json)
 * - Strict expiry (1d, 7d, 60d, lifetime) verified with network NTP/HTTP time
 * - Zero-passphrase AES-256-GCM envelope encryption
 * - 1-Click clean removal and stream cut-off at expiry
 */

import {
  useAppStore,
  type Library,
  type LibraryType,
  type MediaItem,
  type AccessPassDuration,
  type IssuedPass,
} from "../store/appStore";
import { encryptBytes, decryptBytes } from "./crypto";
import {
  rcloneUploadBytes,
  rcloneReadBytes,
  rcloneReadBackup,
  rcloneMergeScopedConfig,
  rcloneRemoveScopedRemotes,
  writeLocalFileBytes,
  saveAccessPassFile,
} from "./tauri";
import { backupToRemote, BACKUP_FILE } from "./rcloneSync";
import { persistItems, clearLibrary } from "./libraryDb";
import { log } from "./log";

export const ACCESS_PASS_MAGIC = "RFLIX_V1";
export const PASS_ENVELOPE_KEY = "rcloneflix-access-pass-v1-envelope";

export type SharedLibraryMeta = {
  id: string;
  name: string;
  type: LibraryType;
  remotePaths: string[];
};

export type AccessPassPayload = {
  magic: "RFLIX_V1";
  version: 1;
  passId: string;
  label: string;
  duration: AccessPassDuration;
  createdAt: number;
  scopedRcloneConfig: string;
  sharedLibraries: SharedLibraryMeta[];
  tokenPath: string;
  backupPath: string;
  lnurl?: string;
};

export type PassToken = {
  passId: string;
  label: string;
  duration: AccessPassDuration;
  createdAt: number;
  status: "unclaimed" | "claimed" | "revoked" | "expired";
  claimedBy: string | null;
  claimedAt: number | null;
  expiresAt: number | null;
};

export function durationToMs(duration: AccessPassDuration): number | null {
  switch (duration) {
    case "1d":
      return 24 * 60 * 60 * 1000;
    case "7d":
      return 7 * 24 * 60 * 60 * 1000;
    case "60d":
      return 60 * 24 * 60 * 60 * 1000;
    case "lifetime":
      return null;
  }
}

export function formatDuration(duration: AccessPassDuration): string {
  switch (duration) {
    case "1d":
      return "1 Day";
    case "7d":
      return "1 Week";
    case "60d":
      return "60 Days";
    case "lifetime":
      return "Lifetime (Never Expires)";
  }
}

/**
 * Resiliently fetches accurate network time from Cloudflare trace or HTTP Date headers
 * to prevent device clock manipulation. Falls back to Date.now() if offline.
 */
export async function getNetworkTime(): Promise<number> {
  try {
    const res = await fetch("https://cloudflare.com/cdn-cgi/trace", {
      cache: "no-store",
      signal: AbortSignal.timeout(3500),
    });
    if (res.ok) {
      const text = await res.text();
      const match = text.match(/ts=(\d+(\.\d+)?)/);
      if (match && match[1]) {
        return Math.floor(parseFloat(match[1]) * 1000);
      }
    }
  } catch {
    // try fallback
  }

  try {
    const headRes = await fetch("https://www.google.com", {
      method: "HEAD",
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    const dateHeader = headRes.headers.get("date");
    if (dateHeader) {
      const ts = new Date(dateHeader).getTime();
      if (!isNaN(ts) && ts > 0) return ts;
    }
  } catch {
    // try fallback
  }

  return Date.now();
}

/**
 * Returns or generates a persistent device UUID for single-use token binding.
 */
export function getDeviceId(): string {
  const KEY = "rcloneflix-device-uuid";
  let id = localStorage.getItem(KEY);
  if (!id) {
    id = `dev_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
    localStorage.setItem(KEY, id);
  }
  return id;
}

/**
 * Parses INI-style rclone.conf content into sections with their raw key-value pairs.
 */
export function parseRcloneIni(content: string): Map<string, Map<string, string>> {
  const sections = new Map<string, Map<string, string>>();
  let currentSection: Map<string, string> | null = null;

  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";")) {
      continue;
    }
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      const name = trimmed.slice(1, -1).trim();
      currentSection = new Map<string, string>();
      sections.set(name, currentSection);
      continue;
    }
    if (currentSection) {
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx !== -1) {
        const key = trimmed.slice(0, eqIdx).trim();
        const value = trimmed.slice(eqIdx + 1).trim();
        currentSection.set(key, value);
      }
    }
  }

  return sections;
}

/**
 * Finds all remote names that a given remote depends on (e.g. crypt remote referencing base remote).
 */
export function findRemoteDependencies(
  remoteName: string,
  sections: Map<string, Map<string, string>>,
  visited: Set<string> = new Set()
): Set<string> {
  if (visited.has(remoteName)) return visited;
  visited.add(remoteName);

  const section = sections.get(remoteName);
  if (!section) return visited;

  for (const [key, value] of section.entries()) {
    // Check for "remote = base_remote:path" or "remotes = ..." or values ending with ':'
    if (key === "remote" || key === "upstreams" || key === "remotes") {
      const parts = value.split(/[\s,]+/);
      for (const part of parts) {
        const depRemote = part.split(":")[0]?.trim();
        if (depRemote && sections.has(depRemote)) {
          findRemoteDependencies(depRemote, sections, visited);
        }
      }
    } else if (value.includes(":")) {
      const candidate = value.split(":")[0]?.trim();
      if (candidate && sections.has(candidate)) {
        findRemoteDependencies(candidate, sections, visited);
      }
    }
  }

  return visited;
}

/**
 * Extracts a scoped, isolated rclone config containing ONLY the remotes needed
 * to stream the requested libraries. All scoped remotes are rewritten with the `shared_` prefix
 * to guarantee zero collision with recipient's personal remotes.
 */
export function extractScopedRcloneConfig(
  configContent: string,
  requiredRemoteNames: string[]
): { scopedConfig: string; remoteMapping: Record<string, string> } {
  const sections = parseRcloneIni(configContent);
  const allNeededRemotes = new Set<string>();

  for (const req of requiredRemoteNames) {
    findRemoteDependencies(req, sections, allNeededRemotes);
  }

  const remoteMapping: Record<string, string> = {};
  for (const r of allNeededRemotes) {
    remoteMapping[r] = `shared_${r}`;
  }

  const outputLines: string[] = [];

  for (const origRemote of allNeededRemotes) {
    const sectionProps = sections.get(origRemote);
    if (!sectionProps) continue;

    const newRemoteName = remoteMapping[origRemote];
    outputLines.push(`[${newRemoteName}]`);

    for (const [key, rawValue] of sectionProps.entries()) {
      let value = rawValue;
      // NEVER rewrite backend type or vendor with shared_ prefix
      if (key !== "type" && key !== "vendor") {
        for (const [depOrig, depShared] of Object.entries(remoteMapping)) {
          if (value.startsWith(`${depOrig}:`)) {
            value = `${depShared}:${value.slice(depOrig.length + 1)}`;
          } else if (value.includes(` ${depOrig}:`)) {
            value = value.split(` ${depOrig}:`).join(` ${depShared}:`);
          } else if (value === depOrig && (key === "remote" || key === "upstreams" || key === "remotes")) {
            value = depShared;
          }
        }
      }
      outputLines.push(`${key} = ${value}`);
    }
    outputLines.push("");
  }

  return {
    scopedConfig: outputLines.join("\n").trim(),
    remoteMapping,
  };
}

/**
 * Sanitizes scoped rclone config content.
 * Guarantees that the backend `type` property is never prefixed with `shared_`
 * (e.g. `type = shared_opendrive` is corrected back to `type = opendrive`).
 */
export function sanitizeScopedRcloneConfig(scopedConfig: string): string {
  const lines = scopedConfig.split(/\r?\n/);
  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (trimmed.startsWith("type = shared_") || trimmed.startsWith("type=shared_")) {
        return line.replace(/type\s*=\s*shared_/, "type = ");
      }
      return line;
    })
    .join("\n");
}

/**
 * Rewrites a remote path (e.g. "odrivecrypt:Movies") to its scoped equivalent ("shared_odrivecrypt:Movies").
 */
export function rewriteRemotePath(
  remotePath: string,
  remoteMapping: Record<string, string>
): string {
  const colonIdx = remotePath.indexOf(":");
  if (colonIdx === -1) return remotePath;
  const remote = remotePath.slice(0, colonIdx);
  const subPath = remotePath.slice(colonIdx + 1);
  const targetRemote = remoteMapping[remote] || `shared_${remote}`;
  return `${targetRemote}:${subPath}`;
}

export type ExportPassOptions = {
  label: string;
  duration: AccessPassDuration;
  libraryIds: string[];
  grantorLnurl?: string;
};

/**
 * Creates and exports a serverless encrypted `.rflix` access pass.
 */
export async function exportAccessPass(options: ExportPassOptions): Promise<{
  passId: string;
  filePath?: string;
  fileBytes: Uint8Array;
}> {
  const s = useAppStore.getState();
  if (!s.rcloneConfigPath) {
    throw new Error("No rclone configuration found.");
  }

  const targetLibs = s.libraries.filter((l) => options.libraryIds.includes(l.id));
  if (targetLibs.length === 0) {
    throw new Error("Please select at least one library to share.");
  }

  // Find all required remotes across the selected libraries
  const requiredRemotes = new Set<string>();
  for (const lib of targetLibs) {
    for (const rp of lib.remotePaths) {
      const colon = rp.indexOf(":");
      if (colon !== -1) {
        requiredRemotes.add(rp.slice(0, colon));
      }
    }
  }

  if (requiredRemotes.size === 0) {
    throw new Error("Selected libraries do not have valid remote paths.");
  }

  // Ensure fresh config content
  let configContent = "";
  try {
    const { readTextFile } = await import("@tauri-apps/plugin-fs");
    configContent = await readTextFile(s.rcloneConfigPath);
    s.setRcloneConfigContent(configContent);
  } catch {
    configContent = s.rcloneConfigContent || "";
  }

  if (!configContent) {
    throw new Error("Failed to read rclone.conf content.");
  }

  const { scopedConfig, remoteMapping } = extractScopedRcloneConfig(
    configContent,
    Array.from(requiredRemotes)
  );

  const primaryRemote = Array.from(requiredRemotes)[0];
  const passId = `pass_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

  // 1. Ensure remote backup exists on the grantor's cloud remote
  const backupFolder = `${primaryRemote}:RcloneFlix`;
  try {
    await backupToRemote(backupFolder);
  } catch (err) {
    log.warn("access-pass", `Pre-pass backup failed: ${err}`);
  }

  // 2. Upload initial unclaimed token to remote
  const tokenPath = `${primaryRemote}:.rflix_passes/${passId}.json`;
  const initialToken: PassToken = {
    passId,
    label: options.label || "Shared Library",
    duration: options.duration,
    createdAt: Date.now(),
    status: "unclaimed",
    claimedBy: null,
    claimedAt: null,
    expiresAt: null,
  };

  const tokenBytes = new TextEncoder().encode(JSON.stringify(initialToken, null, 2));
  await rcloneUploadBytes(s.rcloneConfigPath, tokenPath, tokenBytes);

  // 3. Prepare payload for recipient
  const scopedSharedLibs: SharedLibraryMeta[] = targetLibs.map((lib) => ({
    id: lib.id,
    name: lib.name,
    type: lib.type,
    remotePaths: lib.remotePaths.map((rp) => rewriteRemotePath(rp, remoteMapping)),
  }));

  const payload: AccessPassPayload = {
    magic: ACCESS_PASS_MAGIC,
    version: 1,
    passId,
    label: options.label || "Shared Library",
    duration: options.duration,
    createdAt: Date.now(),
    scopedRcloneConfig: scopedConfig,
    sharedLibraries: scopedSharedLibs,
    tokenPath: `${remoteMapping[primaryRemote] || `shared_${primaryRemote}`}:.rflix_passes/${passId}.json`,
    backupPath: `${remoteMapping[primaryRemote] || `shared_${primaryRemote}`}:RcloneFlix/${BACKUP_FILE}`,
    lnurl: options.grantorLnurl,
  };

  // 4. Encrypt with standardized envelope key
  const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));
  const encryptedBytes = await encryptBytes(jsonBytes, PASS_ENVELOPE_KEY);

  // 5. Save to local disk
  const safeLabel = (options.label || "library").replace(/[^a-zA-Z0-9_-]/g, "_").toLowerCase();
  const defaultFileName = `rcloneflix_${safeLabel}_${options.duration}.rflix`;
  let chosenPath: string | null = null;

  try {
    chosenPath = await saveAccessPassFile(defaultFileName.replace(/\.rflix$/, ""));
    if (chosenPath) {
      await writeLocalFileBytes(chosenPath, encryptedBytes);
    }
  } catch (err) {
    log.warn("access-pass", `File picker save failed, triggering browser download: ${err}`);
  }

  // Fallback to web blob download if native save was not used or canceled
  if (!chosenPath) {
    try {
      const blob = new Blob([encryptedBytes as unknown as BlobPart], { type: "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = defaultFileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch {}
  }

  // 6. Record in issuedPasses
  s.addIssuedPass({
    passId,
    label: options.label || "Shared Library",
    remoteName: primaryRemote,
    duration: options.duration,
    createdAt: Date.now(),
    sharedLibraries: targetLibs.map((l) => ({ id: l.id, name: l.name, type: l.type })),
    tokenPath,
    status: "unclaimed",
  });

  return {
    passId,
    filePath: chosenPath || undefined,
    fileBytes: encryptedBytes,
  };
}

export type ImportProgressCallback = (msg: string) => void;

/**
 * 1-Click Zero-Passphrase Import:
 * Decrypts envelope, claims single-use token on cloud, merges scoped remotes,
 * ingests rich metadata from cloud backup, and mounts shared libraries.
 */
export async function importAccessPass(
  fileBytes: Uint8Array,
  onProgress?: ImportProgressCallback
): Promise<{
  passId: string;
  label: string;
  libraryCount: number;
  itemCount: number;
  expiresAt?: number;
}> {
  onProgress?.("Decrypting access pass envelope...");
  let decryptedBytes: Uint8Array;
  try {
    decryptedBytes = await decryptBytes(fileBytes, PASS_ENVELOPE_KEY);
  } catch (err) {
    throw new Error("Failed to decrypt access pass. Corrupted or invalid file.");
  }

  let payload: AccessPassPayload;
  try {
    const jsonStr = new TextDecoder().decode(decryptedBytes);
    payload = JSON.parse(jsonStr) as AccessPassPayload;
    if (payload.magic !== ACCESS_PASS_MAGIC || !payload.passId || !payload.scopedRcloneConfig) {
      throw new Error("Invalid access pass payload format.");
    }
  } catch (err) {
    throw new Error("Failed to parse access pass data.");
  }

  const s = useAppStore.getState();

  // Check if this pass was already imported on this device
  if (s.libraries.some((l) => l.passId === payload.passId)) {
    throw new Error("This access pass is already installed on this device.");
  }

  // 1. Merge scoped config into recipient's rclone.conf
  onProgress?.("Mounting scoped cloud connection...");
  const configPath = s.rcloneConfigPath || "";
  const sanitizedScopedConfig = sanitizeScopedRcloneConfig(payload.scopedRcloneConfig);
  const mergeResult = await rcloneMergeScopedConfig(configPath, sanitizedScopedConfig);
  const resolvedConfigPath = mergeResult.config_path || configPath;

  s.setRcloneConfigPath(resolvedConfigPath);
  s.setRemotes(mergeResult.remotes.map((r) => ({ name: r.name, type: r.remote_type })));

  try {
    const { readTextFile } = await import("@tauri-apps/plugin-fs");
    const content = await readTextFile(resolvedConfigPath);
    s.setRcloneConfigContent(content);
  } catch (e) {
    log.warn("access-pass", `Could not cache merged rclone.conf content: ${e}`);
  }

  // 2. Verify and Claim Single-Use Token on Remote
  onProgress?.("Verifying activation token on cloud...");
  const networkNow = await getNetworkTime();
  const myDeviceId = getDeviceId();

  let token: PassToken;
  try {
    const rawTokenBytes = await rcloneReadBytes(resolvedConfigPath, payload.tokenPath);
    token = JSON.parse(new TextDecoder().decode(rawTokenBytes)) as PassToken;
  } catch (err) {
    const errDetail = err instanceof Error ? err.message : String(err);
    log.error("access-pass", `Failed to read pass token on cloud: ${errDetail}`);
    throw new Error(`Unable to reach access pass token on cloud: ${errDetail}`);
  }

  if (token.status === "revoked") {
    // Revert merged config
    await cleanupScopedRemotes(payload.scopedRcloneConfig, resolvedConfigPath);
    throw new Error("This access pass has been revoked by the library owner.");
  }

  if (token.status === "expired" || (token.expiresAt && networkNow >= token.expiresAt)) {
    await cleanupScopedRemotes(payload.scopedRcloneConfig, resolvedConfigPath);
    throw new Error("This access pass has already expired.");
  }

  if (token.status === "claimed") {
    if (!token.claimedBy || token.claimedBy !== myDeviceId) {
      await cleanupScopedRemotes(payload.scopedRcloneConfig, resolvedConfigPath);
      throw new Error("This access pass has already been activated on another device. Passes are strictly single-use.");
    }
  }

  // Calculate strict expiration starting at first import, preserving token timestamp if re-imported
  const durationMs = durationToMs(payload.duration);
  const expiresAt = token.expiresAt ?? (durationMs ? networkNow + durationMs : undefined);

  // Claim token on remote
  onProgress?.("Binding pass to this device...");
  const claimedToken: PassToken = {
    ...token,
    status: "claimed",
    claimedBy: myDeviceId,
    claimedAt: token.claimedAt ?? networkNow,
    expiresAt: expiresAt ?? null,
  };

  await rcloneUploadBytes(
    resolvedConfigPath,
    payload.tokenPath,
    new TextEncoder().encode(JSON.stringify(claimedToken, null, 2))
  );

  // 3. Ingest Rich Metadata directly from remote backup
  onProgress?.("Ingesting library metadata and posters...");
  let ingestedCount = 0;
  try {
    const rawBackup = await rcloneReadBackup(resolvedConfigPath, payload.backupPath);
    const backupData = JSON.parse(rawBackup);

    if (backupData && backupData.mediaItems) {
      const backupItems = Object.values(backupData.mediaItems) as MediaItem[];
      const sharedLibOriginalIds = new Set(payload.sharedLibraries.map((l) => l.id));

      const matchingItems: MediaItem[] = [];
      for (const item of backupItems) {
        if (sharedLibOriginalIds.has(item.libraryId)) {
          // Adjust remote path and libraryId to match the scoped pass
          const scopedLibId = `shared_${item.libraryId}`;
          const colon = item.remotePath.indexOf(":");
          const remoteName = colon !== -1 ? item.remotePath.slice(0, colon) : "";
          const subPath = colon !== -1 ? item.remotePath.slice(colon + 1) : item.remotePath;
          const scopedRemotePath = remoteName.startsWith("shared_")
            ? item.remotePath
            : `shared_${remoteName}:${subPath}`;

          matchingItems.push({
            ...item,
            id: `shared_${item.id}`,
            libraryId: scopedLibId,
            remotePath: scopedRemotePath,
          });
        }
      }

      if (matchingItems.length > 0) {
        await persistItems(matchingItems);
        s.bulkUpsertMediaItems(matchingItems);
        ingestedCount = matchingItems.length;
      }
    }
  } catch (err) {
    log.warn("access-pass", `Could not ingest remote backup metadata: ${err}`);
  }

  // 4. Register shared libraries in store
  onProgress?.("Registering shared libraries...");
  for (const lib of payload.sharedLibraries) {
    s.addLibrary({
      id: `shared_${lib.id}`,
      name: `${lib.name} (${payload.label || "Shared"})`,
      type: lib.type,
      remotePaths: lib.remotePaths,
      isSharedPass: true,
      passId: payload.passId,
      expiresAt: expiresAt,
      isExpired: false,
      grantorLabel: payload.label,
    });
  }

  // 5. Complete setup if this is a fresh install so guest user immediately enters the app
  if (!s.setupComplete) {
    s.completeSetup();
  }

  return {
    passId: payload.passId,
    label: payload.label,
    libraryCount: payload.sharedLibraries.length,
    itemCount: ingestedCount,
    expiresAt,
  };
}

/**
 * Extracts remote section names from an INI string.
 */
function extractSectionNames(iniContent: string): string[] {
  const names: string[] = [];
  for (const line of iniContent.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      names.push(trimmed.slice(1, -1).trim());
    }
  }
  return names;
}

async function cleanupScopedRemotes(scopedConfig: string, configPath: string) {
  try {
    const remoteNames = extractSectionNames(scopedConfig);
    if (remoteNames.length > 0) {
      await rcloneRemoveScopedRemotes(configPath, remoteNames);
    }
  } catch {}
}

/**
 * Checks all active shared passes and severs access if expired.
 */
export async function checkPassExpiry(): Promise<void> {
  const s = useAppStore.getState();
  const sharedLibs = s.libraries.filter((l) => l.isSharedPass && l.expiresAt && !l.isExpired);
  if (sharedLibs.length === 0) return;

  const now = Date.now();
  for (const lib of sharedLibs) {
    if (lib.expiresAt && now >= lib.expiresAt) {
      log.warn("access-pass", `Access pass for library "${lib.name}" has expired`);
      s.markLibraryExpired(lib.passId || "");

      // Cut off any active playback
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("player_stop").catch(() => {});
      } catch {}

      // Immediately sever cloud remote access and purge media items from device
      if (lib.passId) {
        await removeSharedPass(lib.passId);
      }
    }
  }
}

/**
 * 1-Click Clean Removal:
 * Removes scoped remotes from rclone.conf, purges cached items from SQLite & store,
 * and deletes the shared library entries.
 */
export async function removeSharedPass(passId: string): Promise<void> {
  const s = useAppStore.getState();
  const targetLibs = s.libraries.filter((l) => l.passId === passId && l.isSharedPass);
  if (targetLibs.length === 0) return;

  // 1. Gather all scoped remotes to remove
  const remotesToRemove = new Set<string>();
  for (const lib of targetLibs) {
    for (const rp of lib.remotePaths) {
      const colon = rp.indexOf(":");
      if (colon !== -1) {
        const remote = rp.slice(0, colon);
        if (remote.startsWith("shared_")) {
          remotesToRemove.add(remote);
        }
      }
    }
  }

  // 2. Remove remotes from rclone config
  if (remotesToRemove.size > 0 && s.rcloneConfigPath) {
    try {
      const updated = await rcloneRemoveScopedRemotes(
        s.rcloneConfigPath,
        Array.from(remotesToRemove)
      );
      s.setRemotes(updated.map((r) => ({ name: r.name, type: r.remote_type })));
    } catch (err) {
      log.error("access-pass", `Failed to remove scoped remotes: ${err}`);
    }
  }

  // 3. Purge items from SQLite & Store
  for (const lib of targetLibs) {
    try {
      await clearLibrary(lib.id);
    } catch {}
    s.clearLibraryItems(lib.id);
    s.removeLibrary(lib.id);
  }
}

/**
 * Grantor revocation of an issued pass. Updates token file on remote to "revoked".
 */
export async function revokeIssuedPass(passId: string): Promise<void> {
  const s = useAppStore.getState();
  const pass = s.issuedPasses?.find((p) => p.passId === passId);
  if (!pass) return;

  try {
    const rawTokenBytes = await rcloneReadBytes(s.rcloneConfigPath, pass.tokenPath);
    const token = JSON.parse(new TextDecoder().decode(rawTokenBytes)) as PassToken;
    const revokedToken: PassToken = {
      ...token,
      status: "revoked",
    };
    await rcloneUploadBytes(
      s.rcloneConfigPath,
      pass.tokenPath,
      new TextEncoder().encode(JSON.stringify(revokedToken, null, 2))
    );
  } catch (err) {
    log.error("access-pass", `Failed to revoke remote token file: ${err}`);
  }

  s.updateIssuedPass(passId, { status: "revoked" });
}

/**
 * Synchronizes the status of all issued passes on grantor's device by reading the single-use
 * token JSON from the cloud remote (.rflix_passes/<id>.json).
 * Updates grantor store to 'claimed', 'expired', or 'revoked'.
 */
export async function syncIssuedPasses(): Promise<void> {
  const s = useAppStore.getState();
  if (!s.issuedPasses || s.issuedPasses.length === 0 || !s.rcloneConfigPath) return;

  const now = Date.now();
  for (const pass of s.issuedPasses) {
    if (pass.status === "revoked") continue;

    try {
      const rawTokenBytes = await rcloneReadBytes(s.rcloneConfigPath, pass.tokenPath);
      const token = JSON.parse(new TextDecoder().decode(rawTokenBytes)) as PassToken;
      if (token && token.status) {
        let newStatus = token.status;
        if (token.status === "claimed" && token.expiresAt && now >= token.expiresAt) {
          newStatus = "expired";
        }
        if (newStatus !== pass.status) {
          log.info(
            "access-pass",
            `Syncing pass "${pass.label}" (${pass.passId}) status: ${pass.status} -> ${newStatus}`
          );
          s.updateIssuedPass(pass.passId, {
            status: newStatus,
          });
        }
      }
    } catch (err) {
      log.warn("access-pass", `Failed to sync token status for pass ${pass.passId}: ${err}`);
    }
  }
}
