// 加入をかけた勝負のゲームエンジン（オセロ／チンチロ／将棋／GOLD RUSH AUCTION）
// 依存ゼロ。サーバー側で判定する純粋ロジックのみ（状態はJSON保存可能な形）。
// プレイヤーは 0=提案側 / 1=相手側。将棋の駒所有者は 1=先手（提案側）/ 2=後手（相手側）。

// ---------- 共通: 乱数（テスト用にシード固定も可能） ----------
export function makeRng(seed) {
  if (seed === undefined || seed === null || seed === '') return Math.random;
  let a = (Number(seed) >>> 0) || 1;
  return function () { // mulberry32
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const shuffle = (arr, rng) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

// ================= オセロ =================
// board: 64マス。0=空き, 1=黒（提案側・先手）, 2=白（相手側・後手）
export const OTHELLO_DIRS = [[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]];
export function othelloNew() {
  const board = Array(64).fill(0);
  board[27] = 2; board[28] = 1; board[35] = 1; board[36] = 2;
  return { board, turn: 1, passCount: 0, lastMove: null, log: [] };
}
export function othelloFlips(board, cell, color) {
  if (board[cell] !== 0) return [];
  const r = Math.floor(cell / 8), c = cell % 8, enemy = color === 1 ? 2 : 1, flips = [];
  for (const [dr, dc] of OTHELLO_DIRS) {
    const line = [];
    let rr = r + dr, cc = c + dc;
    while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8 && board[rr * 8 + cc] === enemy) {
      line.push(rr * 8 + cc); rr += dr; cc += dc;
    }
    if (line.length && rr >= 0 && rr < 8 && cc >= 0 && cc < 8 && board[rr * 8 + cc] === color)
      flips.push(...line);
  }
  return flips;
}
export const othelloLegalMoves = (board, color) =>
  board.map((v, i) => i).filter(i => othelloFlips(board, i, color).length > 0);
export const othelloCounts = board => ({
  black: board.filter(v => v === 1).length,
  white: board.filter(v => v === 2).length,
});
// 1手進める。戻り値 {state, finished, winner:0|1|null(引き分け), note}
export function othelloMove(state, player, cell) {
  const color = player + 1;
  if (state.turn !== color) throw new Error('あなたの番ではありません');
  const flips = othelloFlips(state.board, cell, color);
  if (!flips.length) throw new Error('そこには置けません（相手の石を挟める場所に置いてください）');
  const s = JSON.parse(JSON.stringify(state));
  s.board[cell] = color;
  for (const f of flips) s.board[f] = color;
  s.lastMove = cell;
  const coord = 'abcdefgh'[cell % 8] + (Math.floor(cell / 8) + 1);
  s.log.push(`${color === 1 ? '黒' : '白'}: ${coord}（${flips.length}枚返し）`);
  const enemy = color === 1 ? 2 : 1;
  if (othelloLegalMoves(s.board, enemy).length) { s.turn = enemy; s.passCount = 0; }
  else if (othelloLegalMoves(s.board, color).length) {
    s.log.push(`${enemy === 1 ? '黒' : '白'}は置ける場所がなくパス`);
    s.turn = color; s.passCount = (s.passCount || 0) + 1;
  } else {
    const { black, white } = othelloCounts(s.board);
    const winner = black === white ? null : (black > white ? 0 : 1);
    return { state: s, finished: true, winner,
             note: `終局: 黒${black}枚 対 白${white}枚` + (winner === null ? '（引き分け）' : '') };
  }
  return { state: s, finished: false, winner: null, note: '' };
}

// ================= チンチロ =================
// サイコロ3個。目なしなら1ターンに最大3回まで振り直せる。
// 役の強さ: ピンゾロ > ゾロ目(6>5>4>3>2) > シゴロ > 通常の目(6>…>1) > 目なし > ヒフミ
export function chinchiroEvaluate(dice) {
  const d = [...dice].sort((a, b) => a - b);
  if (d[0] === 1 && d[1] === 1 && d[2] === 1)
    return { name: 'ピンゾロ', rank: 7, value: 1, label: 'ピンゾロ（1のゾロ目）' };
  if (d[0] === d[1] && d[1] === d[2])
    return { name: 'ゾロ目', rank: 6, value: d[0], label: `${d[0]}のゾロ目` };
  if (d.join(',') === '4,5,6')
    return { name: 'シゴロ', rank: 5, value: 0, label: 'シゴロ（4・5・6）' };
  if (d.join(',') === '1,2,3')
    return { name: 'ヒフミ', rank: 1, value: 0, label: 'ヒフミ（1・2・3）' };
  // ペア＋残り1個が「目」
  if (d[0] === d[1]) return { name: '目', rank: 4, value: d[2], label: `${d[2]}の目` };
  if (d[1] === d[2]) return { name: '目', rank: 4, value: d[0], label: `${d[0]}の目` };
  return { name: '目なし', rank: 2, value: 0, label: '目なし' };
}
const chinchiroScore = hand => hand.rank * 10 + hand.value;
export function chinchiroNew() {
  return { turn: 0, rollsLeft: 3, hands: [null, null], dice: [null, null], log: [] };
}
// 1回振る。目なしで振り直しが残っていれば同じ人の番のまま。
export function chinchiroRoll(state, player, rng = Math.random) {
  if (state.turn !== player) throw new Error('あなたの番ではありません');
  const s = JSON.parse(JSON.stringify(state));
  const dice = [0, 0, 0].map(() => 1 + Math.floor(rng() * 6));
  const hand = chinchiroEvaluate(dice);
  s.dice[player] = dice;
  s.rollsLeft -= 1;
  s.log.push(`${player === 0 ? '提案側' : '相手側'}: ${dice.join('・')} → ${hand.label}` +
             (hand.name === '目なし' && s.rollsLeft > 0 ? `（あと${s.rollsLeft}回振り直せる）` : ''));
  if (hand.name === '目なし' && s.rollsLeft > 0)
    return { state: s, finished: false, winner: null, note: '目なし。もう一度振れます' };
  s.hands[player] = hand;
  if (player === 0) {
    s.turn = 1; s.rollsLeft = 3;
    return { state: s, finished: false, winner: null, note: '' };
  }
  const a = chinchiroScore(s.hands[0]), b = chinchiroScore(s.hands[1]);
  const winner = a === b ? null : (a > b ? 0 : 1);
  return { state: s, finished: true, winner,
           note: `提案側「${s.hands[0].label}」対 相手側「${s.hands[1].label}」` +
                 (winner === null ? '（引き分け）' : '') };
}

// ================= 将棋 =================
// board: 81マス（row0=後手側の1段目、row8=先手側の9段目）。駒 {t:'FU', o:1|2, p:成りbool}
export const SHOGI_KANJI = { FU: '歩', KY: '香', KE: '桂', GI: '銀', KI: '金', KA: '角', HI: '飛', OU: '玉',
                             '+FU': 'と', '+KY': '成香', '+KE': '成桂', '+GI': '成銀', '+KA': '馬', '+HI': '龍' };
const PROMOTABLE = ['FU', 'KY', 'KE', 'GI', 'KA', 'HI'];
const HAND_TYPES = ['HI', 'KA', 'KI', 'GI', 'KE', 'KY', 'FU'];
export function shogiNew() {
  const board = Array(81).fill(null);
  const back = ['KY', 'KE', 'GI', 'KI', 'OU', 'KI', 'GI', 'KE', 'KY'];
  back.forEach((t, c) => {
    board[c] = { t, o: 2, p: false };
    board[8 * 9 + c] = { t, o: 1, p: false };
  });
  board[1 * 9 + 1] = { t: 'HI', o: 2, p: false };
  board[1 * 9 + 7] = { t: 'KA', o: 2, p: false };
  board[7 * 9 + 1] = { t: 'KA', o: 1, p: false };
  board[7 * 9 + 7] = { t: 'HI', o: 1, p: false };
  for (let c = 0; c < 9; c++) {
    board[2 * 9 + c] = { t: 'FU', o: 2, p: false };
    board[6 * 9 + c] = { t: 'FU', o: 1, p: false };
  }
  const emptyHand = () => Object.fromEntries(HAND_TYPES.map(t => [t, 0]));
  const s = { board, hands: { 1: emptyHand(), 2: emptyHand() }, turn: 1,
              moveCount: 0, lastMove: null, log: [], history: [] };
  s.history.push({ hash: shogiHash(s), mover: null, checked: false });
  return s;
}
export function shogiHash(s) {
  const b = s.board.map(p => p ? `${p.o}${p.p ? '+' : ''}${p.t}` : '..').join(',');
  const h = [1, 2].map(o => HAND_TYPES.map(t => s.hands[o][t] || 0).join('.')).join('/');
  return `${b}|${h}|${s.turn}`;
}
const inBoard = (r, c) => r >= 0 && r < 9 && c >= 0 && c < 9;
const idx = (r, c) => r * 9 + c;
// 駒の利き（移動先候補。味方駒のあるマスは除く、敵駒は取れる）
function pieceDestinations(board, r, c) {
  const piece = board[idx(r, c)];
  if (!piece) return [];
  const fwd = piece.o === 1 ? -1 : 1;
  const steps = [], slides = [];
  const goldSteps = [[fwd,-1],[fwd,0],[fwd,1],[0,-1],[0,1],[-fwd,0]];
  if (piece.p && ['FU','KY','KE','GI'].includes(piece.t)) steps.push(...goldSteps);
  else switch (piece.t) {
    case 'FU': steps.push([fwd, 0]); break;
    case 'KY': slides.push([fwd, 0]); break;
    case 'KE': steps.push([2 * fwd, -1], [2 * fwd, 1]); break;
    case 'GI': steps.push([fwd,-1],[fwd,0],[fwd,1],[-fwd,-1],[-fwd,1]); break;
    case 'KI': steps.push(...goldSteps); break;
    case 'KA': slides.push([-1,-1],[-1,1],[1,-1],[1,1]);
               if (piece.p) steps.push([-1,0],[1,0],[0,-1],[0,1]); break;
    case 'HI': slides.push([-1,0],[1,0],[0,-1],[0,1]);
               if (piece.p) steps.push([-1,-1],[-1,1],[1,-1],[1,1]); break;
    case 'OU': steps.push([-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]); break;
  }
  const dests = [];
  for (const [dr, dc] of steps) {
    const rr = r + dr, cc = c + dc;
    if (inBoard(rr, cc) && board[idx(rr, cc)]?.o !== piece.o) dests.push([rr, cc]);
  }
  for (const [dr, dc] of slides) {
    let rr = r + dr, cc = c + dc;
    while (inBoard(rr, cc)) {
      const q = board[idx(rr, cc)];
      if (q?.o === piece.o) break;
      dests.push([rr, cc]);
      if (q) break;
      rr += dr; cc += dc;
    }
  }
  return dests;
}
export function shogiInCheck(board, owner) {
  const k = board.findIndex(p => p && p.t === 'OU' && p.o === owner);
  if (k < 0) return true;
  const kr = Math.floor(k / 9), kc = k % 9;
  for (let r = 0; r < 9; r++) for (let c = 0; c < 9; c++) {
    const p = board[idx(r, c)];
    if (p && p.o !== owner && pieceDestinations(board, r, c).some(([rr, cc]) => rr === kr && cc === kc))
      return true;
  }
  return false;
}
const inPromotionZone = (owner, r) => owner === 1 ? r <= 2 : r >= 6;
const mustPromote = (piece, toR) => {
  if (piece.p) return false;
  if (['FU', 'KY'].includes(piece.t)) return piece.o === 1 ? toR === 0 : toR === 8;
  if (piece.t === 'KE') return piece.o === 1 ? toR <= 1 : toR >= 7;
  return false;
};
function applyShogiMoveRaw(s, move) {
  // 候補手の検証で何度も呼ばれるため、盤面と持ち駒だけを複製する（履歴・ログは共有）
  const next = { ...s, board: s.board.map(p => p ? { ...p } : null),
                 hands: { 1: { ...s.hands[1] }, 2: { ...s.hands[2] } } };
  const owner = next.turn;
  if (move.from) {
    const [fr, fc] = move.from, [tr, tc] = move.to;
    const piece = next.board[idx(fr, fc)];
    const captured = next.board[idx(tr, tc)];
    if (captured) next.hands[owner][captured.t] = (next.hands[owner][captured.t] || 0) + 1;
    next.board[idx(fr, fc)] = null;
    next.board[idx(tr, tc)] = { t: piece.t, o: owner, p: piece.p || !!move.promote };
  } else { // 打ち
    next.hands[owner][move.piece] -= 1;
    next.board[idx(move.to[0], move.to[1])] = { t: move.piece, o: owner, p: false };
  }
  next.turn = owner === 1 ? 2 : 1;
  next.moveCount = (next.moveCount || 0) + 1;
  next.lastMove = move;
  return next;
}
// 合法手の一覧。move = {from:[r,c]|null, to:[r,c], piece?:持ち駒種, promote:bool}
export function shogiLegalMoves(s, owner = s.turn, depth = 0) {
  const moves = [];
  for (let r = 0; r < 9; r++) for (let c = 0; c < 9; c++) {
    const piece = s.board[idx(r, c)];
    if (!piece || piece.o !== owner) continue;
    for (const [tr, tc] of pieceDestinations(s.board, r, c)) {
      if (s.board[idx(tr, tc)]?.t === 'OU') continue; // 玉は取らない（王手で止まる）
      const canPromote = !piece.p && PROMOTABLE.includes(piece.t) &&
        (inPromotionZone(owner, r) || inPromotionZone(owner, tr));
      if (mustPromote(piece, tr)) moves.push({ from: [r, c], to: [tr, tc], promote: true });
      else {
        moves.push({ from: [r, c], to: [tr, tc], promote: false });
        if (canPromote) moves.push({ from: [r, c], to: [tr, tc], promote: true });
      }
    }
  }
  // 持ち駒を打つ（二歩・行き場のない駒・打ち歩詰めは禁止）
  for (const t of HAND_TYPES) {
    if (!(s.hands[owner][t] > 0)) continue;
    for (let r = 0; r < 9; r++) for (let c = 0; c < 9; c++) {
      if (s.board[idx(r, c)]) continue;
      if (['FU', 'KY'].includes(t) && (owner === 1 ? r === 0 : r === 8)) continue;
      if (t === 'KE' && (owner === 1 ? r <= 1 : r >= 7)) continue;
      if (t === 'FU') { // 二歩: 同じ筋に自分の成っていない歩があれば打てない
        let nifu = false;
        for (let rr = 0; rr < 9; rr++) {
          const q = s.board[idx(rr, c)];
          if (q && q.o === owner && q.t === 'FU' && !q.p) { nifu = true; break; }
        }
        if (nifu) continue;
      }
      moves.push({ from: null, to: [r, c], piece: t, promote: false });
    }
  }
  return moves.filter(move => {
    const next = applyShogiMoveRaw({ ...s, turn: owner }, move);
    if (shogiInCheck(next.board, owner)) return false; // 自分の玉が取られる手は不可
    // 打ち歩詰め: 歩を打って相手が詰む手は反則
    if (!move.from && move.piece === 'FU' && depth < 3) {
      const enemy = owner === 1 ? 2 : 1;
      if (shogiInCheck(next.board, enemy) && shogiLegalMoves(next, enemy, depth + 1).length === 0)
        return false;
    }
    return true;
  });
}
const shogiMoveLabel = (s, move) => {
  const [tr, tc] = move.to;
  const dest = `${9 - tc}${'一二三四五六七八九'[tr]}`;
  if (!move.from) return `${dest}${SHOGI_KANJI[move.piece]}打`;
  const piece = s.board[idx(move.from[0], move.from[1])];
  const name = SHOGI_KANJI[(piece.p ? '+' : '') + piece.t];
  return `${dest}${name}${move.promote && !piece.p ? '成' : ''}`;
};
// 1手指す。詰み・手詰まりは指した側の勝ち、千日手は引き分け
// （ただし連続王手の千日手は王手をかけ続けた側の負け）。
export function shogiMove(state, player, move) {
  const owner = player + 1;
  if (state.turn !== owner) throw new Error('あなたの番ではありません');
  const legal = shogiLegalMoves(state, owner);
  const match = legal.find(m =>
    JSON.stringify(m.from) === JSON.stringify(move.from ?? null) &&
    JSON.stringify(m.to) === JSON.stringify(move.to) &&
    (m.piece || null) === (move.piece || null) &&
    !!m.promote === !!move.promote);
  if (!match) throw new Error('その手は指せません（駒の動き・二歩・打ち歩詰め・王手放置などを確認してください）');
  const label = shogiMoveLabel(state, match);
  const s = applyShogiMoveRaw(state, match);
  const enemy = owner === 1 ? 2 : 1;
  const gaveCheck = shogiInCheck(s.board, enemy);
  s.log = [...(state.log || []), `${s.moveCount}. ${owner === 1 ? '▲' : '△'}${label}${gaveCheck ? '（王手）' : ''}`];
  s.history = [...(state.history || []), { hash: shogiHash(s), mover: owner, checked: gaveCheck }];
  const enemyMoves = shogiLegalMoves(s, enemy);
  if (enemyMoves.length === 0)
    return { state: s, finished: true, winner: player,
             note: gaveCheck ? `詰み（${s.moveCount}手）` : `手詰まり（${s.moveCount}手）` };
  // 千日手: 同じ局面が4回現れたら引き分け。連続王手なら王手をかけた側の負け。
  const hash = shogiHash(s);
  const occurrences = s.history.map((h, i) => h.hash === hash ? i : -1).filter(i => i >= 0);
  if (occurrences.length >= 4) {
    const since = s.history.slice(occurrences[0] + 1);
    for (const side of [1, 2]) {
      const sideMoves = since.filter(h => h.mover === side);
      if (sideMoves.length && sideMoves.every(h => h.checked))
        return { state: s, finished: true, winner: side === 1 ? 1 : 0,
                 note: `連続王手の千日手（${side === 1 ? '先手' : '後手'}の反則負け）` };
    }
    return { state: s, finished: true, winner: null, note: '千日手（引き分け）' };
  }
  return { state: s, finished: false, winner: null, note: gaveCheck ? '王手' : '' };
}

// ================= GOLD RUSH AUCTION =================
// ユーザー仕様: 2人・初期30コイン・8ターン・秘密入札（0〜所持、同額は両者落札なし）
// 商品: 金貨の山5×3 / ルビー10×2 / 王冠15×2 / 呪いの宝箱×1（0/5/10/20 各25%）
// イベント: 通常40% / 宝石ブーム20% / 不景気15% / 王室の買い取り15% / 偽物発覚10%
// 連続落札ボーナス+3、最終ターンは価値2倍（イベント適用後、宝箱も2倍）
export const AUCTION_ITEMS = {
  coins:  { label: '金貨の山', baseValue: 5, count: 3 },
  ruby:   { label: 'ルビー',   baseValue: 10, count: 2 },
  crown:  { label: '王冠',     baseValue: 15, count: 2 },
  chest:  { label: '呪いの宝箱', baseValue: null, count: 1 },
};
export const AUCTION_EVENTS = [
  { key: 'normal',  label: '通常市場',     rate: 0.40, desc: '特殊効果なし' },
  { key: 'boom',    label: '宝石ブーム',   rate: 0.20, desc: 'ルビーと王冠の価値+5' },
  { key: 'slump',   label: '不景気',       rate: 0.15, desc: '商品価値-3（最低0、呪いの宝箱は除く）' },
  { key: 'royal',   label: '王室の買い取り', rate: 0.15, desc: '商品価値+5（呪いの宝箱は除く）' },
  { key: 'fake',    label: '偽物発覚',     rate: 0.10, desc: '落札後50%で偽物（価値0）。呪いの宝箱は除く' },
];
function auctionDrawEvent(rng) {
  let x = rng();
  for (const ev of AUCTION_EVENTS) { if (x < ev.rate) return ev.key; x -= ev.rate; }
  return 'normal';
}
// イベント適用後の表示価値（宝箱は不明なのでnull）。最終ターンの2倍は含まない。
export function auctionItemValue(itemKey, eventKey) {
  const item = AUCTION_ITEMS[itemKey];
  if (itemKey === 'chest') return null;
  let v = item.baseValue;
  if (eventKey === 'boom' && ['ruby', 'crown'].includes(itemKey)) v += 5;
  if (eventKey === 'slump') v = Math.max(0, v - 3);
  if (eventKey === 'royal') v += 5;
  return v;
}
export function auctionNew(rng = Math.random) {
  const deck = shuffle(Object.entries(AUCTION_ITEMS)
    .flatMap(([key, def]) => Array(def.count).fill(key)), rng);
  return { turn: 1, totalTurns: 8, deck, event: auctionDrawEvent(rng),
           coins: [30, 30], bids: [null, null], phase: 'bidding',
           lastWinner: null, history: [], lastResult: null, log: [] };
}
export const auctionCurrentItem = s => s.deck[s.turn - 1];
// 入札を確定する。両者確定で解決し phase='result' になる（nextで次ターンへ）。
export function auctionBid(state, player, amount, rng = Math.random) {
  const s = JSON.parse(JSON.stringify(state));
  if (s.phase !== 'bidding') throw new Error('今は入札できません（結果表示中です）');
  if (s.bids[player] !== null) throw new Error('入札は確定済みで変更できません');
  if (!Number.isInteger(amount) || amount < 0 || amount > s.coins[player])
    throw new Error(`入札額は0〜所持コイン（${s.coins[player]}枚）の整数にしてください`);
  s.bids[player] = amount;
  if (s.bids[0] === null || s.bids[1] === null)
    return { state: s, finished: false, winner: null, note: '相手の入札を待っています' };
  // 解決
  const itemKey = auctionCurrentItem(s);
  const item = AUCTION_ITEMS[itemKey];
  const isFinal = s.turn === s.totalTurns;
  let winner = null;
  if (s.bids[0] !== s.bids[1]) winner = s.bids[0] > s.bids[1] ? 0 : 1;
  let gained = 0, bonus = 0, valueNote = '';
  if (winner !== null) {
    s.coins[winner] -= s.bids[winner];
    if (itemKey === 'chest') {
      const roll = [0, 5, 10, 20][Math.floor(rng() * 4)]; // 各25%
      gained = isFinal ? roll * 2 : roll;
      valueNote = `呪いの宝箱の中身は${roll}コイン${isFinal ? '（最終ターンで2倍）' : ''}`;
    } else if (s.event === 'fake' && rng() < 0.5) {
      gained = 0;
      valueNote = '偽物だった！ 獲得コインは0';
    } else {
      const v = auctionItemValue(itemKey, s.event);
      gained = isFinal ? v * 2 : v;
      valueNote = `${item.label}の価値は${v}コイン${isFinal ? '（最終ターンで2倍）' : ''}` +
                  (s.event === 'fake' ? '（本物だった）' : '');
    }
    if (s.lastWinner === winner) { bonus = 3; } // 連続落札ボーナス
    s.coins[winner] += gained + bonus;
  }
  const result = { turn: s.turn, item: itemKey, itemLabel: item.label, event: s.event,
                   bids: [...s.bids], winner, gained, bonus, valueNote,
                   coinsAfter: [...s.coins] };
  s.history.push(result);
  s.lastResult = result;
  s.lastWinner = winner; // 同額・落札なしで連続はリセット
  s.log.push(`第${s.turn}ターン ${item.label}: 入札 ${s.bids[0]} 対 ${s.bids[1]} → ` +
    (winner === null ? '同額のため両者落札なし（コイン消費なし）'
      : `${winner === 0 ? '提案側' : '相手側'}が落札。${valueNote}` +
        (bonus ? `。連続落札ボーナス+${bonus}` : '') +
        `。所持コイン ${s.coins[0]} 対 ${s.coins[1]}`));
  s.phase = 'result';
  return { state: s, finished: false, winner: null, note: valueNote };
}
// 結果表示から次ターンへ。第8ターンの後は終了（最終コインが多い方が勝ち、同数は引き分け）。
export function auctionNext(state, rng = Math.random) {
  const s = JSON.parse(JSON.stringify(state));
  if (s.phase !== 'result') throw new Error('まだ結果が出ていません');
  if (s.turn >= s.totalTurns) {
    const winner = s.coins[0] === s.coins[1] ? null : (s.coins[0] > s.coins[1] ? 0 : 1);
    return { state: s, finished: true, winner,
             note: `最終コイン ${s.coins[0]} 対 ${s.coins[1]}` + (winner === null ? '（引き分け）' : '') };
  }
  s.turn += 1;
  s.event = auctionDrawEvent(rng);
  s.bids = [null, null];
  s.phase = 'bidding';
  s.lastResult = null;
  return { state: s, finished: false, winner: null, note: '' };
}
