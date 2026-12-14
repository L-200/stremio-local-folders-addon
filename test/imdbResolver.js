const tape = require('tape')
const {
	clearLookupCache,
	parseVideoInfo,
	resolveImdbForFile,
} = require('../lib/imdbResolver')

tape('imdbResolver: parses anime dash episodes and ignores audio multiplier noise (2.0x2 / FLACx2)', t => {
	const ep11 = parseVideoInfo(
		'C:\\midia\\filmes_magnet\\Mobile Suit Gundam (BDRip 1440x1080p x265 HEVC FLACx2 2.0x2)(Dual Audio)[sxales]\\Mobile Suit Gundam - 11 (BDRip 1440x1080p x265 HEVC FLACx2 2.0x2)(Dual Audio)[sxales].mkv'
	)
	t.equal(ep11.type, 'series', 'anime episode recognized as series')
	t.equal(ep11.season, 1, 'defaults single-season anime to season 1')
	t.equal(ep11.episode, 11, 'extracts episode 11 instead of 2 from 2.0x2')
	t.equal(ep11.parsedName, 'Mobile Suit Gundam', 'extracts clean anime title')
	t.equal(ep11.isExtra, false, 'regular episode is not marked as extra')

	const ep43 = parseVideoInfo(
		'C:\\midia\\Mobile Suit Gundam - 43 END (BDRip 1440x1080p x265 HEVC FLACx2 2.0x2)(Dual Audio)[sxales].mkv'
	)
	t.equal(ep43.season, 1, 'END episode keeps season 1')
	t.equal(ep43.episode, 43, 'extracts episode 43 before END marker')

	const season2Anime = parseVideoInfo(
		'C:\\midia\\Frieren\\Season 2\\[SubsPlease] Frieren - 05 (1080p) [ABCDEF12].mkv'
	)
	t.equal(season2Anime.season, 2, 'uses single-season parent folder when present')
	t.equal(season2Anime.episode, 5, 'extracts episode 5')
	t.equal(season2Anime.parsedName, 'Frieren', 'strips subgroup prefix')

	const extras = [
		'C:\\midia\\Mobile Suit Gundam - 15 Sec. Spot (BDRip 1440x1080p x265 HEVC FLAC 2.0)[sxales].mkv',
		'C:\\midia\\Mobile Suit Gundam - Ep.1 Notice (BDRip 1440x1080p x265 HEVC FLAC 2.0)[sxales].mkv',
		'C:\\midia\\Mobile Suit Gundam - NCOP (BDRip 1440x1080p x265 HEVC FLAC 2.0)[sxales].mkv',
		'C:\\midia\\Mobile Suit Gundam - Sega Saturn - Stage 01 (BDRip 1440x1080p x265 HEVC FLAC 2.0)[sxales].mkv',
		'C:\\midia\\Mobile Suit Gundam 30th Anniversary Documentary (2010) (BDRip 1920x1080p x265 HEVC FLAC 2.0)[sxales].mkv',
	]
	for (const extraPath of extras) {
		const info = parseVideoInfo(extraPath)
		t.equal(info.isExtra, true, `extra flagged as isExtra: ${extraPath}`)
		t.equal(info.season, undefined, `extra has no season: ${extraPath}`)
		t.equal(info.episode, undefined, `extra has no episode: ${extraPath}`)
	}

	t.end()
})

tape('imdbResolver: explicit filename S/E wins over multi-season pack folder and non-Latin titles ignore parent folder', t => {
	const s1e1 = parseVideoInfo(
		'C:\\midia\\filmes_magnet\\[Cerberus] Mobile Suit Gundam 00 S1 + S2 + Movie [BD 1080p HEVC 10-bit AAC]\\Mobile Suit Gundam 00 1x01.mkv'
	)
	t.equal(s1e1.type, 'series', '1x01 recognized as series')
	t.equal(s1e1.season, 1, '1x01 keeps season 1 despite S2 in parent folder name')
	t.equal(s1e1.episode, 1, '1x01 extracts episode 1')

	const s2e25 = parseVideoInfo(
		'C:\\midia\\filmes_magnet\\[Cerberus] Mobile Suit Gundam 00 S1 + S2 + Movie [BD 1080p HEVC 10-bit AAC]\\Mobile Suit Gundam 00 2x25.mkv'
	)
	t.equal(s2e25.season, 2, '2x25 extracts season 2')
	t.equal(s2e25.episode, 25, '2x25 extracts episode 25')

	const cyrillic = parseVideoInfo('C:\\midia\\filmes_magnet\\Матрица.1999.WEB-DL.2160p.mkv')
	t.equal(cyrillic.parsedName, 'Матрица', 'preserves Cyrillic title instead of falling back to parent folder name')
	t.equal(cyrillic.year, 1999, 'extracts release year from Cyrillic filename')
	t.equal(cyrillic.type, 'movie', 'recognized as movie')

	const numberedInSeasonDir = parseVideoInfo('C:\\midia\\Some Show\\Season 2\\05.mkv')
	t.equal(numberedInSeasonDir.type, 'series', 'numeric file inside Season folder recognized as series')
	t.equal(numberedInSeasonDir.season, 2, 'reads season from parent folder')
	t.equal(numberedInSeasonDir.episode, 5, 'reads episode from numeric filename')

	t.end()
})

tape('imdbResolver: does not permanently cache network failures and deduplicates concurrent lookups', async t => {
	clearLookupCache()

	let online = false
	let fetchCalls = 0
	const mockFetch = async () => {
		fetchCalls++
		if (!online) throw new Error('EAI_AGAIN offline')
		return {
			ok: true,
			json: async () => ({
				metas: [{ id: 'tt0159172', name: 'Mobile Suit Gundam', releaseInfo: '1979-1980' }],
			}),
		}
	}
	const mockNti = (params, cb) => {
		if (!online) return cb(new Error('offline'))
		return cb(null, null)
	}

	// 1. Offline boot attempt fails -> marked lookupFailed and NOT cached
	const offlineRes = await resolveImdbForFile({
		filePath: 'C:\\midia\\Mobile Suit Gundam - 01 (BDRip 1440x1080p x265 HEVC FLACx2 2.0x2)[sxales].mkv',
		enableOnlineLookup: true,
		fetchFn: mockFetch,
		nameToImdbFn: mockNti,
	})
	t.equal(offlineRes.imdb_id, null, 'offline lookup returns null imdb_id')
	t.equal(offlineRes.lookupFailed, true, 'offline lookup flags lookupFailed=true')

	// 2. Network comes back -> 3 concurrent episodes trigger only 1 Cinemeta request and all succeed
	online = true
	fetchCalls = 0
	const [r1, r2, r3] = await Promise.all([1, 2, 3].map(ep => resolveImdbForFile({
		filePath: `C:\\midia\\Mobile Suit Gundam - 0${ep} (BDRip 1440x1080p x265 HEVC FLACx2 2.0x2)[sxales].mkv`,
		enableOnlineLookup: true,
		fetchFn: mockFetch,
		nameToImdbFn: mockNti,
	})))

	t.equal(fetchCalls, 1, 'concurrent lookups for same series deduplicated to 1 HTTP request')
	t.equal(r1.imdb_id, 'tt0159172', 'ep 1 resolved once online')
	t.equal(r2.imdb_id, 'tt0159172', 'ep 2 resolved once online')
	t.equal(r3.imdb_id, 'tt0159172', 'ep 3 resolved once online')
	t.equal(r1.lookupFailed, false, 'successful lookup clears lookupFailed')

	clearLookupCache()
	t.end()
})
