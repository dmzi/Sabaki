import assert from 'assert'

import {
  getHumanProfile,
  getResignSettings,
  humanProfiles,
  isHumanProfile,
  parseResignParam,
  pickHumanMove,
  setHumanProfile,
  shouldResign,
} from '../src/modules/humanplay.js'

describe('human profiles', () => {
  it('knows the profiles of KataGo', () => {
    assert.strictEqual(humanProfiles.length, 29)
    assert.strictEqual(humanProfiles[0], 'rank_20k')
    assert.strictEqual(humanProfiles[28], 'rank_9d')

    for (let name of [
      ...humanProfiles,
      'preaz_5k',
      'rank_3k_1d',
      'proyear_1985',
    ]) {
      assert.ok(isHumanProfile(name), name)
    }

    for (let name of [
      '',
      '5k',
      'rank_21k',
      'rank_0k',
      'rank_5k_',
      'proyear_1',
    ]) {
      assert.ok(!isHumanProfile(name), name)
    }
  })

  it('reads and writes the initial commands', () => {
    let set = 'kata-set-param humanSLProfile'

    assert.strictEqual(getHumanProfile(undefined), null)
    assert.strictEqual(getHumanProfile('komi 5'), null)
    assert.strictEqual(getHumanProfile(`komi 5; ${set}  rank_5k`), 'rank_5k')

    assert.strictEqual(setHumanProfile(undefined, 'rank_5k'), `${set} rank_5k`)
    assert.strictEqual(
      setHumanProfile(`${set} rank_1d;kata-set-rules japanese;`, 'rank_5k'),
      `kata-set-rules japanese; ${set} rank_5k`,
    )
    assert.strictEqual(
      setHumanProfile(`${set} rank_1d; komi 5`, null),
      'komi 5',
    )
  })
})

describe('pickHumanMove', () => {
  // A board with 3 columns and 2 rows:
  //   A2 B2 C2
  //   A1 B1 C1
  let size = [3, 2]

  it('draws proportionally to the weights', () => {
    let policy = [0.1, 0, 0.2, -1, 0.1, 0, 0.6]
    let n = 400
    let counts = {}

    for (let i = 0; i < n; i++) {
      let move = pickHumanMove(policy, size, () => i / n)
      counts[move] = (counts[move] || 0) + 1
    }

    assert.deepStrictEqual(Object.keys(counts).sort(), ['A2', 'B1', 'C2'])
    assert.ok(Math.abs(counts.A2 - 100) <= 1)
    assert.ok(Math.abs(counts.C2 - 200) <= 1)
    assert.ok(Math.abs(counts.B1 - 100) <= 1)
  })

  it('never exceeds the last candidate', () => {
    let policy = [0.1, 0.2, 0.3, -1, -1, -1, 0]
    assert.strictEqual(
      pickHumanMove(policy, size, () => 1),
      'C2',
    )
  })

  it('passes if there is nothing else to play', () => {
    let policy = [-1, -1, 0, -1, -1, -1, 0.01]
    assert.strictEqual(pickHumanMove(policy, size, Math.random), 'pass')
  })
})

describe('parseResignParam', () => {
  it('understands the parameters of KataGo', () => {
    let {winrate} = parseResignParam('resignThreshold', '-0.9')
    assert.ok(Math.abs(winrate - 0.05) < 1e-9)
    assert.deepStrictEqual(parseResignParam('resignConsecTurns', '5'), {
      turns: 5,
    })
    assert.deepStrictEqual(parseResignParam('resignMinScoreDifference', '0'), {
      scoreDifference: 0,
    })
    assert.deepStrictEqual(
      parseResignParam('resignMinMovesPerBoardArea', '0.7'),
      {movesPerArea: 0.7},
    )
    assert.strictEqual(parseResignParam('maxVisits', '5'), null)
    assert.strictEqual(parseResignParam('toString', '5'), null)
  })

  it('rejects invalid values', () => {
    for (let [name, value] of [
      ['resignThreshold', '0.5'],
      ['resignConsecTurns', '2.5'],
      ['resignConsecTurns', '0'],
      ['resignMinScoreDifference', '-1'],
      ['resignMinMovesPerBoardArea', '55'],
      ['resignMinMovesPerBoardArea', 'abc'],
      ['resignMinMovesPerBoardArea', ''],
    ]) {
      assert.throws(() => parseResignParam(name, value), /must be/)
    }
  })
})

describe('shouldResign', () => {
  let position = {
    color: 'B',
    hopelessTurns: 20,
    scoreLead: -40,
    moveCount: 198,
    boardsize: [19, 19],
    handicap: 0,
    komi: 6.5,
    territoryScoring: false,
  }

  it('requires all conditions for human-like play', () => {
    let resigns = (x) =>
      shouldResign(getResignSettings(true), {...position, ...x})

    assert.ok(resigns({}))
    assert.ok(!resigns({hopelessTurns: 19}))
    assert.ok(!resigns({scoreLead: -39.9}))
    assert.ok(!resigns({moveCount: 197}))
  })

  it('expects White to be behind in handicap games', () => {
    let resigns = (x) =>
      shouldResign(getResignSettings(false), {
        ...position,
        handicap: 5,
        komi: 0.5,
        color: 'W',
        ...x,
      })

    // White starts about 66 points behind
    assert.ok(!resigns({moveCount: 20, scoreLead: -200}))
    assert.ok(!resigns({moveCount: 80, scoreLead: -70}))
    assert.ok(resigns({moveCount: 80, scoreLead: -90}))
    assert.ok(resigns({moveCount: 220, scoreLead: -20}))
    assert.ok(!resigns({moveCount: 220, scoreLead: -10}))
    assert.ok(resigns({moveCount: 20, scoreLead: -10, color: 'B'}))
  })
})
