const fs = require('fs')
const os = require('os')
const path = require('path')
const tape = require('tape')
const { createLocalFoldersAddon } = require('..')

const fetchFn = typeof globalThis.fetch === 'function'
	? globalThis.fetch.bind(globalThis)
	: require('node-fetch')

tape('addon HTTP integration: custom folders, catalogs, streams, Range 206, subtitles, and /configure API', async t => {
	const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'addon-e2e-'))
	const folderA = path.join(tmpDir, 'Filmes_Dominio_Publico')
	const folderB = path.join(tmpDir, 'Outra_Pasta')
	const movieDir = path.join(folderA, 'Night.of.the.Living.Dead.1968.1080p')
	const subsDir = path.join(movieDir, 'Subs')
	const seriesDir = path.join(folderA, 'Pioneer.One')
	await fs.promises.mkdir(subsDir, { recursive: true })
	await fs.promises.mkdir(seriesDir, { recursive: true })
	await fs.promises.mkdir(folderB, { recursive: true })

	// 1. Public-domain movie with 3 local subtitles (including Windows-1252 Portuguese)
	const movieFile = path.join(movieDir, 'Night.of.the.Living.Dead.1968.1080p.mp4')
	const movieContent = Buffer.alloc(140 * 1024)
	for (let i = 0; i < movieContent.length; i++) movieContent[i] = (i * 7) % 256
	await fs.promises.writeFile(movieFile, movieContent)
	await fs.promises.writeFile(path.join(movieDir, 'movie.nfo'), 'tt0063350\n')

	// Windows-1252 Portuguese subtitle ("Ação!")
	const ptSubBytes = Buffer.concat([
		Buffer.from('1\r\n00:00:01,000 --> 00:00:04,000\r\n'),
		Buffer.from([0x41, 0xe7, 0xe3, 0x6f, 0x21]), // Ação!
		Buffer.from('\r\n'),
	])
	await fs.promises.writeFile(path.join(subsDir, '14_Portuguese_BR.srt'), ptSubBytes)
	await fs.promises.writeFile(path.join(subsDir, '2_English.srt'), '1\n00:00:01,000 --> 00:00:04,000\nAction!\n')
	await fs.promises.writeFile(path.join(movieDir, 'Night.of.the.Living.Dead.1968.1080p.es.vtt'), 'WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nAccion!\n')

	// 2. Public-domain series (Pioneer One, tt1748166) with 2 episodes
	const ep1File = path.join(seriesDir, 'Pioneer.One.S01E01.720p.mkv')
	const ep2File = path.join(seriesDir, 'Pioneer.One.S01E02.720p.mkv')
	await fs.promises.writeFile(ep1File, Buffer.alloc(132 * 1024, 0x41))
	await fs.promises.writeFile(ep2File, Buffer.alloc(132 * 1024, 0x42))
	await fs.promises.writeFile(path.join(seriesDir, 'tvshow.nfo'), 'tt1748166\n')
	await fs.promises.writeFile(path.join(seriesDir, 'Pioneer.One.S01E01.720p.en.srt'), '1\n00:00:01,000 --> 00:00:02,000\nEp1\n')
	await fs.promises.writeFile(path.join(seriesDir, 'Pioneer.One.S01E02.720p.en.srt'), '1\n00:00:01,000 --> 00:00:02,000\nEp2\n')

	// 3. Unrecognized movie in folderB (will be added dynamically via /api/folders/add!)
	const extraVideo = path.join(folderB, 'Video_Sem_IMDB.mp4')
	await fs.promises.writeFile(extraVideo, Buffer.alloc(130 * 1024, 0x55))
	await fs.promises.writeFile(path.join(folderB, 'Video_Sem_IMDB.srt'), '1\n00:00:01,000 --> 00:00:02,000\nLegenda local\n')

	const cfgPath = path.join(tmpDir, 'config.json')
	const instance = createLocalFoldersAddon({
		port: 0,
		configPath: cfgPath,
		folders: [folderA],
		enableOnlineLookup: false,
		watch: false,
	})

	const info = await instance.start()
	const base = info.baseUrl

	try {
		// 1. Manifest checks
		const manifestResp = await fetchFn(`${base}/manifest.json`)
		t.equal(manifestResp.status, 200, 'manifest returns 200')
		t.equal(manifestResp.headers.get('access-control-allow-origin'), '*', 'manifest has CORS header')
		const manifest = await manifestResp.json()
		t.equal(manifest.id, 'org.stremio.local.folders', 'uses dedicated non-conflicting addon ID')
		t.equal(manifest.behaviorHints.configurable, true, 'manifest declares configurable')
		t.ok(manifest.resources.some(r => (r.name || r) === 'subtitles'), 'manifest declares subtitles resource')
		t.deepEqual(manifest.catalogs.map(c => c.type), ['movie', 'series', 'other'], 'exposes movie, series, and other catalogs')

		// 2. Typed movie & series catalogs (crucial for OpenSubtitles v3!)
		const moviesCat = await (await fetchFn(`${base}/catalog/movie/local-movies.json`)).json()
		t.equal(moviesCat.metas.length, 1, 'local-movies has 1 movie')
		t.equal(moviesCat.metas[0].id, 'tt0063350', 'movie uses real IMDb tt ID')
		t.equal(moviesCat.metas[0].type, 'movie', 'movie has type=movie')

		const searchCat = await (await fetchFn(`${base}/catalog/movie/local-movies/search=Living.json`)).json()
		t.equal(searchCat.metas.length, 1, 'catalog search matches movie')
		const emptySearch = await (await fetchFn(`${base}/catalog/movie/local-movies/search=Nonexistent.json`)).json()
		t.equal(emptySearch.metas.length, 0, 'catalog search filters non-matching')

		const seriesCat = await (await fetchFn(`${base}/catalog/series/local-series.json`)).json()
		t.equal(seriesCat.metas.length, 1, 'local-series has 1 series')
		t.equal(seriesCat.metas[0].id, 'tt1748166', 'series uses real IMDb tt ID')

		// 3. Stream handler for movie: HTTP URL + behaviorHints (videoHash/videoSize/filename) + inline subtitles
		const streamResp = await (await fetchFn(`${base}/stream/movie/tt0063350.json`)).json()
		t.equal(streamResp.streams.length, 1, 'returns 1 stream for tt0063350')
		const stream = streamResp.streams[0]
		t.ok(stream.url.startsWith(`${base}/video/`), 'stream uses local HTTP URL instead of file://')
		t.equal(stream.behaviorHints.filename, 'Night.of.the.Living.Dead.1968.1080p.mp4', 'behaviorHints.filename set')
		t.equal(stream.behaviorHints.videoSize, movieContent.length, 'behaviorHints.videoSize exact')
		t.match(stream.behaviorHints.videoHash, /^[0-9a-f]{16}$/, 'behaviorHints.videoHash is valid 16-char OSHash')
		t.equal(stream.subtitles.length, 3, 'stream.subtitles contains all 3 local subtitles')
		t.equal(stream.subtitles[0].lang, 'por', 'first subtitle is Portuguese')

		// 4. Subtitles resource handler returns identical IDs/URLs (automatic deduplication in stremio-video!)
		const subExtra = `videoHash=${stream.behaviorHints.videoHash}&videoSize=${stream.behaviorHints.videoSize}&filename=${encodeURIComponent(stream.behaviorHints.filename)}`
		const subsRes = await (await fetchFn(`${base}/subtitles/movie/tt0063350/${subExtra}.json`)).json()
		t.equal(subsRes.subtitles.length, 3, 'subtitles resource returns all 3 local subtitles')
		t.deepEqual(
			subsRes.subtitles.map(s => ({ id: s.id, url: s.url, lang: s.lang })),
			stream.subtitles.map(s => ({ id: s.id, url: s.url, lang: s.lang })),
			'subtitles resource matches stream.subtitles IDs and URLs identically'
		)

		// 5. Series stream & episode subtitle isolation
		const ep1StreamResp = await (await fetchFn(`${base}/stream/series/tt1748166:1:1.json`)).json()
		t.equal(ep1StreamResp.streams.length, 1, 'S01E01 returns 1 stream')
		t.equal(ep1StreamResp.streams[0].subtitles.length, 1, 'S01E01 gets only its own subtitle')
		t.ok(ep1StreamResp.streams[0].subtitles[0].label.includes('S01E01'), 'subtitle belongs to S01E01')

		// 6. Video HTTP HEAD & Range 206 Partial Content
		const headResp = await fetchFn(stream.url, { method: 'HEAD' })
		t.equal(headResp.status, 200, 'HEAD /video returns 200')
		t.equal(headResp.headers.get('accept-ranges'), 'bytes', 'Accept-Ranges: bytes')
		t.equal(headResp.headers.get('content-length'), String(movieContent.length), 'exact Content-Length')
		t.equal(headResp.headers.get('content-type'), 'video/mp4', 'video/mp4 MIME type')

		const rangeResp = await fetchFn(stream.url, { headers: { Range: 'bytes=100-1123' } })
		t.equal(rangeResp.status, 206, 'Range request returns 206 Partial Content')
		t.equal(rangeResp.headers.get('content-range'), `bytes 100-1123/${movieContent.length}`, 'exact Content-Range')
		const rangeBuf = Buffer.from(await rangeResp.arrayBuffer())
		t.equal(rangeBuf.length, 1024, 'returned exact 1024 bytes')
		t.ok(rangeBuf.equals(movieContent.subarray(100, 1124)), 'returned bytes match file slice exactly')

		const badRangeResp = await fetchFn(stream.url, { headers: { Range: 'bytes=999999999-' } })
		t.equal(badRangeResp.status, 416, 'out-of-bounds range returns 416')

		// 7. Subtitle HTTP serving converts Windows-1252 to clean UTF-8 + CORS
		const ptSubResp = await fetchFn(stream.subtitles[0].url)
		t.equal(ptSubResp.status, 200, 'GET /subtitle returns 200')
		t.equal(ptSubResp.headers.get('access-control-allow-origin'), '*', 'subtitle has CORS header')
		const ptSubText = await ptSubResp.text()
		t.ok(ptSubText.includes('Ação!'), 'Portuguese Windows-1252 accents served cleanly as UTF-8')

		// 8. Unauthorized/unknown IDs return 404
		t.equal((await fetchFn(`${base}/video/vid_doesnotexist/x.mp4`)).status, 404, 'unknown video returns 404')
		t.equal((await fetchFn(`${base}/subtitle/sub_doesnotexist/x.srt`)).status, 404, 'unknown subtitle returns 404')

		// 9. /configure UI + REST API to dynamically add folderB & verify unrecognized video + manual IMDb override
		const uiResp = await fetchFn(`${base}/configure`)
		t.equal(uiResp.status, 200, '/configure serves HTML page')
		t.ok((await uiResp.text()).includes('Local Folders'), '/configure contains UI')

		const cfgResp = await fetchFn(`${base}/api/config`)
		t.equal(cfgResp.headers.get('access-control-allow-private-network'), 'true', 'sets Private Network Access CORS header')
		const cfgData = await cfgResp.json()
		t.equal(cfgData.stremioInstallUrl, null, 'does not emit broken stremio:// link for local http:// manifest')
		t.equal(
			cfgData.stremioWebInstallUrl,
			`https://web.stremio.com/#/addons?addon=${encodeURIComponent(`${base}/manifest.json`)}`,
			'provides valid Stremio Web install URL'
		)

		const healthResp = await fetchFn(`${base}/api/health`)
		t.equal(healthResp.status, 200, '/api/health returns 200')
		const healthData = await healthResp.json()
		t.equal(healthData.ok, true, '/api/health reports ok=true')
		t.equal(healthData.addonId, 'org.stremio.local.folders', '/api/health reports addonId')

		const preflightResp = await fetchFn(`${base}/catalog/movie/local-movies.json`, {
			method: 'OPTIONS',
			headers: {
				Origin: 'https://web.stremio.com',
				'Access-Control-Request-Method': 'GET',
				'Access-Control-Request-Headers': 'X-Custom-Header, Cache-Control',
				'Access-Control-Request-Private-Network': 'true',
			},
		})
		t.equal(preflightResp.status, 204, 'OPTIONS preflight returns 204')
		t.equal(
			preflightResp.headers.get('access-control-allow-headers'),
			'X-Custom-Header, Cache-Control',
			'reflects requested CORS headers dynamically'
		)

		const addResp = await fetchFn(`${base}/api/folders/add`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ path: folderB }),
		})
		t.equal(addResp.status, 200, '/api/folders/add succeeds')

		const otherCat = await (await fetchFn(`${base}/catalog/other/local-files.json`)).json()
		t.equal(otherCat.metas.length, 1, 'unrecognized video from newly added folder appears in local-files')
		const otherId = otherCat.metas[0].id
		const otherMeta = await (await fetchFn(`${base}/meta/other/${encodeURIComponent(otherId)}.json`)).json()
		t.equal(otherMeta.meta.videos.length, 1, 'meta handler returns playable video')
		t.equal(otherMeta.meta.videos[0].stream.subtitles.length, 1, 'unrecognized video still gets its local subtitle')

		// Manually link an IMDb ID via /api/override -> immediately moves into local-movies!
		const overrideResp = await fetchFn(`${base}/api/override`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ filePath: extraVideo, imdbId: 'tt1254207', type: 'movie' }),
		})
		t.equal(overrideResp.status, 200, '/api/override succeeds')

		const moviesAfter = await (await fetchFn(`${base}/catalog/movie/local-movies.json`)).json()
		t.equal(moviesAfter.metas.length, 2, 'manually linked movie now appears in local-movies')
		const overriddenStreams = await (await fetchFn(`${base}/stream/movie/tt1254207.json`)).json()
		t.equal(overriddenStreams.streams.length, 1, 'stream handler immediately serves manually linked movie')
		t.equal(overriddenStreams.streams[0].subtitles.length, 1, 'manually linked movie keeps its local subtitle')

		// Remove folderB -> video immediately disappears and its old URL returns 404
		const oldVideoUrl = overriddenStreams.streams[0].url
		const remResp = await fetchFn(`${base}/api/folders/remove`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ path: folderB }),
		})
		t.equal(remResp.status, 200, '/api/folders/remove succeeds')
		t.equal((await fetchFn(oldVideoUrl)).status, 404, 'removed folder video is no longer accessible')
	} finally {
		await instance.stop()
		await fs.promises.rm(tmpDir, { recursive: true, force: true })
	}

	t.end()
})

tape('addon HTTP startup: backgroundInitialScan opens port immediately and serves cached catalogs on reboot', async t => {
	const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'addon-bg-'))
	const mediaDir = path.join(tmpDir, 'Midia')
	await fs.promises.mkdir(mediaDir, { recursive: true })

	await fs.promises.writeFile(
		path.join(mediaDir, 'Big.Buck.Bunny.2008.tt1254207.mp4'),
		Buffer.alloc(130 * 1024, 0x11)
	)

	const cfgPath = path.join(tmpDir, 'config.json')
	// First run populates library-cache.json
	const first = createLocalFoldersAddon({
		port: 0,
		configPath: cfgPath,
		folders: [mediaDir],
		enableOnlineLookup: false,
		watch: false,
	})
	await first.start()
	await first.stop()

	// Second run (simulated reboot with backgroundInitialScan: true)
	const second = createLocalFoldersAddon({
		port: 0,
		configPath: cfgPath,
		folders: [mediaDir],
		enableOnlineLookup: false,
		watch: false,
		backgroundInitialScan: true,
	})
	const info = await second.start()
	try {
		const health = await (await fetchFn(`${info.baseUrl}/api/health`)).json()
		t.equal(health.ok, true, 'health responds immediately with backgroundInitialScan')
		t.equal(health.hydratedFromCache, true, 'reported hydratedFromCache=true on reboot')

		const moviesCat = await (await fetchFn(`${info.baseUrl}/catalog/movie/local-movies.json`)).json()
		t.equal(moviesCat.metas.length, 1, 'catalog serves cached movie immediately after reboot')
		t.equal(moviesCat.metas[0].id, 'tt1254207', 'cached movie IMDb ID matches')
	} finally {
		await second.stop()
		await fs.promises.rm(tmpDir, { recursive: true, force: true })
	}

	t.end()
})
