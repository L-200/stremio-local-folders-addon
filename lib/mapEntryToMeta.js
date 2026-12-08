const consts = require('./consts')

const defaultFetch = typeof globalThis.fetch === 'function'
	? globalThis.fetch.bind(globalThis)
	: require('node-fetch')

function mapEntryToMeta(entry, options = {}) {
	const fetchFn = options.fetchFn || defaultFetch
	const files = Array.isArray(entry.files) ? entry.files : []
	const imdbIdFile = files.find(f => f && f.imdb_id)
	const biggestFileWithName = [...files]
		.sort((a, b) => (b.length || 0) - (a.length || 0))
		.find(f => f && f.parsedName)

	const metaId = options.id || entry.itemId
	const metaType = options.type || 'other'

	const genericMeta = {
		id: metaId,
		type: metaType,
		name: (biggestFileWithName && biggestFileWithName.parsedName) || entry.name || metaId,
		showAsVideos: true,
	}

	if (!imdbIdFile) {
		return Promise.resolve(genericMeta)
	}

	genericMeta.poster = `${consts.METAHUB_URL}/poster/medium/${imdbIdFile.imdb_id}/img`
	genericMeta.background = `${consts.METAHUB_URL}/background/medium/${imdbIdFile.imdb_id}/img`
	genericMeta.logo = `${consts.METAHUB_URL}/logo/medium/${imdbIdFile.imdb_id}/img`

	const controller = typeof AbortController === 'function' ? new AbortController() : null
	const timer = controller ? setTimeout(() => controller.abort(), 8000) : null

	return fetchFn(`${consts.CINEMETA_URL}/meta/${imdbIdFile.type}/${imdbIdFile.imdb_id}.json`, controller ? { signal: controller.signal } : {})
		.then(resp => {
			if (!resp || !resp.ok) throw new Error('cinemeta error')
			return resp.json()
		})
		.then(resp => {
			if (!(resp && resp.meta)) throw new Error('no meta found')
			const interestingFields = [
				'imdb_id', 'name', 'genre', 'director', 'cast', 'poster',
				'description', 'trailers', 'background', 'logo',
				'imdbRating', 'runtime', 'genres', 'releaseInfo',
			]
			const filtered = {}
			for (const key of interestingFields) {
				if (resp.meta[key] !== undefined) filtered[key] = resp.meta[key]
			}
			return Object.assign(filtered, {
				id: genericMeta.id,
				type: genericMeta.type,
			})
		})
		.catch(() => genericMeta)
		.finally(() => {
			if (timer) clearTimeout(timer)
		})
}

module.exports = mapEntryToMeta
