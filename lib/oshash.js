const fs = require('fs')

const CHUNK_SIZE = 65536 // 64 KiB
const MASK_64 = 0xffffffffffffffffn

async function readExact(fh, buffer, length, position) {
	let offset = 0
	while (offset < length) {
		const { bytesRead } = await fh.read(buffer, offset, length - offset, position + offset)
		if (bytesRead === 0) break
		offset += bytesRead
	}
	return offset
}

function sumUInt64LE(buffer, byteLength) {
	let sum = 0n
	const limit = byteLength - (byteLength % 8)
	for (let i = 0; i < limit; i += 8) {
		sum = (sum + buffer.readBigUInt64LE(i)) & MASK_64
	}
	return sum
}

/**
 * Pure computation helper for OpenSubtitles 64-bit hash (OSHash / MPC hash).
 * Compatible with OpenSubtitles v3 and Stremio's /opensubHash endpoint.
 */
function computeOpenSubtitlesHashFromBuffers(headBuf, tailBuf, fileSize) {
	if (fileSize < CHUNK_SIZE) return null
	let hash = BigInt(fileSize) & MASK_64
	hash = (hash + sumUInt64LE(headBuf, Math.min(headBuf.length, CHUNK_SIZE))) & MASK_64
	hash = (hash + sumUInt64LE(tailBuf, Math.min(tailBuf.length, CHUNK_SIZE))) & MASK_64
	return hash.toString(16).padStart(16, '0')
}

/**
 * Computes the 16-char lowercase hex OpenSubtitles hash and exact byte size of a local file.
 * Returns { hash: string | null, size: number }.
 */
async function computeOpenSubtitlesHash(filePath) {
	const fh = await fs.promises.open(filePath, 'r')
	try {
		const stat = await fh.stat()
		const fileSize = stat.size
		if (fileSize < CHUNK_SIZE) {
			return { hash: null, size: fileSize }
		}

		const headBuf = Buffer.allocUnsafe(CHUNK_SIZE)
		const tailBuf = Buffer.allocUnsafe(CHUNK_SIZE)

		const headRead = await readExact(fh, headBuf, CHUNK_SIZE, 0)
		const tailRead = await readExact(fh, tailBuf, CHUNK_SIZE, fileSize - CHUNK_SIZE)
		if (headRead < CHUNK_SIZE || tailRead < CHUNK_SIZE) {
			return { hash: null, size: fileSize }
		}

		return {
			hash: computeOpenSubtitlesHashFromBuffers(headBuf, tailBuf, fileSize),
			size: fileSize,
		}
	} finally {
		await fh.close()
	}
}

module.exports = {
	CHUNK_SIZE,
	computeOpenSubtitlesHash,
	computeOpenSubtitlesHashFromBuffers,
}
