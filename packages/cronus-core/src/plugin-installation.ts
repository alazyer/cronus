import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { atomicJSON, readJSON } from './native/storage.js'
import { isRecord, NativeDeliveryError, requireString } from './native/contracts.js'

export interface PluginFile {
  path: string
  content: string
}

interface InstallationRecord {
  schemaVersion: 1
  files: { path: string; digest: string }[]
}

export interface InstallationPreview {
  action: 'install' | 'uninstall'
  apply: boolean
  files: string[]
  changed: boolean
}

function hash(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

function readRecord(filename: string): InstallationRecord | undefined {
  if (!fs.existsSync(filename)) return undefined
  const data = readJSON(filename)
  if (!isRecord(data) || data.schemaVersion !== 1 || !Array.isArray(data.files)) {
    throw new NativeDeliveryError('INVALID_INSTALLATION', 'Unsupported installation record')
  }
  return {
    schemaVersion: 1,
    files: data.files.map((file: unknown) => {
      if (!isRecord(file)) throw new NativeDeliveryError('INVALID_INSTALLATION', 'Invalid installed file')
      return { path: requireString(file.path, 'file.path'), digest: requireString(file.digest, 'file.digest') }
    })
  }
}

function noSymlink(filename: string): void {
  let current = path.resolve(filename)
  while (true) {
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) {
      throw new NativeDeliveryError('INSTALL_CONFLICT', `Refusing symlinked installation target: ${filename}`)
    }
    const parent = path.dirname(current)
    if (parent === current) return
    current = parent
  }
}

function assertOwned(files: InstallationRecord['files']): void {
  for (const file of files) {
    noSymlink(file.path)
    if (!fs.existsSync(file.path) || hash(fs.readFileSync(file.path, 'utf8')) !== file.digest) {
      throw new NativeDeliveryError('INSTALL_CONFLICT', `Installed file changed or disappeared: ${file.path}; preserve user changes and resolve manually`)
    }
  }
}

function lock(filename: string): () => void {
  fs.mkdirSync(path.dirname(filename), { recursive: true })
  try {
    fs.mkdirSync(filename)
  } catch (error) {
    if (isRecord(error) && error.code === 'EEXIST') throw new NativeDeliveryError('INSTALL_CONFLICT', 'Another installation is active or needs recovery')
    throw error
  }
  return () => fs.rmdirSync(filename)
}

export function installPluginFiles(
  files: PluginFile[], recordPath: string, apply = false
): InstallationPreview {
  noSymlink(recordPath)
  const normalized = files.map(file => ({ path: path.resolve(file.path), content: file.content }))
  if (normalized.length === 0 || new Set(normalized.map(f => f.path)).size !== normalized.length) {
    throw new NativeDeliveryError('INVALID_INSTALLATION', 'Installation requires unique explicit files')
  }
  const inspect = (): { previous: InstallationRecord | undefined; changed: boolean } => {
    const previous = readRecord(recordPath)
    if (previous) {
      if (previous.files.length !== normalized.length || previous.files.some(f => !normalized.some(n => n.path === f.path))) {
        throw new NativeDeliveryError('INSTALL_CONFLICT', 'Installation layout changed; uninstall the previous layout first')
      }
      assertOwned(previous.files)
    }
    for (const file of normalized) {
      noSymlink(file.path)
      if (!previous && fs.existsSync(file.path)) {
        throw new NativeDeliveryError('INSTALL_CONFLICT', `Target already exists and is not owned by Cronus: ${file.path}`)
      }
    }
    return {
      previous,
      changed: !previous || normalized.some(f => previous.files.find(p => p.path === f.path)?.digest !== hash(f.content))
    }
  }
  const inspected = inspect()
  const preview: InstallationPreview = { action: 'install', apply, files: normalized.map(f => f.path), changed: inspected.changed }
  if (!apply || !inspected.changed) return preview
  const unlock = lock(`${recordPath}.lock`)
  const backups = new Map<string, string>()
  const created: string[] = []
  const temps: string[] = []
  try {
    const current = inspect()
    if (!current.changed) return { ...preview, changed: false }
    for (const file of normalized) {
      if (fs.existsSync(file.path)) backups.set(file.path, fs.readFileSync(file.path, 'utf8'))
      else created.push(file.path)
      fs.mkdirSync(path.dirname(file.path), { recursive: true })
      const temp = `${file.path}.cronus-install.tmp`
      fs.writeFileSync(temp, file.content, { flag: 'wx', mode: 0o600 })
      temps.push(temp)
      fs.renameSync(temp, file.path)
    }
    atomicJSON(recordPath, {
      schemaVersion: 1, files: normalized.map(file => ({ path: file.path, digest: hash(file.content) }))
    })
    return preview
  } catch (error) {
    for (const temp of temps) if (fs.existsSync(temp)) fs.unlinkSync(temp)
    for (const file of normalized) {
      if (!fs.existsSync(file.path) || hash(fs.readFileSync(file.path, 'utf8')) !== hash(file.content)) continue
      const backup = backups.get(file.path)
      if (backup !== undefined) fs.writeFileSync(file.path, backup)
      else if (created.includes(file.path)) fs.unlinkSync(file.path)
    }
    throw error
  } finally {
    unlock()
  }
}

export function uninstallPluginFiles(recordPath: string, expectedFiles: string[], apply = false): InstallationPreview {
  noSymlink(recordPath)
  const record = readRecord(recordPath)
  if (!record) return { action: 'uninstall', apply, files: [], changed: false }
  const expected = expectedFiles.map(filename => path.resolve(filename))
  if (record.files.length !== expected.length || record.files.some(file => !expected.includes(file.path))) {
    throw new NativeDeliveryError('INSTALL_CONFLICT', 'Recorded file layout does not match the selected host installation')
  }
  assertOwned(record.files)
  const preview: InstallationPreview = { action: 'uninstall', apply, files: record.files.map(f => f.path), changed: true }
  if (!apply) return preview
  const unlock = lock(`${recordPath}.lock`)
  const removed: { path: string; content: string }[] = []
  try {
    const current = readRecord(recordPath)
    if (!current) throw new NativeDeliveryError('INSTALL_CONFLICT', 'Installation record changed')
    assertOwned(current.files)
    if (JSON.stringify(current) !== JSON.stringify(record)) throw new NativeDeliveryError('INSTALL_CONFLICT', 'Installation record changed')
    for (const file of current.files) {
      const content = fs.readFileSync(file.path, 'utf8')
      fs.unlinkSync(file.path)
      removed.push({ path: file.path, content })
    }
    fs.unlinkSync(recordPath)
    return preview
  } catch (error) {
    for (const file of removed) {
      if (!fs.existsSync(file.path)) fs.writeFileSync(file.path, file.content, { flag: 'wx', mode: 0o600 })
    }
    throw error
  } finally {
    unlock()
  }
}
