// Interface language (src/i18n): lookup, fallback, interpolation and plurals,
// the generated table against the Mac's catalog, every key the code uses being
// translated, and no known user-facing English left outside t() in the views.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();

const {
  LANGUAGES, LANGUAGE_CODES, N_, dayMonth, isComplete, isRtl, labels, language, lookup, monthShort,
  onLanguageChange, resolveLanguage, setLanguage, t, tl, tn, weekdayShort,
} = await import("../src/i18n/i18n.ts");
const { h, relabel, liveTextCount } = await import("../src/views/dom.ts");
const here = dirname(fileURLToPath(import.meta.url));
const WINDOWS = join(here, "..");
const MAC = JSON.parse(readFileSync(join(WINDOWS, "src/i18n/strings.json"), "utf8"));
const EXTRA = JSON.parse(readFileSync(join(WINDOWS, "src/i18n/extra.json"), "utf8"));
const OTHERS = LANGUAGE_CODES.filter((l) => l !== "en");

/** Runs `fn` in `lang`, then puts English back for the other tests. */
function inLanguage(lang, fn) {
  setLanguage(lang);
  try {
    fn();
  } finally {
    setLanguage("en");
  }
}

// ── Lookup ────────────────────────────────────────────────────────────────────

test("English is the key itself, other languages come from either table", () => {
  assert.equal(language(), "en");
  assert.equal(t("Allow"), "Allow");
  inLanguage("ja", () => {
    assert.equal(t("Allow"), "許可"); // the Mac's catalog
    assert.equal(t("Open Momo"), "Momoを開く"); // extra.json
  });
});

test("a string nobody translated falls back to its English text", () => {
  inLanguage("ja", () => {
    assert.equal(t("Some brand new sentence."), "Some brand new sentence.");
    assert.equal(t("Hello {name}", { name: "Momo" }), "Hello Momo");
  });
});

test("placeholders are filled in every language, unknown ones are left as they are", () => {
  assert.equal(t("Uploading {name}", { name: "a.pdf" }), "Uploading a.pdf");
  assert.equal(t("Uploading {name}"), "Uploading {name}");
  inLanguage("ja", () => assert.equal(t("Uploading {name}", { name: "a.pdf" }), "a.pdf をアップロード中"));
});

test("plurals follow each language's rules", () => {
  const models = (n) => tn("✓ Connected · {count} model", "✓ Connected · {count} models", n);
  assert.equal(models(1), "✓ Connected · 1 model");
  assert.equal(models(3), "✓ Connected · 3 models");
  inLanguage("ja", () => {
    assert.equal(models(1), "✓ 接続済み · 1個のモデル");
    assert.equal(models(3), "✓ 接続済み · 3個のモデル");
  });
});

test("labels() tables and dates read in the current language", () => {
  const table = labels({ bow: N_("Bow"), hat: N_("Party hat") });
  assert.equal(table.bow, "Bow");
  inLanguage("ja", () => {
    assert.equal(table.bow, "リボン");
    assert.deepEqual(Object.keys(table), ["bow", "hat"]);
    assert.match(monthShort(9), /10/);
  });
  assert.equal(monthShort(9), "Oct");
  assert.equal(weekdayShort(1), "Mon");
  assert.equal(dayMonth(8, 28), "Sep 28");
});

// ── Choosing the language ─────────────────────────────────────────────────────

test("System follows the system's language when Coucou has it, else English", () => {
  assert.equal(resolveLanguage("", ["ja-JP", "en-US"]), "ja");
  assert.equal(resolveLanguage("", ["de-DE", "ja"]), "ja");
  assert.equal(resolveLanguage("", ["de-DE"]), "en");
  assert.equal(resolveLanguage("", []), "en");
  // A picked language wins; one this build doesn't know means System.
  assert.equal(resolveLanguage("ja", ["en-US"]), "ja");
  assert.equal(resolveLanguage("xx", ["ja-JP"]), "ja");
});

test("the picker offers English and Japanese", () => {
  assert.deepEqual(LANGUAGES.map((l) => l.code), ["en", "ja"]);
  assert.equal(OTHERS.some((l) => isRtl(l)), false);
});

test("a language change relabels what was built, in place, and says so once", () => {
  let told = 0;
  const off = onLanguageChange(() => told++);
  const button = h("button", { title: tl("Settings") }, tl("Cancel"));
  const label = h("span", { text: tl("Uploading {name}", { name: "x.png" }) });
  const replaced = h("span", { text: tl("Allow") });
  replaced.textContent = "dynamic text"; // some code wrote over it since
  assert.ok(liveTextCount() >= 3);

  setLanguage("ja");
  assert.equal(told, 1);
  assert.equal(button.getAttribute("title"), "設定");
  assert.equal(button.textContent, "キャンセル");
  assert.equal(label.textContent, "x.png をアップロード中");
  assert.equal(replaced.textContent, "dynamic text");
  setLanguage("ja"); // same language: nothing to do
  assert.equal(told, 1);

  setLanguage("en");
  assert.equal(button.textContent, "Cancel");
  relabel();
  assert.equal(button.getAttribute("title"), "Settings");
  off();
});

// ── The tables ────────────────────────────────────────────────────────────────

const placeholders = (s) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort();

for (const [name, table] of [["strings.json", MAC.strings], ["extra.json", EXTRA.strings]]) {
  test(`${name}: every string in every language, with the key's placeholders`, () => {
    for (const [key, entry] of Object.entries(table)) {
      for (const lang of OTHERS) {
        const value = entry[lang];
        assert.ok(value !== undefined, `${name}: ${JSON.stringify(key)} has no ${lang}`);
        const forms = typeof value === "string" ? [value] : Object.values(value);
        for (const form of forms) {
          const got = placeholders(form);
          // A plural form may write the number out ("one" in Arabic).
          const ok = typeof value === "string"
            ? JSON.stringify(got) === JSON.stringify(placeholders(key))
            : got.every((p) => placeholders(key).includes(p));
          assert.ok(ok, `${name}: ${lang} ${JSON.stringify(form)} for ${JSON.stringify(key)}`);
        }
      }
    }
  });
}

test("extra.json never shadows a string of the Windows catalog", () => {
  for (const key of Object.keys(EXTRA.strings)) assert.ok(!(key in MAC.strings), key);
});

// ── Every key the code uses is translated ─────────────────────────────────────

function files(dir, ext) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...files(path, ext));
    else if (path.endsWith(ext)) out.push(path);
  }
  return out;
}

/** Source without comments (a doc example is not a key) or Rust test modules. */
function code(path) {
  // Windows checkouts have CRLF line endings.
  let text = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
  const tests = text.indexOf("#[cfg(test)]\nmod tests");
  if (tests >= 0) text = text.slice(0, tests);
  return text.split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");
}

const STR = String.raw`"((?:[^"\\]|\\.)*)"`;
const unquote = (s) => JSON.parse(`"${s}"`);

function usedKeys() {
  const keys = new Map();
  const add = (key, path) => keys.set(key, relative(WINDOWS, path));
  for (const path of files(join(WINDOWS, "src"), ".ts")) {
    const text = code(path);
    for (const m of text.matchAll(new RegExp(String.raw`\b(?:t|tl|N_)\(\s*` + STR, "g"))) add(unquote(m[1]), path);
    // tn(one, other, n): the English plural is the key.
    for (const m of text.matchAll(new RegExp(String.raw`\btn\(\s*` + STR + String.raw`\s*,\s*` + STR, "g"))) add(unquote(m[2]), path);
  }
  for (const path of files(join(WINDOWS, "src-tauri/src"), ".rs")) {
    const text = code(path);
    for (const m of text.matchAll(new RegExp(String.raw`\b(?:t|tf|n_)\(\s*` + STR, "g"))) add(unquote(m[1]), path);
    for (const m of text.matchAll(new RegExp(String.raw`\btn\(\s*` + STR + String.raw`\s*,\s*` + STR, "g"))) add(unquote(m[2]), path);
  }
  return keys;
}

test("every string the code shows is translated in every language", () => {
  const keys = usedKeys();
  assert.ok(keys.size > 50, `only ${keys.size} keys found — has the scan broken?`);
  const missing = [...keys].filter(([key]) => !isComplete(key)).map(([key, path]) => `${path}: ${JSON.stringify(key)}`);
  assert.deepEqual(missing, []);
  // And the hand-written table carries nothing the code no longer uses.
  const unused = Object.keys(EXTRA.strings).filter((key) => !keys.has(key));
  assert.deepEqual(unused, []);
});

test("lookup() answers from the merged tables", () => {
  assert.equal(lookup("Allow", "en"), undefined);
  assert.equal(lookup("Allow", "ja"), "許可");
  assert.equal(lookup("Open Momo", "ja"), "Momoを開く");
});

const CHECKED = ["src/views", "src/island", "src/momo/wardrobe.ts", "src/main.ts"];
/** Literals that are a translated word but are values in the code, not text on screen. */
const NOT_TEXT = new Set([
  "file", // the kind of a chat context: { kind: "file" }
  "finished", // a task state and a pill badge
  "unknown", // a CI state
  "Resend", // the service's name (the Mac's "Resend" is a button: send again)
]);

test("no known user-facing English literal outside t() in the views and settings", () => {
  const translated = new Set(
    [...Object.entries(MAC.strings), ...Object.entries(EXTRA.strings)]
      .filter(([key, entry]) => OTHERS.some((l) => typeof entry[l] !== "string" || entry[l] !== key))
      .map(([key]) => key),
  );
  const offenders = [];
  for (const target of CHECKED) {
    const full = join(WINDOWS, target);
    const list = statSync(full).isDirectory() ? files(full, ".ts") : [full];
    for (const path of list) {
      const text = code(path);
      for (const m of text.matchAll(new RegExp(STR, "g"))) {
        let value;
        try {
          value = unquote(m[1]);
        } catch {
          continue;
        }
        if (!translated.has(value) || NOT_TEXT.has(value)) continue;
        const before = text.slice(Math.max(0, m.index - 400), m.index);
        if (/\b(?:t|tl|N_)\(\s*$/.test(before)) continue;
        if (/\btn\(\s*"(?:[^"\\]|\\.)*"\s*,\s*$/.test(before) || /\btn\(\s*$/.test(before)) continue;
        offenders.push(`${relative(WINDOWS, path)}: ${JSON.stringify(value)}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});
