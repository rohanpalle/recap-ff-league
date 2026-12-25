/* Builds the season recap for any Sleeper league, in the browser, from Sleeper's public API.
   Read-only: it needs a username or a league id, never a password.
   recap.py is the offline version that made the flock files in data/. */
(function (root) {
  'use strict';
  const APP = 'https://api.sleeper.app/v1', COM = 'https://api.sleeper.com';
  const OFFENSE = ['QB', 'RB', 'WR', 'TE', 'K', 'DEF'], IDP = ['DL', 'LB', 'DB'];
  const BENCH = new Set(['BN', 'IR', 'TAXI']);
  const FLEX = {
    WRRB_FLEX: ['RB', 'WR'], REC_FLEX: ['WR', 'TE'], FLEX: ['RB', 'WR', 'TE'], SUPER_FLEX: ['QB', 'RB', 'WR', 'TE'], IDP_FLEX: IDP
  };
  // The scoring clay_proj.json was built with (flock's: PPR, 4-point passing TDs).
  const CLAY_SCORING = {
    pass_yd: .04, pass_td: 4, pass_int: -1, pass_2pt: 2, rush_yd: .1, rush_td: 6, rush_2pt: 2, rec: 1, rec_yd: .1, rec_td: 6, rec_2pt: 2,
    fum_lost: -2, fum_rec_td: 6, st_td: 6, fgm_0_19: 3, fgm_20_29: 3, fgm_30_39: 3, fgm_40_49: 4, fgm_50_59: 5, fgm_60p: 6, fgmiss: -1, xpm: 1, xpmiss: -1
  };
  const CLAY_SEASON = '2026';

  const round = (v, n) => { const r = +v.toFixed(n); return r === 0 ? 0 : r; };
  const r1 = v => round(v, 1);
  const byText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  const bump = (map, key, by) => map.set(key, (map.get(key) || 0) + by);

  class RecapError extends Error {}

  async function getJSON(url) {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(url);
        if (res.status === 404) return null;
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return await res.json();
      } catch (err) {
        if (attempt === 2) throw new RecapError('Sleeper did not respond. Check your connection and try again.');
        await new Promise(done => setTimeout(done, 600 * (attempt + 1)));
      }
    }
  }

  async function findUser(name) {
    const user = await getJSON(`${APP}/user/${encodeURIComponent(name)}`);
    if (!user || !user.user_id) throw new RecapError(`No Sleeper account is named "${name}". Check the spelling, or paste a league link instead.`);
    return user;
  }

  /** Every NFL league the user has been in, newest season first. */
  async function listLeagues(userId) {
    const state = await getJSON(`${APP}/state/nfl`);
    const years = [];
    for (let y = +state.season; y >= 2018; y--) years.push(y);
    const all = await Promise.all(years.map(y => getJSON(`${APP}/user/${userId}/leagues/nfl/${y}`)));
    return all.flatMap(l => l || []).map(l => ({ id: l.league_id, name: l.name, season: l.season, started: !['pre_draft', 'drafting'].includes(l.status) }));
  }

  function score(stats, scoring) {
    let total = 0;
    for (const k in stats) if (typeof stats[k] === 'number' && scoring[k]) total += stats[k] * scoring[k];
    return total;
  }

  const ALIAS = { ken: 'kenneth', kenny: 'kenneth', cam: 'cameron', josh: 'joshua', mike: 'michael', chris: 'christopher', matt: 'matthew', gabe: 'gabriel' };
  function normName(name) {
    const words = (name || '').toLowerCase().replace(/-/g, ' ').replace(/[^a-z ]/g, '').split(/\s+/)
      .filter(w => w && !['jr', 'sr', 'ii', 'iii', 'iv', 'v'].includes(w));
    if (words.length && Object.hasOwn(ALIAS, words[0])) words[0] = ALIAS[words[0]];
    return words.join(' ');
  }

  /** Finished regular-season weeks for a league. */
  function finishedWeeks(league, state) {
    const s = league.settings, first = s.start_week || 1;
    let last = s.playoff_week_start ? s.playoff_week_start - 1 : Math.min(s.last_scored_leg || 17, 18);
    if (league.season === state.season) {
      if (state.season_type === 'pre' || state.season_type === 'off') last = 0;
      else if (state.season_type === 'regular') last = Math.min(last, state.week - 1);
    } else if (+league.season > +state.season) last = 0;
    const weeks = [];
    for (let w = first; w <= last; w++) weeks.push(w);
    return weeks;
  }

  function regularSeasonOver(league, last) {
    const playoffs = league.settings.playoff_week_start;
    return playoffs ? last === playoffs - 1 : league.status === 'complete';
  }

  function scoringLabel(rec) {
    return rec === 1 ? 'PPR' : rec === .5 ? 'half PPR' : rec ? `${rec} PPR` : 'standard';
  }

  function adpChoice(league, slots) {
    const rec = league.scoring_settings.rec || 0;
    const twoQB = slots.includes('SUPER_FLEX') || slots.filter(s => s === 'QB').length > 1;
    const dynasty = league.settings.type === 2;
    const format = rec >= .75 ? 'ppr' : rec >= .25 ? 'half_ppr' : 'std';
    const formatLabel = { ppr: 'PPR', half_ppr: 'half PPR', std: 'standard' }[format];
    if (twoQB) return { key: dynasty ? 'adp_dynasty_2qb' : 'adp_2qb', label: dynasty ? 'dynasty 2QB' : '2QB' };
    return { key: (dynasty ? 'adp_dynasty_' : 'adp_') + format, label: (dynasty ? 'dynasty ' : '') + formatLabel };
  }

  /**
   * @param leagueId Sleeper league id
   * @param opts.user username, display name or user id of the team to open on
   * @param opts.clay parsed clay_proj.json, or a function that loads it
   * @param opts.onProgress called with (done, total)
   */
  async function build(leagueId, opts = {}) {
    const [league, state] = await Promise.all([getJSON(`${APP}/league/${leagueId}`), getJSON(`${APP}/state/nfl`)]);
    if (!league || !league.league_id) throw new RecapError('Sleeper has no league with that id.');
    if (league.sport && league.sport !== 'nfl') throw new RecapError('This recap only works for NFL leagues.');
    const { season, scoring_settings: scoring } = league, slots = league.roster_positions || [];
    const weeks = finishedWeeks(league, state);
    if (!weeks.length || ['pre_draft', 'drafting'].includes(league.status))
      throw new RecapError(`${league.name} has no finished ${season} weeks yet. Come back after its first week.`);
    const first = weeks[0], last = weeks[weeks.length - 1];
    const hasIDP = slots.some(s => IDP.includes(s) || s === 'IDP_FLEX');
    const query = 'season_type=regular&' + OFFENSE.concat(hasIDP ? IDP : []).map(p => 'position[]=' + p).join('&');

    let done = 0, total = 0;
    const load = url => { total++; return getJSON(url).then(v => { done++; if (opts.onProgress) opts.onProgress(done, total); return v; }); };
    const perWeek = async (list, url) => new Map(await Promise.all(list.map(async w => [w, await load(url(w)) || []])));
    const byPlayer = rows => new Map(rows.map(x => [x.player_id, x]));
    const txWeeks = [...Array(last + 1).keys()];
    const [users, rosters, draft, rawPicks, projRaw, statRaw, seasonRaw, matchups, txRaw, clay] = await Promise.all([
      load(`${APP}/league/${leagueId}/users`), load(`${APP}/league/${leagueId}/rosters`),
      league.draft_id ? load(`${APP}/draft/${league.draft_id}`) : null,
      league.draft_id ? load(`${APP}/draft/${league.draft_id}/picks`) : null,
      perWeek(weeks, w => `${COM}/projections/nfl/${season}/${w}?${query}`),
      perWeek(weeks, w => `${COM}/stats/nfl/${season}/${w}?${query}`),
      load(`${COM}/projections/nfl/${season}?${query}`),
      perWeek(weeks, w => `${APP}/league/${leagueId}/matchups/${w}`),
      perWeek(txWeeks, w => `${APP}/league/${leagueId}/transactions/${w}`),
      season === CLAY_SEASON ? (typeof opts.clay === 'function' ? opts.clay() : opts.clay) : null
    ]);
    if (!rosters || !rosters.length) throw new RecapError(`${league.name} has no teams yet.`);
    const proj = new Map([...projRaw].map(([w, x]) => [w, byPlayer(x)]));
    const stats = new Map([...statRaw].map(([w, x]) => [w, byPlayer(x)]));
    const seasonProj = byPlayer(seasonRaw || []);
    const txs = [...txRaw.values()].flat().filter(t => t.status === 'complete')
      .sort((a, b) => a.leg - b.leg || (a.status_updated || a.created) - (b.status_updated || b.created));

    // ---- players
    const posOf = pl => {
      const eligible = pl.fantasy_positions || [];
      return OFFENSE.includes(pl.position) || !eligible.some(p => IDP.includes(p)) ? pl.position : eligible.find(p => IDP.includes(p));
    };
    const meta = new Map(), teamWeeks = new Map();
    for (const w of weeks) for (const source of [proj, stats]) for (const [pid, x] of source.get(w)) {
      const pl = x.player || {};
      meta.set(pid, { name: `${pl.first_name || ''} ${pl.last_name || ''}`.trim(), pos: posOf(pl), eligible: pl.fantasy_positions || [], team: x.team || pl.team });
      if (source === proj && x.opponent && x.team) {
        if (!teamWeeks.has(x.team)) teamWeeks.set(x.team, new Set());
        teamWeeks.get(x.team).add(w);
      }
    }
    const info = pid => meta.get(pid) || {};
    const weeksPlayed = team => teamWeeks.get(team) || new Set();

    const totals = new Map();
    for (const w of weeks) for (const [pid, x] of stats.get(w)) bump(totals, pid, score(x.stats, scoring));
    const actual = pid => totals.get(pid) || 0;
    const finish = new Map(), finishPos = new Map(), posCount = new Map();
    [...totals.keys()].sort((a, b) => totals.get(b) - totals.get(a)).forEach((pid, i) => {
      const pos = info(pid).pos; bump(posCount, pos, 1);
      finish.set(pid, i + 1); finishPos.set(pid, posCount.get(pos));
    });

    // ---- projections
    const firstProjection = pid => { for (const w of weeks) { const x = proj.get(w).get(pid); if (x && x.opponent) return x.stats; } return null; };
    const sleeperRate = pid => { const s = firstProjection(pid); return s ? score(s, scoring) : 0; };
    const clayRows = new Map();
    for (const row of clay ? clay.rows : []) for (const pos of [row.pos, '*']) {
      const key = normName(row.name) + '|' + pos;
      if (!clayRows.has(key) || clayRows.get(key).season_pts < row.season_pts) clayRows.set(key, row);
    }
    // Clay's totals are in CLAY_SCORING. Convert by how Sleeper's stat line for the player scores under each.
    const ratioOf = s => { const base = s ? score(s, CLAY_SCORING) : 0; return base > 1 ? Math.min(3, Math.max(.3, score(s, scoring) / base)) : null; };
    const posRatio = new Map();
    if (clay) for (const pos of OFFENSE) {
      let ours = 0, theirs = 0;
      for (const [pid, x] of proj.get(first)) if (info(pid).pos === pos) { ours += score(x.stats, scoring); theirs += score(x.stats, CLAY_SCORING); }
      posRatio.set(pos, theirs > 0 && ours > 0 ? ours / theirs : 1);
    }
    const clayRate = pid => {
      const m = info(pid), key = normName(m.name), row = m.name && (clayRows.get(key + '|' + m.pos) || clayRows.get(key + '|*'));
      if (!row) return null;
      return row.season_pts / (row.games_basis || 17) * (ratioOf(firstProjection(pid)) ?? posRatio.get(m.pos) ?? 1);
    };
    const rateCache = new Map();
    const rate = pid => { if (!rateCache.has(pid)) rateCache.set(pid, clayRate(pid) ?? sleeperRate(pid)); return rateCache.get(pid); };
    const projected = (pid, team) => rate(pid) * weeksPlayed(team).size;

    // ---- ADP
    const picks = (rawPicks || []).filter(p => p.player_id);
    const rosterSpots = slots.filter(s => s !== 'IR' && s !== 'TAXI').length;
    // Dynasty and some keeper leagues only draft a few rounds, so their starting point is the opening-week roster.
    const carriesOver = picks.length < rosters.length * rosterSpots * .75;
    const adp = adpChoice(league, slots);
    const adpOf = pid => { const a = ((seasonProj.get(pid) || {}).stats || {})[adp.key]; return a == null || a >= 999 ? null : r1(a); };
    const adpRank = new Map(), adpCount = new Map();
    [...seasonProj.keys()].filter(adpOf).sort((a, b) => adpOf(a) - adpOf(b) || byText(a, b)).forEach(pid => {
      const pos = posOf(seasonProj.get(pid).player || {}); bump(adpCount, pos, 1); adpRank.set(pid, { pos, n: adpCount.get(pos) });
    });
    const ranks = pid => {
      const a = adpRank.get(pid), f = finishPos.get(pid);
      return { adp: adpOf(pid), finish: finish.get(pid) ?? null, pos_finish: f ? info(pid).pos + f : null, adp_pos: a ? a.pos + a.n : null, adp_gain: a && f ? a.n - f : null };
    };

    // ---- teams
    const userById = new Map((users || []).map(u => [u.user_id, u]));
    const slotOf = new Map(Object.entries((draft && draft.slot_to_roster_id) || {}).map(([slot, rid]) => [+rid, +slot]));
    const wanted = String(opts.user || '').toLowerCase();
    const teams = new Map();
    for (const r of rosters) {
      const owner = userById.get(r.owner_id) || {};
      const people = [r.owner_id, ...(r.co_owners || [])].map(id => userById.get(id)).filter(Boolean);
      teams.set(r.roster_id, {
        manager: owner.display_name || `Team ${r.roster_id}`, draft_slot: slotOf.get(r.roster_id) ?? null, wins: 0, losses: 0, ties: 0, pf: 0, proj_pf: 0,
        draft_pts: 0, waiver_pts: 0, trade_pts: 0, waiver_swung_wins: 0, waiverPlayers: new Map(),
        is_me: !!wanted && people.some(u => [u.user_id, u.username, u.display_name].some(v => v && String(v).toLowerCase() === wanted))
      });
    }
    const nameOf = rid => (teams.get(rid) || {}).manager || 'Unknown';
    const rosterOfUser = id => (rosters.find(r => r.owner_id === id || (r.co_owners || []).includes(id)) || {}).roster_id;

    // ---- draft
    const auction = !!draft && draft.type === 'auction';
    const price = p => +((p.metadata || {}).amount || 0);
    if (auction) picks.sort((a, b) => price(b) - price(a) || a.pick_no - b.pick_no);
    const draftedBy = new Map(), draftRows = [], draftPosCount = new Map();
    picks.forEach((p, i) => {
      const pid = p.player_id, md = p.metadata || {}, rid = p.roster_id ?? rosterOfUser(p.picked_by);
      if (!meta.has(pid)) meta.set(pid, { name: `${md.first_name || ''} ${md.last_name || ''}`.trim() || pid, pos: md.position, eligible: [md.position], team: md.team });
      if (!info(pid).team) info(pid).team = md.team;
      const m = info(pid), overall = auction ? i + 1 : p.pick_no; // auctions: price rank stands in for the pick
      draftedBy.set(pid, rid); bump(draftPosCount, m.pos, 1);
      draftRows.push({ pid, rid, pick: auction ? '$' + price(p) : `${p.round}.${p.draft_slot}`, overall,
        pick_vs_adp: adpOf(pid) ? r1(adpOf(pid) - overall) : null, posNumber: draftPosCount.get(m.pos) });
    });
    // In a short draft, compare draftees with each other, not with the whole league.
    const classFinish = new Map();
    if (carriesOver) {
      draftRows.filter(d => adpOf(d.pid)).sort((a, b) => adpOf(a.pid) - adpOf(b.pid)).forEach((d, i) => { d.pick_vs_adp = i + 1 - d.overall; });
      const n = new Map();
      draftRows.filter(d => finish.has(d.pid)).sort((a, b) => finish.get(a.pid) - finish.get(b.pid))
        .forEach(d => { bump(n, info(d.pid).pos, 1); classFinish.set(d.pid, n.get(info(d.pid).pos)); });
    }
    const opening = new Map(rosters.map(r => [r.roster_id, new Set()]));
    if (carriesOver) for (const m of matchups.get(first)) for (const pid of m.players || []) { if (opening.has(m.roster_id)) opening.get(m.roster_id).add(pid); }
    else for (const d of draftRows) if (opening.has(d.rid)) opening.get(d.rid).add(d.pid);

    // ---- how each team got each player
    const added = new Map();
    for (const t of txs) if (!carriesOver || t.leg > first) for (const [pid, rid] of Object.entries(t.adds || {})) {
      const key = rid + '|' + pid; if (!added.has(key)) added.set(key, []);
      added.get(key).push([t.leg, t.type]);
    }
    const origin = (rid, pid, week) => {
      const events = (added.get(rid + '|' + pid) || []).filter(e => e[0] <= week);
      if (events.length) return events[events.length - 1][1] === 'trade' ? 'trade' : 'waiver';
      return opening.has(rid) && opening.get(rid).has(pid) ? 'draft' : 'waiver';
    };

    // ---- projected team points: best lineup each week from the opening roster
    const accepts = slot => FLEX[slot] || [slot];
    const lineup = slots.filter(s => !BENCH.has(s)).sort((a, b) => accepts(a).length - accepts(b).length);
    for (const [rid, t] of teams) for (const w of weeks) {
      const pool = [...opening.get(rid)].map(pid => {
        const m = info(pid);
        return { points: weeksPlayed(m.team).has(w) ? round(rate(pid), 2) : 0, pos: [m.pos, ...(m.eligible || [])] };
      }).sort((a, b) => b.points - a.points);
      for (const slot of lineup) {
        const i = pool.findIndex(c => c.pos.some(p => accepts(slot).includes(p)));
        if (i >= 0) t.proj_pf += pool.splice(i, 1)[0].points;
      }
    }

    // ---- actual results
    const started = new Map(), startedAnywhere = new Map();
    const points = m => m.custom_points ?? m.points ?? 0;
    for (const w of weeks) {
      const games = new Map(), entries = matchups.get(w).filter(m => teams.has(m.roster_id));
      const waiverPts = new Map();
      for (const m of entries) {
        const t = teams.get(m.roster_id); t.pf += points(m);
        (m.starters || []).forEach((pid, i) => {
          if (!pid || pid === '0') return;
          const pts = (m.starters_points || [])[i] ?? (m.players_points || {})[pid] ?? 0, how = origin(m.roster_id, pid, w);
          t[how + '_pts'] += pts; bump(started, m.roster_id + '|' + pid, pts); bump(startedAnywhere, pid, pts);
          if (how === 'waiver') { bump(waiverPts, m.roster_id, pts); bump(t.waiverPlayers, pid, pts); }
        });
        if (m.matchup_id != null) { if (!games.has(m.matchup_id)) games.set(m.matchup_id, []); games.get(m.matchup_id).push(m); }
      }
      const result = (t, mine, theirs) => { if (mine > theirs) t.wins++; else if (mine < theirs) t.losses++; else t.ties++; };
      for (const pair of games.values()) if (pair.length === 2) for (const [me, opp] of [pair, [pair[1], pair[0]]]) {
        const t = teams.get(me.roster_id), margin = points(me) - points(opp);
        result(t, points(me), points(opp));
        if (margin > 0 && (waiverPts.get(me.roster_id) || 0) > margin) t.waiver_swung_wins++;
      }
      if (league.settings.league_average_match && entries.length) {
        const sorted = entries.map(points).sort((a, b) => a - b), mid = sorted.length / 2;
        const median = sorted.length % 2 ? sorted[Math.floor(mid)] : (sorted[mid - 1] + sorted[mid]) / 2;
        for (const m of entries) result(teams.get(m.roster_id), points(m), median);
      }
    }

    // Once the regular season is over, Sleeper's own standings win (they include commissioner corrections).
    if (league.settings.playoff_week_start && regularSeasonOver(league, last)) for (const r of rosters) {
      const o = r.settings || {}, t = teams.get(r.roster_id);
      if (o.wins + o.losses + o.ties > 0 && o.fpts) Object.assign(t, { wins: o.wins, losses: o.losses, ties: o.ties, pf: o.fpts + (o.fpts_decimal || 0) / 100 });
    }
    if (![...teams.values()].some(t => t.pf)) throw new RecapError(`${league.name} has no ${season} scores on Sleeper, so there is nothing to recap.`);

    // ---- players who kept moving
    const path = new Map(), moves = new Map();
    const visit = (pid, rid) => { if (!path.has(pid)) path.set(pid, []); const p = path.get(pid); if (p[p.length - 1] !== rid) p.push(rid); };
    const moved = pid => { if (!moves.has(pid)) moves.set(pid, { adds: 0, drops: 0 }); return moves.get(pid); };
    if (carriesOver) for (const [rid, set] of opening) for (const pid of set) visit(pid, rid);
    else for (const [pid, rid] of draftedBy) visit(pid, rid);
    for (const t of txs) if (!carriesOver || t.leg > first) {
      for (const pid of Object.keys(t.drops || {})) moved(pid).drops++;
      for (const [pid, rid] of Object.entries(t.adds || {})) { moved(pid).adds++; visit(pid, rid); }
    }
    const current = new Map(rosters.map(r => [r.roster_id, new Set(r.players || [])]));
    const nowOn = new Map(); for (const [rid, set] of current) for (const pid of set) nowOn.set(pid, rid);
    const line = pid => { const pj = projected(pid, info(pid).team), act = actual(pid); return { proj: r1(pj), actual: r1(act), diff: r1(act - pj) }; };
    const journeymen = [...moves].filter(([pid, m]) => m.adds + m.drops >= 4 && new Set(path.get(pid)).size >= 3).map(([pid, m]) => ({
      player_id: pid, player: info(pid).name || pid, pos: info(pid).pos, nfl: info(pid).team, adds: m.adds, drops: m.drops, teams: new Set(path.get(pid)).size,
      path: path.get(pid).map(nameOf).join(' > '), now: nowOn.has(pid) ? nameOf(nowOn.get(pid)) : 'Free agent', ...line(pid), started_pts: r1(startedAnywhere.get(pid) || 0)
    })).sort((a, b) => (b.adds + b.drops) - (a.adds + a.drops) || b.started_pts - a.started_pts);
    const journeyIds = new Set(journeymen.map(j => j.player_id));

    // ---- page rows
    const playerRow = (pid, rid) => ({ player_id: pid, player: info(pid).name || pid, pos: info(pid).pos, nfl: info(pid).team, manager: nameOf(rid),
      ...line(pid), ...ranks(pid), journeyman: journeyIds.has(pid) });
    const players = draftRows.map(d => {
      const f = (carriesOver ? classFinish : finishPos).get(d.pid);
      return { ...playerRow(d.pid, d.rid), pick: d.pick, overall: d.overall, pick_vs_adp: d.pick_vs_adp, draft_pos: info(d.pid).pos + d.posNumber, steal_gain: f ? d.posNumber - f : null };
    });
    if (carriesOver) for (const [rid, set] of opening) for (const pid of set) if (!draftedBy.has(pid))
      players.push({ ...playerRow(pid, rid), pick: null, overall: null, pick_vs_adp: null, draft_pos: null, steal_gain: null });

    const roster = [];
    const statusOrder = s => s === 'On roster' ? 0 : s === 'On IR' ? 1 : 2;
    for (const r of rosters) {
      const rid = r.roster_id, reserve = new Set(r.reserve || []), rows = [];
      for (const pid of new Set([...opening.get(rid), ...current.get(rid)])) {
        const here = current.get(rid).has(pid), startLabel = carriesOver && draftedBy.get(pid) !== rid ? 'Kept' : 'Drafted';
        rows.push({ key: `${rid}-${pid}`, manager: nameOf(rid), player_id: pid, player: info(pid).name || pid, pos: info(pid).pos, nfl: info(pid).team,
          how: here ? { draft: startLabel, waiver: 'Waiver/FA', trade: 'Trade' }[origin(rid, pid, 99)] : startLabel,
          status: here ? (reserve.has(pid) ? 'On IR' : 'On roster') : nowOn.has(pid) ? `Now on ${nameOf(nowOn.get(pid))}` : 'Released',
          ...line(pid), started_pts: r1(started.get(rid + '|' + pid) || 0), ...ranks(pid), journeyman: journeyIds.has(pid) });
      }
      const t = teams.get(rid);
      t.opening_size = opening.get(rid).size;
      t.drafted_kept = rows.filter(x => (x.how === 'Drafted' || x.how === 'Kept') && statusOrder(x.status) < 2).length;
      roster.push(...rows.sort((a, b) => statusOrder(a.status) - statusOrder(b.status) || b.started_pts - a.started_pts));
    }

    const list = [...teams.values()];
    const rank = (field, compare) => list.slice().sort(compare).forEach((t, i) => { t[field] = i + 1; });
    rank('proj_rank', (a, b) => b.proj_pf - a.proj_pf);
    rank('final_rank', (a, b) => (b.wins + b.ties / 2) - (a.wins + a.ties / 2) || b.pf - a.pf);
    const teamRows = list.sort((a, b) => a.final_rank - b.final_rank).map(({ waiverPlayers, ...t }) => ({
      ...t, record: [t.wins, t.losses, ...(t.ties ? [t.ties] : [])].join('-'),
      proj_pf: r1(t.proj_pf), pf: r1(t.pf), pf_diff: r1(r1(t.pf) - r1(t.proj_pf)), rank_change: t.proj_rank - t.final_rank,
      draft_pts: r1(t.draft_pts), waiver_pts: r1(t.waiver_pts), trade_pts: r1(t.trade_pts), waiver_share: t.pf ? r1(100 * r1(t.waiver_pts) / r1(t.pf)) : 0,
      top_waiver: [...waiverPlayers].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([pid, v]) => `${info(pid).name || pid} (${v.toFixed(1)})`).join(', ')
    }));
    return {
      teams: teamRows, players, roster, journeymen,
      league: { id: league.league_id, name: league.name, season, teams: list.length, picks: picks.length, first_week: first, last_week: last, final: regularSeasonOver(league, last),
        scoring: scoringLabel(scoring.rec || 0), adp_label: adp.label, projection: clay ? 'clay' : 'sleeper', carries_over: carriesOver,
        auction, median: !!league.settings.league_average_match, head_to_head: list.some(t => t.wins + t.losses + t.ties > 0), lineup: slots.filter(s => !BENCH.has(s)) }
    };
  }

  const api = { build, findUser, listLeagues, RecapError };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.SleeperRecap = api;
})(typeof self !== 'undefined' ? self : this);
