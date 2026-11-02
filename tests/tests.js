// Rules checks. Open tests/tests.html in a browser to run them.

(function () {
  'use strict';
  const results = [];
  function test(name, fn) {
    try { fn(); results.push({ name, ok: true }); }
    catch (e) { results.push({ name, ok: false, error: e.message }); }
  }
  function eq(actual, expected, msg) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(`${msg || 'Expected'} ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
  }
  function throws(fn, msg) {
    try { fn(); } catch (e) { return; }
    throw new Error(msg || 'Expected an error');
  }

  // A seeded random, so games come out the same every run.
  function seeded(seed) {
    let s = seed;
    return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  }
  let ids = 0;
  const card = (herb) => ({ id: `${herb}-t${++ids}`, herb });
  const game = (n = 3, opts = {}) => PP.createGame({
    players: Array.from({ length: n }, (_, i) => ({ name: `P${i}`, isBot: !!opts.bots })),
    random: seeded(opts.seed || 7),
    passes: opts.passes,
  });
  const field = (herb, n) => ({ herb, cards: Array.from({ length: n }, () => card(herb)) });

  test('Deck has 120 herbs with unique ids', () => {
    const deck = PP.buildDeck();
    eq(deck.length, 120);
    eq(new Set(deck.map((c) => c.id)).size, 120);
  });

  test('Everyone starts with 5 herbs and two empty plots', () => {
    const g = game(4);
    g.players.forEach((p) => { eq(p.hand.length, 5); eq(p.fields, [null, null]); });
    eq(g.deck.length, 120 - 20);
  });

  test('Coin ladder', () => {
    eq(PP.coinsFor('mossbloom', 3), 0);
    eq(PP.coinsFor('mossbloom', 4), 1);
    eq(PP.coinsFor('mossbloom', 9), 3);
    eq(PP.coinsFor('mossbloom', 15), 4);
    eq(PP.coinsFor('starlily', 2), 1);
    eq(PP.coinsFor('starlily', 8), 3);
    eq(PP.nextCoinAt('frostleaf', 3), 5);
    eq(PP.nextCoinAt('starlily', 4), null);
  });

  test('Must plant the front herb, into a matching or empty plot', () => {
    const g = game();
    const p = g.players[0];
    p.hand = [card('moonpetal'), card('emberroot'), card('frostleaf')];
    p.fields = [field('starlily', 2), null];
    throws(() => PP.plantFromHand(g, 0, 0), 'planted into a plot growing something else');
    PP.plantFromHand(g, 0, 1);
    eq(p.fields[1].herb, 'moonpetal');
    eq(p.hand[0].herb, 'emberroot');
    eq(g.phase, 'plant');
  });

  test('Only the active wizard plants, and at most two', () => {
    const g = game();
    throws(() => PP.plantFromHand(g, 1, 0));
    g.players[0].hand = [card('moonpetal'), card('moonpetal'), card('moonpetal')];
    PP.plantFromHand(g, 0, 0);
    PP.plantFromHand(g, 0, 0);
    eq(g.phase, 'trade');
    eq(g.market.length, 2);
    eq(g.players[0].fields[0].cards.length, 2);
  });

  test('Can stop after one, but not before planting', () => {
    const g = game();
    throws(() => PP.donePlanting(g, 0));
    g.players[0].hand[0] = card('glimmercap');
    PP.plantFromHand(g, 0, 0);
    PP.donePlanting(g, 0);
    eq(g.phase, 'trade');
  });

  test('Harvest pays coins and composts the rest', () => {
    const g = game();
    const p = g.players[1];
    p.fields = [field('emberroot', 7), null];
    const before = g.discard.length;
    eq(PP.harvest(g, 1, 0), 3);
    eq(p.coins, 3);
    eq(p.fields[0], null);
    eq(g.discard.length - before, 4);
  });

  test('Lone sprout rule', () => {
    const g = game();
    const p = g.players[0];
    p.fields = [field('emberroot', 1), field('moonpetal', 3)];
    throws(() => PP.harvest(g, 0, 0));
    PP.harvest(g, 0, 1);
    PP.harvest(g, 0, 0); // fine once the other plot is gone
  });

  test('Buying a third plot', () => {
    const g = game();
    const p = g.players[0];
    throws(() => PP.buyPlot(g, 0));
    p.coins = 4;
    PP.buyPlot(g, 0);
    eq(p.fields.length, 3);
    eq(p.coins, 1);
    p.coins = 5;
    throws(() => PP.buyPlot(g, 0));
  });

  // Put a game straight into the trade step with a known stall.
  function trading() {
    const g = game(3);
    g.phase = 'trade';
    g.market = [card('starlily'), card('frostleaf')];
    g.players[0].hand = [card('mossbloom')];
    g.players[1].hand = [card('emberroot'), card('dragonsage'), card('emberroot')];
    g.players[2].hand = [card('moonpetal')];
    return g;
  }

  test('Active wizard trades a stall herb for a herb from anywhere in a hand', () => {
    const g = trading();
    const star = g.market[0].id;
    const o = PP.makeOffer(g, 0, { to: 1, give: [star], want: { dragonsage: 1 } });
    PP.acceptOffer(g, 1, o.id);
    eq(g.players[1].pending.map((c) => c.herb), ['starlily']);
    eq(g.players[0].pending.map((c) => c.herb), ['dragonsage']);
    eq(g.players[1].hand.map((c) => c.herb), ['emberroot', 'emberroot']);
    eq(g.market.length, 1);
  });

  test('Other wizards can only trade with the active wizard', () => {
    const g = trading();
    const o = PP.makeOffer(g, 2, { to: 1, give: [g.players[2].hand[0].id], want: { starlily: 1 } });
    eq(o.to, 0);
    throws(() => PP.acceptOffer(g, 1, o.id));
    PP.acceptOffer(g, 0, o.id);
    eq(g.players[2].pending.map((c) => c.herb), ['starlily'], 'the stall herb is taken first');
  });

  test('Open gift: first to accept gets it, decliners are skipped', () => {
    const g = trading();
    const o = PP.makeOffer(g, 0, { to: null, give: [g.market[1].id], want: {} });
    PP.declineOffer(g, 1, o.id);
    eq(PP.canAccept(g, o, 1), false);
    eq(PP.canAccept(g, o, 2), true);
    PP.acceptOffer(g, 2, o.id);
    eq(g.players[2].pending.map((c) => c.herb), ['frostleaf']);
    eq(g.offers.length, 0);
  });

  test('Cannot offer herbs you do not have, or accept without the wanted herbs', () => {
    const g = trading();
    throws(() => PP.makeOffer(g, 1, { give: ['starlily-1'], want: {} }));
    const o = PP.makeOffer(g, 1, { give: [], want: { mossbloom: 2 } });
    throws(() => PP.acceptOffer(g, 0, o.id));
  });

  test('Offers that promise traded-away herbs disappear', () => {
    const g = trading();
    const star = g.market[0].id;
    PP.makeOffer(g, 0, { to: 1, give: [star], want: {} });
    const b = PP.makeOffer(g, 0, { to: 2, give: [star], want: {} });
    PP.acceptOffer(g, 2, b.id);
    eq(g.offers.length, 0);
  });

  test('Closing the stall: leftovers go to the active wizard, then tend and draw', () => {
    const g = trading();
    PP.endTrade(g, 0);
    eq(g.phase, 'tend');
    const p = g.players[0];
    eq(p.pending.length, 2);
    p.fields = [null, null];
    PP.plantPending(g, 0, p.pending[0].id, 0);
    eq(g.phase, 'tend');
    PP.plantPending(g, 0, p.pending[0].id, 1);
    eq(g.phase, 'plant');
    eq(g.turn, 1);
    eq(p.hand.length, 1 + 3);
  });

  test('Seed pile reshuffles the compost, and the game ends after the last pass', () => {
    const g = game(2, { passes: 2 });
    g.deck = [];
    g.discard = [card('moonpetal'), card('moonpetal')];
    eq(PP.drawCard(g).herb, 'moonpetal');
    eq(g.pass, 2);
    g.deck = [];
    g.players[0].fields = [field('starlily', 3), null];
    eq(PP.drawCard(g), null);
    eq(g.phase, 'gameOver');
    eq(g.players[0].coins, 2, 'plots are harvested at the end');
    eq(g.final.winners, [0]);
  });

  test('Views hide other hands and the seed pile', () => {
    const g = game(3);
    const v = PP.viewFor(g, 1);
    eq(v.players[0].hand.every((c) => c === null), true);
    eq(v.players[1].hand.length, 5);
    eq(v.players[1].hand[0] !== null, true);
    eq(v.deck, undefined);
    eq(v.deckCount, g.deck.length);
  });

  // Let computer wizards play whole games, checking no herb ever vanishes or doubles.
  function botGame(players, seed, passes) {
    const g = PP.createGame({
      players: Array.from({ length: players }, (_, i) => ({ name: `Bot${i}`, isBot: true })),
      random: seeded(seed),
      passes,
    });
    const memory = {};
    let steps = 0;
    while (g.phase !== 'gameOver') {
      if (++steps > 20000) throw new Error(`Game stuck in ${g.phase} (turn ${g.turnNumber})`);
      let moved = false;
      for (const p of g.players) {
        const a = Bots.nextAction(g, p.id, memory);
        if (!a) continue;
        PP.applyAction(g, p.id, a);
        moved = true;
        break;
      }
      if (!moved) {
        if (g.phase !== 'trade') throw new Error(`Nobody can move in ${g.phase}`);
        PP.endTrade(g, g.turn);
      }
      if (g.phase !== 'gameOver') {
        const coins = g.players.reduce((n, p) => n + p.coins, 0);
        const spent = g.players.reduce((n, p) => n + (p.fields.length - 2) * PP.PLOT_COST, 0);
        const inPlay = g.deck.length + g.discard.length + g.market.length +
          g.players.reduce((n, p) => n + p.hand.length + p.pending.length + p.fields.reduce((m, f) => m + (f ? f.cards.length : 0), 0), 0);
        if (inPlay + coins + spent !== 120) throw new Error(`Herb count is ${inPlay + coins + spent}, not 120, on turn ${g.turnNumber}`);
      }
    }
    return g;
  }

  test('Computer wizards finish full games (2–7 players)', () => {
    for (let n = 2; n <= 7; n++) {
      for (let seed = 1; seed <= 3; seed++) {
        const g = botGame(n, seed * 31 + n, 3);
        if (!g.final.ranking.length) throw new Error('No ranking');
      }
    }
  });

  test('Computer wizards actually trade', () => {
    const g = botGame(4, 99, 1);
    if (!g.log.some((l) => / (trades|gives) /.test(l))) throw new Error('No trades happened');
  });

  const passed = results.filter((r) => r.ok).length;
  document.getElementById('results').innerHTML =
    `<h2 class="${passed === results.length ? 'ok' : 'bad'}">${passed} of ${results.length} passed</h2>` +
    results.map((r) => `<div class="${r.ok ? 'ok' : 'bad'}">${r.ok ? '✅' : '❌'} ${r.name}${r.ok ? '' : ` — ${r.error}`}</div>`).join('');
})();
