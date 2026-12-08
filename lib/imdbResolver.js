const fs = require('fs')
const path = require('path')
const videoNameParser = require('video-name-parser')
const nameToImdb = require('name-to-imdb')
const consts = require('./consts')

const defaultFetch = typeof globalThis.fetch === 'function'
	? globalThis.fetch.bind(globalThis)
	: require('node-fetch')

const IMDB_ID_REGEX = /(?:^|[^a-z0-9])(tt\d{7,9})(?:$|[^0-9])/i

function extractImdbIdFromText(text) {
	if (!text || typeof text !== 'string') return null
	const m = text.match(IMDB_ID_REGEX)
	return m ? m[1].toLowerCase() : null
}

async function findImdbIdInNfo(videoPath) {
	const dir = path.dirname(videoPath)
	const stem = path.basename(videoPath, path.extname(videoPath))
	const candidates = [
		path.join(dir, `${stem}.nfo`),
		path.join(dir, 'movie.nfo'),
		path.join(dir, 'tvshow.nfo'),
		path.join(path.dirname(dir), 'tvshow.nfo'),
	]

	for (const candidate of candidates) {
		try {
			const stat = await fs.promises.stat(candidate)
			if (!stat.isFile() || stat.size > 512 * 1024) continue
			const content = await fs.promises.readFile(candidate, 'utf8')
			const id = extractImdbIdFromText(content)
			if (id) return id
		} catch (_) {
			// Ignore missing nfo
		}
	}
	return null
}

function cleanFallbackTitle(filePath) {
	const base = path.basename(filePath, path.extname(filePath))
	const cleaned = base
		.replace(/\b(2160p|1080p|720p|480p|4k|uhd|hdr|bluray|blu-ray|bdrip|brrip|web-dl|webdl|webrip|dvdrip|hdtv|x264|x265|h264|h265|hevc|av1|aac|ac3|dts|remux|yify|yts|rarbg|proper|repack|extended|unrated|directors\.?cut)\b.*/i, '')
		.replace(/\[[^\]]*\]/g, ' ')
		.replace(/[._]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
	return cleaned || base
}

function extractSeasonEpisodeFallback(text) {
	if (!text) return {}
	const se = text.match(/s(\d{1,2})\s*[._-]?\s*e(\d{1,3})/i)
	if (se) return { season: Number(se[1]), episode: Number(se[2]) }
	const x = text.match(/(?:^|[^a-z0-9])(\d{1,2})x(\d{2,3})(?:$|[^0-9])/i)
	if (x) return { season: Number(x[1]), episode: Number(x[2]) }
	return {}
}

function parseVideoInfo(filePath) {
	// Normalize Windows backslashes so video-name-parser parses parent folder names consistently.
	// Do not pass fileLength here: video-name-parser drops season/episode and sets type='other'
	// for shorter videos (e.g. public-domain shorts or small episodes).
	const posixPath = String(filePath).replace(/\\/g, '/')
	let parsed = {}
	try {
		parsed = videoNameParser(posixPath, {
			strict: true,
			fromInside: true,
		}) || {}
	} catch (_) {
		parsed = {}
	}

	// Retry with strict: false if strict mode returned nothing useful
	if (!parsed.name) {
		try {
			const loose = videoNameParser(posixPath, {
				strict: false,
				fromInside: true,
			}) || {}
			if (loose.name) parsed = loose
		} catch (_) {}
	}

	const fallbackEp = extractSeasonEpisodeFallback(path.basename(filePath))
	const season = parsed.season ? Number(parsed.season) : fallbackEp.season
	const episode = parsed.episode
		? Number([].concat(parsed.episode).shift())
		: fallbackEp.episode

	const type = season && episode
		? 'series'
		: (consts.INTERESTING_TYPE.includes(parsed.type) ? parsed.type : 'movie')

	const parsedName = (parsed.name && String(parsed.name).trim()) || cleanFallbackTitle(filePath)
	const year = parsed.year ? Number(parsed.year) : undefined

	return {
		parsedName,
		year,
		type,
		season,
		episode,
		isRecognizableType: consts.INTERESTING_TYPE.includes(parsed.type) || Boolean(season && episode),
	}
}

function normalizeTitleForCompare(str) {
	return String(str || '')
		.toLowerCase()
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/[^a-z0-9]+/g, ' ')
		.trim()
}

function queryNameToImdb(params, nameToImdbFn, timeoutMs = 8000) {
	return new Promise(resolve => {
		let settled = false
		const timer = setTimeout(() => {
			if (!settled) {
				settled = true
				resolve(null)
			}
		}, timeoutMs)

		try {
			nameToImdbFn(params, (err, imdbId) => {
				if (settled) return
				settled = true
				clearTimeout(timer)
				if (!err && imdbId && /^tt\d+$/i.test(String(imdbId))) {
					resolve(String(imdbId).toLowerCase())
				} else {
					resolve(null)
				}
			})
		} catch (_) {
			if (!settled) {
				settled = true
				clearTimeout(timer)
				resolve(null)
			}
		}
	})
}

async function searchCinemetaFallback(name, year, type, fetchFn = defaultFetch) {
	if (!name) return null
	const catalogType = type === 'series' ? 'series' : 'movie'
	const url = `${consts.CINEMETA_URL}/catalog/${catalogType}/top/search=${encodeURIComponent(name)}.json`

	const controller = typeof AbortController === 'function' ? new AbortController() : null
	const timer = controller ? setTimeout(() => controller.abort(), 8000) : null
	try {
		const resp = await fetchFn(url, controller ? { signal: controller.signal } : {})
		if (!resp || !resp.ok) return null
		const data = await resp.json()
		const metas = Array.isArray(data && data.metas) ? data.metas : []
		if (!metas.length) return null

		const targetNorm = normalizeTitleForCompare(name)
		let best = null
		let bestScore = -1

		for (const meta of metas.slice(0, 15)) {
			if (!meta || !meta.id || !/^tt\d+$/i.test(meta.id)) continue
			const metaNorm = normalizeTitleForCompare(meta.name)
			let score = 0

			if (metaNorm === targetNorm) score += 100
			else if (metaNorm.startsWith(targetNorm) || targetNorm.startsWith(metaNorm)) score += 60
			else if (metaNorm.includes(targetNorm) || targetNorm.includes(metaNorm)) score += 30
			else continue

			if (year && meta.releaseInfo) {
				const metaYearMatch = String(meta.releaseInfo).match(/\d{4}/)
				if (metaYearMatch) {
					const diff = Math.abs(Number(metaYearMatch[0]) - year)
					if (diff === 0) score += 50
					else if (diff === 1) score += 25
					else score -= 30
				}
			}

			if (score > bestScore) {
				bestScore = score
				best = meta
			}
		}

		return best && bestScore >= 60
			? { imdb_id: best.id.toLowerCase(), name: best.name || null }
			: null
	} catch (_) {
		return null
	} finally {
		if (timer) clearTimeout(timer)
	}
}

const lookupCache = new Map()

async function resolveImdbForFile(options) {
	const {
		filePath,
		fileLength = 0,
		manualOverride = null,
		enableOnlineLookup = true,
		fetchFn = defaultFetch,
		nameToImdbFn = nameToImdb,
	} = options

	const parsed = parseVideoInfo(filePath, fileLength)

	// 1. User manual override from /configure
	if (manualOverride && manualOverride.imdbId) {
		return {
			...parsed,
			imdb_id: manualOverride.imdbId.toLowerCase(),
			type: manualOverride.type || parsed.type,
			parsedName: manualOverride.name || parsed.parsedName,
			season: manualOverride.season !== undefined ? manualOverride.season : parsed.season,
			episode: manualOverride.episode !== undefined ? manualOverride.episode : parsed.episode,
			imdbSource: 'override',
		}
	}

	// 2. Embedded IMDb ID in filename, parent folder, or sibling .nfo file
	const fromPath = extractImdbIdFromText(path.basename(filePath)) ||
		extractImdbIdFromText(path.basename(path.dirname(filePath)))
	if (fromPath) {
		return {
			...parsed,
			imdb_id: fromPath,
			imdbSource: 'filename',
		}
	}

	const fromNfo = await findImdbIdInNfo(filePath)
	if (fromNfo) {
		return {
			...parsed,
			imdb_id: fromNfo,
			imdbSource: 'nfo',
		}
	}

	if (!enableOnlineLookup || !parsed.parsedName) {
		return { ...parsed, imdb_id: null, imdbSource: null }
	}

	const cacheKey = `${parsed.type}|${normalizeTitleForCompare(parsed.parsedName)}|${parsed.year || ''}`
	if (lookupCache.has(cacheKey)) {
		const cached = lookupCache.get(cacheKey)
		return {
			...parsed,
			parsedName: (cached && cached.name) || parsed.parsedName,
			imdb_id: cached ? cached.imdb_id : null,
			imdbSource: cached ? cached.imdbSource : null,
		}
	}

	// 3. Fast Cinemeta v3 search first (official Stremio v3 catalog API)
	let imdbId = null
	let resolvedName = null
	let imdbSource = null

	const cinemetaMatch = await searchCinemetaFallback(parsed.parsedName, parsed.year, parsed.type, fetchFn)
	if (cinemetaMatch && cinemetaMatch.imdb_id) {
		imdbId = cinemetaMatch.imdb_id
		resolvedName = cinemetaMatch.name
		imdbSource = 'cinemeta'
	}

	// 4. Fallback to name-to-imdb if Cinemeta v3 didn't match
	if (!imdbId) {
		imdbId = await queryNameToImdb({
			name: parsed.parsedName,
			year: parsed.year,
			type: parsed.type,
		}, nameToImdbFn)
		if (imdbId) imdbSource = 'name-to-imdb'
	}

	lookupCache.set(cacheKey, imdbId ? { imdb_id: imdbId, name: resolvedName, imdbSource } : null)

	return {
		...parsed,
		parsedName: resolvedName || parsed.parsedName,
		imdb_id: imdbId || null,
		imdbSource,
	}
}

function clearLookupCache() {
	lookupCache.clear()
}

module.exports = {
	clearLookupCache,
	cleanFallbackTitle,
	extractImdbIdFromText,
	findImdbIdInNfo,
	parseVideoInfo,
	resolveImdbForFile,
	searchCinemetaFallback,
}
