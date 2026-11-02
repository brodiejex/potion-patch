# 🌿 Potion Patch

A planting-and-trading card game for apprentice wizards. Grow magical herbs in your
garden plots, haggle at the market stall, and harvest them for gold. The catch: you can
never rearrange your hand, so you'll trade to get rid of herbs you don't want.

## How to play it

Double-click `index.html` to open it in your web browser. Nothing to install.

- **2–7 players**: any mix of people and computer wizards. Trading is the heart of the
  game, so 3 or more is best.
- **Same device**: when several people share one computer, a "Pass the device" screen
  hides each person's herbs. During trading, tap *🔄 (name)* to hand the device to
  someone who wants to make an offer.
- **Teaching mode**: tips about what to plant and trade.
- **Game length**: Quick (1 pass through the seed pile), Standard (2) or Full season (3).
- **Online**: one person chooses *Host an online game* and shares the 4-letter room code
  (or invite link). Everyone else chooses *Join an online game*.

## 📺 Remote players (playing over a video call)

For someone who can only watch, for example over Google Meet. Their screen shows their
herbs numbered **1, 2, 3…** and tells them what to say ("Plant in plot 1", "Give my herb 3
to Mark for a Moonpetal", "Yes to Hazel's offer", "Close my stall"). You enter their moves
in their **📺 panel**, where their hand is face down: you pick hand herbs by number, so you
never see what they're holding. Plots are numbered on every screen.

- **One computer:** in *Play on this device*, click a player's type until it says
  **📺 Remote**. When the game starts, open their screen in a new tab, then in Google
  Meet choose *Present → A tab* and share only that tab. Use the website (not the
  double-clicked file) in Chrome.
- **Two devices:** host an online game, have the second device join under the remote
  player's name, and in the room switch them to **📺 Screen only**. Share that device's
  screen in Meet; you enter their moves on your device.

## The rules in short

1. **Plant** the first herb in your hand (you may plant the next one too).
2. **Market stall**: two herbs are flipped onto your stall. Everyone trades with you:
   you trade the stall herbs and anything in your hand; others trade any herbs from
   their hands. Gifts are allowed.
3. **Tend**: close the stall, keep what's left on it, and everyone plants what they got.
4. **Draw** 3 herbs to the back of your hand.

Each plot grows one kind of herb. Harvest a plot to turn it into coins (see the coin
ladder on each card). A plot with a single plant can't be harvested while another of
your plots has more. A third plot costs 3 coins. When the last pass of the seed pile
runs out, everyone harvests and the richest wizard wins.

## How online play works

The host's browser runs the game and sends each player only what they're allowed
to see, so nobody can peek at other hands. Devices connect directly to each other
using [PeerJS](https://peerjs.com/) (WebRTC); PeerJS's free public server only
helps them find each other. The host must keep the page open while playing.

- If a player's connection drops, they can rejoin with the same name and room code.
  Meanwhile the host can tap *Let a computer play* on their seat.
- Online play needs the game served from a web address (for example Netlify),
  not opened as a file, so other devices can reach it.
- A few strict networks (some school or office Wi-Fi) block direct connections.

## Files

| File | What it does |
|---|---|
| `rules.js` | The game rules: herbs, planting, harvesting, trading, scoring. No screen code. |
| `bots.js` | How computer wizards plant and trade. |
| `game.js` | The screens and buttons, for both same-device and online games. |
| `online.js` | Connects devices for online play. |
| `style.css` | Colors, card designs and layout. |
| `tests/tests.html` | Open in a browser to run the rules checks. |

## Changing the herbs

The herbs, how many of each are in the deck, and their coin ladders are in `HERBS` at
the top of `rules.js`. Their colors are at the top of `style.css`.
