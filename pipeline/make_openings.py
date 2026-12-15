"""Build site/openings.json, the list behind the opening search box.

Reads the lichess-org/chess-openings TSVs (CC0) and keeps the openings whose
final position appears in the built data (as a position or as a move from
one), so search never leads straight to "out of book".

Each entry: [eco, name, "e4 e5 Nf3 ...", games] where games is the number of
games (all bands) that reached the opening's final position, used to rank
search results.

Usage:
  python make_openings.py --openings-dir openings --data-dir site/data --out site/openings.json
"""

import argparse
import csv
import glob
import json
import os

import chess


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--openings-dir", required=True)
    ap.add_argument("--data-dir", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    # Games reaching each position = sum of games through the moves into it.
    reached = {}
    for f in glob.glob(os.path.join(args.data_dir, "shards", "*.json")):
        with open(f, encoding="utf-8") as fh:
            for epd, moves in json.load(fh).items():
                board = chess.Board(epd + " 0 1")
                for san, c in moves.items():
                    child = board.copy(stack=False)
                    child.push_san(san)
                    key = child.epd()
                    reached[key] = reached.get(key, 0) + sum(c)

    out = []
    for tsv in sorted(glob.glob(os.path.join(args.openings_dir, "*.tsv"))):
        with open(tsv, encoding="utf-8") as fh:
            for row in csv.DictReader(fh, delimiter="\t"):
                board = chess.Board()
                sans = []
                try:
                    for tok in row["pgn"].split():
                        if not tok[0].isdigit():
                            board.push_san(tok)
                            sans.append(tok)
                except ValueError:
                    continue
                games = reached.get(board.epd(), 0)
                if games:
                    out.append([row["eco"], row["name"], " ".join(sans), games])

    out.sort(key=lambda r: -r[3])
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, separators=(",", ":"), ensure_ascii=False)
    print(f"{len(out):,} openings written to {args.out}")


if __name__ == "__main__":
    main()
