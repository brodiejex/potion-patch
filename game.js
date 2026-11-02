// Potion Patch — screens for playing on one device or online.
// The rules live in rules.js, the computer wizards in bots.js and the
// connections in online.js; this file draws the game and reacts to clicks.
//
// Modes:
//   local  — everyone shares this device
//   host   — this browser runs the real game and sends each wizard their view
//   client — this browser shows the view the host sends and sends back moves
//   screen — a display-only tab for a 📺 Remote wizard in a local game
//
// 📺 Remote wizards can only watch (for example over a video call). They see
// their herbs numbered 1, 2, 3… and say what they want to do; whoever runs the
// game enters it in that wizard's panel, where their herbs stay face down.

(function () {
  'use strict';

  const app = document.getElementById('app');
  const overlay = document.getElementById('overlay');
  const rulesLayer = document.getElementById('rules-layer');
  const BOT_DELAY = 800;
  const BOT_TRADE_DELAY = 2500; // computers answer offers slower, so people get a chance at gifts too
  // When a computer wizard runs the market stall, it waits this long after the
  // last offer before closing it, so people have time to make offers.
  const BOT_TRADE_WAIT = 8000;
  const BOT_TRADE_WAIT_SOLO = 1500; // no people left in the game
  const BOT_NAMES = ['Hazel', 'Thistlewick', 'Morrow', 'Juniper', 'Bramblewort', 'Sorrel', 'Fennick'];
  const PASS_CHOICES = { 1: 'Quick (1 pass through the seeds)', 2: 'Standard (2 passes)', 3: 'Full season (3 passes)' };

  let mode = 'local';
  let game = null;    // local/host: the real game state; client: this wizard's view of it
  let ui = {};        // what this screen is showing
  let botTimer = null;
  let tradeTimer = null;
  let teaching = true;
  let passes = Number(storageGet('potionpatch.passes')) || 2;
  let botMemory = {};
  let botFailures = {};
  let phaseKey = '';
  let lastOfferChange = 0;

  // Online only
  let net = null;     // connection from online.js
  let me = null;      // this device's seat number
  let roomCode = '';
  let lobby = [];     // host: seats with connections; client: public seat list from the host
  let lastJoin = null;

  // Same-computer tabs talk to each other over this channel.
  const screenChannel = 'BroadcastChannel' in window ? new BroadcastChannel('potionpatch-screens') : null;

  // ---------- Small helpers ----------

  const H = PP.HERBS;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nameOf = (i) => esc(game.players[i].name);
  const isHost = () => mode === 'host';
  const herbOf = (cardId) => cardId.slice(0, cardId.lastIndexOf('-'));
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const stopTimers = () => { clearTimeout(botTimer); clearTimeout(tradeTimer); };

  // Is seat i a 📺 Remote wizard whose moves are entered on this device?
  function isRelay(i) {
    if (mode === 'local') return !!(ui.relay && ui.relay[i]);
    if (mode === 'host') return !!(lobby[i] && lobby[i].relay);
    return false;
  }
  const relaySeats = () => (game ? game.players.map((p) => p.id).filter(isRelay) : []);
  // People physically using this device (local mode).
  const humans = () => game.players.filter((p) => !p.isBot && !isRelay(p.id)).map((p) => p.id);
  const multiHuman = () => mode === 'local' && humans().length > 1;
  // Is this device only showing a remote wizard's herbs?
  const isDisplay = () => mode === 'screen' || (mode === 'client' && ui.relayed);

  function storageGet(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  function storageSet(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* storage unavailable */ }
  }

  // Lets the host recognize this browser when it reconnects to a room.
  function deviceId() {
    let id = storageGet('potionpatch.deviceId');
    if (!id) {
      id = Math.random().toString(36).slice(2, 12);
      storageSet('potionpatch.deviceId', id);
    }
    return id;
  }

  function showOverlay(html) {
    overlay.innerHTML = `<div class="panel">${html}</div>`;
    overlay.classList.remove('hidden');
  }
  function hideOverlay() {
    overlay.classList.add('hidden');
    overlay.innerHTML = '';
  }

  // ---------- Cards ----------

  // The coin ladder along the bottom of every card: plants needed → coins.
  function ladderHtml(herb) {
    return `<div class="ladder">${H[herb].pay.map((n, k) => `<span><i>${n}</i>${k + 1}🪙</span>`).join('')}</div>`;
  }

  function cardHtml(herb, { extraClass = '', attrs = '', badge = '' } = {}) {
    const h = H[herb];
    return `
      <div class="card herb-${herb} ${extraClass}" ${attrs}>
        ${badge ? `<span class="badge">${badge}</span>` : ''}
        <div class="card-icon">${h.icon}</div>
        <div class="card-name">${h.name}</div>
        ${ladderHtml(herb)}
      </div>`;
  }

  const chip = (herb, extra = '') => `<span class="chip herb-${herb}">${H[herb].icon} ${esc(H[herb].name)}${extra}</span>`;
  const cardChips = (ids) => (ids.length ? ids.map((id) => chip(herbOf(id))).join(' ') : '<i>nothing</i>');
  function wantChips(want) {
    const herbs = Object.keys(want).filter((h) => want[h] > 0);
    return herbs.length ? herbs.map((h) => chip(h, want[h] > 1 ? ` ×${want[h]}` : '')).join(' ') : '<i>nothing</i>';
  }

  // ---------- Making moves ----------

  // A wizard's move. Local and host apply it here; a client sends it to the host.
  function act(action) {
    ui.message = '';
    if (mode === 'client') return net.send({ t: 'action', action });
    const player = mode === 'local' ? ui.viewer : me;
    if (player === null || player === undefined) return;
    apply(player, action);
    tick();
  }

  // A 📺 Remote wizard's move, entered on this device for them.
  function actFor(seat, action) {
    ui.message = '';
    const result = apply(seat, action, true);
    if (result !== true) ui.message = `${game.players[seat].name}: ${result.message}`;
    if (action.type === 'offer') delete ui.relayDrafts[seat];
    tick();
  }

  function apply(player, action, quiet) {
    try {
      PP.applyAction(game, player, action);
      if (['offer', 'cancelOffer', 'accept', 'decline'].includes(action.type)) lastOfferChange = Date.now();
      if (action.type === 'offer' && ui.draft) ui.draft = null;
      return true;
    } catch (e) {
      if (!quiet && (mode === 'local' || player === me)) ui.message = e.message;
      return e;
    }
  }

  // After anything changes: let computers move, send everyone their view, redraw.
  function tick() {
    stopTimers();
    if (game) {
      const key = `${game.turnNumber}:${game.phase}`;
      if (key !== phaseKey) { phaseKey = key; lastOfferChange = Date.now(); botFailures = {}; }
      if (game.phase !== 'gameOver') scheduleBots();
    }
    if (isHost()) broadcast();
    if (mode === 'local') showLocal();
    else renderOnline();
    sendScreens();
  }

  // Give the next computer wizard that has something to do a moment, then let it act.
  function scheduleBots() {
    for (const pl of game.players) {
      if (!pl.isBot || (botFailures[pl.id] || 0) >= 3) continue;
      // Ask with a copy of the memory: this is only a peek at whether it wants to move.
      if (!Bots.nextAction(game, pl.id, { ...botMemory })) continue;
      const people = game.players.some((p) => !p.isBot);
      botTimer = setTimeout(() => runBot(pl.id), game.phase === 'trade' && people ? BOT_TRADE_DELAY : BOT_DELAY);
      return;
    }
    if (game.phase === 'trade' && game.players[game.turn].isBot) {
      const wait = game.players.some((p) => !p.isBot) ? BOT_TRADE_WAIT : BOT_TRADE_WAIT_SOLO;
      tradeTimer = setTimeout(() => runBot(game.turn, { type: 'endTrade' }), Math.max(400, lastOfferChange + wait - Date.now()));
    }
  }

  function runBot(id, forced) {
    const action = forced || Bots.nextAction(game, id, botMemory);
    if (action) {
      const result = apply(id, action);
      if (result !== true) {
        console.warn(`${game.players[id].name} could not ${action.type}:`, result.message);
        botFailures[id] = (botFailures[id] || 0) + 1;
        // Never leave an offer hanging on a computer that can't take it.
        if (action.type === 'accept') apply(id, { type: 'decline', id: action.id });
      }
    }
    tick();
  }

  // ---------- Title screen ----------

  function endScreens() {
    if (screenChannel && mode === 'local' && game) screenChannel.postMessage({ t: 'screen-ended', seat: 'all' });
  }

  function renderTitle(note = '') {
    endScreens();
    leaveOnline();
    hideOverlay();
    app.innerHTML = `
      <div class="setup">
        <h1 class="logo">🌿 Potion Patch</h1>
        <p class="tagline">Apprentice wizards grow magical herbs, haggle at the market stall, and harvest them for gold.</p>
        ${note ? `<p class="error">${esc(note)}</p>` : ''}
        <div class="menu">
          <button class="primary big" id="m-local">🎲 Play on this device</button>
          <button class="secondary big" id="m-host">🏡 Host an online game</button>
          <button class="secondary big" id="m-join">🚪 Join an online game</button>
        </div>
        <button class="link" data-rules>How to play</button>
        <a class="home-link" href="https://brodiegames.netlify.app/">🌙 Back to Game Night</a>
      </div>`;
    document.getElementById('m-local').addEventListener('click', () => renderSetup());
    document.getElementById('m-host').addEventListener('click', () => renderHostStart());
    document.getElementById('m-join').addEventListener('click', () => renderJoin());
    app.querySelector('[data-rules]').addEventListener('click', showRules);
  }

  function optionsHtml() {
    return `
      <label class="check">Game length
        <select id="passes">${Object.keys(PASS_CHOICES).map((k) => `<option value="${k}" ${+k === passes ? 'selected' : ''}>${PASS_CHOICES[k]}</option>`).join('')}</select>
      </label>
      <label class="check"><input type="checkbox" id="teaching" ${teaching ? 'checked' : ''}> Teaching mode (hints and tips)</label>`;
  }

  function bindOptions(onChange) {
    document.getElementById('passes').addEventListener('change', (e) => {
      passes = +e.target.value;
      storageSet('potionpatch.passes', String(passes));
      if (onChange) onChange();
    });
    document.getElementById('teaching').addEventListener('change', (e) => {
      teaching = e.target.checked;
      if (onChange) onChange();
    });
  }

  // ---------- Local setup ----------

  function loadSeats() {
    try {
      const saved = JSON.parse(storageGet('potionpatch.seats'));
      if (Array.isArray(saved) && saved.length >= PP.MIN_PLAYERS) return saved;
    } catch (e) { /* ignore */ }
    return [{ name: 'Player 1', isBot: false }, { name: 'Hazel', isBot: true }, { name: 'Thistlewick', isBot: true }];
  }

  let seats = loadSeats();

  const SEAT_KINDS = {
    human: '🙂 Person',
    bot: '🤖 Computer',
    remote: '📺 Remote',
  };
  const seatKind = (s) => (s.isBot ? 'bot' : s.isRemote ? 'remote' : 'human');

  function renderSetup(error = '') {
    stopTimers();
    hideOverlay();
    mode = 'local';
    game = null;
    const full = seats.length >= PP.MAX_PLAYERS;
    app.innerHTML = `
      <div class="setup">
        <h1 class="logo small">🌿 Potion Patch</h1>
        <h2>Play on this device</h2>
        <div class="seats">
          ${seats.map((s, i) => `
            <div class="seat">
              <input data-name="${i}" value="${esc(s.name)}" maxlength="16" aria-label="Player ${i + 1} name">
              <button class="toggle ${seatKind(s)}" data-toggle="${i}" title="Click to change">${SEAT_KINDS[seatKind(s)]}</button>
              <button class="icon-btn" data-remove="${i}" ${seats.length <= PP.MIN_PLAYERS ? 'disabled' : ''} aria-label="Remove">✕</button>
            </div>`).join('')}
        </div>
        <div class="row">
          <button class="secondary" data-add="human" ${full ? 'disabled' : ''}>+ Person</button>
          <button class="secondary" data-add="bot" ${full ? 'disabled' : ''}>+ Computer</button>
        </div>
        <p class="small">2–7 wizards. Trading is the heart of the game, so 3 or more is best.
          When several people share one device, a "Pass the device" screen hides each person's herbs.
          Click a player's type to switch it. <b>📺 Remote</b> players watch their own tab over a video call
          (like Google Meet) and tell you their moves; you enter them without seeing their herbs.</p>
        ${optionsHtml()}
        ${error ? `<p class="error">${esc(error)}</p>` : ''}
        <button class="primary big" id="start">Open the Garden</button>
        <button class="link" id="back">← Back</button>
      </div>`;

    app.querySelectorAll('[data-name]').forEach((el) => el.addEventListener('input', () => { seats[+el.dataset.name].name = el.value; }));
    app.querySelectorAll('[data-toggle]').forEach((el) => el.addEventListener('click', () => {
      const s = seats[+el.dataset.toggle];
      const next = { human: 'bot', bot: 'remote', remote: 'human' }[seatKind(s)];
      s.isBot = next === 'bot';
      s.isRemote = next === 'remote';
      renderSetup();
    }));
    app.querySelectorAll('[data-remove]').forEach((el) => el.addEventListener('click', () => { seats.splice(+el.dataset.remove, 1); renderSetup(); }));
    app.querySelectorAll('[data-add]').forEach((el) => el.addEventListener('click', () => {
      const bot = el.dataset.add === 'bot';
      seats.push({ name: bot ? freeBotName(seats) : `Player ${seats.length + 1}`, isBot: bot });
      renderSetup();
    }));
    bindOptions();
    document.getElementById('start').addEventListener('click', startLocalGame);
    document.getElementById('back').addEventListener('click', () => renderTitle());
  }

  function freeBotName(list) {
    const used = new Set(list.map((s) => s.name));
    return BOT_NAMES.find((n) => !used.has(n)) || 'Bot';
  }

  function newGame(players) {
    botMemory = {};
    botFailures = {};
    phaseKey = '';
    return PP.createGame({ players, teaching, passes });
  }

  function startLocalGame() {
    seats.forEach((s, i) => { s.name = s.name.trim() || (s.isBot ? 'Bot' : `Player ${i + 1}`); });
    if (!seats.some((s) => !s.isBot)) return renderSetup('At least one person needs to play.');
    if (seats.some((s) => s.isRemote) && !screenChannel) return renderSetup('This browser cannot open remote player screens. Try Chrome.');
    storageSet('potionpatch.seats', JSON.stringify(seats));
    mode = 'local';
    game = newGame(seats.map((s) => ({ name: s.name, isBot: !!s.isBot })));
    ui = { viewer: null, passTo: null, message: '', relay: seats.map((s) => !s.isBot && !!s.isRemote), relayDrafts: {}, relayPending: {} };
    ui.introPending = relaySeats().length > 0;
    if (humans().length === 1) ui.viewer = humans()[0];
    tick();
  }

  // ---------- Sharing one device ----------

  // Who should be holding the device right now.
  function wantedViewer() {
    const hs = humans();
    if (hs.length <= 1) return hs.length ? hs[0] : null;
    const current = ui.passTo !== null ? ui.passTo : ui.viewer;
    const t = game.turn;
    const here = hs.includes(t); // the active wizard is at this device
    if (game.phase === 'plant') return here ? t : current;
    if (game.phase === 'tend') {
      if (current !== null && game.players[current].pending.length) return current;
      const next = hs.find((i) => game.players[i].pending.length);
      return next !== undefined ? next : current;
    }
    if (current !== null) return current;
    return here ? t : hs[0];
  }

  function showLocal() {
    if (game.phase === 'gameOver') return renderGameOver();
    if (ui.introPending) {
      renderTable();
      return renderScreenIntro();
    }
    const want = wantedViewer();
    if (want !== ui.viewer) {
      if (multiHuman()) { ui.viewer = null; ui.passTo = want; }
      else ui.viewer = want;
    }
    renderTable();
    if (ui.viewer === null && ui.passTo !== null) {
      showOverlay(`
        <h2>🌿 Pass the device to ${nameOf(ui.passTo)}</h2>
        <p>Everyone else, no peeking at their herbs!</p>
        <button class="primary big" id="ready">I'm ${nameOf(ui.passTo)}: show my herbs</button>`);
      document.getElementById('ready').addEventListener('click', () => {
        ui.viewer = ui.passTo;
        ui.passTo = null;
        tick();
      });
    } else {
      hideOverlay();
    }
  }

  function switchViewer(i) {
    if (i === ui.viewer) return;
    ui.passTo = i;
    ui.viewer = null;
    ui.draft = null;
    tick();
  }

  // ---------- Remote wizard screens in other tabs (local mode) ----------

  function openScreen(seat) {
    window.open(`${location.pathname}?screen=${seat}`, `potionpatch-screen-${seat}`);
    setTimeout(sendScreens, 1500);
  }

  function sendScreens() {
    if (!screenChannel || mode !== 'local' || !game) return;
    relaySeats().forEach((i) => screenChannel.postMessage({ t: 'screen', seat: i, view: PP.viewFor(game, i) }));
  }

  function renderScreenIntro() {
    const remotes = relaySeats();
    showOverlay(`
      <h2>📺 Set up the remote player screen${remotes.length > 1 ? 's' : ''}</h2>
      <ol class="steps">
        <li>Click the button below. The screen opens in a <b>new tab</b>.</li>
        <li>Come back to <b>this</b> tab. This is where you play, and where you enter the remote player's moves.</li>
        <li>In Google Meet, choose <b>Present → A tab</b> and pick the tab called
          <b>“Potion Patch — ${remotes.map(nameOf).join('” / “')}'s screen”</b>.</li>
        <li><b>Don't look</b> at that tab or Meet's preview of it, because it shows their herbs!</li>
      </ol>
      <div class="row">
        ${remotes.map((i) => `<button class="secondary big" data-open-screen="${i}">📺 Open ${nameOf(i)}'s screen</button>`).join('')}
      </div>
      <button class="primary big" id="intro-done">Everyone's ready, begin!</button>
      <p class="small">You can reopen a screen anytime with the 📺 button at the top of the table.</p>`);
    overlay.querySelectorAll('[data-open-screen]').forEach((el) => el.addEventListener('click', () => openScreen(+el.dataset.openScreen)));
    document.getElementById('intro-done').addEventListener('click', () => {
      ui.introPending = false;
      tick();
    });
  }

  // A screen tab shows one remote wizard's herbs and follows the main tab.
  function startScreen(seat) {
    mode = 'screen';
    me = seat;
    game = null;
    ui = { viewer: seat, message: '' };
    document.body.classList.add('display-mode');
    renderScreenWaiting('Waiting for the game… Keep the main Potion Patch tab open.');
    if (!screenChannel) return renderScreenWaiting('This browser cannot show remote player screens. Try Chrome.');
    screenChannel.postMessage({ t: 'hello' });
  }

  function renderScreenWaiting(text) {
    hideOverlay();
    app.innerHTML = `<div class="setup"><h1 class="logo small">🌿 Potion Patch</h1><p>${esc(text)}</p></div>`;
  }

  if (screenChannel) {
    screenChannel.onmessage = (e) => {
      const msg = e.data || {};
      if (mode === 'local' && msg.t === 'hello') return sendScreens();
      if (mode !== 'screen' || (msg.seat !== me && msg.seat !== 'all')) return;
      if (msg.t === 'screen') {
        game = msg.view;
        document.title = `Potion Patch — ${game.players[me].name}'s screen`;
        renderOnline();
      } else if (msg.t === 'screen-ended') {
        game = null;
        renderScreenWaiting('The game has ended. Waiting for a new one…');
      }
    };
  }

  // ---------- Hosting online ----------

  function renderHostStart(error = '') {
    leaveOnline();
    app.innerHTML = `
      <div class="setup">
        <h1 class="logo small">🌿 Potion Patch</h1>
        <h2>Host an online game</h2>
        <p class="small">You'll get a room code to share. Keep this page open while you play: your device runs the game.</p>
        <input id="name" class="wide" maxlength="16" placeholder="Your name" value="${esc(storageGet('potionpatch.name') || '')}">
        ${error ? `<p class="error">${esc(error)}</p>` : ''}
        <button class="primary big" id="create">Create room</button>
        <button class="link" id="back">← Back</button>
      </div>`;
    document.getElementById('back').addEventListener('click', () => renderTitle());
    document.getElementById('create').addEventListener('click', () => {
      const name = document.getElementById('name').value.trim();
      if (!name) return renderHostStart('Enter your name first.');
      if (!Net.available()) return renderHostStart('Online play could not load. Check your internet connection and reload the page.');
      storageSet('potionpatch.name', name);
      startHosting(name);
    });
  }

  function startHosting(name) {
    mode = 'host';
    me = 0;
    game = null;
    roomCode = '';
    lobby = [{ name, isHost: true }];
    ui = { viewer: 0, message: '', relayDrafts: {}, relayPending: {} };
    app.innerHTML = '<div class="setup"><h2>Opening a room…</h2></div>';
    net = Net.host({
      onReady: (code) => {
        roomCode = code;
        window.onbeforeunload = () => 'Leaving will end the online game for everyone.';
        tick();
      },
      onData: hostReceive,
      onDisconnect: (conn) => {
        const seat = lobby.find((s) => s.conn === conn);
        if (seat) { seat.conn = null; tick(); }
      },
      onError: (message) => {
        if (!roomCode) renderHostStart(message);
        else console.warn(message); // wizards already connected keep playing
      },
    });
  }

  function refuse(conn, message) {
    conn.send({ t: 'refused', message });
    setTimeout(() => conn.close(), 500);
  }

  // Give a seat to a new connection, shutting the old one if it's still hanging on.
  function takeSeat(seat, conn, clientId) {
    const old = seat.conn;
    seat.conn = conn;
    if (clientId) seat.clientId = clientId;
    if (old && old !== conn) {
      try { old.close(); } catch (e) { /* already gone */ }
    }
  }

  function hostReceive(conn, msg) {
    if (!msg || typeof msg !== 'object') return;

    if (msg.t === 'join') {
      const name = String(msg.name || '').trim().slice(0, 16) || 'Wizard';
      const clientId = String(msg.clientId || '');
      const same = lobby.find((s) => s.name.toLowerCase() === name.toLowerCase());
      // A phone that drops out (screen lock, app switch, Wi-Fi blip) often
      // leaves its old connection looking open on the host for a long time,
      // so "still connected" can't be what blocks someone from coming back.
      const guestSeat = same && !same.isHost && !(same.isBot && !same.replaced);
      if (!game) {
        const sameDevice = guestSeat && clientId && same.clientId === clientId;
        const droppedOut = guestSeat && !(same.conn && same.conn.open);
        if (sameDevice || droppedOut) takeSeat(same, conn, clientId);
        else if (same) return refuse(conn, 'Someone in this room already has that name. Try another.');
        else if (lobby.length >= PP.MAX_PLAYERS) return refuse(conn, `This room is full (${PP.MAX_PLAYERS} wizards).`);
        else lobby.push({ name, conn, clientId });
      } else {
        // Mid-game, anyone who was playing can come back using the same name.
        if (!guestSeat) {
          return refuse(conn, 'This game has already started. Wizards who dropped out can rejoin with the same name.');
        }
        takeSeat(same, conn, clientId);
        if (same.replaced) {
          same.replaced = false;
          game.players[lobby.indexOf(same)].isBot = false;
        }
      }
      return tick();
    }

    if (msg.t === 'action' && game) {
      const seat = lobby.findIndex((s) => s.conn === conn);
      // Screen-only wizards' moves are entered by the host, not their device.
      if (seat < 0 || game.players[seat].isBot || lobby[seat].relay) return;
      const result = apply(seat, msg.action);
      if (result !== true) conn.send({ t: 'error', message: result.message });
      tick();
    }
  }

  function publicLobby() {
    return lobby.map((s) => ({
      name: s.name,
      isHost: !!s.isHost,
      isBot: !!s.isBot,
      replaced: !!s.replaced,
      relay: !!s.relay,
      connected: !!s.isHost || !!s.isBot || !!(s.conn && s.conn.open),
    }));
  }

  function broadcast() {
    const pub = publicLobby();
    lobby.forEach((s, i) => {
      if (!s.conn || !s.conn.open) return;
      s.conn.send({ t: 'sync', code: roomCode, you: i, lobby: pub, teaching, passes, relayed: !!s.relay, view: game ? PP.viewFor(game, i) : null });
    });
  }

  function startOnlineGame() {
    // Drop anyone who left the lobby before starting.
    lobby = lobby.filter((s) => s.isHost || s.isBot || (s.conn && s.conn.open));
    lobby.forEach((s) => { s.replaced = false; });
    game = newGame(lobby.map((s) => ({ name: s.name, isBot: !!s.isBot })));
    ui = { viewer: 0, message: '', relayDrafts: {}, relayPending: {} };
    tick();
  }

  // ---------- Joining online ----------

  function renderJoin(error = '', code) {
    leaveOnline();
    const params = new URLSearchParams(location.search);
    const prefill = code || params.get('join') || '';
    app.innerHTML = `
      <div class="setup">
        <h1 class="logo small">🌿 Potion Patch</h1>
        <h2>Join an online game</h2>
        <input id="name" class="wide" maxlength="16" placeholder="Your name" value="${esc(storageGet('potionpatch.name') || '')}">
        <input id="code" class="wide code-input" maxlength="4" placeholder="Room code" value="${esc(prefill.toUpperCase())}" autocapitalize="characters">
        ${error ? `<p class="error">${esc(error)}</p>` : ''}
        <button class="primary big" id="join">Join</button>
        <button class="link" id="back">← Back</button>
      </div>`;
    document.getElementById('back').addEventListener('click', () => renderTitle());
    document.getElementById('join').addEventListener('click', () => {
      const name = document.getElementById('name').value.trim();
      const roomInput = document.getElementById('code').value.trim().toUpperCase();
      if (!name) return renderJoin('Enter your name first.', roomInput);
      if (!/^[A-Z]{4}$/.test(roomInput)) return renderJoin('Room codes are 4 letters.', roomInput);
      if (!Net.available()) return renderJoin('Online play could not load. Check your internet connection and reload the page.', roomInput);
      storageSet('potionpatch.name', name);
      connectToRoom(name, roomInput);
    });
  }

  function connectToRoom(name, code) {
    leaveOnline();
    mode = 'client';
    lastJoin = { name, code };
    roomCode = code;
    if (!ui || ui.room !== code) ui = { viewer: null, message: '', room: code };
    app.innerHTML = `<div class="setup"><h2>Joining room ${esc(code)}…</h2></div>`;
    const conn = Net.join(code, {
      onOpen: () => conn.send({ t: 'join', name, clientId: deviceId() }),
      onData: clientReceive,
      onClose: () => { if (net === conn) renderLost(); },
      onError: (message) => {
        if (net !== conn) return;
        if (!game) renderJoin(message, code);
        else renderLost(message);
      },
    });
    net = conn;
  }

  function clientReceive(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'sync') {
      roomCode = msg.code;
      me = msg.you;
      lobby = msg.lobby;
      teaching = msg.teaching;
      passes = msg.passes;
      game = msg.view;
      ui.relayed = !!msg.relayed;
      document.body.classList.toggle('display-mode', ui.relayed);
      return renderOnline();
    }
    if (msg.t === 'error') {
      ui.message = msg.message;
      return renderOnline();
    }
    if (msg.t === 'refused') return renderJoin(msg.message, roomCode);
    if (msg.t === 'kicked') return renderTitle('The host removed you from the room.');
    if (msg.t === 'ended') return renderTitle('The host ended the game.');
  }

  function renderLost(message = '') {
    stopTimers();
    showOverlay(`
      <h2>📡 Lost connection to the host</h2>
      <p>${esc(message || 'The connection dropped. You can try to rejoin; your seat is saved.')}</p>
      <div class="row">
        <button class="primary big" id="rejoin">Rejoin</button>
        <button class="secondary big" id="menu">Main menu</button>
      </div>`);
    document.getElementById('rejoin').addEventListener('click', () => connectToRoom(lastJoin.name, lastJoin.code));
    document.getElementById('menu').addEventListener('click', () => renderTitle());
  }

  // Close any online connection. The host tells everyone the game is over first.
  function leaveOnline() {
    stopTimers();
    window.onbeforeunload = null;
    document.body.classList.remove('display-mode');
    if (net) {
      const old = net;
      net = null;
      if (mode === 'host') {
        lobby.forEach((s) => { if (s.conn && s.conn.open) s.conn.send({ t: 'ended' }); });
        setTimeout(() => old.close(), 300);
      } else {
        old.close();
      }
    }
    mode = 'local';
    game = null;
    lobby = [];
    me = null;
  }

  // ---------- Online views ----------

  function renderOnline() {
    if (!game) { hideOverlay(); return renderLobby(); }
    ui.viewer = me;
    if (game.phase === 'gameOver') return renderGameOver();
    hideOverlay();
    renderTable();
  }

  function renderLobby() {
    const host = isHost();
    const list = host ? publicLobby() : lobby;
    const link = `${location.origin}${location.pathname}?join=${roomCode}`;
    const icon = (s) => (s.isHost ? '👑' : s.isBot ? '🤖' : !s.connected ? '📴' : s.relay ? '📺' : '🟢');
    app.innerHTML = `
      <div class="setup">
        <h1 class="logo small">🌿 Potion Patch</h1>
        <div class="room-code">Room code <b>${esc(roomCode)}</b></div>
        <p class="small">Others open the game, choose <b>Join an online game</b> and enter this code, or use this link:</p>
        <div class="seat">
          <input class="link-box" readonly value="${esc(link)}" aria-label="Invite link">
          <button class="secondary" id="copy">Copy</button>
        </div>
        <h3>Wizards (${list.length}/${PP.MAX_PLAYERS})</h3>
        <div class="seats">
          ${list.map((s, i) => `
            <div class="seat lobby-seat">
              <span>${icon(s)} ${esc(s.name)}${i === me ? ' <i>(you)</i>' : ''}${!host && s.relay ? ' <i>(screen only)</i>' : ''}</span>
              ${host && i > 0 ? `
                <span class="seat-actions">
                  ${s.isBot ? '' : `<button class="tiny" data-relay="${i}" title="Switch how this wizard plays">${s.relay ? '📺 Screen only' : '🙂 Own device'}</button>`}
                  <button class="icon-btn" data-remove="${i}" aria-label="Remove">✕</button>
                </span>` : ''}
            </div>`).join('')}
        </div>
        ${host ? `
          <p class="small"><b>📺 Screen only</b>: that device just shows the wizard's herbs with numbers
            (for example, shared on a video call). They tell you their moves and you enter them here, without seeing their herbs.</p>
          <div class="row"><button class="secondary" id="add-bot" ${list.length >= PP.MAX_PLAYERS ? 'disabled' : ''}>+ Computer</button></div>
          ${optionsHtml()}
          <button class="primary big" id="start" ${list.length < PP.MIN_PLAYERS ? 'disabled' : ''}>Open the Garden</button>
          ${list.length < PP.MIN_PLAYERS ? '<p class="small">Waiting for at least one more wizard…</p>' : ''}`
        : `<p>Waiting for the host to open the garden…</p>
           <p class="small">${esc(PASS_CHOICES[passes] || '')}${teaching ? ' · teaching mode on' : ''}</p>`}
        ${ui.message ? `<p class="error">${esc(ui.message)}</p>` : ''}
        <button class="link" id="leave">Leave room</button>
      </div>`;

    document.getElementById('copy').addEventListener('click', (e) => {
      const selectIt = () => app.querySelector('.link-box').select();
      if (!navigator.clipboard) return selectIt();
      navigator.clipboard.writeText(link).then(() => { e.target.textContent = 'Copied!'; }, selectIt);
    });
    document.getElementById('leave').addEventListener('click', () => renderTitle());
    if (!host) return;
    app.querySelectorAll('[data-remove]').forEach((el) => el.addEventListener('click', () => {
      const seat = lobby[+el.dataset.remove];
      if (seat.conn && seat.conn.open) {
        seat.conn.send({ t: 'kicked' });
        const c = seat.conn;
        setTimeout(() => c.close(), 300);
      }
      lobby.splice(+el.dataset.remove, 1);
      tick();
    }));
    app.querySelectorAll('[data-relay]').forEach((el) => el.addEventListener('click', () => {
      const seat = lobby[+el.dataset.relay];
      seat.relay = !seat.relay;
      tick();
    }));
    document.getElementById('add-bot').addEventListener('click', () => {
      lobby.push({ name: freeBotName(lobby), isBot: true });
      tick();
    });
    bindOptions(broadcast);
    document.getElementById('start').addEventListener('click', startOnlineGame);
  }

  // ---------- The garden table ----------

  // What the viewer should be doing right now, in one line.
  function statusText(v) {
    if (isDisplay()) return displayStatus(v);
    const t = game.turn;
    const active = game.players[t];
    const mine = v === t;
    const pv = v !== null ? game.players[v] : null;
    if (game.phase === 'plant') {
      if (!mine && isRelay(t)) return `${nameOf(t)} is planting. Enter their move in their 📺 panel below.`;
      if (!mine) return `${nameOf(t)} is planting from their hand.`;
      const front = pv.hand[0];
      if (!front) return 'Your hand is empty. Open the market stall.';
      const where = PP.plantableFields(pv, front.herb).length ? 'Click a glowing plot.' : 'No plot can take it: harvest a plot first.';
      if (game.planted === 0) return `Plant the first herb in your hand: <b>${H[front.herb].icon} ${H[front.herb].name}</b>. ${where}`;
      return `You may plant your next herb too (<b>${H[front.herb].icon} ${H[front.herb].name}</b>), or open the market stall.`;
    }
    if (game.phase === 'trade') {
      if (mine) return 'Your market stall is open! Trade the market herbs or anything in your hand, then close the stall.';
      return `${nameOf(t)}'s market stall is open. Make ${esc(active.name)} an offer!`;
    }
    if (game.phase === 'tend') {
      if (pv && pv.pending.length) {
        const now = plantingNow(v);
        if (!PP.plantableFields(pv, now.herb).length) return `No plot can take <b>${H[now.herb].icon} ${H[now.herb].name}</b>: harvest a plot to make room.`;
        return 'Plant your new herbs: pick one, then click a glowing plot.';
      }
      const waiting = game.players.filter((p) => p.pending.length).map((p) => esc(p.name));
      return `Waiting for ${waiting.join(', ')} to plant their new herbs.`;
    }
    return '';
  }

  // A 📺 Remote wizard's screen: what to say out loud to whoever runs the game.
  function displayStatus(v) {
    const t = game.turn;
    const pv = game.players[v];
    const say = (text) => `<span class="say">🗣️ Say: <b>${text}</b></span>`;
    if (game.phase === 'plant') {
      if (v !== t) return `${nameOf(t)} is planting from their hand.`;
      const front = pv.hand[0];
      if (!front) return `<span class="your-turn">Your turn!</span><br>Your hand is empty. ${say('“Open my stall”')}`;
      const herb = `${H[front.herb].icon} ${H[front.herb].name}`;
      if (game.planted === 0) return `<span class="your-turn">Your turn!</span><br>Plant your herb number 1 (${herb}). ${say('“Plant in plot 1” (or plot 2…)')}`;
      return `You may plant your next herb too (${herb}). ${say('“Plant in plot …”')} or ${say('“Open my stall”')}`;
    }
    if (game.phase === 'trade') {
      const mine = game.offers.some((o) => PP.canAccept(game, o, v));
      const answer = mine ? `<br>Someone made you an offer! ${say('“Yes to …” or “No to …”')}` : '';
      if (v === t) return `<span class="your-turn">Your stall is open!</span><br>Offer trades, like ${say('“Give my herb 3 to Hazel for a Moonpetal”')}. When you're done: ${say('“Close my stall”')}${answer}`;
      return `${nameOf(t)}'s stall is open. Make an offer, like ${say(`“Give my herb 2 to ${esc(game.players[t].name)} for their Starlily”`)}${answer}`;
    }
    if (game.phase === 'tend') {
      if (pv.pending.length) return `Plant your new herbs. ${say('“Plant the Moonpetal in plot 2”')}`;
      return `Waiting for ${game.players.filter((p) => p.pending.length).map((p) => esc(p.name)).join(', ')} to plant their new herbs.`;
    }
    return '';
  }

  function teachingTip(v) {
    if (!game.teaching || v === null) return '';
    const pv = game.players[v];
    if (game.phase === 'plant' && v === game.turn) {
      if (game.planted === 1) return 'Tip: plant the second herb only if it matches a plot or fills an empty one. Otherwise you may have to dig up a plot early.';
      return 'Tip: herbs must be planted in the order you got them. Plan ahead for what\'s coming next in your hand!';
    }
    if (game.phase === 'trade') {
      if (v === game.turn) return 'Tip: give away market herbs that don\'t match your plots, so you don\'t have to plant them. Anything left on the stall is yours to plant.';
      return 'Tip: every herb you trade for gets planted right away, so ask for ones that match your plots. Trading away herbs near the front of your hand clears the way.';
    }
    if (game.phase === 'tend' && pv.pending.length) return 'Tip: if no plot fits, harvest one. A plot\'s coins come from the plants on its card ladder.';
    return '';
  }

  // The herb the viewer is about to plant, if any: { herb, source }.
  function plantingNow(v) {
    if (v === null) return null;
    const pv = game.players[v];
    if (game.phase === 'plant' && v === game.turn && game.planted < 2 && pv.hand[0]) return { herb: pv.hand[0].herb, source: 'hand' };
    if (game.phase === 'tend' && pv.pending.length) {
      const sel = pv.pending.find((c) => c.id === ui.pendingSel) || pv.pending[0];
      ui.pendingSel = sel.id;
      return { herb: sel.herb, source: 'pending', cardId: sel.id };
    }
    return null;
  }

  function fieldHtml(player, f, i, targets) {
    const target = targets.includes(i) ? 'target' : '';
    const label = `<div class="plot-label">Plot ${i + 1}</div>`;
    if (!f) return `<div class="plot empty ${target}" data-field="${i}">${label}<span>Empty plot</span></div>`;
    const n = f.cards.length;
    const coins = PP.coinsFor(f.herb, n);
    const next = PP.nextCoinAt(f.herb, n);
    const problem = PP.harvestProblem(player, i);
    return `
      <div class="plot ${target}" data-field="${i}">
        ${label}
        ${cardHtml(f.herb, { extraClass: n > 1 ? 'stacked' : '', badge: `×${n}` })}
        <div class="plot-info">Worth <b>${coins}🪙</b>${next ? `<br>${next - n} more for ${coins + 1}🪙` : '<br>Fully grown!'}</div>
        ${isDisplay() ? '' : `<button class="tiny" data-harvest="${i}" ${problem ? `disabled title="${esc(problem)}"` : ''}>Harvest +${coins}🪙</button>`}
      </div>`;
  }

  function opponentHtml(p) {
    const host = isHost();
    const seat = host ? lobby[p.id] : (mode === 'client' ? lobby[p.id] : null);
    const offline = seat && !seat.isHost && !seat.isBot && !(host ? (seat.conn && seat.conn.open) : seat.connected);
    let takeover = '';
    if (host && seat && !seat.isHost && !(seat.isBot && !seat.replaced)) {
      if (seat.replaced) takeover = `<button class="tiny" data-unreplace="${p.id}">🙂 Give their seat back</button>`;
      else if (offline) takeover = `<button class="tiny" data-replace="${p.id}">🤖 Let a computer play</button>`;
    }
    return `
      <div class="opp ${p.id === game.turn ? 'active' : ''}">
        <div class="opp-head">
          <b>${p.id === game.turn ? '⭐ ' : ''}${esc(p.name)}</b>${p.isBot ? ' 🤖' : ''}${offline ? ' 📴' : ''}
          <span class="opp-stats">🪙 ${p.coins} · 🃏 ${p.hand.length}</span>
        </div>
        <div class="mini-fields">
          ${p.fields.map((f) => (f
            ? `<span class="mini herb-${f.herb}" title="${esc(H[f.herb].name)}: worth ${PP.coinsFor(f.herb, f.cards.length)}🪙">${H[f.herb].icon} ×${f.cards.length}</span>`
            : '<span class="mini empty">empty</span>')).join('')}
        </div>
        ${p.pending.length ? `<div class="small">To plant: ${p.pending.map((c) => H[c.herb].icon).join(' ')}</div>` : ''}
        ${takeover}
      </div>`;
  }

  function stallHtml(v) {
    const top = game.discard[game.discard.length - 1];
    const deck = PP.deckSize(game);
    const market = game.phase === 'trade' && game.market.length
      ? game.market.map((c) => cardHtml(c.herb)).join('')
      : `<div class="stall-empty">${game.phase === 'trade' ? 'The stall is empty' : 'The stall opens after planting'}</div>`;
    return `
      <div class="stall">
        <div class="pile">
          <div class="card back">🌿</div>
          <div class="small">Seed pile: ${deck}<br>Pass ${game.pass} of ${game.passes}</div>
        </div>
        <div class="market">
          <div class="market-title">🏪 ${nameOf(game.turn)}'s market stall</div>
          <div class="market-cards">${market}</div>
        </div>
        <div class="pile">
          ${top ? cardHtml(top.herb, { extraClass: 'compost' }) : '<div class="card back empty-pile">♻️</div>'}
          <div class="small">Compost: ${game.discard.length}</div>
        </div>
      </div>`;
  }

  function offerHtml(o, v) {
    const to = o.to === null ? 'anyone' : nameOf(o.to);
    let buttons = '';
    if (isDisplay()) {
      if (PP.canAccept(game, o, v)) buttons = '<b class="say">For you! Say yes or no</b>';
    } else if (v !== null && PP.canAccept(game, o, v)) {
      const able = !!PP.pickWanted(game, v, o.want);
      buttons = `
        <button class="primary tiny" data-accept="${o.id}" ${able ? '' : `disabled title="You don't have ${esc(PP.wantLabel(o.want))}"`}>Accept</button>
        <button class="tiny" data-decline="${o.id}">No thanks</button>`;
    } else if (o.from === v) {
      buttons = `<button class="tiny" data-cancel="${o.id}">Withdraw</button>`;
    }
    return `
      <div class="offer ${o.from === v ? 'mine' : ''} ${v !== null && PP.canAccept(game, o, v) ? 'for-me' : ''}">
        <div><b>${nameOf(o.from)}</b> → ${to}</div>
        <div class="offer-body">gives ${cardChips(o.give)} <span class="for">for</span> ${wantChips(o.want)}</div>
        <div class="offer-buttons">${buttons}</div>
      </div>`;
  }

  function draftFor(v) {
    const key = `${game.turnNumber}:${v}`;
    if (!ui.draft || ui.draft.key !== key) ui.draft = { key, give: [], want: {}, to: null };
    const pool = new Set(PP.tradeable(game, v).map((c) => c.id));
    ui.draft.give = ui.draft.give.filter((id) => pool.has(id));
    return ui.draft;
  }

  function tradePanelHtml(v) {
    const t = game.turn;
    const offers = game.offers.length
      ? game.offers.map((o) => offerHtml(o, v)).join('')
      : '<p class="small">No offers yet.</p>';
    let builder = '';
    if (isDisplay()) {
      builder = '<p class="small">Tell the game runner your offers by herb number, like “my herb 3 for a Moonpetal”.</p>';
    } else if (v !== null) {
      const d = draftFor(v);
      const pv = game.players[v];
      const pool = v === t
        ? game.market.map((c) => ({ c, where: 'stall' })).concat(pv.hand.map((c, k) => ({ c, where: k === 0 ? 'hand · front' : `hand · ${k + 1}` })))
        : pv.hand.map((c, k) => ({ c, where: k === 0 ? 'front' : `#${k + 1}` }));
      builder = `
        <div class="builder">
          <h4>Make an offer ${v === t
            ? `to <select id="offer-to"><option value="">anyone</option>${game.players.filter((p) => p.id !== t).map((p) => `<option value="${p.id}" ${d.to === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>`
            : `to ${nameOf(t)}`}</h4>
          <div class="builder-row"><span class="label">You give</span>
            <div class="give-list">
              ${pool.length ? pool.map(({ c, where }) => `
                <button class="give ${d.give.includes(c.id) ? 'on' : ''} herb-${c.herb}" data-give="${c.id}">
                  ${H[c.herb].icon} ${esc(H[c.herb].name)}<small>${where}</small>
                </button>`).join('') : '<i class="small">nothing to give</i>'}
            </div>
          </div>
          <div class="builder-row"><span class="label">You want</span>
            <div class="want-list">
              ${PP.HERB_ORDER.map((h) => `
                <span class="want herb-${h} ${d.want[h] ? 'on' : ''}">
                  <button class="tiny" data-want-minus="${h}" ${d.want[h] ? '' : 'disabled'} aria-label="Fewer ${H[h].name}">−</button>
                  <span title="${H[h].name}">${H[h].icon}${d.want[h] ? ` ${d.want[h]}` : ''}</span>
                  <button class="tiny" data-want-plus="${h}" aria-label="More ${H[h].name}">+</button>
                </span>`).join('')}
            </div>
          </div>
          <div class="row">
            <button class="primary" id="send-offer" ${d.give.length || Object.keys(d.want).length ? '' : 'disabled'}>Send offer</button>
            ${v === t ? '<button class="secondary" id="end-trade">Close the stall ✔</button>' : ''}
          </div>
          ${v === t ? '<p class="small">Asking for nothing in return is a gift. Herbs still on the stall when you close it go to you to plant.</p>' : ''}
        </div>`;
    }
    return `
      <section class="trade-panel">
        <h3>🤝 Trading</h3>
        <div class="offers">${offers}</div>
        ${builder}
      </section>`;
  }

  function gardenHtml(v) {
    const pv = game.players[v];
    const now = plantingNow(v);
    const targets = now ? PP.plantableFields(pv, now.herb) : [];
    const display = isDisplay();
    const canBuy = pv.fields.length < 3 && !display;
    const doneBtn = !display && game.phase === 'plant' && v === game.turn && (game.planted >= 1 || !pv.hand.length)
      ? `<button class="primary" id="done-planting">${pv.hand.length ? 'Stop planting & open the stall' : 'Open the stall'}</button>` : '';
    return `
      <section class="garden">
        <div class="garden-head">
          <h3>${multiHuman() ? `${nameOf(v)}'s garden` : display ? `${nameOf(v)}'s garden` : 'Your garden'}</h3>
          <span class="coins">🪙 ${pv.coins} coin${pv.coins === 1 ? '' : 's'}</span>
          ${canBuy ? `<button class="tiny" id="buy-plot" ${pv.coins < PP.PLOT_COST ? `disabled title="Costs ${PP.PLOT_COST} coins"` : ''}>Buy a third plot (${PP.PLOT_COST}🪙)</button>` : ''}
        </div>
        <div class="fields">${pv.fields.map((f, i) => fieldHtml(pv, f, i, targets)).join('')}</div>
        ${doneBtn ? `<div class="row">${doneBtn}</div>` : ''}
        ${pv.pending.length ? `
          <h4>To plant now</h4>
          <div class="hand pending">
            ${pv.pending.map((c) => cardHtml(c.herb, { extraClass: `pick ${now && now.cardId === c.id ? 'selected' : ''}`, attrs: `data-pending="${c.id}"` })).join('')}
          </div>` : ''}
        <h4>Your hand <span class="small">(front on the left · you can't rearrange it)</span></h4>
        <div class="hand">
          ${pv.hand.length ? pv.hand.map((c, k) => cardHtml(c.herb, {
            extraClass: k === 0 ? 'front' : '',
            badge: display ? String(k + 1) : k === 0 ? 'Next' : '',
          })).join('') : '<p class="small">Your hand is empty.</p>'}
        </div>
      </section>`;
  }

  // ---------- Entering a 📺 Remote wizard's moves ----------

  // Their offer being put together. Hand herbs are picked by number (face down);
  // stall herbs are public. Starts over when their turn or hand changes.
  function relayDraft(i) {
    const p = game.players[i];
    const key = `${game.turnNumber}:${p.hand.length}`;
    if (!ui.relayDrafts[i] || ui.relayDrafts[i].key !== key) ui.relayDrafts[i] = { key, give: [], want: {}, to: null };
    const d = ui.relayDrafts[i];
    d.give = d.give.filter((g) => (g.startsWith('s:') ? game.market.some((c) => `s:${c.id}` === g) : +g.slice(2) < p.hand.length));
    return d;
  }

  function relayPanelHtml(i) {
    const p = game.players[i];
    const t = game.turn;
    const seat = `data-seat="${i}"`;
    const plotButtons = (attr) => p.fields.map((f, k) => `
      <button class="secondary" ${attr}="${k}" ${seat}>Plot ${k + 1} ${f ? `${H[f.herb].icon}×${f.cards.length}` : '(empty)'}</button>`).join('');
    const parts = [];

    if (game.phase === 'plant' && t === i) {
      if (p.hand.length && game.planted < 2) {
        parts.push(`<div class="relay-row"><span class="label">Plant herb 1 in</span>${plotButtons('data-r-plant')}</div>`);
      }
      if (game.planted >= 1 || !p.hand.length) parts.push(`<div class="row"><button class="primary" data-r-done ${seat}>Open their stall</button></div>`);
    }

    if (game.phase === 'tend' && p.pending.length) {
      const sel = p.pending.find((c) => c.id === ui.relayPending[i]) || p.pending[0];
      parts.push(`
        <div class="relay-row"><span class="label">Plant</span>
          ${p.pending.map((c) => `<button class="give herb-${c.herb} ${c === sel ? 'on' : ''}" data-r-pick="${c.id}" ${seat}>${H[c.herb].icon} ${H[c.herb].name}</button>`).join('')}
        </div>
        <div class="relay-row"><span class="label">in</span>${plotButtons('data-r-plant-pending')}</div>`);
    }

    if (game.phase === 'trade') {
      const theirs = game.offers.filter((o) => PP.canAccept(game, o, i) || o.from === i);
      if (theirs.length) {
        parts.push(`<div class="offers">${theirs.map((o) => `
          <div class="offer">
            <div><b>${nameOf(o.from)}</b> → ${o.to === null ? 'anyone' : nameOf(o.to)}</div>
            <div class="offer-body">gives ${cardChips(o.give)} <span class="for">for</span> ${wantChips(o.want)}</div>
            <div class="offer-buttons">${o.from === i
              ? `<button class="tiny" data-r-cancel="${o.id}" ${seat}>Withdraw</button>`
              : `<button class="primary tiny" data-r-accept="${o.id}" ${seat}>They say yes</button>
                 <button class="tiny" data-r-decline="${o.id}" ${seat}>They say no</button>`}</div>
          </div>`).join('')}</div>`);
      }
      const d = relayDraft(i);
      const stall = i === t ? game.market.map((c) => `
        <button class="give herb-${c.herb} ${d.give.includes(`s:${c.id}`) ? 'on' : ''}" data-r-give="s:${c.id}" ${seat}>${H[c.herb].icon} ${H[c.herb].name}<small>stall</small></button>`).join('') : '';
      const hand = p.hand.map((c, k) => `
        <button class="give face-down ${d.give.includes(`h:${k}`) ? 'on' : ''}" data-r-give="h:${k}" ${seat}><b>${k + 1}</b><small>herb ${k + 1}</small></button>`).join('');
      parts.push(`
        <div class="builder">
          <h4>Their offer ${i === t
            ? `to <select data-r-to ${seat}><option value="">anyone</option>${game.players.filter((o) => o.id !== t).map((o) => `<option value="${o.id}" ${d.to === o.id ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select>`
            : `to ${nameOf(t)}`}</h4>
          <div class="builder-row"><span class="label">They give</span><div class="give-list">${stall}${hand || (stall ? '' : '<i class="small">nothing to give</i>')}</div></div>
          <div class="builder-row"><span class="label">They want</span>
            <div class="want-list">
              ${PP.HERB_ORDER.map((h) => `
                <span class="want herb-${h} ${d.want[h] ? 'on' : ''}">
                  <button class="tiny" data-r-want-minus="${h}" ${seat} ${d.want[h] ? '' : 'disabled'} aria-label="Fewer ${H[h].name}">−</button>
                  <span title="${H[h].name}">${H[h].icon}${d.want[h] ? ` ${d.want[h]}` : ''}</span>
                  <button class="tiny" data-r-want-plus="${h}" ${seat} aria-label="More ${H[h].name}">+</button>
                </span>`).join('')}
            </div>
          </div>
          <div class="row">
            <button class="primary" data-r-send ${seat} ${d.give.length || Object.keys(d.want).length ? '' : 'disabled'}>Send their offer</button>
            ${i === t ? `<button class="secondary" data-r-end ${seat}>Close their stall ✔</button>` : ''}
          </div>
        </div>`);
    }

    const harvests = p.fields.map((f, k) => (f ? `<button class="tiny" data-r-harvest="${k}" ${seat} ${PP.harvestProblem(p, k) ? 'disabled' : ''}>Harvest plot ${k + 1} (+${PP.coinsFor(f.herb, f.cards.length)}🪙)</button>` : '')).join('');
    const buy = p.fields.length < 3 ? `<button class="tiny" data-r-buy ${seat} ${p.coins < PP.PLOT_COST ? 'disabled' : ''}>Buy plot 3 (${PP.PLOT_COST}🪙)</button>` : '';
    return `
      <section class="relay-panel">
        <h3>📺 ${nameOf(i)}'s moves <span class="small">· 🪙 ${p.coins} · ${plural(p.hand.length, 'herb')} in hand (hidden)</span></h3>
        ${parts.join('') || '<p class="small">Nothing to do right now.</p>'}
        <div class="relay-row extra">${harvests}${buy}</div>
      </section>`;
  }

  function bindRelayPanels() {
    const on = (sel, fn) => app.querySelectorAll(sel).forEach((el) => el.addEventListener('click', () => fn(el, +el.dataset.seat)));
    on('[data-r-plant]', (el, i) => actFor(i, { type: 'plant', field: +el.dataset.rPlant }));
    on('[data-r-done]', (el, i) => actFor(i, { type: 'donePlanting' }));
    on('[data-r-pick]', (el, i) => { ui.relayPending[i] = el.dataset.rPick; renderTable(); });
    on('[data-r-plant-pending]', (el, i) => {
      const p = game.players[i];
      const sel = p.pending.find((c) => c.id === ui.relayPending[i]) || p.pending[0];
      actFor(i, { type: 'plantPending', cardId: sel.id, field: +el.dataset.rPlantPending });
    });
    on('[data-r-harvest]', (el, i) => actFor(i, { type: 'harvest', field: +el.dataset.rHarvest }));
    on('[data-r-buy]', (el, i) => actFor(i, { type: 'buyPlot' }));
    on('[data-r-accept]', (el, i) => actFor(i, { type: 'accept', id: +el.dataset.rAccept }));
    on('[data-r-decline]', (el, i) => actFor(i, { type: 'decline', id: +el.dataset.rDecline }));
    on('[data-r-cancel]', (el, i) => actFor(i, { type: 'cancelOffer', id: +el.dataset.rCancel }));
    on('[data-r-end]', (el, i) => actFor(i, { type: 'endTrade' }));
    on('[data-r-give]', (el, i) => {
      const d = relayDraft(i);
      const g = el.dataset.rGive;
      d.give = d.give.includes(g) ? d.give.filter((x) => x !== g) : d.give.concat(g);
      renderTable();
    });
    on('[data-r-want-plus]', (el, i) => { const d = relayDraft(i); const h = el.dataset.rWantPlus; d.want[h] = (d.want[h] || 0) + 1; renderTable(); });
    on('[data-r-want-minus]', (el, i) => {
      const d = relayDraft(i);
      const h = el.dataset.rWantMinus;
      d.want[h] = (d.want[h] || 0) - 1;
      if (d.want[h] <= 0) delete d.want[h];
      renderTable();
    });
    app.querySelectorAll('[data-r-to]').forEach((el) => el.addEventListener('change', () => {
      relayDraft(+el.dataset.seat).to = el.value === '' ? null : +el.value;
    }));
    on('[data-r-send]', (el, i) => {
      const p = game.players[i];
      const d = relayDraft(i);
      const give = d.give.map((g) => (g.startsWith('s:') ? g.slice(2) : p.hand[+g.slice(2)].id));
      actFor(i, { type: 'offer', to: i === game.turn ? d.to : game.turn, give, want: d.want });
    });
  }

  // A redraw in the middle of a click (or while a dropdown is open) would swallow it,
  // so redraws wait until the pointer is released or the dropdown is closed.
  let pointerDown = false;
  let redrawWaiting = false;
  const pickingFromList = () => document.activeElement && document.activeElement.tagName === 'SELECT' && app.contains(document.activeElement);
  function flushRedraw() {
    if (!redrawWaiting || pointerDown || pickingFromList()) return;
    redrawWaiting = false;
    if (game && game.phase !== 'gameOver' && app.querySelector('.table')) renderTable();
  }
  document.addEventListener('pointerdown', () => { pointerDown = true; }, true);
  document.addEventListener('pointerup', () => { pointerDown = false; setTimeout(flushRedraw, 0); }, true);
  document.addEventListener('pointercancel', () => { pointerDown = false; setTimeout(flushRedraw, 0); }, true);
  document.addEventListener('focusout', () => setTimeout(flushRedraw, 0), true);

  function renderTable() {
    if ((pointerDown || pickingFromList()) && app.querySelector('.table')) {
      redrawWaiting = true;
      return;
    }
    redrawWaiting = false;
    const v = ui.viewer;
    const others = game.players.filter((p) => p.id !== v);
    const switcher = multiHuman() && game.phase === 'trade'
      ? `<div class="switcher small">Someone else want to trade?
          ${humans().filter((i) => i !== v).map((i) => `<button class="tiny" data-switch="${i}">🔄 ${nameOf(i)}</button>`).join('')}</div>`
      : '';
    const tip = teachingTip(v);
    app.innerHTML = `
      <div class="table">
        <div class="topbar">
          <span class="logo tiny-logo">🌿 Potion Patch</span>
          ${mode === 'host' || mode === 'client' ? `<span class="small">Room ${esc(roomCode)}</span>` : ''}
          <div class="top-actions">
            ${mode === 'local' && relaySeats().length ? '<button class="tiny" id="screens">📺 Screens</button>' : ''}
            <button class="tiny" data-rules>How to play</button>
            ${mode === 'screen' ? '' : `<button class="tiny" id="menu">${mode === 'local' ? 'Menu' : 'Leave'}</button>`}
          </div>
        </div>
        <div class="status">${statusText(v)}</div>
        ${tip ? `<div class="tip">${tip}</div>` : ''}
        ${ui.message ? `<p class="message">${esc(ui.message)}</p>` : ''}
        <div class="opponents">${others.map(opponentHtml).join('')}</div>
        ${stallHtml(v)}
        ${game.phase === 'trade' ? tradePanelHtml(v) : ''}
        ${relaySeats().map(relayPanelHtml).join('')}
        ${switcher}
        ${v !== null ? gardenHtml(v) : ''}
        <section class="log">
          ${game.log.slice(-6).reverse().map((l) => `<div>${esc(l)}</div>`).join('')}
        </section>
      </div>`;
    bindTable(v);
  }

  function bindTable(v) {
    const on = (sel, fn) => app.querySelectorAll(sel).forEach((el) => el.addEventListener('click', (e) => fn(el, e)));
    on('[data-rules]', showRules);
    if (isDisplay()) return; // a remote wizard's screen only shows the game
    bindRelayPanels();
    on('#screens', () => { ui.introPending = true; tick(); });
    document.getElementById('menu').addEventListener('click', () => {
      if (mode === 'host' && !confirm('Leave the game? It will end for everyone.')) return;
      if (mode === 'local' && !confirm('Quit this game and go back to the menu?')) return;
      renderTitle();
    });
    on('[data-switch]', (el) => switchViewer(+el.dataset.switch));
    on('[data-replace]', (el) => {
      const i = +el.dataset.replace;
      lobby[i].replaced = true;
      game.players[i].isBot = true;
      tick();
    });
    on('[data-unreplace]', (el) => {
      const i = +el.dataset.unreplace;
      lobby[i].replaced = false;
      game.players[i].isBot = false;
      tick();
    });
    if (v === null) return;

    const now = plantingNow(v);
    on('.plot.target', (el) => {
      const field = +el.dataset.field;
      if (now.source === 'hand') act({ type: 'plant', field });
      else act({ type: 'plantPending', cardId: now.cardId, field });
    });
    on('[data-harvest]', (el, e) => {
      e.stopPropagation();
      act({ type: 'harvest', field: +el.dataset.harvest });
    });
    on('[data-pending]', (el) => { ui.pendingSel = el.dataset.pending; renderAgain(); });
    on('#buy-plot', () => act({ type: 'buyPlot' }));
    on('#done-planting', () => act({ type: 'donePlanting' }));

    // Trading
    on('[data-accept]', (el) => act({ type: 'accept', id: +el.dataset.accept }));
    on('[data-decline]', (el) => act({ type: 'decline', id: +el.dataset.decline }));
    on('[data-cancel]', (el) => act({ type: 'cancelOffer', id: +el.dataset.cancel }));
    if (game.phase !== 'trade') return;
    const d = draftFor(v);
    const to = document.getElementById('offer-to');
    if (to) to.addEventListener('change', () => { d.to = to.value === '' ? null : +to.value; });
    on('[data-give]', (el) => {
      const id = el.dataset.give;
      d.give = d.give.includes(id) ? d.give.filter((x) => x !== id) : d.give.concat(id);
      renderAgain();
    });
    on('[data-want-plus]', (el) => { const h = el.dataset.wantPlus; d.want[h] = (d.want[h] || 0) + 1; renderAgain(); });
    on('[data-want-minus]', (el) => {
      const h = el.dataset.wantMinus;
      d.want[h] = (d.want[h] || 0) - 1;
      if (d.want[h] <= 0) delete d.want[h];
      renderAgain();
    });
    on('#send-offer', () => act({ type: 'offer', to: v === game.turn ? d.to : game.turn, give: d.give, want: d.want }));
    on('#end-trade', () => act({ type: 'endTrade' }));
  }

  // Redraw without letting anyone move (for picking things on screen).
  function renderAgain() {
    renderTable();
  }

  // ---------- Game over ----------

  function renderGameOver() {
    hideOverlay();
    const f = game.final;
    const winners = f.winners.map(nameOf);
    const host = isHost();
    app.innerHTML = `
      <div class="setup">
        <h1 class="logo small">🌿 Potion Patch</h1>
        <h2>🏆 ${winners.join(' & ')} ${winners.length > 1 ? 'share the harvest crown!' : 'wins the harvest crown!'}</h2>
        <p class="small">Every plot still growing was harvested at the end.</p>
        <table class="scores">
          <tr><th></th><th>Wizard</th><th>Coins</th></tr>
          ${f.ranking.map((r, k) => `<tr class="${f.winners.includes(r.id) ? 'win' : ''}"><td>${k + 1}</td><td>${esc(r.name)}</td><td>🪙 ${r.coins}</td></tr>`).join('')}
        </table>
        <div class="row">
          ${mode === 'local' ? '<button class="primary big" id="again">Play again</button>' : ''}
          ${host ? '<button class="primary big" id="again">New game, same wizards</button>' : ''}
          ${mode === 'client' ? '<p>Waiting for the host to start a new game…</p>' : ''}
          ${mode === 'screen' ? '' : '<button class="secondary big" id="menu">Main menu</button>'}
        </div>
      </div>`;
    const again = document.getElementById('again');
    if (again) again.addEventListener('click', () => (mode === 'local' ? startLocalGame() : startOnlineGame()));
    const menu = document.getElementById('menu');
    if (menu) menu.addEventListener('click', () => renderTitle());
  }

  // ---------- Rules ----------

  function showRules() {
    const ladder = PP.HERB_ORDER.map((h) => `
      <tr><td>${H[h].icon} ${H[h].name}</td><td>${H[h].count}</td><td>${H[h].pay.map((n, k) => `${n}→${k + 1}🪙`).join(' · ')}</td></tr>`).join('');
    rulesLayer.innerHTML = `
      <div class="panel rules">
        <h2>🌿 How to play Potion Patch</h2>
        <p>You're an apprentice wizard with two garden plots. Grow magical herbs, harvest them for gold coins,
          and finish the season with the most coins.</p>
        <h3>The golden rule</h3>
        <p>Your hand stays in the order you got it. <b>You can never rearrange it.</b> You always plant from the front,
          and new herbs go to the back.</p>
        <h3>Plots</h3>
        <p>Each plot grows one kind of herb at a time. To plant something different, you must harvest a plot first.
          You can harvest at any time, but a <b>lone sprout</b> (a plot with just one plant) can't be harvested
          while another of your plots has more. You can buy a third plot for ${PP.PLOT_COST} coins.</p>
        <h3>Your turn</h3>
        <ol>
          <li><b>Plant.</b> Plant the first herb in your hand. You may then plant the next one too.</li>
          <li><b>Market stall.</b> Two herbs are flipped onto your stall. Now everyone trades with you: you can trade the
            stall herbs and anything in your hand. Other wizards can trade any herbs from their hands
            (not just the front!), but only with you. Gifts are allowed.</li>
          <li><b>Tend.</b> When you close the stall, you keep whatever is left on it. Everyone plants the herbs they
            got, right away, harvesting plots if needed.</li>
          <li><b>Draw.</b> Draw 3 herbs to the back of your hand.</li>
        </ol>
        <h3>Harvesting</h3>
        <p>Each herb card shows a coin ladder. A plot of 6 Mossbloom pays 2 coins; rarer herbs pay sooner.
          Coins come out of the harvested plants themselves, and the rest go to the compost heap.</p>
        <table class="ladder-table"><tr><th>Herb</th><th>In deck</th><th>Plants → coins</th></tr>${ladder}</table>
        <h3>End of the season</h3>
        <p>When the seed pile runs out, the compost heap is shuffled into a new one. After the last pass
          (1, 2 or 3, chosen at the start), the game ends. Everyone harvests their plots, and the richest wizard wins.</p>
        <button class="primary big" id="close-rules">Got it!</button>
      </div>`;
    rulesLayer.classList.remove('hidden');
    document.getElementById('close-rules').addEventListener('click', () => {
      rulesLayer.classList.add('hidden');
      rulesLayer.innerHTML = '';
    });
  }

  // ---------- Start ----------

  const params = new URLSearchParams(location.search);
  if (params.has('screen')) startScreen(+params.get('screen'));
  else if (params.get('join')) renderJoin();
  else renderTitle();
})();
