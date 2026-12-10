import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { stripVTControlCharacters } from 'node:util'

export interface SafeCatalogBytes {
  readonly bytes: Buffer
  readonly text: string
  readonly sha256: string
}

/** Reads a project file with no-follow, nonblocking, bounded UTF-8 checks. */
export function readSafeCatalog(
  root: string,
  filename: string,
  limit: number,
  fail: (message: string) => never
): SafeCatalogBytes {
  if (!(fs.constants.O_NOFOLLOW > 0) || !(fs.constants.O_NONBLOCK > 0)) {
    fail('No-follow nonblocking catalog reads are unsupported on this platform')
  }
  let fd: number
  try {
    fd = fs.openSync(
      path.join(fs.realpathSync(root), filename),
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
    )
  } catch {
    fail(`Cannot open ${filename} as a no-follow regular file`)
  }
  let bytes: Buffer
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.size > limit) fail(`Catalog must be a regular file of at most ${Math.floor(limit / 1024)} KiB`)
    const buffer = Buffer.alloc(limit + 1)
    let length = 0
    while (length < buffer.length) {
      const count = fs.readSync(fd, buffer, length, buffer.length - length, null)
      if (count === 0) break
      length += count
    }
    if (length > limit) fail(`Catalog exceeds ${Math.floor(limit / 1024)} KiB`)
    bytes = buffer.subarray(0, length)
  } catch (error) {
    if (error instanceof Error && (error.name === 'TasteError' || error.name === 'PlaybookError')) throw error
    fail(`Cannot read ${filename}`)
  } finally {
    fs.closeSync(fd)
  }
  const text = bytes.toString('utf8')
  if (!Buffer.from(text, 'utf8').equals(bytes)) fail('Catalog must contain valid UTF-8')
  return {
    bytes,
    text,
    sha256: createHash('sha256').update(bytes).digest('hex')
  }
}

export function safeTerminalText(text: string): string {
  return stripVTControlCharacters(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
}

export function formatTerminalText(text: string): string {
  const safe = safeTerminalText(text)
  return safe === text ? safe : `[Cronus Display] Terminal controls removed; inspect JSON for canonical metadata.\n${safe}`
}

export function formatTerminalJSON(value: unknown, space = 2): string {
  const json = JSON.stringify(value, null, space)
  if (json === undefined) throw new TypeError('Cannot serialize JSON value')
  return json.replace(/[\u007f-\u009f]/g, character =>
    `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`)
}
