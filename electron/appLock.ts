import crypto from 'crypto'
import path from 'path'
import fs from 'fs'
import { app } from 'electron'

const lockFile = () => path.join(app.getPath('userData'), 'applock.json')

interface LockData { pinHash: string; recoveryHash: string }

function sha256(s: string) { return crypto.createHash('sha256').update(s).digest('hex') }

// Salted scrypt over the sha256 that older versions stored, so an existing lock
// is upgraded on the next successful unlock without losing the PIN.
function seal(value: string, salt = crypto.randomBytes(16).toString('hex')): string {
  const key = crypto.scryptSync(sha256(value), salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 })
  return `scrypt:${salt}:${key.toString('hex')}`
}

function matches(value: string, stored: string): boolean {
  if (!stored.startsWith('scrypt:')) return stored === sha256(value)
  return seal(value, stored.split(':')[1]) === stored
}

// After 5 wrong guesses, each further one has to wait.
let failures = 0
let blockedUntil = 0
function guess(value: string, key: 'pinHash' | 'recoveryHash'): boolean {
  const d = read()
  if (!d?.[key] || Date.now() < blockedUntil) return false
  if (!matches(value, d[key])) {
    if (++failures >= 5) blockedUntil = Date.now() + 30_000
    return false
  }
  failures = 0
  if (!d[key].startsWith('scrypt:')) write({ ...d, [key]: seal(value) })
  return true
}
function read(): LockData | null {
  try { return JSON.parse(fs.readFileSync(lockFile(), 'utf8')) } catch { return null }
}

function write(d: LockData) { fs.writeFileSync(lockFile(), JSON.stringify(d), 'utf8') }

export function isLockEnabled(): boolean { return !!read()?.pinHash }

export function verifyPin(pin: string): boolean {
  return read() ? guess(pin.trim(), 'pinHash') : true
}

export function verifyRecovery(phrase: string): boolean {
  return guess(phrase.toLowerCase().trim(), 'recoveryHash')
}

export function setupPin(pin: string): string {
  const recovery = generatePhrase()
  write({ pinHash: seal(pin.trim()), recoveryHash: seal(recovery) })
  return recovery
}

export function changePin(oldPin: string, newPin: string): boolean {
  if (!verifyPin(oldPin)) return false
  const d = read()
  if (!d) return false
  write({ ...d, pinHash: seal(newPin.trim()) })
  return true
}

export function clearPin(): void {
  try { fs.unlinkSync(lockFile()) } catch (_) {}
}

const WORDS = [
  'alpha','amber','blade','brave','brook','cedar','coral','crane',
  'delta','dream','ember','falcon','frost','grove','haven','ivory',
  'jade','karma','kite','lemon','lunar','maple','night','nova',
  'ocean','orbit','opal','pearl','pixel','quest','raven','ridge',
  'sigma','solar','storm','swift','titan','ultra','umbra','vapor',
  'vivid','vortex','water','whisper','xenon','zenith','arrow','blaze',
]

function generatePhrase(): string {
  const bytes = crypto.randomBytes(6)
  return Array.from({ length: 6 }, (_, i) => WORDS[bytes[i] % WORDS.length]).join(' ')
}
