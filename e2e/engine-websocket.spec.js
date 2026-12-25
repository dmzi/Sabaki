const {expect} = require('@playwright/test')
const {test} = require('./fixtures/electron-app')
const {
  loadSgfStringAndWait,
  attachAndWaitForEngines,
  detachAndWait,
} = require('./helpers')
const {createServer} = require('../test/engines/websocketServer')

// End-to-end coverage of engines that are reached through a WebSocket. The fake
// server speaks the JSON protocol of KataGo's analysis engine, with Black always
// winning by 90%.

const getNode = (page) =>
  page.evaluate(() => {
    const {state} = window.__sabaki
    return state.gameTrees[state.gameIndex].get(state.treePosition).data
  })

test.describe('WebSocket Engines', () => {
  let server

  test.beforeEach(async () => {
    server = await createServer()
  })

  test.afterEach(() => server.close())

  const attach = (page) =>
    attachAndWaitForEngines(page, [
      {name: 'Remote', path: server.url, args: '', commands: ''},
    ])

  test('analyzes the current position', async ({page}) => {
    await loadSgfStringAndWait(
      page,
      '(;GM[1]FF[4]SZ[9]KM[6.5]RU[Japanese];B[ee];W[cc];B[gg])',
    )
    const [syncerId] = await attach(page)

    await page.evaluate((id) => window.__sabaki.startAnalysis(id), syncerId)

    // Both players see the same evaluation from Black's perspective
    for (let step = 0; step < 2; step++) {
      await page.evaluate(() => window.__sabaki.goStep(1))
      await expect
        .poll(async () => (await getNode(page)).SBKV, {timeout: 10000})
        .toEqual(['90'])
      expect((await getNode(page)).SBKS).toEqual(['12.5'])
    }

    const query = server.received.filter((x) => x.action == null).pop()
    expect(query.moves).toEqual([
      ['B', 'E5'],
      ['W', 'C7'],
    ])
    expect(query.boardXSize).toBe(9)
    expect(query.komi).toBe(6.5)
    expect(query.rules).toBe('japanese')

    await page.evaluate(() => window.__sabaki.stopAnalysis())
    await expect
      .poll(() => server.received[server.received.length - 1])
      .toMatchObject({action: 'terminate', terminateId: query.id})

    await detachAndWait(page, [syncerId])
  })

  test('uses the rules from the game information', async ({page}) => {
    await loadSgfStringAndWait(page, '(;GM[1]FF[4]SZ[9]RU[Ing];B[ee])')
    const [syncerId] = await attach(page)
    const lastRules = () =>
      server.received.filter((x) => x.rules != null).pop()?.rules
    const openInfo = () =>
      page.evaluate(() => window.__sabaki.openDrawer('info'))
    const select = page.locator('#info select[name="rules"]')
    const submit = page.locator('#info button[type="submit"]')

    await page.evaluate((id) => window.__sabaki.startAnalysis(id), syncerId)
    await expect.poll(lastRules).toBe('chinese')

    // Unknown values are left alone
    await openInfo()
    await expect(select).toHaveValue('Ing')
    await expect(
      page.locator('#info input[name="size-height"]'),
    ).toBeInViewport({ratio: 1})
    await submit.click()
    expect((await getNode(page)).RU).toEqual(['Ing'])

    // The running analysis adapts to changes
    await openInfo()
    await select.selectOption('Japanese')
    if (process.env.SHOT) {
      await page.waitForTimeout(800)
      await page.screenshot({path: process.env.SHOT})
    }
    await submit.click()
    await expect.poll(lastRules).toBe('japanese')
    expect((await getNode(page)).RU).toEqual(['Japanese'])

    await openInfo()
    await select.selectOption('')
    await submit.click()
    await expect.poll(lastRules).toBe('chinese')
    expect((await getNode(page)).RU).toBeUndefined()

    // New games start with the last choice, like it's the case for komi
    await page.evaluate(() =>
      window.__sabaki.newFile({suppressAskForSave: true}),
    )
    await expect
      .poll(async () => (await getNode(page)).RU)
      .toEqual(['Japanese'])

    await page.evaluate(() => window.__sabaki.stopAnalysis())
    await detachAndWait(page, [syncerId])
  })

  test('generates moves', async ({page}) => {
    await loadSgfStringAndWait(page, '(;GM[1]FF[4]SZ[9];B[ee])')
    const [syncerId] = await attach(page)

    await page.evaluate(async (id) => {
      const s = window.__sabaki
      s.goStep(1)
      await s.generateMove(id, s.state.treePosition)
    }, syncerId)

    expect((await getNode(page)).W).toEqual(['cg'])
    await detachAndWait(page, [syncerId])
  })

  test('reports a lost connection', async ({page}) => {
    const [syncerId] = await attach(page)
    server.disconnectClients()

    await page.waitForFunction(
      (id) => {
        const syncer = window.__sabaki.state.attachedEngineSyncers.find(
          (x) => x.id === id,
        )
        return syncer.suspended && syncer.error != null
      },
      syncerId,
      {timeout: 10000},
    )

    await detachAndWait(page, [syncerId])
  })

  test('plays like a human of the chosen strength', async ({page}) => {
    await page.evaluate((url) => {
      window.sabaki.setting.set('engines.list', [
        {name: 'Remote', path: url, args: '', commands: 'komi 5.5'},
        {name: 'Local', path: '/bin/engine', args: '', commands: ''},
      ])
      window.__sabaki.setState({preferencesTab: 'engines'})
      window.__sabaki.openDrawer('preferences')
    }, server.url)

    // Only engines on a server offer the choice
    const select = page.locator('.engines-list .strength select')
    await expect(select).toHaveCount(1)
    await expect(select).toHaveValue('')
    await select.selectOption('rank_5k')

    const commands = page
      .locator('.engines-list input[name="commands"]')
      .first()
    await expect(commands).toHaveValue(
      'komi 5.5; kata-set-param humanSLProfile rank_5k',
    )

    const engine = await page.evaluate(
      () => window.sabaki.setting.get('engines.list')[0],
    )
    await page.evaluate(() => window.__sabaki.closeDrawer())

    await loadSgfStringAndWait(page, '(;GM[1]FF[4]SZ[9];B[cc])')
    const [syncerId] = await attachAndWaitForEngines(page, [engine])

    await page.evaluate(async (id) => {
      const s = window.__sabaki
      s.goStep(1)
      await s.generateMove(id, s.state.treePosition)
    }, syncerId)

    expect((await getNode(page)).W).toEqual(['ee'])
    await detachAndWait(page, [syncerId])
  })

  test('explains why it cannot play like a human', async ({
    electronApp,
    page,
  }) => {
    await electronApp.evaluate(({dialog}) => {
      global.messages = []
      dialog.showMessageBox = async (...args) => {
        global.messages.push(args[args.length - 1].message)
        return {response: 0}
      }
    })

    const commands = 'kata-set-param humanSLProfile rank_5k'
    const jsonServer = await createServer({human: false})
    const gtpServer = await createServer({mode: 'gtp', human: false})
    const syncerIds = await attachAndWaitForEngines(page, [
      {name: 'JSON', path: jsonServer.url, args: '', commands},
      {name: 'GTP', path: gtpServer.url, args: '', commands},
    ])
    const getMessages = () => electronApp.evaluate(() => global.messages.join())

    await expect
      .poll(getMessages)
      .toContain('The chosen strength has no effect')

    await page.evaluate(
      (id) =>
        window.__sabaki.generateMove(id, window.__sabaki.state.treePosition),
      syncerIds[0],
    )
    await expect.poll(getMessages).toContain('The server has no human network')

    await detachAndWait(page, syncerIds)
    jsonServer.close()
    gtpServer.close()
  })

  test.describe('whole game analysis', () => {
    const getValues = (page) =>
      page.evaluate(() => {
        const {gameTrees, gameIndex} = window.__sabaki.state
        return [...gameTrees[gameIndex].listNodes()].map(({data}) => [
          data.SBKV && data.SBKV[0],
          data.SBKS && data.SBKS[0],
        ])
      })

    const createSgf = (moveCount) =>
      '(;GM[1]FF[4]SZ[19]KM[6.5]' +
      [...Array(moveCount)]
        .map((_, i) => {
          const [x, y] = [i % 19, 2 * Math.floor(i / 19)]
          const vertex = String.fromCharCode(97 + x, 97 + y)
          return `;${i % 2 === 0 ? 'B' : 'W'}[${vertex}]`
        })
        .join('') +
      ')'

    test.beforeEach(({page}) =>
      page.evaluate(() => window.__sabaki.setState({showGameGraph: true})),
    )

    test('evaluates every position', async ({page}) => {
      const server = await createServer({turnDelay: 30})
      await loadSgfStringAndWait(page, createSgf(60))
      const button = page.locator('#winrategraph .analyze-game')
      await expect(button).toHaveCount(0)
      const [syncerId] = await attachAndWaitForEngines(page, [
        {name: 'Remote', path: server.url, args: '', commands: ''},
      ])

      await button.click()
      await expect(page.locator('#winrategraph .game-analysis')).toContainText(
        '/ 61',
      )

      // Navigating and undoing something doesn't get in its way
      await page.evaluate(async () => {
        const s = window.__sabaki
        const wait = () => new Promise((resolve) => setTimeout(resolve, 600))
        await wait()
        s.goStep(5)
        s.makeMove([18, 18])
        await wait()
        s.undo()

        if (s.state.gameAnalysis == null) throw new Error('Already finished')
      })
      const position = await page.evaluate(
        () => window.__sabaki.state.treePosition,
      )

      await expect(button).toBeVisible({timeout: 10000})
      await page.screenshot({path: process.env.SHOT || 'test-results/x.png'})
      const expected = [...Array(61)].map((_, i) => [
        `${+(50 + i / 10).toFixed(1)}`,
        `${i / 10}`,
      ])
      expect(await getValues(page)).toEqual(expected)
      expect(
        await page.evaluate(() => window.__sabaki.state.treePosition),
      ).toBe(position)

      // Results aren't a step in the history, and stay when undoing older ones
      await page.evaluate(() => window.__sabaki.undo())
      expect(await getValues(page)).toEqual(expected)

      const query = server.received.find((x) => x.analyzeTurns != null)
      expect(query.moves.length).toBe(60)
      expect(query.maxVisits).toBe(100)

      await detachAndWait(page, [syncerId])
      server.close()
    })

    test('can be stopped', async ({page}) => {
      const slowServer = await createServer({turnDelay: 50})
      await loadSgfStringAndWait(page, createSgf(100))
      const [syncerId] = await attachAndWaitForEngines(page, [
        {name: 'Slow', path: slowServer.url, args: '', commands: ''},
      ])
      const count = async () =>
        (await getValues(page)).filter(([x]) => x != null).length

      await page.locator('#winrategraph .analyze-game').click()
      await expect.poll(count).toBeGreaterThan(0)
      await page.locator('#winrategraph .game-analysis a').click()
      await expect(page.locator('#winrategraph .game-analysis')).toHaveCount(0)

      const evaluated = await count()
      expect(evaluated).toBeLessThan(101)

      const query = slowServer.received.find((x) => x.analyzeTurns != null)
      await expect
        .poll(() => slowServer.received[slowServer.received.length - 1])
        .toMatchObject({action: 'terminate', terminateId: query.id})
      await page.waitForTimeout(400)
      expect(await count()).toBe(evaluated)

      // It ends on its own if the connection is lost
      await page.locator('#winrategraph .analyze-game').click()
      await expect(page.locator('#winrategraph .game-analysis')).toHaveCount(1)
      slowServer.disconnectClients()
      await expect(page.locator('#winrategraph .game-analysis')).toHaveCount(0)
      expect(await count()).toBeGreaterThanOrEqual(evaluated)

      await detachAndWait(page, [syncerId])
      slowServer.close()
    })
  })
})
