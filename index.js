const { addonBuilder } = require('stremio-addon-sdk')
const consts = require('./lib/consts')
const { createManifest } = require('./lib/manifest')
const { ConfigManager } = require('./lib/config')
const { LibraryScanner } = require('./lib/scanner')
const catalogHandler = require('./lib/catalogHandler')
const metaHandler = require('./lib/metaHandler')
const streamHandler = require('./lib/streamHandler')
const subtitlesHandler = require('./lib/subtitlesHandler')
const { createServer } = require('./lib/server')

function createLocalFoldersAddon(options = {}) {
	const host = options.host || '127.0.0.1'
	let port = options.port !== undefined ? Number(options.port) : consts.DEFAULT_PORT
	let engineUrl = options.engineUrl || 'http://127.0.0.1:11470'
	let baseUrl = options.baseUrl || `http://${host}:${port}`

	const configManager = options.configManager || new ConfigManager(
		options.configPath,
		options.folders || []
	)

	const scanner = options.scanner || new LibraryScanner(configManager, {
		enableOnlineLookup: options.enableOnlineLookup !== false,
		watch: options.watch !== false,
		debounceMs: options.debounceMs,
		fetchFn: options.fetchFn,
		nameToImdbFn: options.nameToImdbFn,
		persistCache: options.persistCache !== false,
		cachePath: options.cachePath,
		scanConcurrency: options.scanConcurrency,
	})

	const manifest = createManifest({
		disableCatalogSupport: Boolean(options.disableCatalogSupport),
	})

	const builder = new addonBuilder(manifest)

	if (!options.disableCatalogSupport) {
		builder.defineCatalogHandler(args => catalogHandler(scanner, args))
	}
	builder.defineMetaHandler(args => metaHandler(scanner, () => baseUrl, () => engineUrl, args))
	builder.defineStreamHandler(args => streamHandler(scanner, () => baseUrl, args))
	builder.defineSubtitlesHandler(args => subtitlesHandler(scanner, () => baseUrl, args))

	const addonInterface = builder.getInterface()
	const app = createServer({
		addonInterface,
		configManager,
		scanner,
		getBaseUrl: () => baseUrl,
		onShutdown: options.onShutdown,
		logRequests: Boolean(options.logRequests),
	})

	let httpServer = null

	async function start(listenPort = port, listenHost = host) {
		await configManager.load()
		if (typeof scanner.hydrateFromCache === 'function') {
			await scanner.hydrateFromCache()
		}

		if (!options.backgroundInitialScan) {
			await scanner.start()
		}

		await new Promise((resolve, reject) => {
			httpServer = app.listen(listenPort, listenHost, () => {
				const addr = httpServer.address()
				if (addr && typeof addr === 'object') {
					port = addr.port
					if (!options.baseUrl) {
						baseUrl = `http://${listenHost}:${port}`
					}
				}
				resolve()
			})
			httpServer.on('error', reject)
		})

		if (options.backgroundInitialScan) {
			scanner.start().catch(err => {
				console.error('[scanner] Erro no scan inicial em segundo plano:', err.message || err)
			})
		}

		return {
			port,
			host: listenHost,
			baseUrl,
			manifestUrl: `${baseUrl}/manifest.json`,
			configureUrl: `${baseUrl}/configure`,
			server: httpServer,
		}
	}

	async function stop() {
		scanner.stop()
		if (httpServer) {
			await new Promise(resolve => httpServer.close(() => resolve()))
			httpServer = null
		}
	}

	function setEngineUrl(url) {
		engineUrl = url
	}

	return {
		app,
		addonInterface,
		configManager,
		scanner,
		start,
		stop,
		setEngineUrl,
		getBaseUrl: () => baseUrl,
	}
}

module.exports = {
	createLocalFoldersAddon,
}
