#!/usr/bin/env node

const { spawn } = require('child_process')
const fs = require('fs')
const http = require('http')
const path = require('path')
const consts = require('../lib/consts')
const { createLocalFoldersAddon } = require('..')

function parseArgs(argv) {
	const opts = {
		port: Number(process.env.PORT) || consts.DEFAULT_PORT,
		host: process.env.HOST || '127.0.0.1',
		configPath: process.env.CONFIG_PATH || path.join(__dirname, '..', 'config.json'),
		logPath: process.env.LOG_PATH || null,
		folders: [],
		open: false,
		restart: false,
		watch: true,
	}

	if (process.env.MEDIA_DIRS) {
		for (const dir of process.env.MEDIA_DIRS.split(path.delimiter)) {
			if (dir.trim()) opts.folders.push(dir.trim())
		}
	}

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i]
		if ((arg === '--port' || arg === '-p') && argv[i + 1]) {
			opts.port = Number(argv[++i])
		} else if (arg === '--host' && argv[i + 1]) {
			opts.host = argv[++i]
		} else if ((arg === '--dir' || arg === '-d') && argv[i + 1]) {
			opts.folders.push(argv[++i])
		} else if ((arg === '--config' || arg === '-c') && argv[i + 1]) {
			opts.configPath = argv[++i]
		} else if ((arg === '--log' || arg === '-l') && argv[i + 1]) {
			opts.logPath = argv[++i]
		} else if (arg === '--open') {
			opts.open = true
		} else if (arg === '--restart' || arg === '-r') {
			opts.restart = true
		} else if (arg === '--no-watch') {
			opts.watch = false
		} else if (arg === '--help' || arg === '-h') {
			console.log(`
Stremio Local Folders Addon

Uso:
  node bin/addon.js [opções]

Opções:
  -p, --port <numero>     Porta HTTP local (padrão: ${consts.DEFAULT_PORT} ou env PORT)
  -d, --dir <caminho>     Pasta de filmes/legendas (pode repetir várias vezes ou usar env MEDIA_DIRS)
  -c, --config <arquivo>  Caminho do config.json (padrão: ./config.json ou env CONFIG_PATH)
  -l, --log <arquivo>     Grava logs em arquivo (usado no modo silencioso em segundo plano)
      --open              Abre a página de configuração (/configure) no navegador
  -r, --restart           Encerra uma instância anterior na mesma porta antes de iniciar
      --no-watch          Desativa monitoramento automático de arquivos
  -h, --help              Mostra esta ajuda
`)
			process.exit(0)
		}
	}

	return opts
}

function setupLogFile(logPath) {
	if (!logPath) return
	const resolved = path.resolve(logPath)
	fs.mkdirSync(path.dirname(resolved), { recursive: true })
	const logStream = fs.createWriteStream(resolved, { flags: 'a' })
	const origLog = console.log.bind(console)
	const origErr = console.error.bind(console)
	const fmt = (level, args) => `[${new Date().toISOString()}] [${level}] ${args.map(a => (a instanceof Error ? a.stack || a.message : String(a))).join(' ')}\n`
	console.log = (...args) => {
		logStream.write(fmt('INFO', args))
		origLog(...args)
	}
	console.error = (...args) => {
		logStream.write(fmt('ERROR', args))
		origErr(...args)
	}
}

function openBrowser(url) {
	try {
		if (process.platform === 'win32') {
			spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref()
		} else if (process.platform === 'darwin') {
			spawn('open', [url], { detached: true, stdio: 'ignore' }).unref()
		} else {
			spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref()
		}
	} catch (_) {}
}

function checkAlreadyRunning(host, port) {
	return new Promise(resolve => {
		const req = http.get({ host, port, path: '/api/health', timeout: 1500 }, res => {
			let body = ''
			res.on('data', chunk => { body += chunk })
			res.on('end', () => {
				try {
					const json = JSON.parse(body)
					resolve(Boolean(json && json.ok && json.addonId === consts.ADDON_ID))
				} catch (_) {
					resolve(false)
				}
			})
		})
		req.on('error', () => resolve(false))
		req.on('timeout', () => { req.destroy(); resolve(false) })
	})
}

function requestShutdown(host, port) {
	return new Promise(resolve => {
		const req = http.request({ host, port, path: '/api/shutdown', method: 'POST', timeout: 2000 }, res => {
			res.resume()
			res.on('end', () => resolve(res.statusCode >= 200 && res.statusCode < 300))
		})
		req.on('error', () => resolve(false))
		req.on('timeout', () => { req.destroy(); resolve(false) })
		req.end()
	})
}

async function waitUntilStopped(host, port, timeoutMs = 5000) {
	const deadline = Date.now() + timeoutMs
	while (Date.now() < deadline) {
		const alive = await checkAlreadyRunning(host, port)
		if (!alive) return true
		await new Promise(resolve => setTimeout(resolve, 150))
	}
	return false
}

async function main() {
	const opts = parseArgs(process.argv.slice(2))
	setupLogFile(opts.logPath)

	// Fast single-instance check BEFORE starting any scan so startup/restart never wastes time
	const runningBeforeStart = await checkAlreadyRunning(opts.host, opts.port)
	if (runningBeforeStart) {
		const url = `http://${opts.host}:${opts.port}/configure`
		if (opts.restart) {
			console.log('Encerrando instância anterior do Stremio Local Folders para reiniciar...')
			await requestShutdown(opts.host, opts.port)
			const stopped = await waitUntilStopped(opts.host, opts.port, 5000)
			if (!stopped) {
				console.error(`Não foi possível encerrar a instância anterior em http://${opts.host}:${opts.port}`)
				process.exit(1)
			}
		} else {
			console.log(`Stremio Local Folders já está rodando em segundo plano em ${url}`)
			if (opts.open) openBrowser(url)
			process.exit(0)
		}
	}

	let closing = false
	let instance = null

	const shutdown = async () => {
		if (closing) return
		closing = true
		console.log('Encerrando Stremio Local Folders Addon...')
		if (instance) await instance.stop()
		process.exit(0)
	}

	instance = createLocalFoldersAddon({
		port: opts.port,
		host: opts.host,
		configPath: opts.configPath,
		folders: opts.folders,
		watch: opts.watch,
		logRequests: true,
		backgroundInitialScan: true,
		onShutdown: shutdown,
	})

	instance.scanner.once('scan', summary => {
		console.log(`[scanner] Varredura inicial concluída em ${summary.lastScanDurationMs}ms: ${summary.totalVideos} vídeos (${summary.moviesCount} filmes, ${summary.seriesCount} episódios de séries, ${summary.otherCount} outros), ${summary.totalSubtitles} legendas locais`)
	})

	let info
	try {
		info = await instance.start()
	} catch (err) {
		if (err && err.code === 'EADDRINUSE') {
			const isSelf = await checkAlreadyRunning(opts.host, opts.port)
			if (isSelf) {
				const url = `http://${opts.host}:${opts.port}/configure`
				console.log(`Stremio Local Folders já está rodando em segundo plano em ${url}`)
				if (opts.open) openBrowser(url)
				process.exit(0)
			}
		}
		throw err
	}

	const cfg = instance.configManager.get()
	const summary = instance.scanner.getSummary()
	const cacheLabel = instance.scanner.hydratedFromCache ? ' (carregado do cache; atualizando em segundo plano...)' : ' (escaneando em segundo plano...)'

	console.log('')
	console.log('==============================================================')
	console.log('  Stremio Local Folders Addon rodando!')
	console.log('==============================================================')
	console.log(`  Configurar pastas:   ${info.configureUrl}`)
	console.log(`  Manifest (Stremio):  ${info.manifestUrl}`)
	console.log(`  Arquivo de config:   ${instance.configManager.configPath}`)
	console.log(`  Pastas monitoradas:  ${cfg.folders.length ? cfg.folders.join(', ') : '(nenhuma — abra /configure para escolher)'}`)
	console.log(`  Indexado agora:      ${summary.totalVideos} vídeos, ${summary.totalSubtitles} legendas locais${cacheLabel}`)
	console.log('==============================================================')
	console.log('')

	if (opts.open) {
		openBrowser(info.configureUrl)
	}

	process.on('SIGINT', shutdown)
	process.on('SIGTERM', shutdown)
}

main().catch(err => {
	console.error('Erro fatal ao iniciar o addon:', err)
	process.exit(1)
})
