import assert from 'assert'

import {getScoringRules, parseRules} from '../src/modules/rules.js'

describe('parseRules', () => {
  it('understands common SGF values', () => {
    assert.strictEqual(parseRules('Japanese'), 'japanese')
    assert.strictEqual(parseRules('Chinese'), 'chinese')
    assert.strictEqual(parseRules('AGA'), 'aga')
    assert.strictEqual(parseRules('NZ'), 'new-zealand')
    assert.strictEqual(parseRules('GOE'), null)
    assert.strictEqual(parseRules(null), null)
  })
})

describe('getScoringRules', () => {
  it('knows how the rules count', () => {
    let getMethod = (rules) => getScoringRules(rules).method

    for (let rules of ['Japanese', 'Korean']) {
      assert.strictEqual(getMethod(rules), 'territory')
    }

    for (let rules of ['Chinese', 'AGA', 'NZ', 'Tromp-Taylor']) {
      assert.strictEqual(getMethod(rules), 'area')
    }

    assert.strictEqual(getMethod('Ing'), null)
    assert.strictEqual(getMethod(null), null)
  })

  it('knows how the rules compensate for handicap stones', () => {
    let getCompensation = (...args) => getScoringRules(...args).compensation

    assert.strictEqual(getCompensation('Chinese', 4), 4)
    assert.strictEqual(getCompensation('AGA', 4), 3)
    assert.strictEqual(getCompensation('AGA', 0), 0)
    assert.strictEqual(getCompensation('NZ', 4), 0)
    assert.strictEqual(getCompensation('Tromp-Taylor', 4), 0)
    assert.strictEqual(getCompensation(null, 4), 4)
  })
})
