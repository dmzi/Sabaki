// Turns a whole game into as few positions with moves as possible, so that an
// analysis engine can evaluate many turns with a single query. Has no
// dependencies on Electron or app state.

import {parseVertex} from '@sabaki/sgf'

import {getBoard} from './gametree.js'

function getNextPlayer(nodes) {
  let node = nodes.find(({data}) => data.B != null || data.W != null)
  return node == null ? null : node.data.B != null ? 'B' : 'W'
}

// Expects consecutive nodes, starting with the root. Returns a list of segments,
// each consisting of `initialStones` and `initialPlayer`, followed by `moves`.
// `turns` maps every turn, i.e. the number of moves made so far, to the ids of
// the nodes that show this position.
//
// There is a new segment whenever something happens that isn't a legal move of
// the game: stones being added, removed or overwritten, or a change of turns.
export function getGameSegments(tree, nodes) {
  let segments = []
  let segment = null
  let player = null
  let prevBoard = null

  nodes.forEach((node, i) => {
    let {data} = node
    let board = getBoard(tree, node.id)
    let color = data.B != null ? 'B' : data.W != null ? 'W' : null
    let explicitPlayer =
      data.PL == null ? null : /^w/i.test(data.PL[0]) ? 'W' : 'B'
    let nextPlayer = color == null ? player : color === 'B' ? 'W' : 'B'

    let isContinuous =
      segment != null &&
      ['AB', 'AW', 'AE'].every((prop) => data[prop] == null) &&
      (explicitPlayer == null || explicitPlayer === nextPlayer)

    if (isContinuous && color != null) {
      let vertex = parseVertex(data[color][0])
      let {overwrite, suicide} = prevBoard.analyzeMove(
        color === 'B' ? 1 : -1,
        vertex,
      )

      if (overwrite || suicide) {
        isContinuous = false
      } else {
        segment.moves.push([
          color,
          prevBoard.has(vertex) ? prevBoard.stringifyVertex(vertex) : 'pass',
        ])
        segment.turns.push([])
      }
    }

    if (isContinuous) {
      player = nextPlayer
    } else {
      player =
        explicitPlayer ||
        (color != null ? nextPlayer : getNextPlayer(nodes.slice(i + 1))) ||
        (data.HA != null && +data.HA[0] >= 1 ? 'W' : 'B')

      let initialStones = board.signMap.flatMap((row, y) =>
        row.flatMap((sign, x) =>
          sign === 0
            ? []
            : [[sign > 0 ? 'B' : 'W', board.stringifyVertex([x, y])]],
        ),
      )

      segment = {initialStones, initialPlayer: player, moves: [], turns: [[]]}
      segments.push(segment)
    }

    segment.turns[segment.turns.length - 1].push(node.id)
    prevBoard = board
  })

  return segments
}
