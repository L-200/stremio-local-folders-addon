const pkg = require('../package')
const fs = require('fs')
const readline = require('readline')
const promisify = require('util').promisify

// The database structure is like:
// { id: PrimaryKey, entry: RecordedData, v: storageVersion }
function Storage(opts) {
	const self = this
	this.opts = Object.assign({
		entryIndexes: [],
		validateRecord: null,
	}, opts)

	this.indexes = {
		primaryKey: new Map(),
	}

	this.opts.entryIndexes.forEach(function(key) {
		self.indexes[key] = new Map()
	})

	let writeStream

	this.load = function(dbPath) {
		let truncate = false
		const open = promisify(fs.open)
		const close = promisify(fs.close)
		return open(dbPath, 'a+')
			.then(function(fd) {
				return new Promise(function(resolve) {
					const readStream = fs.createReadStream(null, { fd: fd, autoClose: false })
					readStream.on('error', onInternalErr)

					const rl = readline.createInterface({
						input: readStream,
						crlfDelay: Infinity,
					})
					rl.on('error', onInternalErr)
					rl.on('line', function(line) {
						if (!line.trim()) return
						try {
							const record = JSON.parse(line)
							if (record.v !== pkg.version) throw new Error('Version mismatch')
							if (self.opts.validateRecord) {
								self.opts.validateRecord(record.id, record.entry)
							}
							commitEntry(record.id, record.entry)
						} catch (_) {
							truncate = true
						}
					})
					rl.on('close', function() {
						Promise.resolve()
							.then(function() {
								if (truncate) {
									return close(fd).then(function() {
										return open(dbPath, 'w')
									})
								}
								return fd
							})
							.then(function(finalFd) {
								writeStream = fs.createWriteStream(null, { fd: finalFd, autoClose: false })
								writeStream.on('error', onInternalErr)
								if (truncate) {
									self.indexes.primaryKey.forEach(function(entry, key) {
										persistEntry(key, entry)
									})
								}
							})
							.catch(onInternalErr)
							.then(resolve)
					})
				})
			})
	}

	this.saveEntry = function(primaryKey, entry, cb) {
		if (self.indexes.primaryKey.has(primaryKey)) return cb && cb()
		commitEntry(primaryKey, entry)
		persistEntry(primaryKey, entry, cb)
	}

	this.getAggrEntry = function(index, key, groups) {
		const items = this.indexes[index].get(key)
		if (!items) return null

		let entry
		items.forEach(function(item) {
			if (!entry) {
				entry = Object.assign({}, item)
				return
			}
			for (const group of groups) {
				if (typeof entry[group] === 'undefined') return
				if (!Array.isArray(entry[group])) entry[group] = [entry[group]]
				entry[group] = entry[group].concat(item[group])
			}
		})

		return entry
	}

	function commitEntry(key, entry) {
		self.indexes.primaryKey.set(key, entry)

		self.opts.entryIndexes.forEach(function(property) {
			if (!entry[property]) return
			if (!self.indexes[property].has(entry[property])) {
				self.indexes[property].set(entry[property], new Map())
			}
			self.indexes[property].get(entry[property]).set(key, entry)
		})
	}

	function persistEntry(key, entry, cb) {
		if (!writeStream) return cb && cb(new Error('unable to persist, no fd'))
		writeStream.write(JSON.stringify({ id: key, entry: entry, v: pkg.version }) + '\n', cb)
	}

	function onInternalErr(err) {
		console.error('storage', err)
	}
}

module.exports = Storage
