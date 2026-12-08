const fs = require('fs')
const os = require('os')
const path = require('path')
const tape = require('tape')
const { CHUNK_SIZE, computeOpenSubtitlesHash, computeOpenSubtitlesHashFromBuffers } = require('../lib/oshash')

tape('oshash: returns null for files smaller than 64 KiB', async t => {
	const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'oshash-small-'))
	const file = path.join(dir, 'tiny.mp4')
	await fs.promises.writeFile(file, Buffer.alloc(1024, 0xab))

	const res = await computeOpenSubtitlesHash(file)
	t.equal(res.hash, null, 'hash is null below 64 KiB')
	t.equal(res.size, 1024, 'size matches file length')

	await fs.promises.rm(dir, { recursive: true, force: true })
	t.end()
})

tape('oshash: computes exact 64-bit little-endian hash with wraparound and ignores middle bytes', async t => {
	const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'oshash-exact-'))
	const fileA = path.join(dir, 'videoA.mkv')
	const fileB = path.join(dir, 'videoB.mkv')

	// Build 200 KiB file: head (64 KiB) + middle (72 KiB) + tail (64 KiB)
	const head = Buffer.alloc(CHUNK_SIZE)
	const tail = Buffer.alloc(CHUNK_SIZE)
	for (let i = 0; i < CHUNK_SIZE; i += 8) {
		// Include large values near uint64 max to test modulo 2^64 overflow
		head.writeBigUInt64LE(0xfffffffffffffff0n + BigInt(i % 16), i)
		tail.writeBigUInt64LE(0x0123456789abcdefn + BigInt(i), i)
	}
	const middleA = Buffer.alloc(72 * 1024, 0x11)
	const middleB = Buffer.alloc(72 * 1024, 0x99)

	const totalSize = head.length + middleA.length + tail.length
	await fs.promises.writeFile(fileA, Buffer.concat([head, middleA, tail]))
	await fs.promises.writeFile(fileB, Buffer.concat([head, middleB, tail]))

	const expected = computeOpenSubtitlesHashFromBuffers(head, tail, totalSize)
	const resA = await computeOpenSubtitlesHash(fileA)
	const resB = await computeOpenSubtitlesHash(fileB)

	t.equal(resA.size, totalSize, 'exact size reported')
	t.equal(resA.hash.length, 16, '16 hex characters')
	t.equal(resA.hash, expected, 'matches reference buffer calculation')
	t.equal(resA.hash, resB.hash, 'middle bytes do not affect OSHash')

	// Exact 64 KiB zero-filled file: sum = 65536 + 0 + 0 = 0x0000000000010000
	const zeroFile = path.join(dir, 'zero64k.mp4')
	await fs.promises.writeFile(zeroFile, Buffer.alloc(CHUNK_SIZE, 0))
	const zeroRes = await computeOpenSubtitlesHash(zeroFile)
	t.equal(zeroRes.hash, '0000000000010000', 'exact 64 KiB zero file hash matches spec')

	// Overlapping 100 KiB file (head and tail overlap)
	const overlapFile = path.join(dir, 'overlap.mp4')
	const overlapBuf = Buffer.alloc(100 * 1024)
	for (let i = 0; i < overlapBuf.length; i++) overlapBuf[i] = i % 251
	await fs.promises.writeFile(overlapFile, overlapBuf)
	const overlapRes = await computeOpenSubtitlesHash(overlapFile)
	const overlapExpected = computeOpenSubtitlesHashFromBuffers(
		overlapBuf.subarray(0, CHUNK_SIZE),
		overlapBuf.subarray(overlapBuf.length - CHUNK_SIZE),
		overlapBuf.length
	)
	t.equal(overlapRes.hash, overlapExpected, 'overlapping head/tail file matches spec')

	await fs.promises.rm(dir, { recursive: true, force: true })
	t.end()
})
