#!/usr/bin/env node

import { mkdir, readFile, readdir, writeFile, stat, unlink } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import process from "node:process";

const DEFAULT_INPUT = "chapters/coi/webnovel";
const DEFAULT_OUTPUT = "chapters_bn/coi/webnovel";
const DEFAULT_MODELS = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];
const MAX_CHUNK_CHARS = 6000;
const API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

function readOptions(argv) {
  const options = { input: DEFAULT_INPUT, output: DEFAULT_OUTPUT, model: "", models: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      console.log(`Translate English Markdown chapters into Bengali with Gemini.

Usage:
  node scripts/translate_chapters.mjs [--input DIR] [--output DIR] [--model MODEL | --models MODEL1,MODEL2]

Defaults:
  --input  ${DEFAULT_INPUT}
  --output ${DEFAULT_OUTPUT}
  --models ${DEFAULT_MODELS.join(",")}

Set GEMINI_API_KEYS to a comma- or newline-separated list of API keys.
Set GEMINI_MODELS to a comma-separated fallback list, or use the defaults above.
--model selects only one model; --models sets an explicit fallback list.
Existing output files are skipped, so the command can be rerun to resume.`);
      process.exit(0);
    }
    if (!["--input", "--output", "--model", "--models"].includes(arg)) {
      throw new Error(`Unknown option: ${arg}`);
    }
    const value = argv[i + 1];
    if (!value || value.startsWith("--")) throw new Error(`Expected a value after ${arg}`);
    options[arg.slice(2)] = value;
    i += 1;
  }
  return options;
}

function getKeys() {
  const keys = (process.env.GEMINI_API_KEYS || "")
    .split(/[\n,;]+/)
    .map((key) => key.trim())
    .filter(Boolean);
  if (!keys.length) {
    throw new Error("Set GEMINI_API_KEYS to one or more Gemini API keys before running the translator.");
  }
  return keys;
}

function getModels(options) {
  const configured = options.models || process.env.GEMINI_MODELS || "";
  const models = options.model
    ? [options.model]
    : configured.split(/[\n,;]+/).map((model) => model.trim()).filter(Boolean);
  return [...new Set(models.length ? models : DEFAULT_MODELS)];
}

async function loadLocalEnv() {
  const envFile = await readFile(path.resolve(".env"), "utf8").catch(() => "");
  for (const line of envFile.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || process.env[match[1]]) continue;
    const value = match[2].replace(/^(["'])(.*)\1$/, "$2").trim();
    if (value) process.env[match[1]] = value;
  }
}

async function findMarkdownFiles(directory) {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...await findMarkdownFiles(fullPath));
    else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) found.push(fullPath);
  }
  return found.sort((a, b) => a.localeCompare(b));
}

function separateFrontMatter(markdown) {
  const match = markdown.match(/^(---\r?\n[\s\S]*?\r?\n---\r?\n?)/);
  return match
    ? { frontMatter: match[1], body: markdown.slice(match[1].length) }
    : { frontMatter: "", body: markdown };
}

function getFrontMatterTitle(frontMatter) {
  const lines = frontMatter.split(/\r?\n/);
  const titleIndex = lines.findIndex((line) => /^title:\s*/.test(line));
  if (titleIndex < 0) return "";

  const scalar = lines[titleIndex].replace(/^title:\s*/, "").trim();
  if (scalar) return unquoteYamlScalar(scalar);

  for (let index = titleIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() && !/^\s/.test(line)) break;
    const text = line.match(/^\s+text:\s*(.*?)\s*$/);
    if (text) return unquoteYamlScalar(text[1]);
  }
  return "";
}

function unquoteYamlScalar(value) {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function localizeFrontMatter(frontMatter, translatedTitle = "") {
  let result = frontMatter;
  if (translatedTitle) {
    const lines = result.split(/\r?\n/);
    const titleIndex = lines.findIndex((line) => /^title:\s*/.test(line));
    if (titleIndex >= 0) {
      const scalar = lines[titleIndex].replace(/^title:\s*/, "").trim();
      if (scalar) {
        lines[titleIndex] = `title: ${JSON.stringify(translatedTitle.trim())}`;
      } else {
        for (let index = titleIndex + 1; index < lines.length; index += 1) {
          const line = lines[index];
          if (line.trim() && !/^\s/.test(line)) break;
          const text = line.match(/^(\s+text:\s*).*$/);
          if (text) {
            lines[index] = `${text[1]}${JSON.stringify(translatedTitle.trim())}`;
            break;
          }
        }
      }
      result = lines.join("\n");
    }
  }
  return result
    .replace(/^metaTl:\s*.*$/m, "metaTl: Bengali")
    .replace(/^language:\s*.*$/m, "language: bn");
}

function splitIntoChunks(text) {
  const chunks = [];
  let remaining = text;
  while (remaining.length > MAX_CHUNK_CHARS) {
    let splitAt = remaining.lastIndexOf("\n\n", MAX_CHUNK_CHARS);
    if (splitAt < MAX_CHUNK_CHARS * 0.55) splitAt = remaining.lastIndexOf(" ", MAX_CHUNK_CHARS);
    if (splitAt < MAX_CHUNK_CHARS * 0.55) splitAt = MAX_CHUNK_CHARS;
    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt);
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

async function requestTranslation(text, keys, models, startingKey, startingModel = 0) {
  let lastError = "Gemini could not translate this passage.";
  for (let modelOffset = 0; modelOffset < models.length; modelOffset += 1) {
    const modelIndex = (startingModel + modelOffset) % models.length;
    const model = models[modelIndex];
    let switchModel = false;
    for (let keyOffset = 0; keyOffset < keys.length; keyOffset += 1) {
      const keyIndex = (startingKey + keyOffset) % keys.length;
      let response;
      try {
        response = await fetch(`${API_BASE}/${encodeURIComponent(model)}:generateContent`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": keys[keyIndex],
          },
          body: JSON.stringify({
            systemInstruction: {
              parts: [{ text: "You are a skilled literary translator. Translate the supplied English web-novel passage into fluent, natural Bengali in Bengali script. Keep the original meaning, voice, and paragraph breaks. Translate headings and visible prose. Preserve Markdown structure, HTML tags, links, image paths, footnote identifiers, numbers, and inline formatting; translate image alt text. Keep character names and recurring fictional terms consistent. Return only the translated Markdown, without notes or a preface." }],
            },
            contents: [{ role: "user", parts: [{ text }] }],
            generationConfig: { temperature: 0.25 },
          }),
        });
      } catch (error) {
        throw new Error(`Network error calling Gemini: ${error instanceof Error ? error.message : String(error)}`);
      }

      if (response.ok) {
        const data = await response.json();
        const translation = data.candidates?.[0]?.content?.parts
          ?.map((part) => part.text || "")
          .join("");
        if (!translation?.trim()) throw new Error(`Gemini model ${model} returned an empty translation.`);
        if (modelOffset > 0) console.log(`  Fallback model succeeded: ${model}`);
        return { translation, keyIndex, modelIndex };
      }

      let detail = "";
      try {
        const data = await response.json();
        detail = data.error?.message || "";
      } catch {
        // Use the HTTP status if Gemini did not return a JSON error body.
      }
      lastError = detail || `Gemini returned HTTP ${response.status} for ${model}.`;
      const invalidKey = /API_KEY_INVALID|API key (is )?not valid|key expired/i.test(detail);
      const modelUnavailable = response.status === 404
        || response.status >= 500
        || /high demand|overloaded|model.{0,30}(unavailable|not found|not supported)|temporarily unavailable/i.test(detail);
      if (modelUnavailable) {
        switchModel = true;
        break;
      }
      if ([401, 403, 429].includes(response.status) || invalidKey) continue;
      throw new Error(lastError);
    }
    if (switchModel && modelOffset + 1 < models.length) {
      console.warn(`  Model ${model} is unavailable or busy. Trying the next configured model.`);
    }
  }
  throw new Error(`${lastError} All configured Gemini models and API keys were tried. Rerun the command to resume later.`);
}

async function translateFile(sourcePath, targetPath, keys, models) {
  const markdown = await readFile(sourcePath, "utf8");
  const { frontMatter, body } = separateFrontMatter(markdown);
  if (!body.trim()) {
    await mkdir(path.dirname(targetPath), { recursive: true });
    await writeFile(targetPath, localizeFrontMatter(frontMatter) || markdown, "utf8");
    return { requests: 0, keyIndex: 0 };
  }

  const chunks = splitIntoChunks(body);
  const checkpointPath = `${targetPath}.partial.json`;
  const sourceHash = createHash("sha256").update(markdown).digest("hex");
  let checkpoint = { sourceHash, nextChunk: 0, translations: [], keyIndex: 0, modelIndex: 0, titleTranslation: "" };
  try {
    const saved = JSON.parse(await readFile(checkpointPath, "utf8"));
    if (saved.sourceHash === sourceHash && Array.isArray(saved.translations) && saved.nextChunk === saved.translations.length) {
      checkpoint = { ...checkpoint, ...saved, modelIndex: saved.modelIndex ?? 0 };
      console.log(`  Resuming at passage ${checkpoint.nextChunk + 1}/${chunks.length}`);
    }
  } catch {
    // No usable checkpoint; start this chapter from the beginning.
  }

  const title = getFrontMatterTitle(frontMatter);
  if (title && !checkpoint.titleTranslation) {
    const titleResult = await requestTranslation(title, keys, models, checkpoint.keyIndex, checkpoint.modelIndex);
    checkpoint.titleTranslation = titleResult.translation.trim();
    checkpoint.keyIndex = titleResult.keyIndex;
    checkpoint.modelIndex = titleResult.modelIndex;
    await mkdir(path.dirname(targetPath), { recursive: true });
    await writeFile(checkpointPath, JSON.stringify(checkpoint), "utf8");
  }

  for (let index = checkpoint.nextChunk; index < chunks.length; index += 1) {
    process.stdout.write(`\r  Passage ${index + 1}/${chunks.length}`);
    const result = await requestTranslation(chunks[index], keys, models, checkpoint.keyIndex, checkpoint.modelIndex);
    checkpoint.translations.push(result.translation);
    checkpoint.nextChunk = index + 1;
    checkpoint.keyIndex = result.keyIndex;
    checkpoint.modelIndex = result.modelIndex;
    await mkdir(path.dirname(targetPath), { recursive: true });
    await writeFile(checkpointPath, JSON.stringify(checkpoint), "utf8");
  }
  process.stdout.write("\r                         \r");
  await mkdir(path.dirname(targetPath), { recursive: true });
  const bengaliFrontMatter = localizeFrontMatter(frontMatter, checkpoint.titleTranslation);
  await writeFile(targetPath, `${bengaliFrontMatter}${checkpoint.translations.join("")}`, "utf8");
  await unlink(checkpointPath).catch(() => {});
  return { requests: chunks.length + Number(Boolean(title)), keyIndex: checkpoint.keyIndex, modelIndex: checkpoint.modelIndex };
}

async function main() {
  const options = readOptions(process.argv.slice(2));
  await loadLocalEnv();
  const inputDir = path.resolve(options.input);
  const outputDir = path.resolve(options.output);
  if (inputDir === outputDir
    || outputDir.startsWith(`${inputDir}${path.sep}`)
    || inputDir.startsWith(`${outputDir}${path.sep}`)) {
    throw new Error("Output directory must be separate from the English source directory.");
  }
  if (!(await stat(inputDir).catch(() => null))?.isDirectory()) {
    throw new Error(`Input directory does not exist: ${inputDir}`);
  }

  const keys = getKeys();
  const models = getModels(options);
  const files = await findMarkdownFiles(inputDir);
  if (!files.length) throw new Error(`No Markdown files found in ${inputDir}`);

  console.log(`Found ${files.length} Markdown file(s). Gemini fallback models: ${models.join(" → ")}.`);
  console.log(`Source: ${inputDir}`);
  console.log(`Bengali output: ${outputDir}`);
  console.log(`Gemini key pool: ${keys.length} key(s).`);
  console.log("Chapter titles and prose will be translated. Existing Bengali files will be skipped.\n");

  let completed = 0;
  let skipped = 0;
  let translatedRequests = 0;
  for (const [fileIndex, sourcePath] of files.entries()) {
    const relative = path.relative(inputDir, sourcePath);
    const targetPath = path.join(outputDir, relative);
    if ((await stat(targetPath).catch(() => null))?.isFile()) {
      skipped += 1;
      console.log(`[skip] ${relative}`);
      continue;
    }

    console.log(`[${fileIndex + 1}/${files.length}] ${relative}`);
    const result = await translateFile(sourcePath, targetPath, keys, models);
    translatedRequests += result.requests || 0;
    completed += 1;
    console.log(`[done] ${relative}`);
  }

  console.log(`\nFinished: ${completed} translated file(s), ${skipped} already present, ${translatedRequests} Gemini request(s).`);
}

main().catch((error) => {
  console.error(`\nTranslation stopped: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
