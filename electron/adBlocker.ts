import { ElectronBlocker, Request } from '@cliqz/adblocker-electron'
import type { CallbackResponse } from 'electron'
import path from 'path'
import fs from 'fs'
import { app } from 'electron'

let engine: ElectronBlocker | null = null

// Session-lifetime counter of blocked ad/tracker requests — surfaced in the
// Omni dashboard as a concrete "here's what was actually stopped" stat.
let blockedCount = 0
export function getBlockedCount() { return blockedCount }

/** Load the filter lists from disk when present, else download them. */
export async function setupAdBlocker() {
  try {
    engine = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetch, {
      path: path.join(app.getPath('userData'), 'adblock-engine.bin'),
      read: fs.promises.readFile,
      write: fs.promises.writeFile,
    })
    console.log('[Dhurta] AdBlocker ready')
  } catch (e) {
    console.error('[Dhurta] AdBlocker init failed:', e)
  }
}

export function matchAd(r: { id: number; url: string; type: string; page: string }): CallbackResponse {
  if (!engine) return {}
  const { match, redirect } = engine.match(Request.fromRawDetails({
    requestId: String(r.id), url: r.url, sourceUrl: r.page, type: (r.type || 'other') as never,
  }))
  if (!match && !redirect) return {}
  blockedCount++
  return redirect ? { redirectURL: redirect.dataUrl } : { cancel: true }
}
