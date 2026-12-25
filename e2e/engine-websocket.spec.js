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
})
