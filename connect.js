/* The "your league" box: Sleeper username -> league picker -> recap at ?league=<id>&user=<name>.
   With no ?league= the page shows the flock files in data/. */
(function () {
  'use strict';
  const params = new URLSearchParams(location.search);
  const leagueId = /^\d{6,}$/.test(params.get('league') || '') ? params.get('league') : null;
  const USER_KEY = 'recap.sleeperUser';
  const saved = {
    get() { try { return localStorage.getItem(USER_KEY) || ''; } catch (e) { return ''; } },
    set(v) { try { v ? localStorage.setItem(USER_KEY, v) : localStorage.removeItem(USER_KEY); } catch (e) { /* private mode */ } }
  };
  const urlFor = (id, user) => location.pathname + '?' + new URLSearchParams(user ? { league: id, user } : { league: id });
  const el = (tag, props, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const message = err => err instanceof SleeperRecap.RecapError ? err.message : 'Something went wrong while reading Sleeper. Try again in a minute.';

  let box, note, status;
  function say(text, bad) { note.textContent = text; note.className = bad ? 'bad' : ''; }

  function showForm(value) {
    const input = el('input', { id: 'sleeper-user', name: 'user', value: value || '', placeholder: 'Sleeper username or league link', autocomplete: 'username', autocapitalize: 'none', spellcheck: false });
    const button = el('button', { className: 'fr-btn', textContent: 'Find my leagues' });
    const form = el('form', {}, el('label', { htmlFor: 'sleeper-user', textContent: 'Use your league' }), input, button);
    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      const text = input.value.trim().replace(/^@/, ''), id = text.match(/\d{15,}/);
      if (!text) return say('Type your Sleeper username first.', true);
      if (id) { location.href = urlFor(id[0]); return; }
      button.disabled = true; say('Looking up your leagues…');
      try { await connect(text); } catch (err) { say(message(err), true); button.disabled = false; }
    });
    box.replaceChildren(form, note, status);
    say('No password needed. Sleeper leagues are readable from a username alone.');
  }

  async function connect(name) {
    const user = await SleeperRecap.findUser(name);
    const leagues = await SleeperRecap.listLeagues(user.user_id);
    const username = user.username || user.display_name || name;
    if (!leagues.length) throw new SleeperRecap.RecapError(`${username} has no NFL leagues on Sleeper.`);
    saved.set(username);
    const select = el('select', { className: 'dash-select', id: 'league-pick' }, el('option', { value: '', textContent: 'Choose a league…' }));
    for (const season of [...new Set(leagues.map(l => l.season))])
      select.append(el('optgroup', { label: season }, ...leagues.filter(l => l.season === season)
        .map(l => el('option', { value: l.id, textContent: l.name + (l.started ? '' : ' (not started)'), disabled: !l.started }))));
    select.value = leagueId && leagues.some(l => l.id === leagueId) ? leagueId : '';
    select.addEventListener('change', () => { if (select.value) location.href = urlFor(select.value, username); });
    const change = el('button', { type: 'button', className: 'fr-link', textContent: 'Change account' });
    change.addEventListener('click', () => { saved.set(''); showForm(); document.getElementById('sleeper-user').focus(); });
    box.replaceChildren(el('div', { className: 'fr-connect-row' }, el('label', { htmlFor: 'league-pick', textContent: `Leagues for ${username}` }), select, change), note, status);
    say('');
  }

  // ---- page text that depends on the league
  function describe(lg) {
    const weeks = lg.first_week === lg.last_week ? `week ${lg.first_week}` : `weeks ${lg.first_week}–${lg.last_week}`;
    const clay = lg.projection === 'clay', source = clay ? "ESPN's Mike Clay preseason projections" : "Sleeper's Week 1 projections";
    const base = lg.carries_over ? `opening roster (week ${lg.first_week})` : 'drafted players';
    const start = lg.carries_over ? `at week ${lg.first_week}` : 'on draft day';
    const slots = lg.lineup.map(s => s.replace(/_/g, ' ').toLowerCase()).reduce((m, s) => m.set(s, (m.get(s) || 0) + 1), new Map());
    const lineup = [...slots].map(([s, n]) => (n > 1 ? n + ' ' : '') + (/^(super )?flex|idp|rec|wrrb/.test(s) ? s : s.toUpperCase())).join(', ');
    const paragraphs = [
      `All data comes from Sleeper's public API for league "${lg.name}" (${lg.id}), ${lg.season} ${weeks}, and is read live each time the page opens. Only finished weeks count.`,
      clay ? `Preseason projections are Mike Clay's ESPN 2026 NFL Projection Guide, last updated 9/9/2026, converted to this league's scoring and scaled from 17 games to the games each NFL team played in ${weeks}. Players he does not list, and all defenses, use Sleeper's projection for their first week times games.`
        : `Sleeper does not keep its original preseason projections for past seasons, so each player's projection is Sleeper's pre-kickoff projection for his first week, in this league's scoring, times the games his NFL team played in ${weeks}.`,
      `Team projected points are the best possible weekly lineup (${lineup}) from that team's ${base}, skipping bye weeks.` + (lg.carries_over ? ' This league carries players over between seasons, so the opening-week roster stands in for a full draft.' : ''),
      lg.head_to_head ? `Standings go by wins, then points for.${lg.median ? ' Records include the weekly game against the league median.' : ''}` : 'This league has no head-to-head games, so standings go by points scored.',
      `Preseason ADP is Sleeper's ${lg.adp_label} average draft position; "–" means none.${lg.auction ? ' This was an auction, so a player\'s price rank stands in for his pick number.' : ''}${lg.carries_over ? ' Picks are judged against the other players in this draft, not the whole league.' : ''}`,
      'Waiver points are starters\' points from players added by waiver or free agency, counted only in weeks they were on that team. A "win covered" is a head-to-head win where those starters scored more than the margin of victory; it is an upper bound, since a bench player would have scored something. A journeyman was added or dropped at least 4 times and rostered by 3 or more teams.'
    ];
    return {
      title: `${lg.name.trim()}: ${lg.season}`.toLowerCase(), drop: `${lg.teams} teams · ${lg.picks} picks · ${lg.last_week - lg.first_week + 1} weeks`, teams: String(lg.teams),
      verb: `${start} and ${lg.final ? 'finished the regular season' : 'is currently'}`, format: `${lg.teams}-team ${lg.scoring}, ${lg.final ? 'regular season ' : ''}${weeks}.`,
      projection: `Projected points use ${source} and assume the best lineup from the team's ${base} every week.`,
      draft: `Steals compare where a player was taken among his position in this draft with where he finished ${lg.carries_over ? 'among the players drafted' : 'at that position'}. Fallers and reaches compare the ${lg.auction ? 'price rank' : 'pick'} with ${lg.carries_over ? `where Sleeper's ${lg.adp_label} ADP ranks him among the players drafted` : `Sleeper's ${lg.adp_label} ADP`} (${lg.teams} picks = 1 round).`,
      by: lg.carries_over ? 'Team' : 'Drafted by',
      slope: `Left: projected rank ${start}. Right: ${lg.final ? 'final regular-season' : 'current'} standing. Green lines climbed, red fell.`,
      drafted: lg.carries_over ? 'Drafted or kept' : 'Drafted', keptof: lg.carries_over ? `week ${lg.first_week} players` : 'draft picks',
      rosterhead: `Each team ${lg.carries_over ? `in week ${lg.first_week}` : 'as drafted'} vs. as it stands now`,
      rosters: `Current roster first (including IR), then ${lg.carries_over ? 'opening-week players' : 'draft picks'} that have left. "Started" is points the player scored in this team's starting lineup. Projected uses ${source}, scaled to ${weeks}.`,
      method: paragraphs.join(' '), foot: `Data: Sleeper public API${clay ? ' and ESPN Mike Clay 2026 projection guide (preseason projections)' : ''}. Built with recap.js.`,
      fig2: `Fig. 2 · Standings table. ${lg.teams} teams, projected rank vs. ${lg.final ? 'final regular-season finish' : 'current standing'}.`,
      fig3: `Fig. 3 · Slope chart. Projected rank ${start} to ${lg.final ? 'final' : 'current'} standing.`,
      fig10: `Fig. 10 · Waiver wire. Starting-lineup points by acquisition, ${lg.teams} teams.`,
      fig12: `Fig. 12 · Rosters. ${lg.carries_over ? `Week ${lg.first_week}` : 'Draft day'} vs. today, with how each player arrived.`
    };
  }

  /** Draws the box. Resolves to a built recap, or null when the page should show the flock files. */
  async function start() {
    box = document.getElementById('connect'); note = el('p', { role: 'status' }); status = el('p', { role: 'status' });
    const user = params.get('user') || '', name = saved.get() || user;
    showForm(name);
    const picker = name ? connect(name).catch(err => say(message(err), true)) : null;
    if (!leagueId) return null;

    const root = document.getElementById('dash-root'), title = document.querySelector('[data-lg="title"]');
    root.classList.add('no-recap'); title.textContent = 'loading…';
    try {
      const recap = await SleeperRecap.build(leagueId, {
        user, clay: () => fetch('clay_proj.json').then(r => { if (!r.ok) throw new Error('clay_proj.json ' + r.status); return r.json(); }),
        onProgress: (done, total) => { status.textContent = `Reading the season from Sleeper: ${Math.round(100 * done / total)}%`; }
      });
      const text = describe(recap.league);
      document.querySelectorAll('[data-lg]').forEach(n => { if (n.dataset.lg in text) n.textContent = text[n.dataset.lg]; });
      document.querySelectorAll('[data-lg-cap]').forEach(n => { n.dataset.cap = text[n.dataset.lgCap]; });
      document.title = text.title; status.textContent = '';
      status.append(el('a', { href: location.pathname, textContent: 'Back to the flock recap' }));
      root.classList.remove('no-recap');
      return recap;
    } catch (err) {
      console.error(err);
      title.textContent = 'no recap yet'; status.className = 'bad'; status.textContent = message(err) + ' ';
      status.append(el('a', { href: location.pathname, textContent: 'Back to the flock recap' }));
      await picker;
      throw err;
    }
  }

  window.LeagueConnect = { start };
})();
