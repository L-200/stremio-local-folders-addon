# Stremio Local Folders Addon

Addon local para **Stremio Desktop** (Windows 11, Linux e macOS) que permite escolher **qualquer pasta do seu PC** (inclusive outros discos como `D:\Filmes`, `E:\Series`, etc.) para assistir filmes e séries locais com reconhecimento completo de legendas:

- **Pastas personalizáveis:** escolha uma ou várias pastas pela página web `http://127.0.0.1:1222/configure` (com navegador visual de pastas e unidades de disco no Windows 11) ou via linha de comando (`--dir` / `MEDIA_DIRS`).
- **Monitoramento em tempo real:** novos filmes e legendas baixados pelo seu cliente torrent (qBittorrent, Transmission, etc.) aparecem automaticamente na biblioteca sem precisar reiniciar o plugin.
- **Legendas exatamente como no streaming por hash:**
  1. **Legendas online (OpenSubtitles v3, SubDL, etc.):** filmes e séries reconhecidos são expostos nos catálogos `movie` e `series` com seu **IMDb ID (`tt...`)** real e com `behaviorHints` completos (`videoHash` no algoritmo OpenSubtitles de 64 bits, `videoSize` e `filename`).
  2. **Legendas locais (`.srt`, `.vtt`, `.ass`, `.ssa`, `.sub`):** descobertas automaticamente na mesma pasta do vídeo e em subpastas como `Subs/`, `Subtitles/` e `Subs/<nome-do-video>/`, com detecção de idioma, conversão automática de Windows-1252/UTF-16 para UTF-8 (acentos em português intactos) e entrega tanto via `stream.subtitles` quanto via recurso `subtitles`.
  3. **Legendas embutidas em `.mkv`/`.mp4`:** os vídeos são servidos via HTTP local com suporte completo a `Range` (`206 Partial Content`), `HEAD` e CORS, permitindo ao player do Stremio ler todas as faixas de áudio e legenda embutidas.
- **Nenhum vídeo escondido:** arquivos que não forem reconhecidos automaticamente no IMDb continuam aparecendo no catálogo **Local Files** (e podem receber um IMDb ID manualmente em 1 clique na página `/configure`).

---

## Como usar no Windows 11 + Stremio Desktop

### 1. Pré-requisito
Tenha o **Node.js 18 ou superior** instalado (recomendado Node.js LTS em [nodejs.org](https://nodejs.org/)).

### 2. Iniciar o plugin
- **Jeito mais fácil (Windows 11):** dê um clique duplo em **`start-windows.bat`**. Ele instala as dependências na primeira execução, inicia o servidor local e abre a página de configuração no navegador automaticamente.
- **Ou pelo terminal (PowerShell / CMD):**
  ```powershell
  npm install
  npm start
  ```

### 3. Escolher sua(s) pasta(s)
Abra no navegador:
```
http://127.0.0.1:1222/configure
```
1. Clique em **Explorar pastas do PC** (ou cole o caminho diretamente, ex.: `D:\Filmes`) e selecione as pastas onde seus filmes, séries e legendas ficam salvos.
2. Clique em **Instalar no Stremio** — ou abra o Stremio Desktop → **Addons** → **+ Add Addon** e cole:
   ```
   http://127.0.0.1:1222/manifest.json
   ```
3. Você só precisa instalar o addon **uma única vez**. Sempre que quiser trocar ou adicionar pastas, basta abrir `http://127.0.0.1:1222/configure` (ou clicar no ícone de engrenagem **Configurar** no addon dentro do Stremio).

### 4. Baixar e assistir filmes com legendas
1. Baixe o torrent do filme (ex.: um filme em domínio público como *Night of the Living Dead (1968)*) na pasta configurada usando seu cliente torrent (qBittorrent, Transmission, etc.).
2. Assim que o download terminar, o filme aparecerá automaticamente no Stremio em **Local Movies** (ou **Local Series**) e também ao pesquisar o nome do filme na barra de busca do Stremio.
3. Clique na fonte **Local Folders** para assistir. No menu de legendas do player aparecerão:
   - todas as legendas locais da pasta / `Subs/`,
   - quaisquer legendas embutidas no arquivo `.mkv`,
   - e todas as legendas online do **OpenSubtitles v3** (com match por `videoHash`, `videoSize`, `filename` e `IMDb ID`, igual ao streaming via hash).

> **Dica:** se algum filme raro não for associado ao IMDb automaticamente, clique em **Editar IMDb** na seção *Biblioteca Encontrada* em `/configure` e cole o código `tt...` do IMDb (ou coloque um arquivo `.nfo` com o link do IMDb na pasta do filme).

---

## Opções de Linha de Comando e Variáveis de Ambiente

```bash
node bin/addon.js --port 1222 --dir "D:\Filmes" --dir "E:\Series" --open
```

- `-p, --port <numero>` ou `PORT`: porta HTTP local (padrão: `1222`)
- `-d, --dir <caminho>` ou `MEDIA_DIRS`: pasta(s) inicial(is) de mídia (no Windows, separe múltiplas pastas em `MEDIA_DIRS` com `;`; no Linux/macOS, com `:`)
- `-c, --config <arquivo>` ou `CONFIG_PATH`: caminho do arquivo `config.json` (padrão: `./config.json`)
- `--open`: abre `http://127.0.0.1:<porta>/configure` no navegador automaticamente
- `--no-watch`: desativa o monitoramento contínuo com `fs.watch`

---

## Testes

```bash
npm test
```
