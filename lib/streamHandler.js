const path = require('path')
const consts = require('./consts')
const { buildStremioSubtitleObjects } = require('./subtitles')

function formatBytes(bytes) {
	if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
	const units = ['B', 'KB', 'MB', 'GB', 'TB']
	let val = bytes
	let idx = 0
	while (val >= 1024 && idx < units.length - 1) {
		val /= 1024
		idx++
	}
	return `${val.toFixed(idx === 0 ? 0 : 2)} ${units[idx]}`
}

function buildLocalStreamObject(file, baseUrl) {
	const subtitles = buildStremioSubtitleObjects(file.subtitles, baseUrl)
	const folderName = path.basename(file.dir || path.dirname(file.path))
	const details = [`📁 ${folderName}`, formatBytes(file.length)]
	if (subtitles.length > 0) {
		details.push(`💬 ${subtitles.length} ${subtitles.length === 1 ? 'legenda local' : 'legendas locais'}`)
	}

	const behaviorHints = {
		filename: file.name,
		videoSize: file.length,
		bingeGroup: `local-folders-${file.imdb_id || file.id}`,
	}
	if (file.videoHash) {
		behaviorHints.videoHash = file.videoHash
	}

	const stream = {
		name: consts.ADDON_NAME,
		title: `${file.name}\n${details.join(' · ')}`,
		url: `${baseUrl}/video/${file.id}/${encodeURIComponent(file.name)}`,
		behaviorHints,
	}
	if (subtitles.length > 0) {
		stream.subtitles = subtitles
	}
	return stream
}

async function streamHandler(scanner, getBaseUrl, args) {
	if (!args || !args.id || !args.id.startsWith(consts.PREFIX_IMDB) || !consts.INTERESTING_TYPE.includes(args.type)) {
		return { streams: [], cacheMaxAge: 0 }
	}

	if (scanner && typeof scanner.waitForReady === 'function') {
		await scanner.waitForReady(4000)
	}

	const baseUrl = typeof getBaseUrl === 'function' ? getBaseUrl() : getBaseUrl
	const streams = []

	// 1. Local video files matching this IMDb ID (or tt:season:episode)
	const matchedVideos = scanner.getVideosForImdbRequest(args.type, args.id)
	for (const video of matchedVideos) {
		const fresh = await scanner.ensureFreshFile(video)
		if (!fresh) continue
		streams.push(buildLocalStreamObject(fresh, baseUrl))
	}

	// 2. Local .torrent files matching this IMDb ID
	const matchedTorrents = scanner.getTorrentStreamsForImdbRequest(args.type, args.id)
	for (const { entry, file, idx } of matchedTorrents) {
		streams.push({
			name: `${consts.ADDON_NAME} (Torrent)`,
			title: path.basename(file.path),
			infoHash: entry.ih,
			fileIdx: idx,
			sources: entry.sources || undefined,
			behaviorHints: {
				filename: path.basename(file.path),
				videoSize: file.length || undefined,
			},
		})
	}

	return {
		streams,
		cacheMaxAge: 0,
	}
}

module.exports = streamHandler
module.exports.buildLocalStreamObject = buildLocalStreamObject
module.exports.formatBytes = formatBytes
