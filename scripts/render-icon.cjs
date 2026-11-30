// Renders the icons' SVGs to PNGs with transparent backgrounds: resources/icon.png (macOS, a
// tile) and resources/icon-glyph.png (Windows and Linux, the ribbon alone).
// Run with: npx electron scripts/render-icon.cjs
const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

app.disableHardwareAcceleration()
app.on('window-all-closed', () => {}) // Keep going between the two icons.
app.whenReady().then(async () => {
  for (const name of ['icon', 'icon-glyph']) {
    const svg = readFileSync(join(__dirname, `../resources/${name}.svg`), 'utf8')
    const win = new BrowserWindow({ width: 1024, height: 1024, show: false, transparent: true, frame: false, webPreferences: { offscreen: true } })
    win.webContents.setFrameRate(1)
    const page = join(require('node:os').tmpdir(), `himo-${name}.html`)
    writeFileSync(page, `<html><body style="margin:0;background:transparent">${svg}</body></html>`)
    await win.loadFile(page)
    await new Promise((r) => setTimeout(r, 500))
    const image = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 })
    writeFileSync(join(__dirname, `../resources/${name}.png`), image.resize({ width: 1024, height: 1024 }).toPNG())
    win.destroy()
  }
  app.quit()
})
