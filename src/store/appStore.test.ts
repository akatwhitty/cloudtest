import { describe, it, expect } from "vitest";
import {
  selectAudiobooks,
  selectTvShows,
  selectMusicArtists,
  selectInProgress,
  type MediaItem,
  type WatchProgress,
} from "./appStore";

function item(over: Partial<MediaItem> & Pick<MediaItem, "id">): MediaItem {
  return {
    libraryId: "lib1",
    libraryType: "movies",
    remotePath: `gdrive:/x/${over.id}.mkv`,
    filename: `${over.id}.mkv`,
    title: over.id,
    addedAt: 0,
    lastScannedAt: 0,
    ...over,
  } as MediaItem;
}

function asMap(items: MediaItem[]): Record<string, MediaItem> {
  return Object.fromEntries(items.map((i) => [i.id, i]));
}

describe("selectAudiobooks", () => {
  it("groups tracks sharing an album into one book", () => {
    const items = asMap([
      item({ id: "t1", libraryType: "audiobooks", album: "Mistborn", filename: "01.m4b" }),
      item({ id: "t2", libraryType: "audiobooks", album: "Mistborn", filename: "02.m4b" }),
      item({ id: "t3", libraryType: "audiobooks", album: "Dune", filename: "01.m4b" }),
    ]);
    const groups = selectAudiobooks(items, "lib1");
    expect(groups).toHaveLength(2);
    expect(groups.find((g) => g.title === "Mistborn")!.tracks).toHaveLength(2);
  });

  it("falls back to the title when no album is present", () => {
    // Flat one-file-per-book libraries have album === undefined; they must not
    // all collapse into a single group.
    const items = asMap([
      item({ id: "b1", libraryType: "audiobooks", title: "The Guardians", album: undefined }),
      item({ id: "b2", libraryType: "audiobooks", title: "Democracy Awakening", album: undefined }),
    ]);
    const groups = selectAudiobooks(items, "lib1");
    expect(groups).toHaveLength(2);
    expect(groups.every((g) => g.tracks.length === 1)).toBe(true);
  });

  it("orders tracks numerically, not lexically", () => {
    const items = asMap([
      item({ id: "t10", libraryType: "audiobooks", album: "Book", filename: "10.m4b" }),
      item({ id: "t2", libraryType: "audiobooks", album: "Book", filename: "2.m4b" }),
    ]);
    const [group] = selectAudiobooks(items, "lib1");
    expect(group.tracks.map((t) => t.filename)).toEqual(["2.m4b", "10.m4b"]);
  });
});

describe("selectTvShows", () => {
  it("nests episodes under shows and seasons", () => {
    const items = asMap([
      item({ id: "e1", libraryType: "tv", showId: "100", showTitle: "Severance", season: 1, episode: 2 }),
      item({ id: "e2", libraryType: "tv", showId: "100", showTitle: "Severance", season: 1, episode: 1 }),
      item({ id: "e3", libraryType: "tv", showId: "100", showTitle: "Severance", season: 2, episode: 1 }),
    ]);
    const [show] = selectTvShows(items, "lib1");
    expect(show.title).toBe("Severance");
    expect(show.episodeCount).toBe(3);
    expect(Object.keys(show.seasons)).toHaveLength(2);
    expect(show.seasons[1].episodes.map((e) => e.episode)).toEqual([1, 2]);
  });

  it("keeps unmatched shows separate by title", () => {
    const items = asMap([
      item({ id: "a", libraryType: "tv", showTitle: "Show A", season: 1, episode: 1 }),
      item({ id: "b", libraryType: "tv", showTitle: "Show B", season: 1, episode: 1 }),
    ]);
    expect(selectTvShows(items, "lib1")).toHaveLength(2);
  });
});

describe("selectMusicArtists", () => {
  it("nests albums and tracks under artists", () => {
    const items = asMap([
      item({ id: "s1", libraryType: "music", artist: "Boards", album: "Music Has", trackNumber: 2 }),
      item({ id: "s2", libraryType: "music", artist: "Boards", album: "Music Has", trackNumber: 1 }),
      item({ id: "s3", libraryType: "music", artist: "Boards", album: "Geogaddi", trackNumber: 1 }),
    ]);
    const [artist] = selectMusicArtists(items, "lib1");
    expect(artist.name).toBe("Boards");
    expect(artist.albumCount).toBe(2);
    expect(artist.trackCount).toBe(3);
    expect(artist.albums["Music Has"].tracks.map((t) => t.trackNumber)).toEqual([1, 2]);
  });
});

describe("selectInProgress", () => {
  const progress = (over: Partial<WatchProgress> & Pick<WatchProgress, "itemId">): WatchProgress => ({
    position: 100,
    duration: 1000,
    completed: false,
    lastWatchedAt: 1,
    ...over,
  });

  it("excludes completed and barely-started items", () => {
    const items = asMap([item({ id: "a" }), item({ id: "b" }), item({ id: "c" })]);
    const p = {
      a: progress({ itemId: "a" }),
      b: progress({ itemId: "b", completed: true }),
      c: progress({ itemId: "c", position: 5 }),
    };
    expect(selectInProgress(items, p).map((i) => i.id)).toEqual(["a"]);
  });

  it("ignores progress rows whose media item is gone", () => {
    const items = asMap([item({ id: "a" })]);
    const p = { a: progress({ itemId: "a" }), ghost: progress({ itemId: "ghost" }) };
    expect(selectInProgress(items, p)).toHaveLength(1);
  });
});
