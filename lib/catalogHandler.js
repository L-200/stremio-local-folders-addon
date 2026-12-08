async function catalogHandler(scanner, args) {
	const search = args && args.extra && args.extra.search ? args.extra.search : ''
	const metas = scanner.getVideosForCatalog(args.type, search)
	return {
		metas,
		cacheMaxAge: 0,
	}
}

module.exports = catalogHandler
