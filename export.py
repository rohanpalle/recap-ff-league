"""Turn recap.json into the page's data files: players.json, teams.json, roster.json, journeymen.json."""
import json, sys, os
src, outdir, me = sys.argv[1], sys.argv[2], sys.argv[3]
code = open(os.path.join(os.path.dirname(__file__), "recap.py")).read()
d = json.load(open(src)); lg = d["league"]
meta = [{"label": "recap.py", "value": code, "type": "code", "lang": "python"},
        {"label": "Input", "value": f"Sleeper API, league {lg['id']}, weeks 1-{lg['reg_weeks']}"}]
users = {t["roster_id"]: t["user"] for t in d["teams"]}
jids = {j["player_id"] for j in d["journeymen"]}
players = [{"player_id": p["player_id"], "player": p["name"], "pos": p["pos"], "nfl": p["nfl"], "manager": users[p["roster_id"]],
            "pick": p["slot"], "overall": p["pick"], "proj": p["proj"], "proj_sleeper_wk1": p["proj_sleeper_wk1"],
            "proj_method": p["proj_method"], "actual": p["actual"], "diff": p["diff"], "games": p["games"],
            "proj_per_game": p["proj_rate"], "journeyman": p["player_id"] in jids, "adp": p["adp"], "pick_vs_adp": p["pick_vs_adp"],
            "finish": p["finish"], "pos_finish": p["pos_finish"], "adp_pos": p["adp_pos"], "adp_gain": p["adp_gain"],
            "draft_pos": p["draft_pos"], "steal_gain": p["steal_gain"]} for p in sorted(d["players"], key=lambda p: p["pick"])]
teams = [{"manager": t["user"], "draft_slot": t["draft_slot"], "wins": t["wins"], "losses": t["losses"],
          "record": f"{t['wins']}-{t['losses']}", "proj_pf": t["proj_pf"], "pf": t["pf"], "pf_diff": round(t["pf"] - t["proj_pf"], 1),
          "proj_rank": t["proj_rank"], "final_rank": t["final_rank"], "rank_change": t["rank_change"], "draft_pts": t["draft_pts"],
          "waiver_pts": t["waiver_pts"], "trade_pts": t["trade_pts"], "waiver_share": round(100 * t["waiver_pts"] / t["pf"], 1),
          "waiver_swung_wins": t["waiver_swung_wins"], "top_waiver": ", ".join(f"{w['name']} ({w['pts']})" for w in t["top_waiver"]),
          "is_me": t["user"] == me, "drafted_kept": t["drafted_kept"], "roster_size": t["roster_size"]} for t in d["teams"]]
order = {"On roster": 0, "On IR": 1}
roster = sorted(d["roster"], key=lambda x: (x["manager"], order.get(x["status"], 2), -x["started_pts"]))
for name, rows in [("players", players), ("teams", teams), ("roster", roster), ("journeymen", d["journeymen"])]:
    json.dump({"rows": rows, "meta": meta}, open(os.path.join(outdir, name + ".json"), "w"))
print(len(players), len(teams), len(roster), len(d["journeymen"]))
