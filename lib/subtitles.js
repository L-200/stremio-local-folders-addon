const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const consts = require('./consts')

// Maps aliases -> { lang: ISO 639-2 code recognized by Stremio's `langs` library, displayName }
const LANGUAGE_RULES = [
	{
		lang: 'por',
		displayName: 'Português (BR)',
		aliases: ['pt-br', 'pt_br', 'ptbr', 'pob', 'pb', 'brazilian', 'brazillian', 'brazil', 'portuguese-br', 'portuguese_br', 'portugues-br', 'portugues_br', 'pt-brazil', 'portuguese (brazil)', 'br'],
	},
	{
		lang: 'por',
		displayName: 'Português',
		aliases: ['pt-pt', 'pt_pt', 'pt', 'por', 'portuguese', 'portugues', 'português'],
	},
	{
		lang: 'eng',
		displayName: 'English',
		aliases: ['en-us', 'en_us', 'en-gb', 'en_gb', 'en', 'eng', 'english', 'ingles', 'inglês'],
	},
	{
		lang: 'spa',
		displayName: 'Español (Latino)',
		aliases: ['es-419', 'es_419', 'es-mx', 'es_mx', 'es-la', 'es_la', 'latino', 'latin', 'spl'],
	},
	{
		lang: 'spa',
		displayName: 'Español',
		aliases: ['es-es', 'es_es', 'es', 'spa', 'spanish', 'espanol', 'español', 'castellano'],
	},
	{
		lang: 'fre',
		displayName: 'Français',
		aliases: ['fr-fr', 'fr-ca', 'fr', 'fre', 'fra', 'french', 'francais', 'français'],
	},
	{
		lang: 'ger',
		displayName: 'Deutsch',
		aliases: ['de-de', 'de', 'ger', 'deu', 'german', 'deutsch', 'alemao'],
	},
	{
		lang: 'ita',
		displayName: 'Italiano',
		aliases: ['it-it', 'it', 'ita', 'italian', 'italiano'],
	},
	{
		lang: 'jpn',
		displayName: '日本語',
		aliases: ['ja', 'jp', 'jpn', 'japanese', 'japones'],
	},
	{
		lang: 'kor',
		displayName: '한국어',
		aliases: ['ko', 'kr', 'kor', 'korean', 'coreano'],
	},
	{
		lang: 'chi',
		displayName: '中文',
		aliases: ['zh-cn', 'zh_cn', 'zh-tw', 'zh_tw', 'zh-hans', 'zh-hant', 'zh', 'chi', 'zho', 'chs', 'cht', 'chinese', 'mandarin', 'cantonese'],
	},
	{
		lang: 'rus',
		displayName: 'Русский',
		aliases: ['ru', 'rus', 'russian', 'russo'],
	},
	{
		lang: 'ara',
		displayName: 'العربية',
		aliases: ['ar', 'ara', 'arabic'],
	},
	{
		lang: 'dut',
		displayName: 'Nederlands',
		aliases: ['nl', 'dut', 'nld', 'dutch', 'nederlands'],
	},
	{
		lang: 'pol',
		displayName: 'Polski',
		aliases: ['pl', 'pol', 'polish', 'polski'],
	},
	{
		lang: 'tur',
		displayName: 'Türkçe',
		aliases: ['tr', 'tur', 'turkish', 'turkce', 'türkçe'],
	},
	{
		lang: 'swe',
		displayName: 'Svenska',
		aliases: ['sv', 'swe', 'swedish', 'svenska'],
	},
	{
		lang: 'nor',
		displayName: 'Norsk',
		aliases: ['no', 'nb', 'nn', 'nor', 'norwegian', 'norsk'],
	},
	{
		lang: 'dan',
		displayName: 'Dansk',
		aliases: ['da', 'dan', 'danish', 'dansk'],
	},
	{
		lang: 'fin',
		displayName: 'Suomi',
		aliases: ['fi', 'fin', 'finnish', 'suomi'],
	},
	{
		lang: 'cze',
		displayName: 'Čeština',
		aliases: ['cs', 'cz', 'cze', 'ces', 'czech'],
	},
	{
		lang: 'hun',
		displayName: 'Magyar',
		aliases: ['hu', 'hun', 'hungarian', 'magyar'],
	},
	{
		lang: 'rum',
		displayName: 'Română',
		aliases: ['ro', 'rum', 'ron', 'romanian'],
	},
	{
		lang: 'gre',
		displayName: 'Ελληνικά',
		aliases: ['el', 'gre', 'ell', 'greek'],
	},
	{
		lang: 'heb',
		displayName: 'עברית',
		aliases: ['he', 'iw', 'heb', 'hebrew'],
	},
	{
		lang: 'hin',
		displayName: 'हिन्दी',
		aliases: ['hi', 'hin', 'hindi'],
	},
	{
		lang: 'tha',
		displayName: 'ไทย',
		aliases: ['th', 'tha', 'thai'],
	},
	{
		lang: 'vie',
		displayName: 'Tiếng Việt',
		aliases: ['vi', 'vie', 'vietnamese'],
	},
	{
		lang: 'ind',
		displayName: 'Bahasa Indonesia',
		aliases: ['id', 'ind', 'indonesian'],
	},
	{
		lang: 'ukr',
		displayName: 'Українська',
		aliases: ['uk', 'ukr', 'ukrainian'],
	},
	{
		lang: 'bul',
		displayName: 'Български',
		aliases: ['bg', 'bul', 'bulgarian'],
	},
	{
		lang: 'hrv',
		displayName: 'Hrvatski',
		aliases: ['hr', 'hrv', 'croatian'],
	},
	{
		lang: 'srp',
		displayName: 'Srpski',
		aliases: ['sr', 'srp', 'serbian'],
	},
]

const LEGACY_ENCODINGS = [
	['windows-1250', ['pol', 'cze', 'ces', 'slo', 'slk', 'hun', 'hrv', 'slv', 'rum', 'ron', 'bos', 'alb']],
	['windows-1251', ['rus', 'ukr', 'bul', 'srp', 'mac', 'bel']],
	['windows-1253', ['gre', 'ell']],
	['windows-1254', ['tur']],
	['windows-1255', ['heb']],
	['windows-1256', ['ara', 'per', 'fas']],
	['windows-1257', ['est', 'lav', 'lit']],
	['windows-1258', ['vie']],
	['windows-874', ['tha']],
	['gb18030', ['chi', 'zho']],
	['shift_jis', ['jpn']],
	['euc-kr', ['kor']],
]

const TAG_PATTERNS = [
	{ regex: /(?:^|[^a-z])sdh(?:$|[^a-z])/i, tag: 'SDH' },
	{ regex: /(?:^|[^a-z])forced(?:$|[^a-z])/i, tag: 'Forced' },
	{ regex: /(?:^|[^a-z])hi(?:$|[^a-z])/i, tag: 'HI' },
	{ regex: /(?:^|[^a-z])cc(?:$|[^a-z])/i, tag: 'CC' },
	{ regex: /(?:^|[^a-z])commentary(?:$|[^a-z])/i, tag: 'Commentary' },
]

function makeSubtitleId(subPath) {
	const norm = process.platform === 'win32'
		? path.resolve(subPath).toLowerCase()
		: path.resolve(subPath)
	return 'sub_' + crypto.createHash('sha256').update(norm).digest('hex').slice(0, 16)
}

function extractEpisodeKey(name) {
	if (!name) return null
	const se = name.match(/s(\d{1,2})\s*[._-]?\s*e(\d{1,3})/i)
	if (se) {
		return `s${String(Number(se[1])).padStart(2, '0')}e${String(Number(se[2])).padStart(2, '0')}`
	}
	const x = name.match(/(?:^|[^a-z0-9])(\d{1,2})x(\d{2,3})(?:$|[^0-9])/i)
	if (x) {
		return `s${String(Number(x[1])).padStart(2, '0')}e${String(Number(x[2])).padStart(2, '0')}`
	}
	return null
}

function escapeRegExp(str) {
	return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function stripVideoStemPrefix(subStem, videoStem) {
	if (!videoStem) return subStem
	const lowerSub = subStem.toLowerCase()
	const lowerVideo = videoStem.toLowerCase()
	if (lowerSub === lowerVideo) return ''
	if (lowerSub.startsWith(lowerVideo)) {
		const rest = subStem.slice(videoStem.length)
		if (/^[\s._\-([\]+]/.test(rest)) {
			return rest.replace(/^[\s._\-([\]+]+/, '')
		}
	}
	return subStem
}

function detectLanguageFromRemainder(remainder) {
	if (!remainder) return null
	const lower = remainder.toLowerCase()

	// Check compound locale aliases first (e.g. pt-br, pt_br, es-419, portuguese (brazil))
	for (const rule of LANGUAGE_RULES) {
		for (const alias of rule.aliases) {
			if (alias.includes('-') || alias.includes('_') || alias.includes(' ')) {
				const pattern = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(alias)}(?:$|[^a-z0-9])`, 'i')
				if (pattern.test(lower)) {
					return { lang: rule.lang, displayName: rule.displayName }
				}
			}
		}
	}

	// Tokenize remainder (strip leading numeric track index like "14_Portuguese" -> "Portuguese")
	const tokens = lower
		.replace(/^\d+[\s._-]+/, '')
		.split(/[\s._\-()[\]+]+/)
		.filter(Boolean)

	// Check single-token aliases, preferring the last/most specific tokens (language is typically at the end)
	for (const rule of LANGUAGE_RULES) {
		for (const alias of rule.aliases) {
			if (alias.includes('-') || alias.includes('_') || alias.includes(' ')) continue
			if (tokens.includes(alias)) {
				// Extra check: if 'pt' or 'por' or 'portuguese' AND 'br'/'brazil'/'brazilian' both appear, prefer BR
				if (rule.lang === 'por' && rule.displayName === 'Português' &&
					(tokens.includes('br') || tokens.includes('brazil') || tokens.includes('brazilian'))) {
					return { lang: 'por', displayName: 'Português (BR)' }
				}
				return { lang: rule.lang, displayName: rule.displayName }
			}
		}
	}

	return null
}

function parseSubtitleMetadata(subPath, videoStem) {
	const filename = path.basename(subPath)
	const ext = path.extname(filename).toLowerCase()
	const subStem = path.basename(filename, ext)
	const remainder = stripVideoStemPrefix(subStem, videoStem)

	// Also check immediate parent folder if it looks like a language folder (e.g. Subs/Portuguese/movie.srt)
	const parentName = path.basename(path.dirname(subPath))
	const detected = detectLanguageFromRemainder(remainder) ||
		(!consts.SUBTITLE_DIR_NAMES.has(parentName.toLowerCase()) &&
			parentName.toLowerCase() !== (videoStem || '').toLowerCase()
			? detectLanguageFromRemainder(parentName)
			: null)

	const tags = []
	for (const { regex, tag } of TAG_PATTERNS) {
		if (regex.test(remainder)) tags.push(tag)
	}

	const lang = detected ? detected.lang : 'local'
	const displayName = detected ? detected.displayName : 'Local'
	const tagSuffix = tags.length ? ` [${tags.join(', ')}]` : ''
	const label = `${displayName}${tagSuffix} · ${filename}`

	return {
		id: makeSubtitleId(subPath),
		path: path.resolve(subPath),
		name: filename,
		ext,
		lang,
		displayName,
		label,
	}
}

async function isBinaryVobSub(subPath, siblingNamesLower) {
	const ext = path.extname(subPath).toLowerCase()
	if (ext !== '.sub') return false
	const idxName = (path.basename(subPath, ext) + '.idx').toLowerCase()
	if (siblingNamesLower.has(idxName)) return true

	// Sniff first 512 bytes for NUL bytes (binary MPEG/VobSub stream)
	let fh
	try {
		fh = await fs.promises.open(subPath, 'r')
		const buf = Buffer.alloc(512)
		const { bytesRead } = await fh.read(buf, 0, 512, 0)
		for (let i = 0; i < bytesRead; i++) {
			if (buf[i] === 0x00) return true
		}
		return false
	} catch (_) {
		return true
	} finally {
		if (fh) await fh.close()
	}
}

async function listSubtitlesInDir(dirPath) {
	let dirents
	try {
		dirents = await fs.promises.readdir(dirPath, { withFileTypes: true })
	} catch (_) {
		return { files: [], subdirs: [] }
	}

	const namesLower = new Set(dirents.map(d => d.name.toLowerCase()))
	const files = []
	const subdirs = []

	for (const d of dirents) {
		if (d.name.startsWith('.')) continue
		const fullPath = path.join(dirPath, d.name)
		let isDir = d.isDirectory()
		if (!isDir && d.isSymbolicLink()) {
			try {
				isDir = (await fs.promises.stat(fullPath)).isDirectory()
			} catch (_) {
				isDir = false
			}
		}

		if (isDir) {
			subdirs.push({ name: d.name, path: fullPath })
		} else if (
			!consts.TEMP_DOWNLOAD_EXTENSIONS.test(d.name) &&
			consts.SUBTITLE_EXTENSIONS.test(d.name)
		) {
			if (!(await isBinaryVobSub(fullPath, namesLower))) {
				files.push(fullPath)
			}
		}
	}

	return { files, subdirs }
}

function matchesVideoFile(subFilename, videoStemLower, videoEpKey) {
	const subStemLower = path.basename(subFilename, path.extname(subFilename)).toLowerCase()
	if (subStemLower === videoStemLower) return true
	if (subStemLower.startsWith(videoStemLower)) {
		const nextChar = subStemLower.charAt(videoStemLower.length)
		if (/[\s._\-([\]+]/.test(nextChar)) return true
	}
	if (videoEpKey) {
		const subEpKey = extractEpisodeKey(subStemLower)
		if (subEpKey && subEpKey === videoEpKey) return true
	}
	return false
}

function matchesSubfolderForVideo(folderName, videoStemLower, videoEpKey, isSingleVideoDir) {
	if (isSingleVideoDir) return true
	const lower = folderName.toLowerCase()
	if (lower === videoStemLower) return true
	if (lower.length >= 4 && (videoStemLower.includes(lower) || lower.includes(videoStemLower))) {
		return true
	}
	if (videoEpKey && extractEpisodeKey(lower) === videoEpKey) return true
	return false
}

/**
 * Discovers all local subtitle files belonging to a video file:
 * - Sibling files in the same folder
 * - Files in Subs/, Subtitles/, Legendas/, etc.
 * - Nested torrent layouts like Subs/<videoStem>/14_Portuguese.srt
 */
async function findLocalSubtitlesForVideo(videoPath, siblingVideoCount = 1) {
	const videoDir = path.dirname(videoPath)
	const videoStem = path.basename(videoPath, path.extname(videoPath))
	const videoStemLower = videoStem.toLowerCase()
	const videoEpKey = extractEpisodeKey(videoStem)
	const isSingleVideoDir = siblingVideoCount <= 1

	const discoveredPaths = new Set()

	const rootListing = await listSubtitlesInDir(videoDir)

	// 1. Subtitles directly alongside the video file
	for (const subPath of rootListing.files) {
		if (isSingleVideoDir || matchesVideoFile(path.basename(subPath), videoStemLower, videoEpKey)) {
			discoveredPaths.add(path.resolve(subPath))
		}
	}

	// 2. Subtitle subdirectories (Subs/, Subtitles/, Legendas/, etc.) or a folder named after the video
	for (const subdir of rootListing.subdirs) {
		const subNameLower = subdir.name.toLowerCase()
		const isSubsFolder = consts.SUBTITLE_DIR_NAMES.has(subNameLower)
		const isVideoNamedFolder = subNameLower === videoStemLower

		if (!isSubsFolder && !isVideoNamedFolder) continue

		const subListing = await listSubtitlesInDir(subdir.path)

		for (const subPath of subListing.files) {
			if (
				isSingleVideoDir ||
				isVideoNamedFolder ||
				matchesVideoFile(path.basename(subPath), videoStemLower, videoEpKey)
			) {
				discoveredPaths.add(path.resolve(subPath))
			}
		}

		// 3. One level deeper (e.g. Subs/<videoStem>/2_English.srt or Subs/Portuguese/movie.srt)
		for (const nested of subListing.subdirs) {
			const nestedIsLang = Boolean(detectLanguageFromRemainder(nested.name))
			const nestedListing = await listSubtitlesInDir(nested.path)

			if (nestedIsLang) {
				for (const subPath of nestedListing.files) {
					if (isSingleVideoDir || matchesVideoFile(path.basename(subPath), videoStemLower, videoEpKey)) {
						discoveredPaths.add(path.resolve(subPath))
					}
				}
			} else if (matchesSubfolderForVideo(nested.name, videoStemLower, videoEpKey, isSingleVideoDir)) {
				for (const subPath of nestedListing.files) {
					discoveredPaths.add(path.resolve(subPath))
				}
			}
		}
	}

	const tracks = Array.from(discoveredPaths).map(subPath => parseSubtitleMetadata(subPath, videoStem))

	// Sort: Portuguese first, English second, local third, then alphabetical
	const langPriority = lang => {
		if (lang === 'por') return 0
		if (lang === 'eng') return 1
		if (lang === 'local') return 2
		return 3
	}
	tracks.sort((a, b) => {
		const p = langPriority(a.lang) - langPriority(b.lang)
		if (p !== 0) return p
		return a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true })
	})

	return tracks
}

function detectLegacyEncoding(lang) {
	if (!lang) return 'windows-1252'
	const entry = LEGACY_ENCODINGS.find(([, codes]) => codes.includes(lang))
	return entry ? entry[0] : 'windows-1252'
}

/**
 * Decodes subtitle bytes into a clean UTF-8 string, fixing Windows-1252 / Latin-1 / UTF-16 files
 * so accented Portuguese characters always render cleanly in Stremio.
 */
function decodeSubtitleBufferToUtf8(buffer, lang) {
	const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)

	// UTF-8 BOM
	if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
		return new TextDecoder('utf-8').decode(bytes.subarray(3))
	}
	// UTF-16 LE BOM
	if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
		return new TextDecoder('utf-16le').decode(bytes.subarray(2))
	}
	// UTF-16 BE BOM
	if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
		return new TextDecoder('utf-16be').decode(bytes.subarray(2))
	}

	// Strict UTF-8 first
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
	} catch (_) {
		const fallback = detectLegacyEncoding(lang)
		try {
			return new TextDecoder(fallback).decode(bytes)
		} catch (__) {
			return new TextDecoder('windows-1252').decode(bytes)
		}
	}
}

async function readSubtitleAsUtf8(subPath, lang) {
	const raw = await fs.promises.readFile(subPath)
	const text = decodeSubtitleBufferToUtf8(raw, lang)
	return Buffer.from(text, 'utf8')
}

function buildStremioSubtitleObjects(subtitleRecords, baseUrl) {
	if (!Array.isArray(subtitleRecords) || !subtitleRecords.length) return []
	return subtitleRecords.map(sub => ({
		id: sub.id,
		lang: sub.lang,
		label: sub.label,
		url: `${baseUrl}/subtitle/${sub.id}/${encodeURIComponent(sub.name)}`,
	}))
}

module.exports = {
	buildStremioSubtitleObjects,
	decodeSubtitleBufferToUtf8,
	extractEpisodeKey,
	findLocalSubtitlesForVideo,
	makeSubtitleId,
	parseSubtitleMetadata,
	readSubtitleAsUtf8,
}
