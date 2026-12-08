const fs = require('fs')
const os = require('os')
const path = require('path')
const tape = require('tape')
const {
	decodeSubtitleBufferToUtf8,
	findLocalSubtitlesForVideo,
	parseSubtitleMetadata,
	readSubtitleAsUtf8,
} = require('../lib/subtitles')

tape('subtitles: language and label detection avoids false positives from movie title', t => {
	// Movie named "Brazil" should NOT falsely detect pt-BR when subtitle is English!
	const sub1 = parseSubtitleMetadata('/movies/Brazil.1985.1080p.en.SDH.srt', 'Brazil.1985.1080p')
	t.equal(sub1.lang, 'eng', 'detects English despite "Brazil" in movie title')
	t.ok(sub1.label.includes('SDH'), 'preserves SDH tag in label')

	const sub2 = parseSubtitleMetadata('/movies/Subs/14_Portuguese_BR.srt', 'Night.of.the.Living.Dead.1968')
	t.equal(sub2.lang, 'por', 'maps Portuguese BR to ISO 639-2 por')
	t.ok(sub2.label.includes('Português (BR)'), 'shows Português (BR) in label')

	const sub3 = parseSubtitleMetadata('/movies/Movie.pt-BR.Forced.srt', 'Movie')
	t.equal(sub3.lang, 'por', 'maps pt-BR to por')
	t.ok(sub3.label.includes('Forced'), 'preserves Forced tag')

	const sub4 = parseSubtitleMetadata('/movies/Movie.srt', 'Movie')
	t.equal(sub4.lang, 'local', 'defaults untagged subtitle to local')

	t.end()
})

tape('subtitles: discovers flat, Subs/, and nested Subs/<stem>/ tracks and skips binary VobSub', async t => {
	const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'subs-movie-'))
	const movieDir = path.join(dir, 'Night.of.the.Living.Dead.1968.1080p')
	const subsDir = path.join(movieDir, 'Subs')
	const nestedSubsDir = path.join(subsDir, 'Night.of.the.Living.Dead.1968.1080p')
	await fs.promises.mkdir(nestedSubsDir, { recursive: true })

	const videoPath = path.join(movieDir, 'Night.of.the.Living.Dead.1968.1080p.mp4')
	await fs.promises.writeFile(videoPath, Buffer.alloc(16))
	await fs.promises.writeFile(path.join(movieDir, 'Night.of.the.Living.Dead.1968.1080p.pt-BR.srt'), '1\n00:00:01,000 --> 00:00:02,000\nOlá!\n')
	await fs.promises.writeFile(path.join(subsDir, '2_English.srt'), '1\n00:00:01,000 --> 00:00:02,000\nHello!\n')
	await fs.promises.writeFile(path.join(nestedSubsDir, '5_Spanish.vtt'), 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHola!\n')
	// Binary VobSub pair (.sub + .idx) must be skipped
	await fs.promises.writeFile(path.join(movieDir, 'vobsub.idx'), '# VobSub index\n')
	await fs.promises.writeFile(path.join(movieDir, 'vobsub.sub'), Buffer.from([0x00, 0x00, 0x01, 0xba]))

	const subs = await findLocalSubtitlesForVideo(videoPath, 1)
	t.equal(subs.length, 3, 'finds all 3 text subtitles and skips binary VobSub')
	t.equal(subs[0].lang, 'por', 'Portuguese prioritized first')
	t.equal(subs[1].lang, 'eng', 'English prioritized second')
	t.equal(subs[2].lang, 'spa', 'Spanish discovered in nested Subs/<stem>/')

	await fs.promises.rm(dir, { recursive: true, force: true })
	t.end()
})

tape('subtitles: isolates multi-episode series folders so E01 never gets E02 subtitles', async t => {
	const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'subs-series-'))
	const subsDir = path.join(dir, 'Subs')
	const ep1SubDir = path.join(subsDir, 'Pioneer.One.S01E01.720p')
	const ep2SubDir = path.join(subsDir, 'Pioneer.One.S01E02.720p')
	await fs.promises.mkdir(ep1SubDir, { recursive: true })
	await fs.promises.mkdir(ep2SubDir, { recursive: true })

	const ep1 = path.join(dir, 'Pioneer.One.S01E01.720p.mkv')
	const ep2 = path.join(dir, 'Pioneer.One.S01E02.720p.mkv')
	await fs.promises.writeFile(ep1, Buffer.alloc(16))
	await fs.promises.writeFile(ep2, Buffer.alloc(16))
	await fs.promises.writeFile(path.join(dir, 'Pioneer.One.S01E01.720p.pt-BR.srt'), 'ep1 pt')
	await fs.promises.writeFile(path.join(dir, 'Pioneer.One.S01E02.720p.pt-BR.srt'), 'ep2 pt')
	await fs.promises.writeFile(path.join(ep1SubDir, '2_English.srt'), 'ep1 en')
	await fs.promises.writeFile(path.join(ep2SubDir, '2_English.srt'), 'ep2 en')

	const ep1Subs = await findLocalSubtitlesForVideo(ep1, 2)
	const ep2Subs = await findLocalSubtitlesForVideo(ep2, 2)

	t.equal(ep1Subs.length, 2, 'E01 has exactly 2 subtitles')
	t.ok(ep1Subs.every(s => s.path.includes('S01E01')), 'all E01 subtitles belong to S01E01')
	t.equal(ep2Subs.length, 2, 'E02 has exactly 2 subtitles')
	t.ok(ep2Subs.every(s => s.path.includes('S01E02')), 'all E02 subtitles belong to S01E02')

	await fs.promises.rm(dir, { recursive: true, force: true })
	t.end()
})

tape('subtitles: converts Windows-1252 and UTF-16LE Portuguese accents cleanly to UTF-8', async t => {
	const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'subs-enc-'))

	// Windows-1252 bytes for "Ação, coração, não, é, ó!"
	const win1252Bytes = Buffer.from([
		0x41, 0xe7, 0xe3, 0x6f, 0x2c, 0x20, // Ação, 
		0x63, 0x6f, 0x72, 0x61, 0xe7, 0xe3, 0x6f, 0x2c, 0x20, // coração, 
		0x6e, 0xe3, 0x6f, 0x2c, 0x20, // não, 
		0xe9, 0x2c, 0x20, 0xf3, 0x21, // é, ó!
	])
	const win1252File = path.join(dir, 'pt-win1252.srt')
	await fs.promises.writeFile(win1252File, win1252Bytes)

	const decoded = (await readSubtitleAsUtf8(win1252File, 'por')).toString('utf8')
	t.equal(decoded, 'Ação, coração, não, é, ó!', 'Windows-1252 Portuguese accents converted cleanly')

	// UTF-16LE with BOM
	const utf16Text = 'Legenda UTF-16: éção!'
	const utf16Buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(utf16Text, 'utf16le')])
	t.equal(decodeSubtitleBufferToUtf8(utf16Buf, 'por'), utf16Text, 'UTF-16LE decoded cleanly')

	await fs.promises.rm(dir, { recursive: true, force: true })
	t.end()
})
