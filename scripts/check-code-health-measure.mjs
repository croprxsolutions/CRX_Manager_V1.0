// Size/complexity and native-control measurement for scripts/check-code-health.mjs, with an
// optional local cache so an unchanged file is not linted and parsed again.
//
// The cache holds measurements only, never a verdict: the ratchet compares them with the baseline
// on every run. Both measurements read one file at a time (no rule here follows imports or types),
// so a file's numbers depend only on its path, its bytes and the signature below. Knip reads the
// whole program and is never cached here. Anything unexpected in the cache means a full measure.

import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import {
  SOURCE_GLOB,
  relativePath,
  sizeLintOptions,
  sortKeys,
  summarizeSizeResults,
  summarizeNativeControls,
} from './check-code-health-lib.mjs';

// Project files and installed tools that can change what a file measures.
const SIGNATURE_FILES = ['eslint.config.js', 'package-lock.json'];
const SIGNATURE_TOOLS = ['eslint', 'typescript-eslint', '@typescript-eslint/parser', '@typescript-eslint/typescript-estree', 'typescript'];
const SIGNATURE_SCRIPTS = ['check-code-health.mjs', 'check-code-health-lib.mjs', 'check-code-health-measure.mjs'];
const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));
// Signatures kept side by side, for folders that switch between branches.
const KEPT_CACHES = 8;

const firstLine = (error) => String(error?.message ?? error).split('\n')[0];
const sha = (data) => createHash('sha256').update(data).digest('hex');

function readOrEmpty(file) {
  try {
    return readFileSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

export function cacheSignature(root, node = process.version) {
  const files = [
    ...SIGNATURE_SCRIPTS.map((name) => path.join(SCRIPTS, name)),
    ...SIGNATURE_FILES.map((name) => path.join(root, name)),
    ...SIGNATURE_TOOLS.map((name) => path.join(root, 'node_modules', name, 'package.json')),
  ];
  return sha(JSON.stringify([node, process.platform, ...files.map((file) => sha(readOrEmpty(file)))])).slice(0, 32);
}

function openCache(root, directory) {
  const signature = cacheSignature(root);
  const eslintFile = path.join(directory, `${signature}.eslint.json`);
  const summaryFile = path.join(directory, `${signature}.files.json`);
  let files = {};
  try {
    const stored = JSON.parse(readFileSync(summaryFile, 'utf8'));
    // Both files must be exactly what one run wrote; a damaged or half-written one is dropped.
    if (stored.checksum !== sha(JSON.stringify(stored.files))) throw new Error('damaged');
    if (stored.eslint !== sha(readFileSync(eslintFile))) throw new Error('damaged');
    files = stored.files;
  } catch {
    rmSync(eslintFile, { force: true });
    rmSync(summaryFile, { force: true });
  }
  return { directory, eslintFile, summaryFile, files };
}

function saveCache(cache, files) {
  const temporary = `${cache.summaryFile}.${process.pid}.tmp`;
  const eslint = sha(readFileSync(cache.eslintFile));
  writeFileSync(temporary, JSON.stringify({ eslint, checksum: sha(JSON.stringify(files)), files }));
  renameSync(temporary, cache.summaryFile);
  const old = readdirSync(cache.directory)
    .filter((name) => name.endsWith('.files.json'))
    .map((name) => ({ name, time: statSync(path.join(cache.directory, name)).mtimeMs }))
    .sort((a, b) => b.time - a.time)
    .slice(KEPT_CACHES);
  for (const { name } of old) {
    rmSync(path.join(cache.directory, name), { force: true });
    rmSync(path.join(cache.directory, name.replace('.files.json', '.eslint.json')), { force: true });
  }
}

function parseSource(file, source) {
  return tseslint.parser.parseForESLint(source, { jsx: /\.[jt]sx$/.test(file), loc: true, range: true }).ast;
}

async function lint(options, cache) {
  if (cache) {
    try {
      mkdirSync(cache.directory, { recursive: true });
      const cached = new ESLint({ ...options, cache: true, cacheStrategy: 'content', cacheLocation: cache.eslintFile });
      return { results: await cached.lintFiles([SOURCE_GLOB]), cache };
    } catch (error) {
      console.warn(`Note: code-health cache not used (${firstLine(error)}).`);
      try {
        rmSync(cache.eslintFile, { force: true });
      } catch {
        // A locked file cannot stop the full measure below; its checksum drops it next run.
      }
    }
  }
  return { results: await new ESLint(options).lintFiles([SOURCE_GLOB]), cache: null };
}

// { size, nativeControls } for src/. Without `cacheDirectory` every file is measured from scratch.
export async function measureSource(root, { cacheDirectory = null, eslintOptions = {} } = {}) {
  let opened = null;
  if (cacheDirectory) {
    try {
      opened = openCache(root, cacheDirectory);
    } catch (error) {
      console.warn(`Note: code-health cache not used (${firstLine(error)}).`);
    }
  }
  const { results, cache } = await lint({ ...sizeLintOptions(root), ...eslintOptions }, opened);

  const size = {};
  const nativeControls = {};
  const files = {};
  for (const result of results) {
    const file = relativePath(root, result.filePath);
    let entry = {};
    // One read, so the hash and the parsed tree are always of the same text.
    const source = readFileSync(result.filePath, 'utf8');
    const parse = (filePath) => parseSource(filePath, source);
    if (cache) {
      const hash = sha(JSON.stringify([sha(source), result.messages]));
      entry = cache.files[file]?.hash === hash ? cache.files[file] : { hash };
      files[file] = entry;
    }
    // A file without findings adds nothing to `size`, so it is not parsed for it.
    if (result.messages.length) {
      entry.size ??= summarizeSizeResults(root, [result], parse);
      Object.assign(size, entry.size);
    }
    entry.native ??= summarizeNativeControls(root, [result.filePath], parse);
    Object.assign(nativeControls, entry.native);
  }
  if (cache) {
    try {
      saveCache(cache, files);
    } catch (error) {
      console.warn(`Note: code-health cache not saved (${firstLine(error)}).`);
    }
  }
  return { size: sortKeys(size), nativeControls: sortKeys(nativeControls) };
}
