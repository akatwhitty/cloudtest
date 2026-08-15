import { describe, it, expect } from "vitest";
import { extractMusicInfo } from "./scanner";

const ROOTS = ["odrivecrypt:/Music"];

function parse(path: string) {
  const filename = path.split("/").pop()!;
  return extractMusicInfo(path, filename, ROOTS);
}

describe("extractMusicInfo", () => {
  it("reads artist and album from Artist/Album/Track", () => {
    const r = parse("odrivecrypt:/Music/Prodigy/H_N_I_C_/Trials_of_Love.mp3");
    expect(r.artist).toBe("Prodigy");
    expect(r.album).toBe("H_N_I_C_");
    expect(r.title).toBe("Trials of Love");
  });

  it("uses the deepest folder as the album when nested further", () => {
    const r = parse(
      "odrivecrypt:/Music/D'Angelo/D'Angelo and The Vanguard/Black Messiah (2014)/12 - Another Life.mp3"
    );
    expect(r.artist).toBe("D'Angelo");
    expect(r.album).toBe("Black Messiah");
    expect(r.year).toBe(2014);
    expect(r.trackNumber).toBe(12);
    expect(r.title).toBe("Another Life");
  });

  it("splits a single 'Artist - Album (Year)' folder", () => {
    const r = parse("odrivecrypt:/Music/Gunna - Essentials (2021)/01 - Solid (feat. Drake).mp3");
    expect(r.artist).toBe("Gunna");
    expect(r.album).toBe("Essentials");
    expect(r.year).toBe(2021);
    expect(r.trackNumber).toBe(1);
    expect(r.title).toBe("Solid (feat. Drake)");
  });

  it("skips generic container folders", () => {
    const r = parse("odrivecrypt:/Music/Album/Emily King/The Switch (Deluxe Edition)/03 Sleepwalker.m4a");
    expect(r.artist).toBe("Emily King");
    expect(r.album).toBe("The Switch (Deluxe Edition)");
    expect(r.trackNumber).toBe(3);
    expect(r.title).toBe("Sleepwalker");
  });

  it("strips catalogue ids and repeated artist prefixes", () => {
    const r = parse(
      "odrivecrypt:/Music/Jill Scott/Who Is Jill Scott [36042574] [2000]/19 - Jill Scott - Love Rain.m4a"
    );
    expect(r.artist).toBe("Jill Scott");
    expect(r.album).toBe("Who Is Jill Scott");
    expect(r.year).toBe(2000);
    expect(r.title).toBe("Love Rain");
  });

  it("drops explicit tags from the title", () => {
    const r = parse(
      "odrivecrypt:/Music/That Mexican OT/Texas Technician/12 - Twisting Fingers [Explicit].m4a"
    );
    expect(r.title).toBe("Twisting Fingers");
  });

  it("survives a track sitting directly in the library root", () => {
    const r = parse("odrivecrypt:/Music/loose-track.mp3");
    expect(r.artist).toBeUndefined();
    expect(r.title).toBe("loose-track");
  });

  it("does not mistake a leading year for a track number", () => {
    const r = parse("odrivecrypt:/Music/Artist/Album/Song About 1999.mp3");
    expect(r.trackNumber).toBeUndefined();
    expect(r.title).toBe("Song About 1999");
  });
});
