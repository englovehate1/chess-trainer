"""Build an opening tree from a Lichess monthly game dump.

Streams the .pgn.zst file (from a URL or a local path) without saving it,
keeps blitz/rapid/classical games, groups them by rating band (mean rating
of the two players), and counts White win / draw / Black win results for
every move sequence up to a ply limit. Rare lines are pruned, transpositions
are merged by position, and the result is written as compact JSON.

In the cloud build each month is a separate job run with a low --min-games
(e.g. 2) and a .json.gz output; merge_trees.py then sums the months by
position and applies the real threshold, so transpositions are counted
together before anything is thrown away.

Usage (small local test):
  python build_tree.py --source https://database.lichess.org/standard/lichess_db_standard_rated_2026-11.pgn.zst \
      --max-games 200000 --max-ply 12 --min-games 20 --out ../site/data/tree-test.json
"""

import argparse
import gzip
import io
import json
import re
import sys
import time
import urllib.request

import chess
import zstandard

# Rating bands: lower edges. Band i covers [EDGES[i], EDGES[i+1]).
BAND_EDGES = [0, 1000, 1200, 1400, 1600, 1800, 2000]
BAND_LABELS = ["<1000", "1000-1200", "1200-1400", "1400-1600", "1600-1800", "1800-2000", "2000+"]
NB = len(BAND_EDGES)
RESULTS = {"1-0": 0, "1/2-1/2": 1, "0-1": 2}

# Deeper counting inside the curated openings (SAN prefix -> max ply).
DEEP_ROOTS = {
    "e4 e5 Nf3 Nc6 Bc4": 24,                   # Italian
    "e4 e5 Nf3 Nc6 Bb5": 24,                   # Ruy Lopez
    "e4 c6": 22,                               # Caro-Kann
    "e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6": 26,  # Najdorf
}

COMMENT_RE = re.compile(r"\{[^}]*\}")
MOVENUM_RE = re.compile(r"\d+\.(\.\.)?")
SUFFIX_RE = re.compile(r"[!?]+$")


def band_of(white_elo, black_elo):
    mean = (white_elo + black_elo) / 2
    b = 0
    for i, edge in enumerate(BAND_EDGES):
        if mean >= edge:
            b = i
    return b


def speed_ok(tc):
    """Lichess speed from estimated duration: keep blitz (>=180s) and slower."""
    if tc == "-" or "+" not in tc:
        return False
    base, inc = tc.split("+")
    return int(base) + 40 * int(inc) >= 180


def san_moves(movetext, limit):
    text = COMMENT_RE.sub(" ", movetext)
    text = MOVENUM_RE.sub(" ", text)
    out = []
    for tok in text.split():
        if tok in RESULTS or tok == "*" or tok.startswith("$"):
            continue
        out.append(SUFFIX_RE.sub("", tok))
        if len(out) >= limit:
            break
    return out


def open_stream(source):
    if source.startswith("http"):
        req = urllib.request.Request(source, headers={"User-Agent": "opening-tree-builder"})
        raw = urllib.request.urlopen(req)
    else:
        raw = open(source, "rb")
    reader = zstandard.ZstdDecompressor().stream_reader(raw)
    return io.TextIOWrapper(reader, encoding="utf-8", errors="replace")


def games(stream):
    """Yield (headers, movetext) pairs with a minimal line-based PGN parser."""
    headers, moves = {}, []
    for line in stream:
        line = line.strip()
        if not line:
            if moves:
                yield headers, " ".join(moves)
                headers, moves = {}, []
            continue
        if line.startswith("["):
            if moves:  # header of next game without blank line
                yield headers, " ".join(moves)
                headers, moves = {}, []
            sp = line.find(" ")
            headers[line[1:sp]] = line[sp + 2:-2]
        else:
            moves.append(line)
    if moves:
        yield headers, " ".join(moves)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", required=True)
    ap.add_argument("--max-games", type=int, default=200_000, help="games read from the stream (before filtering)")
    ap.add_argument("--max-ply", type=int, default=16, help="depth for the whole tree")
    ap.add_argument("--min-games", type=int, default=20, help="drop moves seen fewer times than this (all bands)")
    ap.add_argument("--prune-every", type=int, default=500_000)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    deep = {tuple(k.split()): v for k, v in DEEP_ROOTS.items()}
    deepest = max([args.max_ply, *deep.values()])
    counts = {}  # "e4 e5 Nf3" -> [NB*3 ints]
    read = kept = 0
    t0 = time.time()

    for headers, movetext in games(open_stream(args.source)):
        read += 1
        if read > args.max_games:
            break
        res = RESULTS.get(headers.get("Result"))
        try:
            we, be = int(headers["WhiteElo"]), int(headers["BlackElo"])
        except (KeyError, ValueError):
            continue
        if res is None or not speed_ok(headers.get("TimeControl", "-")):
            continue
        kept += 1
        idx = band_of(we, be) * 3 + res
        moves = san_moves(movetext, deepest)
        limit = args.max_ply
        for root, ply in deep.items():
            if tuple(moves[: len(root)]) == root:
                limit = max(limit, ply)
        path = ""
        for k, mv in enumerate(moves[:limit]):
            path = mv if k == 0 else path + " " + mv
            c = counts.get(path)
            if c is None:
                c = counts[path] = [0] * (NB * 3)
            c[idx] += 1

        if read % args.prune_every == 0:
            # Keep memory bounded: drop deep one-off lines (they can't reach --min-games).
            before = len(counts)
            for p in [p for p, c in counts.items() if sum(c) == 1 and p.count(" ") >= 5]:
                del counts[p]
            print(f"{read:,} read, {kept:,} kept, {before:,}->{len(counts):,} paths, {time.time()-t0:.0f}s", flush=True)

    # Prune rare lines.
    kept_paths = {p: c for p, c in counts.items() if sum(c) >= args.min_games}
    del counts

    # Merge transpositions: position (EPD) -> {san: counts}.
    positions = {}
    boards = {"": chess.Board()}
    for path in sorted(kept_paths, key=lambda p: p.count(" ")):
        parent, _, san = path.rpartition(" ")
        board = boards.get(parent)
        if board is None:  # parent pruned (rare); rebuild from scratch
            board = chess.Board()
            ok = True
            for m in parent.split():
                try:
                    board.push_san(m)
                except ValueError:
                    ok = False
                    break
            if not ok:
                continue
        key = board.epd()
        child = board.copy(stack=False)
        try:
            child.push_san(san)
        except ValueError:
            continue
        boards[path] = child
        node = positions.setdefault(key, {})
        acc = node.get(san)
        c = kept_paths[path]
        node[san] = c[:] if acc is None else [a + b for a, b in zip(acc, c)]

    out = {
        "v": 1,
        "bands": BAND_LABELS,
        "results": ["white", "draw", "black"],
        "meta": {
            "source": args.source,
            "games_read": read - 1 if read > args.max_games else read,
            "games_kept": kept,
            "max_ply": args.max_ply,
            "deep_roots": DEEP_ROOTS,
            "min_games": args.min_games,
            "speeds": "blitz+rapid+classical",
        },
        "pos": positions,
    }
    opener = gzip.open if args.out.endswith(".gz") else open
    with opener(args.out, "wt", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"))
    n_moves = sum(len(v) for v in positions.values())
    print(f"done: {kept:,} games kept of {read:,}; {len(positions):,} positions, {n_moves:,} moves; {time.time()-t0:.0f}s")


if __name__ == "__main__":
    sys.exit(main())
