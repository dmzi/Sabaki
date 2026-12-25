// Maps free-form SGF `RU` values to the shorthands KataGo knows, or null
// for anything else.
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

// How to count the result of a game played by the given rules. `method` is null if
// they are unknown. `compensation` is what White gets for the handicap in case of
// area scoring, on top of komi.
export function getScoringRules(text, handicap = 0) {
  let rules = parseRules(text)

  return {
    method:
      rules == null
        ? null
        : ['japanese', 'korean'].includes(rules)
          ? 'territory'
          : 'area',
    compensation:
      rules === 'aga'
        ? Math.max(handicap - 1, 0)
        : ['new-zealand', 'tromp-taylor'].includes(rules)
          ? 0
          : handicap,
  }
}
