"""Merge per-month partial trees into the site's data files.

Sums the partial trees (from build_tree.py) position by position, so a
position reached by different move orders gets all its games counted
together. Only then is the real --min-games threshold applied. The result is
split into small shard files so the site only downloads what it needs.

Output (in --out-dir):
  meta.json          bands, months, game counts, shard count, build time
  names.json         position -> [ECO, opening name] (lichess-org/chess-openings)
  shards/NNN.json    position -> {move SAN: [7 bands x (white, draw, black)]}

The shard for a position is fnv1a32(position EPD) % shards. The site uses the
same hash (js/data.js), so both sides must stay in sync.

Usage:
  python merge_trees.py partial-*.json.gz --openings-dir openings --out-dir out/data
"""

import argparse
import csv
import glob
import gzip
import json
import os
import time

import chess


def fnv1a32(text):
    h = 0x811C9DC5
    for b in text.encode("ascii"):
        h ^= b
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h


def load(path):
    opener = gzip.open if path.endswith(".gz") else open
    with opener(path, "rt", encoding="utf-8") as f:
        return json.load(f)


def opening_names(folder):
    """Map position EPD -> [eco, name] from the lichess-org/chess-openings TSVs."""
    names = {}
    for tsv in sorted(glob.glob(os.path.join(folder, "*.tsv"))):
        with open(tsv, encoding="utf-8") as f:
            for row in csv.DictReader(f, delimiter="\t"):
                board = chess.Board()
                try:
                    for tok in row["pgn"].split():
                        if not tok[0].isdigit():
                            board.push_san(tok)
                except ValueError:
                    continue
                names[board.epd()] = [row["eco"], row["name"]]
    return names


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("partials", nargs="+")
    ap.add_argument("--min-games", type=int, default=20)
    ap.add_argument("--shards", type=int, default=256)
    ap.add_argument("--openings-dir", default=None)
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--label", default="", help="free text stored in meta.json (e.g. the source)")
    args = ap.parse_args()

    files = sorted({p for pat in args.partials for p in glob.glob(pat)})
    merged, months, kept, read = {}, [], 0, 0
    bands = None
    for path in files:
        part = load(path)
        bands = part["bands"]
        meta = part["meta"]
        if "lichess_db_standard" in meta["source"]:
            months.append(meta["source"].rsplit("_", 1)[-1].replace(".pgn.zst", ""))
        kept += meta["games_kept"]
        read += meta["games_read"]
        for epd, moves in part["pos"].items():
            node = merged.setdefault(epd, {})
            for san, c in moves.items():
                acc = node.get(san)
                node[san] = c if acc is None else [a + b for a, b in zip(acc, c)]
        print(f"merged {path}: {len(merged):,} positions so far", flush=True)
        del part

    shards = [dict() for _ in range(args.shards)]
    n_pos = n_moves = 0
    for epd, moves in merged.items():
        keep = {san: c for san, c in moves.items() if sum(c) >= args.min_games}
        if keep:
            shards[fnv1a32(epd) % args.shards][epd] = keep
            n_pos += 1
            n_moves += len(keep)

    os.makedirs(os.path.join(args.out_dir, "shards"), exist_ok=True)
    for i, shard in enumerate(shards):
        with open(os.path.join(args.out_dir, "shards", f"{i:03d}.json"), "w", encoding="utf-8") as f:
            json.dump(shard, f, separators=(",", ":"))

    if args.openings_dir:
        with open(os.path.join(args.out_dir, "names.json"), "w", encoding="utf-8") as f:
            json.dump(opening_names(args.openings_dir), f, separators=(",", ":"))

    meta = {
        "v": 2,
        "bands": bands,
        "results": ["white", "draw", "black"],
        "months": sorted(set(months)),
        "parts": len(files),
        "games_read": read,
        "games_kept": kept,
        "positions": n_pos,
        "moves": n_moves,
        "min_games": args.min_games,
        "shards": args.shards,
        "speeds": "blitz+rapid+classical",
        "built": time.strftime("%Y-%m-%d", time.gmtime()),
        "label": args.label,
    }
    with open(os.path.join(args.out_dir, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=1)
    print(f"done: {kept:,} games from {len(files)} month(s); {n_pos:,} positions, {n_moves:,} moves")


if __name__ == "__main__":
    main()
