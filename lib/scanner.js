const EventEmitter = require('events')
const fs = require('fs')
const path = require('path')
const consts = require('./consts')
const { pathKey, isPathInsideConfiguredFolders } = require('./config')
const { computeOpenSubtitlesHash } = require('./oshash')
const { findLocalSubtitlesForVideo } = require('./subtitles')
const { clearNegativeLookupCache } = require('./imdbResolver')
const indexer = require('./indexer')
const mapEntryToMeta = require('./mapEntryToMeta')

const CACHE_VERSION = 2

async function runWithConcurrency(items, concurrency, worker) {
	if (!items.length) return []
	const limit = Math.max(1, Math.min(Number(concurrency) || 6, items.length))
	const results = new Array(items.length)
	let nextIndex = 0

	async function runWorker() {
		while (true) {
			const idx = nextIndex++
			if (idx >= items.length) break
			results[idx] = await worker(items[idx], idx)
		}
	}

	const workers = []
	for (let i = 0; i < limit; i++) {
		workers.push(runWorker())
	}
	await Promise.all(workers)
	return results
}

function getVideoId(file) {
	if (!file.imdb_id) return consts.PREFIX_LOCAL_FILE + file.id
	if (file.type === 'series' && file.season && file.episode) {
		return `${file.imdb_id}:${file.season}:${file.episode}`
	}
	return file.imdb_id
}

function overrideSignature(override) {
	return override ? JSON.stringify(override) : ''
}

async function walkFolder(rootDir, recursive, state) {
	let realRoot
	try {
		realRoot = await fs.promises.realpath(rootDir)
	} catch (_) {
		return
	}

	const queue = [{ dir: path.resolve(rootDir), real: realRoot, depth: 0 }]

	while (queue.length > 0 && state.totalFiles < consts.MAX_INDEXED) {
		const current = queue.shift()
		if (state.visitedRealDirs.has(current.real)) continue
		state.visitedRealDirs.add(current.real)
		state.watchedDirs.add(current.dir)

		let dirents
		try {
			dirents = await fs.promises.readdir(current.dir, { withFileTypes: true })
		} catch (_) {
			continue
		}

		for (const d of dirents) {
			if (state.totalFiles >= consts.MAX_INDEXED) break
			const name = d.name
			const lower = name.toLowerCase()
			if (name.startsWith('.')) continue

			const fullPath = path.join(current.dir, name)
			let isDir = d.isDirectory()
			let isFile = d.isFile()

			if (!isDir && !isFile && d.isSymbolicLink()) {
				try {
					const stat = await fs.promises.stat(fullPath)
					isDir = stat.isDirectory()
					isFile = stat.isFile()
				} catch (_) {
					continue
				}
			}

			if (isDir) {
				if (!recursive) continue
				if (consts.IGNORED_DIR_NAMES.has(lower)) continue
				if (consts.SUBTITLE_DIR_NAMES.has(lower)) continue
				try {
					const realSub = await fs.promises.realpath(fullPath)
					if (!state.visitedRealDirs.has(realSub)) {
						queue.push({ dir: fullPath, real: realSub, depth: current.depth + 1 })
					}
				} catch (_) {
					// Ignore broken symlink
				}
			} else if (isFile) {
				if (consts.TEMP_DOWNLOAD_EXTENSIONS.test(name)) continue
				if (consts.VIDEO_EXTENSIONS.test(name)) {
					state.totalFiles++
					const dirKey = pathKey(current.dir)
					if (!state.videosByDir.has(dirKey)) state.videosByDir.set(dirKey, [])
					state.videosByDir.get(dirKey).push(fullPath)
				} else if (consts.TORRENT_EXTENSION.test(name)) {
					state.totalFiles++
					state.torrentPaths.push(fullPath)
				}
			}
		}
	}
}

class LibraryScanner extends EventEmitter {
	constructor(configManager, options = {}) {
		super()
		this.configManager = configManager
		this.options = {
			enableOnlineLookup: options.enableOnlineLookup !== false,
			watch: options.watch !== false,
			debounceMs: typeof options.debounceMs === 'number' ? options.debounceMs : 1200,
			persistCache: options.persistCache !== false,
			scanConcurrency: Number(options.scanConcurrency) > 0 ? Number(options.scanConcurrency) : 6,
			fetchFn: options.fetchFn,
			nameToImdbFn: options.nameToImdbFn,
		}

		this.cachePath = options.cachePath || (
			configManager && configManager.configPath
				? path.join(path.dirname(configManager.configPath), 'library-cache.json')
				: null
		)

		this.videosById = new Map()
		this.videosByPath = new Map()
		this.subtitlesById = new Map()
		this.torrentsByPath = new Map()
		this.torrentsByItemId = new Map()
		this.metaCache = new Map()

		this._watchers = []
		this._debounceTimer = null
		this._periodicTimer = null
		this._scanPromise = null
		this._rescanPending = false
		this._rescanPendingOptions = null
		this._cacheSavePromise = null
		this._stopped = false

		this.isScanning = false
		this.hydratedFromCache = false
		this.hasCompletedInitialScan = false
		this.lastScanAt = null
		this.lastScanDurationMs = 0
		this.lastScanError = null

		this._onConfigChange = () => {
			this.refreshWatchers()
			this.scheduleRescan(150)
		}
		if (this.configManager && typeof this.configManager.on === 'function') {
			this.configManager.on('change', this._onConfigChange)
		}
	}

	async hydrateFromCache() {
		if (!this.options.persistCache || !this.cachePath) return false
		try {
			const raw = await fs.promises.readFile(this.cachePath, 'utf8')
			const parsed = JSON.parse(raw)
			if (!parsed || parsed.version !== CACHE_VERSION) return false

			const cfg = this.configManager.get()
			const nextVideosById = new Map()
			const nextVideosByPath = new Map()
			const nextSubtitlesById = new Map()

			if (Array.isArray(parsed.videos)) {
				for (const item of parsed.videos) {
					if (!item || !item.id || !item.path) continue
					if (!isPathInsideConfiguredFolders(item.path, cfg.folders)) continue
					const manualOverride = this.configManager.getImdbOverride(item.path)
					const overrideSig = overrideSignature(manualOverride)
					if (item._overrideSig !== overrideSig) continue

					const resolved = path.resolve(item.path)
					const pKey = pathKey(resolved)
					const record = Object.assign({}, item, {
						path: resolved,
						dateModified: item.dateModified ? new Date(item.dateModified) : undefined,
						subtitles: Array.isArray(item.subtitles) ? item.subtitles : [],
					})
					nextVideosById.set(record.id, record)
					nextVideosByPath.set(pKey, record)
					for (const sub of record.subtitles) {
						if (sub && sub.id) {
							nextSubtitlesById.set(sub.id, Object.assign({}, sub, { videoId: record.id }))
						}
					}
				}
			}

			if (Array.isArray(parsed.metaCache)) {
				for (const entry of parsed.metaCache) {
					if (Array.isArray(entry) && entry.length === 2 && entry[0] && entry[1]) {
						this.metaCache.set(entry[0], entry[1])
					}
				}
			}

			if (nextVideosById.size > 0) {
				this.videosById = nextVideosById
				this.videosByPath = nextVideosByPath
				this.subtitlesById = nextSubtitlesById
				this.hydratedFromCache = true
				return true
			}
			return false
		} catch (_) {
			return false
		}
	}

	async _saveCache() {
		if (this._stopped || !this.options.persistCache || !this.cachePath) return
		const payloadObj = {
			version: CACHE_VERSION,
			savedAt: new Date().toISOString(),
			videos: Array.from(this.videosById.values()),
			metaCache: Array.from(this.metaCache.entries()),
		}
		const payload = JSON.stringify(payloadObj)
		const targetPath = this.cachePath
		const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`

		const writeOp = async () => {
			try {
				await fs.promises.mkdir(path.dirname(targetPath), { recursive: true })
				try {
					await fs.promises.writeFile(tmpPath, payload, 'utf8')
					await fs.promises.rename(tmpPath, targetPath)
				} catch (_) {
					try {
						await fs.promises.unlink(tmpPath)
					} catch (__) {}
					await fs.promises.writeFile(targetPath, payload, 'utf8')
				}
			} catch (_) {
				// Non-fatal: cache persistence is best-effort
			}
		}

		this._cacheSavePromise = (this._cacheSavePromise || Promise.resolve()).then(writeOp, writeOp)
		return this._cacheSavePromise
	}

	async waitForReady(timeoutMs = 4000) {
		if (this.videosById.size > 0 || this.hasCompletedInitialScan) return
		if (!this._scanPromise) return
		let timer
		try {
			await Promise.race([
				this._scanPromise.catch(() => {}),
				new Promise(resolve => {
					timer = setTimeout(resolve, timeoutMs)
					if (typeof timer.unref === 'function') timer.unref()
				}),
			])
		} finally {
			if (timer) clearTimeout(timer)
		}
	}

	async start() {
		if (this.options.watch) {
			this.refreshWatchers()
			this._startPeriodicTimer()
		}
		await this.rescan()
	}

	stop() {
		this._stopped = true
		if (this.configManager && typeof this.configManager.off === 'function') {
			this.configManager.off('change', this._onConfigChange)
		}
		if (this._debounceTimer) {
			clearTimeout(this._debounceTimer)
			this._debounceTimer = null
		}
		if (this._periodicTimer) {
			clearInterval(this._periodicTimer)
			this._periodicTimer = null
		}
		this._closeWatchers()
	}

	_startPeriodicTimer() {
		if (this._periodicTimer) clearInterval(this._periodicTimer)
		const cfg = this.configManager.get()
		const intervalMs = Math.max(5, cfg.rescanIntervalSeconds || consts.DEFAULT_RESCAN_INTERVAL_SECONDS) * 1000
		this._periodicTimer = setInterval(() => {
			this.rescan().catch(err => console.error('[scanner] Erro no rescan periódico:', err.message))
		}, intervalMs)
		if (typeof this._periodicTimer.unref === 'function') {
			this._periodicTimer.unref()
		}
	}

	_closeWatchers() {
		for (const w of this._watchers) {
			try {
				w.close()
			} catch (_) {}
		}
		this._watchers = []
	}

	refreshWatchers() {
		if (!this.options.watch) return
		this._closeWatchers()
		this._startPeriodicTimer()

		const cfg = this.configManager.get()
		for (const folder of cfg.folders) {
			try {
				if (!fs.existsSync(folder)) continue
				let watcher
				try {
					watcher = fs.watch(folder, { recursive: cfg.recursive }, () => {
						this.scheduleRescan()
					})
				} catch (_) {
					// Fallback on platforms/filesystems without recursive watch
					watcher = fs.watch(folder, () => {
						this.scheduleRescan()
					})
				}
				watcher.on('error', () => {
					// Folder may have been moved/unmounted (e.g. external drive)
				})
				this._watchers.push(watcher)
			} catch (_) {
				// Ignore unreadable folders; periodic rescan will pick them up once available
			}
		}
	}

	scheduleRescan(delayMs) {
		const wait = typeof delayMs === 'number' ? delayMs : this.options.debounceMs
		if (this._debounceTimer) clearTimeout(this._debounceTimer)
		this._debounceTimer = setTimeout(() => {
			this._debounceTimer = null
			this.rescan().catch(err => console.error('[scanner] Erro ao re-escanear:', err.message))
		}, wait)
		if (typeof this._debounceTimer.unref === 'function') {
			this._debounceTimer.unref()
		}
	}

	async rescan(scanOptions = {}) {
		if (this._scanPromise) {
			this._rescanPending = true
			if (scanOptions && scanOptions.retryUnmatched) {
				this._rescanPendingOptions = Object.assign({}, this._rescanPendingOptions, scanOptions)
			}
			return this._scanPromise
		}

		this._scanPromise = this._performScan(scanOptions)
		try {
			return await this._scanPromise
		} finally {
			this._scanPromise = null
			if (this._rescanPending) {
				const pendingOpts = this._rescanPendingOptions || {}
				this._rescanPending = false
				this._rescanPendingOptions = null
				if (pendingOpts.retryUnmatched) {
					this.rescan(pendingOpts).catch(err => console.error('[scanner] Erro ao re-escanear:', err.message))
				} else {
					this.scheduleRescan(200)
				}
			}
		}
	}

	async _performScan(scanOptions = {}) {
		const startedAt = Date.now()
		const retryUnmatched = Boolean(scanOptions && scanOptions.retryUnmatched)
		this.isScanning = true
		this.lastScanError = null

		if (retryUnmatched) {
			clearNegativeLookupCache()
		}

		try {
			const cfg = this.configManager.get()
			const walkState = {
				visitedRealDirs: new Set(),
				watchedDirs: new Set(),
				videosByDir: new Map(),
				torrentPaths: [],
				totalFiles: 0,
			}

			for (const folder of cfg.folders) {
				await walkFolder(folder, cfg.recursive, walkState)
			}

			const nextVideosById = new Map()
			const nextVideosByPath = new Map()
			const nextSubtitlesById = new Map()
			const nextTorrentsByPath = new Map()
			const nextTorrentsByItemId = new Map()

			// Flatten video tasks while preserving exact siblingVideoCount per directory
			const videoTasks = []
			for (const videoPaths of walkState.videosByDir.values()) {
				const siblingVideoCount = videoPaths.length
				for (const fPath of videoPaths) {
					videoTasks.push({ fPath, siblingVideoCount })
				}
			}

			const videoRecords = await runWithConcurrency(
				videoTasks,
				this.options.scanConcurrency,
				async ({ fPath, siblingVideoCount }) => {
					const resolved = path.resolve(fPath)
					const pKey = pathKey(resolved)
					let stat
					try {
						stat = await fs.promises.stat(resolved)
					} catch (_) {
						return null
					}

					const manualOverride = this.configManager.getImdbOverride(resolved)
					const overrideSig = overrideSignature(manualOverride)
					const existing = this.videosByPath.get(pKey)

					const canReuse = existing &&
						existing.length === stat.size &&
						existing.mtimeMs === stat.mtimeMs &&
						existing._overrideSig === overrideSig &&
						existing._siblingVideoCount === siblingVideoCount &&
						!existing._lookupFailed &&
						!(retryUnmatched && !existing.imdb_id)

					let fileRecord
					if (canReuse) {
						// File unchanged — still refresh local subtitles quickly in case .srt files were added
						const freshSubs = await findLocalSubtitlesForVideo(resolved, siblingVideoCount).catch(() => existing.subtitles || [])
						fileRecord = Object.assign({}, existing, { subtitles: freshSubs })
					} else {
						const entry = await indexer.indexVideoFile(resolved, {
							siblingVideoCount,
							manualOverride,
							enableOnlineLookup: this.options.enableOnlineLookup,
							fetchFn: this.options.fetchFn,
							nameToImdbFn: this.options.nameToImdbFn,
						})
						if (!entry || !entry.files || !entry.files.length) return null
						fileRecord = Object.assign({}, entry.files[0], {
							itemId: entry.itemId,
							mediaType: entry.mediaType,
							_overrideSig: overrideSig,
							_siblingVideoCount: siblingVideoCount,
						})
					}

					return { pKey, fileRecord }
				}
			)

			for (const item of videoRecords) {
				if (!item) continue
				const { pKey, fileRecord } = item
				nextVideosById.set(fileRecord.id, fileRecord)
				nextVideosByPath.set(pKey, fileRecord)

				for (const sub of fileRecord.subtitles || []) {
					nextSubtitlesById.set(sub.id, Object.assign({}, sub, { videoId: fileRecord.id }))
				}
			}

			// Process local .torrent files
			for (const tPath of walkState.torrentPaths) {
				const resolved = path.resolve(tPath)
				const pKey = pathKey(resolved)
				let stat
				try {
					stat = await fs.promises.stat(resolved)
				} catch (_) {
					continue
				}
				const existing = this.torrentsByPath.get(pKey)
				let entry
				if (existing && existing._mtimeMs === stat.mtimeMs && existing._size === stat.size) {
					entry = existing
				} else {
					try {
						const indexed = await indexer.indexTorrentFile(resolved, {
							enableOnlineLookup: this.options.enableOnlineLookup,
							fetchFn: this.options.fetchFn,
							nameToImdbFn: this.options.nameToImdbFn,
						})
						if (!indexed || !indexed.itemId || !indexed.files || !indexed.files.length) continue
						entry = Object.assign({}, indexed, {
							filePath: resolved,
							_mtimeMs: stat.mtimeMs,
							_size: stat.size,
						})
					} catch (_) {
						continue
					}
				}
				nextTorrentsByPath.set(pKey, entry)
				nextTorrentsByItemId.set(entry.itemId, entry)
			}

			this.videosById = nextVideosById
			this.videosByPath = nextVideosByPath
			this.subtitlesById = nextSubtitlesById
			this.torrentsByPath = nextTorrentsByPath
			this.torrentsByItemId = nextTorrentsByItemId

			this.hasCompletedInitialScan = true
			this.lastScanAt = new Date().toISOString()
			this.lastScanDurationMs = Date.now() - startedAt

			// Persist disk cache for instant next boot
			await this._saveCache()

			// Warm Cinemeta cache in background for IMDb-recognized items
			if (this.options.enableOnlineLookup && !this._stopped) {
				this._warmMetaCache().catch(() => {})
			}

			this.emit('scan', this.getSummary())
			return this.getSummary()
		} catch (err) {
			this.lastScanError = err.message || String(err)
			throw err
		} finally {
			this.isScanning = false
		}
	}

	async _warmMetaCache() {
		const seen = new Set()
		const toFetch = []
		for (const video of this.videosById.values()) {
			if (!video.imdb_id) continue
			const key = `${video.type}:${video.imdb_id}`
			if (seen.has(key) || this.metaCache.has(key)) continue
			seen.add(key)
			toFetch.push({ key, video })
		}
		if (!toFetch.length) return

		let added = 0
		await runWithConcurrency(toFetch, 4, async ({ key, video }) => {
			try {
				const meta = await mapEntryToMeta({
					itemId: video.imdb_id,
					name: video.parsedName || video.name,
					files: [video],
				}, {
					type: video.type,
					id: video.imdb_id,
					fetchFn: this.options.fetchFn,
				})
				if (meta) {
					this.metaCache.set(key, meta)
					added++
				}
			} catch (_) {}
		})

		if (added > 0) {
			await this._saveCache()
		}
	}

	/**
	 * Verifies file stats just before streaming; if the file grew/changed since the last scan
	 * (e.g. torrent just finished downloading), recomputes OSHash and refreshes local subtitles on the fly.
	 */
	async ensureFreshFile(fileRecord) {
		if (!fileRecord) return null
		let stat
		try {
			stat = await fs.promises.stat(fileRecord.path)
		} catch (_) {
			return null
		}

		const changed = stat.size !== fileRecord.length || stat.mtimeMs !== fileRecord.mtimeMs
		if (changed) {
			const hashRes = await computeOpenSubtitlesHash(fileRecord.path).catch(() => ({ hash: null, size: stat.size }))
			fileRecord.length = hashRes.size
			fileRecord.mtimeMs = stat.mtimeMs
			fileRecord.dateModified = stat.mtime
			fileRecord.videoHash = hashRes.hash
		}

		// Always refresh local subtitles quickly so newly dropped .srt files appear immediately
		const freshSubs = await findLocalSubtitlesForVideo(fileRecord.path, fileRecord._siblingVideoCount || 1)
			.catch(() => fileRecord.subtitles || [])
		fileRecord.subtitles = freshSubs
		for (const sub of freshSubs) {
			this.subtitlesById.set(sub.id, Object.assign({}, sub, { videoId: fileRecord.id }))
		}

		return fileRecord
	}

	isAuthorizedFile(filePath) {
		const cfg = this.configManager.get()
		return isPathInsideConfiguredFolders(filePath, cfg.folders)
	}

	getVideoById(fileId) {
		return this.videosById.get(fileId) || null
	}

	getSubtitleById(subId) {
		return this.subtitlesById.get(subId) || null
	}

	getTorrentByItemId(itemId) {
		return this.torrentsByItemId.get(itemId) || null
	}

	getVideosForCatalog(catalogType, search) {
		const query = search ? String(search).trim().toLowerCase() : ''
		const matchesQuery = name => !query || String(name || '').toLowerCase().includes(query)

		if (catalogType === 'movie' || catalogType === 'series') {
			const grouped = new Map()
			for (const video of this.videosById.values()) {
				if (!video.imdb_id || video.type !== catalogType) continue
				if (!grouped.has(video.imdb_id)) {
					grouped.set(video.imdb_id, [])
				}
				grouped.get(video.imdb_id).push(video)
			}

			const metas = []
			for (const [imdbId, files] of grouped.entries()) {
				const cached = this.metaCache.get(`${catalogType}:${imdbId}`)
				const first = files[0]
				const name = (cached && cached.name) || first.parsedName || first.name
				if (!matchesQuery(name) && !files.some(f => matchesQuery(f.name))) continue

				metas.push(Object.assign({
					id: imdbId,
					type: catalogType,
					name,
					poster: `${consts.METAHUB_URL}/poster/medium/${imdbId}/img`,
					background: `${consts.METAHUB_URL}/background/medium/${imdbId}/img`,
					logo: `${consts.METAHUB_URL}/logo/medium/${imdbId}/img`,
					releaseInfo: first.year ? String(first.year) : undefined,
				}, cached ? {
					name: cached.name || name,
					poster: cached.poster || `${consts.METAHUB_URL}/poster/medium/${imdbId}/img`,
					description: cached.description,
					releaseInfo: cached.releaseInfo || (first.year ? String(first.year) : undefined),
					imdbRating: cached.imdbRating,
					genres: cached.genres,
				} : {}))
			}

			metas.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base', numeric: true }))
			return metas
		}

		// 'other' catalog: all unrecognized local videos + local .torrent items
		const metas = []
		for (const video of this.videosById.values()) {
			if (video.imdb_id) continue
			const name = video.parsedName || video.name
			if (!matchesQuery(name) && !matchesQuery(video.name)) continue
			metas.push({
				id: consts.PREFIX_LOCAL_FILE + video.id,
				type: 'other',
				name,
				poster: null,
				description: `Arquivo local: ${video.name}`,
			})
		}

		for (const torrent of this.torrentsByItemId.values()) {
			const first = torrent.files[0]
			const name = (first && first.parsedName) || torrent.name || torrent.ih
			if (!matchesQuery(name)) continue
			metas.push({
				id: torrent.itemId,
				type: 'other',
				name,
				poster: first && first.imdb_id
					? `${consts.METAHUB_URL}/poster/medium/${first.imdb_id}/img`
					: null,
			})
		}

		metas.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }))
		return metas
	}

	getVideosForImdbRequest(type, requestId) {
		const matched = []
		for (const video of this.videosById.values()) {
			if (!video.imdb_id || video.type !== type) continue
			if (getVideoId(video) === requestId) {
				matched.push(video)
			}
		}
		return matched
	}

	getTorrentStreamsForImdbRequest(type, requestId) {
		const matched = []
		for (const entry of this.torrentsByItemId.values()) {
			entry.files.forEach((f, i) => {
				if (f.imdb_id && f.type === type && getVideoId(f) === requestId) {
					matched.push({ entry, file: f, idx: typeof f.idx === 'number' ? f.idx : i })
				}
			})
		}
		return matched
	}

	findVideosForSubtitlesRequest({ type, id, extra = {} }) {
		const results = []
		const seen = new Set()
		const pushUnique = video => {
			if (!video || seen.has(video.id)) return
			seen.add(video.id)
			results.push(video)
		}

		const videoHash = extra.videoHash ? String(extra.videoHash).toLowerCase() : null
		const filename = extra.filename ? String(extra.filename).toLowerCase() : null

		// 1. Exact OpenSubtitles hash match (highest precision)
		if (videoHash) {
			for (const video of this.videosById.values()) {
				if (video.videoHash && video.videoHash.toLowerCase() === videoHash) {
					pushUnique(video)
				}
			}
		}

		// 2. Exact filename match
		if (!results.length && filename) {
			for (const video of this.videosById.values()) {
				if (video.name.toLowerCase() === filename) {
					pushUnique(video)
				}
			}
		}

		// 3. Local file ID match (local:file:<id> or raw <fileId>)
		if (id && id.startsWith(consts.PREFIX_LOCAL_FILE)) {
			const fileId = id.slice(consts.PREFIX_LOCAL_FILE.length)
			pushUnique(this.videosById.get(fileId))
		} else if (id && id.startsWith(consts.PREFIX_LOCAL)) {
			const imdb = id.slice(consts.PREFIX_LOCAL.length)
			for (const video of this.videosById.values()) {
				if (video.imdb_id === imdb) pushUnique(video)
			}
		} else if (id && id.startsWith(consts.PREFIX_IMDB)) {
			// 4. IMDb ID match (tt... or tt...:S:E)
			for (const video of this.videosById.values()) {
				if (!video.imdb_id) continue
				if ((type === 'other' || video.type === type) && getVideoId(video) === id) {
					pushUnique(video)
				}
			}
		}

		return results
	}

	getSummary() {
		let moviesCount = 0
		let seriesCount = 0
		let otherCount = 0
		let subtitlesCount = 0
		for (const v of this.videosById.values()) {
			if (v.imdb_id && v.type === 'movie') moviesCount++
			else if (v.imdb_id && v.type === 'series') seriesCount++
			else otherCount++
			subtitlesCount += (v.subtitles || []).length
		}
		return {
			isScanning: this.isScanning,
			lastScanAt: this.lastScanAt,
			lastScanDurationMs: this.lastScanDurationMs,
			lastScanError: this.lastScanError,
			totalVideos: this.videosById.size,
			totalTorrents: this.torrentsByItemId.size,
			totalSubtitles: subtitlesCount,
			moviesCount,
			seriesCount,
			otherCount,
		}
	}

	getLibrarySnapshot() {
		const items = Array.from(this.videosById.values()).map(v => ({
			id: v.id,
			path: v.path,
			name: v.name,
			dir: v.dir,
			length: v.length,
			videoHash: v.videoHash,
			parsedName: v.parsedName,
			year: v.year || null,
			type: v.type,
			imdbId: v.imdb_id || null,
			imdbSource: v.imdbSource || null,
			season: v.season || null,
			episode: v.episode || null,
			subtitles: (v.subtitles || []).map(s => ({
				id: s.id,
				name: s.name,
				path: s.path,
				lang: s.lang,
				displayName: s.displayName,
				label: s.label,
			})),
		}))

		items.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }))
		return {
			summary: this.getSummary(),
			items,
		}
	}
}

module.exports = {
	LibraryScanner,
	getVideoId,
	walkFolder,
}
