// 宗教ゲーム（仮）プレイヤー同士版 第2段階（戦争）＋プレイヤーアイコン＋宗教バナー＋役職・戦争投票＋シーズン制・合併＋聖地育成・教理の深化＋加入をかけた勝負
// 依存ゼロ: Node標準ライブラリのみ (http + SSE)。データはJSONファイル保存。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { makeRng, othelloNew, othelloMove, othelloLegalMoves, othelloCounts,
         chinchiroNew, chinchiroRoll,
         shogiNew, shogiMove, shogiLegalMoves, shogiInCheck,
         auctionNew, auctionBid, auctionNext, auctionCurrentItem, auctionItemValue,
         AUCTION_ITEMS, AUCTION_EVENTS } from './games.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
// データ保存先の優先順位:
//   1. DATA_FILE（ファイルパスを直接指定。テスト用）
//   2. DATA_DIR（保存先ディレクトリを直接指定）
//   3. RAILWAY_VOLUME_MOUNT_PATH（RailwayがVolume接続時に自動で設定する）
//   4. アプリ直下の data.json（ローカル開発用。RailwayではVolumeなしだと再デプロイで消える）
const DATA_DIR = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || __dirname;
const DATA_FILE = process.env.DATA_FILE || path.join(DATA_DIR, 'data.json');
fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });

// ---------- 戦争設定（環境変数で調整可） ----------
const numEnv = (name, def, min, max) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && process.env[name] !== undefined
    ? Math.min(max, Math.max(min, v)) : def;
};
const WAR_PREP_MS = numEnv('WAR_PREP_MS', 60_000, 0, 3_600_000);          // 宣戦布告→開戦までの準備期間
// 1ラウンドの投票受付時間（時間制限）。WAR_ROUND_MS は旧名として互換維持
const WAR_VOTE_MS = process.env.WAR_VOTE_MS !== undefined
  ? numEnv('WAR_VOTE_MS', 30_000, 1_000, 3_600_000)
  : numEnv('WAR_ROUND_MS', 30_000, 1_000, 3_600_000);
const WAR_DEFECT_CHANCE = numEnv('WAR_DEFECT_CHANCE', 0.35, 0, 1);         // 寝返り工作の成功率
const WAR_REPUTATION_COOLDOWN_MS = numEnv('WAR_REPUTATION_COOLDOWN_MS', 600_000, 0, 86_400_000); // 仕掛けた側の勧誘不可期間
const FORCED_CONVERSION_LOCK_MS = numEnv('FORCED_CONVERSION_LOCK_MS', 7 * 86_400_000, 0, 365 * 86_400_000); // 強制改宗の拘束期間（既定7日、その宗教が消滅したら早期解除）
const WAR_GENERAL_VOTE_WEIGHT = numEnv('WAR_GENERAL_VOTE_WEIGHT', 2, 1, 10); // 武将の投票の重み（既定2票）

// ---------- シーズン制・合併設定（環境変数で調整可） ----------
const SEASON_MS = numEnv('SEASON_MS', 30 * 86_400_000, 1_000, 365 * 86_400_000); // シーズン期間（既定30日）
const SEASON_UNIFICATION_MIN_POPULATION = numEnv('SEASON_UNIFICATION_MIN_POPULATION', 10, 1, 100_000);
// ↑ 過半数による即統一勝利が有効になる最低人口（既定10人）。
//   人口が少ない序盤に「1人で宗教を興しただけで100%」となって即終了しないための下限。
const MERGER_PROPOSAL_TTL_MS = numEnv('MERGER_PROPOSAL_TTL_MS', 7 * 86_400_000, 1_000, 365 * 86_400_000); // 合併提案の有効期間（既定7日）

// ---------- 聖地育成・教理の深化設定 ----------
// 聖地: 信者の活動（入信・戦争勝利・合併など）で「聖地ポイント」が溜まり、
// 教主が施設を強化できる。効果は戦争の本山耐久・防御・祈りに控えめに上乗せされる。
const HOLY_FACILITIES = {
  shrine: { label: '本殿',   maxLevel: 5, effectLabel: '本山耐久+10',       bonus: lv => ({ hp: 10 * lv }) },
  wall:   { label: '城壁',   maxLevel: 5, effectLabel: '防御の軽減+5',     bonus: lv => ({ defend: 5 * lv }) },
  prayer: { label: '祈祷堂', maxLevel: 5, effectLabel: '祈りの回復+5',     bonus: lv => ({ pray: 5 * lv }) },
};
// 施設強化コスト（現在Lv→次Lv）: 10, 20, 30, 40, 50
const holyUpgradeCost = level => 10 + 10 * level;
// ポイント獲得量
const HOLY_POINTS = { join: 5, warWin: 30, merger: 20 };
// 教理の深化: 存続日数と信者数に応じて、教理に新しい章を書き足せる。
// 追加できる章数 = 信者数÷STEP（切り捨て）+ 存続期間÷AGE_MS（切り捨て）、上限あり。
const DOCTRINE_CHAPTER_MEMBER_STEP = numEnv('DOCTRINE_CHAPTER_MEMBER_STEP', 5, 1, 10_000);
const DOCTRINE_CHAPTER_AGE_MS = numEnv('DOCTRINE_CHAPTER_AGE_MS', 7 * 86_400_000, 1_000, 365 * 86_400_000);
const DOCTRINE_CHAPTER_MAX = numEnv('DOCTRINE_CHAPTER_MAX', 20, 0, 100);
// 戦争の行動は宗教として1つだけ実行する。効果量は信者数で増える
// （攻撃 20+10×信者数 / 防御の軽減 15+10×信者数 / 祈りの回復 10+10×信者数 / 寝返り工作は相手1人）
const warAttackPower = n => 20 + 10 * n;
const warDefendPower = n => 15 + 10 * n;
const warPrayPower = n => 10 + 10 * n;
const WAR_ACTIONS = ['attack', 'defend', 'pray', 'defect'];
const WAR_ACTION_LABEL = { attack: '攻撃', defend: '防御', pray: '祈り', defect: '寝返り工作' };

// ---------- 役職と権限 ----------
// 教主が信者に役職を任命・変更・剥奪（一般信者に戻す）できる。教主自体は任命対象外。
const ROLES = {
  leader:     { label: '教主',     voteWeight: 1,
                permissions: ['役職の任命・変更・剥奪', '入信承認', '招待（勧誘）', '宣戦布告', '宗教バナー設定', '戦争投票1票（同票時は教主の票を優先）'] },
  executive:  { label: '幹部',     voteWeight: 1,
                permissions: ['入信承認', '招待（勧誘）', '宣戦布告', '戦争投票1票'] },
  missionary: { label: '布教師',   voteWeight: 1,
                permissions: ['招待（勧誘）', '戦争投票1票'] },
  general:    { label: '武将',     voteWeight: WAR_GENERAL_VOTE_WEIGHT,
                permissions: [`戦争投票${WAR_GENERAL_VOTE_WEIGHT}票（重い）`] },
  member:     { label: '一般信者', voteWeight: 1,
                permissions: ['戦争投票1票'] },
};
const ASSIGNABLE_ROLES = ['executive', 'missionary', 'general', 'member'];
const roleOf = u => (u?.religionId && ROLES[u.role] ? u.role : (u?.religionId ? 'member' : null));
const voteWeightOf = u => ROLES[roleOf(u)]?.voteWeight || 1;
const canApproveApplications = u => ['leader', 'executive'].includes(roleOf(u));
const canInvite = u => ['leader', 'executive', 'missionary'].includes(roleOf(u));
const canDeclareWar = u => ['leader', 'executive'].includes(roleOf(u));

// ---------- プレイヤーアイコン／宗教バナー設定 ----------
const ICON_MAX_BYTES = numEnv('ICON_MAX_BYTES', 256 * 1024, 1024, 2 * 1024 * 1024); // デコード後サイズ上限（既定256KB）
const BANNER_MAX_BYTES = numEnv('BANNER_MAX_BYTES', 512 * 1024, 1024, 4 * 1024 * 1024); // 宗教バナー上限（既定512KB、横長画像）
// 許可形式とマジックバイト（SVGはスクリプト混入の恐れがあるため不可）
const ICON_TYPES = {
  'image/png': b => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  'image/jpeg': b => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/gif': b => b.length > 6 && b.toString('ascii', 0, 4) === 'GIF8',
  'image/webp': b => b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP',
};
// data URLを検証し、正規化した文字列を返す。不正なら null
function validateImage(v, maxBytes) {
  if (typeof v !== 'string') return null;
  const m = v.match(/^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return null;
  let buf;
  try { buf = Buffer.from(m[2], 'base64'); } catch { return null; }
  if (!buf.length || buf.length > maxBytes) return null;
  if (!ICON_TYPES[m[1]](buf)) return null;
  return `data:${m[1]};base64,${buf.toString('base64')}`;
}
const validateIcon = v => validateImage(v, ICON_MAX_BYTES);
const validateBanner = v => validateImage(v, BANNER_MAX_BYTES);

// ---------- DB ----------
let db = { users: [], religions: [], applications: [], invites: [], messages: [], sessions: {}, wars: [],
           season: null, hallOfFame: [], mergers: [], duels: [] };
if (fs.existsSync(DATA_FILE)) {
  try { db = { ...db, ...JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) }; }
  catch (e) { console.error('data.json 読込失敗、空で開始:', e.message); }
}
db.wars ||= [];
db.hallOfFame ||= [];
db.mergers ||= [];
db.duels ||= [];
if (!db.season || !Number.isFinite(db.season.endsAt))
  db.season = { number: 1, startedAt: Date.now(), endsAt: Date.now() + SEASON_MS };
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, DATA_FILE);
  }, 50);
}
const id = () => crypto.randomUUID();
const now = () => Date.now();

// ---------- 認証 ----------
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}
function verifyPassword(password, salt, expected) {
  const { hash } = hashPassword(password, salt);
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(expected, 'hex'));
}
// Railway等のHTTPSプロキシ配下では Secure 属性を付ける（ローカルのhttpでは付けない）
function sessionCookie(req, sid, maxAge) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const secure = proto === 'https' || process.env.COOKIE_SECURE === '1';
  return `sid=${sid}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
function sessionUser(req) {
  const cookie = req.headers.cookie || '';
  const m = cookie.match(/(?:^|;\s*)sid=([A-Za-z0-9-]+)/);
  if (!m) return null;
  const userId = db.sessions[m[1]];
  return db.users.find(u => u.id === userId) || null;
}

// ---------- 表示用整形 ----------
const userById = uid => db.users.find(u => u.id === uid);
const religionById = rid => db.religions.find(r => r.id === rid && !r.dissolved);
const religionAny = rid => db.religions.find(r => r.id === rid);
const membersOf = rid => db.users.filter(u => u.religionId === rid);

// ---------- 聖地育成 ----------
function holySiteOf(r) {
  r.holySite ||= { points: 0, totalPoints: 0, facilities: {} };
  r.holySite.facilities ||= {};
  for (const key of Object.keys(HOLY_FACILITIES))
    r.holySite.facilities[key] = Math.min(HOLY_FACILITIES[key].maxLevel,
      Math.max(0, Math.floor(r.holySite.facilities[key] || 0)));
  r.holySite.points = Math.max(0, Math.floor(r.holySite.points || 0));
  r.holySite.totalPoints = Math.max(r.holySite.points, Math.floor(r.holySite.totalPoints || 0));
  return r.holySite;
}
function holyBonuses(r) {
  const hs = holySiteOf(r);
  const bonuses = { hp: 0, defend: 0, pray: 0 };
  for (const [key, def] of Object.entries(HOLY_FACILITIES)) {
    const b = def.bonus(hs.facilities[key]);
    for (const k of Object.keys(bonuses)) bonuses[k] += b[k] || 0;
  }
  return bonuses;
}
// 聖地レベル = 1 + 施設レベルの合計（育てた分だけ上がる）
const holyLevelOf = r => 1 + Object.values(holySiteOf(r).facilities).reduce((s, v) => s + v, 0);
function publicHolySite(r) {
  const hs = holySiteOf(r);
  return { level: holyLevelOf(r), points: hs.points, totalPoints: hs.totalPoints,
           bonuses: holyBonuses(r),
           facilities: Object.entries(HOLY_FACILITIES).map(([key, def]) => {
             const level = hs.facilities[key];
             return { key, label: def.label, level, maxLevel: def.maxLevel,
                      effectLabel: def.effectLabel,
                      nextCost: level >= def.maxLevel ? null : holyUpgradeCost(level) };
           }) };
}
// 信者の活動で聖地ポイントが溜まる（入信・戦争勝利・合併など）
function addHolyPoints(r, amount, reason) {
  if (!r || r.dissolved || amount <= 0) return;
  const hs = holySiteOf(r);
  hs.points += amount; hs.totalPoints += amount;
  postReligionNotice(r.id,
    `🏯 聖地ポイント+${amount}（${reason}）。残り${hs.points}ポイント — 教主は「自分の宗教」タブから施設を強化できます`);
}

// ---------- 教理の深化 ----------
// 最初の教理が第一章。存続日数と信者数に応じて、教主が新しい章を書き足せる。
function doctrineChapterInfo(r) {
  const memberCount = membersOf(r.id).length;
  const ageMs = Math.max(0, now() - (r.createdAt || now()));
  const byMembers = Math.floor(memberCount / DOCTRINE_CHAPTER_MEMBER_STEP);
  const byAge = Math.floor(ageMs / DOCTRINE_CHAPTER_AGE_MS);
  const maxAdditional = Math.min(DOCTRINE_CHAPTER_MAX, byMembers + byAge);
  const chapters = Array.isArray(r.doctrineChapters) ? r.doctrineChapters : [];
  return { chapters: chapters.map((c, i) => ({ number: i + 2, title: c.title || '',
                                               text: c.text, authorName: c.authorName || '',
                                               ts: c.ts })),
           currentAdditional: chapters.length, maxAdditional,
           canAdd: chapters.length < maxAdditional,
           memberCount, memberStep: DOCTRINE_CHAPTER_MEMBER_STEP,
           membersForNext: (byMembers + 1) * DOCTRINE_CHAPTER_MEMBER_STEP,
           ageDays: Math.floor(ageMs / 86_400_000),
           ageStepDays: Math.round(DOCTRINE_CHAPTER_AGE_MS / 86_400_000 * 10) / 10,
           nextAgeAt: (r.createdAt || now()) + (byAge + 1) * DOCTRINE_CHAPTER_AGE_MS };
}
// 強制改宗の拘束中か（期間経過 or その宗教の消滅で解除）
function forcedLock(user) {
  if (!user?.forcedReligionId) return null;
  const r = religionById(user.forcedReligionId);
  if (!r || user.religionId !== user.forcedReligionId || now() >= (user.forcedUntil || 0)) {
    user.forcedReligionId = null; user.forcedUntil = null;
    return null;
  }
  return { religionId: r.id, religionName: r.name, until: user.forcedUntil };
}
function publicUser(u) {
  if (!u) return null;
  const r = u.religionId ? religionById(u.religionId) : null;
  return { id: u.id, username: u.username, icon: u.icon || null,
           religionId: r ? r.id : null,
           religionName: r ? r.name : null, religionBanner: r ? (r.banner || null) : null,
           role: r ? roleOf(u) : null,
           roleLabel: r ? ROLES[roleOf(u)].label : null,
           voteWeight: r ? voteWeightOf(u) : 0,
           permissions: r ? { canApprove: canApproveApplications(u), canInvite: canInvite(u),
                              canDeclareWar: canDeclareWar(u), canAssignRole: roleOf(u) === 'leader',
                              canSetBanner: r.leaderId === u.id,
                              canProposeMerger: r.leaderId === u.id,
                              canUpgradeHolySite: r.leaderId === u.id,
                              canAddDoctrineChapter: r.leaderId === u.id,
                              canProposeDuel: canInvite(u) }
                          : { canApprove: false, canInvite: false, canDeclareWar: false,
                              canAssignRole: false, canSetBanner: false, canProposeMerger: false,
                              canUpgradeHolySite: false, canAddDoctrineChapter: false,
                              canProposeDuel: false },
           forcedConversion: forcedLock(u) };
}
function publicReligion(r) {
  const members = membersOf(r.id);
  return { id: r.id, name: r.name, doctrine: r.doctrine, banner: r.banner || null, leaderId: r.leaderId,
           leaderName: userById(r.leaderId)?.username || '(不在)',
           memberCount: members.length,
           members: members.map(m => ({ id: m.id, username: m.username, icon: m.icon || null,
                                        role: roleOf(m), roleLabel: ROLES[roleOf(m)].label,
                                        voteWeight: voteWeightOf(m), forced: !!forcedLock(m) })),
           reputation: r.reputation || 0,
           inviteBlockedUntil: r.inviteBlockedUntil || 0,
           holySite: publicHolySite(r),
           doctrineChapters: doctrineChapterInfo(r).chapters,
           doctrineChapterInfo: doctrineChapterInfo(r),
           createdAt: r.createdAt };
}
function publicMessage(m) {
  const from = m.system ? null : userById(m.fromId);
  const fromReligion = from?.religionId ? religionById(from.religionId) : null;
  return { id: m.id, channel: m.channel, religionId: m.religionId || null,
           dmWith: m.dmPair || null, fromId: m.fromId, system: !!m.system,
           fromName: m.system ? (m.channel === 'religion' ? 'お知らせ' : '戦況') : (from?.username || '(退会)'),
           fromIcon: from?.icon || null,
           fromReligionName: fromReligion ? fromReligion.name : null,
           fromReligionBanner: fromReligion ? (fromReligion.banner || null) : null,
           text: m.text, ts: m.ts };
}

// ---------- SSE ----------
const sseClients = new Set(); // {res, userId}
function broadcast(event, data, filter = () => true) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of sseClients) if (filter(c.userId)) { try { c.res.write(payload); } catch {} }
}
setInterval(() => { for (const c of sseClients) { try { c.res.write(': ping\n\n'); } catch {} } }, 25000).unref();
// 全体チャットは2チャンネル: 'recruit'（勧誘: 布教・勧誘・宣伝）と 'chat'（雑談）。
// 戦況・シーズン・合併などのシステム通知は公式アナウンスとして「勧誘」チャンネルに流す。
// 旧データの channel:'global' は勧誘チャンネルのものとして扱う。
const isRecruitChannel = ch => ch === 'recruit' || ch === 'global';
function postSystem(text) {
  const msg = { id: id(), channel: 'recruit', system: true, fromId: null, text, ts: now() };
  db.messages.push(msg);
  if (db.messages.length > 5000) db.messages = db.messages.slice(-5000);
  broadcast('message', publicMessage(msg));
}

// ---------- HTTP helpers ----------
function send(res, status, body, headers = {}) {
  const isJson = typeof body === 'object';
  res.writeHead(status, { 'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8', ...headers });
  res.end(isJson ? JSON.stringify(body) : body);
}
const err = (res, status, message) => send(res, status, { error: message });
function readBody(req, maxBytes = 100_000) {
  return new Promise((resolve, reject) => {
    let buf = '', tooLarge = false;
    req.on('data', c => {
      if (tooLarge) return;               // 上限超過分は読み捨てて、接続は切らない
      buf += c;
      if (buf.length > maxBytes) { tooLarge = true; buf = ''; }
    });
    req.on('end', () => {
      if (tooLarge) { const e = new Error('本文が大きすぎます'); e.status = 413; return reject(e); }
      try { resolve(buf ? JSON.parse(buf) : {}); } catch { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}
const str = (v, max) => typeof v === 'string' ? v.trim().slice(0, max) : '';

// 宗教チャットにシステム通知を流す（信者のみ。履歴にも残る）
function postReligionNotice(religionId, text) {
  const msg = { id: id(), channel: 'religion', religionId, system: true, fromId: null, text, ts: now() };
  db.messages.push(msg);
  if (db.messages.length > 5000) db.messages = db.messages.slice(-5000);
  const memberIds = new Set(membersOf(religionId).map(u => u.id));
  broadcast('message', publicMessage(msg), uid => memberIds.has(uid));
}
// 教主の後継: 幹部を優先し、いなければ最古参信者
function pickSuccessor(religionId) {
  const rest = membersOf(religionId);
  return rest.find(u => roleOf(u) === 'executive') || rest[0] || null;
}

// 宗教を離れる共通処理（教主なら後継 or 消滅）
function leaveReligion(user) {
  const r = user.religionId ? religionById(user.religionId) : null;
  user.religionId = null; user.role = null;
  user.forcedReligionId = null; user.forcedUntil = null;
  if (!r) return;
  const rest = membersOf(r.id);
  if (rest.length === 0) {
    r.dissolved = true;
    db.applications = db.applications.filter(a => a.religionId !== r.id);
    db.invites = db.invites.filter(i => i.religionId !== r.id);
    broadcast('system', { text: `宗教「${r.name}」は消滅しました` });
  } else if (r.leaderId === user.id) {
    const next = pickSuccessor(r.id);
    next.role = 'leader'; r.leaderId = next.id;
    broadcast('system', { text: `「${r.name}」の教主は ${next.username} に交代しました` });
  }
}

// ---------- 戦争 ----------
// 教主・幹部が宣戦布告 → 準備期間 → ラウンド制集団戦
// （毎ラウンド、時間制限内に信者全員が宗教の行動へ投票し、最多票の行動を宗教全体で1つ実行）
// 本山耐久が0になった側の敗北。引き分けはなく、両本山が同時に0以下になった場合も
// 残り耐久→残り信者数→総ダメージ→守り手、の順で必ず勝者を決める。
// 敗北側は教主含む信者全員が勝者へ強制改宗して消滅し、拘束期間中は脱退・改宗不可。
const warTimers = new Map();
const activeWarOf = rid => db.wars.find(w =>
  (w.status === 'prep' || w.status === 'active') && (w.attackerId === rid || w.defenderId === rid));
// 投票集計: 役職の重み（武将は重い）で数える
function voteTally(w, religionId) {
  const tally = { attack: 0, defend: 0, pray: 0, defect: 0 };
  const voters = [];
  for (const u of membersOf(religionId)) {
    const act = w.votes?.[u.id];
    if (!WAR_ACTIONS.includes(act)) continue;
    const weight = voteWeightOf(u);
    tally[act] += weight;
    voters.push({ id: u.id, username: u.username, icon: u.icon || null,
                  role: roleOf(u), roleLabel: ROLES[roleOf(u)].label, weight, action: act });
  }
  return { tally, voters };
}
// 最多票の行動を宗教全体の行動として選ぶ。無投票なら無行動（null）。
// 同票の場合は教主が投票した行動を優先し、教主が未投票なら攻撃→防御→祈り→寝返り工作の順。
function chosenAction(w, religionId) {
  const { tally } = voteTally(w, religionId);
  const max = Math.max(...WAR_ACTIONS.map(a => tally[a]));
  if (max <= 0) return { action: null, votes: 0, tally };
  const tied = WAR_ACTIONS.filter(a => tally[a] === max);
  if (tied.length === 1) return { action: tied[0], votes: max, tally };
  const leaderId = religionAny(religionId)?.leaderId;
  const leaderVote = leaderId ? w.votes?.[leaderId] : null;
  const action = tied.includes(leaderVote) ? leaderVote : tied[0];
  return { action, votes: max, tally, tieBroken: true };
}
function publicWar(w, meId) {
  const a = religionAny(w.attackerId), d = religionAny(w.defenderId);
  const me = meId ? userById(meId) : null;
  const mySide = me?.religionId === w.attackerId ? 'attacker'
               : me?.religionId === w.defenderId ? 'defender' : null;
  const voted = rid => membersOf(rid).filter(u => w.votes?.[u.id]).length;
  // 投票状況（内訳・誰が何に投票したか）は自分の宗教内でのみ見える。相手側は投票人数だけ。
  const myVoteInfo = (w.status === 'active' && mySide)
    ? voteTally(w, mySide === 'attacker' ? w.attackerId : w.defenderId) : null;
  return { id: w.id, status: w.status,
           attackerId: w.attackerId, attackerName: a?.name || '(消滅)',
           attackerBanner: a?.banner || null,
           defenderId: w.defenderId, defenderName: d?.name || '(消滅)',
           defenderBanner: d?.banner || null,
           declaredAt: w.declaredAt, startsAt: w.startsAt,
           round: w.round, roundEndsAt: w.roundEndsAt, voteEndsAt: w.roundEndsAt,
           voteMs: WAR_VOTE_MS,
           attackerHp: Math.max(0, w.attackerHp ?? 0), defenderHp: Math.max(0, w.defenderHp ?? 0),
           attackerMaxHp: w.attackerMaxHp || 0, defenderMaxHp: w.defenderMaxHp || 0,
           attackerMembers: membersOf(w.attackerId).length,
           defenderMembers: membersOf(w.defenderId).length,
           attackerVoted: w.status === 'active' ? voted(w.attackerId) : 0,
           defenderVoted: w.status === 'active' ? voted(w.defenderId) : 0,
           attackerSubmitted: w.status === 'active' ? voted(w.attackerId) : 0, // 旧名（互換）
           defenderSubmitted: w.status === 'active' ? voted(w.defenderId) : 0, // 旧名（互換）
           mySide,
           myVote: (meId && w.votes?.[meId]) || null,
           myAction: (meId && w.votes?.[meId]) || null, // 旧名（互換）
           myVoteTally: myVoteInfo ? myVoteInfo.tally : null,
           myVoters: myVoteInfo ? myVoteInfo.voters : null,
           lastActions: w.lastActions || null,
           winnerId: w.winnerId || null,
           winnerName: w.winnerId ? (religionAny(w.winnerId)?.name || null) : null,
           convertedNames: w.convertedNames || [],
           log: w.log || [], finishedAt: w.finishedAt || null };
}
function scheduleWar(w) {
  clearTimeout(warTimers.get(w.id));
  if (w.status === 'prep')
    warTimers.set(w.id, setTimeout(() => startWar(w), Math.max(0, w.startsAt - now())).unref());
  else if (w.status === 'active')
    warTimers.set(w.id, setTimeout(() => resolveRound(w), Math.max(0, w.roundEndsAt - now())).unref());
}
// 戦争による改宗（敗北時の強制改宗・寝返り工作共通）。拘束を付ける。
function warConvert(user, toReligion) {
  const from = user.religionId ? religionAny(user.religionId) : null;
  user.religionId = toReligion.id; user.role = 'member';
  user.forcedReligionId = toReligion.id;
  user.forcedUntil = now() + FORCED_CONVERSION_LOCK_MS;
  db.applications = db.applications.filter(a => a.userId !== user.id);
  db.invites = db.invites.filter(i => i.toUserId !== user.id);
  // 元の宗教で教主だった場合の後継処理
  if (from && !from.dissolved && from.leaderId === user.id) {
    const rest = membersOf(from.id);
    if (rest.length === 0) {
      from.dissolved = true;
      db.applications = db.applications.filter(a => a.religionId !== from.id);
      db.invites = db.invites.filter(i => i.religionId !== from.id);
    } else { const next = pickSuccessor(from.id); next.role = 'leader'; from.leaderId = next.id; }
  }
}
function startWar(w) {
  if (w.status !== 'prep') return;
  const a = religionById(w.attackerId), d = religionById(w.defenderId);
  if (!a || !d || membersOf(w.attackerId).length === 0 || membersOf(w.defenderId).length === 0) {
    w.status = 'cancelled'; w.finishedAt = now();
    postSystem(`【戦争】「${religionAny(w.attackerId)?.name}」対「${religionAny(w.defenderId)?.name}」は、どちらかの宗教が消えたため中止されました`);
    save(); broadcast('state', {});
    return;
  }
  w.status = 'active'; w.round = 1; w.votes = {}; w.lastActions = null;
  w.attackerDamageDealt = 0; w.defenderDamageDealt = 0;
  // 本山耐久 = 60 + 40×信者数 + 聖地「本殿」のボーナス
  w.attackerMaxHp = w.attackerHp = 60 + 40 * membersOf(w.attackerId).length + holyBonuses(a).hp;
  w.defenderMaxHp = w.defenderHp = 60 + 40 * membersOf(w.defenderId).length + holyBonuses(d).hp;
  w.roundEndsAt = now() + WAR_VOTE_MS;
  const text = `【戦争】開戦！「${a.name}」（本山耐久${w.attackerHp}）対「${d.name}」（本山耐久${w.defenderHp}）。` +
    `信者全員、${Math.round(WAR_VOTE_MS / 1000)}秒以内に宗教の行動へ投票してください（最多票の行動を宗教全体で実行）`;
  w.log.push(text); postSystem(text);
  save(); broadcast('state', {}); scheduleWar(w);
}
function finishWar(w, winnerId, note) {
  clearTimeout(warTimers.get(w.id));
  // 引き分けは存在しない。勝者が指定されない異常時も守り手の勝ちとして必ず決着させる
  if (!winnerId) { winnerId = w.defenderId; note = note || '両本山が同時に崩れたため守り手の勝ち'; }
  w.status = 'finished'; w.finishedAt = now(); w.winnerId = winnerId;
  const winner = religionById(winnerId);
  const loserId = winnerId === w.attackerId ? w.defenderId : w.attackerId;
  const loser = religionAny(loserId);
  // 敗北側は教主含む信者全員が勝者へ強制改宗し、敗北宗教は消滅する
  // （教主を最後に移すことで、途中の後継処理を避ける。全員に拘束が付く）
  const loserMembers = membersOf(loserId);
  const nonLeaders = loserMembers.filter(u => u.id !== loser?.leaderId);
  const leaders = loserMembers.filter(u => u.id === loser?.leaderId);
  const targets = [...nonLeaders, ...leaders];
  w.convertedNames = targets.map(u => u.username);
  if (winner) for (const u of targets) warConvert(u, winner);
  const dissolved = loser && membersOf(loserId).length === 0;
  if (dissolved && !loser.dissolved) {
    loser.dissolved = true;
    db.applications = db.applications.filter(x => x.religionId !== loserId);
    db.invites = db.invites.filter(x => x.religionId !== loserId);
  }
  const lockDays = Math.round(FORCED_CONVERSION_LOCK_MS / 86_400_000 * 10) / 10;
  const text = `【戦争】決着: 「${winner?.name || religionAny(winnerId)?.name}」の勝利！` +
    (note ? `（${note}）` : '') +
    (targets.length ? `「${loser?.name}」の信者全員（${targets.map(u => u.username).join('、')}）が「${winner?.name}」へ強制改宗させられました（${lockDays}日間、または「${winner?.name}」が消滅するまで脱退・改宗不可）` : '') +
    (dissolved ? `「${loser?.name}」は消滅しました` : '');
  w.log.push(text); postSystem(text);
  if (winner) addHolyPoints(winner, HOLY_POINTS.warWin, '戦争に勝利'); // 聖地育成
  save(); broadcast('state', {});
  checkUnification(); // 強制改宗で過半数に達したら即統一勝利
}
function resolveRound(w) {
  if (w.status !== 'active') return;
  const a = religionById(w.attackerId), d = religionById(w.defenderId);
  const aMembers = membersOf(w.attackerId), dMembers = membersOf(w.defenderId);
  if (!a || aMembers.length === 0) return finishWar(w, w.defenderId, '攻め手の宗教が消滅');
  if (!d || dMembers.length === 0) return finishWar(w, w.attackerId, '守り手の宗教が消滅');
  // 投票で決まった宗教全体の行動を1つずつ実行する（個人行動ではない）
  const aChoice = chosenAction(w, w.attackerId);
  const dChoice = chosenAction(w, w.defenderId);
  w.lastActions = { round: w.round,
                    attacker: { action: aChoice.action, votes: aChoice.votes, tally: aChoice.tally },
                    defender: { action: dChoice.action, votes: dChoice.votes, tally: dChoice.tally } };
  // 聖地ボーナス: 城壁は防御の軽減、祈祷堂は祈りの回復に控えめに上乗せ
  const dmgToDef = aChoice.action === 'attack'
    ? Math.max(0, warAttackPower(aMembers.length) -
        (dChoice.action === 'defend' ? warDefendPower(dMembers.length) + holyBonuses(d).defend : 0)) : 0;
  const dmgToAtk = dChoice.action === 'attack'
    ? Math.max(0, warAttackPower(dMembers.length) -
        (aChoice.action === 'defend' ? warDefendPower(aMembers.length) + holyBonuses(a).defend : 0)) : 0;
  const healAtk = aChoice.action === 'pray' ? warPrayPower(aMembers.length) + holyBonuses(a).pray : 0;
  const healDef = dChoice.action === 'pray' ? warPrayPower(dMembers.length) + holyBonuses(d).pray : 0;
  // 寝返り工作: 相手の教主以外の信者1人を確率で引き抜く（改宗した人は拘束付き）
  const convertedThisRound = new Set();
  const defectNotes = [];
  const tryDefect = (fromReligion, enemyMembers) => {
    const pool = enemyMembers.filter(u => u.religionId !== fromReligion.id &&
      u.id !== religionAny(u.religionId)?.leaderId && !convertedThisRound.has(u.id));
    if (!pool.length || Math.random() >= WAR_DEFECT_CHANCE) {
      defectNotes.push(`「${fromReligion.name}」の寝返り工作は失敗`);
      return;
    }
    const target = pool[Math.floor(Math.random() * pool.length)];
    convertedThisRound.add(target.id);
    warConvert(target, fromReligion);
    defectNotes.push(`${target.username} が寝返って「${fromReligion.name}」へ強制改宗`);
  };
  if (aChoice.action === 'defect') tryDefect(a, dMembers);
  if (dChoice.action === 'defect') tryDefect(d, aMembers);
  w.attackerDamageDealt = (w.attackerDamageDealt || 0) + dmgToDef;
  w.defenderDamageDealt = (w.defenderDamageDealt || 0) + dmgToAtk;
  w.attackerHp = Math.min(w.attackerMaxHp, w.attackerHp - dmgToAtk + healAtk);
  w.defenderHp = Math.min(w.defenderMaxHp, w.defenderHp - dmgToDef + healDef);
  const choiceText = (r, c) => c.action
    ? `「${r.name}」の行動は${WAR_ACTION_LABEL[c.action]}（${c.votes}票）`
    : `「${r.name}」は無投票で無行動`;
  const text = `【戦争】第${w.round}ラウンド投票結果: ${choiceText(a, aChoice)} / ${choiceText(d, dChoice)}` +
    (dmgToDef ? ` / 「${d.name}」に${dmgToDef}ダメージ` : '') +
    (dmgToAtk ? ` / 「${a.name}」に${dmgToAtk}ダメージ` : '') +
    (healDef ? ` / 「${d.name}」は祈りで${healDef}回復` : '') +
    (healAtk ? ` / 「${a.name}」は祈りで${healAtk}回復` : '') +
    (defectNotes.length ? ` / ${defectNotes.join('、')}` : '') +
    ` ｜ 本山耐久 「${a.name}」${Math.max(0, w.attackerHp)} - 「${d.name}」${Math.max(0, w.defenderHp)}`;
  w.log.push(text); postSystem(text);
  w.votes = {};
  if (w.attackerHp <= 0 || w.defenderHp <= 0) {
    // 引き分けなし: 両本山が同時に0以下でも必ず勝者を決める
    // 判定順: 残り耐久が高い側 → 残り信者数が多い側 → 総ダメージが多い側 → 守り手
    if (w.attackerHp > 0) return finishWar(w, w.attackerId);
    if (w.defenderHp > 0) return finishWar(w, w.defenderId);
    if (w.attackerHp !== w.defenderHp)
      return finishWar(w, w.attackerHp > w.defenderHp ? w.attackerId : w.defenderId,
        '両本山が同時に崩れたが、残り耐久で判定');
    const aCount = membersOf(w.attackerId).length, dCount = membersOf(w.defenderId).length;
    if (aCount !== dCount)
      return finishWar(w, aCount > dCount ? w.attackerId : w.defenderId,
        `両本山が同時に崩れたため、残り信者数（${aCount}人対${dCount}人）で判定`);
    if (w.attackerDamageDealt !== w.defenderDamageDealt)
      return finishWar(w, w.attackerDamageDealt > w.defenderDamageDealt ? w.attackerId : w.defenderId,
        `両本山が同時に崩れたため、総ダメージ（${w.attackerDamageDealt}対${w.defenderDamageDealt}）で判定`);
    return finishWar(w, w.defenderId, '両本山が同時に崩れ、信者数も総ダメージも同値のため守り手の勝ち');
  }
  w.round++; w.roundEndsAt = now() + WAR_VOTE_MS;
  save(); broadcast('state', {}); scheduleWar(w);
  checkUnification(); // 寝返り工作で過半数に達したら即統一勝利（戦争は打ち切りになる）
}
// 脱退・改宗で片側が消えた戦争を終わらせる
function checkWarsAfterMembershipChange() {
  for (const w of db.wars) {
    if (w.status !== 'prep' && w.status !== 'active') continue;
    const aGone = !religionById(w.attackerId) || membersOf(w.attackerId).length === 0;
    const dGone = !religionById(w.defenderId) || membersOf(w.defenderId).length === 0;
    if (aGone && dGone) { w.status = 'cancelled'; w.finishedAt = now(); clearTimeout(warTimers.get(w.id)); }
    else if (aGone) finishWar(w, w.defenderId, '攻め手の宗教が消滅');
    else if (dGone) finishWar(w, w.attackerId, '守り手の宗教が消滅');
  }
}


// ---------- シーズン制 ----------
// シーズン期間（既定30日、SEASON_MS で変更可）が終わると、その時点で信者最多の宗教が
// 優勝して殿堂入りし、全プレイヤーが無所属に戻って次シーズンが始まる。
// 期間中に全プレイヤーの過半数を集めた宗教は即統一勝利でシーズン終了
// （ただし人口が SEASON_UNIFICATION_MIN_POPULATION 未満の間は即統一は無効。
//   序盤に1人で興した宗教が100%になって即終了するのを防ぐため）。
let seasonTimer = null;
function seasonInfo() {
  const population = db.users.length;
  const rankings = db.religions.filter(r => !r.dissolved).map(r => {
    const memberCount = membersOf(r.id).length;
    return { religionId: r.id, name: r.name, banner: r.banner || null,
             leaderName: userById(r.leaderId)?.username || '(不在)',
             memberCount, share: population ? memberCount / population : 0,
             createdAt: r.createdAt };
  }).sort((a, b) => b.memberCount - a.memberCount || a.createdAt - b.createdAt);
  const majorityThreshold = Math.floor(population / 2) + 1; // 過半数に必要な信者数
  const top = rankings[0];
  const leader = top && top.memberCount > 0
    ? { ...top, neededForUnification: Math.max(0, majorityThreshold - top.memberCount) } : null;
  return { number: db.season.number, startedAt: db.season.startedAt, endsAt: db.season.endsAt,
           durationMs: SEASON_MS, remainingMs: Math.max(0, db.season.endsAt - now()),
           population, majorityThreshold,
           unificationMinPopulation: SEASON_UNIFICATION_MIN_POPULATION,
           unificationEnabled: population >= SEASON_UNIFICATION_MIN_POPULATION,
           leader, rankings };
}
function scheduleSeason() {
  clearTimeout(seasonTimer);
  // setTimeout の上限（約24.8日）を超えないよう、最大1日ごとに起きて確認する
  const wait = Math.min(Math.max(0, db.season.endsAt - now()), 86_400_000);
  seasonTimer = setTimeout(() => {
    if (!checkSeasonExpiry()) scheduleSeason();
  }, wait).unref();
}
function endSeason(reason = 'time') {
  const info = seasonInfo();
  const winner = info.leader; // 信者最多（同数なら先に興された宗教）
  const winnerReligion = winner ? religionAny(winner.religionId) : null;
  const record = { season: db.season.number,
                   winnerReligionId: winner?.religionId || null,
                   winnerName: winner?.name || null,
                   winnerBanner: winner?.banner || null,
                   leaderName: winnerReligion ? (userById(winnerReligion.leaderId)?.username || null) : null,
                   memberCount: winner?.memberCount || 0,
                   population: info.population, share: winner?.share || 0,
                   holyLevel: winnerReligion ? holyLevelOf(winnerReligion) : null,
                   doctrineChapterCount: winnerReligion
                     ? 1 + (winnerReligion.doctrineChapters?.length || 0) : null,
                   reason, startedAt: db.season.startedAt, endedAt: now() };
  db.hallOfFame.push(record);
  // 進行中・準備中の戦争は打ち切り
  for (const w of db.wars) {
    if (w.status === 'prep' || w.status === 'active') {
      w.status = 'cancelled'; w.finishedAt = now(); clearTimeout(warTimers.get(w.id));
    }
  }
  // 全プレイヤー無所属に戻り、宗教はすべて消滅、申請・招待・合併提案は破棄
  for (const u of db.users) {
    u.religionId = null; u.role = null;
    u.forcedReligionId = null; u.forcedUntil = null;
  }
  for (const r of db.religions) r.dissolved = true;
  db.applications = [];
  db.invites = [];
  for (const m of db.mergers) if (m.status === 'pending') m.status = 'cancelled';
  for (const d of db.duels)
    if (d.status === 'pending' || d.status === 'active') { d.status = 'cancelled'; d.finishedAt = now(); }
  const finishedNumber = db.season.number;
  db.season = { number: finishedNumber + 1, startedAt: now(), endsAt: now() + SEASON_MS };
  const text = winner
    ? (reason === 'unification'
        ? `【シーズン${finishedNumber}】「${winner.name}」が全プレイヤーの過半数（${winner.memberCount}/${info.population}人）を集め、世界を統一しました！「${winner.name}」は殿堂入りです`
        : `【シーズン${finishedNumber}】期間終了。信者最多の「${winner.name}」（${winner.memberCount}/${info.population}人）が優勝し、殿堂入りしました`) +
      `。全員無所属に戻り、シーズン${db.season.number}が始まります`
    : `【シーズン${finishedNumber}】期間終了。宗教がなかったため優勝者はいません。全員無所属に戻り、シーズン${db.season.number}が始まります`;
  postSystem(text);
  save(); broadcast('state', {}); scheduleSeason();
  return record;
}
function checkSeasonExpiry() {
  if (now() < db.season.endsAt) return false;
  endSeason('time');
  return true;
}
// 信者の増減のあとに呼ぶ。過半数を集めた宗教があれば即統一勝利でシーズン終了。
function checkUnification() {
  if (db.users.length < SEASON_UNIFICATION_MIN_POPULATION) return false;
  const info = seasonInfo();
  if (info.leader && info.leader.memberCount >= info.majorityThreshold) {
    endSeason('unification');
    return true;
  }
  return false;
}

// ---------- 合併 ----------
// 教主同士の合併交渉。提案した側の宗教が存続側になり、相手の信者全員が存続側へ移る。
// 消える側の教主は幹部になり、他の信者は一般信者から始まる（存続側の役職はそのまま）。
// 合意による合併なので、戦争のような強制改宗の拘束は新たに付かない。
// ただし既に拘束中だった人の拘束は、残り期間そのままで存続側へ引き継がれる。
// 提案はDMと通知で相手教主に届き、承認・拒否・取消ができる。有効期間を過ぎると失効。
function expireMergerProposals() {
  let changed = false;
  for (const m of db.mergers)
    if (m.status === 'pending' && now() >= m.ts + MERGER_PROPOSAL_TTL_MS) {
      m.status = 'expired'; changed = true;
    }
  if (changed) save();
}
function publicMerger(m) {
  const from = religionAny(m.fromReligionId), to = religionAny(m.toReligionId);
  const fromUser = userById(m.fromUserId);
  return { id: m.id, status: m.status, message: m.message || '', ts: m.ts,
           expiresAt: m.ts + MERGER_PROPOSAL_TTL_MS,
           fromReligionId: m.fromReligionId, fromReligionName: from?.name || '(消滅)',
           fromReligionBanner: from?.banner || null,
           fromMemberCount: membersOf(m.fromReligionId).length,
           toReligionId: m.toReligionId, toReligionName: to?.name || '(消滅)',
           toReligionBanner: to?.banner || null,
           toMemberCount: membersOf(m.toReligionId).length,
           fromUserId: m.fromUserId, fromName: fromUser?.username || '(不在)',
           fromIcon: fromUser?.icon || null };
}

// ---------- 加入をかけた勝負 ----------
// 勧誘の時に、招待できる役職（教主・幹部・布教師）が相手に勝負を提案できる。
// 相手が受けて勝負し、提案側が勝ったら相手は提案側の宗教に加入する
// （合意の勝負なので強制改宗の拘束は付かない）。相手が勝つか引き分けなら加入なし。
// 勝負の内容はユーザーが決めた4種: オセロ／チンチロ／将棋／GOLD RUSH AUCTION。
// 引き分けの扱い（全ゲーム共通）: 加入なし。改めて提案すれば再戦できる。
//   - オセロ: 終局で石が同数なら引き分け
//   - チンチロ: 役の強さが同じなら引き分け
//   - 将棋: 千日手は引き分け（連続王手の千日手は王手をかけた側の負け）
//   - GOLD RUSH AUCTION: 最終コインが同数なら引き分け
// 強制改宗の拘束中の人には提案できない。申込み・受諾・結果はDMと通知で届く。
const DUEL_GAMES = {
  othello:   { label: 'オセロ', desc: '8×8。交互に置き、置けない時はパス。終局で石が多い方が勝ち（同数は引き分け）' },
  chinchiro: { label: 'チンチロ', desc: 'サイコロ3個。ピンゾロ＞ゾロ目＞シゴロ＞目＞目なし＞ヒフミ。目なしは最大3回まで振り直し。同じ強さは引き分け' },
  shogi:     { label: '将棋', desc: '9×9。持ち駒・成り・二歩・打ち歩詰め・千日手まで通常ルール。詰ませた方が勝ち（千日手は引き分け）' },
  auction:   { label: 'GOLD RUSH AUCTION', desc: '初期30コイン・8ターン秘密入札。最終コインが多い方が勝ち（同数は引き分け）' },
};
// DUEL_SEED を設定するとチンチロの目・オークションの商品順/イベント等が再現可能になる（テスト用）
const duelRng = makeRng(process.env.DUEL_SEED);
function postDm(fromId, toId, text) {
  const msg = { id: id(), channel: 'dm', dmPair: [fromId, toId].sort(), fromId, text, ts: now() };
  db.messages.push(msg);
  if (db.messages.length > 5000) db.messages = db.messages.slice(-5000);
  broadcast('message', publicMessage(msg), uid => uid === fromId || uid === toId);
  return msg;
}
function duelInitialState(game) {
  if (game === 'othello') return othelloNew();
  if (game === 'chinchiro') return chinchiroNew();
  if (game === 'shogi') return shogiNew();
  return auctionNew(duelRng);
}
function publicDuel(d, meId) {
  const proposer = userById(d.proposerId), target = userById(d.targetId);
  const religion = religionAny(d.religionId);
  const myPlayer = meId === d.proposerId ? 0 : meId === d.targetId ? 1 : null;
  let gameState = null;
  if (d.state) {
    gameState = JSON.parse(JSON.stringify(d.state));
    if (d.game === 'othello') {
      gameState.counts = othelloCounts(gameState.board);
      gameState.legalMoves = (d.status === 'active' && myPlayer !== null &&
        gameState.turn === myPlayer + 1) ? othelloLegalMoves(gameState.board, myPlayer + 1) : [];
    }
    if (d.game === 'shogi') {
      gameState.inCheck = shogiInCheck(gameState.board, gameState.turn);
      gameState.legalMoves = (d.status === 'active' && myPlayer !== null &&
        gameState.turn === myPlayer + 1) ? shogiLegalMoves(gameState, myPlayer + 1) : [];
      delete gameState.history; // 千日手判定用の内部履歴は出さない
    }
    if (d.game === 'auction') {
      const itemKey = auctionCurrentItem(gameState);
      const event = AUCTION_EVENTS.find(e => e.key === gameState.event);
      gameState.item = { key: itemKey, label: AUCTION_ITEMS[itemKey].label,
                         baseValue: AUCTION_ITEMS[itemKey].baseValue,
                         value: auctionItemValue(itemKey, gameState.event),
                         isFinalTurn: gameState.turn === gameState.totalTurns };
      gameState.eventInfo = event ? { key: event.key, label: event.label, desc: event.desc } : null;
      // 秘密入札: 両者確定（結果表示）までは相手の入札額を見せない
      gameState.bidSubmitted = gameState.bids.map(b => b !== null);
      gameState.myBid = myPlayer !== null ? gameState.bids[myPlayer] : null;
      if (gameState.phase !== 'result') gameState.bids = [null, null];
      delete gameState.deck; // 今後の商品順は見せない
    }
  }
  return { id: d.id, game: d.game, gameLabel: DUEL_GAMES[d.game]?.label || d.game,
           status: d.status, proposerId: d.proposerId, targetId: d.targetId,
           proposerName: proposer?.username || '(不在)', proposerIcon: proposer?.icon || null,
           targetName: target?.username || '(不在)', targetIcon: target?.icon || null,
           religionId: d.religionId, religionName: religion?.name || '(消滅)',
           religionBanner: religion?.banner || null,
           myPlayer, winnerId: d.winnerId || null,
           winnerName: d.winnerId ? (userById(d.winnerId)?.username || null) : null,
           resultNote: d.resultNote || '', joined: !!d.joined,
           state: gameState, createdAt: d.createdAt, finishedAt: d.finishedAt || null };
}
// 勝負の決着。winnerPlayer: 0=提案側 / 1=相手側 / null=引き分け
function finishDuel(d, winnerPlayer, note) {
  d.status = 'finished'; d.finishedAt = now();
  d.winnerId = winnerPlayer === 0 ? d.proposerId : winnerPlayer === 1 ? d.targetId : null;
  const proposer = userById(d.proposerId), target = userById(d.targetId);
  const religion = religionById(d.religionId);
  let joinNote = '';
  d.joined = false;
  if (winnerPlayer === 0) {
    if (!religion || proposer?.religionId !== d.religionId)
      joinNote = 'ただし提案側の宗教がなくなっていたため、加入は行われませんでした';
    else if (target.religionId === d.religionId)
      joinNote = `${target.username} は既に「${religion.name}」の信者です`;
    else if (forcedLock(target))
      joinNote = `${target.username} は強制改宗の拘束中のため、加入は行われませんでした`;
    else {
      if (target.religionId) { leaveReligion(target); checkWarsAfterMembershipChange(); }
      target.religionId = religion.id; target.role = 'member';
      db.applications = db.applications.filter(a => a.userId !== target.id);
      db.invites = db.invites.filter(i => i.toUserId !== target.id);
      d.joined = true;
      joinNote = `${target.username} は約束どおり「${religion.name}」に加入しました（拘束なし）`;
      addHolyPoints(religion, HOLY_POINTS.join, `${target.username}が勝負に負けて加入`);
      broadcast('system', { text: `⚔️ 加入をかけた勝負（${DUEL_GAMES[d.game].label}）に ${proposer.username} が勝利し、${target.username} が「${religion.name}」に加入しました` });
    }
  } else if (winnerPlayer === 1) {
    joinNote = `${target.username} の勝利のため、加入はありません`;
  } else {
    joinNote = '引き分けのため、加入はありません（改めて提案すれば再戦できます）';
  }
  d.resultNote = [note, joinNote].filter(Boolean).join('。');
  const text = `【加入をかけた勝負・${DUEL_GAMES[d.game].label}】${d.resultNote}`;
  if (proposer && target) { postDm(d.proposerId, d.targetId, text); }
  save(); broadcast('state', {});
  if (d.joined) checkUnification();
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    // ヘルスチェック（Railway等の死活監視用）
    if (req.method === 'GET' && p === '/healthz') return send(res, 200, { ok: true });
    // 静的ファイル
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      return send(res, 200, fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8'));
    }
    if (!p.startsWith('/api/')) return err(res, 404, 'not found');
    checkSeasonExpiry(); // 期間が過ぎていたらシーズンを終わらせて次を始める

    // --- 認証系（ログイン不要） ---
    if (p === '/api/register' && req.method === 'POST') {
      const b = await readBody(req);
      const username = str(b.username, 20), password = typeof b.password === 'string' ? b.password : '';
      if (!username) return err(res, 400, '名前を入力してください');
      if (password.length < 6) return err(res, 400, 'パスワードは6文字以上にしてください');
      if (db.users.some(u => u.username.toLowerCase() === username.toLowerCase()))
        return err(res, 409, 'その名前は既に使われています');
      const { salt, hash } = hashPassword(password);
      const user = { id: id(), username, salt, hash, religionId: null, role: null, createdAt: now() };
      db.users.push(user);
      const sid = id(); db.sessions[sid] = user.id; save();
      broadcast('system', { text: `${username} が世界に現れました` });
      checkUnification(); // 人口が下限に達して既存宗教の過半数が有効化される場合がある
      return send(res, 201, { user: publicUser(user) },
        { 'Set-Cookie': sessionCookie(req, sid, 2592000) });
    }
    if (p === '/api/login' && req.method === 'POST') {
      const b = await readBody(req);
      const username = str(b.username, 20), password = typeof b.password === 'string' ? b.password : '';
      const user = db.users.find(u => u.username.toLowerCase() === username.toLowerCase());
      if (!user || !verifyPassword(password, user.salt, user.hash))
        return err(res, 401, '名前かパスワードが違います');
      const sid = id(); db.sessions[sid] = user.id; save();
      return send(res, 200, { user: publicUser(user) },
        { 'Set-Cookie': sessionCookie(req, sid, 2592000) });
    }

    const me = sessionUser(req);
    if (!me) return err(res, 401, 'ログインしてください');

    if (p === '/api/logout' && req.method === 'POST') {
      const m = (req.headers.cookie || '').match(/(?:^|;\s*)sid=([A-Za-z0-9-]+)/);
      if (m) delete db.sessions[m[1]];
      save();
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) });
    }
    if (p === '/api/me' && req.method === 'GET') return send(res, 200, { user: publicUser(me) });

    // --- プレイヤーアイコン設定（画像アップロード。data URLで保存） ---
    if (p === '/api/icon' && req.method === 'POST') {
      // base64化で約4/3になる分を見込んだ本文上限
      const b = await readBody(req, Math.ceil(ICON_MAX_BYTES * 1.4) + 10_000);
      if (b.icon === null) {           // アイコンを外す（頭文字アイコンに戻る）
        me.icon = null; save(); broadcast('state', {});
        return send(res, 200, { user: publicUser(me) });
      }
      const icon = validateIcon(b.icon);
      if (!icon) return err(res, 400,
        `アイコンはPNG / JPEG / GIF / WebP形式で、${Math.floor(ICON_MAX_BYTES / 1024)}KB以下の画像にしてください`);
      me.icon = icon; save(); broadcast('state', {});
      return send(res, 200, { user: publicUser(me) });
    }

    // --- 宗教バナー設定（教主だけ。画像アップロード、data URLで保存） ---
    if (p === '/api/religions/banner' && req.method === 'POST') {
      const myReligion = me.religionId ? religionById(me.religionId) : null;
      if (!myReligion || myReligion.leaderId !== me.id)
        return err(res, 403, '宗教バナーを設定できるのは、その宗教の一番偉い人（教主）だけです');
      const b = await readBody(req, Math.ceil(BANNER_MAX_BYTES * 1.4) + 10_000);
      if (b.banner === null) {         // バナーを外す
        myReligion.banner = null; save(); broadcast('state', {});
        return send(res, 200, { religion: publicReligion(myReligion) });
      }
      const banner = validateBanner(b.banner);
      if (!banner) return err(res, 400,
        `バナーはPNG / JPEG / GIF / WebP形式で、${Math.floor(BANNER_MAX_BYTES / 1024)}KB以下の画像にしてください`);
      myReligion.banner = banner; save(); broadcast('state', {});
      return send(res, 200, { religion: publicReligion(myReligion) });
    }

    // --- SSE ---
    if (p === '/api/events' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': connected\n\n');
      const client = { res, userId: me.id };
      sseClients.add(client);
      req.on('close', () => sseClients.delete(client));
      return;
    }

    // --- 状態一括取得 ---
    if (p === '/api/state' && req.method === 'GET') {
      const religions = db.religions.filter(r => !r.dissolved).map(publicReligion)
        .sort((a, b) => b.memberCount - a.memberCount);
      const myReligion = me.religionId ? religionById(me.religionId) : null;
      return send(res, 200, {
        me: publicUser(me),
        population: db.users.length,
        religions,
        users: db.users.map(publicUser),
        recruitMessages: db.messages.filter(m => isRecruitChannel(m.channel)).slice(-100).map(publicMessage),
        chatMessages: db.messages.filter(m => m.channel === 'chat').slice(-100).map(publicMessage),
        globalMessages: db.messages.filter(m => isRecruitChannel(m.channel)).slice(-100).map(publicMessage), // 旧名（勧誘チャンネル）
        religionMessages: myReligion
          ? db.messages.filter(m => m.channel === 'religion' && m.religionId === myReligion.id).slice(-100).map(publicMessage) : [],
        dmMessages: db.messages.filter(m => m.channel === 'dm' && m.dmPair.includes(me.id)).slice(-200).map(publicMessage),
        // 自分の宗教への入信申請（教主・幹部だけに見える）
        applications: myReligion && canApproveApplications(me)
          ? db.applications.filter(a => a.religionId === myReligion.id && a.status === 'pending')
              .map(a => ({ id: a.id, userId: a.userId, username: userById(a.userId)?.username,
                           icon: userById(a.userId)?.icon || null, ts: a.ts })) : [],
        myApplications: db.applications.filter(a => a.userId === me.id && a.status === 'pending')
          .map(a => ({ id: a.id, religionId: a.religionId, religionName: religionById(a.religionId)?.name,
                       religionBanner: religionById(a.religionId)?.banner || null })),
        invites: db.invites.filter(i => i.toUserId === me.id && i.status === 'pending')
          .map(i => ({ id: i.id, fromName: userById(i.fromUserId)?.username,
                       fromIcon: userById(i.fromUserId)?.icon || null,
                       religionId: i.religionId, religionName: religionById(i.religionId)?.name,
                       religionBanner: religionById(i.religionId)?.banner || null, ts: i.ts })),
        wars: db.wars.slice(-10).map(w => publicWar(w, me.id)),
        warConfig: { prepMs: WAR_PREP_MS, voteMs: WAR_VOTE_MS, roundMs: WAR_VOTE_MS,
                     generalVoteWeight: WAR_GENERAL_VOTE_WEIGHT,
                     forcedLockMs: FORCED_CONVERSION_LOCK_MS },
        // 役職と権限表（画面表示用）
        roleDefinitions: Object.entries(ROLES).map(([key, r]) =>
          ({ key, label: r.label, voteWeight: r.voteWeight, permissions: r.permissions,
             assignable: ASSIGNABLE_ROLES.includes(key) })),
        iconMaxBytes: ICON_MAX_BYTES,
        bannerMaxBytes: BANNER_MAX_BYTES,
        holyConfig: { points: HOLY_POINTS,
                      facilities: Object.entries(HOLY_FACILITIES).map(([key, d]) =>
                        ({ key, label: d.label, maxLevel: d.maxLevel, effectLabel: d.effectLabel })) },
        doctrineConfig: { memberStep: DOCTRINE_CHAPTER_MEMBER_STEP,
                          ageMs: DOCTRINE_CHAPTER_AGE_MS, maxAdditional: DOCTRINE_CHAPTER_MAX },
        // シーズン（残り時間・順位・統一までの割合）と殿堂入り履歴
        season: seasonInfo(),
        hallOfFame: [...db.hallOfFame].reverse(),
        // 合併提案: 自分が教主の宗教に届いたもの／自分が出したもの
        mergerProposals: (expireMergerProposals(), db.mergers
          .filter(m => m.status === 'pending' &&
            religionById(m.toReligionId)?.leaderId === me.id).map(publicMerger)),
        myMergerProposals: db.mergers
          .filter(m => m.status === 'pending' &&
            religionById(m.fromReligionId)?.leaderId === me.id).map(publicMerger),
        // 加入をかけた勝負（自分が当事者のもの。新しい順に最大10件）
        duels: db.duels.filter(d => d.proposerId === me.id || d.targetId === me.id)
          .slice(-10).reverse().map(d => publicDuel(d, me.id)),
        duelGames: Object.entries(DUEL_GAMES).map(([key, g]) => ({ key, ...g })),
      });
    }

    // --- 宗教 ---
    if (p === '/api/religions' && req.method === 'POST') {
      const b = await readBody(req);
      const name = str(b.name, 30), doctrine = str(b.doctrine, 1000);
      if (!name) return err(res, 400, '宗教名を入力してください');
      if (forcedLock(me)) return err(res, 403, '強制改宗の拘束中は脱退も新しい宗教の設立もできません');
      if (me.religionId) return err(res, 400, '既に宗教に所属しています。先に脱退してください');
      if (db.religions.some(r => !r.dissolved && r.name.toLowerCase() === name.toLowerCase()))
        return err(res, 409, '同名の宗教が既にあります');
      const r = { id: id(), name, doctrine, doctrineChapters: [], leaderId: me.id,
                  holySite: { points: 0, totalPoints: 0, facilities: {} },
                  createdAt: now(), dissolved: false };
      db.religions.push(r);
      me.religionId = r.id; me.role = 'leader';
      db.applications = db.applications.filter(a => a.userId !== me.id);
      save();
      broadcast('system', { text: `${me.username} が宗教「${name}」を興しました` });
      broadcast('state', {});
      checkUnification();
      return send(res, 201, { religion: publicReligion(r) });
    }
    if (p === '/api/religions/leave' && req.method === 'POST') {
      if (!me.religionId) return err(res, 400, '所属していません');
      const lock = forcedLock(me);
      if (lock) return err(res, 403,
        `強制改宗の拘束中は脱退できません（${new Date(lock.until).toLocaleString('ja-JP')} まで、または「${lock.religionName}」が消滅するまで）`);
      const name = religionById(me.religionId)?.name;
      leaveReligion(me);
      checkWarsAfterMembershipChange();
      save();
      broadcast('system', { text: `${me.username} が「${name}」を脱退しました` });
      broadcast('state', {});
      return send(res, 200, { ok: true });
    }
    // 役職の任命・変更・剥奪（教主だけ。剥奪は一般信者に戻すこと）
    if (p === '/api/religions/role' && req.method === 'POST') {
      const b = await readBody(req);
      const myReligion = me.religionId ? religionById(me.religionId) : null;
      if (!myReligion || myReligion.leaderId !== me.id)
        return err(res, 403, '役職を任命・変更・剥奪できるのは教主だけです');
      if (!ASSIGNABLE_ROLES.includes(b.role))
        return err(res, 400, '役職は executive（幹部）/ missionary（布教師）/ general（武将）/ member（一般信者）のいずれかです。教主は任命できません');
      const target = userById(b.userId);
      if (!target || target.religionId !== myReligion.id)
        return err(res, 400, '同じ宗教の信者だけに役職を設定できます');
      if (target.id === me.id)
        return err(res, 400, '教主自身の役職は変更できません');
      const before = ROLES[roleOf(target)].label;
      target.role = b.role;
      save();
      postReligionNotice(myReligion.id,
        b.role === 'member'
          ? `教主 ${me.username} が${target.username}の役職（${before}）を剥奪し、一般信者に戻しました`
          : `教主 ${me.username} が${target.username}を${ROLES[b.role].label}に任命しました`);
      broadcast('state', {});
      return send(res, 200, { user: publicUser(target), religion: publicReligion(myReligion) });
    }
    // 聖地育成: 施設の強化（教主だけ。聖地ポイントを消費する）
    if (p === '/api/religions/holy-site/upgrade' && req.method === 'POST') {
      const b = await readBody(req);
      const myReligion = me.religionId ? religionById(me.religionId) : null;
      if (!myReligion || myReligion.leaderId !== me.id)
        return err(res, 403, '聖地の施設を強化できるのは教主だけです');
      const def = HOLY_FACILITIES[b.facility];
      if (!def) return err(res, 400, '施設は shrine（本殿）/ wall（城壁）/ prayer（祈祷堂）のいずれかです');
      const hs = holySiteOf(myReligion);
      const level = hs.facilities[b.facility];
      if (level >= def.maxLevel)
        return err(res, 400, `「${def.label}」は既に最大レベル（${def.maxLevel}）です`);
      const cost = holyUpgradeCost(level);
      if (hs.points < cost)
        return err(res, 400, `聖地ポイントが足りません（必要${cost}、残り${hs.points}）。入信・戦争勝利・合併で溜まります`);
      hs.points -= cost;
      hs.facilities[b.facility] = level + 1;
      save();
      postReligionNotice(myReligion.id,
        `🏯 教主 ${me.username} が聖地の「${def.label}」をLv${level + 1}に強化しました（${def.effectLabel}／聖地Lv${holyLevelOf(myReligion)}）`);
      broadcast('state', {});
      return send(res, 200, { religion: publicReligion(myReligion) });
    }
    // 教理の深化: 新しい章を書き足す（教主だけ。存続日数と信者数で上限が増える）
    if (p === '/api/religions/doctrine/chapters' && req.method === 'POST') {
      const b = await readBody(req);
      const myReligion = me.religionId ? religionById(me.religionId) : null;
      if (!myReligion || myReligion.leaderId !== me.id)
        return err(res, 403, '教理に新しい章を書き足せるのは教主だけです');
      const text = str(b.text, 1000), title = str(b.title, 50);
      if (!text) return err(res, 400, '章の本文を入力してください');
      const info = doctrineChapterInfo(myReligion);
      if (!info.canAdd)
        return err(res, 403,
          `まだ新しい章は書き足せません（追加できる章は信者${info.memberStep}人ごと・存続${info.ageStepDays}日ごとに1章増えます。` +
          `現在: 信者${info.memberCount}人・存続${info.ageDays}日・追加済み${info.currentAdditional}/${info.maxAdditional}章。` +
          `次は信者${info.membersForNext}人、または ${new Date(info.nextAgeAt).toLocaleString('ja-JP')} で増えます）`);
      myReligion.doctrineChapters ||= [];
      const chapter = { title, text, authorId: me.id, authorName: me.username, ts: now() };
      myReligion.doctrineChapters.push(chapter);
      save();
      const number = myReligion.doctrineChapters.length + 1;
      postReligionNotice(myReligion.id,
        `📖 教主 ${me.username} が教理に第${number}章${title ? `「${title}」` : ''}を書き足しました`);
      broadcast('state', {});
      return send(res, 201, { religion: publicReligion(myReligion),
                              chapter: { number, title, text, authorName: me.username, ts: chapter.ts } });
    }
    // 入信申請
    if (p === '/api/applications' && req.method === 'POST') {
      const b = await readBody(req);
      const r = religionById(b.religionId);
      if (!r) return err(res, 404, '宗教が見つかりません');
      if (forcedLock(me)) return err(res, 403, '強制改宗の拘束中は他の宗教に入れません');
      if (me.religionId) return err(res, 400, '所属中は申請できません。先に脱退するか、招待を受けてください');
      if (db.applications.some(a => a.userId === me.id && a.religionId === r.id && a.status === 'pending'))
        return err(res, 409, '既に申請中です');
      const a = { id: id(), userId: me.id, religionId: r.id, status: 'pending', ts: now() };
      db.applications.push(a); save();
      const approverIds = new Set(membersOf(r.id).filter(canApproveApplications).map(u => u.id));
      broadcast('state', {}, uid => approverIds.has(uid));
      return send(res, 201, { application: { id: a.id } });
    }
    const appMatch = p.match(/^\/api\/applications\/([\w-]+)\/(approve|reject)$/);
    if (appMatch && req.method === 'POST') {
      const a = db.applications.find(x => x.id === appMatch[1] && x.status === 'pending');
      if (!a) return err(res, 404, '申請が見つかりません');
      const r = religionById(a.religionId);
      if (!r || me.religionId !== r.id || !canApproveApplications(me))
        return err(res, 403, '入信申請を承認できるのは教主と幹部だけです');
      const applicant = userById(a.userId);
      if (appMatch[2] === 'approve') {
        if (!applicant || applicant.religionId || forcedLock(applicant)) { a.status = 'rejected'; save(); return err(res, 400, '申請者は既に他に所属しているか、強制改宗の拘束中です'); }
        a.status = 'approved';
        applicant.religionId = r.id; applicant.role = 'member';
        db.applications = db.applications.filter(x => x.userId !== applicant.id || x.id === a.id);
        addHolyPoints(r, HOLY_POINTS.join, `${applicant.username}が入信`); // 聖地育成
        broadcast('system', { text: `${applicant.username} が「${r.name}」に入信しました` });
      } else a.status = 'rejected';
      if (appMatch[2] === 'approve') checkUnification();
      save(); broadcast('state', {});
      return send(res, 200, { ok: true });
    }
    // DM勧誘（招待）
    if (p === '/api/invites' && req.method === 'POST') {
      const b = await readBody(req);
      const target = userById(b.toUserId);
      if (!target) return err(res, 404, '相手が見つかりません');
      if (!me.religionId) return err(res, 400, '招待するには宗教に所属している必要があります');
      if (!canInvite(me))
        return err(res, 403, '招待（勧誘）できるのは教主・幹部・布教師だけです');
      const myReligion = religionById(me.religionId);
      if (myReligion && (myReligion.inviteBlockedUntil || 0) > now())
        return err(res, 403, '戦争を仕掛けて評判が下がっているため、しばらく勧誘（招待）できません');
      if (forcedLock(target)) return err(res, 403, 'その人は強制改宗の拘束中で、他の宗教に入れません');
      if (target.religionId === me.religionId) return err(res, 400, '既に同じ宗教です');
      if (db.invites.some(i => i.toUserId === target.id && i.religionId === me.religionId && i.status === 'pending'))
        return err(res, 409, '既に招待中です');
      const inv = { id: id(), fromUserId: me.id, toUserId: target.id, religionId: me.religionId, status: 'pending', ts: now() };
      db.invites.push(inv); save();
      broadcast('state', {}, uid => uid === target.id);
      return send(res, 201, { invite: { id: inv.id } });
    }
    const invMatch = p.match(/^\/api\/invites\/([\w-]+)\/(accept|decline)$/);
    if (invMatch && req.method === 'POST') {
      const inv = db.invites.find(x => x.id === invMatch[1] && x.status === 'pending');
      if (!inv || inv.toUserId !== me.id) return err(res, 404, '招待が見つかりません');
      const r = religionById(inv.religionId);
      if (invMatch[2] === 'accept') {
        if (forcedLock(me)) return err(res, 403, '強制改宗の拘束中は他の宗教に入れません');
        if (!r) { inv.status = 'declined'; save(); return err(res, 400, 'その宗教は消滅しています'); }
        inv.status = 'accepted';
        if (me.religionId) { leaveReligion(me); checkWarsAfterMembershipChange(); } // 引き抜き: 旧宗教を離れる
        me.religionId = r.id; me.role = 'member';
        db.applications = db.applications.filter(a => a.userId !== me.id);
        addHolyPoints(r, HOLY_POINTS.join, `${me.username}が入信`); // 聖地育成
        broadcast('system', { text: `${me.username} が「${r.name}」に入信しました` });
      } else inv.status = 'declined';
      if (invMatch[2] === 'accept') checkUnification();
      save(); broadcast('state', {});
      return send(res, 200, { ok: true });
    }

    // --- 戦争 ---
    if (p === '/api/wars' && req.method === 'POST') {
      const b = await readBody(req);
      const mine = me.religionId ? religionById(me.religionId) : null;
      if (!mine || !canDeclareWar(me)) return err(res, 403, '宣戦布告できるのは教主と幹部だけです');
      const target = religionById(b.targetReligionId);
      if (!target) return err(res, 404, '相手の宗教が見つかりません');
      if (target.id === mine.id) return err(res, 400, '自分の宗教には宣戦布告できません');
      if (activeWarOf(mine.id)) return err(res, 409, '自分の宗教は既に戦争中（または準備中）です');
      if (activeWarOf(target.id)) return err(res, 409, '相手の宗教は既に戦争中（または準備中）です');
      // 代償: 仕掛けた側は評判低下＋しばらく勧誘不可
      mine.reputation = (mine.reputation || 0) - 10;
      mine.inviteBlockedUntil = now() + WAR_REPUTATION_COOLDOWN_MS;
      const w = { id: id(), attackerId: mine.id, defenderId: target.id, declaredBy: me.id,
                  status: 'prep', declaredAt: now(), startsAt: now() + WAR_PREP_MS,
                  round: 0, roundEndsAt: null, votes: {}, lastActions: null, log: [],
                  attackerHp: 0, defenderHp: 0, attackerMaxHp: 0, defenderMaxHp: 0,
                  attackerDamageDealt: 0, defenderDamageDealt: 0,
                  winnerId: null, convertedNames: [], finishedAt: null };
      db.wars.push(w);
      const prepSec = Math.round(WAR_PREP_MS / 1000);
      const text = `【戦争】「${mine.name}」の${ROLES[roleOf(me)].label} ${me.username} が「${target.name}」に宣戦布告！` +
        `${prepSec}秒の準備期間のあと開戦します。「${mine.name}」は戦争を仕掛けたことで評判が下がりました`;
      w.log.push(text); postSystem(text);
      save(); broadcast('state', {}); scheduleWar(w);
      return send(res, 201, { war: publicWar(w, me.id) });
    }
    // 戦争投票（/action は旧名として互換維持）。時間制限内に投票し、締切で集計・実行。
    // 全員が投票したら締切を待たずに集計する。投票は締切まで変更可。
    const warVoteMatch = p.match(/^\/api\/wars\/([\w-]+)\/(?:vote|action)$/);
    if (warVoteMatch && req.method === 'POST') {
      const b = await readBody(req);
      const w = db.wars.find(x => x.id === warVoteMatch[1]);
      if (!w) return err(res, 404, '戦争が見つかりません');
      if (w.status !== 'active') return err(res, 400, 'まだ開戦していません（準備期間中）');
      if (now() >= w.roundEndsAt) return err(res, 400, '投票の時間制限を過ぎています');
      if (me.religionId !== w.attackerId && me.religionId !== w.defenderId)
        return err(res, 403, 'この戦争の当事者ではありません');
      if (!WAR_ACTIONS.includes(b.action))
        return err(res, 400, '投票先は attack / defend / pray / defect のいずれかです');
      w.votes ||= {};
      w.votes[me.id] = b.action; // 締切前なら変更可
      save(); broadcast('state', {});
      const eligible = [...membersOf(w.attackerId), ...membersOf(w.defenderId)];
      if (eligible.length && eligible.every(u => w.votes[u.id])) resolveRound(w);
      return send(res, 200, { war: publicWar(w, me.id) });
    }


    // --- 合併（教主同士の交渉。提案した側の宗教が存続する） ---
    if (p === '/api/mergers' && req.method === 'POST') {
      const b = await readBody(req);
      expireMergerProposals();
      const mine = me.religionId ? religionById(me.religionId) : null;
      if (!mine || mine.leaderId !== me.id)
        return err(res, 403, '合併を提案できるのは教主だけです');
      const target = religionById(b.targetReligionId);
      if (!target) return err(res, 404, '相手の宗教が見つかりません');
      if (target.id === mine.id) return err(res, 400, '自分の宗教には合併を提案できません');
      if (activeWarOf(mine.id) || activeWarOf(target.id))
        return err(res, 409, '戦争中（または準備中）の宗教とは合併交渉できません');
      if (db.mergers.some(m => m.status === 'pending' &&
          ((m.fromReligionId === mine.id && m.toReligionId === target.id) ||
           (m.fromReligionId === target.id && m.toReligionId === mine.id))))
        return err(res, 409, 'この2宗教の間には既に合併提案が出ています');
      const merger = { id: id(), fromReligionId: mine.id, toReligionId: target.id,
                       fromUserId: me.id, message: str(b.message, 500),
                       status: 'pending', ts: now() };
      db.mergers.push(merger);
      // 相手教主にDMでも知らせる
      const targetLeader = userById(target.leaderId);
      if (targetLeader) {
        const dm = { id: id(), channel: 'dm', dmPair: [me.id, targetLeader.id].sort(),
                     fromId: me.id, ts: now(),
                     text: `【合併提案】「${mine.name}」の教主 ${me.username} から合併の提案です。` +
                       `承認すると「${target.name}」の信者全員が「${mine.name}」へ移り、「${target.name}」は消滅します` +
                       `（あなたは幹部になります。強制改宗の拘束は付きません）。` +
                       (merger.message ? `一言: ${merger.message}` : '') };
        db.messages.push(dm);
        broadcast('message', publicMessage(dm), uid => uid === me.id || uid === targetLeader.id);
      }
      save(); broadcast('state', {});
      return send(res, 201, { merger: publicMerger(merger) });
    }
    const mergerMatch = p.match(/^\/api\/mergers\/([\w-]+)\/(accept|reject|cancel)$/);
    if (mergerMatch && req.method === 'POST') {
      expireMergerProposals();
      const merger = db.mergers.find(m => m.id === mergerMatch[1] && m.status === 'pending');
      if (!merger) return err(res, 404, '合併提案が見つかりません（失効・取消済みの可能性）');
      const survivor = religionById(merger.fromReligionId); // 提案した側が存続
      const absorbed = religionById(merger.toReligionId);   // 消える側
      if (mergerMatch[2] === 'cancel') {
        if (!survivor || survivor.leaderId !== me.id)
          return err(res, 403, '合併提案を取り消せるのは提案した側の教主だけです');
        merger.status = 'cancelled'; save(); broadcast('state', {});
        return send(res, 200, { ok: true, merger: publicMerger(merger) });
      }
      // 承認・拒否は相手側（消える側）の教主だけ
      if (!absorbed || absorbed.leaderId !== me.id)
        return err(res, 403, '合併を承認・拒否できるのは、提案を受けた側の教主だけです');
      if (mergerMatch[2] === 'reject') {
        merger.status = 'rejected'; save(); broadcast('state', {});
        return send(res, 200, { ok: true, merger: publicMerger(merger) });
      }
      if (!survivor) { merger.status = 'cancelled'; save(); return err(res, 400, '提案した側の宗教は消滅しています'); }
      if (activeWarOf(survivor.id) || activeWarOf(absorbed.id))
        return err(res, 409, '戦争中（または準備中）の宗教とは合併できません');
      merger.status = 'accepted';
      // 消える側の信者全員が存続側へ移る。教主は幹部、他は一般信者。
      // 合意による合併なので強制改宗の拘束は新たに付かない
      // （既に拘束中の人の拘束は残り期間そのままで存続側へ引き継ぐ）。
      const moving = membersOf(absorbed.id);
      for (const u of moving) {
        const lock = forcedLock(u);
        u.religionId = survivor.id;
        u.role = u.id === absorbed.leaderId ? 'executive' : 'member';
        if (lock) u.forcedReligionId = survivor.id; // forcedUntil はそのまま
      }
      absorbed.dissolved = true;
      db.applications = db.applications.filter(a => a.religionId !== absorbed.id);
      db.invites = db.invites.filter(i => i.religionId !== absorbed.id);
      for (const m of db.mergers)
        if (m.id !== merger.id && m.status === 'pending' &&
            (m.fromReligionId === absorbed.id || m.toReligionId === absorbed.id))
          m.status = 'cancelled';
      const text = `【合併】「${absorbed.name}」は「${survivor.name}」と合併しました。` +
        `「${absorbed.name}」の信者${moving.length}人（${moving.map(u => u.username).join('、')}）が「${survivor.name}」へ移り、` +
        `教主 ${me.username} は幹部になりました。「${absorbed.name}」は消滅しました`;
      postSystem(text);
      postReligionNotice(survivor.id, text);
      addHolyPoints(survivor, HOLY_POINTS.merger, `「${absorbed.name}」と合併`); // 聖地育成
      const result = { ok: true, merger: publicMerger(merger), religion: publicReligion(survivor) };
      save(); broadcast('state', {});
      checkUnification(); // 合併で過半数に達したら即統一勝利
      return send(res, 200, result);
    }

    // --- 加入をかけた勝負 ---
    if (p === '/api/duels' && req.method === 'POST') {
      const b = await readBody(req);
      if (!DUEL_GAMES[b.game])
        return err(res, 400, '勝負の内容は othello（オセロ）/ chinchiro（チンチロ）/ shogi（将棋）/ auction（GOLD RUSH AUCTION）のいずれかです');
      const target = userById(b.toUserId);
      if (!target) return err(res, 404, '相手が見つかりません');
      if (target.id === me.id) return err(res, 400, '自分には勝負を提案できません');
      if (!me.religionId) return err(res, 400, '勝負を提案するには宗教に所属している必要があります');
      if (!canInvite(me))
        return err(res, 403, '加入をかけた勝負を提案できるのは教主・幹部・布教師だけです');
      const myReligion = religionById(me.religionId);
      if (myReligion && (myReligion.inviteBlockedUntil || 0) > now())
        return err(res, 403, '戦争を仕掛けて評判が下がっているため、しばらく勧誘（勝負の提案も含む）できません');
      if (forcedLock(target)) return err(res, 403, 'その人は強制改宗の拘束中で、他の宗教に入れないため勝負を提案できません');
      if (target.religionId === me.religionId) return err(res, 400, '既に同じ宗教です');
      if (db.duels.some(d => (d.status === 'pending' || d.status === 'active') &&
          ((d.proposerId === me.id && d.targetId === target.id) ||
           (d.proposerId === target.id && d.targetId === me.id))))
        return err(res, 409, 'この相手とは既に勝負の提案・対戦中です');
      const duel = { id: id(), game: b.game, proposerId: me.id, targetId: target.id,
                     religionId: me.religionId, status: 'pending', state: null,
                     winnerId: null, resultNote: '', joined: false,
                     createdAt: now(), finishedAt: null };
      db.duels.push(duel);
      postDm(me.id, target.id,
        `【加入をかけた勝負の提案】「${myReligion.name}」の${ROLES[roleOf(me)].label} ${me.username} から` +
        `「${DUEL_GAMES[b.game].label}」の勝負の提案です。${DUEL_GAMES[b.game].desc}。` +
        `提案側が勝ったらあなたは「${myReligion.name}」に加入します（拘束なし）。` +
        `あなたが勝つか引き分けなら加入はありません。勝負タブから受けてください`);
      save(); broadcast('state', {});
      return send(res, 201, { duel: publicDuel(duel, me.id) });
    }
    const duelMatch = p.match(/^\/api\/duels\/([\w-]+)\/(accept|decline|cancel|move)$/);
    if (duelMatch && req.method === 'POST') {
      const duel = db.duels.find(d => d.id === duelMatch[1]);
      if (!duel) return err(res, 404, '勝負が見つかりません');
      const action = duelMatch[2];
      if (action === 'accept' || action === 'decline') {
        if (duel.targetId !== me.id) return err(res, 403, '勝負を受けられるのは提案された相手だけです');
        if (duel.status !== 'pending') return err(res, 400, 'この提案は既に終わっています');
        if (action === 'decline') {
          duel.status = 'declined'; duel.finishedAt = now();
          postDm(me.id, duel.proposerId,
            `【加入をかけた勝負】${me.username} は「${DUEL_GAMES[duel.game].label}」の勝負を断りました`);
          save(); broadcast('state', {});
          return send(res, 200, { duel: publicDuel(duel, me.id) });
        }
        if (forcedLock(me)) return err(res, 403, '強制改宗の拘束中は他の宗教に入れないため、勝負を受けられません');
        const religion = religionById(duel.religionId);
        const proposer = userById(duel.proposerId);
        if (!religion || proposer?.religionId !== duel.religionId) {
          duel.status = 'cancelled'; duel.finishedAt = now(); save(); broadcast('state', {});
          return err(res, 400, '提案側の宗教がなくなっているため、この勝負は中止になりました');
        }
        if (me.religionId === duel.religionId) return err(res, 400, '既に同じ宗教です');
        duel.status = 'active';
        duel.state = duelInitialState(duel.game);
        postDm(me.id, duel.proposerId,
          `【加入をかけた勝負】${me.username} が「${DUEL_GAMES[duel.game].label}」の勝負を受けました。勝負タブで対戦してください`);
        save(); broadcast('state', {});
        return send(res, 200, { duel: publicDuel(duel, me.id) });
      }
      if (action === 'cancel') {
        if (duel.proposerId !== me.id) return err(res, 403, '提案を取り消せるのは提案した側だけです');
        if (duel.status !== 'pending') return err(res, 400, '対戦が始まった勝負は取り消せません（投了はできます）');
        duel.status = 'cancelled'; duel.finishedAt = now();
        postDm(me.id, duel.targetId,
          `【加入をかけた勝負】${me.username} が「${DUEL_GAMES[duel.game].label}」の提案を取り消しました`);
        save(); broadcast('state', {});
        return send(res, 200, { duel: publicDuel(duel, me.id) });
      }
      // move: 対戦中の操作（ゲームごとに内容が違う）
      const b = await readBody(req);
      const player = me.id === duel.proposerId ? 0 : me.id === duel.targetId ? 1 : null;
      if (player === null) return err(res, 403, 'この勝負の当事者ではありません');
      if (duel.status !== 'active') return err(res, 400, '対戦中ではありません');
      try {
        let result;
        if (b.resign) {
          result = { state: duel.state, finished: true, winner: player === 0 ? 1 : 0,
                     note: `${me.username} が投了しました` };
        } else if (duel.game === 'othello') {
          result = othelloMove(duel.state, player, Number(b.cell));
        } else if (duel.game === 'chinchiro') {
          result = chinchiroRoll(duel.state, player, duelRng);
        } else if (duel.game === 'shogi') {
          result = shogiMove(duel.state, player,
            { from: b.from ?? null, to: b.to, piece: b.piece || null, promote: !!b.promote });
        } else { // auction
          result = b.next ? auctionNext(duel.state, duelRng)
                          : auctionBid(duel.state, player, b.bid, duelRng);
        }
        duel.state = result.state;
        if (result.finished) finishDuel(duel, result.winner, result.note);
        else { save(); broadcast('state', {}); }
        return send(res, 200, { duel: publicDuel(duel, me.id) });
      } catch (e) {
        return err(res, 400, e.message);
      }
    }

    // --- チャット ---
    if (p === '/api/messages' && req.method === 'POST') {
      const b = await readBody(req);
      const text = str(b.text, 500);
      if (!text) return err(res, 400, '本文が空です');
      let msg;
      if (b.channel === 'recruit' || b.channel === 'chat' || b.channel === 'global') {
        // 'global' は旧名として勧誘チャンネル扱い
        const channel = b.channel === 'chat' ? 'chat' : 'recruit';
        msg = { id: id(), channel, fromId: me.id, text, ts: now() };
        db.messages.push(msg); save();
        broadcast('message', publicMessage(msg));
      } else if (b.channel === 'religion') {
        if (!me.religionId) return err(res, 400, '宗教に所属していません');
        msg = { id: id(), channel: 'religion', religionId: me.religionId, fromId: me.id, text, ts: now() };
        db.messages.push(msg); save();
        const memberIds = new Set(membersOf(me.religionId).map(u => u.id));
        broadcast('message', publicMessage(msg), uid => memberIds.has(uid));
      } else if (b.channel === 'dm') {
        const target = userById(b.toUserId);
        if (!target || target.id === me.id) return err(res, 400, '相手が不正です');
        msg = { id: id(), channel: 'dm', dmPair: [me.id, target.id].sort(), fromId: me.id, text, ts: now() };
        db.messages.push(msg); save();
        broadcast('message', publicMessage(msg), uid => uid === me.id || uid === target.id);
      } else return err(res, 400, 'channel が不正です');
      if (db.messages.length > 5000) db.messages = db.messages.slice(-5000);
      return send(res, 201, { message: publicMessage(msg) });
    }

    return err(res, 404, 'not found');
  } catch (e) {
    if (e.status) return err(res, e.status, e.message);
    console.error(e);
    return err(res, 500, 'サーバーエラー');
  }
});

// 再起動時: 準備中・進行中の戦争タイマーを復旧（旧形式の actions は votes へ移行）
for (const w of db.wars) {
  if (!w.votes && w.actions) w.votes = w.actions;
  w.votes ||= {};
  if (w.status === 'prep' || w.status === 'active') scheduleWar(w);
}

scheduleSeason(); // シーズン終了タイマー（再起動時も残り時間から復旧）
server.listen(PORT, HOST, () => console.log(`宗教ゲーム（仮） listening on ${HOST}:${PORT}  (data: ${DATA_FILE})`));
