const path = require("path");
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" },
});

const PORT = process.env.PORT || 4173;
const MAX_SEATS = 6;
const STARTING_STACK = 2000;
const SMALL_BLIND = 1;
const BIG_BLIND = 2;

// 房间状态
const rooms = new Map();

const suits = ["S", "H", "D", "C"];
const ranks = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];

function freshDeck() {
  const deck = [];
  for (const suit of suits) {
    for (let i = 0; i < ranks.length; i += 1) {
      deck.push({ rank: ranks[i], suit, value: i + 2 });
    }
  }
  return deck;
}

function shuffle(deck) {
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function createRoom(code) {
  rooms.set(code, {
    code,
    players: [],
    deck: [],
    board: [],
    pot: 0,
    phase: "waiting",
    currentBet: 0,
    minRaise: BIG_BLIND,
    pending: [],
    turn: null,
    dealerIndex: 0,
    winners: [],
    message: "等待玩家加入",
  });
}

function getRoom(code) {
  if (!rooms.has(code)) createRoom(code);
  return rooms.get(code);
}

function addPlayer(room, socket, name, buyIn) {
  if (room.players.length >= MAX_SEATS) return { error: "房间已满" };
  const chips = Math.max(100, Math.min(100000, Math.floor(Number(buyIn) || STARTING_STACK)));
  const player = {
    id: socket.id,
    name: name?.trim() || `玩家${room.players.length + 1}`,
    chips,
    hand: [],
    bet: 0,
    folded: false,
    allIn: false,
    offline: false,
    ready: false,
    lastAction: "",
    committed: 0,
  };
  room.players.push(player);
  room.message = `${player.name} 加入了牌桌`;
  return { player };
}

function removePlayer(room, socketId) {
  const idx = room.players.findIndex((p) => p.id === socketId);
  if (idx < 0) return;

  const leaving = room.players[idx];
  if (room.phase !== "waiting" && room.phase !== "showdown") {
    // 对局中离开：保留本手贡献参与边池计算，但立即按弃牌处理。
    if (leaving.bet > 0) {
      room.pot += leaving.bet;
      leaving.bet = 0;
    }
    leaving.folded = true;
    leaving.ready = false;
    leaving.offline = true;
    leaving.lastAction = "离桌";
    room.pending = room.pending.filter((i) => i !== idx);
    if (room.turn === idx) {
      room.turn = room.pending[0] ?? null;
    }
    room.message = `${leaving.name} 离桌，本局按弃牌处理`;

    const alive = room.players.filter((p) => !p.folded && (p.chips > 0 || p.bet > 0 || p.committed > 0));
    if (alive.length <= 1) {
      room.phase = "showdown";
      resetBets(room);
      const winner = alive[0];
      if (winner) {
        winner.chips += room.pot;
        room.winners = [{ name: winner.name, handName: "对手离桌" }];
      }
      room.message = `${winner?.name ?? "无人"} 获得底池`;
      room.turn = null;
      room.pending = [];
      scheduleNextHand(room);
    }
    return;
  }

  room.pending = room.pending
    .filter((i) => i !== idx)
    .map((i) => (i > idx ? i - 1 : i));
  if (room.turn === idx) {
    room.turn = room.pending[0] ?? null;
  } else if (room.turn != null && room.turn > idx) {
    room.turn -= 1;
  }

  room.players.splice(idx, 1);
  room.message = "有玩家离开，等待新一局。";
  if (room.players.length < 2) {
    room.phase = "waiting";
    room.pending = [];
    room.turn = null;
    room.currentBet = 0;
    room.minRaise = BIG_BLIND;
  }
}

function activePlayers(room) {
  return room.players.filter((p) => !p.folded && (p.chips > 0 || p.bet > 0));
}

function nextIndex(room, startIdx) {
  const n = room.players.length;
  for (let i = 1; i <= n; i += 1) {
    const idx = (startIdx + i) % n;
    const p = room.players[idx];
    if (!p.folded && !p.allIn && (p.chips > 0 || p.bet > 0)) return idx;
  }
  return null;
}

function firstActiveAfter(room, idx) {
  const n = room.players.length;
  for (let i = 1; i <= n; i += 1) {
    const j = (idx + i) % n;
    const p = room.players[j];
    if (!p.folded && (p.chips > 0 || p.bet > 0)) return j;
  }
  return null;
}

function burnAndDeal(board, deck, count) {
  for (let i = 0; i < count; i += 1) {
    board.push(deck.pop());
  }
}

function resetBets(room) {
  room.currentBet = 0;
  room.minRaise = BIG_BLIND;
  room.players.forEach((p) => {
    room.pot += p.bet;
    p.bet = 0;
  });
}

function startHand(room) {
  if (room.players.length < 2) return;

  room.deck = shuffle(freshDeck());
  room.board = [];
  room.pot = 0;
  room.phase = "preflop";
  room.winners = [];
  room.message = "新一局开始";

  room.players.forEach((p) => {
    p.hand = [room.deck.pop(), room.deck.pop()];
    p.folded = false;
    p.allIn = false;
    p.bet = 0;
    p.lastAction = "";
    p.committed = 0;
  });

  // 盲注
  const n = room.players.length;
  room.dealerIndex = room.dealerIndex % n;
  const sbIndex = (room.dealerIndex + 1) % n;
  const bbIndex = (room.dealerIndex + 2) % n;

  postBlind(room, sbIndex, SMALL_BLIND);
  postBlind(room, bbIndex, BIG_BLIND);

  room.currentBet = BIG_BLIND;
  room.minRaise = BIG_BLIND;

  room.pending = pendingList(room, (bbIndex + 1) % n);
  room.turn = room.pending[0] ?? null;
}

function postBlind(room, idx, amount) {
  const p = room.players[idx];
  const blind = Math.min(p.chips, amount);
  p.chips -= blind;
  p.bet += blind;
  p.committed += blind;
  if (p.chips === 0) p.allIn = true;
}

function pendingList(room, startIdx) {
  const list = [];
  const n = room.players.length;
  for (let i = 0; i < n; i += 1) {
    const idx = (startIdx + i) % n;
    const p = room.players[idx];
    if (!p.folded && !p.allIn && (p.chips > 0 || p.bet > 0)) list.push(idx);
  }
  return list;
}

function toClientState(room, viewerId) {
  const seatStates = room.players.map((p, idx) => ({
    seat: idx,
    name: p.name,
    chips: p.chips,
    bet: p.bet,
    folded: p.folded,
    allIn: p.allIn,
    offline: p.offline,
    ready: p.ready,
    lastAction: p.lastAction,
    hand:
      p.id === viewerId || room.phase === "showdown" || p.folded
        ? p.hand
        : [{ back: true }, { back: true }],
  }));

  const stageToShow = room.phase === "preflop" ? 0 : room.phase === "flop" ? 3 : room.phase === "turn" ? 4 : 5;

  return {
    code: room.code,
    phase: room.phase,
    board: room.board.slice(0, stageToShow),
    pot: room.pot + room.players.reduce((s, p) => s + p.bet, 0),
    currentBet: room.currentBet,
    minRaise: room.minRaise,
    dealerIndex: room.dealerIndex,
    turn: room.turn,
    message: room.message,
    winners: room.winners,
    players: seatStates,
  };
}

function nextStreet(room) {
  resetBets(room);
  if (room.phase === "preflop") {
    burnAndDeal(room.board, room.deck, 3);
    room.phase = "flop";
  } else if (room.phase === "flop") {
    burnAndDeal(room.board, room.deck, 1);
    room.phase = "turn";
  } else if (room.phase === "turn") {
    burnAndDeal(room.board, room.deck, 1);
    room.phase = "river";
  } else {
    return showdown(room);
  }

  const first = firstActiveAfter(room, room.dealerIndex);
  room.pending = pendingList(room, first ?? 0);
  room.turn = room.pending[0] ?? null;
  room.message = `进入 ${room.phase.toUpperCase()}，轮到玩家 ${room.turn ?? "-"} `;
}

function showdown(room) {
  room.phase = "showdown";
  resetBets(room);
  const alive = room.players.filter((p) => !p.folded && p.hand.length === 2);
  if (alive.length === 0) return;
  const handByPlayer = new Map();
  alive.forEach((p) => {
    handByPlayer.set(p, bestHand([...p.hand, ...room.board]));
  });

  const sidePots = buildSidePots(room.players);
  const winnings = new Map();
  let leftover = 0;

  sidePots.forEach((pot) => {
    let best = null;
    let potWinners = [];

    pot.eligible.forEach((p) => {
      const hand = handByPlayer.get(p);
      if (!hand) return;
      if (!best) {
        best = hand;
        potWinners = [p];
        return;
      }
      const comp = compareHands(hand, best);
      if (comp > 0) {
        best = hand;
        potWinners = [p];
      } else if (comp === 0) {
        potWinners.push(p);
      }
    });

    if (potWinners.length === 0) {
      leftover += pot.amount;
      return;
    }

    const share = Math.floor(pot.amount / potWinners.length);
    const rem = pot.amount % potWinners.length;
    potWinners.forEach((player) => {
      winnings.set(player, (winnings.get(player) || 0) + share);
    });
    leftover += rem;
  });

  room.winners = [];
  winnings.forEach((amount, player) => {
    if (amount <= 0) return;
    player.chips += amount;
    room.winners.push({
      name: player.name,
      handName: handByPlayer.get(player)?.name || "高牌",
      win: amount,
    });
  });

  room.winners.sort((a, b) => b.win - a.win || a.name.localeCompare(b.name, "zh-CN"));
  room.pot = leftover;
  room.message = room.winners.length
    ? `比牌结束：${room.winners.map((w) => `${w.name}+${w.win}（${w.handName}）`).join("，")}`
    : "比牌结束：无人获胜";
  room.turn = null;
  scheduleNextHand(room);
}

function buildSidePots(players) {
  const entries = players
    .map((p) => ({ player: p, amount: p.committed || 0 }))
    .filter((e) => e.amount > 0);
  if (entries.length === 0) return [];

  const levels = Array.from(new Set(entries.map((e) => e.amount))).sort((a, b) => a - b);
  const pots = [];
  let prev = 0;

  levels.forEach((level) => {
    const contenders = entries.filter((e) => e.amount >= level).map((e) => e.player);
    const amount = (level - prev) * contenders.length;
    if (amount > 0) {
      const eligible = contenders.filter((p) => !p.folded);
      if (eligible.length > 0) {
        pots.push({ amount, eligible });
      }
    }
    prev = level;
  });

  return pots;
}

function handleAction(room, playerId, action) {
  const idx = room.players.findIndex((p) => p.id === playerId);
  if (idx < 0 || room.phase === "waiting" || room.turn !== idx) return;
  const player = room.players[idx];

  const callAmount = room.currentBet - player.bet;

  if (action.type === "fold") {
    player.folded = true;
    player.lastAction = "弃牌";
    room.message = `${player.name} 弃牌`;
    room.pending = room.pending.filter((i) => i !== idx);
    if (activePlayers(room).length <= 1) {
      // 直接获胜
      room.phase = "showdown";
      resetBets(room);
      const winner = activePlayers(room)[0];
      if (winner) {
        winner.chips += room.pot;
        room.winners = [{ name: winner.name, handName: "无人跟注" }];
      }
      room.message = `${winner?.name ?? "无人"} 获得底池`;
      room.turn = null;
      scheduleNextHand(room);
      return;
    }
  } else if (action.type === "check") {
    if (callAmount !== 0) return;
    player.lastAction = "过牌";
    room.message = `${player.name} 过牌`;
    room.pending = room.pending.filter((i) => i !== idx);
  } else if (action.type === "call") {
    if (callAmount <= 0) return;
    const pay = Math.min(callAmount, player.chips);
    player.chips -= pay;
    player.bet += pay;
    player.committed += pay;
    if (player.chips === 0) player.allIn = true;
    player.lastAction = `跟注 ${pay}`;
    room.message = `${player.name} 跟注 ${pay}`;
    room.pending = room.pending.filter((i) => i !== idx);
  } else if (action.type === "bet" || action.type === "raise") {
    const target = Number(action.to) || 0;
    const minTo = room.currentBet === 0 ? BIG_BLIND : room.currentBet + room.minRaise;
    if (target < minTo) return;
    const need = target - player.bet;
    const pay = Math.min(need, player.chips);
    player.chips -= pay;
    player.bet += pay;
    player.committed += pay;
    room.minRaise = target - room.currentBet;
    room.currentBet = player.bet;
    if (player.chips === 0) player.allIn = true;
    player.lastAction = player.allIn ? `全下 ${player.bet}` : `${action.type === "bet" ? "下注" : "加注"} ${player.bet}`;
    room.message = `${player.name} ${action.type === "bet" ? "下注" : "加注"} 到 ${player.bet}`;
    room.pending = pendingList(room, idx + 1);
  }

  // 所有人都行动完且下注持平 -> 下一轮
  if (room.pending.length === 0) {
    if (room.phase === "river" || activePlayers(room).length === 0) {
      showdown(room);
    } else {
      nextStreet(room);
    }
  } else {
    room.turn = room.pending[0];
  }
}

// 牌型评估
function bestHand(cards) {
  const combos = combinations(cards, 5);
  let best = evaluateFive(combos[0]);
  for (let i = 1; i < combos.length; i += 1) {
    const hand = evaluateFive(combos[i]);
    if (compareHands(hand, best) > 0) best = hand;
  }
  return best;
}

function combinations(arr, size) {
  const res = [];
  const n = arr.length;
  for (let a = 0; a < n - 4; a += 1) {
    for (let b = a + 1; b < n - 3; b += 1) {
      for (let c = b + 1; c < n - 2; c += 1) {
        for (let d = c + 1; d < n - 1; d += 1) {
          for (let e = d + 1; e < n; e += 1) {
            res.push([arr[a], arr[b], arr[c], arr[d], arr[e]]);
          }
        }
      }
    }
  }
  return res;
}

function evaluateFive(cards) {
  const values = cards.map((c) => c.value).sort((a, b) => b - a);
  const suitsList = cards.map((c) => c.suit);
  const counts = {};
  values.forEach((v) => {
    counts[v] = (counts[v] || 0) + 1;
  });
  const uniqueValues = Object.keys(counts)
    .map(Number)
    .sort((a, b) => b - a);
  const isFlush = suitsList.every((s) => s === suitsList[0]);

  let isStraight = false;
  let straightHigh = 0;
  if (uniqueValues.length === 5) {
    if (uniqueValues[0] - uniqueValues[4] === 4) {
      isStraight = true;
      straightHigh = uniqueValues[0];
    } else if (uniqueValues.join(",") === "14,5,4,3,2") {
      isStraight = true;
      straightHigh = 5;
    }
  }

  const groups = Object.entries(counts)
    .map(([value, count]) => ({ value: Number(value), count }))
    .sort((a, b) => b.count - a.count || b.value - a.value);

  if (isStraight && isFlush) {
    const isRoyal = straightHigh === 14 && uniqueValues.includes(10);
    return { category: 8, tiebreaker: [straightHigh], name: isRoyal ? "皇家同花顺" : "同花顺" };
  }

  if (groups[0].count === 4) {
    const kicker = groups[1].value;
    return { category: 7, tiebreaker: [groups[0].value, kicker], name: "四条" };
  }

  if (groups[0].count === 3 && groups[1].count === 2) {
    return { category: 6, tiebreaker: [groups[0].value, groups[1].value], name: "葫芦" };
  }

  if (isFlush) {
    return { category: 5, tiebreaker: values, name: "同花" };
  }

  if (isStraight) {
    return { category: 4, tiebreaker: [straightHigh], name: "顺子" };
  }

  if (groups[0].count === 3) {
    const kickers = groups.slice(1).map((g) => g.value);
    return { category: 3, tiebreaker: [groups[0].value, ...kickers], name: "三条" };
  }

  if (groups[0].count === 2 && groups[1].count === 2) {
    const highPair = Math.max(groups[0].value, groups[1].value);
    const lowPair = Math.min(groups[0].value, groups[1].value);
    const kicker = groups[2].value;
    return { category: 2, tiebreaker: [highPair, lowPair, kicker], name: "两对" };
  }

  if (groups[0].count === 2) {
    const kickers = groups.slice(1).map((g) => g.value);
    return { category: 1, tiebreaker: [groups[0].value, ...kickers], name: "一对" };
  }

  return { category: 0, tiebreaker: values, name: "高牌" };
}

function compareHands(a, b) {
  if (a.category !== b.category) return a.category - b.category;
  for (let i = 0; i < Math.max(a.tiebreaker.length, b.tiebreaker.length); i += 1) {
    const diff = (a.tiebreaker[i] || 0) - (b.tiebreaker[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

// Socket handlers
io.on("connection", (socket) => {
  // 新连接时发送当前房间列表
  broadcastRoomList();

  socket.on("create", ({ roomCode, name, buyIn }, ack) => {
    const code = (roomCode || "").trim().toUpperCase();
    if (!code) return ack?.({ error: "请输入房间代码" });
    if (rooms.has(code) && rooms.get(code).players.length > 0) {
      return ack?.({ error: "房间已存在，请直接加入或换一个代码" });
    }
    const room = getRoom(code);
    const { error, player } = addPlayer(room, socket, name, buyIn);
    if (error) return ack?.({ error });
    socket.join(code);
    ack?.({ ok: true, seat: room.players.length - 1, code });
    broadcastState(room);
  });

  socket.on("join", ({ roomCode, name, buyIn }, ack) => {
    const code = (roomCode || "").trim().toUpperCase();
    if (!code) return ack?.({ error: "请输入房间代码" });
    if (!rooms.has(code) || rooms.get(code).players.length === 0) {
      return ack?.({ error: "房间不存在，请先创建" });
    }
    const room = rooms.get(code);
    const { error, player } = addPlayer(room, socket, name, buyIn);
    if (error) return ack?.({ error });
    socket.join(code);
    ack?.({ ok: true, seat: room.players.length - 1, code });
    broadcastState(room);
  });

  socket.on("ready", ({ code }) => {
    const room = rooms.get(code);
    if (!room) return;
    const player = room.players.find((p) => p.id === socket.id);
    if (!player) return;
    if (room.phase !== "waiting") return;
    player.ready = !player.ready;
    room.message = player.ready
      ? `${player.name} 已准备`
      : `${player.name} 取消准备`;
    broadcastState(room);
    tryAutoStart(room);
  });

  socket.on("action", ({ code, action }) => {
    const room = rooms.get(code);
    if (!room) return;
    handleAction(room, socket.id, action);
    broadcastState(room);
  });

  socket.on("leave", ({ code }) => {
    const room = rooms.get(code);
    if (!room) return;
    removePlayer(room, socket.id);
    socket.leave(code);
    broadcastState(room);
  });

  socket.on("disconnecting", () => {
    const codes = Array.from(socket.rooms).filter((r) => rooms.has(r));
    codes.forEach((code) => {
      const room = rooms.get(code);
      if (room) {
        removePlayer(room, socket.id);
        broadcastState(room);
      }
    });
  });
});

const roomTimers = new Map();

function tryAutoStart(room) {
  if (room.phase !== "waiting") return;
  if (room.players.length < 2) return;
  if (!room.players.every((p) => p.ready)) return;

  // 所有人准备好了，延迟 1 秒开局
  if (roomTimers.has(room.code)) return;
  room.message = "所有玩家已准备，即将开始...";
  broadcastState(room);

  const timer = setTimeout(() => {
    roomTimers.delete(room.code);
    if (room.phase !== "waiting" || room.players.length < 2) return;
    startHand(room);
    room.players.forEach((p) => { p.ready = false; });
    broadcastState(room);
  }, 1500);
  roomTimers.set(room.code, timer);
}

function scheduleNextHand(room) {
  // 摊牌后延迟进入下一局的等待状态
  if (roomTimers.has(room.code)) clearTimeout(roomTimers.get(room.code));
  const timer = setTimeout(() => {
    roomTimers.delete(room.code);
    room.players = room.players.filter((p) => !p.offline);
    if (room.players.length === 0) {
      room.phase = "waiting";
      room.turn = null;
      room.pending = [];
      room.currentBet = 0;
      room.minRaise = BIG_BLIND;
      room.board = [];
      room.winners = [];
      room.message = "等待玩家加入";
      broadcastRoomList();
      return;
    }
    room.phase = "waiting";
    room.dealerIndex = room.dealerIndex % room.players.length;
    room.dealerIndex = (room.dealerIndex + 1) % room.players.length;
    room.players.forEach((p) => {
      p.ready = false;
      p.hand = [];
      p.bet = 0;
      p.folded = false;
      p.allIn = false;
      p.offline = false;
      p.committed = 0;
    });
    room.board = [];
    room.winners = [];
    room.turn = null;
    room.message = "请点击准备开始下一局";
    broadcastState(room);
  }, 3000);
  roomTimers.set(room.code, timer);
}

function broadcastState(room) {
  room.players.forEach((p) => {
    io.to(p.id).emit("state", toClientState(room, p.id));
  });
  broadcastRoomList();
}

function broadcastRoomList() {
  const list = [];
  for (const [code, room] of rooms) {
    if (room.players.length > 0) {
      list.push({
        code,
        playerCount: room.players.length,
        maxSeats: MAX_SEATS,
        phase: room.phase,
        names: room.players.map((p) => p.name),
      });
    }
  }
  io.emit("rooms-list", list);
}

// 静态资源
app.use(express.static(path.join(__dirname, "public")));
app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

server.listen(PORT, () => {
  console.log(`Poker server running on http://localhost:${PORT}`);
});
