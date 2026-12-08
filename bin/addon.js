#!/usr/bin/env node

const { spawn } = require('child_process')
const path = require('path')
const consts = require('../lib/consts')
const { createLocalFoldersAddon } = require('..')

function parseArgs(argv) {
	const opts = {
		port: Number(process.env.PORT) || consts.DEFAULT_PORT,
		host: process.env.HOST || '127.0.0.1',
		configPath: process.env.CONFIG_PATH || path.join(__dirname, '..', 'config.json'),
		folders: [],
		open: false,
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
		} else if (arg === '--open') {
			opts.open = true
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
      --open              Abre a página de configuração (/configure) no navegador
      --no-watch          Desativa monitoramento automático de arquivos
  -h, --help              Mostra esta ajuda
`)
			process.exit(0)
		}
	}

	return opts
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

async function main() {
	const opts = parseArgs(process.argv.slice(2))
	const instance = createLocalFoldersAddon({
		port: opts.port,
		host: opts.host,
		configPath: opts.configPath,
		folders: opts.folders,
		watch: opts.watch,
	})

	const info = await instance.start()
	const cfg = instance.configManager.get()
	const summary = instance.scanner.getSummary()

	console.log('')
	console.log('==============================================================')
	console.log('  Stremio Local Folders Addon rodando!')
	console.log('==============================================================')
	console.log(`  Configurar pastas:   ${info.configureUrl}`)
	console.log(`  Manifest (Stremio):  ${info.manifestUrl}`)
	console.log(`  Arquivo de config:   ${instance.configManager.configPath}`)
	console.log(`  Pastas monitoradas:  ${cfg.folders.length ? cfg.folders.join(', ') : '(nenhuma — abra /configure para escolher)'}`)
	console.log(`  Indexado agora:      ${summary.totalVideos} vídeos, ${summary.totalSubtitles} legendas locais`)
	console.log('==============================================================')
	console.log('')

	if (opts.open) {
		openBrowser(info.configureUrl)
	}

	let closing = false
	const shutdown = async () => {
		if (closing) return
		closing = true
		console.log('\nEncerrando Stremio Local Folders Addon...')
		await instance.stop()
		process.exit(0)
	}

	process.on('SIGINT', shutdown)
	process.on('SIGTERM', shutdown)
}

main().catch(err => {
	console.error('Erro fatal ao iniciar o addon:', err)
	process.exit(1)
})
