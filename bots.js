// Computer wizards: simple, readable strategies for planting and trading.
// They are not perfect, which keeps them beatable.

(function (root) {
  'use strict';
  const PP = root.PP || (typeof require !== 'undefined' ? require('./rules.js') : null);

  // How much a wizard wants one more of this herb.
  //   3  it matches a plot they're growing
  //   1  they have an empty plot for it
  //  -2  they'd have to dig up a plot to plant it
  function fit(player, herb) {
    if (player.fields.some((f) => f && f.herb === herb)) return 3;
    if (player.fields.some((f) => !f)) return 1;
    return -2;
  }

  // Which plot to dig up when forced: the one worth the most coins,
  // then the one that wastes the fewest plants.
  function bestHarvest(player) {
    let best = null;
    player.fields.forEach((f, i) => {
      if (!f || PP.harvestProblem(player, i)) return;
      const coins = PP.coinsFor(f.herb, f.cards.length);
      const waste = f.cards.length - coins;
      if (!best || coins > best.coins || (coins === best.coins && waste < best.waste)) best = { i, coins, waste };
    });
    return best ? best.i : null;
  }

  // The next step toward planting `herb`: a plot to plant in, or a harvest/buy to make room.
  function plantStep(state, p, herb) {
    const player = state.players[p];
    const spots = PP.plantableFields(player, herb);
    if (spots.length) {
      // Prefer the plot already growing this herb.
      const match = spots.find((i) => player.fields[i]);
      return { plantAt: match !== undefined ? match : spots[0] };
    }
    if (player.fields.length < 3 && player.coins >= PP.PLOT_COST && state.pass < state.passes) return { action: { type: 'buyPlot' } };
    return { action: { type: 'harvest', field: bestHarvest(player) } };
  }

  // How good this trade is for wizard p, who would receive `gets` and hand over `gives`.
  function tradeScore(state, p, gets, gives) {
    const player = state.players[p];
    let score = 0;
    for (const c of gets) score += fit(player, c.herb);
    for (const c of gives) {
      const f = fit(player, c.herb);
      const fromMarket = state.market.some((m) => m.id === c.id);
      if (fromMarket) score -= f;               // a market herb they'd otherwise have to plant
      else score += f > 0 ? -f / 2 : 1;         // getting a useless herb out of the hand is good
    }
    return score;
  }

  // memory: an object the caller keeps between calls (which turn's offers were already made).
  // Returns the next action for this computer wizard, or null if it has nothing to do.
  function nextAction(state, p, memory) {
    const player = state.players[p];
    if (state.phase === 'gameOver') return null;

    if (state.phase === 'plant' && state.turn === p) {
      const front = player.hand[0];
      const wantsSecond = state.planted === 1 && front && fit(player, front.herb) > 0;
      if (front && (state.planted === 0 || wantsSecond)) {
        const step = plantStep(state, p, front.herb);
        return step.action || { type: 'plant', field: step.plantAt };
      }
      return { type: 'donePlanting' };
    }

    if (state.phase === 'tend' && player.pending.length) {
      const card = player.pending[0];
      const step = plantStep(state, p, card.herb);
      return step.action || { type: 'plantPending', cardId: card.id, field: step.plantAt };
    }

    if (state.phase === 'trade') {
      // Answer offers made to this wizard.
      for (const o of state.offers) {
        if (!PP.canAccept(state, o, p)) continue;
        const gives = PP.pickWanted(state, p, o.want);
        const gets = o.give.map((id) => PP.tradeable(state, o.from).find((c) => c.id === id)).filter(Boolean);
        if (gives && gets.length === o.give.length && tradeScore(state, p, gets, gives) > 0) return { type: 'accept', id: o.id };
        return { type: 'decline', id: o.id };
      }

      // Make this turn's offers, once.
      const key = `${state.turnNumber}:${p}`;
      if (memory[key]) return null;

      if (p === state.turn) {
        // Give away market herbs that don't fit, to whoever wants them.
        const offered = new Set(state.offers.filter((o) => o.from === p).flatMap((o) => o.give));
        const junk = state.market.find((c) => fit(player, c.herb) < 0 && !offered.has(c.id));
        if (junk) return { type: 'offer', to: null, give: [junk.id], want: {} };
        memory[key] = true;
        return null;
      }
      memory[key] = true;
      // Ask the active wizard for a market herb that matches one of our plots,
      // paying with something from our hand we don't need.
      const wanted = state.market.find((c) => fit(player, c.herb) === 3);
      const spare = player.hand.find((c) => fit(player, c.herb) < 3);
      if (wanted && spare) return { type: 'offer', to: state.turn, give: [spare.id], want: { [wanted.herb]: 1 } };
    }
    return null;
  }

  const Bots = { fit, bestHarvest, tradeScore, nextAction };
  if (typeof module !== 'undefined' && module.exports) module.exports = Bots;
  else root.Bots = Bots;
})(typeof window !== 'undefined' ? window : globalThis);
