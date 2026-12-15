# Chess opening trainer (working title)

A website for learning chess openings by rating. You explore real move
frequencies and results for your rating range, build a repertoire, drill it
with spaced repetition, and practise the essential endgames.

**Status:** early development (phase 0 done, phase 1 in progress).

## How it works

- **Data:** games from the [Lichess open database](https://database.lichess.org/) (CC0). They're
  streamed in the cloud by `pipeline/build_tree.py`, which keeps rated blitz,
  rapid and classical games, sorts them into 7 rating bands (<1000 … 2000+),
  counts White/draw/Black results per move, prunes rare lines and merges
  transpositions.
- **Cloud build:** `.github/workflows/build-data.yml` (run from the Actions tab).
- **Site:** static files in `site/`. The board is [chessground](https://github.com/lichess-org/chessground)
  (GPL-3.0) and the move rules are [chess.js](https://github.com/jhlywa/chess.js) (BSD-2).

## Licence

GPL-3.0 (see `LICENSE`), as required by chessground and Stockfish.
