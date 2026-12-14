const express = require('express')
const fs = require('fs')
const path = require('path')
const { getRouter } = require('stremio-addon-sdk')
const pkg = require('../package')
const consts = require('./consts')
const { browseDirectory } = require('./config')
const { readSubtitleAsUtf8 } = require('./subtitles')

function isLoopbackAddress(addr) {
	if (!addr) return false
	return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1'
}

function parseRangeHeader(rangeHeader, totalSize) {
	if (!rangeHeader || typeof rangeHeader !== 'string') return null
	const match = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/i)
	if (!match) return { invalid: true }

	const startStr = match[1]
	const endStr = match[2]
	if (!startStr && !endStr) return { invalid: true }

	let start
	let end
	if (!startStr && endStr) {
		// Suffix range: bytes=-500 -> last 500 bytes
		const suffix = Number(endStr)
		if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true }
		start = Math.max(0, totalSize - suffix)
		end = totalSize - 1
	} else {
		start = Number(startStr)
		end = endStr ? Number(endStr) : totalSize - 1
	}

	if (
		!Number.isInteger(start) ||
		!Number.isInteger(end) ||
		start < 0 ||
		start >= totalSize ||
		end < start
	) {
		return { invalid: true }
	}

	if (end >= totalSize) end = totalSize - 1
	return { start, end }
}

async function describeFolders(folders) {
	return Promise.all((folders || []).map(async folderPath => {
		let exists = false
		let readable = false
		try {
			const stat = await fs.promises.stat(folderPath)
			exists = stat.isDirectory()
			if (exists) {
				await fs.promises.access(folderPath, fs.constants.R_OK)
				readable = true
			}
		} catch (_) {}
		return { path: folderPath, exists, readable }
	}))
}

function createServer({ addonInterface, configManager, scanner, getBaseUrl, onShutdown, logRequests = false }) {
	const app = express()
	app.disable('x-powered-by')
	app.use(express.json({ limit: '1mb' }))

	// Global CORS headers required by Stremio Desktop, Stremio Web, and stremio-server
	app.use((req, res, next) => {
		const reqHeaders = req.headers['access-control-request-headers']
		res.setHeader('Access-Control-Allow-Origin', '*')
		res.setHeader('Access-Control-Allow-Private-Network', 'true')
		res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, HEAD, OPTIONS')
		res.setHeader('Access-Control-Allow-Headers', reqHeaders || 'Origin, X-Requested-With, Content-Type, Accept, Range')
		res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, Content-Type')
		if (req.method === 'OPTIONS') {
			return res.status(204).end()
		}
		if (req.path === '/manifest.json') {
			res.setHeader('Cache-Control', 'no-store')
		}
		if (logRequests && /^\/(manifest\.json|catalog|meta|stream|subtitles|video|subtitle)\b/.test(req.url)) {
			const startMs = Date.now()
			res.on('finish', () => {
				console.log(`[http] ${req.method} ${req.url} -> ${res.statusCode} (${Date.now() - startMs}ms)`)
			})
		}
		next()
	})

	const configureHtmlPath = path.join(__dirname, '..', 'public', 'configure.html')

	app.get('/', (req, res) => {
		res.redirect('/configure')
	})

	app.get('/configure', (req, res) => {
		res.setHeader('Cache-Control', 'no-store')
		res.sendFile(configureHtmlPath)
	})

	app.get('/api/health', (req, res) => {
		res.setHeader('Cache-Control', 'no-store')
		res.json({
			ok: true,
			addonId: consts.ADDON_ID,
			version: pkg.version,
			pid: process.pid,
			uptimeSeconds: Math.floor(process.uptime()),
			isScanning: Boolean(scanner && scanner.isScanning),
			totalVideos: scanner && scanner.videosById ? scanner.videosById.size : 0,
			hydratedFromCache: Boolean(scanner && scanner.hydratedFromCache),
		})
	})

	app.post('/api/shutdown', (req, res) => {
		if (!isLoopbackAddress(req.socket && req.socket.remoteAddress)) {
			return res.status(403).json({ error: 'Forbidden' })
		}
		res.json({ ok: true, message: 'Shutting down' })
		if (typeof onShutdown === 'function') {
			setTimeout(() => onShutdown(), 100)
		}
	})

	// --- Configuration & Library Management API ---

	async function buildConfigPayload() {
		const cfg = configManager.get()
		const folders = await describeFolders(cfg.folders)
		const baseUrl = getBaseUrl()
		const manifestUrl = `${baseUrl}/manifest.json`
		const isHttps = /^https:\/\//i.test(manifestUrl)
		const stremioInstallUrl = isHttps
			? manifestUrl.replace(/^https:\/\//i, 'stremio://')
			: null
		const stremioWebInstallUrl = `https://web.stremio.com/#/addons?addon=${encodeURIComponent(manifestUrl)}`
		return {
			folders,
			recursive: cfg.recursive,
			rescanIntervalSeconds: cfg.rescanIntervalSeconds,
			imdbOverrides: cfg.imdbOverrides,
			configPath: configManager.configPath,
			platform: process.platform,
			baseUrl,
			manifestUrl,
			stremioInstallUrl,
			stremioWebInstallUrl,
			summary: scanner.getSummary(),
		}
	}

	app.get('/api/config', async (req, res) => {
		try {
			res.setHeader('Cache-Control', 'no-store')
			res.json(await buildConfigPayload())
		} catch (err) {
			res.status(500).json({ error: err.message || 'Erro ao ler configuração' })
		}
	})

	app.post('/api/config', async (req, res) => {
		try {
			const body = req.body || {}
			const patch = {}
			if (Array.isArray(body.folders)) patch.folders = body.folders
			if (typeof body.recursive === 'boolean') patch.recursive = body.recursive
			if (body.rescanIntervalSeconds !== undefined) {
				patch.rescanIntervalSeconds = Number(body.rescanIntervalSeconds)
			}
			await configManager.update(patch)
			await scanner.rescan()
			res.json(await buildConfigPayload())
		} catch (err) {
			res.status(400).json({ error: err.message || 'Erro ao salvar configuração' })
		}
	})

	app.post('/api/folders/add', async (req, res) => {
		try {
			const folderPath = req.body && req.body.path
			await configManager.addFolder(folderPath)
			await scanner.rescan()
			res.json(await buildConfigPayload())
		} catch (err) {
			res.status(400).json({ error: err.message || 'Não foi possível adicionar a pasta' })
		}
	})

	app.post('/api/folders/remove', async (req, res) => {
		try {
			const folderPath = req.body && req.body.path
			await configManager.removeFolder(folderPath)
			await scanner.rescan()
			res.json(await buildConfigPayload())
		} catch (err) {
			res.status(400).json({ error: err.message || 'Não foi possível remover a pasta' })
		}
	})

	app.get('/api/browse', async (req, res) => {
		try {
			const target = typeof req.query.path === 'string' ? req.query.path : ''
			const showHidden = req.query.showHidden === '1' || req.query.showHidden === 'true'
			const listing = await browseDirectory(target, { showHidden })
			res.setHeader('Cache-Control', 'no-store')
			res.json(listing)
		} catch (err) {
			res.status(400).json({ error: err.message || 'Erro ao listar pasta' })
		}
	})

	app.get('/api/library', (req, res) => {
		res.setHeader('Cache-Control', 'no-store')
		res.json(scanner.getLibrarySnapshot())
	})

	app.post('/api/rescan', async (req, res) => {
		try {
			await scanner.rescan({ retryUnmatched: true })
			res.json(scanner.getLibrarySnapshot())
		} catch (err) {
			res.status(500).json({ error: err.message || 'Erro ao re-escanear biblioteca' })
		}
	})

	app.post('/api/override', async (req, res) => {
		try {
			const { filePath, imdbId, type, name, season, episode } = req.body || {}
			if (!imdbId) {
				await configManager.removeImdbOverride(filePath)
			} else {
				await configManager.setImdbOverride(filePath, { imdbId, type, name, season, episode })
			}
			await scanner.rescan()
			res.json(scanner.getLibrarySnapshot())
		} catch (err) {
			res.status(400).json({ error: err.message || 'Erro ao salvar IMDb ID manual' })
		}
	})

	// --- Local Video HTTP Streaming (with full RFC 7233 Range / 206 Partial Content support) ---

	async function handleVideoRequest(req, res) {
		const fileId = req.params.fileId
		const video = scanner.getVideoById(fileId)
		if (!video || !scanner.isAuthorizedFile(video.path)) {
			return res.status(404).json({ error: 'Video not found' })
		}

		let stat
		try {
			stat = await fs.promises.stat(video.path)
			if (!stat.isFile()) return res.status(404).json({ error: 'Video not found' })
		} catch (_) {
			return res.status(404).json({ error: 'Video file no longer exists' })
		}

		const totalSize = stat.size
		const ext = path.extname(video.path).toLowerCase()
		const contentType = consts.MIME_TYPES[ext] || 'application/octet-stream'

		res.setHeader('Content-Type', contentType)
		res.setHeader('Accept-Ranges', 'bytes')
		res.setHeader('Cache-Control', 'no-store')

		const rangeHeader = req.headers.range
		if (rangeHeader) {
			const parsed = parseRangeHeader(rangeHeader, totalSize)
			if (!parsed || parsed.invalid) {
				res.setHeader('Content-Range', `bytes */${totalSize}`)
				return res.status(416).end()
			}

			const { start, end } = parsed
			const chunkSize = end - start + 1
			res.status(206)
			res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`)
			res.setHeader('Content-Length', String(chunkSize))

			if (req.method === 'HEAD') {
				return res.end()
			}

			const stream = fs.createReadStream(video.path, { start, end })
			req.on('close', () => stream.destroy())
			stream.on('error', err => {
				if (!res.headersSent) res.status(500).end()
				else res.destroy(err)
			})
			return stream.pipe(res)
		}

		res.status(200)
		res.setHeader('Content-Length', String(totalSize))
		if (req.method === 'HEAD') {
			return res.end()
		}

		const stream = fs.createReadStream(video.path)
		req.on('close', () => stream.destroy())
		stream.on('error', err => {
			if (!res.headersSent) res.status(500).end()
			else res.destroy(err)
		})
		return stream.pipe(res)
	}

	app.get('/video/:fileId/:filename', handleVideoRequest)
	app.head('/video/:fileId/:filename', handleVideoRequest)
	app.get('/video/:fileId', handleVideoRequest)
	app.head('/video/:fileId', handleVideoRequest)

	// --- Local Subtitle HTTP Serving (with UTF-8 encoding normalization) ---

	async function handleSubtitleRequest(req, res) {
		const subId = req.params.subId
		const sub = scanner.getSubtitleById(subId)
		if (!sub || !scanner.isAuthorizedFile(sub.path)) {
			return res.status(404).json({ error: 'Subtitle not found' })
		}

		let utf8Buf
		try {
			utf8Buf = await readSubtitleAsUtf8(sub.path, sub.lang)
		} catch (_) {
			return res.status(404).json({ error: 'Subtitle file no longer exists' })
		}

		const ext = (sub.ext || path.extname(sub.path)).toLowerCase()
		const contentType = consts.MIME_TYPES[ext] || 'text/plain; charset=utf-8'

		res.status(200)
		res.setHeader('Content-Type', contentType)
		res.setHeader('Content-Length', String(utf8Buf.length))
		res.setHeader('Cache-Control', 'no-store')

		if (req.method === 'HEAD') {
			return res.end()
		}
		return res.end(utf8Buf)
	}

	app.get('/subtitle/:subId/:filename', handleSubtitleRequest)
	app.head('/subtitle/:subId/:filename', handleSubtitleRequest)
	app.get('/subtitle/:subId', handleSubtitleRequest)
	app.head('/subtitle/:subId', handleSubtitleRequest)

	// --- Official Stremio Addon Protocol Routes (/manifest.json, /catalog, /meta, /stream, /subtitles) ---
	app.use('/', getRouter(addonInterface))

	return app
}

module.exports = {
	createServer,
	parseRangeHeader,
}
