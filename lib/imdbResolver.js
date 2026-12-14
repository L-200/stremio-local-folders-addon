const fs = require('fs')
const path = require('path')
const videoNameParser = require('video-name-parser')
const nameToImdb = require('name-to-imdb')
const consts = require('./consts')

const defaultFetch = typeof globalThis.fetch === 'function'
	? globalThis.fetch.bind(globalThis)
	: require('node-fetch')

const IMDB_ID_REGEX = /(?:^|[^a-z0-9])(tt\d{7,9})(?:$|[^0-9])/i
const LOOKUP_TIMEOUT_MS = 5000
const NEGATIVE_CACHE_TTL_MS = 15 * 60 * 1000

const EXTRA_VIDEO_KEYWORDS = /\b(ncop|nced|creditless|opening|ending|pv|cm|spot|notice|trailer|teaser|promo|preview|documentary|interview|featurette|behind[\s._-]*the[\s._-]*scenes|making[\s._-]*of|deleted[\s._-]*scenes|menu|stage\s*\d+|dvd-?box|bd-?box|release\s+information)\b/i
const GENERIC_BASENAMES = /^(?:movie|film|video|sample|trailer|disc\s*\d*|disk\s*\d*|cd\s*\d*|part\s*\d*|pt\s*\d*|s\d{1,2}\s*[._-]?\s*e\d{1,3}|\d{1,2}x\d{1,3}|ep(?:isode)?\s*\d{1,3}|\d{1,4})$/i
const NON_EPISODE_SUFFIX_WORDS = /^(?:sec\.?|secs\.?|seconds?|min\.?|mins\.?|minutes?|hrs?\.?|hours?|fps|bit|bits|p|k|mb|gb|tb|khz|hz|ch|th|st|nd|rd)\b/i
const NON_ANIME_TITLE_ENDINGS = /\b(?:part|parte|vol|volume|chapter|cap[ií]tulo|disc|disk|cd|stage|act|book|movie|film|season|temporada)\s*$/i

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

/**
 * Strips audio track multipliers and pixel dimensions (e.g. "FLACx2", "2.0x2", "5.1x2", "1440x1080p")
 * that otherwise trick video-name-parser into thinking "0x2" is Season 0, Episode 2.
 */
function sanitizeTechMultipliers(text) {
	return String(text || '')
		.replace(/\b\d{3,4}\s*x\s*\d{3,4}[pi]?\b/gi, ' ')
		.replace(/\b\d\.\d\s*x\s*\d+\b/gi, ' ')
		.replace(/\b(?:flac|aac|ac3|eac3|dts|dts-?hd|opus|mp3|pcm|lpcm|truehd|ddp?|vorbis|atmos)\s*x\s*\d+\b/gi, ' ')
		.replace(/\s+/g, ' ')
		.trim()
}

function toPosixPath(filePath) {
	return String(filePath || '').replace(/\\/g, '/')
}

function dirBasename(posixDir) {
	if (!posixDir || posixDir === '.' || posixDir === '/' || /^[a-zA-Z]:\/?$/.test(posixDir)) {
		return ''
	}
	return path.posix.basename(posixDir)
}

function cleanFallbackTitle(filePath) {
	const posix = toPosixPath(filePath)
	const base = path.posix.basename(posix, path.posix.extname(posix))
	const cleaned = sanitizeTechMultipliers(base)
		.replace(/\b(2160p|1080p|720p|480p|4k|uhd|hdr|dv|dolby|bluray|blu-ray|bdrip|brrip|web-dl|webdl|webrip|dvdrip|hdtv|x264|x265|h264|h265|hevc|av1|aac|ac3|dts|flac|remux|yify|yts|rarbg|proper|repack|extended|unrated|directors\.?cut)\b.*/i, '')
		.replace(/\[[^\]]*\]/g, ' ')
		.replace(/\([^)]*\)/g, ' ')
		.replace(/[._]+/g, ' ')
		.replace(/\b(19\d{2}|20\d{2})\s*$/, '')
		.replace(/\s+/g, ' ')
		.trim()
	return cleaned || base
}

function extractYearFromText(text) {
	if (!text) return undefined
	const matches = String(text).match(/(?:^|[^0-9])(19\d{2}|20\d{2})(?:$|[^0-9])/g)
	if (!matches) return undefined
	// Prefer a plausible release year (ignore 1080/2160 which aren't 19xx/20xx anyway)
	for (const raw of matches) {
		const m = raw.match(/(19\d{2}|20\d{2})/)
		if (m) {
			const y = Number(m[1])
			if (y >= 1900 && y <= 2099) return y
		}
	}
	return undefined
}

function extractSeasonFromFolderName(folderName) {
	if (!folderName) return undefined
	const text = String(folderName)
	// Ignore multi-season pack folders like "S1 + S2", "S01-S03", "Seasons 1-4", "Season 1 & 2"
	if (/\b(?:s\d{1,2}|season\s*\d{1,2})\s*(?:\+|&|-|to|through|–)\s*(?:s?\d{1,2}|season\s*\d{1,2})\b/i.test(text)) {
		return undefined
	}
	if (/\bseasons?\s+\d{1,2}\s*[-–+&]\s*\d{1,2}\b/i.test(text)) {
		return undefined
	}

	const m = text.match(/(?:^|[^a-z0-9])(?:season|temporada|s)\s*0?(\d{1,2})(?:$|[^0-9])/i)
	if (m) {
		const s = Number(m[1])
		if (s > 0) return s
	}
	const ord = text.match(/(?:^|[^a-z0-9])(\d{1,2})(?:st|nd|rd|th)\s+season(?:$|[^a-z0-9])/i)
	if (ord) {
		const s = Number(ord[1])
		if (s > 0) return s
	}
	return undefined
}

function extractExplicitSeasonEpisode(text) {
	if (!text) return {}
	const clean = sanitizeTechMultipliers(text)
	const se = clean.match(/(?:^|[^a-z0-9])s0*(\d{1,2})\s*[._-]?\s*e0*(\d{1,3})(?:$|[^0-9])/i)
	if (se) {
		const season = Number(se[1])
		const episode = Number(se[2])
		if (season > 0 && episode > 0) return { season, episode, explicit: true }
	}
	const x = clean.match(/(?:^|[^a-z0-9.])0*(\d{1,2})x0*(\d{1,3})(?:$|[^0-9])/i)
	if (x) {
		const season = Number(x[1])
		const episode = Number(x[2])
		if (season > 0 && episode > 0) return { season, episode, explicit: true }
	}
	return {}
}

/**
 * Recognizes anime/absolute-numbered episode filenames such as:
 *   "Mobile Suit Gundam - 01 (BDRip 1440x1080p ...)[sxales].mkv"
 *   "Mobile Suit Gundam - 43 END (BDRip ...).mkv"
 *   "[SubsPlease] Frieren - 12 (1080p) [ABCD1234].mkv"
 * while avoiding movies, spots ("- 15 Sec. Spot"), and extras ("NCOP", "Sega Saturn - Stage 01").
 */
function extractAnimeEpisodeFromBasename(filePath) {
	const posix = toPosixPath(filePath)
	const ext = path.posix.extname(posix)
	const stem = path.posix.basename(posix, ext)
	const sanitized = sanitizeTechMultipliers(stem)

	if (EXTRA_VIDEO_KEYWORDS.test(sanitized)) return null

	const m = sanitized.match(/^(?:\[[^\]]+\]\s*)*(.+?)\s+[-–—]\s+0*(\d{1,3})(?:v\d+)?(?:\s+(?:END|FINAL|FIN))?(?=\s*(?:\(|\[|$|\s+[-–—]\s+))(.*)$/i)
	if (!m) return null

	let rawTitle = m[1].trim()
	const epNum = Number(m[2])
	const tail = (m[3] || '').trim()

	if (!rawTitle || !Number.isInteger(epNum) || epNum <= 0) return null
	if (NON_ANIME_TITLE_ENDINGS.test(rawTitle)) return null

	// Reject if tail begins with a unit word ("15 Sec. Spot", "30 Min", etc.)
	const tailNoLeadPunct = tail.replace(/^[\s._-]+/, '')
	if (NON_EPISODE_SUFFIX_WORDS.test(tailNoLeadPunct)) return null

	// Reject movies with a release year right after the number like "Terminator - 2 (1991)"
	if (/\((?:19\d{2}|20\d{2})\)/.test(tail)) return null

	// Extract optional year embedded in title, e.g. "Trigun Stampede (2023)"
	let year
	const titleYearMatch = rawTitle.match(/\s*\((19\d{2}|20\d{2})\)\s*$/)
	if (titleYearMatch) {
		year = Number(titleYearMatch[1])
		rawTitle = rawTitle.slice(0, titleYearMatch.index).trim()
	}

	const parentDir = dirBasename(path.posix.dirname(posix))
	const seasonFromParent = extractSeasonFromFolderName(parentDir)
	const season = seasonFromParent || 1

	return {
		parsedName: rawTitle.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim(),
		year,
		type: 'series',
		season,
		episode: epNum,
		isExtra: false,
		isRecognizableType: true,
	}
}

function isGenericOrEmptyName(name) {
	const cleaned = String(name || '').trim()
	if (!cleaned) return true
	return GENERIC_BASENAMES.test(cleaned)
}

function parseVideoInfo(filePath) {
	const posix = toPosixPath(filePath)
	const ext = path.posix.extname(posix)
	const rawBase = path.posix.basename(posix)
	const rawStem = path.posix.basename(posix, ext)
	const sanitizedBase = sanitizeTechMultipliers(rawStem) + ext
	const explicitEp = extractExplicitSeasonEpisode(rawStem)

	// 1. Anime / dash-numbered episode pattern (when no explicit S01E01 / 1x01 exists)
	if (!explicitEp.explicit) {
		const anime = extractAnimeEpisodeFromBasename(filePath)
		if (anime) return anime
	}

	// 2. Parse the sanitized basename FIRST so parent pack folder names
	// (e.g. "Show S1 + S2 + Movie" or "filmes_magnet") never corrupt season or movie title.
	let parsed = {}
	try {
		parsed = videoNameParser(sanitizedBase, {
			strict: true,
			fromInside: false,
		}) || {}
	} catch (_) {
		parsed = {}
	}

	if (!parsed.name) {
		try {
			const loose = videoNameParser(sanitizedBase, {
				strict: false,
				fromInside: false,
			}) || {}
			if (loose.name) parsed = loose
		} catch (_) {}
	}

	// 3. Only inspect parent folder if basename itself has no meaningful title (e.g. "01.mkv", "S01E01.mkv", "movie.mkv")
	// and does NOT contain a non-Latin title like Cyrillic/Japanese that video-name-parser strips out.
	const fallbackTitleFromBase = cleanFallbackTitle(rawBase)
	const hasNonLatinLetters = /[^\x00-\x7F]/.test(fallbackTitleFromBase) && /\p{L}/u.test(fallbackTitleFromBase)
	const parentDirPath = path.posix.dirname(posix)
	const parentDir = dirBasename(parentDirPath)
	const grandParentDir = dirBasename(path.posix.dirname(parentDirPath))
	const parentSeason = extractSeasonFromFolderName(parentDir)
	let folderTitleFallback = null
	let numericEpFromBase

	if (isGenericOrEmptyName(parsed.name) && !hasNonLatinLetters && isGenericOrEmptyName(fallbackTitleFromBase)) {
		const pureNum = rawStem.trim().match(/^0*(\d{1,3})$/)
		if (pureNum && parentSeason) {
			numericEpFromBase = Number(pureNum[1])
		}
		const sourceFolder = parentSeason && grandParentDir ? grandParentDir : parentDir
		if (sourceFolder && !isGenericOrEmptyName(sourceFolder)) {
			try {
				const fromFolder = videoNameParser(`${sanitizeTechMultipliers(sourceFolder)}${ext}`, {
					strict: true,
					fromInside: false,
				}) || {}
				if (fromFolder.name && !isGenericOrEmptyName(fromFolder.name)) {
					parsed = Object.assign({}, parsed, {
						name: fromFolder.name,
						year: parsed.year || fromFolder.year,
						type: parsed.type === 'series' ? 'series' : (fromFolder.type || parsed.type),
					})
				}
			} catch (_) {}
			folderTitleFallback = cleanFallbackTitle(sourceFolder)
		}
	}

	// 4. Determine season & episode, strongly preferring explicit filename S01E01 / 1x01
	let season
	let episode
	if (explicitEp.explicit) {
		season = explicitEp.season
		episode = explicitEp.episode
	} else if (numericEpFromBase && parentSeason) {
		season = parentSeason
		episode = numericEpFromBase
	} else {
		const parsedSeason = parsed.season ? Number(parsed.season) : undefined
		const parsedEpisode = parsed.episode
			? Number([].concat(parsed.episode).shift())
			: undefined
		season = parsedSeason && parsedSeason > 0 ? parsedSeason : undefined
		episode = parsedEpisode && parsedEpisode > 0 ? parsedEpisode : undefined

		// If parser extracted an episode without season (e.g. "Episode 05"), try immediate Season folder
		if (episode && !season && parentSeason) {
			season = parentSeason
		}
	}

	// Extras (spots, NCOP, NCED, notices, game stages) should not masquerade as series episodes
	const isExtra = EXTRA_VIDEO_KEYWORDS.test(rawStem) && !explicitEp.explicit
	if (isExtra) {
		season = undefined
		episode = undefined
	}

	const type = season && episode
		? 'series'
		: (consts.INTERESTING_TYPE.includes(parsed.type) && !isExtra ? parsed.type : 'movie')

	const parsedName = (parsed.name && !isGenericOrEmptyName(parsed.name) && String(parsed.name).trim()) ||
		folderTitleFallback ||
		fallbackTitleFromBase
	const year = parsed.year ? Number(parsed.year) : extractYearFromText(rawStem)

	return {
		parsedName,
		year,
		type,
		season,
		episode,
		isExtra,
		isRecognizableType: (!isExtra && consts.INTERESTING_TYPE.includes(parsed.type)) || Boolean(season && episode),
	}
}

function normalizeTitleForCompare(str) {
	return String(str || '')
		.toLowerCase()
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim()
}

function queryNameToImdb(params, nameToImdbFn, timeoutMs = LOOKUP_TIMEOUT_MS) {
	return new Promise(resolve => {
		let settled = false
		const timer = setTimeout(() => {
			if (!settled) {
				settled = true
				resolve({ imdbId: null, networkError: true })
			}
		}, timeoutMs)

		try {
			nameToImdbFn(params, (err, imdbId) => {
				if (settled) return
				settled = true
				clearTimeout(timer)
				if (err) {
					resolve({ imdbId: null, networkError: true })
				} else if (imdbId && /^tt\d+$/i.test(String(imdbId))) {
					resolve({ imdbId: String(imdbId).toLowerCase(), networkError: false })
				} else {
					resolve({ imdbId: null, networkError: false })
				}
			})
		} catch (_) {
			if (!settled) {
				settled = true
				clearTimeout(timer)
				resolve({ imdbId: null, networkError: true })
			}
		}
	})
}

async function searchCinemetaFallback(name, year, type, fetchFn = defaultFetch) {
	if (!name) return { match: null, networkError: false }
	const targetNorm = normalizeTitleForCompare(name)
	if (!targetNorm) return { match: null, networkError: false }

	const catalogType = type === 'series' ? 'series' : 'movie'
	const url = `${consts.CINEMETA_URL}/catalog/${catalogType}/top/search=${encodeURIComponent(name)}.json`

	const controller = typeof AbortController === 'function' ? new AbortController() : null
	const timer = controller ? setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS) : null
	try {
		const resp = await fetchFn(url, controller ? { signal: controller.signal } : {})
		if (!resp) return { match: null, networkError: true }
		if (!resp.ok) {
			return { match: null, networkError: resp.status >= 500 || resp.status === 429 }
		}
		const data = await resp.json()
		const metas = Array.isArray(data && data.metas) ? data.metas : []
		if (!metas.length) return { match: null, networkError: false }

		let best = null
		let bestScore = -1

		for (const meta of metas.slice(0, 15)) {
			if (!meta || !meta.id || !/^tt\d+$/i.test(meta.id)) continue
			const metaNorm = normalizeTitleForCompare(meta.name)
			if (!metaNorm) continue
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

		const match = best && bestScore >= 60
			? { imdb_id: best.id.toLowerCase(), name: best.name || null }
			: null
		return { match, networkError: false }
	} catch (_) {
		return { match: null, networkError: true }
	} finally {
		if (timer) clearTimeout(timer)
	}
}

const lookupCache = new Map()
const inFlightLookups = new Map()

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
			lookupFailed: false,
		}
	}

	// 2. Embedded IMDb ID in filename, parent folder, or sibling .nfo file
	const posixPath = toPosixPath(filePath)
	const fromPath = extractImdbIdFromText(path.posix.basename(posixPath)) ||
		extractImdbIdFromText(dirBasename(path.posix.dirname(posixPath)))
	if (fromPath) {
		return {
			...parsed,
			imdb_id: fromPath,
			imdbSource: 'filename',
			lookupFailed: false,
		}
	}

	const fromNfo = await findImdbIdInNfo(filePath)
	if (fromNfo) {
		return {
			...parsed,
			imdb_id: fromNfo,
			imdbSource: 'nfo',
			lookupFailed: false,
		}
	}

	if (!enableOnlineLookup || !parsed.parsedName || parsed.isExtra) {
		return { ...parsed, imdb_id: null, imdbSource: null, lookupFailed: false }
	}

	const cacheKey = `${parsed.type}|${normalizeTitleForCompare(parsed.parsedName)}|${parsed.year || ''}`
	const cachedEntry = lookupCache.get(cacheKey)
	if (cachedEntry && (!cachedEntry.expiresAt || cachedEntry.expiresAt > Date.now())) {
		return {
			...parsed,
			parsedName: (cachedEntry.value && cachedEntry.value.name) || parsed.parsedName,
			imdb_id: cachedEntry.value ? cachedEntry.value.imdb_id : null,
			imdbSource: cachedEntry.value ? cachedEntry.value.imdbSource : null,
			lookupFailed: false,
		}
	}

	let lookupPromise = inFlightLookups.get(cacheKey)
	if (!lookupPromise) {
		lookupPromise = (async () => {
			let imdbId = null
			let resolvedName = null
			let imdbSource = null
			let hadNetworkError = false

			// 3. Fast Cinemeta v3 search first (official Stremio v3 catalog API)
			const cinemetaRes = await searchCinemetaFallback(parsed.parsedName, parsed.year, parsed.type, fetchFn)
			if (cinemetaRes && cinemetaRes.match && cinemetaRes.match.imdb_id) {
				imdbId = cinemetaRes.match.imdb_id
				resolvedName = cinemetaRes.match.name
				imdbSource = 'cinemeta'
			} else if (cinemetaRes && cinemetaRes.networkError) {
				hadNetworkError = true
			}

			// 4. Fallback to name-to-imdb if Cinemeta v3 didn't match
			if (!imdbId) {
				const ntiRes = await queryNameToImdb({
					name: parsed.parsedName,
					year: parsed.year,
					type: parsed.type,
				}, nameToImdbFn)
				if (ntiRes && ntiRes.imdbId) {
					imdbId = ntiRes.imdbId
					imdbSource = 'name-to-imdb'
				} else if (ntiRes && ntiRes.networkError) {
					hadNetworkError = true
				}
			}

			if (imdbId) {
				lookupCache.set(cacheKey, {
					value: { imdb_id: imdbId, name: resolvedName, imdbSource },
					expiresAt: null,
				})
			} else if (!hadNetworkError) {
				// Confirmed not-found: cache temporarily (15 min) so rescans stay fast, but never permanently
				lookupCache.set(cacheKey, {
					value: null,
					expiresAt: Date.now() + NEGATIVE_CACHE_TTL_MS,
				})
			}

			return {
				imdb_id: imdbId,
				name: resolvedName,
				imdbSource,
				lookupFailed: !imdbId && hadNetworkError,
			}
		})().finally(() => {
			inFlightLookups.delete(cacheKey)
		})
		inFlightLookups.set(cacheKey, lookupPromise)
	}

	const resolved = await lookupPromise
	return {
		...parsed,
		parsedName: resolved.name || parsed.parsedName,
		imdb_id: resolved.imdb_id || null,
		imdbSource: resolved.imdbSource || null,
		lookupFailed: Boolean(resolved.lookupFailed),
	}
}

function clearLookupCache() {
	lookupCache.clear()
}

function clearNegativeLookupCache() {
	for (const [key, entry] of lookupCache.entries()) {
		if (!entry || !entry.value) lookupCache.delete(key)
	}
}

module.exports = {
	clearLookupCache,
	clearNegativeLookupCache,
	cleanFallbackTitle,
	extractAnimeEpisodeFromBasename,
	extractExplicitSeasonEpisode,
	extractImdbIdFromText,
	extractSeasonFromFolderName,
	findImdbIdInNfo,
	parseVideoInfo,
	resolveImdbForFile,
	sanitizeTechMultipliers,
	searchCinemetaFallback,
}
