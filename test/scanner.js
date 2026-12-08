const fs = require('fs')
const os = require('os')
const path = require('path')
const tape = require('tape')
const { ConfigManager } = require('../lib/config')
const { LibraryScanner } = require('../lib/scanner')

tape('scanner: indexes custom folder, ignores partial downloads, detects new subs and file growth', async t => {
	const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'scanner-test-'))
	const mediaDir = path.join(tmpDir, 'PastaEscolhida')
	const movieDir = path.join(mediaDir, 'Night.of.the.Living.Dead.1968')
	await fs.promises.mkdir(movieDir, { recursive: true })

	const videoPath = path.join(movieDir, 'Night.of.the.Living.Dead.1968.mp4')
	const initialBuf = Buffer.alloc(130 * 1024, 0x22)
	await fs.promises.writeFile(videoPath, initialBuf)
	await fs.promises.writeFile(path.join(movieDir, 'movie.nfo'), 'https://www.imdb.com/title/tt0063350/\n')
	// Partial torrent file must be ignored
	await fs.promises.writeFile(path.join(mediaDir, 'Downloading.Movie.mkv.!qB'), Buffer.alloc(70 * 1024))
	// Unrecognized file must STILL appear in 'other' catalog
	const unknownPath = path.join(mediaDir, 'Meu_Video_Caseiro.mp4')
	await fs.promises.writeFile(unknownPath, Buffer.alloc(80 * 1024, 0x33))

	const cfgPath = path.join(tmpDir, 'config.json')
	const configManager = new ConfigManager(cfgPath, [mediaDir])
	await configManager.load()

	const scanner = new LibraryScanner(configManager, {
		enableOnlineLookup: false,
		watch: false,
	})
	await scanner.start()

	const summary = scanner.getSummary()
	t.equal(summary.totalVideos, 2, 'indexed 2 real videos and ignored .!qB file')
	t.equal(summary.moviesCount, 1, 'recognized Night of the Living Dead via movie.nfo')
	t.equal(summary.otherCount, 1, 'kept unrecognized video instead of dropping it')

	const movieStreams = scanner.getVideosForImdbRequest('movie', 'tt0063350')
	t.equal(movieStreams.length, 1, 'found movie by IMDb ID')
	const originalHash = movieStreams[0].videoHash
	t.ok(originalHash && originalHash.length === 16, 'computed 16-char OSHash')
	t.equal(movieStreams[0].subtitles.length, 0, 'initially 0 subtitles')

	// Simulate torrent finishing & dropping a subtitle file later
	await fs.promises.writeFile(videoPath, Buffer.concat([initialBuf, Buffer.alloc(16 * 1024, 0x77)]))
	await fs.promises.writeFile(path.join(movieDir, 'Night.of.the.Living.Dead.1968.pt-BR.srt'), '1\n00:00:01,000 --> 00:00:02,000\nEles vêm te pegar!\n')

	// ensureFreshFile should immediately update hash, size, and subtitles even before periodic rescan
	const fresh = await scanner.ensureFreshFile(movieStreams[0])
	t.notEqual(fresh.videoHash, originalHash, 'OSHash recalculated automatically when file grew')
	t.equal(fresh.length, initialBuf.length + 16 * 1024, 'size updated')
	t.equal(fresh.subtitles.length, 1, 'newly dropped subtitle picked up immediately')
	t.equal(fresh.subtitles[0].lang, 'por', 'Portuguese subtitle language detected')

	// Simulate deleting the unrecognized file -> removed on rescan
	await fs.promises.unlink(unknownPath)
	await scanner.rescan()
	t.equal(scanner.getSummary().totalVideos, 1, 'deleted video removed from library on rescan')

	scanner.stop()
	await fs.promises.rm(tmpDir, { recursive: true, force: true })
	t.end()
})

tape('scanner: fs.watch automatically detects newly added movie and subtitle without manual rescan', async t => {
	const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'scanner-watch-'))
	const mediaDir = path.join(tmpDir, 'WatchedMovies')
	await fs.promises.mkdir(mediaDir, { recursive: true })

	const cfgPath = path.join(tmpDir, 'config.json')
	const configManager = new ConfigManager(cfgPath, [mediaDir])
	await configManager.load()

	const scanner = new LibraryScanner(configManager, {
		enableOnlineLookup: false,
		watch: true,
		debounceMs: 150,
	})
	await scanner.start()
	t.equal(scanner.getSummary().totalVideos, 0, 'starts empty')

	const scanDetected = new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('fs.watch did not detect new files in time')), 5000)
		scanner.on('scan', summary => {
			if (summary.totalVideos === 1 && summary.totalSubtitles === 1) {
				clearTimeout(timer)
				resolve(summary)
			}
		})
	})

	// Drop a movie and subtitle into the watched folder while running
	await fs.promises.writeFile(path.join(mediaDir, 'Big.Buck.Bunny.2008.tt1254207.mp4'), Buffer.alloc(130 * 1024, 0x10))
	await fs.promises.writeFile(path.join(mediaDir, 'Big.Buck.Bunny.2008.tt1254207.pt-BR.srt'), '1\n00:00:01,000 --> 00:00:02,000\nOlá!\n')

	const summary = await scanDetected
	t.equal(summary.totalVideos, 1, 'fs.watch detected new movie automatically')
	t.equal(summary.totalSubtitles, 1, 'fs.watch detected new subtitle automatically')

	scanner.stop()
	await fs.promises.rm(tmpDir, { recursive: true, force: true })
	t.end()
})
