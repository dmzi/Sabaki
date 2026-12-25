// A drop-in replacement for the `Controller` of @sabaki/gtp which reaches its
// engine through a WebSocket instead of spawning a process.
//
// The server is expected to pass on the input and output of KataGo, one line
// per message, though output that comes in arbitrary chunks works as well. It
// may run KataGo either as an analysis engine (JSON) or as a GTP engine. We find
// out which by asking for its version in JSON, which a GTP engine answers with
// an error.

import EventEmitter from 'events'
import {PassThrough, Writable} from 'stream'

import {StreamController} from '@sabaki/gtp'

import AnalysisEngineAdapter from './analysisengineadapter.js'

const probe = {id: 'sabaki-probe', action: 'query_version'}

// The server may have to load a neural network first.
const defaultProbeTimeout = 120000

function parseJSONObject(line) {
  if (!line.trimStart().startsWith('{')) return null

  try {
    return JSON.parse(line)
  } catch (err) {
    return null
  }
}

// Turns messages back into lines. Without any line breaks in sight, a message is
// a line of its own.
export class MessageLineReader {
  constructor() {
    this._chunked = false
    this._buffer = ''
  }

  push(message) {
    message = message.replace(/\r/g, '')
    if (message.includes('\n')) this._chunked = true
    if (!this._chunked) return [message]

    let lines = (this._buffer + message).split('\n')
    this._buffer = lines.pop()

    if (parseJSONObject(this._buffer) != null) {
      lines.push(this._buffer)
      this._buffer = ''
    }

    return lines
  }
}

export default class WebSocketController extends EventEmitter {
  constructor(url, {probeTimeout = defaultProbeTimeout} = {}) {
    super()

    this.url = url.trim()
    this.probeTimeout = probeTimeout

    // Mirrors `Controller`, where this is null whenever the engine isn't running
    this.process = null

    this._connection = null
    this._startError = null
    this._gameRules = null
  }

  get busy() {
    return this._connection != null && this._connection.streamController.busy
  }

  get commands() {
    return this._connection == null
      ? []
      : this._connection.streamController.commands
  }

  // Either 'json' or 'gtp', or null as long as we don't know it yet
  get mode() {
    return this._connection == null ||
      !['json', 'gtp'].includes(this._connection.mode)
      ? null
      : this._connection.mode
  }

  // GTP engines manage their rules themselves, so this only matters for JSON.
  setGameRules(text) {
    this._gameRules = text

    if (this._connection != null && this._connection.adapter != null) {
      this._connection.adapter.setGameRules(text)
    }
  }

  // Only available in JSON mode, see `AnalysisEngineAdapter`
  analyzeGame(...args) {
    return this._connection.adapter.analyzeGame(...args)
  }

  start() {
    if (this.process != null) return

    let socket

    try {
      socket = new WebSocket(this.url)
    } catch (error) {
      this._startError = error

      // Report it like a failed connection, which is also asynchronous
      process.nextTick(() =>
        this.emit('stopped', {code: null, signal: null, error}),
      )
      return
    }

    socket.binaryType = 'arraybuffer'

    let output = new PassThrough()
    let input = new Writable({
      decodeStrings: false,
      write: (chunk, _, callback) => {
        // Never answer before the caller had a chance to listen
        queueMicrotask(() => this._receiveInput(connection, `${chunk}`))
        callback()
      },
    })

    let connection = {
      socket,
      input,
      output,
      streamController: new StreamController(input, output),
      reader: new MessageLineReader(),
      decoder: new TextDecoder(),
      mode: null,
      adapter: null,
      pendingInput: [],
      opened: false,
      probeTimeoutId: null,
    }

    this.process = socket
    this._connection = connection

    for (let eventName of ['command-sent', 'response-received']) {
      connection.streamController.on(eventName, (evt) =>
        this.emit(eventName, evt),
      )
    }

    socket.addEventListener('open', () => {
      if (this._connection !== connection) return

      connection.opened = true
      connection.probeTimeoutId = setTimeout(
        () => this._disconnect(connection, this._createError('NO_ANSWER')),
        this.probeTimeout,
      )

      this._sendLine(connection, JSON.stringify(probe))
      this.emit('started')
    })

    socket.addEventListener('message', ({data}) => {
      if (this._connection !== connection) return

      let text =
        typeof data === 'string'
          ? data
          : connection.decoder.decode(data, {stream: true})

      for (let line of connection.reader.push(text)) {
        this._receiveOutput(connection, line)
      }
    })

    // An 'error' event carries no details and is always followed by this one
    socket.addEventListener('close', ({reason}) => {
      this._disconnect(
        connection,
        this._createError(
          connection.opened ? 'CONNECTION_LOST' : 'CONNECTION_FAILED',
          reason,
        ),
      )
    })
  }

  // The server may be shared, so unlike `Controller` this doesn't send `quit`.
  async stop() {
    if (this._connection != null) this._disconnect(this._connection, null)
  }

  async kill() {
    await this.stop()
  }

  async sendCommand(command, subscriber = () => {}) {
    if (this.process == null) this.start()
    if (this._connection == null) throw this._startError

    return await this._connection.streamController.sendCommand(
      command,
      subscriber,
    )
  }

  _createError(code, message = '') {
    return Object.assign(new Error(message || code), {code, reason: message})
  }

  _sendLine({socket}, line) {
    // Most bridges pass on messages verbatim, but engines wait for a line break
    if (socket.readyState === WebSocket.OPEN) socket.send(line + '\n')
  }

  _receiveInput(connection, text) {
    if (this._connection !== connection) return

    for (let line of text.split('\n')) {
      if (line.trim() === '') continue

      if (connection.mode === 'gtp') this._sendLine(connection, line)
      else if (connection.mode === 'json')
        connection.adapter.receiveCommand(line)
      else connection.pendingInput.push(line)
    }
  }

  _receiveOutput(connection, line) {
    if (connection.mode === 'gtp') {
      connection.output.write(line + '\n')
      return
    }

    let message = parseJSONObject(line)

    if (connection.mode == null) {
      if (message != null) {
        this._setMode(connection, 'json', message)
      } else if (/^[=?]/.test(line)) {
        // A blank line ends this response, then we're ready to go
        connection.mode = 'gtp-probed'
        return
      }
    }

    if (connection.mode === 'gtp-probed') {
      if (line.trim() === '') this._setMode(connection, 'gtp')
    } else if (message != null) {
      connection.adapter.receiveMessage(message)
    } else if (line.trim() !== '') {
      this.emit('stderr', {content: line})
    }
  }

  _setMode(connection, mode, message = {}) {
    clearTimeout(connection.probeTimeoutId)
    connection.mode = mode

    if (mode === 'json') {
      connection.adapter = new AnalysisEngineAdapter({
        version: message.id === probe.id ? message.version : '',
        send: (line) => this._sendLine(connection, line),
        write: (text) => connection.output.write(text),
        log: (content) => this.emit('stderr', {content}),
      })
      connection.adapter.setGameRules(this._gameRules)
    }

    this.emit('mode-changed')

    let lines = connection.pendingInput
    connection.pendingInput = []
    this._receiveInput(connection, lines.join('\n'))
  }

  _disconnect(connection, error) {
    if (this._connection !== connection) return

    let {socket, input, output, adapter, streamController} = connection

    clearTimeout(connection.probeTimeoutId)
    if (adapter != null) adapter.close()

    this._connection = null
    this.process = null

    streamController.close()
    input.destroy()
    output.destroy()
    socket.close()

    this.emit('mode-changed')
    this.emit('stopped', {code: null, signal: null, error})
  }
}
