import assert from 'assert'
import {once} from 'events'

import WebSocketController, {
  MessageLineReader,
} from '../src/modules/websocketcontroller.js'
import {createServer} from './engines/websocketServer.js'

describe('MessageLineReader', () => {
  let read = (messages) => {
    let reader = new MessageLineReader()
    return messages.flatMap((message) => reader.push(message))
  }

  it('takes messages without line breaks as lines', () => {
    assert.deepStrictEqual(read(['= a', 'b', '']), ['= a', 'b', ''])
  })

  it('splits and joins chunks', () => {
    assert.deepStrictEqual(read(['= a\r\nb', 'c\n', '\n= d\n']), [
      '= a',
      'bc',
      '',
      '= d',
    ])
  })

  it('does not hold back complete JSON objects', () => {
    assert.deepStrictEqual(read(['hello\n', '{"a":', '{}}']), [
      'hello',
      '{"a":{}}',
    ])
  })
})

describe('WebSocketController', () => {
  let server, controller

  let connect = async (serverOptions, controllerOptions) => {
    server = await createServer(serverOptions)
    controller = new WebSocketController(server.url, controllerOptions)
    controller.start()
  }

  afterEach(async () => {
    await controller.stop()
    if (server != null) server.close()
    server = null
  })

  let framings = {
    'one line per message': (line) => [line],
    'messages ending in line breaks': (line) => [line + '\n'],
    'arbitrary chunks': (line) => [line.slice(0, 9), line.slice(9) + '\n'],
    'binary messages': (line) => [Buffer.from(line + '\n')],
  }

  for (let [name, frame] of Object.entries(framings)) {
    it(`detects a JSON server sending ${name}`, async () => {
      // The very first message decides about the framing
      let first = true
      await connect({
        frame: (line) => {
          if (!first) return frame(line)
          first = false
          return name === 'one line per message' ? [line] : [line + '\n']
        },
      })

      let version = await controller.sendCommand({name: 'version'})
      assert.strictEqual(version.content, '1.18.0')

      let move = await controller.sendCommand({name: 'genmove', args: ['B']})
      assert.strictEqual(move.content, 'C3')
    })
  }

  it('detects a GTP server', async () => {
    await connect({mode: 'gtp'})

    let responses = await Promise.all(
      ['name', 'foo', 'list_commands'].map((name) =>
        controller.sendCommand({name}),
      ),
    )

    assert.deepStrictEqual(
      responses.map((x) => [x.error, x.content]),
      [
        [false, 'KataGo'],
        [true, 'unknown command'],
        [false, 'name\nlist_commands\nplay'],
      ],
    )
  })

  it('reports a lost connection and rejects open commands', async () => {
    await connect()
    await controller.sendCommand({name: 'name'})

    let stopped = once(controller, 'stopped')
    let command = controller.sendCommand({name: 'kata-analyze', args: ['B']})
    server.disconnectClients()

    await assert.rejects(command)
    let [{error}] = await stopped
    assert.strictEqual(error.code, 'CONNECTION_LOST')
    assert.strictEqual(controller.process, null)
    assert.strictEqual(controller.busy, false)

    // Works again, just like a crashed engine is restarted
    let {content} = await controller.sendCommand({name: 'name'})
    assert.strictEqual(content, 'KataGo')
  })

  it('reports a server that cannot be reached', async () => {
    controller = new WebSocketController('ws://127.0.0.1:1')
    controller.start()

    let [{error}] = await once(controller, 'stopped')
    assert.strictEqual(error.code, 'CONNECTION_FAILED')
  })

  it('reports an invalid URL', async () => {
    controller = new WebSocketController('ws://')
    controller.start()

    let [{error}] = await once(controller, 'stopped')
    assert.ok(error != null)
  })

  it('gives up on a server that is not KataGo', async () => {
    await connect({mode: 'silent'}, {probeTimeout: 50})

    let [{error}] = await once(controller, 'stopped')
    assert.strictEqual(error.code, 'NO_ANSWER')
  })

  it('stops without an error and terminates its analysis', async () => {
    await connect()
    await controller.sendCommand({name: 'name'})
    controller.sendCommand({name: 'kata-analyze', args: ['B']}).catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 50))

    let stopped = once(controller, 'stopped')
    await controller.stop()
    let [{error}] = await stopped
    assert.strictEqual(error, null)

    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.strictEqual(server.received.pop().action, 'terminate')
  })
})
