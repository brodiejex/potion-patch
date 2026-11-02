// Potion Patch — game rules.
// This file knows nothing about screens or buttons. It only holds the game
// state and the rules for changing it, so the host's browser can run the real
// game and send everyone else their view of it.
//
// A turn has three steps:
//   plant  — the active wizard must plant the first herb in their hand, and may plant the next one
//   trade  — two herbs are flipped onto the market stall; the active wizard trades with everyone
//   tend   — everyone plants the herbs they traded for (and the active wizard plants the rest
//            of the market), then the active wizard draws 3 herbs to the back of their hand
// Herbs in your hand stay in the order you got them. You can never rearrange them.

(function (root) {
  'use strict';

  // count: how many are in the seed pile. pay: plants needed for 1, 2, 3 (and 4) coins.
  const HERBS = {
    mossbloom:    { name: 'Mossbloom',    icon: '🌱', count: 22, pay: [4, 6, 8, 10] },
    moonpetal:    { name: 'Moonpetal',    icon: '🌙', count: 20, pay: [4, 6, 8, 9] },
    emberroot:    { name: 'Emberroot',    icon: '🔥', count: 18, pay: [3, 6, 7, 8] },
    frostleaf:    { name: 'Frostleaf',    icon: '❄️', count: 16, pay: [3, 5, 6, 7] },
    glimmercap:   { name: 'Glimmercap',   icon: '🍄', count: 14, pay: [3, 4, 5, 6] },
    stormthistle: { name: 'Stormthistle', icon: '⚡', count: 12, pay: [2, 4, 5, 6] },
    dragonsage:   { name: 'Dragon Sage',  icon: '🐉', count: 10, pay: [2, 3, 4, 5] },
    starlily:     { name: 'Starlily',     icon: '⭐', count: 8,  pay: [2, 3, 4] },
  };
  const HERB_ORDER = Object.keys(HERBS);

  const HAND_SIZE = 5;
  const DRAW_COUNT = 3;
  const MARKET_SIZE = 2;
  const PLOT_COST = 3;
  const MIN_PLAYERS = 2;
  const MAX_PLAYERS = 7;
  const MAX_OFFERS = 12; // per wizard, so nobody floods the stall

  // ---------- Deck ----------

  function buildDeck() {
    const deck = [];
    for (const herb of HERB_ORDER) {
      for (let i = 1; i <= HERBS[herb].count; i++) deck.push({ id: `${herb}-${i}`, herb });
    }
    return deck;
  }

  function shuffle(cards, random = Math.random) {
    const a = cards.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // ---------- Small helpers ----------

  const herbName = (herb) => HERBS[herb].name;

  // Coins a plot of `count` herbs is worth when harvested.
  function coinsFor(herb, count) {
    return HERBS[herb].pay.filter((need) => count >= need).length;
  }

  // How many more plants until the plot is worth another coin (null when maxed out).
  function nextCoinAt(herb, count) {
    const need = HERBS[herb].pay.find((n) => n > count);
    return need === undefined ? null : need;
  }

  // Describe a "want" like { moonpetal: 2 } as "2 Moonpetal".
  function wantLabel(want) {
    const parts = Object.keys(want || {}).filter((h) => want[h] > 0).map((h) => `${want[h]} ${herbName(h)}`);
    return parts.length ? parts.join(', ') : 'nothing';
  }

  function log(state, text) {
    state.log.push(text);
    if (state.log.length > 40) state.log.shift();
  }

  // Plots that can take this herb right now: an empty plot or one already growing it.
  function plantableFields(player, herb) {
    const out = [];
    player.fields.forEach((f, i) => { if (!f || f.herb === herb) out.push(i); });
    return out;
  }

  // The "lone sprout" rule: you can't harvest a plot with a single plant
  // while another of your plots has more than one.
  function harvestProblem(player, index) {
    const f = player.fields[index];
    if (!f) return 'That plot is empty.';
    if (f.cards.length === 1 && player.fields.some((o, i) => i !== index && o && o.cards.length > 1)) {
      return 'A lone sprout can\'t be harvested while another plot has more than one plant.';
    }
    return null;
  }

  // ---------- Game setup ----------

  // options: { players: [{ name, isBot }], teaching, passes, random }
  function createGame(options) {
    const random = options.random || Math.random;
    const players = options.players;
    if (players.length < MIN_PLAYERS || players.length > MAX_PLAYERS) {
      throw new Error(`Potion Patch needs ${MIN_PLAYERS}–${MAX_PLAYERS} wizards.`);
    }
    const state = {
      players: players.map((p, i) => ({
        id: i, name: p.name, isBot: !!p.isBot, coins: 0,
        fields: [null, null], hand: [], pending: [],
      })),
      deck: shuffle(buildDeck(), random),
      discard: [],
      market: [],
      offers: [],
      nextOfferId: 1,
      turn: 0,
      turnNumber: 1,
      planted: 0,
      phase: 'plant',
      pass: 1,
      passes: options.passes || 3,
      teaching: !!options.teaching,
      log: [],
      final: null,
      random,
    };
    for (let k = 0; k < HAND_SIZE; k++) {
      for (const p of state.players) p.hand.push(state.deck.pop());
    }
    log(state, `${state.players[0].name} opens the garden gate.`);
    return state;
  }

  // Take the top of the seed pile. When it runs out, the compost heap becomes
  // a fresh seed pile, until the last pass is used up and the game ends.
  function drawCard(state) {
    if (!state.deck.length) {
      if (state.pass >= state.passes || !state.discard.length) {
        endGame(state);
        return null;
      }
      state.deck = shuffle(state.discard, state.random);
      state.discard = [];
      state.pass += 1;
      log(state, `The compost heap becomes a fresh seed pile (pass ${state.pass} of ${state.passes}).`);
    }
    return state.deck.pop();
  }

  const isOver = (state) => state.phase === 'gameOver';

  function endGame(state) {
    if (isOver(state)) return;
    // Everyone harvests whatever is still growing.
    for (const p of state.players) {
      p.fields.forEach((f) => { if (f) p.coins += coinsFor(f.herb, f.cards.length); });
    }
    state.market = [];
    state.offers = [];
    const best = Math.max(...state.players.map((p) => p.coins));
    state.final = {
      winners: state.players.filter((p) => p.coins === best).map((p) => p.id),
      ranking: state.players.map((p) => ({ id: p.id, name: p.name, coins: p.coins })).sort((a, b) => b.coins - a.coins),
    };
    state.phase = 'gameOver';
    log(state, 'The seed pile is spent. The garden closes for the season!');
  }

  // ---------- Planting and harvesting ----------

  function putInField(player, index, card) {
    if (!(index >= 0 && index < player.fields.length)) throw new Error('There is no such plot.');
    const f = player.fields[index];
    if (f && f.herb !== card.herb) {
      throw new Error(`That plot is growing ${herbName(f.herb)}. Harvest it first, or pick another plot.`);
    }
    if (!f) player.fields[index] = { herb: card.herb, cards: [card] };
    else f.cards.push(card);
  }

  // Step 1: plant the first herb in your hand.
  function plantFromHand(state, p, field) {
    if (state.phase !== 'plant') throw new Error('It is not time to plant from your hand.');
    if (p !== state.turn) throw new Error('It is not your turn.');
    const player = state.players[p];
    if (state.planted >= 2) throw new Error('You have already planted two herbs this turn.');
    if (!player.hand.length) throw new Error('Your hand is empty.');
    putInField(player, field, player.hand[0]);
    player.hand.shift();
    state.planted += 1;
    if (state.planted >= 2 || !player.hand.length) startTrade(state);
  }

  // Stop after the first herb (planting a second one is optional).
  function donePlanting(state, p) {
    if (state.phase !== 'plant') throw new Error('It is not time to plant from your hand.');
    if (p !== state.turn) throw new Error('It is not your turn.');
    if (state.planted < 1 && state.players[p].hand.length) throw new Error('You must plant the first herb in your hand.');
    startTrade(state);
  }

  function harvest(state, p, index) {
    if (isOver(state)) throw new Error('The game is over.');
    const player = state.players[p];
    const problem = harvestProblem(player, index);
    if (problem) throw new Error(problem);
    const f = player.fields[index];
    const coins = coinsFor(f.herb, f.cards.length);
    // Coins come from the harvested plants themselves; the rest go to the compost heap.
    state.discard.push(...f.cards.slice(coins));
    player.coins += coins;
    player.fields[index] = null;
    log(state, `${player.name} harvests ${f.cards.length} ${herbName(f.herb)} for ${coins} coin${coins === 1 ? '' : 's'}.`);
    return coins;
  }

  function buyPlot(state, p) {
    if (isOver(state)) throw new Error('The game is over.');
    const player = state.players[p];
    if (player.fields.length >= 3) throw new Error('You already have three plots.');
    if (player.coins < PLOT_COST) throw new Error(`A third plot costs ${PLOT_COST} coins.`);
    player.coins -= PLOT_COST;
    player.fields.push(null);
    log(state, `${player.name} buys a third garden plot.`);
  }

  // ---------- Trading ----------

  function startTrade(state) {
    state.phase = 'trade';
    state.market = [];
    state.offers = [];
    for (let k = 0; k < MARKET_SIZE; k++) {
      const card = drawCard(state);
      if (!card) return; // the game just ended
      state.market.push(card);
    }
  }

  // Cards a wizard may offer: the active wizard can trade the market herbs and
  // any herb in their hand; everyone else trades from their hand.
  function tradeable(state, p) {
    return p === state.turn ? state.market.concat(state.players[p].hand) : state.players[p].hand.slice();
  }

  function cleanWant(want) {
    const out = {};
    for (const h of Object.keys(want || {})) {
      const n = Math.floor(Number(want[h]));
      if (!HERBS[h]) throw new Error('Unknown herb.');
      if (n > 0) out[h] = Math.min(n, 20);
    }
    return out;
  }

  // Which of p's cards would be handed over to satisfy `want`: market herbs
  // first, then from the front of the hand. Returns null if p can't.
  function pickWanted(state, p, want) {
    const pool = tradeable(state, p);
    const picked = [];
    for (const h of Object.keys(want)) {
      const matches = pool.filter((c) => c.herb === h).slice(0, want[h]);
      if (matches.length < want[h]) return null;
      picked.push(...matches);
    }
    return picked;
  }

  function hasCards(state, p, ids) {
    const pool = new Set(tradeable(state, p).map((c) => c.id));
    return ids.every((id) => pool.has(id));
  }

  // Remove cards from p's market/hand and return them.
  function takeCards(state, p, ids) {
    const want = new Set(ids);
    const taken = [];
    const keep = (c) => { if (want.has(c.id)) { taken.push(c); return false; } return true; };
    if (p === state.turn) state.market = state.market.filter(keep);
    state.players[p].hand = state.players[p].hand.filter(keep);
    return taken;
  }

  // offer: { to, give: [cardIds], want: { herb: count } }.
  // The active wizard can offer to one wizard or to anyone (to: null);
  // everyone else can only trade with the active wizard.
  function makeOffer(state, p, offer) {
    if (state.phase !== 'trade') throw new Error('The market stall is closed right now.');
    const active = state.turn;
    let to = offer.to === null || offer.to === undefined ? null : Number(offer.to);
    if (p !== active) to = active;
    else if (to !== null && (!state.players[to] || to === active)) throw new Error('Pick who to trade with.');
    const give = Array.from(new Set((offer.give || []).map(String)));
    const want = cleanWant(offer.want);
    if (!give.length && !Object.keys(want).length) throw new Error('Choose something to give or ask for.');
    if (!hasCards(state, p, give)) throw new Error('You can only offer herbs you have.');
    if (state.offers.filter((o) => o.from === p).length >= MAX_OFFERS) throw new Error('You have too many offers out. Withdraw one first.');
    const made = { id: state.nextOfferId++, from: p, to, give, want, declined: [] };
    state.offers.push(made);
    return made;
  }

  function findOffer(state, id) {
    const o = state.offers.find((x) => x.id === Number(id));
    if (!o) throw new Error('That offer is gone.');
    return o;
  }

  function canAccept(state, offer, p) {
    if (p === offer.from) return false;
    if (offer.to !== null) return offer.to === p;
    return !offer.declined.includes(p);
  }

  function cancelOffer(state, p, id) {
    const o = findOffer(state, id);
    if (o.from !== p) throw new Error('That is not your offer.');
    state.offers = state.offers.filter((x) => x !== o);
  }

  function declineOffer(state, p, id) {
    const o = findOffer(state, id);
    if (!canAccept(state, o, p)) throw new Error('That offer is not for you.');
    if (o.to === p) state.offers = state.offers.filter((x) => x !== o);
    else o.declined.push(p);
  }

  function acceptOffer(state, p, id) {
    if (state.phase !== 'trade') throw new Error('The market stall is closed right now.');
    const o = findOffer(state, id);
    if (!canAccept(state, o, p)) throw new Error('That offer is not for you.');
    if (!hasCards(state, o.from, o.give)) {
      state.offers = state.offers.filter((x) => x !== o);
      throw new Error('Those herbs are no longer available.');
    }
    const theirs = pickWanted(state, p, o.want);
    if (!theirs) throw new Error(`You don't have ${wantLabel(o.want)} to trade.`);
    const toAccepter = takeCards(state, o.from, o.give);
    const toOfferer = takeCards(state, p, theirs.map((c) => c.id));
    state.players[p].pending.push(...toAccepter);
    state.players[o.from].pending.push(...toOfferer);
    state.offers = state.offers.filter((x) => x !== o);
    // Drop any offers that now promise herbs their maker no longer has.
    state.offers = state.offers.filter((x) => hasCards(state, x.from, x.give));
    const from = state.players[o.from].name;
    const to = state.players[p].name;
    if (!toOfferer.length) log(state, `${from} gives ${cardsLabel(toAccepter)} to ${to}.`);
    else if (!toAccepter.length) log(state, `${to} gives ${cardsLabel(toOfferer)} to ${from}.`);
    else log(state, `${from} trades ${cardsLabel(toAccepter)} to ${to} for ${cardsLabel(toOfferer)}.`);
  }

  function cardsLabel(cards) {
    const counts = {};
    cards.forEach((c) => { counts[c.herb] = (counts[c.herb] || 0) + 1; });
    return wantLabel(counts);
  }

  // The active wizard closes the stall. Whatever is left on it is theirs to plant.
  function endTrade(state, p) {
    if (state.phase !== 'trade') throw new Error('The market stall is not open.');
    if (p !== state.turn) throw new Error('Only the wizard whose turn it is can close the stall.');
    state.players[p].pending.push(...state.market);
    state.market = [];
    state.offers = [];
    state.phase = 'tend';
    checkTendDone(state);
  }

  // ---------- Tending traded herbs ----------

  function plantPending(state, p, cardId, field) {
    if (state.phase !== 'tend') throw new Error('Traded herbs are planted once the stall closes.');
    const player = state.players[p];
    const card = player.pending.find((c) => c.id === String(cardId));
    if (!card) throw new Error('That herb is not waiting to be planted.');
    putInField(player, field, card);
    player.pending = player.pending.filter((c) => c !== card);
    checkTendDone(state);
  }

  function checkTendDone(state) {
    if (state.players.some((p) => p.pending.length)) return;
    const active = state.players[state.turn];
    for (let k = 0; k < DRAW_COUNT; k++) {
      const card = drawCard(state);
      if (!card) return; // game over
      active.hand.push(card);
    }
    state.turn = (state.turn + 1) % state.players.length;
    state.turnNumber += 1;
    state.planted = 0;
    state.phase = 'plant';
  }

  // ---------- Online play ----------

  // A copy of the game for one wizard: other hands and the seed pile are hidden.
  function viewFor(state, p) {
    const { random, deck, ...rest } = state;
    const view = JSON.parse(JSON.stringify(rest));
    view.deckCount = deck.length;
    view.players.forEach((pl, i) => { if (i !== p) pl.hand = pl.hand.map(() => null); });
    return view;
  }

  // A move sent by a wizard.
  function applyAction(state, p, action) {
    if (!action) throw new Error('Missing action.');
    if (isOver(state)) throw new Error('The game is over.');
    switch (action.type) {
      case 'plant': return plantFromHand(state, p, Number(action.field));
      case 'donePlanting': return donePlanting(state, p);
      case 'harvest': return harvest(state, p, Number(action.field));
      case 'buyPlot': return buyPlot(state, p);
      case 'offer': return makeOffer(state, p, action);
      case 'cancelOffer': return cancelOffer(state, p, action.id);
      case 'decline': return declineOffer(state, p, action.id);
      case 'accept': return acceptOffer(state, p, action.id);
      case 'endTrade': return endTrade(state, p);
      case 'plantPending': return plantPending(state, p, action.cardId, Number(action.field));
    }
    throw new Error('Unknown action.');
  }

  const deckSize = (state) => (state.deck ? state.deck.length : state.deckCount);

  const PP = {
    HERBS, HERB_ORDER, HAND_SIZE, DRAW_COUNT, MARKET_SIZE, PLOT_COST, MIN_PLAYERS, MAX_PLAYERS,
    buildDeck, shuffle, coinsFor, nextCoinAt, wantLabel, cardsLabel, herbName,
    plantableFields, harvestProblem, tradeable, pickWanted, hasCards, canAccept, deckSize,
    createGame, drawCard, plantFromHand, donePlanting, harvest, buyPlot,
    makeOffer, cancelOffer, declineOffer, acceptOffer, endTrade, plantPending,
    viewFor, applyAction,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
  else root.PP = PP;
})(typeof window !== 'undefined' ? window : globalThis);
