import assert from 'assert'

import {parse} from '@sabaki/sgf'
import GameTree from '@sabaki/immutable-gametree'

import {getGameSegments} from '../src/modules/gameanalysis.js'

// Node ids have to be unique, because boards are cached by id
let nextId = 0

let getSegments = (sgf) => {
  let [root] = parse(sgf, {getId: () => `game-analysis-${nextId++}`})
  let tree = new GameTree({root})
  let nodes = [...tree.listCurrentNodes({})]
  let segments = getGameSegments(tree, nodes)

  return segments.map((segment) => ({
    ...segment,
    turns: segment.turns.map((ids) =>
      ids.map((id) => nodes.findIndex((node) => node.id === id)),
    ),
  }))
}

describe('getGameSegments', () => {
  it('needs a single segment for an ordinary game', () => {
    assert.deepStrictEqual(
      getSegments('(;SZ[9];B[ee];C[Nice move];W[cc](;B[];W[tt])(;B[gg]))'),
      [
        {
          initialStones: [],
          initialPlayer: 'B',
          moves: [
            ['B', 'E5'],
            ['W', 'C7'],
            ['B', 'pass'],
            ['W', 'pass'],
          ],
          turns: [[0], [1, 2], [3], [4], [5]],
        },
      ],
    )
  })

  it('starts with handicap stones', () => {
    let [segment, ...rest] = getSegments(
      '(;SZ[9]HA[2]AB[cc][gg];W[ee];B[ce];W[ec])',
    )

    assert.deepStrictEqual(rest, [])
    assert.deepStrictEqual(segment.initialStones, [
      ['B', 'C7'],
      ['B', 'G3'],
    ])
    assert.strictEqual(segment.initialPlayer, 'W')
    assert.deepStrictEqual(segment.turns, [[0], [1], [2], [3]])
  })

  it('starts over when stones are set up', () => {
    let segments = getSegments(
      '(;SZ[9];B[ee];W[cc];AE[cc]AW[cd];B[gg];AB[aa]PL[W];W[bb])',
    )

    assert.deepStrictEqual(
      segments.map((x) => x.turns),
      [
        [[0], [1], [2]],
        [[3], [4]],
        [[5], [6]],
      ],
    )
    assert.deepStrictEqual(segments[1].initialStones, [
      ['W', 'C6'],
      ['B', 'E5'],
    ])
    assert.strictEqual(segments[1].initialPlayer, 'B')
    assert.deepStrictEqual(segments[2].moves, [['W', 'B8']])
  })

  it('knows who is to play', () => {
    let players = (sgf) => getSegments(sgf).map((x) => x.initialPlayer)

    assert.deepStrictEqual(players('(;SZ[9]PL[W])'), ['W'])
    assert.deepStrictEqual(players('(;SZ[9]AB[aa]AW[bb];C[x];W[cc])'), ['W'])
    assert.deepStrictEqual(players('(;SZ[9];B[aa];PL[B];B[cc])'), ['B', 'B'])
    assert.deepStrictEqual(players('(;SZ[9];B[aa];PL[W];W[cc])'), ['B'])
  })

  it('handles overwritten stones', () => {
    let segments = getSegments('(;SZ[9];B[aa];W[aa];B[bb])')

    assert.deepStrictEqual(segments[1].initialStones, [['W', 'A9']])
    assert.deepStrictEqual(segments[1].initialPlayer, 'B')
    assert.deepStrictEqual(segments[1].moves, [['B', 'B8']])
  })

  it('supports boards that are not square', () => {
    let [segment] = getSegments('(;SZ[5:3];B[ea];W[ac])')
    assert.deepStrictEqual(segment.moves, [
      ['B', 'E3'],
      ['W', 'A1'],
    ])
  })
})
