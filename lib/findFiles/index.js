const events = require('events')
const os = require('os')
const { walkFolder } = require('../scanner')

/**
 * Pure cross-platform Node.js file finder replacing platform-specific shell scripts
 * (Windows PowerShell SystemIndex, macOS Spotlight mdfind, Unix find).
 * Accepts an array of custom folders (or defaults to [os.homedir()] for legacy callers).
 */
function findFiles(dirs, options = {}) {
	const ev = new events.EventEmitter()
	const folders = Array.isArray(dirs) && dirs.length ? dirs : [os.homedir()]
	const recursive = options.recursive !== false

	setImmediate(async () => {
		try {
			const state = {
				visitedRealDirs: new Set(),
				watchedDirs: new Set(),
				videosByDir: new Map(),
				torrentPaths: [],
				totalFiles: 0,
			}

			for (const folder of folders) {
				await walkFolder(folder, recursive, state)
			}

			for (const videoPaths of state.videosByDir.values()) {
				for (const f of videoPaths) {
					ev.emit('file', f)
				}
			}
			for (const t of state.torrentPaths) {
				ev.emit('file', t)
			}
			ev.emit('finished')
		} catch (err) {
			ev.emit('err', err)
		}
	})

	return ev
}

module.exports = findFiles
