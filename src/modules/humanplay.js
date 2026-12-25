// Pure helpers for letting KataGo play like a human of a certain strength,
// using the predictions of its human SL network. See the "Human SL Analysis
// Guide" in
// https://github.com/lightvector/KataGo/blob/master/docs/Analysis_Engine.md

import {fromDimensions as newBoard} from '@sabaki/go-board'

const profileParam = 'humanSLProfile'
const profileCommandRegex =
  /^\s*kata-set-param\s+humanSLProfile(?:\s+(\S*))?\s*$/

const ranks = [
  ...[...Array(20)].map((_, i) => `${20 - i}k`),
  ...[...Array(9)].map((_, i) => `${i + 1}d`),
]

export const humanProfiles = ranks.map((rank) => `rank_${rank}`)

export function isHumanProfile(name) {
  let year = name.match(/^proyear_(\d{4})$/)
  if (year != null) return +year[1] >= 1800 && +year[1] <= 2023

  // The ranks of Black and White can be given separately
  let match = name.match(/^(?:rank|preaz)_([^_]+)(?:_([^_]+))?$/)
  return (
    match != null &&
    match.slice(1).every((rank) => rank == null || ranks.includes(rank))
  )
}

// The initial commands of an engine are the only place where its strength is
// stored. These read and write it there, leaving all other commands alone.

export function getHumanProfile(commands) {
  let profile = null

  for (let command of (commands || '').split(';')) {
    let match = command.match(profileCommandRegex)
    if (match != null) profile = match[1] || null
  }

  return profile
}

export function setHumanProfile(commands, profile) {
  let result = (commands || '')
    .split(';')
    .filter((x) => x.trim() !== '' && !profileCommandRegex.test(x))
    .map((x) => x.trim())

  if (profile != null) result.push(`kata-set-param ${profileParam} ${profile}`)

  return result.join('; ')
}

// Draws a move with the probability a human would play it. Always taking the
// most likely one would result in a much stronger player. Passing has to be
// decided beforehand, because the network isn't reliable about it.
export function pickHumanMove(humanPolicy, [width, height], random) {
  let candidates = humanPolicy
    .slice(0, width * height)
    .map((weight, index) => ({weight, index}))
    .filter(({weight}) => weight > 0)
  if (candidates.length === 0) return 'pass'

  let rest = random() * candidates.reduce((sum, x) => sum + x.weight, 0)
  let {index} =
    candidates.find(({weight}) => (rest -= weight) < 0) ||
    candidates[candidates.length - 1]

  return newBoard(width, height).stringifyVertex([
    index % width,
    Math.floor(index / width),
  ])
}

// The defaults of KataGo's GTP configs for full strength and human-like play. In
// the latter case, KataGo would already resign after 0.4 moves per point, which
// is too early for many games that humans would still play on.
export function getResignSettings(human) {
  return human
    ? {winrate: 0.005, turns: 20, scoreDifference: 40, movesPerArea: 0.55}
    : {winrate: 0.05, turns: 3, scoreDifference: 0, movesPerArea: 0}
}

// The names and ranges of KataGo's GTP config for the settings above. KataGo
// measures the winrate from -1 (certain loss) to 1.
const resignParams = {
  resignThreshold: {
    key: 'winrate',
    min: -1,
    max: 0,
    convert: (x) => (x + 1) / 2,
  },
  resignConsecTurns: {key: 'turns', min: 1, max: 100, integer: true},
  resignMinScoreDifference: {key: 'scoreDifference', min: 0, max: 1000},
  resignMinMovesPerBoardArea: {key: 'movesPerArea', min: 0, max: 1},
}

// Returns the resign settings a parameter stands for, or null if it's not about
// resigning.
export function parseResignParam(name, value) {
  if (!Object.hasOwn(resignParams, name)) return null

  let {key, min, max, integer = false, convert = (x) => x} = resignParams[name]
  let x = value.trim() === '' ? NaN : +value

  if (!(x >= min && x <= max) || (integer && !Number.isInteger(x))) {
    throw new Error(
      `${name} must be ${integer ? 'an integer' : 'a number'} from ${min} to ${max}`,
    )
  }

  return {[key]: convert(x)}
}

// Decides like KataGo does in GTP mode whether to resign. `hopelessTurns` is the
// number of consecutive turns the win rate has been too low, `scoreLead` is from
// the perspective of `color`.
export function shouldResign(
  {turns, scoreDifference, movesPerArea},
  {
    color,
    hopelessTurns,
    scoreLead,
    moveCount,
    boardsize: [width, height],
    handicap,
    komi,
    territoryScoring,
  },
) {
  let area = width * height
  let minMoveCount = Math.floor(movesPerArea * area)

  let blackAdvantage =
    7 -
    komi +
    (handicap > 1 ? (territoryScoring ? 14 : 15) * (handicap - 1) : 0)

  if (color === 'W' && blackAdvantage > 0.9) {
    // White is supposed to be behind and to catch up over the course of the game

    let start = 1 + Math.floor(area / 5)
    let turnsToCatchUp = Math.max(0.6 * area - start, 1)
    let turnsSpent = Math.min(Math.max(moveCount - start, 0), turnsToCatchUp)
    let expectedLead = -blackAdvantage * (1 - turnsSpent / turnsToCatchUp)

    minMoveCount = Math.max(minMoveCount, start)
    if (scoreLead > expectedLead - 5 - 0.15 * blackAdvantage) return false
  }

  return (
    moveCount >= minMoveCount &&
    hopelessTurns >= turns &&
    scoreLead <= -scoreDifference
  )
}
