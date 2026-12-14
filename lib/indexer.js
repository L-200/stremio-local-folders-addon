const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const parseTorrent = require('parse-torrent')
const consts = require('./consts')
const { pathKey } = require('./config')
const { computeOpenSubtitlesHash } = require('./oshash')
const { findLocalSubtitlesForVideo } = require('./subtitles')
const { resolveImdbForFile } = require('./imdbResolver')

function makeFileId(filePath) {
	return 'vid_' + crypto.createHash('sha256').update(pathKey(filePath)).digest('hex').slice(0, 16)
}

function getSources(t) {
	return ['dht:' + t.infoHash]
		.concat((t.announce || []).map(x => 'tracker:' + x))
}

async function indexVideoFile(fPath, options = {}) {
	const resolved = path.resolve(fPath)
	const stat = await fs.promises.stat(resolved)
	if (!stat.isFile()) return null

	const [hashResult, subtitles, imdb] = await Promise.all([
		computeOpenSubtitlesHash(resolved).catch(() => ({ hash: null, size: stat.size })),
		findLocalSubtitlesForVideo(resolved, options.siblingVideoCount || 1).catch(() => []),
		resolveImdbForFile({
			filePath: resolved,
			fileLength: stat.size,
			manualOverride: options.manualOverride || null,
			enableOnlineLookup: options.enableOnlineLookup !== false,
			fetchFn: options.fetchFn,
			nameToImdbFn: options.nameToImdbFn,
		}),
	])

	const id = makeFileId(resolved)
	const file = {
		id,
		path: resolved,
		name: path.basename(resolved),
		dir: path.dirname(resolved),
		length: hashResult.size,
		mtimeMs: stat.mtimeMs,
		dateModified: stat.mtime,
		videoHash: hashResult.hash,
		parsedName: imdb.parsedName,
		year: imdb.year,
		type: imdb.type,
		imdb_id: imdb.imdb_id,
		imdbSource: imdb.imdbSource,
		season: imdb.season,
		episode: imdb.episode,
		subtitles,
		_lookupFailed: Boolean(imdb.lookupFailed),
	}

	const itemId = file.imdb_id
		? consts.PREFIX_LOCAL + file.imdb_id
		: consts.PREFIX_LOCAL_FILE + file.id

	return {
		id: file.id,
		dateModified: stat.mtime,
		itemId,
		imdb_id: file.imdb_id,
		mediaType: file.imdb_id ? file.type : 'other',
		name: file.parsedName || file.name,
		files: [file],
	}
}

async function indexParsedTorrentAsync(torrent, options = {}) {
	torrent = torrent || {}
	const ih = (torrent.infoHash || '').toLowerCase()
	const name = torrent.name

	const rawFiles = (torrent.files || [])
		.map((f, i) => Object.assign({}, f, { idx: i }))
		.filter(x => x.path && consts.VIDEO_EXTENSIONS.test(x.path))

	if (!rawFiles.length) {
		return { files: [] }
	}

	const processedFiles = await Promise.all(rawFiles.map(async f => {
		const imdb = await resolveImdbForFile({
			filePath: f.path,
			fileLength: f.length || 0,
			enableOnlineLookup: options.enableOnlineLookup !== false,
			fetchFn: options.fetchFn,
			nameToImdbFn: options.nameToImdbFn,
		})
		return Object.assign({}, f, {
			parsedName: imdb.parsedName,
			year: imdb.year,
			type: imdb.type,
			imdb_id: imdb.imdb_id,
			season: imdb.season,
			episode: imdb.episode,
		})
	}))

	return {
		itemId: consts.PREFIX_BT + ih,
		ih,
		name,
		files: processedFiles,
		sources: torrent.announce ? getSources(torrent) : null,
	}
}

function indexParsedTorrent(torrent, cb, options) {
	const promise = indexParsedTorrentAsync(torrent, options)
	if (typeof cb === 'function') {
		promise.then(res => cb(null, res), err => cb(err))
		return
	}
	return promise
}

async function indexTorrentFile(fPath, options = {}) {
	const buf = await fs.promises.readFile(fPath)
	const torrent = parseTorrent(buf)
	return indexParsedTorrentAsync(torrent, options)
}

function indexFile(fPath, cb, options = {}) {
	const promise = (async () => {
		if (consts.TORRENT_EXTENSION.test(fPath)) {
			return indexTorrentFile(fPath, options)
		}
		if (!consts.VIDEO_EXTENSIONS.test(fPath) || consts.TEMP_DOWNLOAD_EXTENSIONS.test(fPath)) {
			return { files: [] }
		}
		return indexVideoFile(fPath, options)
	})()

	if (typeof cb === 'function') {
		promise.then(res => cb(null, res), err => cb(err))
		return
	}
	return promise
}

module.exports = {
	indexFile,
	indexVideoFile,
	indexTorrentFile,
	indexParsedTorrent,
	indexParsedTorrentAsync,
	makeFileId,
}
