import { describe, it, expect } from "vitest";
import {
  parseRcloneIni,
  findRemoteDependencies,
  extractScopedRcloneConfig,
  sanitizeScopedRcloneConfig,
  rewriteRemotePath,
  durationToMs,
  formatDuration,
} from "./accessPass";

describe("accessPass", () => {
  const SAMPLE_RCLONE_CONF = `
[drivemine]
type = opendrive
username = ashim
password = secret_hash

[odrivecrypt]
type = crypt
remote = drivemine:encrypted_vault
password = crypt_pass_1
password2 = crypt_pass_2

[workdrive]
type = drive
scope = drive
token = {"access_token":"super_secret_work_token"}

[workcrypt]
type = crypt
remote = workdrive:work_vault
password = work_pass

[alias_to_crypt]
type = alias
remote = odrivecrypt:
`;

  it("parses rclone INI correctly", () => {
    const sections = parseRcloneIni(SAMPLE_RCLONE_CONF);
    expect(sections.has("drivemine")).toBe(true);
    expect(sections.has("odrivecrypt")).toBe(true);
    expect(sections.has("workdrive")).toBe(true);
    expect(sections.get("drivemine")?.get("type")).toBe("opendrive");
    expect(sections.get("odrivecrypt")?.get("remote")).toBe("drivemine:encrypted_vault");
  });

  it("finds recursive remote dependencies correctly", () => {
    const sections = parseRcloneIni(SAMPLE_RCLONE_CONF);

    const odriveDeps = findRemoteDependencies("odrivecrypt", sections);
    expect(Array.from(odriveDeps)).toContain("odrivecrypt");
    expect(Array.from(odriveDeps)).toContain("drivemine");
    expect(Array.from(odriveDeps)).not.toContain("workdrive");

    const aliasDeps = findRemoteDependencies("alias_to_crypt", sections);
    expect(Array.from(aliasDeps)).toContain("alias_to_crypt");
    expect(Array.from(aliasDeps)).toContain("odrivecrypt");
    expect(Array.from(aliasDeps)).toContain("drivemine");
    expect(Array.from(aliasDeps)).not.toContain("workdrive");
  });

  it("extracts scoped config and strips unneeded private remotes", () => {
    const { scopedConfig, remoteMapping } = extractScopedRcloneConfig(
      SAMPLE_RCLONE_CONF,
      ["odrivecrypt"]
    );

    // Only drivemine and odrivecrypt should be present, renamed with shared_
    expect(remoteMapping["odrivecrypt"]).toBe("shared_odrivecrypt");
    expect(remoteMapping["drivemine"]).toBe("shared_drivemine");

    expect(scopedConfig).toContain("[shared_odrivecrypt]");
    expect(scopedConfig).toContain("[shared_drivemine]");
    expect(scopedConfig).toContain("remote = shared_drivemine:encrypted_vault");

    // Private work drive must NEVER appear in the scoped config
    expect(scopedConfig).not.toContain("workdrive");
    expect(scopedConfig).not.toContain("super_secret_work_token");
    expect(scopedConfig).not.toContain("workcrypt");
  });

  it("rewrites remote paths accurately", () => {
    const mapping = {
      odrivecrypt: "shared_odrivecrypt",
      drivemine: "shared_drivemine",
    };

    expect(rewriteRemotePath("odrivecrypt:Movies", mapping)).toBe("shared_odrivecrypt:Movies");
    expect(rewriteRemotePath("odrivecrypt:TV Shows/Season 1", mapping)).toBe("shared_odrivecrypt:TV Shows/Season 1");
    expect(rewriteRemotePath("drivemine:Photos", mapping)).toBe("shared_drivemine:Photos");
  });

  it("calculates durations accurately", () => {
    expect(durationToMs("1d")).toBe(24 * 60 * 60 * 1000);
    expect(durationToMs("7d")).toBe(7 * 24 * 60 * 60 * 1000);
    expect(durationToMs("60d")).toBe(60 * 24 * 60 * 60 * 1000);
    expect(durationToMs("lifetime")).toBeNull();

    expect(formatDuration("1d")).toBe("1 Day");
    expect(formatDuration("7d")).toBe("1 Week");
    expect(formatDuration("60d")).toBe("60 Days");
    expect(formatDuration("lifetime")).toBe("Lifetime (Never Expires)");
  });

  it("never rewrites backend type when remote name matches type name", () => {
    const CONF_WITH_MATCHING_NAME = `
[opendrive]
type = opendrive
username = test@example.com
password = pass123

[odrivecrypt]
type = crypt
remote = opendrive:vault
password = secret
`;
    const { scopedConfig } = extractScopedRcloneConfig(CONF_WITH_MATCHING_NAME, ["odrivecrypt"]);

    expect(scopedConfig).toContain("[shared_odrivecrypt]");
    expect(scopedConfig).toContain("[shared_opendrive]");
    expect(scopedConfig).toContain("remote = shared_opendrive:vault");
    // type must remain 'opendrive', NOT 'shared_opendrive'
    expect(scopedConfig).toContain("type = opendrive");
    expect(scopedConfig).not.toContain("type = shared_opendrive");
  });

  it("sanitizes any existing type = shared_... in scoped config", () => {
    const BAD_CONFIG = `
[shared_odrivecrypt]
type = crypt
remote = shared_opendrive:vault

[shared_opendrive]
type = shared_opendrive
username = test
`;
    const sanitized = sanitizeScopedRcloneConfig(BAD_CONFIG);
    expect(sanitized).toContain("type = opendrive");
    expect(sanitized).not.toContain("type = shared_opendrive");
    expect(sanitized).toContain("remote = shared_opendrive:vault");
  });
});
