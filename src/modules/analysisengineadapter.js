// Lets Sabaki talk to a KataGo that runs in its JSON analysis mode
// (`katago analysis`) as if it were a GTP engine.
//
// Everything in Sabaki that deals with engines speaks GTP, whereas the analysis
// engine is stateless: every query carries a whole position. This adapter keeps
// the position GTP commands build up and translates `genmove`, `kata-analyze`
// and `kata-genmove_analyze` into queries. See
// https://github.com/lightvector/KataGo/blob/master/docs/Analysis_Engine.md
//
// It is deliberately free of any transport, Electron or app-state dependencies:
// `send` receives the JSON strings meant for the engine, `write` the GTP output.

import {fromDimensions as newBoard} from '@sabaki/go-board'
import {Command, Response} from '@sabaki/gtp'
import {v4 as uuid} from 'uuid'

// `kata-analyze` is supposed to run until it is interrupted. A server can
// outlive a lost connection though, so never ask it to search forever.
export const maxAnalysisVisits = 100000

const defaultRules = 'chinese'
const defaultInterval = 100

// These limit how long to think about a move, but not a continuous analysis.
const genmoveLimits = ['maxVisits', 'maxPlayouts', 'maxTime']

// Maps free-form SGF `RU` values to the shorthands KataGo knows.
export function parseRules(text) {
  let match = [
    [/japan/i, 'japanese'],
    [/korea/i, 'korean'],
    [/chin/i, 'chinese'],
    [/aga/i, 'aga'],
    [/^nz|new\s*zealand/i, 'new-zealand'],
    [/tromp/i, 'tromp-taylor'],
  ].find(([regex]) => regex.test(text || ''))

  return match == null ? null : match[1]
}

function parseColor(input = '') {
  return /^(b|black)$/i.test(input)
    ? 'B'
    : /^(w|white)$/i.test(input)
      ? 'W'
      : null
}

function formatMoveInfos(moveInfos) {
  return moveInfos
    .map(({move, visits, winrate, scoreLead, prior, lcb, order, pv}) =>
      [
        `info move ${move} visits ${visits}`,
        `winrate ${winrate.toFixed(6)}`,
        scoreLead != null && `scoreLead ${scoreLead.toFixed(6)}`,
        prior != null && `prior ${prior.toFixed(6)}`,
        lcb != null && `lcb ${lcb.toFixed(6)}`,
        `order ${order} pv ${pv.join(' ')}`,
      ]
        .filter((x) => !!x)
        .join(' '),
    )
    .join(' ')
}

export default class AnalysisEngineAdapter {
  constructor({
    version = '',
    send,
    write,
    log = () => {},
    maxVisits = maxAnalysisVisits,
  }) {
    this.version = version
    this.send = send
    this.write = write
    this.log = log
    this.maxVisits = maxVisits

    // A server may be shared, so our ids need to be distinguishable.
    this._idPrefix = `sabaki-${uuid()}`
    this._counter = 0
    this._queue = []
    this._query = null
    this._warnings = new Set()

    this._boardsize = [19, 19]
    this._komi = 7.5
    this._setup = []
    this._moves = []
    this._params = {}
    this._rules = null
    this._gameRules = null

    this._commands = {
      protocol_version: () => '2',
      name: () => 'KataGo',
      version: () => this.version,
      list_commands: () => Object.keys(this._commands).join('\n'),
      known_command: ([name]) => `${Object.hasOwn(this._commands, name)}`,
      quit: () => '',
      boardsize: ([size]) => this._setBoardsize(size, size),
      rectangular_boardsize: ([width, height]) =>
        this._setBoardsize(width, height),
      clear_board: () => this._clearBoard(),
      komi: ([komi]) => this._setKomi(komi),
      set_free_handicap: (vertices) => this._setHandicap(vertices),
      play: ([color, vertex]) => this._play(color, vertex),
      undo: () => this._undo(),
      'kata-set-rules': (args) => this._setRules(args.join(' ')),
      'kata-set-param': ([name, ...value]) =>
        this._setParam(name, value.join(' ')),
      genmove: ([color], id) => this._genmove(id, color),
      'kata-genmove_analyze': (args, id) => this._genmoveAnalyze(id, args),
      'kata-analyze': (args, id) => this._analyze(id, args),
    }
  }

  // Rules of the current game, used unless `kata-set-rules` says otherwise.
  setGameRules(text) {
    this._gameRules = parseRules(text)
  }

  // Takes one line of GTP input.
  receiveCommand(line) {
    let command = Command.fromString(line)
    if (command.name === '') return

    this._queue.push(command)
    this._processQueue()
  }

  // Takes one parsed message of the analysis engine.
  receiveMessage(message) {
    let {id, error, warning, field, action} = message
    let query = this._query
    let isCurrent = query != null && id === query.id

    if (id != null && !`${id}`.startsWith(this._idPrefix)) {
      // Belongs to someone else sharing the server
    } else if (warning != null) {
      // Every single query would repeat it
      let text = [field, warning].filter((x) => x != null).join(': ')
      if (!this._warnings.has(text)) this.log(text)
      this._warnings.add(text)
    } else if (error != null) {
      let text = [field, error].filter((x) => x != null).join(': ')

      if (query != null && (isCurrent || id == null)) this._fail(text)
      else this.log(text)
    } else if (isCurrent && action == null) {
      this._receiveResult(message)
    }
  }

  // Stops whatever the engine is still working on for us.
  close() {
    if (this._query != null) this._terminate()

    this._query = null
    this._queue = []
  }

  _processQueue() {
    while (this._queue.length > 0) {
      if (this._query != null) {
        // As in GTP, any input ends an analysis, but has to wait for a genmove.
        if (this._query.generate) return
        this._interrupt()
      }

      let {id, name, args} = this._queue.shift()

      try {
        if (!Object.hasOwn(this._commands, name)) {
          throw new Error('unknown command')
        }

        let content = this._commands[name](args, id)
        if (content != null) this._respond(id, content)
      } catch (err) {
        this._respond(id, err.message, true)
      }
    }
  }

  _respond(id, content, error = false) {
    this.write(Response.toString({id, content, error}) + '\n\n')
  }

  // Position

  _setBoardsize(width, height) {
    let boardsize = [+width, +height]
    if (!boardsize.every((x) => Number.isInteger(x) && x >= 2 && x <= 25)) {
      throw new Error('unacceptable size')
    }

    this._boardsize = boardsize
    return this._clearBoard()
  }

  _clearBoard() {
    this._setup = []
    this._moves = []
    return ''
  }

  _setKomi(value) {
    let komi = parseFloat(value)
    if (!Number.isInteger(komi * 2)) throw new Error('unacceptable komi')

    this._komi = komi
    return ''
  }

  _setHandicap(vertices) {
    if (this._setup.length > 0 || this._moves.length > 0) {
      throw new Error('board not empty')
    } else if (vertices.length === 0) {
      throw new Error('invalid handicap placement')
    }

    this._setup = vertices.map((vertex) => ['B', vertex.toUpperCase()])
    return ''
  }

  _play(colorInput, vertex) {
    let color = parseColor(colorInput)
    if (color == null || vertex == null)
      throw new Error('invalid color or vertex')

    this._moves.push([color, vertex.toUpperCase()])
    return ''
  }

  _undo() {
    if (this._moves.length === 0) throw new Error('cannot undo')

    this._moves.pop()
    return ''
  }

  _getPlayer() {
    return this._moves.length > 0
      ? this._moves[this._moves.length - 1][0] === 'B'
        ? 'W'
        : 'B'
      : this._setup.length > 0
        ? 'W'
        : 'B'
  }

  _getPosition(color) {
    let position = {initialStones: this._setup, moves: this._moves}

    if (this._moves.length === 0) {
      return {...position, initialPlayer: color}
    } else if (this._getPlayer() === color) {
      return position
    }

    // The analysis engine always lets the opponent of the last move play next.
    // If it's the other player's turn, only pass on the stones on the board.

    let board = newBoard(...this._boardsize)

    for (let [player, vertex] of [...this._setup, ...this._moves]) {
      board = board.makeMove(player === 'B' ? 1 : -1, board.parseVertex(vertex))
    }

    let initialStones = []

    board.signMap.forEach((row, y) =>
      row.forEach((sign, x) => {
        if (sign === 0) return
        initialStones.push([
          sign > 0 ? 'B' : 'W',
          board.stringifyVertex([x, y]),
        ])
      }),
    )

    return {initialStones, moves: [], initialPlayer: color}
  }

  // Settings

  _setRules(text) {
    if (text === '') throw new Error('missing rules')

    try {
      this._rules = text.startsWith('{') ? JSON.parse(text) : text
    } catch (err) {
      throw new Error('invalid rules')
    }

    return ''
  }

  _setParam(name, value) {
    if (name == null || value === '') {
      throw new Error('expected a parameter and a value')
    } else if (genmoveLimits.includes(name) && !(+value > 0)) {
      throw new Error(`invalid value for ${name}`)
    }

    this._params[name] = value
    return ''
  }

  // Queries

  _genmove(id, colorInput) {
    let color = parseColor(colorInput)
    if (color == null) throw new Error('invalid color')

    this._startQuery({commandId: id, color, generate: true})
  }

  _genmoveAnalyze(id, args) {
    let {color, interval} = this._parseAnalyzeArgs(args)

    this._startQuery({commandId: id, color, interval, generate: true})
  }

  _analyze(id, args) {
    let {color, interval} = this._parseAnalyzeArgs(args)

    this._startQuery({commandId: id, color, interval, generate: false})
  }

  _parseAnalyzeArgs(args) {
    args = [...args]

    let color = parseColor(args[0])
    if (color != null) args.shift()
    if (args[0] === 'interval') args.shift()

    let interval = args.length > 0 ? +args.shift() : defaultInterval

    if (isNaN(interval) || interval < 0) throw new Error('invalid interval')
    if (args.length > 0) throw new Error(`unsupported option ${args[0]}`)

    return {color: color || this._getPlayer(), interval}
  }

  _startQuery({commandId, color, interval = null, generate}) {
    let settings = {...this._params}
    let maxVisits = this.maxVisits

    if (generate) {
      // Without any limit of our own, leave it to the config of the server.
      maxVisits =
        settings.maxVisits != null
          ? Math.round(+settings.maxVisits)
          : settings.maxPlayouts != null || settings.maxTime != null
            ? this.maxVisits
            : null
      delete settings.maxVisits
    } else {
      for (let name of genmoveLimits) delete settings[name]
    }

    let id = `${this._idPrefix}-${++this._counter}`

    this._query = {
      id,
      commandId,
      color,
      generate,
      analyze: interval != null,
      started: false,
    }

    this.send(
      JSON.stringify({
        id,
        ...this._getPosition(color),
        rules: this._rules || this._gameRules || defaultRules,
        komi: this._komi,
        boardXSize: this._boardsize[0],
        boardYSize: this._boardsize[1],
        ...(maxVisits != null ? {maxVisits} : {}),
        ...(interval != null
          ? {reportDuringSearchEvery: Math.max(interval, 1) / 100}
          : {}),
        overrideSettings: {
          ...settings,
          // The server is free to configure this, but GTP has a convention.
          reportAnalysisWinratesAs: 'SIDETOMOVE',
        },
      }),
    )
  }

  _receiveResult({moveInfos, isDuringSearch}) {
    let query = this._query
    let hasMoves = moveInfos != null && moveInfos.length > 0

    if (query.analyze && hasMoves) {
      this._startResponse()
      this.write(formatMoveInfos(moveInfos) + '\n')
    }

    if (!query.generate || isDuringSearch) return
    if (!hasMoves) return this._fail('no move found')

    let {move} = moveInfos.reduce((x, y) => (y.order < x.order ? y : x))

    this._moves.push([query.color, move.toUpperCase()])
    this._query = null

    if (query.analyze) this.write(`play ${move}\n\n`)
    else this._respond(query.commandId, move)

    this._processQueue()
  }

  // Opens a response that is going to be streamed. This waits for the first
  // result, since an error can't be reported anymore afterwards.
  _startResponse() {
    if (this._query.started) return

    this._query.started = true
    this.write(Response.toString({id: this._query.commandId}) + '\n')
  }

  _interrupt() {
    this._terminate()
    this._startResponse()
    this.write('\n')
    this._query = null
  }

  _terminate() {
    this.send(
      JSON.stringify({
        id: `${this._query.id}-terminate`,
        action: 'terminate',
        terminateId: this._query.id,
      }),
    )
  }

  _fail(message) {
    let {commandId, started} = this._query
    this._query = null

    if (started) {
      this.log(message)
      this.write('\n')
    } else {
      this._respond(commandId, message, true)
    }

    this._processQueue()
  }
}
