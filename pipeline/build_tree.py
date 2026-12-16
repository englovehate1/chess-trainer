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

Masters mode (--masters): reads the Lichess broadcast dumps (over-the-board
games, CC BY-SA 4.0), keeps standard games where both players are rated at
least --min-elo, ignores the time control, and drops duplicate relays.

Chunks: --skip-games N skips the first N games of the stream cheaply, so one
month can be split over several parallel jobs.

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
from array import array

import chess
import zstandard

# Rating bands: lower edges. Band i covers [EDGES[i], EDGES[i+1]).
BAND_EDGES = [0, 1000, 1200, 1400, 1600, 1800, 2000]
BAND_LABELS = ["<1000", "1000-1200", "1200-1400", "1400-1600", "1600-1800", "1800-2000", "2000+"]
NB = len(BAND_EDGES)
RESULTS = {"1-0": 0, "1/2-1/2": 1, "0-1": 2}

# Deeper counting inside the curated openings (SAN prefix -> max ply).
DEEP_ROOTS = {
    # Curated openings (site/curated). Broad roots get less extra depth than
    # narrow ones, so the path cap isn't spent on rare side lines.
    "e4 e5 Nf3 Nc6 Bc4": 28,                   # Italian
    "e4 e5 Nf3 Nc6 Bb5": 34,                   # Ruy Lopez
    "e4 e5 Nf3 Nc6 d4": 24,                    # Scotch
    "e4 e5 Nc3": 22,                           # Vienna
    "e4 e5 f4": 22,                            # King's Gambit
    "d4 d5 c4": 22,                            # Queen's Gambit / QGD / Slav
    "d4 d5 Bf4": 22,                           # London
    "d4 Nf6 Bf4": 22,                          # London vs ...Nf6
    "e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6": 30,  # Najdorf
    "e4 c6": 24,                               # Caro-Kann
    "e4 e6": 28,                               # French
    "e4 d5": 22,                               # Scandinavian
    "e4 d6 d4 Nf6 Nc3 g6": 24,                 # Pirc
    "d4 Nf6 c4 g6 Nc3 Bg7 e4 d6": 26,          # King's Indian
    # Other common move orders into the same openings (roots match move
    # order, so a transposition would otherwise stop at the default depth).
    "d4 Nf6 c4 e6 Nc3 d5": 22,                 # QGD via 1...Nf6
    "d4 Nf6 c4 e6 Nf3 d5": 22,                 # QGD via 1...Nf6 3.Nf3
    "d4 Nf6 c4 g6 Nf3 Bg7 Nc3 O-O e4 d6": 26,  # King's Indian via 3.Nf3
    "d4 Nf6 Nf3 d5 Bf4": 22,                   # London via 2.Nf3
    "d4 d5 Nf3 Nf6 Bf4": 22,                   # London via 2.Nf3
    "e4 g6 d4 Bg7 Nc3 d6": 24,                 # Pirc via 1...g6
    "e4 c5 Nf3 d6 Nc3": 20,                    # Najdorf via 3.Nc3 orders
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


def skip_games(stream, n):
    """Consume the first n games quickly (count [Event lines, no parsing)."""
    seen = 0
    for line in stream:
        if line.startswith("[Event "):
            seen += 1
            if seen > n:
                return
    return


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
    ap.add_argument("--source", required=True, nargs="+", help="one or more URLs or paths")
    ap.add_argument("--skip-games", type=int, default=0, help="skip this many games first (chunked builds)")
    ap.add_argument("--masters", action="store_true", help="broadcast games: rating filter, no time-control filter")
    ap.add_argument("--min-elo", type=int, default=2200, help="masters mode: both players at least this rating")
    ap.add_argument("--max-games", type=int, default=200_000, help="games read from the stream (before filtering)")
    ap.add_argument("--max-ply", type=int, default=16, help="depth for the whole tree")
    ap.add_argument("--min-games", type=int, default=20, help="drop moves seen fewer times than this (all bands)")
    ap.add_argument("--max-paths", type=int, default=18_000_000,
                    help="prune rare lines only when this many move sequences are held (memory cap)")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    deep = {tuple(k.split()): v for k, v in DEEP_ROOTS.items()}
    deepest = max([args.max_ply, *deep.values()])
    W = NB * 3
    slot = {}               # "e4 e5 Nf3" -> slot number
    data = array("I")       # W counts per slot (band x result)
    tot = array("I")        # total games per slot, for fast pruning
    read = kept = 0
    t0 = time.time()

    def prune():
        nonlocal slot, data, tot
        before = len(slot)
        for floor in (1, 2, 3, 5, 8):
            keep = {p: i for p, i in slot.items() if tot[i] > floor or p.count(" ") < 3}
            if len(keep) < 0.6 * args.max_paths:
                break
        new_data, new_tot, new_slot = array("I"), array("I"), {}
        for p, i in keep.items():
            new_slot[p] = len(new_tot)
            new_tot.append(tot[i])
            new_data.extend(data[i * W:(i + 1) * W])
        slot, data, tot = new_slot, new_data, new_tot
        print(f"pruned at {read:,} read: {before:,}->{len(slot):,} paths (dropped <= {floor})", flush=True)

    zeros = array("I", [0] * W)
    seen_games = set()

    def all_games():
        for src in args.source:
            stream = open_stream(src)
            if args.skip_games:
                t = time.time()
                skip_games(stream, args.skip_games)
                print(f"skipped {args.skip_games:,} games in {time.time()-t:.0f}s", flush=True)
            yield from games(stream)
            print(f"finished {src}", flush=True)

    for headers, movetext in all_games():
        read += 1
        if read > args.max_games:
            break
        res = RESULTS.get(headers.get("Result"))
        try:
            we, be = int(headers["WhiteElo"]), int(headers["BlackElo"])
        except (KeyError, ValueError):
            continue
        if res is None:
            continue
        if args.masters:
            if min(we, be) < args.min_elo or headers.get("FEN") or headers.get("Variant", "Standard") != "Standard":
                continue
        elif not speed_ok(headers.get("TimeControl", "-")):
            continue
        moves = san_moves(movetext, deepest)
        if args.masters:
            # The same game is often relayed by more than one broadcast.
            key = (headers.get("White"), headers.get("Black"), headers.get("Date"), " ".join(moves[:40]))
            if key in seen_games:
                continue
            seen_games.add(key)
            if len(moves) < 8:  # forfeits and unfinished relays
                continue
        kept += 1
        idx = band_of(we, be) * 3 + res
        limit = args.max_ply
        if not args.masters:
            for root, ply in deep.items():
                if tuple(moves[: len(root)]) == root:
                    limit = max(limit, ply)
        path = ""
        for k, mv in enumerate(moves[:limit]):
            path = mv if k == 0 else path + " " + mv
            i = slot.get(path)
            if i is None:
                i = slot[path] = len(tot)
                tot.append(0)
                data.extend(zeros)
            data[i * W + idx] += 1
            tot[i] += 1

        # Prune only when memory is full. Pruning on a fixed timer kept
        # deleting rare-but-real deep lines before they could build up.
        if len(slot) > args.max_paths:
            prune()
        if read % 1_000_000 == 0:
            print(f"{read:,} read, {kept:,} kept, {len(slot):,} paths, {time.time()-t0:.0f}s", flush=True)

    # Keep lines seen at least --min-games times.
    kept_paths = sorted(p for p, i in slot.items() if tot[i] >= args.min_games)

    # Merge transpositions: position (EPD) -> {san: counts}. Sorted order puts
    # each path's descendants right after it, so a stack of boards is enough.
    positions = {}
    stack = [("", chess.Board())]
    for path in kept_paths:
        while stack[-1][0] and not path.startswith(stack[-1][0] + " "):
            stack.pop()
        parent, _, san = path.rpartition(" ")
        if stack[-1][0] != parent:  # parent pruned (rare): rebuild it
            board = chess.Board()
            try:
                for m in parent.split():
                    board.push_san(m)
            except ValueError:
                continue
        else:
            board = stack[-1][1]
        child = board.copy(stack=False)
        try:
            child.push_san(san)
        except ValueError:
            continue
        stack.append((path, child))
        i = slot[path]
        c = list(data[i * W:(i + 1) * W])
        node = positions.setdefault(board.epd(), {})
        acc = node.get(san)
        node[san] = c if acc is None else [a + b for a, b in zip(acc, c)]
    del slot, data, tot

    out = {
        "v": 1,
        "bands": BAND_LABELS,
        "results": ["white", "draw", "black"],
        "meta": {
            "source": args.source[0] if len(args.source) == 1 else f"{len(args.source)} files",
            "skip_games": args.skip_games,
            "masters": args.masters,
            "games_read": read - 1 if read > args.max_games else read,
            "games_kept": kept,
            "max_ply": args.max_ply,
            "deep_roots": DEEP_ROOTS,
            "min_games": args.min_games,
            "speeds": "all (over the board)" if args.masters else "blitz+rapid+classical",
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
