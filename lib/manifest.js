const consts = require('./consts')
const pkg = require('../package')

function createManifest(options = {}) {
	const disableCatalogSupport = Boolean(options.disableCatalogSupport)
	const resources = [
		{ name: 'meta', types: ['other'], idPrefixes: [consts.PREFIX_LOCAL, consts.PREFIX_BT] },
		{ name: 'stream', types: ['movie', 'series'], idPrefixes: [consts.PREFIX_IMDB] },
		{ name: 'subtitles', types: ['movie', 'series', 'other'] },
	]
	if (!disableCatalogSupport) {
		resources.unshift('catalog')
	}

	const catalogs = disableCatalogSupport ? [] : [
		{
			type: 'movie',
			id: 'local-movies',
			name: 'Local Movies',
			extra: [{ name: 'search', isRequired: false }],
		},
		{
			type: 'series',
			id: 'local-series',
			name: 'Local Series',
			extra: [{ name: 'search', isRequired: false }],
		},
		{
			type: 'other',
			id: 'local-files',
			name: 'Local Files',
			extra: [{ name: 'search', isRequired: false }],
		},
	]

	return {
		id: consts.ADDON_ID,
		version: pkg.version,
		name: disableCatalogSupport ? `${consts.ADDON_NAME} (without catalog support)` : consts.ADDON_NAME,
		description: pkg.description,
		resources,
		types: ['movie', 'series', 'other'],
		catalogs,
		behaviorHints: {
			configurable: true,
			configurationRequired: false,
		},
	}
}

module.exports = createManifest()
module.exports.createManifest = createManifest
