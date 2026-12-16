# Flock 2026 season recap

Static site comparing draft-day projections with what actually happened in the "flock" Sleeper league (12-team PPR, 2026).

- `index.html` + `data/*.json` is the whole site (works on GitHub Pages, no build step).
- `recap.py` rebuilds the data for any Sleeper league: `python3 recap.py --username <sleeper user> --league <name or id> --method external --external clay_proj.json --out recap.json`, then `python3 export.py recap.json data <your sleeper username>` (export writes `{rows, meta}`; the site reads plain row arrays).

Data: Sleeper public API (league, rosters, transactions, ADP, actual points) and ESPN Mike Clay's 2026 projection guide (preseason projections).
