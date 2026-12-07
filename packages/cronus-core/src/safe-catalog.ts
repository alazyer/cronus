import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

export interface SafeCatalogBytes {
  readonly bytes: Buffer
  readonly text: string
  readonly sha256: string
}

/** Reads a single project-root JSON catalog with no-follow, nonblocking, bounded UTF-8 checks. */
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
