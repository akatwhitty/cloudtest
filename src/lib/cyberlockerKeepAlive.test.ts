import { describe, it, expect, vi, beforeEach } from "vitest";
import { resolveKeepAliveEmbedUrl, getKeepAliveMetrics } from "./cyberlockerKeepAlive";
import { useAppStore } from "../store/appStore";

describe("cyberlockerKeepAlive", () => {
  beforeEach(() => {
    useAppStore.setState({
      mediaItems: {},
      keepAliveConfig: {
        enabled: true,
        checkIntervalHours: 12,
        maxDaysBeforeExpiry: 25,
        maxBatchSize: 5,
        visitDwellMs: 12000,
        totalKeptAlive: 0,
      },
    });
  });

  describe("resolveKeepAliveEmbedUrl", () => {
    it("returns shareUrl if available and cyberlocker domain", () => {
      const url = resolveKeepAliveEmbedUrl({
        remoteName: "streamtape",
        remotePath: "streamtape:TV/Show.mp4",
        shareUrl: "https://streamtape.com/e/abc123xyz",
      });
      expect(url).toBe("https://streamtape.com/e/abc123xyz");
    });

    it("constructs DoodStream embed URL from doodstream:fileCode remotePath", () => {
      const url = resolveKeepAliveEmbedUrl({
        remoteName: "doodstream",
        remotePath: "doodstream:deadbeef123",
      });
      expect(url).toBe("https://dood.to/e/deadbeef123");
    });

    it("constructs Streamtape embed URL from alphanumeric ID in filename", () => {
      const url = resolveKeepAliveEmbedUrl({
        remoteName: "streamtape",
        remotePath: "streamtape:TV/abc123xyz89.mp4",
      });
      expect(url).toBe("https://streamtape.com/e/abc123xyz89");
    });

    it("returns null for non-cyberlocker remotes", () => {
      const url = resolveKeepAliveEmbedUrl({
        remoteName: "gdrive",
        remotePath: "gdrive:Movies/Movie.mp4",
      });
      expect(url).toBeNull();
    });
  });

  describe("getKeepAliveMetrics", () => {
    it("correctly identifies cyberlocker items and calculates nearing expiry count", () => {
      const now = Date.now();
      const twentySixDaysAgo = now - 26 * 24 * 60 * 60 * 1000;
      const fiveDaysAgo = now - 5 * 24 * 60 * 60 * 1000;

      useAppStore.setState({
        mediaItems: {
          item1: {
            id: "item1",
            title: "Old Show",
            libraryId: "lib1",
            libraryType: "tv",
            remotePath: "streamtape:TV/show.mp4",
            filename: "show.mp4",
            addedAt: twentySixDaysAgo,
            lastScannedAt: now,
            versions: [
              {
                id: "v1",
                remoteName: "streamtape",
                remotePath: "streamtape:TV/show.mp4",
                libraryId: "lib1",
                isLocal: false,
                priority: 2,
                sourceType: "streamtape",
                addedAt: twentySixDaysAgo,
                lastKeepAliveAt: twentySixDaysAgo,
                shareUrl: "https://streamtape.com/e/123",
              },
            ],
          },
          item2: {
            id: "item2",
            title: "Fresh Movie",
            libraryId: "lib1",
            libraryType: "movies",
            remotePath: "doodstream:fresh123",
            filename: "movie.mp4",
            addedAt: fiveDaysAgo,
            lastScannedAt: now,
            versions: [
              {
                id: "v2",
                remoteName: "doodstream",
                remotePath: "doodstream:fresh123",
                libraryId: "lib1",
                isLocal: false,
                priority: 3,
                sourceType: "doodstream",
                addedAt: fiveDaysAgo,
                lastKeepAliveAt: fiveDaysAgo,
                shareUrl: "https://dood.to/e/fresh123",
              },
            ],
          },
        },
      });

      const metrics = getKeepAliveMetrics();
      expect(metrics.totalCyberlockerItems).toBe(2);
      expect(metrics.nearingExpiryCount).toBe(1); // Only item1 is >= 25 days
    });
  });
});
