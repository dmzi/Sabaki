// A fake KataGo behind a WebSocket, speaking either the JSON protocol of its
// analysis engine or GTP. Used by the unit and e2e tests.
//
// Black is always winning. Like the example config of KataGo, win rates are
// reported from Black's perspective, unless the query overrides it.
//
// The more moves have been made in a game to be analyzed, the more Black is
// winning. It takes `turnDelay` milliseconds to analyze each turn, beginning with
// the last one.
//
// With `human`, it has a human network that wants to play E5 or, if that's not
// possible, any other move.

const {WebSocketServer} = require('ws')

function getHumanPolicy({boardXSize, boardYSize, moves}) {
  let policy = Array(boardXSize * boardYSize).fill(0)
  let isE5Taken = moves.some(([_, vertex]) => vertex === 'E5')

  if (isE5Taken) policy.fill(0.01)
  policy[(boardYSize - 5) * boardXSize + 4] = isE5Taken ? -1 : 0.9

  return [...policy, 0.1]
}

function createServer({
  mode = 'json',
  human = true,
  turnDelay = 5,
  frame = (line) => [line],
} = {}) {
  let received = []
  let server = new WebSocketServer({port: 0, host: '127.0.0.1'})

  server.on('connection', (socket) => {
    let timers = {}
    let openTurns = {}
    let send = (line) => frame(line).forEach((chunk) => socket.send(chunk))
    let sendJSON = (message) => send(JSON.stringify(message))

    let handleQuery = (query) => {
      if (query.action === 'query_version') {
        // Greet with some noise first, as wrappers around KataGo may do
        send('Loading model')
        sendJSON({...query, version: '1.18.0', git_hash: 'test'})
      } else if (query.action === 'terminate') {
        clearInterval(timers[query.terminateId])
        delete timers[query.terminateId]
        sendJSON(query)

        // KataGo still answers for all turns it didn't get to
        for (let turnNumber of openTurns[query.terminateId] || []) {
          sendJSON({
            id: query.terminateId,
            isDuringSearch: false,
            turnNumber,
            noResults: true,
          })
        }
        delete openTurns[query.terminateId]
      } else if (query.analyzeTurns != null) {
        let {id} = query
        let turns = (openTurns[id] = [...query.analyzeTurns])

        timers[id] = setInterval(() => {
          if (turns.length === 0) return clearInterval(timers[id])

          let turnNumber = turns.pop()
          sendJSON({
            id,
            isDuringSearch: false,
            turnNumber,
            moveInfos: [],
            rootInfo: {
              winrate: 0.5 + turnNumber / 1000,
              scoreLead: turnNumber / 10,
              visits: query.maxVisits,
            },
          })
        }, turnDelay)
      } else {
        let {id, moves, initialPlayer, overrideSettings = {}} = query
        let last = moves[moves.length - 1]
        let player =
          last == null ? initialPlayer || 'B' : last[0] === 'B' ? 'W' : 'B'
        let flip =
          player === 'W' &&
          overrideSettings.reportAnalysisWinratesAs === 'SIDETOMOVE'
        let respond = (isDuringSearch) =>
          sendJSON({
            id,
            isDuringSearch,
            turnNumber: moves.length,
            rootInfo: {
              winrate: flip ? 0.1 : 0.9,
              scoreLead: flip ? -12.5 : 12.5,
              visits: 100,
            },
            ...(human && query.includePolicy && overrideSettings.humanSLProfile
              ? {humanPolicy: getHumanPolicy(query)}
              : {}),
            moveInfos: ['C3', 'G7'].map((move, order) => ({
              move,
              order,
              visits: 100 - order,
              winrate: flip ? 0.1 : 0.9,
              scoreLead: flip ? -12.5 : 12.5,
              prior: 0.5,
              lcb: 0.1,
              pv: [move, 'E5'],
            })),
          })

        if (query.reportDuringSearchEvery != null) {
          respond(true)
          timers[id] = setInterval(() => respond(true), 50)
          if (query.maxVisits > 1000) return
        }

        setTimeout(() => {
          clearInterval(timers[id])
          respond(false)
        }, 20)
      }
    }

    let handleCommand = (line) => {
      let [name] = line.split(/\s+/)
      let responses = {
        name: '= KataGo',
        list_commands: '= name\nlist_commands\nplay',
        'kata-set-param': '=',
        'kata-get-param': `= ${human ? '1.0' : '0.0'}`,
      }

      for (let x of (responses[name] || '? unknown command').split('\n')) {
        send(x)
      }
      send('')
    }

    socket.on('message', (data) => {
      for (let line of data.toString().split('\n')) {
        if (line.trim() === '') continue

        received.push(mode === 'json' ? JSON.parse(line) : line)
        if (mode === 'json') handleQuery(JSON.parse(line))
        else if (mode === 'gtp') handleCommand(line)
      }
    })

    socket.on('close', () => Object.values(timers).forEach(clearInterval))
  })

  return new Promise((resolve) =>
    server.once('listening', () =>
      resolve({
        url: `ws://127.0.0.1:${server.address().port}`,
        received,
        disconnectClients: () =>
          server.clients.forEach((client) => client.terminate()),
        close: () => {
          server.clients.forEach((client) => client.terminate())
          server.close()
        },
      }),
    ),
  )
}

module.exports = {createServer}
