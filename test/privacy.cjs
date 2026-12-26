// Checks that the privacy switches do what they say, in the real built app.
//   npm run build:renderer && npm run build:electron && npm run test:privacy
// Uses a throwaway profile and local servers only; web pages never leave this machine.
const { app, BrowserWindow, webContents, session } = require('electron')
const crypto = require('crypto'), fs = require('fs'), http = require('http'), os = require('os'), path = require('path')

const root = path.join(__dirname, '..')
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dhurta-privacy-'))
app.setPath('userData', profile)
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * 127.0.0.1')

// A tiny filter list in place of the downloaded one.
const { ElectronBlocker } = require('@cliqz/adblocker-electron')
ElectronBlocker.fromPrebuiltAdsAndTracking = async () => ElectronBlocker.parse('||ads.example^')

const loadURL = BrowserWindow.prototype.loadURL
BrowserWindow.prototype.loadURL = function (url, ...rest) {
  return url.startsWith('http://localhost:19173') ? this.loadFile(path.join(root, 'dist/index.html')) : loadURL.call(this, url, ...rest)
}

let failed = 0
const check = (name, ok, detail) => { if (!ok) failed++; console.log(ok ? 'PASS' : 'FAIL', name, ok || detail === undefined ? '' : JSON.stringify(detail)) }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const until = async (fn, ms = 15000) => { for (const end = Date.now() + ms; ;) { const v = await fn(); if (v || Date.now() > end) return v; await sleep(100) } }

const seen = []
const server = http.createServer((req, res) => {
  seen.push({ host: req.headers.host.split(':')[0], path: req.url })
  res.setHeader('access-control-allow-origin', '*')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('set-cookie', 'id=1; Max-Age=9999; Path=/')
  res.setHeader('content-type', 'text/html')
  res.end('<!doctype html><title>page</title>ok')
})

require(path.join(root, 'dist-electron/main.js'))

async function run() {
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  const at = (host, p = '/') => `http://${host}:${port}${p}`
  const win = await until(() => BrowserWindow.getAllWindows()[0])
  const ui = win.webContents
  await until(() => !ui.isLoading() && ui.executeJavaScript('!!window.dhurta').catch(() => false))
  await sleep(1500)
  const api = (name, ...args) => ui.executeJavaScript(`window.dhurta.${name}(...${JSON.stringify(args)})`)
  await ui.executeJavaScript(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'skip')?.click()`)
  await sleep(1000)
  const open = async url => {
    const { id } = await api('createTab', url, false)
    const wc = await until(() => webContents.getAllWebContents().find(w => w !== ui && w.getURL() === url && !w.isLoading()))
    return { id, wc }
  }

  const { wc } = await open(at('site.example'))
  const fetchAd = p => wc.executeJavaScript(`fetch(${JSON.stringify(at('ads.example', p))}).then(() => 'loaded', () => 'blocked')`)

  await api('setSetting', 'security_adBlocker', 'false')
  check('ad blocker off lets requests through', await fetchAd('/off') === 'loaded')
  await api('setSetting', 'security_adBlocker', 'true')
  check('ad blocker on blocks in a normal tab', await fetchAd('/on') === 'blocked')

  const cookies = () => session.fromPartition('persist:default').cookies.get({ domain: 'site.example' })
  check('the site stored a cookie', (await cookies()).length > 0)
  await api('clearCookies')
  check('clear cookies removes it', (await cookies()).length === 0, await cookies())

  // Ghost with Tor not running: nothing may reach the server
  await api('createTab', at('ghost.example'), true)
  await sleep(5000)
  check('ghost sends nothing before Tor is ready', !seen.some(r => r.host === 'ghost.example'), seen.filter(r => r.host === 'ghost.example'))

  // Ctrl+K from inside a web page opens the palette above it
  const tabs = await api('getTabs')
  await api('switchTab', tabs.find(t => t.url.includes('site.example')).id)
  await sleep(500)
  wc.focus()
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'K', modifiers: ['control'] })
  const palette = () => ui.executeJavaScript(`!!document.querySelector('[aria-label="Command palette"]')`)
  check('Ctrl+K opens the palette from a web page', await until(palette, 5000))
  await sleep(800)
  check('the page is lifted off while it is open', win.getBrowserViews().length === 0, win.getBrowserViews().length)
  if (process.env.DHURTA_SHOT) fs.writeFileSync(process.env.DHURTA_SHOT, (await ui.capturePage()).toPNG())
  await ui.executeJavaScript(`document.querySelector('[aria-label="Command palette"] input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
  check('closing it puts the page back', await until(() => win.getBrowserViews().length === 1, 5000))

  // The lock file, including upgrading an old unsalted one
  const lock = require(path.join(root, 'dist-electron/appLock.js'))
  const file = path.join(app.getPath('userData'), 'applock.json')
  fs.writeFileSync(file, JSON.stringify({ pinHash: crypto.createHash('sha256').update('4821').digest('hex'), recoveryHash: '' }))
  check('old PIN still unlocks', lock.verifyPin('4821'))
  check('old PIN hash is upgraded', JSON.parse(fs.readFileSync(file, 'utf8')).pinHash.startsWith('scrypt:'))
  check('upgraded PIN unlocks', lock.verifyPin('4821'))
  for (let i = 0; i < 5; i++) lock.verifyPin('0000')
  check('guessing is paused after five wrong tries', !lock.verifyPin('4821'))
}

app.whenReady().then(() => run())
  .catch(e => { failed++; console.log('FAIL test crashed', String(e && e.stack || e)) })
  .finally(() => { console.log(failed ? `${failed} failed` : 'all passed'); app.exit(failed ? 1 : 0) })
