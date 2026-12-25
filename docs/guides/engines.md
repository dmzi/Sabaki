# Engines

You can add Go engines to Sabaki to play offline against an AI opponent. Sabaki
then acts as a graphical UI for any Go software that supports
[GTP (Go Text Protocol)](https://www.lysator.liu.se/~gunnar/gtp/).

Most of the Go engines support optional parameters to tune their capacities.
List of this parameters can be found in engine documentation.

- [**Leela Zero**](http://zero.sjeng.org/): Download the latest appropriate
  version for you system (binary and source code available). Then get a network
  hash file, likely the [best network](http://zero.sjeng.org/best-network) is
  the one you want. This engine supports analysis as well.

  Arguments: `--gtp -w path/to/weightsfile`

- [**KataGo**](https://github.com/lightvector/KataGo): Download the latest
  appropriate version from releases page for you system with pretrained models.
  This engine supports analysis as well.

  Arguments: `gtp -model /path/to/model.txt.gz -config /path/to/gtp_example.cfg`

- [**GNU Go**](http://www.gnu.org/software/gnugo): There are binaries available
  for Windows. On Linux and macOS you can compile the engine from source. There
  are also
  [binaries for OS X 10.4.3 and above (universal binary) here](http://www.sente.ch/pub/software/goban/gnugo-3.7.11.dmg).

  Arguments: `--mode gtp`

- [**Pachi**](https://github.com/pasky/pachi): There are binaries available for
  Windows and Linux. The source code is available to compile the engine.

  Arguments: None

- [**Leela**](https://www.sjeng.org/leela.html): Download the _engine only
  (commandline/GTP engine)_ version.

  Arguments: `--gtp`

- [**AQ**](https://github.com/ymgaq/AQ): AQ is an open-source Go engine with
  level of expert players.

  Arguments: None

- [**Ray**](https://github.com/zakki/Ray): Ray is an open-source Go engine with
  level of expert players.

  Arguments: None

## Engines on a server

KataGo doesn't have to run on the same computer as Sabaki. If a server makes it
available through a WebSocket, enter its URL instead of a path when adding an
engine, e.g. `ws://my-server:8080` or `wss://example.com/katago`. Afterwards,
you can use it like any other engine.

The server has to pass on every message to the standard input of KataGo, and
every line of its standard output as a message. Tools like
[websocketd](https://github.com/joewalnes/websocketd) do exactly that. Sabaki
automatically detects in which mode KataGo is running:

- `katago analysis`, the JSON-based
  [analysis engine](https://github.com/lightvector/KataGo/blob/master/docs/Analysis_Engine.md),
  which may be shared by several clients
- `katago gtp`, as used for local engines

For the analysis engine, Sabaki translates between GTP and JSON. Keep in mind:

- KataGo thinks about a move until it reaches the `maxVisits` set in the config
  of the server. Use the initial commands to override this, e.g.
  `kata-set-param maxVisits 1000`. Other search parameters can be set likewise.
- The rules are taken from the game information (_File_ > _Game Info_), with
  Chinese rules as a fallback. An initial command such as
  `kata-set-rules japanese` takes precedence over them.
- KataGo resigns when it has been hopelessly behind for several turns, like in
  GTP mode. Turn this off with `kata-set-param allowResignation false`, or
  adjust it as described below.

### Analyzing a whole game

Choose _Engines_ > _Analyze Whole Game_, or click the button at the top of the
winrate graph, to let KataGo evaluate every position of the current variation at
once. You can move around and edit the game in the meantime. Click the cross
next to the progress to stop, everything evaluated so far is kept.

This isn't available in GTP mode. The number of visits per move can be changed
in the engine settings. Playing and analyzing the current position take
precedence over it.

### Playing against a human-like opponent

If the server has loaded KataGo's
[human network](https://github.com/lightvector/KataGo/blob/master/docs/Analysis_Engine.md#human-sl-analysis-guide)
(`-human-model`), choose a strength between 20 kyu and 9 dan in the engine
settings and attach the engine again. It will then play, pass, and resign like a
human of this rank. Analysis is not affected and always uses the full strength.

The strength is stored as an initial command, e.g.
`kata-set-param humanSLProfile rank_5k`. By editing the command, you can choose
other profiles KataGo knows, such as `preaz_5k` for openings as played before
AlphaZero.

KataGo resigns when all of these conditions are met. Change them with initial
commands, e.g. `kata-set-param resignMinMovesPerBoardArea 0.7`:

| Parameter                    | Condition                                           | Human-like | Full strength |
| ---------------------------- | --------------------------------------------------- | ---------- | ------------- |
| `resignThreshold`            | Expected result, from -1 (certain loss) to 0 (even) | -0.99      | -0.9          |
| `resignConsecTurns`          | Number of its own turns in a row below that         | 20         | 3             |
| `resignMinScoreDifference`   | Points behind                                       | 40         | 0             |
| `resignMinMovesPerBoardArea` | Moves played per point of the board, from 0 to 1    | 0.55       | 0             |

A threshold of -0.99 is a winrate of 0.5%, and -0.9 one of 5%. On a 19x19 board,
0.55 moves per point means that KataGo resigns at move 199 at the earliest.

In GTP mode, KataGo needs a config like `gtp_human5k_example.cfg` instead.
There, the profile alone has no effect.

`ws://` connections are neither encrypted nor authenticated. Only use them in a
network you trust, such as a VPN.
