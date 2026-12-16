"""League-agnostic Sleeper season recap pipeline.
Usage: python3 recap.py --username roohanp --season 2026 [--league NAME|ID] --cache DIR --out recap.json
Data: Sleeper public API (api.sleeper.app league data, api.sleeper.com projections/stats).
Preseason projection (--method adp, default) = points that the player's positional ADP rank was worth
this season (e.g. ADP WR19 -> the WR19 season total), spread over his team's games. Players with no ADP
(most K/DEF) and --method sleeper_wk1 use Sleeper's Week 1 per-game projection x team games.
"""
import json, os, sys, argparse, urllib.request
from collections import defaultdict

APP = "https://api.sleeper.app/v1"
COM = "https://api.sleeper.com"
POS_Q = "season_type=regular&position[]=QB&position[]=RB&position[]=WR&position[]=TE&position[]=K&position[]=DEF"

class Src:
    def __init__(self, cache): self.cache = cache; os.makedirs(cache, exist_ok=True)
    def get(self, url, key):
        p = os.path.join(self.cache, key + ".json")
        if os.path.exists(p): return json.load(open(p))
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (fantasy-recap)"})
        with urllib.request.urlopen(req, timeout=60) as r: data = json.load(r)
        json.dump(data, open(p, "w")); return data

def score(stats, sc):
    """Apply league scoring settings to a stat line."""
    return sum(v * sc.get(k, 0) for k, v in stats.items() if isinstance(v, (int, float)))

def build(src, league_id, method="adp", external=None):
    lg = src.get(f"{APP}/league/{league_id}", f"league_{league_id}")
    season = lg["season"]; sc = lg["scoring_settings"]
    last_reg = (lg["settings"].get("playoff_week_start") or 15) - 1
    users = {u["user_id"]: u for u in src.get(f"{APP}/league/{league_id}/users", f"users_{league_id}")}
    rosters = src.get(f"{APP}/league/{league_id}/rosters", f"rosters_{league_id}")
    draft_id = lg["draft_id"]
    draft = src.get(f"{APP}/draft/{draft_id}", f"draft_{draft_id}")
    picks = src.get(f"{APP}/draft/{draft_id}/picks", f"picks_{draft_id}")
    slots = lg["roster_positions"]
    weeks = range(1, last_reg + 1)
    proj = {w: {x["player_id"]: x for x in src.get(f"{COM}/projections/nfl/{season}/{w}?{POS_Q}", f"proj_{season}_w{w}")} for w in weeks}
    stats = {w: {x["player_id"]: x for x in src.get(f"{COM}/stats/nfl/{season}/{w}?{POS_Q}", f"stats_{season}_w{w}")} for w in weeks}
    season_proj = {x["player_id"]: x for x in src.get(f"{COM}/projections/nfl/{season}?{POS_Q}", f"proj_{season}_season")}
    def adp_of(pid):
        a = (season_proj.get(pid) or {}).get("stats", {}).get("adp_ppr")
        return None if a is None or a >= 999 else round(a, 1)
    matchups = {w: src.get(f"{APP}/league/{league_id}/matchups/{w}", f"m_{league_id}_w{w}") for w in weeks}
    txs = []
    for w in range(0, last_reg + 1):
        txs += [t for t in src.get(f"{APP}/league/{league_id}/transactions/{w}", f"tx_{league_id}_w{w}") if t["status"] == "complete"]
    txs.sort(key=lambda t: (t["leg"], t.get("status_updated") or t["created"]))

    # NFL team games per week (team has an opponent in that week's projections)
    team_games = defaultdict(set)
    meta = {}
    for w in weeks:
        for pid, x in proj[w].items():
            if x.get("opponent") and x.get("team"): team_games[x["team"]].add(w)
    for w in weeks:
        for d in (proj[w], stats[w]):
            for pid, x in d.items():
                pl = x.get("player") or {}
                meta[pid] = {"name": (f"{pl.get('first_name','')} {pl.get('last_name','')}").strip(),
                             "pos": pl.get("position"), "team": x.get("team") or pl.get("team")}

    def actual(pid, w):
        x = stats[w].get(pid); return score(x["stats"], sc) if x else 0.0
    def wk_proj(pid, w):
        x = proj[w].get(pid); return score(x["stats"], sc) if x else 0.0
    # positional points curve from this season (pts scored by the Nth player at each position)
    _tot = defaultdict(float); _pos = {}
    for w in weeks:
        for q, x in stats[w].items():
            _tot[q] += score(x["stats"], sc); _pos[q] = (x.get("player") or {}).get("position")
    curve = defaultdict(list)
    for q in sorted(_tot, key=lambda q: -_tot[q]): curve[_pos[q]].append(_tot[q])
    _adp_rank, _c = {}, defaultdict(int)
    for a, q in sorted((adp_of(q), q) for q in season_proj if adp_of(q)):
        ps_ = (season_proj[q].get("player") or {}).get("position"); _c[ps_] += 1; _adp_rank[q] = (ps_, _c[ps_])
    # external preseason projections (e.g. a draft-season dataset): {"source", "rows": [{name, pos, season_pts, games_basis}]}
    import re as _re
    def _norm(n):
        n = _re.sub(r"[^a-z ]", "", (n or "").lower().replace("-", " "))
        alias = {"ken": "kenneth", "kenny": "kenneth", "cam": "cameron", "josh": "joshua", "mike": "michael", "chris": "christopher", "matt": "matthew", "dj": "dj", "gabe": "gabriel"}
        w = [x for x in n.split() if x not in ("jr", "sr", "ii", "iii", "iv", "v")]
        if w: w[0] = alias.get(w[0], w[0])
        return " ".join(w)
    ext = {}
    if external:
        for r in external["rows"]:
            ext.setdefault((_norm(r["name"]), r["pos"]), []).append(r)
            ext.setdefault((_norm(r["name"]), "*"), []).append(r)
    def ext_season(pid):
        m = meta.get(pid) or {}
        hits = ext.get((_norm(m.get("name")), m.get("pos"))) or ext.get((_norm(m.get("name")), "*"))
        if not hits: return None
        best = max(hits, key=lambda r: r["season_pts"])
        return best["season_pts"] / best.get("games_basis", 17)
    def team_of(pid):
        return (meta.get(pid) or {}).get("team")
    def pre_rate(pid):
        """Per-game preseason projection. method 'adp': points the player's positional ADP rank
        is worth (the Nth-best season at that position this year) spread over his team's games.
        Falls back to Sleeper's Week 1 projection when the player has no ADP (most K/DEF)."""
        if method == "external":
            r = ext_season(pid)
            if r is not None: return r
            return week1_rate(pid)
        if method == "adp" and pid in _adp_rank:
            ps_, n = _adp_rank[pid]; c = curve.get(ps_, [])
            g = len(team_games.get(team_of(pid), set())) or len(weeks)
            return (c[n - 1] if n <= len(c) else (c[-1] if c else 0.0)) / g
        return week1_rate(pid)
    def week1_rate(pid):
        # first regular-season week the player's team played, projection made pre-kickoff
        for w in weeks:
            x = proj[w].get(pid)
            if x and x.get("opponent"): return score(x["stats"], sc)
        return 0.0

    owner = {r["roster_id"]: users.get(r["owner_id"], {}) for r in rosters}
    rid_by_slot = {int(s): r for r, s in []}  # placeholder
    slot_to_roster = {v: k for k, v in (draft.get("slot_to_roster_id") or {}).items()}

    players_out = []
    drafted_by = {}
    for p in picks:
        pid = p["player_id"]; rid = p["roster_id"]
        m = meta.get(pid, {"name": f"{p['metadata'].get('first_name','')} {p['metadata'].get('last_name','')}".strip(), "pos": p["metadata"].get("position"), "team": p["metadata"].get("team")})
        team = m.get("team") or p["metadata"].get("team")
        games = len(team_games.get(team, set())) if team else 0
        rate = pre_rate(pid)
        pre = rate * games
        act = sum(actual(pid, w) for w in weeks)
        drafted_by[pid] = rid
        players_out.append({"player_id": pid, "name": m["name"], "pos": m.get("pos") or p["metadata"].get("position"),
            "nfl": team, "roster_id": rid, "round": p["round"], "pick": p["pick_no"],
            "slot": f"{p['round']}.{p['draft_slot']}", "proj_rate": round(rate, 2), "games": games,
            "proj": round(pre, 1), "actual": round(act, 1), "diff": round(act - pre, 1),
            "proj_sleeper_wk1": round(week1_rate(pid) * games, 1), "proj_method": ("external" if (method == "external" and ext_season(pid) is not None) else "adp" if (method == "adp" and pid in _adp_rank) else "sleeper_wk1"),
            "adp": adp_of(pid), "pick_vs_adp": (round(adp_of(pid) - p["pick_no"], 1) if adp_of(pid) else None)})

    # origin of each player on each roster by week
    origin_events = defaultdict(list)  # (rid,pid) -> [(leg, type)]
    for t in txs:
        for pid, rid in (t.get("adds") or {}).items():
            origin_events[(rid, pid)].append((t["leg"], t["type"]))
    def origin(rid, pid, w):
        ev = [ty for leg, ty in origin_events.get((rid, pid), []) if leg <= w]
        if ev: return "trade" if ev[-1] == "trade" else "waiver"
        return "draft" if drafted_by.get(pid) == rid else "waiver"

    # projected optimal lineup from drafted roster each week
    def best_lineup(cands):
        cands = sorted(cands, key=lambda c: -c[1]); used = set(); tot = 0.0
        order = [s for s in slots if s not in ("BN", "IR", "TAXI")]
        flexmap = {"FLEX": {"RB", "WR", "TE"}, "WRRB_FLEX": {"RB", "WR"}, "REC_FLEX": {"WR", "TE"}, "SUPER_FLEX": {"QB", "RB", "WR", "TE"}}
        order.sort(key=lambda s: s in flexmap)  # fixed slots first
        for s in order:
            ok = flexmap.get(s, {s})
            for pid, v, pos in cands:
                if pid not in used and pos in ok: used.add(pid); tot += v; break
        return tot

    teams = {}
    for r in rosters:
        rid = r["roster_id"]; u = owner[rid]
        teams[rid] = {"roster_id": rid, "user": u.get("display_name", f"Team {rid}"),
            "team_name": (u.get("metadata") or {}).get("team_name") or u.get("display_name"),
            "wins": 0, "losses": 0, "ties": 0, "pf": 0.0, "pa": 0.0, "proj_pf": 0.0,
            "waiver_pts": 0.0, "trade_pts": 0.0, "draft_pts": 0.0, "waiver_swung_wins": 0, "waiver_weeks": [], "waiver_players": defaultdict(float)}
    for t in teams.values():
        mine = [p for p in players_out if p["roster_id"] == t["roster_id"]]
        for w in weeks:
            c = [(p["player_id"], p["proj_rate"] if w in team_games.get(p["nfl"], ()) else 0.0, p["pos"]) for p in mine]
            t["proj_pf"] += best_lineup(c)
    started = defaultdict(float)
    for w in weeks:
        by_m = defaultdict(list)
        for m in matchups[w]: by_m[m["matchup_id"]].append(m)
        for mid, pair in by_m.items():
            if mid is None or len(pair) != 2: continue
            for me, opp in (pair, pair[::-1]):
                t = teams[me["roster_id"]]
                t["pf"] += me["points"]; t["pa"] += opp["points"]
                win = me["points"] > opp["points"]; tie = me["points"] == opp["points"]
                t["wins"] += win; t["losses"] += (not win and not tie); t["ties"] += tie
                wp = 0.0
                for pid, pts in zip(me["starters"], me["starters_points"]):
                    if pid in (None, "0"): continue
                    o = origin(me["roster_id"], pid, w)
                    t[o + "_pts"] += pts
                    started[(me["roster_id"], pid)] += pts
                    if o == "waiver": wp += pts; t["waiver_players"][pid] += pts
                margin = me["points"] - opp["points"]
                if win and wp > margin: t["waiver_swung_wins"] += 1
                t["waiver_weeks"].append(round(wp, 2))
    tl = list(teams.values())
    for t in tl:
        for k in ("pf", "pa", "proj_pf", "waiver_pts", "trade_pts", "draft_pts"): t[k] = round(t[k], 1)
        wp = sorted(t["waiver_players"].items(), key=lambda kv: -kv[1])
        t["top_waiver"] = [{"name": meta.get(pid, {}).get("name", pid), "pos": meta.get(pid, {}).get("pos"), "pts": round(v, 1)} for pid, v in wp[:3]]
        del t["waiver_players"]
    for i, t in enumerate(sorted(tl, key=lambda t: -t["proj_pf"]), 1): t["proj_rank"] = i
    for i, t in enumerate(sorted(tl, key=lambda t: (-t["wins"], -t["pf"])), 1): t["final_rank"] = i
    for i, t in enumerate(sorted(tl, key=lambda t: -t["pf"]), 1): t["pf_rank"] = i
    for t in tl: t["rank_change"] = t["proj_rank"] - t["final_rank"]
    slot_of = {int(v): int(k) for k, v in (draft.get("slot_to_roster_id") or {}).items()}
    for t in tl: t["draft_slot"] = slot_of.get(t["roster_id"])
    # finishing rank (overall and by position) on actual regular-season points
    season_tot = defaultdict(float); season_pos = {}
    for w in weeks:
        for pid, x in stats[w].items():
            season_tot[pid] += score(x["stats"], sc); season_pos[pid] = (x.get("player") or {}).get("position")
    finish, pos_finish, pc = {}, {}, defaultdict(int)
    for i, pid in enumerate(sorted(season_tot, key=lambda q: -season_tot[q]), 1):
        pc[season_pos[pid]] += 1; finish[pid] = i; pos_finish[pid] = f"{season_pos[pid]}{pc[season_pos[pid]]}"
    adp_pos, apc = {}, defaultdict(int)
    for a, pid in sorted((adp_of(q), q) for q in season_proj if adp_of(q)):
        ps_ = (season_proj[pid].get("player") or {}).get("position"); apc[ps_] += 1; adp_pos[pid] = (f"{ps_}{apc[ps_]}", apc[ps_])
    def adp_fields(pid):
        a = adp_pos.get(pid); f = pos_finish.get(pid)
        fn = int("".join(ch for ch in f if ch.isdigit())) if f else None
        return {"finish": finish.get(pid), "pos_finish": f, "adp_pos": a[0] if a else None,
                "adp_gain": (a[1] - fn) if (a and fn) else None}
    for p in players_out: p.update(adp_fields(p["player_id"]))
    dc = defaultdict(int)
    for p in sorted(players_out, key=lambda q: q["pick"]):
        dc[p["pos"]] += 1; p["draft_pos"] = f"{p['pos']}{dc[p['pos']]}"
        f = p.get("pos_finish"); fn = int("".join(ch for ch in f if ch.isdigit())) if f else None
        p["steal_gain"] = (dc[p["pos"]] - fn) if fn else None
    # rosters as they stand now vs as drafted
    final_wk = last_reg
    roster_rows = []
    current = {r["roster_id"]: set((r.get("players") or [])) for r in rosters}
    where_now = {pid: rid for rid, ps in current.items() for pid in ps}
    def season_row(pid):
        x = [proj[w].get(pid) for w in weeks]
        rate = pre_rate(pid); m = meta.get(pid, {})
        g = len(team_games.get(m.get("team"), set()))
        return rate, rate * g, sum(actual(pid, w) for w in weeks)
    for r in rosters:
        rid = r["roster_id"]; reserve = set(r.get("reserve") or [])
        drafted = [p["player_id"] for p in players_out if p["roster_id"] == rid]
        for pid in sorted(current[rid] | set(drafted), key=lambda x: (x not in drafted, x)):
            m = meta.get(pid, {}); rate, pj, act = season_row(pid)
            if pid in current[rid]:
                how = {"draft": "Drafted", "waiver": "Waiver/FA", "trade": "Trade"}[origin(rid, pid, 99)]
                status = "On IR" if pid in reserve else "On roster"
            else:
                how = "Drafted"; other = where_now.get(pid)
                status = f"Now on {teams[other]['user']}" if other else "Released"
            roster_rows.append({"key": f"{rid}-{pid}", "manager": teams[rid]["user"], "player_id": pid,
                "player": m.get("name", pid), "pos": m.get("pos"), "nfl": m.get("team"), "how": how, "status": status,
                "proj": round(pj, 1), "actual": round(act, 1), "diff": round(act - pj, 1), "started_pts": round(started.get((rid, pid), 0.0), 1), "adp": adp_of(pid),
                **adp_fields(pid)})
    for t in tl:
        mine = [x for x in roster_rows if x["manager"] == t["user"]]
        t["drafted_kept"] = sum(1 for x in mine if x["how"] == "Drafted" and x["status"] in ("On roster", "On IR"))
        t["roster_size"] = sum(1 for x in mine if x["status"] in ("On roster", "On IR"))
    # journeymen: players added/dropped repeatedly across the league
    path = defaultdict(list); adds = defaultdict(int); drops = defaultdict(int)
    for pid, rid in drafted_by.items(): path[pid].append(rid)
    for t in txs:
        for pid, rid in (t.get("drops") or {}).items(): drops[pid] += 1
        for pid, rid in (t.get("adds") or {}).items():
            adds[pid] += 1
            if not path[pid] or path[pid][-1] != rid: path[pid].append(rid)
    journey = []
    for pid in set(adds) | set(drops):
        teams_seen = len(set(path[pid]))
        if adds[pid] + drops[pid] >= 4 and teams_seen >= 3:
            m = meta.get(pid, {}); rate, pj, act = season_row(pid)
            journey.append({"player_id": pid, "player": m.get("name", pid), "pos": m.get("pos"), "nfl": m.get("team"),
                "adds": adds[pid], "drops": drops[pid], "teams": teams_seen,
                "path": " > ".join(teams[r]["user"] for r in path[pid]),
                "now": teams[where_now[pid]]["user"] if pid in where_now else "Free agent",
                "proj": round(pj, 1), "actual": round(act, 1), "diff": round(act - pj, 1),
                "started_pts": round(sum(v for (r, q), v in started.items() if q == pid), 1)})
    journey.sort(key=lambda j: (-(j["adds"] + j["drops"]), -j["started_pts"]))
    jids = {j["player_id"] for j in journey}
    for x in roster_rows: x["journeyman"] = x["player_id"] in jids
    return {"journeymen": journey, "roster": roster_rows, "league": {"id": league_id, "name": lg["name"], "season": season, "teams": len(tl),
                       "reg_weeks": last_reg, "scoring": "PPR" if sc.get("rec") == 1 else ("Half PPR" if sc.get("rec") == 0.5 else "Standard")},
            "teams": sorted(tl, key=lambda t: t["final_rank"]), "players": players_out}

def _j(url):
    return json.load(urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (fantasy-recap)"}), timeout=60))

def find_league(username, season, name=None):
    u = _j(f"{APP}/user/{username}")
    lgs = _j(f"{APP}/user/{u['user_id']}/leagues/nfl/{season}")
    if name: lgs = [l for l in lgs if l["league_id"] == name or l["name"].lower() == name.lower()]
    return lgs

if __name__ == "__main__":
    ap = argparse.ArgumentParser(); ap.add_argument("--league"); ap.add_argument("--username"); ap.add_argument("--season", default="2026")
    ap.add_argument("--method", default="adp", choices=["adp", "sleeper_wk1", "external"])
    ap.add_argument("--external", help="JSON file of draft-season projections for --method external")
    ap.add_argument("--cache", default="cache"); ap.add_argument("--out", default="recap.json"); a = ap.parse_args()
    lid = a.league
    if a.username:
        lgs = find_league(a.username, a.season, a.league); lid = lgs[0]["league_id"]
    out = build(Src(a.cache), lid, a.method, json.load(open(a.external)) if a.external else None)
    if a.username: out["league"]["highlight_user"] = a.username
    json.dump(out, open(a.out, "w"), indent=1); print("wrote", a.out)
