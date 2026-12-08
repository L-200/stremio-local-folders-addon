const consts = require('./consts')
const indexer = require('./indexer')
const mapEntryToMeta = require('./mapEntryToMeta')
const { buildLocalStreamObject } = require('./streamHandler')

const defaultFetch = typeof globalThis.fetch === 'function'
	? globalThis.fetch.bind(globalThis)
	: require('node-fetch')

async function getNonIndexedTorrent(engineUrl, ih, fetchFn = defaultFetch) {
	const resp = await fetchFn(`${engineUrl}/${ih}/create`, { method: 'POST' })
	const torrent = await resp.json()
	const entry = await indexer.indexParsedTorrentAsync(torrent)
	if (!entry) throw new Error('internal err: no entry from indexParsedTorrent')
	return entry
}

function mapLocalVideoToMetaVideo(file, baseUrl, uxTime, index) {
	const stream = buildLocalStreamObject(file, baseUrl)
	const videoId = [file.imdb_id, file.season, file.episode].filter(Boolean).join(':') ||
		(consts.PREFIX_LOCAL_FILE + file.id)
	const thumbnail = file.imdb_id
		? (file.season && file.episode
			? `${consts.METAHUB_EPISODES_URL}/${file.imdb_id}/${file.season}/${file.episode}/w780.jpg`
			: `${consts.METAHUB_URL}/background/medium/${file.imdb_id}/img`)
		: null

	return {
		id: videoId,
		title: file.name,
		publishedAt: file.dateModified || new Date(),
		released: new Date(uxTime - index * 60000),
		stream,
		season: file.season,
		episode: file.episode,
		thumbnail,
	}
}

function mapTorrentFileToMetaVideo(entry, file, uxTime, index) {
	const stream = {
		infoHash: entry.ih,
		fileIdx: file.idx,
		title: `${entry.ih}/${file.idx}`,
		sources: entry.sources || undefined,
	}
	const videoId = [file.imdb_id, file.season, file.episode].filter(Boolean).join(':')
	const thumbnail = file.imdb_id
		? (file.season && file.episode
			? `${consts.METAHUB_EPISODES_URL}/${file.imdb_id}/${file.season}/${file.episode}/w780.jpg`
			: `${consts.METAHUB_URL}/background/medium/${file.imdb_id}/img`)
		: null

	return {
		id: videoId || stream.title,
		title: file.name,
		publishedAt: entry.dateModified || new Date(),
		released: new Date(uxTime - index * 60000),
		stream,
		season: file.season,
		episode: file.episode,
		thumbnail,
	}
}

async function metaHandler(scanner, getBaseUrl, getEngineUrl, args) {
	const baseUrl = typeof getBaseUrl === 'function' ? getBaseUrl() : getBaseUrl
	const engineUrl = typeof getEngineUrl === 'function' ? getEngineUrl() : getEngineUrl
	const id = args && args.id ? String(args.id) : ''
	const uxTime = Date.now()

	// 1. Single local file item (unrecognized IMDb): local:file:<fileId>
	if (id.startsWith(consts.PREFIX_LOCAL_FILE)) {
		const fileId = id.slice(consts.PREFIX_LOCAL_FILE.length)
		const video = scanner.getVideoById(fileId)
		if (!video) return { meta: null, cacheMaxAge: 0 }
		const fresh = await scanner.ensureFreshFile(video)
		if (!fresh) return { meta: null, cacheMaxAge: 0 }

		const meta = {
			id,
			type: 'other',
			name: fresh.parsedName || fresh.name,
			description: `Arquivo local: ${fresh.path}`,
			showAsVideos: true,
			videos: [mapLocalVideoToMetaVideo(fresh, baseUrl, uxTime, 0)],
		}
		return { meta, cacheMaxAge: 0 }
	}

	// 2. Legacy local:<imdbId> item
	if (id.startsWith(consts.PREFIX_LOCAL)) {
		const imdbId = id.slice(consts.PREFIX_LOCAL.length)
		const files = []
		for (const v of scanner.videosById.values()) {
			if (v.imdb_id === imdbId) {
				const fresh = await scanner.ensureFreshFile(v)
				if (fresh) files.push(fresh)
			}
		}
		if (!files.length) return { meta: null, cacheMaxAge: 0 }

		files.sort((a, b) => (a.season || 0) - (b.season || 0) || (a.episode || 0) - (b.episode || 0))
		const meta = await mapEntryToMeta({
			itemId: id,
			name: files[0].parsedName || files[0].name,
			files,
		}, {
			id,
			type: 'other',
			fetchFn: scanner.options && scanner.options.fetchFn,
		})
		meta.videos = files.map((f, idx) => mapLocalVideoToMetaVideo(f, baseUrl, uxTime, idx))
		return { meta, cacheMaxAge: 0 }
	}

	// 3. BitTorrent item: bt:<infoHash>
	if (id.startsWith(consts.PREFIX_BT)) {
		let entry = scanner.getTorrentByItemId(id)
		if (!entry && engineUrl) {
			try {
				entry = await getNonIndexedTorrent(
					engineUrl,
					id.slice(consts.PREFIX_BT.length),
					scanner.options && scanner.options.fetchFn
				)
			} catch (_) {
				return { meta: null, cacheMaxAge: 0 }
			}
		}
		if (!entry) return { meta: null, cacheMaxAge: 0 }

		const sortedFiles = [...entry.files].sort(
			(a, b) => (a.season || 0) - (b.season || 0) || (a.episode || 0) - (b.episode || 0)
		)
		const meta = await mapEntryToMeta(entry, {
			id: entry.itemId,
			type: 'other',
			fetchFn: scanner.options && scanner.options.fetchFn,
		})
		meta.videos = sortedFiles.map((f, idx) => mapTorrentFileToMetaVideo(entry, f, uxTime, idx))
		return { meta, cacheMaxAge: 0 }
	}

	return { meta: null, cacheMaxAge: 0 }
}

module.exports = metaHandler
