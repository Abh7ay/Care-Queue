import http from 'http'
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion
} from '@whiskeysockets/baileys'
import pino from 'pino'
import QRCode from 'qrcode'

const HOST = process.env.WHATSAPP_BRIDGE_HOST || '127.0.0.1'
const PORT = parseInt(process.env.WHATSAPP_BRIDGE_PORT || '3005', 10)
const SESSION_DIR = path.resolve(process.cwd(), '.whatsapp_session')
const BRIDGE_SECRET = (process.env.WHATSAPP_BRIDGE_SECRET || '').trim()
const MIN_BRIDGE_SECRET_LENGTH = 24
const ALLOWED_ORIGINS = new Set(
  (process.env.WHATSAPP_BRIDGE_ALLOWED_ORIGINS || '')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean)
)
const MAX_BODY_SIZE = 64 * 1024 // 64 KB limit

function hasValidBridgeSecretConfig(secret) {
  return Boolean(
    secret &&
    secret.length >= MIN_BRIDGE_SECRET_LENGTH &&
    !secret.startsWith('replace-with-')
  )
}

if (!hasValidBridgeSecretConfig(BRIDGE_SECRET)) {
  console.error(
    `[CareQueue WhatsApp Bridge] ❌ Refusing to start without a strong WHATSAPP_BRIDGE_SECRET (min ${MIN_BRIDGE_SECRET_LENGTH} chars). Generate one with: openssl rand -hex 32`
  )
  process.exit(1)
}

function timingSafeCompare(provided, expected) {
  if (!provided || !expected || typeof provided !== 'string' || typeof expected !== 'string') return false
  const bufA = Buffer.from(provided)
  const bufB = Buffer.from(expected)
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

const BASE_RECONNECT_DELAY_MS = 2000
const MAX_RECONNECT_DELAY_MS = 30000
const startTime = Date.now()

// Internal bridge state
const bridgeState = {
  connected: false,
  connecting: false,
  phone: null,
  name: null,
  qrCodeDataUrl: null,
  qrAttempts: 0,
  lastError: null,
  lastUpdated: new Date().toISOString(),
  metrics: {
    messagesSent: 0,
    messagesFailed: 0,
    startedAt: new Date().toISOString()
  }
}

let sock = null
let reconnectTimer = null
let reconnectAttempts = 0
let isShuttingDown = false
let isDisconnecting = false

const logger = pino({ level: 'silent' })

/**
 * Safely closes active Baileys socket and releases resources
 */
function safeCloseSocket() {
  if (!sock) return
  try {
    if (sock.ws) {
      sock.ws.close()
    }
    if (typeof sock.end === 'function') {
      sock.end(undefined)
    }
  } catch (e) {
    // Ignore cleanup errors
  }
  sock = null
}

/**
 * Normalizes phone numbers to standard international WhatsApp JID format.
 * - Handles leading trunk prefix 0 (e.g. 09876543210 -> 919876543210)
 * - Handles international prefix 00 (e.g. 0091... -> 91...)
 * - Defaults 10-digit numbers to India (91)
 */
function cleanPhoneToJid(phone) {
  if (!phone) return null
  let digits = String(phone).replace(/[^0-9]/g, '')
  if (!digits) return null

  // Strip international dial prefix '00' if present
  if (digits.startsWith('00')) {
    digits = digits.slice(2)
  }

  // Handle leading single '0' for national trunk prefix (e.g. 09876543210 -> 9876543210)
  if (digits.startsWith('0') && digits.length === 11) {
    digits = digits.slice(1)
  }

  // Default 10-digit numbers to India (+91)
  if (digits.length === 10) {
    digits = `91${digits}`
  }

  // Standard E.164 phone numbers must be between 8 and 15 digits
  if (digits.length < 8 || digits.length > 15) {
    return null
  }

  // Reject dummy repeating digits (e.g. 0000000000, 9999999999)
  if (/^(\d)\1+$/.test(digits)) {
    return null
  }

  return `${digits}@s.whatsapp.net`
}

/**
 * Initializes the Baileys WhatsApp client with multi-file auth
 */
async function startWhatsAppBridge() {
  if (isShuttingDown) return
  if (bridgeState.connected || bridgeState.connecting) {
    return
  }

  bridgeState.connecting = true
  bridgeState.lastUpdated = new Date().toISOString()

  try {
    // Ensure clean state before starting
    safeCloseSocket()

    if (!fs.existsSync(SESSION_DIR)) {
      fs.mkdirSync(SESSION_DIR, { recursive: true })
    }

    const { state, saveCreds } = await useMultiFileAuthState(SESSION_DIR)
    const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: [2, 3000, 1015901307] }))

    sock = makeWASocket({
      version,
      auth: state,
      logger,
      printQRInTerminal: false,
      browser: ['CareQueue Clinical Portal', 'Chrome', '1.0.0'],
      syncFullHistory: false,
      generateHighQualityLinkPreview: false
    })

    sock.ev.on('creds.update', saveCreds)

    sock.ev.on('connection.update', async update => {
      if (isShuttingDown) return

      const { connection, lastDisconnect, qr } = update

      // 1. QR code received
      if (qr) {
        try {
          bridgeState.qrCodeDataUrl = await QRCode.toDataURL(qr, { margin: 2, scale: 6 })
          bridgeState.connected = false
          bridgeState.connecting = true
          bridgeState.qrAttempts = (bridgeState.qrAttempts || 0) + 1
          bridgeState.lastUpdated = new Date().toISOString()
        } catch (err) {
          console.error('[CareQueue WhatsApp Bridge] Failed to convert QR to DataURL:', err)
        }
      }

      // 2. Connection closed
      if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode
        const shouldReconnect = statusCode !== DisconnectReason.loggedOut && !isDisconnecting

        bridgeState.connected = false
        bridgeState.connecting = false
        bridgeState.phone = null
        bridgeState.name = null
        bridgeState.lastError = lastDisconnect?.error?.message || `Connection closed (code: ${statusCode})`
        bridgeState.lastUpdated = new Date().toISOString()

        console.log(`[CareQueue WhatsApp Bridge] 🔌 Connection closed (code: ${statusCode}). Reconnect? ${shouldReconnect}`)

        clearTimeout(reconnectTimer)
        safeCloseSocket()

        if (shouldReconnect) {
          // Exponential backoff to avoid hammering WhatsApp servers
          reconnectAttempts++
          const delay = Math.min(
            BASE_RECONNECT_DELAY_MS * Math.pow(1.5, reconnectAttempts - 1),
            MAX_RECONNECT_DELAY_MS
          )
          console.log(`[CareQueue WhatsApp Bridge] 🔄 Attempting reconnect #${reconnectAttempts} in ${Math.round(delay / 1000)}s...`)
          reconnectTimer = setTimeout(() => {
            startWhatsAppBridge()
          }, delay)
        } else {
          console.log('[CareQueue WhatsApp Bridge] ❌ Logged out or session reset. Clearing session directory.')
          try {
            fs.rmSync(SESSION_DIR, { recursive: true, force: true })
          } catch (e) {
            // Ignore
          }
          bridgeState.qrCodeDataUrl = null
          bridgeState.qrAttempts = 0
          reconnectAttempts = 0
          isDisconnecting = false

          // Restart cleanly to generate a fresh QR code
          reconnectTimer = setTimeout(() => {
            startWhatsAppBridge()
          }, 1500)
        }
      } else if (connection === 'open') {
        // 3. Connected successfully
        reconnectAttempts = 0
        clearTimeout(reconnectTimer)

        const userJid = sock.user?.id || ''
        const rawPhone = userJid.split(':')[0] || userJid.split('@')[0]
        bridgeState.connected = true
        bridgeState.connecting = false
        bridgeState.phone = rawPhone
        bridgeState.name = sock.user?.name || 'Clinic WhatsApp'
        bridgeState.qrCodeDataUrl = null
        bridgeState.lastError = null
        bridgeState.qrAttempts = 0
        bridgeState.lastUpdated = new Date().toISOString()

        console.log(`[CareQueue WhatsApp Bridge] ✅ Connected successfully as +${rawPhone} (${bridgeState.name})`)
      }
    })
  } catch (err) {
    bridgeState.connecting = false
    bridgeState.connected = false
    bridgeState.lastError = err.message
    bridgeState.lastUpdated = new Date().toISOString()
    console.error('[CareQueue WhatsApp Bridge] Startup error:', err)
  }
}

/**
 * Simple HTTP Server to bridge with Next.js frontend / API
 */
const server = http.createServer(async (req, res) => {
  // CORS Headers: Bridge is server-to-server only unless explicit origins are allowlisted
  const origin = req.headers.origin || ''
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-bridge-token')
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(origin && !ALLOWED_ORIGINS.has(origin) ? 403 : 204)
    res.end()
    return
  }

  const url = new URL(req.url, `http://${HOST}:${PORT}`)

  // Fail-closed secret token authentication via header only (never query params)
  const providedToken = typeof req.headers['x-bridge-token'] === 'string' ? req.headers['x-bridge-token'] : ''
  if (!hasValidBridgeSecretConfig(BRIDGE_SECRET) || !timingSafeCompare(providedToken, BRIDGE_SECRET)) {
    res.writeHead(401, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'Unauthorized: Invalid bridge token' }))
    return
  }

  // 1. GET /status - Return bridge connection & QR state with operational metrics
  if (req.method === 'GET' && url.pathname === '/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({
      ...bridgeState,
      uptimeSeconds: Math.floor((Date.now() - startTime) / 1000)
    }))
    return
  }

  // 2. POST /send - Send WhatsApp message silently
  if (req.method === 'POST' && url.pathname === '/send') {
    let body = ''
    let tooLarge = false

    req.on('data', chunk => {
      body += chunk
      if (body.length > MAX_BODY_SIZE) {
        tooLarge = true
        res.writeHead(413, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Payload exceeds 64KB limit' }))
        req.destroy()
      }
    })

    req.on('end', async () => {
      if (tooLarge) return

      try {
        let payload
        try {
          payload = JSON.parse(body || '{}')
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Malformed JSON payload' }))
          return
        }

        const { phone, message } = payload

        if (!phone || !message) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Missing phone or message in request body' }))
          return
        }

        if (!bridgeState.connected || !sock) {
          bridgeState.metrics.messagesFailed++
          res.writeHead(503, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({
            error: 'WhatsApp Bridge is not connected',
            connected: false
          }))
          return
        }

        const jid = cleanPhoneToJid(phone)
        if (!jid) {
          bridgeState.metrics.messagesFailed++
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Invalid phone number format. Provide a valid 10-15 digit phone number.' }))
          return
        }

        // Optional quick check if registered on WhatsApp
        try {
          const checkPromise = sock.onWhatsApp(jid)
          const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), 2500))
          const [waCheck] = await Promise.race([checkPromise, timeoutPromise])
          if (waCheck && !waCheck.exists) {
            bridgeState.metrics.messagesFailed++
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({
              error: `Recipient (+${jid.split('@')[0]}) is not registered on WhatsApp.`,
              registered: false
            }))
            return
          }
        } catch {
          // If check times out or network blips, continue to sendMessage directly
        }

        const result = await sock.sendMessage(jid, { text: message })
        bridgeState.metrics.messagesSent++
        console.log(`[CareQueue WhatsApp Bridge] 📨 Message delivered to ${jid}: "${message.slice(0, 40).replace(/\n/g, ' ')}..."`)

        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          success: true,
          recipient: jid,
          messageId: result?.key?.id || null
        }))
      } catch (err) {
        bridgeState.metrics.messagesFailed++
        console.error('[CareQueue WhatsApp Bridge] Send error:', err)
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: err.message || 'Failed to dispatch message' }))
      }
    })
    return
  }

  // 3. POST /disconnect - Log out & reset without race condition
  if (req.method === 'POST' && url.pathname === '/disconnect') {
    try {
      isDisconnecting = true
      clearTimeout(reconnectTimer)

      if (sock) {
        await sock.logout().catch(() => {})
        safeCloseSocket()
      }

      try {
        fs.rmSync(SESSION_DIR, { recursive: true, force: true })
      } catch (e) {
        // Ignore
      }

      bridgeState.connected = false
      bridgeState.phone = null
      bridgeState.name = null
      bridgeState.qrCodeDataUrl = null
      bridgeState.qrAttempts = 0
      bridgeState.lastUpdated = new Date().toISOString()

      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true, message: 'Disconnected from WhatsApp' }))

      // Single, scheduled restart to generate a fresh QR code
      isDisconnecting = false
      clearTimeout(reconnectTimer)
      reconnectTimer = setTimeout(() => {
        startWhatsAppBridge()
      }, 1500)
    } catch (err) {
      isDisconnecting = false
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: err.message }))
    }
    return
  }

  res.writeHead(404, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ error: 'Endpoint not found' }))
})

/**
 * Graceful Process Shutdown
 */
async function gracefulShutdown(signal) {
  if (isShuttingDown) return
  isShuttingDown = true
  console.log(`\n[CareQueue WhatsApp Bridge] 🛑 Received ${signal}. Shutting down gracefully...`)

  clearTimeout(reconnectTimer)
  safeCloseSocket()

  server.close(() => {
    console.log('[CareQueue WhatsApp Bridge] 🔒 HTTP server stopped.')
    process.exit(0)
  })

  // Force exit after 5 seconds if lingering handles remain
  setTimeout(() => {
    console.error('[CareQueue WhatsApp Bridge] ⚠️ Forced exit after timeout.')
    process.exit(1)
  }, 5000).unref()
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'))
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'))

server.listen(PORT, HOST, () => {
  console.log(`[CareQueue WhatsApp Bridge] 🚀 Background server running on http://${HOST}:${PORT}`)
  startWhatsAppBridge()
})
