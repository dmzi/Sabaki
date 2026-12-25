import assert from 'assert'

import AnalysisEngineAdapter, {
  maxAnalysisVisits,
} from '../src/modules/analysisengineadapter.js'

function createAdapter(options = {}) {
  let sent = []
  let logs = []
  let output = ''
  let adapter = new AnalysisEngineAdapter({
    version: '1.18.0',
    send: (line) => sent.push(JSON.parse(line)),
    write: (text) => (output += text),
    log: (text) => logs.push(text),
    ...options,
  })

  return {
    adapter,
    sent,
    logs,
    // Returns the output since the last call
    run: (...lines) => {
      lines.forEach((line) => adapter.receiveCommand(line))
      let result = output
      output = ''
      return result
    },
    answer: (message) =>
      adapter.receiveMessage({
        id: sent.filter((x) => x.action == null).pop().id,
        ...message,
      }),
  }
}

let moveInfo = (move, order = 0) => ({
  move,
  order,
  visits: 12,
  winrate: 0.25,
  scoreLead: -3.5,
  prior: 1e-9,
  lcb: 0.2,
  pv: [move, 'D4'],
})

describe('AnalysisEngineAdapter', () => {
  it('answers administrative commands', () => {
    let {run} = createAdapter()

    assert.strictEqual(run('protocol_version'), '= 2\n\n')
    assert.strictEqual(run('7 name'), '=7 KataGo\n\n')
    assert.strictEqual(run('version'), '= 1.18.0\n\n')
    assert.strictEqual(run('known_command genmove'), '= true\n\n')
    assert.strictEqual(run('known_command toString'), '= false\n\n')
    assert.strictEqual(run('toString'), '? unknown command\n\n')
    assert.ok(run('list_commands').includes('\nkata-analyze\n'))
  })

  it('sends the whole position with every query', () => {
    let {run, sent} = createAdapter()

    run('boardsize 9', 'komi 5.5', 'set_free_handicap C3 G7')
    run('play W e5', 'play B D4', 'play W pass', 'undo', 'kata-analyze W 50')

    let [query] = sent
    assert.deepStrictEqual(query.initialStones, [
      ['B', 'C3'],
      ['B', 'G7'],
    ])
    assert.deepStrictEqual(query.moves, [
      ['W', 'E5'],
      ['B', 'D4'],
    ])
    assert.strictEqual(query.komi, 5.5)
    assert.strictEqual(query.boardXSize, 9)
    assert.strictEqual(query.boardYSize, 9)
    assert.strictEqual(query.rules, 'chinese')
    assert.strictEqual(query.reportDuringSearchEvery, 0.5)
    assert.strictEqual(query.maxVisits, maxAnalysisVisits)
    assert.strictEqual(
      query.overrideSettings.reportAnalysisWinratesAs,
      'SIDETOMOVE',
    )
  })

  it('states the player explicitly if there are no moves', () => {
    let {run, sent} = createAdapter()

    run('kata-analyze W 50')
    assert.strictEqual(sent[0].initialPlayer, 'W')
  })

  it('falls back to the stones on the board if the same player moves again', () => {
    let {run, sent} = createAdapter()

    // White captures A9, then it's White's turn again
    run('boardsize 9', 'play B A9', 'play W B9', 'play B E5', 'play W A8')
    run('kata-analyze W 50')

    assert.deepStrictEqual(sent[0].moves, [])
    assert.strictEqual(sent[0].initialPlayer, 'W')
    assert.deepStrictEqual(
      new Set(sent[0].initialStones.map((x) => x.join(' '))),
      new Set(['W B9', 'B E5', 'W A8']),
    )
  })

  it('streams analysis until the next command', () => {
    let {run, sent, answer} = createAdapter()

    assert.strictEqual(run('kata-analyze B 50'), '')
    answer({isDuringSearch: true, moveInfos: [moveInfo('Q16')]})
    assert.strictEqual(
      run(),
      '=\ninfo move Q16 visits 12 winrate 0.250000 scoreLead -3.500000 ' +
        'prior 0.000000 lcb 0.200000 order 0 pv Q16 D4\n',
    )

    // Reaching the visit limit doesn't end the response
    answer({isDuringSearch: false, moveInfos: [moveInfo('Q16')]})
    assert.ok(run().startsWith('info '))

    assert.strictEqual(run('name'), '\n= KataGo\n\n')
    assert.strictEqual(sent[1].action, 'terminate')
    assert.strictEqual(sent[1].terminateId, sent[0].id)

    // The engine still reports the result of the terminated query
    answer({isDuringSearch: false, moveInfos: [moveInfo('Q16')]})
    assert.strictEqual(run(), '')
  })

  it('closes an analysis that is interrupted before its first result', () => {
    let {run} = createAdapter()

    run('kata-analyze B 50')
    assert.strictEqual(run('name'), '=\n\n= KataGo\n\n')
  })

  it('generates moves and keeps later commands waiting', () => {
    let {run, sent, answer} = createAdapter()

    assert.strictEqual(run('genmove B', 'name'), '')
    assert.ok(!('maxVisits' in sent[0]))
    assert.ok(!('reportDuringSearchEvery' in sent[0]))

    answer({
      isDuringSearch: false,
      moveInfos: [moveInfo('D4', 1), moveInfo('Q16', 0)],
    })
    assert.strictEqual(run(), '= Q16\n\n= KataGo\n\n')

    run('genmove W')
    assert.deepStrictEqual(sent[1].moves, [['B', 'Q16']])
  })

  it('streams analysis while generating a move', () => {
    let {run, answer} = createAdapter()

    run('kata-genmove_analyze B 50')
    answer({isDuringSearch: true, moveInfos: [moveInfo('D4')]})
    answer({isDuringSearch: false, moveInfos: [moveInfo('Q16')]})

    let lines = run().split('\n')
    assert.strictEqual(lines[0], '=')
    assert.ok(lines[1].startsWith('info move D4'))
    assert.ok(lines[2].startsWith('info move Q16'))
    assert.deepStrictEqual(lines.slice(3), ['play Q16', '', ''])
  })

  it('applies limits only to generated moves', () => {
    let {run, sent, answer} = createAdapter()

    run('kata-set-param maxVisits 20', 'kata-set-param cpuctExploration 2')
    run('genmove B')
    answer({isDuringSearch: false, moveInfos: [moveInfo('Q16')]})
    run('kata-analyze W 50')

    assert.strictEqual(sent[0].maxVisits, 20)
    assert.strictEqual(sent[0].overrideSettings.cpuctExploration, '2')
    assert.ok(!('maxVisits' in sent[0].overrideSettings))
    assert.strictEqual(sent[1].maxVisits, maxAnalysisVisits)

    assert.ok(run('kata-set-param maxVisits none').includes('? invalid value'))
  })

  it('prefers explicit rules over those of the game', () => {
    let {adapter, run, sent} = createAdapter()

    adapter.setGameRules('Japanese')
    run('kata-analyze B 50', 'kata-set-rules tromp-taylor', 'kata-analyze B 50')

    let queries = sent.filter((x) => x.action == null)
    assert.deepStrictEqual(
      queries.map((x) => x.rules),
      ['japanese', 'tromp-taylor'],
    )
  })

  it('reports errors and logs every warning once', () => {
    let {run, answer, logs} = createAdapter()

    run('genmove B', 'name')
    answer({field: 'rules', warning: 'odd'})
    answer({field: 'rules', warning: 'odd'})
    answer({field: 'moves', error: 'Illegal move 0: Q16'})

    assert.deepStrictEqual(logs, ['rules: odd'])
    assert.strictEqual(run(), '? moves: Illegal move 0: Q16\n\n= KataGo\n\n')
  })

  it('ignores the queries of others on a shared server', () => {
    let {adapter, run, logs} = createAdapter()

    run('genmove B')
    adapter.receiveMessage({id: 'x', moveInfos: [moveInfo('A1')]})
    adapter.receiveMessage({id: 'x', error: 'oops'})

    assert.strictEqual(run(), '')
    assert.deepStrictEqual(logs, [])
  })

  it('rejects invalid positions like a GTP engine', () => {
    let {run} = createAdapter()

    assert.strictEqual(run('komi 3.75'), '? unacceptable komi\n\n')
    assert.strictEqual(run('boardsize 99'), '? unacceptable size\n\n')
    assert.strictEqual(run('undo'), '? cannot undo\n\n')
  })

  it('terminates its query on close', () => {
    let {adapter, run, sent} = createAdapter()

    run('kata-analyze B 50')
    adapter.close()
    assert.strictEqual(sent[1].terminateId, sent[0].id)
  })
})

// A human policy for the given board size with weights for certain points,
// where [0, 0] is the top left corner
let createPolicy = ([width, height], weights, pass = 0) => {
  let policy = Array(width * height).fill(-1)
  for (let [x, y, weight] of weights) policy[y * width + x] = weight
  return [...policy, pass]
}

describe('AnalysisEngineAdapter (human-like play)', () => {
  let createHumanAdapter = (options) => {
    let result = createAdapter({random: () => 0, ...options})
    result.run('boardsize 9', 'kata-set-param humanSLProfile rank_5k')
    return result
  }

  it('asks for the human policy only when generating moves', () => {
    let {run, sent, answer} = createHumanAdapter()

    run('genmove B')
    assert.strictEqual(sent[0].includePolicy, true)
    assert.strictEqual(sent[0].maxVisits, 100)
    assert.deepStrictEqual(sent[0].overrideSettings, {
      ignorePreRootHistory: false,
      rootNumSymmetriesToSample: 2,
      humanSLProfile: 'rank_5k',
      reportAnalysisWinratesAs: 'SIDETOMOVE',
    })

    answer({
      isDuringSearch: false,
      moveInfos: [moveInfo('E5')],
      humanPolicy: createPolicy([9, 9], [[2, 2, 1]]),
    })
    assert.strictEqual(run(), '= C7\n\n')

    run('kata-set-param humanSLCpuctPermanent 2', 'kata-analyze W 50')
    assert.ok(!('includePolicy' in sent[1]))
    assert.deepStrictEqual(sent[1].overrideSettings, {
      reportAnalysisWinratesAs: 'SIDETOMOVE',
    })
  })

  it('respects explicit limits', () => {
    let {run, sent} = createHumanAdapter()

    run('kata-set-param maxVisits 7', 'genmove B')
    assert.strictEqual(sent[0].maxVisits, 7)
  })

  it('passes if and only if KataGo would pass', () => {
    let {run, answer} = createHumanAdapter()
    let humanPolicy = createPolicy([9, 9], [[0, 0, 0.01]], 0.99)

    run('genmove B')
    answer({
      isDuringSearch: false,
      moveInfos: [moveInfo('E5'), moveInfo('pass', 1)],
      humanPolicy,
    })
    assert.strictEqual(run(), '= A9\n\n')

    run('kata-genmove_analyze W 50')
    answer({
      isDuringSearch: false,
      moveInfos: [moveInfo('pass'), moveInfo('E5', 1)],
      humanPolicy,
    })
    assert.ok(run().endsWith('\nplay pass\n\n'))
  })

  it('refuses to play without a human network', () => {
    let {run, sent, answer} = createHumanAdapter()

    run('genmove B')
    answer({isDuringSearch: false, moveInfos: [moveInfo('E5')]})
    assert.ok(run().startsWith('? The server has no human network'))

    run('kata-genmove_analyze B 50')
    answer({isDuringSearch: true, moveInfos: [moveInfo('E5')]})
    assert.ok(run().startsWith('? The server has no human network'))
    assert.strictEqual(sent.pop().action, 'terminate')
  })

  it('refuses to play with an unknown profile', () => {
    let {run, sent} = createHumanAdapter()

    assert.ok(run('kata-set-param humanSLProfile rank_99k').startsWith('? '))
    assert.ok(run('genmove B').startsWith('? Unknown human SL network profile'))
    assert.strictEqual(sent.length, 0)

    run('kata-set-param humanSLProfile', 'genmove B')
    assert.ok(!('includePolicy' in sent[0]))
  })
})

describe('AnalysisEngineAdapter (resigning)', () => {
  let play = ({run, answer}, color, winrate, scoreLead = -50) => {
    run(`genmove ${color}`)
    answer({
      isDuringSearch: false,
      moveInfos: [moveInfo('E5')],
      rootInfo: {winrate, scoreLead},
    })
    return run().slice(2).trim()
  }

  // Lets White play n moves in a hopeless position
  let playHopeless = (adapter, n) =>
    [...Array(n)].map(() => {
      adapter.run('play B A1')
      return play(adapter, 'W', 0.01)
    })

  it('resigns after three hopeless turns in a row', () => {
    let adapter = createAdapter()

    assert.deepStrictEqual(playHopeless(adapter, 2), ['E5', 'E5'])
    adapter.run('play B A1')
    assert.strictEqual(play(adapter, 'W', 0.06), 'E5')
    assert.deepStrictEqual(playHopeless(adapter, 3), ['E5', 'E5', 'resign'])

    // Resigning is not a move
    adapter.run('kata-analyze W 50')
    assert.strictEqual(adapter.sent.pop().moves.length, 11)
  })

  it('resigns in response to kata-genmove_analyze', () => {
    let adapter = createAdapter()

    playHopeless(adapter, 2)
    adapter.run('play B A1', 'kata-genmove_analyze W 50')
    adapter.answer({
      isDuringSearch: false,
      moveInfos: [moveInfo('E5')],
      rootInfo: {winrate: 0.01, scoreLead: -50},
    })
    assert.ok(adapter.run().endsWith('\nplay resign\n\n'))
  })

  it('keeps counting when the position is set up again', () => {
    let adapter = createAdapter()

    playHopeless(adapter, 2)
    adapter.run('undo', 'undo', 'play B A1', 'play W E5')
    adapter.run('clear_board')
    adapter.run('play B A1', 'play W E5', 'play B A1', 'play W E5')

    assert.deepStrictEqual(playHopeless(adapter, 1), ['resign'])
  })

  it('starts over in another game or variation', () => {
    let adapter = createAdapter()

    playHopeless(adapter, 2)
    adapter.run('clear_board', 'play B C3', 'play W E5', 'play B A1')
    adapter.run('play W E5')

    assert.deepStrictEqual(playHopeless(adapter, 3), ['E5', 'E5', 'resign'])
  })

  it('counts both players separately', () => {
    let adapter = createAdapter()
    let moves = [...Array(3)].flatMap(() => [
      play(adapter, 'B', 0.99, 50),
      play(adapter, 'W', 0.01),
    ])

    assert.deepStrictEqual(moves, ['E5', 'E5', 'E5', 'E5', 'E5', 'resign'])
  })

  it('can be turned off', () => {
    let adapter = createAdapter()

    adapter.run('kata-set-param allowResignation false')
    assert.ok(!playHopeless(adapter, 5).includes('resign'))
    assert.ok(!('allowResignation' in adapter.sent[0].overrideSettings))
  })

  it('can be adjusted', () => {
    let adapter = createAdapter()

    adapter.run(
      'kata-set-param resignConsecTurns 2',
      'kata-set-param resignMinMovesPerBoardArea 0.02',
    )
    assert.ok(
      adapter.run('kata-set-param resignThreshold 5').startsWith('? resign'),
    )

    // On this board, seven moves have to be played first
    assert.deepStrictEqual(playHopeless(adapter, 4), [
      'E5',
      'E5',
      'E5',
      'resign',
    ])
    assert.ok(!JSON.stringify(adapter.sent).includes('resign'))
  })

  it('does not give up early in a handicap game', () => {
    let adapter = createAdapter()

    adapter.run('komi 0.5', 'set_free_handicap D4 Q16 D16 Q4')
    let moves = playHopeless(adapter, 5)
    assert.ok(!moves.includes('resign'))
  })
})

describe('AnalysisEngineAdapter (game analysis)', () => {
  let segments = [
    {
      initialStones: [],
      initialPlayer: 'B',
      moves: [
        ['B', 'E5'],
        ['W', 'C3'],
      ],
      turns: [['root'], ['a', 'comment'], ['b']],
    },
    {
      initialStones: [['B', 'E5']],
      initialPlayer: 'W',
      moves: [],
      turns: [['c']],
    },
  ]
  let game = {komi: 6.5, rules: 'Chinese', boardsize: [9, 9], maxVisits: 100}

  let start = () => {
    let adapter = createAdapter()
    let results = []
    let ends = []
    let cancel = adapter.adapter.analyzeGame(segments, game, {
      onResult: (ids, evaluation) => results.push([ids, evaluation]),
      onEnd: (error) => ends.push(error),
    })
    let answerTurn = (queryIndex, turnNumber, message) =>
      adapter.adapter.receiveMessage({
        id: adapter.sent[queryIndex].id,
        isDuringSearch: false,
        turnNumber,
        rootInfo: {winrate: turnNumber / 10, scoreLead: turnNumber},
        ...message,
      })

    return {...adapter, results, ends, cancel, answerTurn}
  }

  it('sends one query with low priority per segment', () => {
    let {sent} = start()

    assert.strictEqual(sent.length, 2)
    assert.deepStrictEqual(
      {...sent[0], id: null},
      {
        id: null,
        initialStones: [],
        initialPlayer: 'B',
        moves: segments[0].moves,
        analyzeTurns: [0, 1, 2],
        rules: 'chinese',
        komi: 6.5,
        boardXSize: 9,
        boardYSize: 9,
        maxVisits: 100,
        priority: -10,
        overrideSettings: {reportAnalysisWinratesAs: 'BLACK'},
      },
    )
    assert.deepStrictEqual(sent[1].analyzeTurns, [0])
  })

  it('assigns results in any order', () => {
    let {results, ends, answerTurn} = start()

    answerTurn(0, 2)
    answerTurn(1, 0)
    answerTurn(0, 0)
    assert.deepStrictEqual(ends, [])
    answerTurn(0, 1)

    assert.deepStrictEqual(results, [
      [['b'], {winrate: 20, scoreLead: 2}],
      [['c'], {winrate: 0, scoreLead: 0}],
      [['root'], {winrate: 0, scoreLead: 0}],
      [['a', 'comment'], {winrate: 10, scoreLead: 1}],
    ])
    assert.deepStrictEqual(ends, [null])
  })

  it('does not interfere with commands', () => {
    let {run, sent, answer, results, answerTurn} = start()

    run('boardsize 9', 'kata-analyze B 50')
    answer({isDuringSearch: true, moveInfos: [moveInfo('E5')]})
    answerTurn(0, 1)
    assert.ok(run('name').includes('info move E5'))
    assert.strictEqual(results.length, 1)

    // Only the live analysis has been interrupted
    assert.deepStrictEqual(
      sent.filter((x) => x.action === 'terminate').map((x) => x.terminateId),
      [sent[2].id],
    )
  })

  it('can be cancelled', () => {
    let {sent, results, ends, cancel, answerTurn} = start()

    answerTurn(1, 0)
    answerTurn(0, 2)
    cancel()
    assert.deepStrictEqual(
      sent.filter((x) => x.action === 'terminate').map((x) => x.terminateId),
      [sent[0].id],
    )

    answerTurn(0, 1, {noResults: true, rootInfo: undefined})
    answerTurn(0, 0, {noResults: true, rootInfo: undefined})
    assert.strictEqual(results.length, 2)
    assert.deepStrictEqual(ends, [])
  })

  it('skips positions without results', () => {
    let {results, ends, answerTurn} = start()

    for (let turn of [0, 1, 2]) {
      answerTurn(0, turn, {noResults: true, rootInfo: undefined})
    }
    answerTurn(1, 0)
    assert.strictEqual(results.length, 1)
    assert.deepStrictEqual(ends, [null])
  })

  it('ends on errors and lost connections', () => {
    let failing = start()
    failing.adapter.receiveMessage({
      id: failing.sent[0].id,
      field: 'komi',
      error: 'Must be a number',
    })
    assert.strictEqual(failing.ends[0].message, 'komi: Must be a number')

    let closing = start()
    closing.adapter.close()
    assert.deepStrictEqual(closing.ends, [null])
  })
})
