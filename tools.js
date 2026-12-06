/**
 * Read-only tools for the advisor model.
 *
 * The advisor is a model call, not an agent, so it cannot reach the workspace on
 * its own. These three tools let it verify a claim instead of trusting the
 * transcript: `read` a file, `grep` for a pattern, `glob` for names. Every tool
 * is confined to one root directory, skips VCS and dependency trees, and caps
 * both the bytes it reads and the results it returns.
 *
 * @module dsh-advisor/tools
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, normalize, relative, resolve, sep } from 'node:path'

/** Directories never worth searching and never safe to walk by accident. */
const SKIP_DIRS = new Set(['.git', 'node_modules', '.hg', '.svn', 'dist', 'build', '.next', '.cache'])

/** Per-file read cap: a bigger file is truncated rather than sent whole. */
const MAX_FILE_BYTES = 262144
/** Per-call result caps. */
const MAX_READ_LINES = 400
const MAX_GREP_MATCHES = 80
const MAX_GLOB_RESULTS = 200
/** How many files one grep may scan. */
const MAX_SCAN_FILES = 4000
/** Binary-ish extensions that are never worth decoding. */
const SKIP_EXT = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|eot|mp[34]|zip|gz|tgz|pdf|exe|dll|node|wasm|asar|db|sqlite)$/iu

/**
 * Resolve a tool argument path inside the root, refusing escapes.
 * @param {string} root absolute workspace root.
 * @param {unknown} value the argument, possibly relative.
 * @returns {string | null} the absolute path, or null when it escapes.
 */
export function confine(root, value) {
  const wanted = typeof value === 'string' && value.trim() !== '' ? value.trim() : '.'
  const base = isAbsolute(root) ? root : resolve(root)
  const candidate = isAbsolute(wanted) ? normalize(wanted) : normalize(join(base, wanted))
  const rel = relative(base, candidate)
  if (rel === '') return base
  if (rel.startsWith('..') || rel.includes(`..${sep}`)) return null
  return candidate
}

/** @param {string} root @returns {string} the root for display. */
function displayRoot(root) {
  return isAbsolute(root) ? root : resolve(root)
}

/**
 * Convert a glob pattern into a regular expression over POSIX relative paths.
 * `**` crosses directories, `*` and `?` do not.
 * @param {string} pattern the glob.
 * @returns {RegExp} the matcher.
 */
export function globToRegExp(pattern) {
  let out = ''
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        i += 1
        if (pattern[i + 1] === '/') {
          i += 1
          out += '(?:.*/)?'
        } else {
          out += '.*'
        }
      } else {
        out += '[^/]*'
      }
    } else if (ch === '?') {
      out += '[^/]'
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      out += `\\${ch}`
    } else {
      out += ch
    }
  }
  return new RegExp(`^${out}$`, 'u')
}

/**
 * Walk a directory tree, yielding relative POSIX paths.
 * @param {string} root absolute start.
 * @param {(relative: string) => boolean} visit return false to stop early.
 * @returns {Promise<void>} when the walk finishes or stops.
 */
async function walk(root, visit) {
  const queue = ['']
  let scanned = 0
  while (queue.length > 0) {
    const rel = queue.shift()
    let entries
    try {
      entries = await readdir(rel === '' ? root : join(root, rel), { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (scanned >= MAX_SCAN_FILES) return
      const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        queue.push(childRel)
        continue
      }
      if (!entry.isFile()) continue
      scanned += 1
      if (visit(childRel) === false) return
    }
  }
}

/**
 * Run one advisor tool call.
 * @param {string} name tool name (`read`, `grep`, `glob`).
 * @param {Record<string, unknown>} args parsed arguments.
 * @param {{ root: string }} options the confined workspace.
 * @returns {Promise<{ text: string, isError: boolean }>} the observation.
 */
export async function runTool(name, args, options) {
  const root = displayRoot(options.root)
  try {
    if (name === 'read') return await readTool(root, args)
    if (name === 'grep') return await grepTool(root, args)
    if (name === 'glob') return await globTool(root, args)
    return { text: `unknown tool: ${name}`, isError: true }
  } catch (error) {
    return { text: `tool failed: ${error instanceof Error ? error.message : String(error)}`, isError: true }
  }
}

/** @returns {Promise<{ text: string, isError: boolean }>} */
async function readTool(root, args) {
  const path = confine(root, args?.path)
  if (path === null) return { text: 'refused: path is outside the workspace', isError: true }
  const info = await stat(path)
  if (info.isDirectory()) return { text: `refused: ${String(args?.path)} is a directory; use glob`, isError: true }
  if (info.size > MAX_FILE_BYTES) {
    const head = await readFile(path, { encoding: 'utf8' }).catch(() => '')
    const lines = head.slice(0, MAX_FILE_BYTES).split(/\r?\n/u)
    return { text: `（文件 ${info.size} 字节，只读前 ${MAX_FILE_BYTES}）\n${numbered(lines, 1)}`, isError: false }
  }
  const body = await readFile(path, { encoding: 'utf8' })
  const lines = body.split(/\r?\n/u)
  const offset = Number.isFinite(args?.offset) ? Math.max(1, Math.floor(args.offset)) : 1
  const limit = Number.isFinite(args?.limit) ? Math.max(1, Math.min(MAX_READ_LINES, Math.floor(args.limit))) : MAX_READ_LINES
  const slice = lines.slice(offset - 1, offset - 1 + limit)
  const tail = offset - 1 + slice.length < lines.length ? `\n…（共 ${lines.length} 行，已截断）` : ''
  return { text: numbered(slice, offset) + tail, isError: false }
}

/** @param {string[]} lines @param {number} start @returns {string} */
function numbered(lines, start) {
  return lines.map((line, index) => `${start + index}\t${line}`).join('\n')
}

/** @returns {Promise<{ text: string, isError: boolean }>} */
async function grepTool(root, args) {
  const pattern = typeof args?.pattern === 'string' ? args.pattern : ''
  if (pattern === '') return { text: 'refused: pattern is required', isError: true }
  let matcher
  try {
    matcher = new RegExp(pattern, 'u')
  } catch (error) {
    return { text: `bad pattern: ${error instanceof Error ? error.message : String(error)}`, isError: true }
  }
  const scope = confine(root, args?.path)
  if (scope === null) return { text: 'refused: path is outside the workspace', isError: true }
  const base = scope
  const matches = []
  const files = []
  await walk(base, rel => {
    if (files.length >= MAX_SCAN_FILES) return false
    if (SKIP_EXT.test(rel)) return true
    files.push(rel)
    return true
  })
  for (const rel of files) {
    if (matches.length >= MAX_GREP_MATCHES) break
    const full = join(base, rel)
    let body
    try {
      const info = await stat(full)
      if (info.size > MAX_FILE_BYTES) continue
      body = await readFile(full, { encoding: 'utf8' })
    } catch {
      continue
    }
    const lines = body.split(/\r?\n/u)
    for (let i = 0; i < lines.length && matches.length < MAX_GREP_MATCHES; i += 1) {
      matcher.lastIndex = 0
      if (!matcher.test(lines[i])) continue
      const shown = relative(root, full).split(sep).join('/')
      matches.push(`${shown}:${i + 1}: ${lines[i].slice(0, 240)}`)
    }
  }
  if (matches.length === 0) return { text: 'no matches', isError: false }
  const more = matches.length >= MAX_GREP_MATCHES ? `\n…（已达 ${MAX_GREP_MATCHES} 条上限）` : ''
  return { text: matches.join('\n') + more, isError: false }
}

/** @returns {Promise<{ text: string, isError: boolean }>} */
async function globTool(root, args) {
  const pattern = typeof args?.pattern === 'string' && args.pattern !== '' ? args.pattern : '**/*'
  const matcher = globToRegExp(pattern.split(sep).join('/'))
  const results = []
  await walk(root, rel => {
    if (results.length >= MAX_GLOB_RESULTS) return false
    if (SKIP_EXT.test(rel)) return true
    if (matcher.test(rel)) results.push(rel)
    return true
  })
  if (results.length === 0) return { text: 'no matches', isError: false }
  const more = results.length >= MAX_GLOB_RESULTS ? `\n…（已达 ${MAX_GLOB_RESULTS} 条上限）` : ''
  return { text: results.join('\n') + more, isError: false }
}

/** Tool schemas offered to the advisor model; names match {@link runTool}. */
export const ADVISOR_TOOL_SCHEMAS = [
  {
    name: 'read',
    description: 'Read a text file from the workspace. Returns numbered lines. Paths are relative to the workspace root.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', required: true, description: 'File path, relative to the workspace root.' },
        offset: { type: 'integer', description: '1-based first line to return.' },
        limit: { type: 'integer', description: `Maximum lines to return (default ${MAX_READ_LINES}).` },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'grep',
    description: 'Search file contents with a JavaScript regular expression. Returns path:line: text.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', required: true, description: 'Regular expression to match per line.' },
        path: { type: 'string', description: 'Directory to search, relative to the workspace root.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'glob',
    description: 'List files whose path matches a glob. `**` crosses directories, `*` does not.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', required: true, description: 'Glob such as src/**/*.ts.' },
      },
      additionalProperties: false,
    },
  },
]
