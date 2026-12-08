const fs = require('fs')
const os = require('os')
const path = require('path')
const tape = require('tape')
const {
	ConfigManager,
	browseDirectory,
	isPathInsideFolder,
	isPathInsideConfiguredFolders,
} = require('../lib/config')

tape('config: path containment security checks (POSIX and Windows)', t => {
	// POSIX
	t.ok(isPathInsideFolder('/movies/sub/a.mkv', '/movies', 'linux'), 'POSIX nested file allowed')
	t.notOk(isPathInsideFolder('/movies2/a.mkv', '/movies', 'linux'), 'POSIX sibling prefix rejected')
	t.notOk(isPathInsideFolder('/movies/../etc/passwd', '/movies', 'linux'), 'POSIX traversal rejected')

	// Windows 11
	t.ok(isPathInsideFolder('d:\\filmes\\Sub\\filme.mkv', 'D:\\Filmes', 'win32'), 'Windows case-insensitive nested file allowed')
	t.notOk(isPathInsideFolder('D:\\Filmes2\\filme.mkv', 'D:\\Filmes', 'win32'), 'Windows sibling prefix rejected')
	t.notOk(isPathInsideFolder('D:\\Filmes\\..\\Windows\\System32\\cmd.exe', 'D:\\Filmes', 'win32'), 'Windows traversal rejected')
	t.notOk(isPathInsideFolder('C:\\Users\\Lucas\\filme.mkv', 'D:\\Filmes', 'win32'), 'Windows different drive rejected')

	t.ok(isPathInsideConfiguredFolders('D:\\Series\\ep1.mkv', ['D:\\Filmes', 'D:\\Series'], 'win32'), 'matches second configured folder')
	t.end()
})

tape('config: persists folders and IMDb overrides across reloads', async t => {
	const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cfg-test-'))
	const mediaDir = path.join(tmpDir, 'MyMovies')
	await fs.promises.mkdir(mediaDir, { recursive: true })
	const cfgPath = path.join(tmpDir, 'config.json')

	const cm1 = new ConfigManager(cfgPath)
	await cm1.load()
	t.deepEqual(cm1.get().folders, [], 'starts with empty folders')

	await cm1.addFolder(mediaDir)
	t.equal(cm1.get().folders.length, 1, 'folder added')

	const sampleFile = path.join(mediaDir, 'sample.mp4')
	await cm1.setImdbOverride(sampleFile, { imdbId: 'TT0063350', type: 'movie' })

	// Reload from disk in a fresh instance
	const cm2 = new ConfigManager(cfgPath)
	await cm2.load()
	t.deepEqual(cm2.get().folders, [path.resolve(mediaDir)], 'folder persisted across reload')
	const ov = cm2.getImdbOverride(sampleFile)
	t.equal(ov.imdbId, 'tt0063350', 'IMDb override normalized and persisted')
	t.equal(ov.type, 'movie', 'type persisted')

	await cm2.removeFolder(mediaDir)
	t.deepEqual(cm2.get().folders, [], 'folder removed')

	await fs.promises.rm(tmpDir, { recursive: true, force: true })
	t.end()
})

tape('config: browseDirectory lists subfolders and immediate media counts', async t => {
	const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'browse-test-'))
	const subA = path.join(tmpDir, 'Acao')
	const subB = path.join(tmpDir, 'Classicos')
	await fs.promises.mkdir(subA)
	await fs.promises.mkdir(subB)
	await fs.promises.writeFile(path.join(tmpDir, 'film.mp4'), 'x')
	await fs.promises.writeFile(path.join(tmpDir, 'film.pt-BR.srt'), 'x')
	await fs.promises.writeFile(path.join(tmpDir, 'downloading.mp4.!qB'), 'x')

	const res = await browseDirectory(tmpDir)
	t.equal(res.currentPath, path.resolve(tmpDir), 'currentPath matches')
	t.equal(res.entries.length, 2, 'lists both subdirectories')
	t.equal(res.entries[0].name, 'Acao', 'sorted alphabetically')
	t.equal(res.stats.videos, 1, 'counts video file and ignores .!qB partial file')
	t.equal(res.stats.subtitles, 1, 'counts subtitle file')
	t.ok(Array.isArray(res.shortcuts), 'includes quick shortcuts')

	await fs.promises.rm(tmpDir, { recursive: true, force: true })
	t.end()
})
