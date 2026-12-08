const { buildStremioSubtitleObjects } = require('./subtitles')

async function subtitlesHandler(scanner, getBaseUrl, args) {
	if (!args || !args.id) {
		return { subtitles: [], cacheMaxAge: 0 }
	}

	const baseUrl = typeof getBaseUrl === 'function' ? getBaseUrl() : getBaseUrl
	const matchedVideos = scanner.findVideosForSubtitlesRequest({
		type: args.type,
		id: args.id,
		extra: args.extra || {},
	})

	const seen = new Set()
	const subtitles = []

	for (const video of matchedVideos) {
		const fresh = await scanner.ensureFreshFile(video)
		if (!fresh || !Array.isArray(fresh.subtitles)) continue
		for (const track of buildStremioSubtitleObjects(fresh.subtitles, baseUrl)) {
			if (seen.has(track.id)) continue
			seen.add(track.id)
			subtitles.push(track)
		}
	}

	return {
		subtitles,
		cacheMaxAge: 0,
	}
}

module.exports = subtitlesHandler
