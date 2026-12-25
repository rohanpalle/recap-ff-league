# Fantasy season recap

Static site comparing draft-day projections with what actually happened in a Sleeper league. It opens on "flock" (12-team PPR, 2026). To see another league, type a Sleeper username (no password) and pick one, or link straight to it with `?league=<league id>&user=<username>`.

- Works on GitHub Pages with no build step. `index.html` + `data/*.json` is the flock page.
- `connect.js` is the username box and league picker. `recap.js` builds any other league's recap in the browser from Sleeper's public API.
- Projections: 2026 uses Mike Clay's guide (`clay_proj.json`) converted to the league's scoring. Earlier seasons use Sleeper's Week 1 projection times games played, since no preseason file is included for them.
- `recap.py` rebuilds the flock files in `data/`: `python3 recap.py --username <sleeper user> --league <name or id> --method external --external clay_proj.json --out recap.json`, then `python3 export.py recap.json data <your sleeper username>` (export writes `{rows, meta}`; the site reads plain row arrays).

Data: Sleeper public API (league, rosters, transactions, ADP, actual points) and ESPN Mike Clay's 2026 projection guide (preseason projections).
