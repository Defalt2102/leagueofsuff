(function () {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const party = (params.get('party') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

  function go(code) { location.search = `?party=${encodeURIComponent(code)}`; }

  if (!party) {
    $('landing').hidden = false;
    $('create').onclick = () => {
      const abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
      go(Array.from({ length: 5 }, () => abc[Math.floor(Math.random() * abc.length)]).join(''));
    };
    $('joinForm').onsubmit = (e) => { e.preventDefault(); if ($('joinCode').value.trim()) go($('joinCode').value.trim()); };
    return;
  }

  $('app').hidden = false;
  $('code').textContent = party;
  document.title = `League of Suff · ${party}`;
  $('agentCmd').textContent = `node agent/cli.js --server ${location.origin} --party ${party}`;
  $('copy').onclick = async () => {
    await navigator.clipboard.writeText(location.href).catch(() => {});
    $('copy').textContent = 'Copied!';
    setTimeout(() => ($('copy').textContent = 'Copy invite link'), 1500);
  };

  let state = null;
  const flashing = new Set();

  const client = SuffClient(party, {
    onStatus(on) {
      $('conn').classList.toggle('on', on);
      $('connText').textContent = on ? 'live' : 'reconnecting';
    },
    onState(s) { state = s; render(); },
    onEvent(e) {
      if (e.kind === 'drink' && (e.shots > 0 || e.sips > 0)) {
        flashing.add(e.who);
        setTimeout(() => { flashing.delete(e.who); }, 1300);
        toast(e.shots > 0 ? `${e.who} died` : `${e.who}`, e.shots > 0 ? `${e.shots} SHOT${e.shots > 1 ? 'S' : ''}` : '1 SIP', e.shots > 0 ? '' : 'gold');
        ding(e.shots >= 3);
      } else if (e.kind === 'penta') {
        toast(`PENTAKILL by ${e.who}`, 'EVERYONE ELSE DRINKS', 'gold');
        ding(true);
      }
    }
  });

  function split(id) {
    const i = id.indexOf('#');
    return i < 0 ? [id, ''] : [id.slice(0, i), id.slice(i)];
  }

  function render() {
    if (!state) return;
    const members = [...state.members].sort((a, b) => b.streak - a.streak || b.shots - a.shots);
    $('members').innerHTML = members.length ? members.map((m) => {
      const [n, tag] = split(m.riotId);
      const live = m.live ? `${esc(m.live.champion)} · ${m.live.kills}/${m.live.deaths}/${m.live.assists}` : (m.online ? 'waiting for a game' : 'not in game');
      return `<div class="member ${m.streak >= 3 ? 'hot' : ''} ${flashing.has(m.riotId) ? 'flash' : ''}">
        <button class="x" data-remove="${esc(m.riotId)}" title="Remove">✕</button>
        <div class="name"><span class="dot ${m.online ? 'on' : ''}" title="${m.online ? 'agent connected' : 'no agent'}"></span>${esc(n)}<span class="tag">${esc(tag)}</span></div>
        <div class="champ">${live}</div>
        <div class="line"><b>${m.streak}</b><span>shot${m.streak === 1 ? '' : 's'} on the line</span></div>
        <div class="totals"><span>Drunk: <b>${m.shots}</b> shots, <b>${m.sips}</b> sips</span><span>K/D <b>${m.kills}/${m.deaths}</b></span></div>
      </div>`;
    }).join('') : '<div class="empty">No drinkers yet. Add your friends below, or just start the agent and jump in a game.</div>';

    const log = [...state.log].reverse();
    $('feed').innerHTML = log.length ? log.map((e) =>
      `<div class="entry ${esc(e.kind)}"><time>${new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>${esc(e.text)}</div>`
    ).join('') : '<div class="empty">Nothing yet. Go get some kills.</div>';

    const r = state.rules;
    if (document.activeElement !== $('maxShots')) $('maxShots').value = r.maxShots;
    for (const k of ['sipOnZero', 'firstBloodSip', 'pentaParty']) $(k).checked = r[k];
  }

  function toast(title, big, cls) {
    const el = document.createElement('div');
    el.className = `toast ${cls || ''}`;
    el.innerHTML = `${esc(title)}<span class="big">${esc(big)}</span>`;
    $('toasts').appendChild(el);
    setTimeout(() => el.remove(), 7000);
  }

  $('members').onclick = (e) => {
    const id = e.target.dataset.remove;
    if (id && confirm(`Remove ${id} from the party?`)) client.send({ type: 'removeMember', riotId: id });
  };
  $('addForm').onsubmit = (e) => {
    e.preventDefault();
    const v = $('addId').value.trim();
    if (v) client.send({ type: 'addMember', riotId: v });
    $('addId').value = '';
  };
  $('maxShots').onchange = () => client.send({ type: 'setRules', rules: { maxShots: Number($('maxShots').value) } });
  for (const k of ['sipOnZero', 'firstBloodSip', 'pentaParty']) {
    $(k).onchange = () => client.send({ type: 'setRules', rules: { [k]: $(k).checked } });
  }
  $('reset').onclick = () => { if (confirm('Reset everyone\'s tally?')) client.send({ type: 'resetTally' }); };
})();
