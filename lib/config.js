const EventEmitter = require('events')
const fs = require('fs')
const os = require('os')
const path = require('path')
const consts = require('./consts')

const DEFAULT_CONFIG = {
	folders: [],
	recursive: true,
	rescanIntervalSeconds: consts.DEFAULT_RESCAN_INTERVAL_SECONDS,
	imdbOverrides: {},
}

function normalizePath(targetPath) {
	if (!targetPath || typeof targetPath !== 'string') return ''
	const trimmed = targetPath.trim()
	if (!trimmed) return ''
	return path.resolve(trimmed)
}

function pathKey(targetPath, platform = process.platform) {
	const resolved = normalizePath(targetPath)
	return platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isPathInsideFolder(targetPath, folderPath, platform = process.platform) {
	if (!targetPath || !folderPath) return false
	const pathImpl = platform === 'win32' ? path.win32 : path.posix
	const normTarget = platform === 'win32'
		? pathImpl.resolve(targetPath).toLowerCase()
		: pathImpl.resolve(targetPath)
	const normFolder = platform === 'win32'
		? pathImpl.resolve(folderPath).toLowerCase()
		: pathImpl.resolve(folderPath)

	const rel = pathImpl.relative(normFolder, normTarget)
	return rel === '' || (!rel.startsWith('..') && !pathImpl.isAbsolute(rel))
}

function isPathInsideConfiguredFolders(targetPath, folders, platform = process.platform) {
	if (!Array.isArray(folders) || !folders.length) return false
	return folders.some(folder => isPathInsideFolder(targetPath, folder, platform))
}

function dedupeFolders(folders, platform = process.platform) {
	const seen = new Set()
	const result = []
	for (const raw of folders || []) {
		const norm = normalizePath(raw)
		if (!norm) continue
		const key = platform === 'win32' ? norm.toLowerCase() : norm
		if (seen.has(key)) continue
		seen.add(key)
		result.push(norm)
	}
	return result
}

async function getQuickShortcuts() {
	const home = os.homedir()
	const candidates = [
		{ name: 'Pasta do Usuário (Home)', path: home },
		{ name: 'Desktop', path: path.join(home, 'Desktop') },
		{ name: 'Downloads', path: path.join(home, 'Downloads') },
		{ name: 'Vídeos', path: path.join(home, 'Videos') },
	]
	if (process.platform !== 'win32') {
		candidates.push({ name: 'Raiz (/)', path: '/' })
	}

	const valid = []
	const seen = new Set()
	for (const item of candidates) {
		const key = pathKey(item.path)
		if (seen.has(key)) continue
		try {
			const stat = await fs.promises.stat(item.path)
			if (stat.isDirectory()) {
				seen.add(key)
				valid.push(item)
			}
		} catch (_) {
			// Skip missing or inaccessible shortcut
		}
	}
	return valid
}

async function listWindowsDrives() {
	const drives = []
	const checks = []
	for (let code = 65; code <= 90; code++) {
		const letter = String.fromCharCode(code)
		const root = `${letter}:\\`
		checks.push(
			fs.promises.access(root, fs.constants.R_OK)
				.then(() => ({ name: `Disco Local (${letter}:)`, path: root, isDrive: true }))
				.catch(() => null)
		)
	}
	const results = await Promise.all(checks)
	for (const r of results) {
		if (r) drives.push(r)
	}
	return drives
}

function isWindowsDriveRoot(p) {
	return /^[a-zA-Z]:[\\/]?$/.test(p)
}

async function browseDirectory(dirPath, options = {}) {
	const platform = options.platform || process.platform
	const showHidden = Boolean(options.showHidden)
	const shortcuts = await getQuickShortcuts()

	const trimmed = typeof dirPath === 'string' ? dirPath.trim() : ''

	// Empty path on Windows shows drive list; on Unix defaults to home directory
	if (!trimmed) {
		if (platform === 'win32') {
			const drives = await listWindowsDrives()
			return {
				platform,
				currentPath: '',
				parent: null,
				shortcuts,
				entries: drives,
				stats: { videos: 0, subtitles: 0 },
			}
		}
		return browseDirectory(os.homedir(), options)
	}

	const resolved = path.resolve(trimmed)
	let stat
	try {
		stat = await fs.promises.stat(resolved)
	} catch (err) {
		const error = new Error(`Não foi possível acessar a pasta "${resolved}": ${err.message}`)
		error.code = err.code || 'ENOENT'
		throw error
	}

	if (!stat.isDirectory()) {
		const error = new Error(`"${resolved}" não é uma pasta`)
		error.code = 'ENOTDIR'
		throw error
	}

	const dirents = await fs.promises.readdir(resolved, { withFileTypes: true })
	const entries = []
	let videoCount = 0
	let subtitleCount = 0

	for (const dirent of dirents) {
		const name = dirent.name
		const lower = name.toLowerCase()
		if (!showHidden && name.startsWith('.')) continue
		if (consts.IGNORED_DIR_NAMES.has(lower)) continue

		const fullPath = path.join(resolved, name)
		let isDir = dirent.isDirectory()
		if (!isDir && dirent.isSymbolicLink()) {
			try {
				isDir = (await fs.promises.stat(fullPath)).isDirectory()
			} catch (_) {
				isDir = false
			}
		}

		if (isDir) {
			entries.push({
				name,
				path: fullPath,
				isDrive: false,
			})
		} else if (!consts.TEMP_DOWNLOAD_EXTENSIONS.test(name)) {
			if (consts.VIDEO_EXTENSIONS.test(name)) videoCount++
			else if (consts.SUBTITLE_EXTENSIONS.test(name)) subtitleCount++
		}
	}

	entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }))

	let parent = path.dirname(resolved)
	if (platform === 'win32' && isWindowsDriveRoot(resolved)) {
		parent = '' // Navigate back to drive roots
	} else if (parent === resolved) {
		parent = null
	}

	return {
		platform,
		currentPath: resolved,
		parent,
		shortcuts,
		entries,
		stats: {
			videos: videoCount,
			subtitles: subtitleCount,
		},
	}
}

class ConfigManager extends EventEmitter {
	constructor(configPath, initialFolders = []) {
		super()
		this.configPath = path.resolve(configPath || path.join(process.cwd(), 'config.json'))
		this.initialFolders = dedupeFolders(initialFolders)
		this.data = {
			...DEFAULT_CONFIG,
			folders: [...this.initialFolders],
			imdbOverrides: {},
		}
	}

	async load() {
		try {
			const raw = await fs.promises.readFile(this.configPath, 'utf8')
			const parsed = JSON.parse(raw)
			const folders = dedupeFolders([
				...(Array.isArray(parsed.folders) ? parsed.folders : []),
				...this.initialFolders,
			])
			this.data = {
				folders,
				recursive: parsed.recursive !== false,
				rescanIntervalSeconds: Number.isFinite(parsed.rescanIntervalSeconds) && parsed.rescanIntervalSeconds >= 5
					? Math.floor(parsed.rescanIntervalSeconds)
					: consts.DEFAULT_RESCAN_INTERVAL_SECONDS,
				imdbOverrides: (parsed.imdbOverrides && typeof parsed.imdbOverrides === 'object')
					? { ...parsed.imdbOverrides }
					: {},
			}
		} catch (err) {
			if (err.code !== 'ENOENT') {
				console.error('[config] Erro ao ler config.json, usando padrão:', err.message)
			}
			this.data = {
				...DEFAULT_CONFIG,
				folders: [...this.initialFolders],
				imdbOverrides: {},
			}
		}
		return this.get()
	}

	async save() {
		const dir = path.dirname(this.configPath)
		await fs.promises.mkdir(dir, { recursive: true })
		const payload = JSON.stringify(this.data, null, 2) + '\n'
		const tmpPath = `${this.configPath}.${process.pid}.tmp`
		try {
			await fs.promises.writeFile(tmpPath, payload, 'utf8')
			await fs.promises.rename(tmpPath, this.configPath)
		} catch (_) {
			try {
				await fs.promises.unlink(tmpPath)
			} catch (__) {}
			await fs.promises.writeFile(this.configPath, payload, 'utf8')
		}
	}

	get() {
		return {
			folders: [...this.data.folders],
			recursive: this.data.recursive,
			rescanIntervalSeconds: this.data.rescanIntervalSeconds,
			imdbOverrides: { ...this.data.imdbOverrides },
		}
	}

	async update(patch = {}) {
		if (Array.isArray(patch.folders)) {
			this.data.folders = dedupeFolders(patch.folders)
		}
		if (typeof patch.recursive === 'boolean') {
			this.data.recursive = patch.recursive
		}
		if (Number.isFinite(patch.rescanIntervalSeconds) && patch.rescanIntervalSeconds >= 5) {
			this.data.rescanIntervalSeconds = Math.floor(patch.rescanIntervalSeconds)
		}
		if (patch.imdbOverrides && typeof patch.imdbOverrides === 'object') {
			this.data.imdbOverrides = { ...patch.imdbOverrides }
		}
		await this.save()
		const snapshot = this.get()
		this.emit('change', snapshot)
		return snapshot
	}

	async addFolder(folderPath) {
		const norm = normalizePath(folderPath)
		if (!norm) throw new Error('Caminho da pasta não pode estar vazio')
		const stat = await fs.promises.stat(norm)
		if (!stat.isDirectory()) throw new Error(`"${norm}" não é uma pasta`)
		return this.update({ folders: [...this.data.folders, norm] })
	}

	async removeFolder(folderPath) {
		const targetKey = pathKey(folderPath)
		const remaining = this.data.folders.filter(f => pathKey(f) !== targetKey)
		return this.update({ folders: remaining })
	}

	getImdbOverride(filePath) {
		const overrides = this.data.imdbOverrides || {}
		const norm = normalizePath(filePath)
		if (overrides[norm]) return overrides[norm]
		const key = pathKey(norm)
		for (const [k, v] of Object.entries(overrides)) {
			if (pathKey(k) === key) return v
		}
		return null
	}

	async setImdbOverride(filePath, override) {
		const norm = normalizePath(filePath)
		if (!norm) throw new Error('Caminho do arquivo inválido')
		const next = { ...this.data.imdbOverrides }
		// Remove case-variant duplicates on Windows
		const key = pathKey(norm)
		for (const existingKey of Object.keys(next)) {
			if (pathKey(existingKey) === key) delete next[existingKey]
		}
		if (!override || !override.imdbId) {
			return this.update({ imdbOverrides: next })
		}
		const cleanImdb = String(override.imdbId).trim().toLowerCase()
		if (!/^tt\d{5,12}$/.test(cleanImdb)) {
			throw new Error('IMDb ID inválido (formato esperado: tt1234567)')
		}
		const cleanType = override.type === 'series' ? 'series' : 'movie'
		const entry = {
			imdbId: cleanImdb,
			type: cleanType,
		}
		if (override.name && String(override.name).trim()) {
			entry.name = String(override.name).trim()
		}
		if (cleanType === 'series' && Number.isInteger(Number(override.season)) && Number(override.season) > 0) {
			entry.season = Number(override.season)
		}
		if (cleanType === 'series' && Number.isInteger(Number(override.episode)) && Number(override.episode) > 0) {
			entry.episode = Number(override.episode)
		}
		next[norm] = entry
		return this.update({ imdbOverrides: next })
	}

	async removeImdbOverride(filePath) {
		return this.setImdbOverride(filePath, null)
	}
}

module.exports = {
	ConfigManager,
	DEFAULT_CONFIG,
	browseDirectory,
	dedupeFolders,
	getQuickShortcuts,
	isPathInsideFolder,
	isPathInsideConfiguredFolders,
	normalizePath,
	pathKey,
}
