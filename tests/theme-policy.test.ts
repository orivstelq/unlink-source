import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { isThemePreference, resolveTheme, THEME_BOOTSTRAP, THEME_STORAGE_KEY } from "../src/lib/theme-policy";

test("theme preference is a bounded device choice with explicit choices independent of the OS", () => {
  for (const value of ["system", "light", "dark"]) assert.ok(isThemePreference(value));
  for (const value of [null, undefined, "", "Dark", "account-id", {}, true]) assert.equal(isThemePreference(value), false);
  assert.equal(resolveTheme("system", true), "dark");
  assert.equal(resolveTheme("system", false), "light");
  assert.equal(resolveTheme("light", true), "light");
  assert.equal(resolveTheme("dark", false), "dark");
});

test("head bootstrap resolves theme without body, writes, account data or accessible storage", () => {
  for (const systemDark of [false, true]) for (const saved of [null, "system", "light", "dark", "corrupt", "blocked"]) {
    const dataset: Record<string, string> = {};
    const reads: string[] = [];
    runInNewContext(THEME_BOOTSTRAP, {
      document: { documentElement: { dataset } },
      matchMedia: (query: string) => { assert.equal(query, "(prefers-color-scheme: dark)"); return { matches: systemDark }; },
      localStorage: { getItem(key: string) { reads.push(key); if (saved === "blocked") throw new Error("Denied"); return saved; } },
    });
    const preference = isThemePreference(saved) ? saved : "system";
    assert.deepEqual(dataset, { themePreference: preference, theme: resolveTheme(preference, systemDark) });
    assert.deepEqual(reads, [THEME_STORAGE_KEY]);
  }
});

test("application Plex assets and OFL remain byte-identical to reviewed official sources", () => {
  const manifest = JSON.parse(readFileSync("design/phase-2f/fonts/source.json", "utf8"));
  assert.equal(manifest.license, "OFL-1.1");
  for (const entry of manifest.files) {
    const bytes = readFileSync(`src/app/fonts/${entry.file}`);
    assert.equal(bytes.subarray(0, 4).toString(), "wOF2");
    assert.equal(bytes.length, entry.bytes);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), entry.sha256);
  }
  assert.equal(createHash("sha256").update(readFileSync("src/app/fonts/OFL.txt")).digest("hex"), manifest.licenseSha256);
});

const luminance = (hex: string) => [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255)
  .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
function contrast(first: string, second: string) {
  const a = luminance(first), b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
test("neutral dark surfaces and both themes meet text and essential-control contrast", () => {
  const css = readFileSync("src/app/tokens.css", "utf8");
  const light = css.match(/:root\s*\{([^}]+)\}/)![1];
  const dark = css.match(/:root\[data-theme="dark"\]\s*\{([^}]+)\}/)![1];
  const fallback = css.match(/:root:not\(\[data-theme\]\)\s*\{([^}]+)\}/)![1];
  const tokens = (text: string) => Object.fromEntries([...text.matchAll(/--([\w-]+):\s*(#[\da-f]{6})/gi)].map(match => [match[1], match[2]]));
  assert.deepEqual(tokens(dark), tokens(fallback));
  const surfaces = ["canvas", "surface", "inset", "hover", "selected"];
  for (const surface of surfaces) {
    assert.match(tokens(dark)[surface], /^#([\da-f]{2})\1\1$/i, `Dark ${surface} should be neutral`);
  }
  for (const palette of [tokens(light), { ...tokens(light), ...tokens(dark) }]) {
    for (const surface of surfaces) {
      for (const text of ["text", "secondary", "muted"]) assert.ok(contrast(palette[text], palette[surface]) >= 4.5, `${text}/${surface}`);
      for (const control of ["control", "focus"]) assert.ok(contrast(palette[control], palette[surface]) >= 3, `${control}/${surface}`);
    }
    assert.ok(contrast(palette.primary, palette["on-primary"]) >= 4.5);
  }
});
