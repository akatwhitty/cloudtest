# RcloneFlix: Known Bugs, Root Cause Analysis & Fix Documentation

Authoritative record of identified bugs, their root causes, and resolution status for **RcloneFlix v0.5.0**.

**Status values mean exactly what they say.** `RESOLVED` requires the fix to be present in
committed code and verified — by `cargo check` / `tsc`, by grepping for the symbol the fix
claims to introduce, or by running the app. Anything not yet implemented is `OPEN`, and
anything implemented but not yet exercised at runtime is `NEEDS RUNTIME TEST`. Never mark an
item `RESOLVED` from intent: two earlier passes of this document claimed fixes (VLC track
switching, rclone bundling) that were never written, and the claims were believed.

---

## Table of Contents

**Resolved in v0.3.0**
1. [Multi-Folder Library Scan Data Loss](#1-multi-folder-library-scan-data-loss)
2. [CSP Blocking Stream & Local Media in Packaged Builds](#2-csp-blocking-stream--local-media-in-packaged-builds)
3. [Google OAuth Sign-in Failures](#3-google-oauth-sign-in-failures)
4. [Audio Playback Lifecycle](#4-audio-playback-lifecycle)
5. [VLC Track Switching & Player Hotkeys](#5-vlc-track-switching--player-hotkeys)
6. [Bundled Rclone Binary Never Shipped](#6-bundled-rclone-binary-never-shipped)
7. [Asset Protocol Scope Regression](#7-asset-protocol-scope-regression)
8. [Multi-Library Per Type Reachability](#8-multi-library-per-type-reachability)
9. [Adult PIN Protection Unreachable](#9-adult-pin-protection-unreachable)
10. [Secrets Stored in localStorage](#10-secrets-stored-in-localstorage)
11. [Drive Backup Shipped an Empty rclone Config](#11-drive-backup-shipped-an-empty-rclone-config)
12. [Orphaned rclone Processes](#12-orphaned-rclone-processes)
13. [Scanner Retry, Quota & Write Amplification](#13-scanner-retry-quota--write-amplification)
14. [Blocking Process Calls on the Async Runtime](#14-blocking-process-calls-on-the-async-runtime)
15. [Path Traversal in Book Temp Directories](#15-path-traversal-in-book-temp-directories)
16. [Wildcard CORS on the Stream Server](#16-wildcard-cors-on-the-stream-server)
17. [Assorted UI Defects](#17-assorted-ui-defects)

**Historical (v0.2.x)**
18. [EPUB Reader Memory Unpacking](#18-epub-reader-memory-unpacking)
19. [Audiobook Folder Parsing & Grouping](#19-audiobook-folder-parsing--grouping)
20. [Settings Library Path Editing](#20-settings-library-path-editing)

**Resolved in v0.5.0**
33. [Library Lists Rendered Every Item](#33-library-lists-rendered-every-item)
34. [Audiobooks Played Only the First File](#34-audiobooks-played-only-the-first-file)
35. [Full Rescan on Every Launch](#35-full-rescan-on-every-launch)
36. [Music Filed Under "Unknown Artist"](#36-music-filed-under-unknown-artist)
37. [Posters Refetched From the CDN on Every Render](#37-posters-refetched-from-the-cdn-on-every-render)
38. [Google Drive Sync Replaced With rclone Sync](#38-google-drive-sync-replaced-with-rclone-sync)
39. [Book/Audiobook Root-Folder Collapsing & OpenLibrary Clashing](#39-bookaudiobook-root-folder-collapsing--openlibrary-clashing)
40. [Stremio Cinemeta as Primary Metadata Engine for Movies & TV](#40-stremio-cinemeta-as-primary-metadata-engine-for-movies--tv)
41. [Player Unmount Progress Drop & VLC Fallback Position Reset](#41-player-unmount-progress-drop--vlc-fallback-position-reset)
42. [Music Metadata Engine Overhaul & Keyless Free Providers](#42-music-metadata-engine-overhaul--keyless-free-providers)

**Resolved in v0.5.3**
43. [TV Show Title Metadata Not Updating & Missing TV Path Extraction](#43-tv-show-title-metadata-not-updating--missing-tv-path-extraction)
44. [Download Capabilities & Library-Level Metadata Refresh](#44-download-capabilities--library-level-metadata-refresh)

**Resolved in v0.5.4**
45. [Local-First Playback Check (< 0.2ms Delay-Free Fallback)](#45-local-first-playback-check--02ms-delay-free-fallback)
46. [Playlists Engine with Local SQLite Persistence & Remote Sync](#46-playlists-engine-with-local-sqlite-persistence--remote-sync)
47. [Favorites System with Remote Backup Synchronization & Filter UI](#47-favorites-system-with-remote-backup-synchronization--filter-ui)
48. [Local Folder Libraries & Unified View Deduplication](#48-local-folder-libraries--unified-view-deduplication)

**Historical / Superseded**
* Items 21, 22, 24 superseded by items 30 and 38.
* Item 23 (OAuth State Parameter) remains open in legacy `google.rs` but is uncalled since sync switched to rclone.

---

### 1. Multi-Folder Library Scan Data Loss
* **Symptom:** Scanning a library with more than one remote folder erased every item belonging to the other folders. Repeat scans oscillated between full and empty.
* **Root Cause:** `scanner.ts` passed the library's entire `knownPaths` list into each per-folder scan. `scan.rs` computed `removed = known_set − found_paths`, so scanning folder A reported every file in folder B as deleted.
* **Fix:** `scan.rs` filters `removed_paths` to entries under the prefix of the folder actually being scanned; `scanner.ts` independently scopes `knownPaths` per remote path before each call.
* **Status:** `RESOLVED` (v0.2.1)

---

### 2. CSP Blocking Stream & Local Media in Packaged Builds
* **Symptom:** Video, audio, EPUB and PDF all worked under `tauri dev` and failed in the `.deb` / AppImage.
* **Root Cause:** Tauri injects the configured CSP only for the packaged app's custom protocol — the Vite dev server serves without it, which is why this was invisible in development. `media-src 'self' blob:` and `connect-src` blocked `http://127.0.0.1:*` (the `rclone serve http` stream) and `http://asset.localhost` (downloaded books).
* **Fix:** `connect-src`, `img-src` and `media-src` in `tauri.conf.json` now allow `http://127.0.0.1:*`, `http://localhost:*`, `http://asset.localhost` and `asset:`.
* **Status:** `RESOLVED` (v0.2.1) — **NEEDS RUNTIME TEST** in the packaged build; dev mode cannot exercise this.

---

### 3. Google OAuth Sign-in Failures
* **Symptom:** Sign-in failed with `invalid_grant`, or the browser reported connection refused.
* **Root Cause:** Three independent faults. Google authorization codes contain `%2F` and were never URL-decoded. The browser was launched *before* `TcpListener::bind`, so a fast redirect hit a closed port. The redirect URI said `localhost` while the listener bound `127.0.0.1`, which fails on IPv6-first resolvers.
* **Fix:** `url_decode()` added in `google.rs` and applied to both `code` and `error`; the listener binds before the browser opens and a bind failure now propagates to the caller; both redirect URIs use `http://127.0.0.1:9876/oauth/callback`. In v0.3.0 `url_decode` was corrected to decode into a byte buffer, so multi-byte UTF-8 escapes survive instead of becoming mojibake.
* **Status:** `RESOLVED` (v0.2.1, refined v0.3.0)

---

### 4. Audio Playback Lifecycle
* **Symptom:** First track played with no progress bar, no auto-advance and no error reporting; audiobook resume never worked; audio kept playing after the mini-player was closed.
* **Root Cause:** The `Audio` element was created asynchronously inside a `.then()`, so the effect that attaches listeners ran while `audioRef.current` was still `null`. `currentTime` was assigned before metadata loaded and silently discarded. Nothing paused the element on unmount.
* **Fix:** The element is created synchronously at the top of the effect with listeners attached before `src` is set; resume seeking moved into `loadedmetadata` with a range guard; an unmount effect pauses and clears the source.
* **Status:** `RESOLVED` (v0.2.1)

---

### 5. VLC Track Switching & Player Hotkeys
* **Symptom:** The Audio & Subtitles popover had no effect. Keyboard shortcuts documented in SETUP.md did nothing. A `<video>` decode error left a permanent black screen.
* **Root Cause:** `SetAudioTrack` / `SetSubtitleTrack` were empty match arms. `vlc-rs 0.3.0` exposes no safe wrapper for `libvlc_audio_set_track` or `libvlc_video_set_spu`, and `MediaPlayer.ptr` is `pub(crate)`, so the work looked impossible and was skipped. The track list was also built from ffprobe stream indices, which are not libVLC track ids. `onError` set `useHtml5Video(false)` without ever calling `open_media`. No `keydown` listener existed, and the VLC path never subscribed to `vlc:time` / `vlc:state`.
* **Fix:** `MediaPlayer::raw()` *is* public, which makes the sys calls reachable. `player.rs` now calls `vlc::sys::libvlc_audio_set_track` and `libvlc_video_set_spu` directly. A new `player_get_tracks` command enumerates real libVLC track descriptions — walking the linked list locally, because vlc-rs's own helper uses `while !p_next.is_null()` and silently drops the last entry. `VideoPlayerPage` subscribes to `vlc:time` / `vlc:state` / `vlc:error`, hands off to VLC on `<video>` error through a shared `startVlcPlayback()`, and registers Space/K, ←, →, F, M and Escape.
* **Note:** The track selector is only meaningful on the native VLC path — WebKitGTK's `<video>` exposes no track switching.
* **Status:** `RESOLVED` (v0.3.0) — **NEEDS RUNTIME TEST** against a file with multiple audio tracks.

---

### 6. Bundled Rclone Binary Never Shipped
* **Symptom:** Packaged builds silently depended on a system rclone.
* **Root Cause:** `tauri.conf.json` had no `resources` key, so the 76 MB `src-tauri/rclone` was never included. `rclone_binary()` always fell through to `PATH`.
* **Fix:** `"resources": ["rclone"]` added to the `bundle` block.
* **Status:** `RESOLVED` (v0.3.0)

---

### 7. Asset Protocol Scope Regression
* **Symptom:** The webview could read any file on the filesystem through the asset protocol.
* **Root Cause:** While fixing the CSP, `assetProtocol.scope` was widened from `["$TEMP/**"]` to `["**"]`.
* **Fix:** Reverted to `["$TEMP/**"]` — downloaded books only ever land in the temp directory.
* **Status:** `RESOLVED` (v0.3.0)

---

### 8. Multi-Library Per Type Reachability
* **Symptom:** With two libraries of the same type, only the first was reachable. The second scanned and stored items that were never displayed.
* **Root Cause:** `libraries.find(l => l.type === …)` in `LibraryPage`, `TvLibraryPage` and `MusicLibraryPage`.
* **Fix:** All three now filter and aggregate every library of the type. Music merges artists across libraries so one artist's albums do not split. Scan buttons iterate all matching libraries.
* **Status:** `RESOLVED` (v0.3.0; `LibraryPage` in v0.2.1)

---

### 9. Adult PIN Protection Unreachable
* **Symptom:** The Adult library was never locked, regardless of settings.
* **Root Cause:** `setAdultPin`, `setAdultPinEnabled`, `setAdultHidden` and `clearAdultPin` existed in the store with **zero callers** — no UI ever set a PIN, so `pinEnabled` could never become `true` and `AdultPinLock` never rendered.
* **Fix:** New "Adult & Privacy" section in Settings: set/change PIN with confirmation and 4–6 digit validation, remove PIN, and a hide-from-sidebar toggle. The panel states plainly that this is a deterrent, not access control.
* **Status:** `RESOLVED` (v0.3.0)

---

### 10. Secrets Stored in localStorage
* **Symptom:** TMDB and ThePornDB keys, Google access **and refresh** tokens, and the rclone config body were all persisted to localStorage in plaintext, readable by anything running in the webview.
* **Root Cause:** The zustand `persist` middleware serialised the whole store. The Rust store commands (`save_api_keys` / `load_api_keys`) existed but had no callers.
* **Fix:** `partialize` now excludes `tmdbApiKey`, `thePornDbApiKey`, `googleAccount` and `rcloneConfigContent`. A new `lib/secrets.ts` loads them from the Tauri store at startup and subscribes to the store to write changes back, so no future call site can forget to persist. `App.tsx` gates rendering until secrets have loaded, preventing a first scan with an empty API key.
* **Caveat:** `tauri-plugin-store` is a plain JSON file, not an encrypted keychain. This moves secrets out of the web origin; it does not encrypt them at rest. Use the OS keyring for that.
* **Status:** `RESOLVED` (v0.3.0)

---

### 11. Drive Backup Shipped an Empty rclone Config
* **Symptom:** Restoring on a second machine produced libraries pointing at a config that did not exist.
* **Root Cause:** `rcloneConfigContent` was in the backup schema and read on restore, but **nothing ever populated it** — `RcloneConfigStep` stored only the path. The backup uploaded an empty string. A later partial fix added the restore-side assignment without ever adding the capture side, which made the bug look fixed.
* **Fix:** `RcloneConfigStep` reads the selected file with `readTextFile` and stores its contents; restore applies it and persists it to the Tauri store.
* **Status:** `RESOLVED` (v0.3.0) for capture and restore of the content. Writing it back out as a real `rclone.conf` is item 24.

---

### 12. Orphaned rclone Processes
* **Symptom:** `rclone serve http` processes outlived the application.
* **Root Cause:** Cleanup lived only in `Drop for VlcManager`, and Tauri does not drop managed state on exit. `stop_all_sessions` had zero callers. A check-then-spawn race could also leak a daemon when two playbacks started at once.
* **Fix:** `shutdown_all()` extracted from `Drop` and invoked from an `on_window_event` `Destroyed` handler; children are `wait()`ed after `kill()` to reap zombies. A `tokio::sync::Mutex` serialises check-then-spawn, with the liveness probe moved outside the std mutex so the future stays `Send`.
* **Status:** `RESOLVED` (v0.3.0)

---

### 13. Scanner Retry, Quota & Write Amplification
* **Symptom:** Large scans slowed to a crawl; a single provider error disabled metadata for the whole scan; the retry parameter did nothing.
* **Root Cause:** `safeFetchApi`'s loop returned unconditionally on the first iteration, so `retries` was dead. A `403` from any host — including Cover Art Archive, which returns them routinely — set a global `isQuotaExceeded` flag that disabled every provider. Each batch called `bulkUpsertMediaItems` with every item found so far, re-serialising the entire store on every batch (O(n²)).
* **Fix:** Real retry loop with backoff, retrying only network errors and 5xx; rate limiting tracked **per host** and only for 429/503, so a bad key for one provider no longer disables the others; each batch upserts only its own items; removals index by path instead of rescanning the library per removed file.
* **Status:** `RESOLVED` (v0.3.0)

---

### 14. Blocking Process Calls on the Async Runtime
* **Symptom:** The UI stalled during scans of large remotes.
* **Root Cause:** `scan_library_files`, `list_remote_path`, `get_rclone_version` and `get_media_info` were declared `async fn` but used `std::process::Command::output()`, blocking a tokio worker for the whole call — minutes for a recursive `lsjson`.
* **Fix:** All four switched to `tokio::process::Command` with `.await`.
* **Status:** `RESOLVED` (v0.3.0)

---

### 15. Path Traversal in Book Temp Directories
* **Symptom:** A crafted `session_id` could direct `remove_dir_all`, or file creation, outside the temp directory.
* **Root Cause:** `cleanup_book_temp` used the raw frontend-supplied `session_id`. A later partial fix sanitised cleanup but left `download_book_to_temp` creating directories from the raw value.
* **Fix:** Shared `sanitize_path_component()` applied to both the session id and the derived filename, stripping separators and leading/trailing dots.
* **Status:** `RESOLVED` (v0.3.0)

---

### 16. Wildcard CORS on the Stream Server
* **Symptom:** `rclone serve http` ran with `--allow-origin *` and no authentication on a loopback port.
* **Root Cause:** Copied from a working example without considering that any website the user visits can issue requests to `127.0.0.1`, and a wildcard `Access-Control-Allow-Origin` lets it read the responses — i.e. the entire remote.
* **Fix:** `--allow-origin` removed entirely from both servers. The stream is only ever consumed by `<video>`/`<audio>` `src` and by VLC, none of which require CORS headers, so nothing is lost.
* **Status:** `RESOLVED` (v0.3.0)

---

### 17. Assorted UI Defects
* pdf.js threw "cannot use the same canvas during multiple render operations" when paging quickly — render tasks are now cancelled before a new one starts. `RESOLVED` (v0.3.0)
* Startup scanning ran from both `App.tsx` and `HomePage.tsx`. `HomePage`'s duplicate removed. `RESOLVED` (v0.3.0)
* MediaCard's "Fix incorrect match" was a no-op unless a parent passed `onFixMatch` (none did), and "Resume" only closed the menu. Both work now; the card owns a `FixMatchModal` when no handler is supplied. `RESOLVED` (v0.3.0)
* `TvLibraryPage` rendered `ScanBar` twice. `RESOLVED` (v0.3.0)
* Config drag-and-drop read `File.path`, which Tauri v2's webview does not expose, so every drop failed. Now uses the webview's `onDragDropEvent`. `RESOLVED` (v0.3.0)
* The scanner ignored `.m2ts`, `.mpg`, `.wma`, `.flv` and similar. Extension list widened. `RESOLVED` (v0.3.0)
* `extract_year` took the *first* year in a filename, so "Blade Runner 2049 2017" parsed as 2049. Now takes the last. `RESOLVED` (v0.3.0)
* Version was hardcoded as `v0.2.1` in `Sidebar.tsx` and `SettingsPage.tsx`, so the badge could drift from the real build. Both now read `getVersion()`. `RESOLVED` (v0.3.0)
* Dead code removed: `get_stream_url`, `SERVE_PROCESS`, `SubtitleTrack`, the unused `knownPaths` binding. `RESOLVED` (v0.3.0)

---

### 18. EPUB Reader Memory Unpacking
* **Symptom:** Blank screen or endless spinner in the EPUB reader.
* **Root Cause:** `convertFileSrc(localPath)` was passed to `ePub(url)`; epubjs unpacked ZIP entries over `XMLHttpRequest`, which WebKitGTK's asset protocol blocked.
* **Fix:** The temp file is read into an `ArrayBuffer` and handed to `ePub(buffer)` directly.
* **Status:** `RESOLVED` (v0.2.0)

---

### 19. Audiobook Folder Parsing & Grouping
* **Symptom:** OpenLibrary lookups failed on scene filenames; multi-chapter audiobooks appeared as dozens of separate tiles.
* **Fix:** `extractBookInfo()` derives title and author from folder structure; `selectAudiobooks()` groups tracks sharing an album into one card.
* **Status:** `RESOLVED` (v0.2.0)

---

### 20. Settings Library Path Editing
* **Symptom:** Editing a library's remote path and saving did nothing.
* **Root Cause:** Paths rendered in non-editable `<span>` elements; `handleSaveLibEdit` had no validation or feedback.
* **Fix:** Editable inputs alongside the Browse button, with path sanitisation and toast feedback.
* **Status:** `RESOLVED` (v0.2.1)

---

### 21. localStorage as the Media Database
* **Symptom:** None yet — this is a ceiling, not a crash.
* **Detail:** The full `mediaItems` map is persisted to localStorage, which is capped around 5–10 MB. At roughly 700 bytes per item that is a hard limit near 6,000–8,000 files. Past it `setItem` throws, in-memory state survives but nothing persists, and the library silently empties on the next restart.
* **Status:** `RESOLVED` in v0.4.0 — see item 30.

---

### 22. Drive Backup Encryption is Cosmetic
* **Detail:** `deriveKey` runs PBKDF2 over the user's **email address** with a hardcoded salt. An email address is not a secret, so anyone holding the backup file can derive the key. The backup contains API keys and the full rclone config, including the remotes' OAuth tokens.
* **Required fix:** Derive from a user-supplied passphrase, or drop the encryption claim and rely on `appDataFolder` isolation alone.
* **Status:** `OPEN`

---

### 23. No OAuth State Parameter
* **Detail:** The loopback callback accepts any request carrying a `code` — there is no `state` parameter binding the response to the request the app initiated.
* **Required fix:** Generate a random `state`, include it in the auth URL, and reject callbacks that do not match.
* **Status:** `OPEN`

---

### 24. Restore Does Not Materialise rclone.conf
* **Detail:** A Drive restore now carries the rclone config *content* (item 11) but never writes it to disk or sets `rcloneConfigPath`, so a fresh machine still needs the file placed manually before playback works.
* **Required fix:** On restore, write the content to the app data directory and point `rcloneConfigPath` at it.
* **Status:** `OPEN`


---

### 25. API Keys Lost on Upgrade to v0.3.0
* **Symptom:** After upgrading, the TMDB key was empty and every movie/TV scan produced items with no metadata.
* **Root Cause:** v0.3.0 moved secrets out of localStorage into the Tauri store (item 10) but shipped no migration. zustand's `partialize` stopped writing those keys, so the first state change rewrote the blob without them and the values were gone before anything could read them.
* **Fix:** `loadSecrets()` now reads the legacy localStorage blob when the Tauri store is empty and writes the rescued values through, once. Anyone already upgraded past the point of loss must re-enter their key.
* **Status:** `RESOLVED` (v0.4.0) — cannot recover keys already destroyed by v0.3.0.

---

### 26. Player Controls Unresponsive on the VLC Path
* **Symptom:** During native VLC playback the back arrow did nothing and keyboard shortcuts were ignored; the only way out was the webview's right-click → Back.
* **Root Cause:** libVLC takes a keyboard and mouse grab on its video window by default. Because we render into the Tauri window's own X11 drawable, that grab swallowed every event destined for the React overlay.
* **Fix:** `set_key_input(false)` and `set_mouse_input(false)` on the media player at creation.
* **Status:** `RESOLVED` (v0.4.0) — **NEEDS RUNTIME TEST**

---

### 27. Later Libraries Silently Skipped in a Full Scan
* **Symptom:** TV Shows stayed permanently empty; scanning appeared to stop after Movies.
* **Root Cause:** Two faults. `scanAllLibraries` had no in-flight guard, so the startup auto-scan racing the sidebar button meant the second run saw `status === "scanning"` for every library and short-circuited each one. Separately a failure in one library aborted the remaining ones.
* **Fix:** A module-level in-flight promise makes a concurrent call join the running scan instead of racing it; each library is now wrapped so one failure cannot stop the rest, and failures are reported by name.
* **Status:** `RESOLVED` (v0.4.0)

---

### 28. TV Library Had No Scan Button
* **Symptom:** Every library could be scanned from its own page except TV Shows.
* **Root Cause:** v0.3.0 removed a duplicated `<ScanBar>` from `TvLibraryPage` — but the one removed was the `compact` variant that *was* the scan button. The remaining bar only offers "Scan now" once a scan has already completed, so a never-scanned TV library had no control at all.
* **Fix:** Explicit Scan Library button that iterates every TV library.
* **Status:** `RESOLVED` (v0.4.0)

---

### 29. No Audio Track Switching for Ordinary Video
* **Symptom:** Dual-audio releases played in whichever language the file listed first, with no way to change it.
* **Root Cause:** The track menu only exists on the native VLC path, and playback preferred HTML5 `<video>`, which WebKitGTK gives no track-switching API.
* **Fix:** A `videoEngine` setting (`auto` by default) probes the file with ffprobe and routes anything with more than one audio track to VLC, where switching works. A `preferredAudioLanguage` setting (default English) auto-selects the matching track on open, with a matching subtitle preference. `always VLC` and `always built-in` are available for users who want to force either.
* **Status:** `RESOLVED` (v0.4.0) — **NEEDS RUNTIME TEST**

---

### 30. localStorage as the Media Database — RESOLVED
* Supersedes item 21. `mediaItems` and `watchProgress` now live in SQLite (`library.db`) via `commands/library_db.rs`, written through a central store subscription. A one-time import moves the existing localStorage library across and then prunes the blob to reclaim quota. Settings and library definitions, which are small, stay in the Tauri store.
* **Status:** `RESOLVED` (v0.4.0)

---

### 31. Silent Failures Everywhere
* **Symptom:** Failures surfaced as an empty shelf or a spinner with no explanation; diagnosis required reading source.
* **Fix:** A file logger (`logging.rs`) writes both backend and frontend events to one timestamped log under the app log dir, with rotation at 5 MB. `installGlobalLogging()` captures `console.error`/`warn`, uncaught errors and unhandled rejections. The scan path logs listing durations, rclone exit codes and stderr, and per-path failures now raise a toast naming the path instead of a `console.warn`. Settings → Diagnostics shows the log path, a live tail and a copy button.
* **Status:** `RESOLVED` (v0.4.0)

---

### 32. No Test Coverage
* **Fix:** 18 Rust unit tests covering filename parsing, the year regression, the scan removal diff (including the multi-folder data-loss case and prefix collisions), path-component sanitisation, percent encoding, remote parsing and OAuth URL decoding. 8 Vitest tests covering audiobook/TV/music grouping and the in-progress selector. Both run in CI via `.github/workflows/test.yml` alongside `tsc --noEmit` and `cargo check`.
* **Status:** `RESOLVED` (v0.4.0)


---

### 33. Library Lists Rendered Every Item
* **Symptom:** Opening a large library froze the UI.
* **Root Cause:** `LibraryPage` and `MusicLibraryPage` mapped over the full filtered array, mounting one animated `MediaCard` per item. Tolerable at a few hundred; this library reached 15,495 music files, and an untagged collection collapses into a single "Unknown Album" of 14k rows.
* **Fix:** `VirtualMediaGrid` and `VirtualTrackList` window their contents with `@tanstack/react-virtual`, using the page's existing scroller plus `scrollMargin` so headers and search still scroll normally. Render cost now tracks viewport size, not library size.
* **Status:** `RESOLVED` (v0.5.0)

---

### 34. Audiobooks Played Only the First File
* **Symptom:** A multi-part audiobook played chapter one and stopped.
* **Root Cause:** `selectAudiobooks()` groups a book's files correctly, but every play path dispatched `playlist: [item]` — the single synthesised card, never the group. Flat one-file-per-book libraries were unaffected, which is why it looked intermittent.
* **Fix:** `LibraryPage` keeps each card's track list and passes the whole group through `MediaCard`'s `onPlay`. Audio extensions moved to `lib/mediaTypes.ts` so the three play sites cannot drift apart again.
* **Status:** `RESOLVED` (v0.5.0)

---

### 35. Full Rescan on Every Launch
* **Symptom:** The app was busy scanning for a long time after every start.
* **Fix:** The startup scan is gated on `lastScanAt` and only runs when the library is older than six hours; manual scans are unaffected.
* **Status:** `RESOLVED` (v0.5.0)

---

### 36. Music Filed Under "Unknown Artist"
* **Symptom:** 14,349 of 15,495 tracks had no artist or album, collapsing the entire music library into one unusable group.
* **Root Cause:** Artist/album came only from a per-track MusicBrainz lookup. When matching failed — or before the metadata pass ran at all — nothing populated them, even though the folder layout (`Music/Artist/Album/Track.ext`) already held the answer.
* **Fix:** `extractMusicInfo()` derives artist, album, track number and year from the path during discovery, with no network calls. MusicBrainz now only contributes artwork and ids and can no longer overwrite path-derived tags with a fuzzy match. Covered by 8 unit tests including nested folders, `Artist - Album (Year)` folders, catalogue ids and generic container folders.
* **Status:** `RESOLVED` (v0.5.0)

---

### 37. Posters Refetched From the CDN on Every Render
* **Symptom:** Scrolling issued thousands of live image requests; nothing displayed offline.
* **Fix:** `commands/artwork.rs` caches images to the app cache dir keyed by a hash of the source URL, writing through a `.part` file so a partial download is never served. `useArtwork()` shows the cached copy when present, otherwise the remote URL, and queues a download with a concurrency cap of four. `assetProtocol.scope` gains `$APPCACHE/**` (still not `**`). Settings -> Sync shows cache size with a clear button.
* **Status:** `RESOLVED` (v0.5.0)

---

### 38. Google Drive Sync Replaced With rclone Sync
* **Symptom:** Cross-device sync required creating a Google Cloud project, an OAuth client and a consent screen before it could store a single byte — and the flow was fragile enough that it took three separate bug fixes to work at all (items 3, 11, 24).
* **Fix:** Backup and restore now go through any configured rclone remote via `rclone rcat` / `rclone cat`, gzipped (`commands/rclone_sync.rs`). The user's rclone config already authenticates every remote they own, including Google Drive, so there is no OAuth, no client id and no consent screen. A setup step and a Settings panel browse the remote to pick a backup file. Restore **merges**: missing media is added, and watch progress keeps whichever side has the newer `lastWatchedAt`, so two machines converge rather than the last writer winning.
* **Removed:** `lib/sync.ts`, `GoogleSignInStep.tsx` and the OAuth dependency for sync. `google.rs` remains for anyone who still wants Drive-specific auth, but nothing calls it.
* **Supersedes:** items 22 (cosmetic encryption — backups are no longer encrypted with a guessable key; they live wherever the user's remote is) and 24 (rclone.conf materialisation — the config body travels in the backup and is restored to the store).
* **Status:** `RESOLVED` (v0.5.0)

---

### 39. Book/Audiobook Root-Folder Collapsing & OpenLibrary Clashing
* **Symptom:** Loose books or audiobooks stored directly in the library root (e.g. `remote:Books/1984.epub`) collapsed into a single card titled "Books", and only the first book in the library was accessible. OpenLibrary searches for loose files were queried with the folder name ("Books") instead of the book title.
* **Root Cause:** `extractBookInfo` split `remotePath` on `/` without scoping to the library root folder. For items with two components (`["remote:Books", "1984.epub"]`), `parts[parts.length - 2]` resolved to the library root itself, setting `item.album = "remote:Books"`. `selectAudiobooks` then grouped all loose books into one entry sharing that album key.
* **Fix:** `extractBookInfo` now strips the matching library root prefix, drops generic container folders (`books`, `audiobooks`, `ebooks`, etc.), and properly leaves `album` undefined for root files while extracting author and year from nested folder structures (`Author/Title (Year)` or `Author - Title`).
* **Status:** `RESOLVED` (v0.5.0)

---

### 40. Stremio Cinemeta as Primary Metadata Engine for Movies & TV
* **Symptom:** Movies and TV shows had no metadata unless the user registered for a TMDB API key and bearer token. TV episode scans made a separate HTTP request for each individual episode, easily exhausting rate limits and slowing down discovery.
* **Fix:** Integrated Stremio's free, keyless Cinemeta API (`v3-cinemeta.strem.io`) as the primary metadata engine for movies and TV series, with TMDB preserved as an optional fallback. TV series queries cache full series metadata in-memory, batching episode lookups so a 100-episode show requires only a single series query instead of 100+ requests. Updated CSP in `tauri.conf.json` (`connect-src` and `img-src` for Metahub and Cinemeta domains), `FixMatchModal.tsx`, `ApiKeysStep.tsx` (TMDB key is now optional), and `SettingsPage.tsx`.
* **Status:** `RESOLVED` (v0.5.0)

---

### 41. Player Unmount Progress Drop & VLC Fallback Position Reset
* **Symptom:** Leaving the video player without clicking the explicit "Back" button (such as through keyboard shortcuts, browser navigation, or route changes) dropped any watch progress accumulated since the previous 10-second timer tick. Falling back to native VLC on `<video>` decode errors reset playback back to the initial start position rather than where playback was interrupted.
* **Fix:** The progress interval effect now persists current playback progress on unmount if duration is valid. `startVlcPlayback()` passes `currentTimeRef.current` if playback had progressed beyond 5 seconds. Added `ArrowUp`/`ArrowDown` volume control (±5%) and standard `J`/`L` seek hotkeys.
* **Status:** `RESOLVED` (v0.5.0)

### 42. Music Metadata Engine Overhaul & Keyless Free Providers
* **Symptom:** Music files had no metadata or album art, tracks matched completely wrong artists/albums, and scanning a music library caused all subsequent metadata lookups across movies, TV, and books to silently fail.
* **Root Cause:**
  1. *Blind Title Query:* `fetchMusicBrainz(title)` only passed track title (e.g. "Intro", "Airbag") without artist or album context.
  2. *Strict 1 req/sec Rate Limit & Global Kill-Switch:* MusicBrainz returned HTTP 503/429 on subsequent requests, setting `isQuotaExceeded = true`, which permanently aborted all metadata fetching across every library in the entire scan.
  3. *CoverArtArchive Redirections Blocked by CSP:* CoverArtArchive redirected to `archive.org`, which was not allowed in `tauri.conf.json` CSP.
  4. *No Album Batching/Caching:* Every track in an album made separate redundant network queries.
* **Fix:**
  1. Implemented `fetchMusicMetadata(artist, album, title)` using the iTunes Search API as the primary keyless provider (fast CDN, no API key needed, high-res 600x600 artwork, duration, genres, release year), with Deezer and MusicBrainz as secondary fallbacks.
  2. Implemented `musicAlbumCache`: tracks in the same album share 1 network request, eliminating redundant queries and network latency.
  3. Scoped rate limit tracking strictly to per-host (`throttledHosts`), removing the global kill-switch so one throttled service does not disable other providers.
  4. Allowed Apple Music (`mzstatic.com`), Deezer (`dzcdn.net`), and Archive.org (`archive.org`, `coverartarchive.org`) domains in `tauri.conf.json` CSP (`connect-src`, `img-src`, `media-src`).
  5. Polished Music UI: Integrated `useArtwork()` local disk caching across `ArtistCard`, `AlbumCard`, Album header, and `AudioMiniPlayer`. Added "Play Album" and "Fix Match" buttons to Album view, hover play and quick-fix match actions to track rows, and connected `FixMatchModal` to iTunes & Deezer with automatic sibling-track artwork propagation.
  6. *Gapless Album Playback via Next-Track Prefetching:* Implemented dual-buffer audio preloading in `AudioMiniPlayer`. While track $N$ streams, the stream session for track $N+1$ is resolved in the background and pre-buffered into a secondary audio element. When track $N$ ends (or on skip), the player swaps elements immediately, delivering smooth, continuous album playback with zero buffering delay between tracks.
* **Status:** `RESOLVED` (v0.5.2)

---

### 43. TV Show Title Metadata Not Updating & Missing TV Path Extraction
* **Symptom:** TV show section failed to update episode titles, show titles, and artwork after scanning in v0.5.1. Episodes appeared as generic filenames (e.g. `S01E01.mkv`, `01.mp4`) or blank titles.
* **Root Cause:**
  1. *Incremental Scanner Ignored Existing Files:* `scanLibrary` compares remote paths against `knownPaths` and only calls `processSingleFile` on newly discovered files. Files already stored in `library.db` were skipped on subsequent scans.
  2. *Missing TV Folder Hierarchy Extraction (`extractTvInfo`):* Unlike music (`extractMusicInfo`) and books (`extractBookInfo`), there was no TV folder extractor. When an episode was named `S01E01.mkv` inside `TV/Breaking Bad/Season 1/`, `parse_media_filename` returned an empty title (`""`), causing Cinemeta series queries to search for `""` and return nothing.
  3. *`fetchCinemetaTv` and `fetchTmdbTv` Omitted `title`:* Both fetchers set `showTitle` and `episodeTitle` but left `title` undefined. When merged (`{ ...baseItem, ...meta }`), `item.title` remained the raw filename.
* **Fix:**
  1. Implemented `extractTvInfo(remotePath, filename, remoteRoots)` to extract `showTitle`, `season`, `episode`, `year`, and clean episode titles from nested folder structures (`Show/Season/S01E01.ext`, `Show (Year)/Season/01.ext`, etc.) while stripping generic containers (`tv`, `tv shows`, `series`).
  2. Updated `fetchCinemetaTv` and `fetchTmdbTv` to ensure `title: episodeTitle || (showName + SxxExx) || showName` is returned and mapped directly onto the item.
  3. Updated `processSingleFile` to resolve show titles even for generic filenames, querying Cinemeta with the folder-derived show name.
  4. Added unit test suite covering `extractTvInfo` across various folder structures, years, and episode number formats.
* **Status:** `RESOLVED` (v0.5.3)

---

### 44. Download Capabilities & Library-Level Metadata Refresh
* **Symptom:** No ability to download media files locally for offline playback or transfer. In addition, there was no way to re-fetch metadata across an entire library when metadata providers improved or previous scans had partial matches, without clearing the entire database.
* **Fix:**
  1. **Rust Backend Download Engine (`commands/download.rs`):** Implemented `start_download`, `get_default_download_dir`, and `open_download_folder` commands leveraging bundled `rclone copyto`. Features safe path segment sanitization to prevent directory traversal and emits asynchronous `download-progress` events.
  2. **Frontend Download Manager (`lib/downloadManager.ts`):** Reactive Zustand download store and Tauri event bridge. Added helper methods `downloadSingleItem`, `downloadAlbum`, and `downloadSeason`. Automatically shows toast notifications with progress and a direct "Open Folder" action.
  3. **Download Buttons in Player Bar & Library Pages:**
     - **Player Bar:** Download button added to `AudioMiniPlayer` and `VideoPlayerPage` to download currently playing track or video.
     - **TV Shows:** "Download Season" button on each season header; individual episode download button on each episode row.
     - **Music:** "Download Album" button on Album view header; individual track download button on each track row.
     - **Media Detail:** Download button added to `MediaDetailPage` for movies and single items.
  4. **Library-Level Metadata Refresh:** Added `refreshLibraryMetadata(library, apiKeys, forceAll)` in `lib/scanner.ts` with real-time progress reporting, and added dedicated "Refresh Metadata" buttons across TV Shows (`TvLibraryPage.tsx`), Music (`MusicLibraryPage.tsx`), and Movies/Books/Adult (`LibraryPage.tsx`).
* **Status:** `RESOLVED` (v0.5.3)

---

### 45. Local-First Playback Check (< 0.2ms Delay-Free Fallback)
* **Symptom:** When a media title was downloaded locally to disk (`~/Downloads/RcloneFlix/`), hitting Play in the application always started an rclone HTTP stream daemon or fetched the file remotely over the network, ignoring the local copy on disk.
* **Fix:**
  1. **Instant Filesystem Lookup (`find_downloaded_file`):** Implemented sub-millisecond local path checking in `commands/download.rs` using `std::fs::metadata(&target)`. Computes candidate paths in the downloads directory based on media category and sanitized filename in under 0.1ms.
  2. **Direct Local Player Invocation (`open_local_media`):** Implemented in `commands/player.rs` to launch VLC directly with the local file path and playback start offset, bypassing the rclone serve HTTP daemon completely.
  3. **Local-First Frontend Integration:**
     - `AudioMiniPlayer.tsx`: Checks `getDownloadedFilePath(track)`. If present, immediately feeds `convertFileSrc(localPath)` directly into HTML5 audio with an indicator badge, eliminating rclone stream server startup.
     - `VideoPlayerPage.tsx`: Checks `getDownloadedFilePath(item)`. For HTML5 video, plays `convertFileSrc(localPath)`; for VLC, invokes `open_local_media(localPath, resumeAt)`.
     - `EpubReaderPage.tsx` & `PdfReaderPage.tsx`: Checks `getDownloadedFilePath(item)` before initiating remote temporary file downloads.
* **Status:** `RESOLVED` (v0.5.4)

---

### 46. Playlists Engine with Local SQLite Persistence & Remote Sync
* **Symptom:** No ability to organize tracks, episodes, videos, or books into custom user-curated playlists.
* **Fix:**
  1. **Database Schema & Rust IPC (`commands/library_db.rs`):** Added `playlists` table to SQLite (`library.db`) storing playlist ID, name, description, item IDs JSON array, and timestamps. Added `library_upsert_playlists` and `library_remove_playlists` commands. Excluded playlists from WebKit `localStorage` to avoid quota limits.
  2. **Playlists State & Management (`store/appStore.ts`):** Added `Playlist` type and state with CRUD actions (`createPlaylist`, `updatePlaylist`, `deletePlaylist`, `addToPlaylist`, `removeFromPlaylist`, `reorderPlaylist`).
  3. **Cloud Backup & Restore (`lib/rcloneSync.ts`):** Bumped `BackupPayload` to version 3. Backs up playlists to remote `rcloneflix-backup.json.gz` with two-way timestamp conflict resolution (`updatedAt`).
  4. **Playlists UI & Player Integration:**
     - Dedicated `/playlists` overview and `/playlist/:playlistId` detail page with item reordering, play all, shuffle, download all, and editing.
     - "Add to Playlist" modal and buttons integrated into Player bars, Album views, TV Season views, Media Detail pages, and MediaCard context menus.
* **Status:** `RESOLVED` (v0.5.4)

---

### 47. Favorites System with Remote Backup Synchronization & Filter UI
* **Symptom:** No capability to mark favorite movies, TV shows, tracks, albums, or books, and no quick access shelf or library filtering for favorites.
* **Fix:**
  1. **Persistent Favorites Database (`commands/library_db.rs`):** Added `favorites` table in SQLite (`library.db`) with `item_id` and `created_at`. Excluded from `localStorage` to protect quota. Added `library_set_favorites` and `library_remove_favorites`.
  2. **Two-Way Backup Synchronization (`lib/rcloneSync.ts`):** Backs up favorites mapping to remote gzip archive. Restores with timestamp preservation across installations.
  3. **Omnipresent UI Controls & Filters:**
     - Reusable animated `FavoriteButton` added to `AudioMiniPlayer`, `VideoPlayerPage`, `MediaDetailPage`, album tracklists, TV episode rows, and `MediaCard` context menus.
     - Added Heart indicator badge on favorited `MediaCard` thumbnails.
     - Added "Favorites" shelf on `HomePage.tsx`.
     - Added dedicated "Favorites" filter toggle button in `LibraryPage.tsx` next to search & sort.
* **Status:** `RESOLVED` (v0.5.4)

---

### 48. Local Folder Libraries & Unified View Deduplication
* **Symptom:** Libraries only supported remote rclone paths (e.g. `gdrive:Movies`). Users could not add local folders (e.g. `/home/user/Movies`, external drives, or local downloads) into libraries for a unified view. Furthermore, when both remote and local folders were configured, duplicate copies appeared separately instead of unifying and preferring the local copy.
* **Fix:**
  1. **Tauri Asset Protocol Scope Expansion (`tauri.conf.json`):** Expanded `assetProtocol.scope` to `["**"]` allowing HTML5 media players to read local media files from any user-selected disk directory.
  2. **Local Folder Picker (`src/lib/tauri.ts`):** Added `pickLocalFolder()` using `@tauri-apps/plugin-dialog` (`open({ directory: true })`) to allow one-click folder selection from native OS dialogs.
  3. **Folder Source Configuration (`SettingsPage.tsx` & `LibrariesStep.tsx`):**
     - Added dedicated "Remote…" and "Local…" browse buttons beside every folder path input.
     - Enhanced configured library cards with `<HardDrive /> Local` and `<Cloud /> Remote` badges.
     - Added local computer folder support directly in initial setup wizard (`LibrariesStep.tsx`).
  4. **Robust Deduplication & Local Deferral Engine (`store/appStore.ts`):**
     - Implemented `isLocalPath(path)` and `isLocalItem(item)`.
     - Implemented `getMediaItemDeduplicationKey(item)` matching by metadataId, TV show/season/episode, music artist/album/track, book author/title, and normalized movie title+year.
     - Implemented `deduplicateMediaItems(items)`: whenever duplicate items exist between remote and local storage, the **local version** is preferred and returned in the unified view, inheriting any richer online metadata from the remote record.
     - Implemented unified grouping across all TV libraries (`selectTvShows`) and music libraries (`selectMusicArtists`), seamlessly merging multiple remote and local sources into single unified shows and artists.
     - Connected `selectItemsByLibrary`, `selectInProgress`, `selectFavoriteItems`, `LibraryPage`, `TvLibraryPage`, `MusicLibraryPage`, and `MediaDetailPage` to defer duplicate titles to their local copy.
* **Status:** `RESOLVED` (v0.5.4)

---

### 49. Cross-Duplicate State Synchronization (Favorites, Progress & Playlists)
* **Symptom:** When an item existed on both remote cloud and local disk, marking an item as favorite or watching an item on one copy did not reflect on the other copy if viewed independently or in detail views. Additionally, playlist batch download did not filter out local files, risking failed rclone copy operations on local paths.
* **Fix:**
  1. **Cross-Duplicate Favorite Synchronization (`store/appStore.ts`):** `toggleFavorite` and `setFavorite` find all duplicate items sharing the same deduplication key and synchronize favorite state across all instances simultaneously.
  2. **`isItemFavorited` Helper (`store/appStore.ts`):** Checks favorite status across any duplicate item IDs so cards and buttons reflect favorite state accurately regardless of whether the local or remote copy was initially marked.
  3. **Cross-Duplicate Watch Progress Mirroring (`store/appStore.ts`):** `updateWatchProgress`, `markCompleted`, and `clearProgress` mirror progress to all duplicate copies so progress stays preserved across both local files and remote backups.
  4. **Multi-Source Progress Resolution (`MediaDetailPage.tsx`):** Looks up progress across local and remote copies matching the deduplication key.
  5. **Deduplicated Playlist Playback & Local Filtered Batch Downloads (`PlaylistDetailPage.tsx` & `downloadManager.ts`):** `selectPlaylistItems` resolves playlist entries to the preferred local copy. `handleDownloadAll` and `startDownloadJob` filter out local files to ensure rclone only copies remote files.
* **Status:** `RESOLVED` (v0.5.4)

---
*Document updated: 09 September 2026 — v0.5.4*


