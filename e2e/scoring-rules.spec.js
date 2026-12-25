const {expect} = require('@playwright/test')
const {test} = require('./fixtures/electron-app')
const {loadSgfStringAndWait} = require('./helpers')

// Black owns the 4 columns on the left (36 points, 27 of them empty), White the
// 5 on the right (45 points, 36 of them empty). There are 2 handicap stones.
const createSgf = (rules) => {
  const column = (x) => [...'abcdefghi'].map((y) => `[${x}${y}]`).join('')
  return `(;GM[1]FF[4]SZ[9]KM[0.5]HA[2]${rules}AB${column('d')}AW${column('e')};W[])`
}

test.describe('Scoring rules', () => {
  const score = async (page, rules) => {
    await loadSgfStringAndWait(page, createSgf(rules))
    await page.evaluate(() => {
      window.__sabaki.setMode('scoring')
      window.__sabaki.openDrawer('score')
    })
  }
  const getMethod = (page) => page.locator('#score .tab-bar .current')
  const getResult = (page) => page.locator('#score .result')
  const choose = (page, method) =>
    page.locator('#score .tab-bar a', {hasText: method}).click()

  for (const [rules, method, result] of [
    ['', 'Territory', 'W+9.5'],
    ['RU[Japanese]', 'Territory', 'W+9.5'],
    ['RU[Chinese]', 'Area', 'W+11.5'],
    ['RU[AGA]', 'Area', 'W+10.5'],
    ['RU[NZ]', 'Area', 'W+9.5'],
  ]) {
    test(`counts correctly for ${rules || 'unknown rules'}`, async ({page}) => {
      await score(page, rules)
      await expect(getMethod(page)).toHaveText(method)
      await expect(getResult(page)).toHaveText(result)
    })
  }

  test('allows to choose another method temporarily', async ({page}) => {
    const getSetting = () =>
      page.evaluate(() => window.sabaki.setting.get('scoring.method'))

    await score(page, 'RU[Chinese]')
    await choose(page, 'Territory')
    await expect(getMethod(page)).toHaveText('Territory')
    await expect(getResult(page)).toHaveText('W+9.5')
    await choose(page, 'Area')
    await expect(getMethod(page)).toHaveText('Area')
    await choose(page, 'Territory')

    await page.evaluate(() => {
      window.__sabaki.setMode('play')
      window.__sabaki.setMode('scoring')
    })
    await expect(getMethod(page)).toHaveText('Area')
    expect(await getSetting()).toBe('territory')

    // Without rules, there is nothing else to go by
    await page.evaluate(() => window.__sabaki.setMode('play'))
    await score(page, '')
    await choose(page, 'Area')
    await expect(getMethod(page)).toHaveText('Area')
    expect(await getSetting()).toBe('area')
  })
})
