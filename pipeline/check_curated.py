"""Check the curated opening notes against the rules and the game data.

For every root, note and trap line in site/curated/*.json:
  - every move must be legal (otherwise: ERROR)
  - prints how many games in the data reached the final position, overall
    and below 1600, so rare or made-up lines stand out (WARN under 20 games;
    traps are allowed to be rarer because they're often punished early)
  - for traps, prints the result split below 1600 at the move that springs
    the trap, as a sanity check that it really works at club level

Usage:
  python check_curated.py --data-dir path/to/data [files...]
"""

import argparse
import glob
import json
import os
import sys

import chess


def load_positions(data_dir):
    pos = {}
    for f in glob.glob(os.path.join(data_dir, "shards", "*.json")):
        with open(f, encoding="utf-8") as fh:
            pos.update(json.load(fh))
    return pos


def walk(line):
    board = chess.Board()
    steps = []  # (epd before move, san)
    for san in line.split():
        steps.append((board.epd(), san))
        board.push_san(san)  # raises ValueError if illegal
    return steps, board


def games_into(pos, steps, low_only=False):
    """Games that played the last move of the line (all bands or < 1600)."""
    if not steps:
        return None
    epd, san = steps[-1]
    c = pos.get(epd, {}).get(san)
    if c is None:
        return 0
    bands = range(0, 4) if low_only else range(7)
    return sum(c[b * 3] + c[b * 3 + 1] + c[b * 3 + 2] for b in bands)


def result_low(pos, epd, san):
    c = pos.get(epd, {}).get(san)
    if not c:
        return "no data"
    w = sum(c[b * 3] for b in range(4)); d = sum(c[b * 3 + 1] for b in range(4)); b_ = sum(c[b * 3 + 2] for b in range(4))
    n = w + d + b_
    return f"<1600: {n} games, W {100*w/n:.0f}% D {100*d/n:.0f}% B {100*b_/n:.0f}%" if n else "no games <1600"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data-dir", required=True)
    ap.add_argument("files", nargs="*")
    args = ap.parse_args()
    files = args.files or sorted(glob.glob(os.path.join(os.path.dirname(__file__), "..", "site", "curated", "*.json")))
    pos = load_positions(args.data_dir)
    errors = 0
    for path in files:
        if path.endswith("index.json"):
            continue
        op = json.load(open(path, encoding="utf-8"))
        print(f"\n=== {op['name']} ({os.path.basename(path)})")
        items = [("root", r, None) for r in op["roots"]]
        items += [("note", n["line"], None) for n in op["notes"]]
        items += [("trap", t["line"], t["name"]) for t in op.get("traps", [])]
        for kind, line, name in items:
            try:
                steps, board = walk(line)
            except ValueError as e:
                print(f"  ERROR {kind}: illegal move in '{line}': {e}")
                errors += 1
                continue
            n_all = games_into(pos, steps)
            n_low = games_into(pos, steps, low_only=True)
            flag = "WARN " if (n_all or 0) < 20 and kind != "trap" else "     "
            label = f"{kind} {name}" if name else kind
            print(f"  {flag}{label}: {n_all:>9,} games ({n_low:,} <1600)  ...{' '.join(line.split()[-4:])}")
            if kind == "trap":
                # Show how the trap plays out move by move (games and low-band results).
                for i in range(len(steps)):
                    epd, san = steps[i]
                    n = games_into(pos, steps[: i + 1])
                    if i >= len(steps) - 6:
                        print(f"        {i+1:>2}. {san:<7} {n:>8,} games   {result_low(pos, epd, san)}")
                if board.is_checkmate():
                    print("        (line ends in checkmate)")
    print(f"\n{errors} error(s)")
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
