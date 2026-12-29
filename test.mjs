// 動作確認: 複数ユーザーで 登録→宗教作成→入信申請/承認→招待(引き抜き)→チャット(全体/宗教/DM)→脱退/消滅
//          →戦争(宣戦布告→準備期間→ラウンド制集団戦→決着→強制改宗→拘束→期間経過で解除)
//          →アイコン設定(アップロード/表示/形式・サイズ検証/解除)
//          →宗教バナー設定(教主のみ/表示/形式・サイズ検証/解除)
//          →役職と権限(任命/変更/剥奪、幹部=承認・招待・宣戦布告、布教師=招待、武将=投票2票)
//          →戦争投票(最多票で宗教の行動決定、同票は教主優先、時間制限で集計、投票状況は宗教内のみ)
//          →合併(教主同士の提案/DM通知/拒否/取消/承認で全員移籍・教主は幹部・拘束なし)
//          →全体チャット分割(勧誘/雑談、システム通知は勧誘チャンネル)
//          →シーズン制(別サーバー: 過半数でも即終了しない・期間終了で最多優勝・殿堂入り・全員無所属リセット)
//          →聖地育成・教理の深化(別サーバー: 入信/合併/戦争勝利でポイント、施設強化と戦争ボーナス、章の追加条件)
//          →加入をかけた勝負(別サーバー: オセロ/チンチロ/将棋/GOLD RUSH AUCTION、提案/受諾/拒否/取消、
//            提案側勝利で加入・拘束なし、相手勝利/引き分けで加入なし、拘束中は提案不可)
// 使い方: node test.mjs  （一時ポートと一時データでサーバーを起動して検証）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3199;
const BASE = `http://localhost:${PORT}`;
const dataFile = path.join(os.tmpdir(), `religion-test-${Date.now()}.json`);
const server = spawn('node', ['server.js'], {
  cwd: new URL('.', import.meta.url).pathname,
  env: { ...process.env, PORT: String(PORT), DATA_FILE: dataFile,
         WAR_PREP_MS: '400', WAR_VOTE_MS: '2500', WAR_DEFECT_CHANCE: '1',
         WAR_REPUTATION_COOLDOWN_MS: '60000', FORCED_CONVERSION_LOCK_MS: '4000' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let failures = 0;
const check = (name, cond) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) failures++; };

function client(base = BASE) {
  let cookie = '';
  return {
    async call(method, p, body) {
      const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: body ? JSON.stringify(body) : undefined });
      const setCookie = r.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';')[0];
      return { status: r.status, data: await r.json().catch(() => ({})) };
    },
    get cookie() { return cookie; },
  };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

try {
  await sleep(600);
  const A = client(), B = client(), C = client();

  // 登録
  let r = await A.call('POST', '/api/register', { username: 'アリス', password: 'password1' });
  check('A登録', r.status === 201);
  r = await B.call('POST', '/api/register', { username: 'ボブ', password: 'password2' });
  check('B登録', r.status === 201);
  const bobId = r.data.user.id;
  r = await C.call('POST', '/api/register', { username: 'キャロル', password: 'password3' });
  check('C登録', r.status === 201);
  const carolId = r.data.user.id;
  r = await client().call('POST', '/api/register', { username: 'アリス', password: 'password9' });
  check('同名登録は409', r.status === 409);
  r = await client().call('POST', '/api/login', { username: 'アリス', password: 'wrong-pass' });
  check('誤パスワードは401', r.status === 401);

  // Aが宗教作成
  r = await A.call('POST', '/api/religions', { name: '星屑教', doctrine: 'すべての人に分け合うこと。' });
  check('A宗教作成', r.status === 201 && r.data.religion.memberCount === 1);
  const relId = r.data.religion.id;

  // Bが入信申請 → A承認
  r = await B.call('POST', '/api/applications', { religionId: relId });
  check('B入信申請', r.status === 201);
  r = await A.call('GET', '/api/state');
  check('教主に申請が見える', r.data.applications.length === 1);
  const appId = r.data.applications[0].id;
  r = await B.call('POST', `/api/applications/${appId}/approve`, {});
  check('教主以外は承認不可(403)', r.status === 403);
  r = await A.call('POST', `/api/applications/${appId}/approve`, {});
  check('A承認', r.status === 200);
  r = await B.call('GET', '/api/state');
  check('Bが信者になった', r.data.me.religionName === '星屑教' && r.data.me.role === 'member');
  check('宗教一覧が信者数順・2人', r.data.religions[0].memberCount === 2);

  // チャット: 全体 / 宗教 / DM
  r = await A.call('POST', '/api/messages', { channel: 'global', text: '星屑教へようこそ' });
  check('全体チャット送信', r.status === 201);
  r = await B.call('POST', '/api/messages', { channel: 'religion', text: '作戦会議' });
  check('宗教チャット送信', r.status === 201);
  r = await C.call('GET', '/api/state');
  check('全体チャットは全員に見える', r.data.globalMessages.some(m => m.text.includes('ようこそ')));
  check('宗教チャットは部外者に見えない', r.data.religionMessages.length === 0);
  r = await A.call('POST', '/api/messages', { channel: 'dm', toUserId: carolId, text: '入信しませんか？' });
  check('DM送信', r.status === 201);
  r = await C.call('GET', '/api/state');
  check('DMが相手に届く', r.data.dmMessages.some(m => m.text.includes('入信しませんか')));

  // DM勧誘: AがCを招待 → C承認で入信
  r = await A.call('POST', '/api/invites', { toUserId: carolId });
  check('招待送信', r.status === 201);
  r = await C.call('GET', '/api/state');
  check('招待が届く', r.data.invites.length === 1);
  r = await C.call('POST', `/api/invites/${r.data.invites[0].id}/accept`, {});
  check('招待承認', r.status === 200);
  r = await C.call('GET', '/api/state');
  check('Cが入信した(信者3人)', r.data.religions[0].memberCount === 3);

  // 引き抜き: Cが別宗教を作るには脱退が必要。Bが脱退して新宗教→A側から招待で引き抜き確認は省略し、脱退と消滅を確認
  r = await B.call('POST', '/api/religions/leave', {});
  check('B脱退', r.status === 200);
  r = await B.call('POST', '/api/religions', { name: '鉄の会', doctrine: '強くあれ。' });
  check('B新宗教作成', r.status === 201);
  // BがCを引き抜き招待
  r = await B.call('POST', '/api/invites', { toUserId: carolId });
  check('引き抜き招待', r.status === 201);
  r = await C.call('GET', '/api/state');
  const inv2 = r.data.invites[0].id;
  r = await C.call('POST', `/api/invites/${inv2}/accept`, {});
  check('引き抜き成立', r.status === 200);
  r = await A.call('GET', '/api/state');
  const star = r.data.religions.find(x => x.name === '星屑教');
  check('旧宗教は1人に減った', star.memberCount === 1);

  // 教主脱退で消滅
  r = await A.call('POST', '/api/religions/leave', {});
  check('教主脱退', r.status === 200);
  r = await A.call('GET', '/api/state');
  check('信者0で宗教消滅', !r.data.religions.some(x => x.name === '星屑教'));

  // ===== 戦争 =====
  const D = client(), E = client(), F = client(), G = client(), H = client();
  r = await D.call('POST', '/api/register', { username: 'ダイスケ', password: 'password4' });
  check('D登録', r.status === 201);
  r = await E.call('POST', '/api/register', { username: 'エミ', password: 'password5' });
  const emiId = r.data.user.id;
  r = await F.call('POST', '/api/register', { username: 'フランク', password: 'password6' });
  const frankId = r.data.user.id;
  r = await G.call('POST', '/api/register', { username: 'ゴロー', password: 'password7' });
  const goroId = r.data.user.id;
  r = await H.call('POST', '/api/register', { username: 'ハナ', password: 'password8' });
  const hanaId = r.data.user.id;
  r = await D.call('POST', '/api/religions', { name: '攻め手教', doctrine: '攻める。' });
  const atkRelId = r.data.religion.id;
  await D.call('POST', '/api/invites', { toUserId: emiId });
  r = await E.call('GET', '/api/state');
  await E.call('POST', `/api/invites/${r.data.invites[0].id}/accept`, {});
  r = await F.call('POST', '/api/religions', { name: '守り手教', doctrine: '守る。' });
  const defRelId = r.data.religion.id;
  await F.call('POST', '/api/invites', { toUserId: goroId });
  r = await G.call('GET', '/api/state');
  await G.call('POST', `/api/invites/${r.data.invites[0].id}/accept`, {});
  await F.call('POST', '/api/invites', { toUserId: hanaId });
  r = await H.call('GET', '/api/state');
  await H.call('POST', `/api/invites/${r.data.invites[0].id}/accept`, {});
  r = await D.call('GET', '/api/state');
  check('戦争前: 攻め手2人・守り手3人',
    r.data.religions.find(x => x.id === atkRelId).memberCount === 2 &&
    r.data.religions.find(x => x.id === defRelId).memberCount === 3);

  // 役職: 教主がエミを武将に任命（投票2票）。信者自身は役職を設定できない
  r = await E.call('POST', '/api/religions/role', { userId: emiId, role: 'general' });
  check('教主以外は役職設定不可(403)', r.status === 403);
  r = await D.call('POST', '/api/religions/role', { userId: emiId, role: 'general' });
  check('教主が武将に任命', r.status === 200 && r.data.user.role === 'general' &&
    r.data.user.roleLabel === '武将' && r.data.user.voteWeight === 2);
  r = await E.call('POST', '/api/invites', { toUserId: bobId });
  check('武将は招待不可(403)', r.status === 403);
  // 宣戦布告は教主・幹部だけ（武将は不可）
  r = await E.call('POST', '/api/wars', { targetReligionId: defRelId });
  check('武将は宣戦布告不可(403)', r.status === 403);
  r = await D.call('POST', '/api/wars', { targetReligionId: defRelId });
  check('教主が宣戦布告', r.status === 201 && r.data.war.status === 'prep');
  const warId = r.data.war.id;
  r = await D.call('POST', '/api/wars', { targetReligionId: defRelId });
  check('戦争中は重ねて宣戦布告不可(409)', r.status === 409);
  r = await D.call('POST', `/api/wars/${warId}/vote`, { action: 'attack' });
  check('準備期間中は投票不可(400)', r.status === 400);
  // 代償: 仕掛けた側は評判低下＋勧誘不可
  r = await D.call('POST', '/api/invites', { toUserId: bobId });
  check('仕掛けた側は勧誘不可(403)', r.status === 403);
  r = await D.call('GET', '/api/state');
  check('仕掛けた側の評判が下がった', r.data.religions.find(x => x.id === atkRelId).reputation === -10);
  check('宣戦布告が全体チャットに流れた', r.data.globalMessages.some(m => m.text.includes('宣戦布告')));

  // 準備期間経過で開戦（本山耐久 = 60 + 40×信者数）
  await sleep(700);
  r = await D.call('GET', '/api/state');
  let war = r.data.wars.find(w => w.id === warId);
  check('準備期間後に開戦', war.status === 'active' && war.round === 1);
  check('本山耐久が信者数で決まる', war.attackerHp === 140 && war.defenderHp === 180);
  check('開戦が全体チャットに流れた', r.data.globalMessages.some(m => m.text.includes('開戦')));
  r = await A.call('POST', `/api/wars/${warId}/vote`, { action: 'attack' });
  check('当事者以外は投票不可(403)', r.status === 403);
  r = await D.call('POST', `/api/wars/${warId}/vote`, { action: 'dance' });
  check('不正な投票先は400', r.status === 400);

  // 第1ラウンド投票: 攻め手は教主ダイスケ攻撃1票 vs 武将エミ寝返り工作2票
  // → 人数では同数でも武将の重みで寝返り工作が宗教の行動になる。
  // 守り手は祈り1票 vs 防御2票 → 防御。寝返り工作(成功率1)で守り手の信者1人が改宗する
  await D.call('POST', `/api/wars/${warId}/vote`, { action: 'attack' });
  await E.call('POST', `/api/wars/${warId}/vote`, { action: 'defect' });
  await F.call('POST', `/api/wars/${warId}/vote`, { action: 'pray' });
  await G.call('POST', `/api/wars/${warId}/vote`, { action: 'defend' });
  // 投票状況は自分の宗教内でのみ見える
  r = await D.call('GET', '/api/state');
  war = r.data.wars.find(w => w.id === warId);
  check('自分の宗教の投票内訳が見える（武将2票）',
    war.myVoteTally.attack === 1 && war.myVoteTally.defect === 2 &&
    war.myVoters.find(v => v.username === 'エミ').weight === 2);
  r = await F.call('GET', '/api/state');
  war = r.data.wars.find(w => w.id === warId);
  check('相手宗教の投票内訳は見えない（自分の内訳だけ）',
    war.myVoteTally.defend === 1 && war.myVoteTally.defect === 0 &&
    war.myVoters.every(v => ['フランク', 'ゴロー'].includes(v.username)));
  r = await A.call('GET', '/api/state');
  check('部外者には投票内訳が見えない',
    r.data.wars.find(w => w.id === warId).myVoteTally === null);
  r = await H.call('POST', `/api/wars/${warId}/vote`, { action: 'defend' });
  war = r.data.war;
  check('全員投票で集計・実行→第2ラウンド', war.status === 'active' && war.round === 2);
  check('最多票の行動が宗教全体で実行された（寝返り工作2票・防御2票）',
    war.lastActions.attacker.action === 'defect' && war.lastActions.attacker.votes === 2 &&
    war.lastActions.defender.action === 'defend' && war.lastActions.defender.votes === 2);
  check('攻撃されなかったので本山耐久が保たれた', war.attackerHp === 140 && war.defenderHp === 180);
  const gState = (await G.call('GET', '/api/state')).data;
  const hState = (await H.call('GET', '/api/state')).data;
  const defected = gState.me.religionName === '攻め手教'
    ? { client: G, name: 'ゴロー', state: gState } : { client: H, name: 'ハナ', state: hState };
  const remaining = defected.name === 'ゴロー'
    ? { client: H, name: 'ハナ' } : { client: G, name: 'ゴロー' };
  check('寝返り工作で守り手の信者1人が攻め手教へ改宗',
    defected.state.me.religionName === '攻め手教' &&
    (gState.me.religionName === '守り手教') !== (hState.me.religionName === '守り手教'));
  check('寝返った人にも強制改宗の拘束が付く', !!defected.state.me.forcedConversion);
  check('投票結果が全体チャットに流れた',
    defected.state.globalMessages.some(m => m.text.includes('第1ラウンド投票結果') && m.text.includes('寝返り工作（2票）')));
  r = await defected.client.call('POST', '/api/religions/leave', {});
  check('拘束中は脱退不可(403)', r.status === 403);

  // 第2〜5ラウンド: 両宗教とも攻撃に投票。宗教として1行動なので
  // 攻め手3人=20+10×3=50ダメージ/ラウンド、守り手2人=20+10×2=40ダメージ/ラウンド
  // （ゴロー・ハナはどちらが寝返った側でも攻撃に投票するので、人数の内訳は変わらない）
  const allAttack = async () => {
    for (const c of [D, E, G, H]) await c.call('POST', `/api/wars/${warId}/vote`, { action: 'attack' });
    return (await F.call('POST', `/api/wars/${warId}/vote`, { action: 'attack' })).data.war;
  };
  war = await allAttack();
  check('第2ラウンドのダメージ計算（宗教として1行動）',
    war.attackerHp === 100 && war.defenderHp === 130 && war.round === 3);
  war = await allAttack();
  check('第3ラウンドのダメージ計算', war.attackerHp === 60 && war.defenderHp === 80 && war.round === 4);
  war = await allAttack();
  check('第4ラウンドのダメージ計算', war.attackerHp === 20 && war.defenderHp === 30 && war.round === 5);

  // 第5ラウンド: 両本山が同時に-20まで崩れるが、残り信者数3人対2人で攻め手の勝ち（引き分けなし）。
  // 敗北側に残っていた教主フランクと信者1人の全員が強制改宗し、守り手教は消滅
  war = await allAttack();
  check('両本山同時崩壊でも信者数判定で決着', war.status === 'finished' && war.winnerId === atkRelId);
  check('敗北側の全員（教主含む）が強制改宗した',
    war.convertedNames.length === 2 &&
    war.convertedNames.includes('フランク') && war.convertedNames.includes(remaining.name));
  r = await F.call('GET', '/api/state');
  check('教主フランクは攻め手教の信者になった', r.data.me.religionName === '攻め手教' && !!r.data.me.forcedConversion);
  const remainingState = (await remaining.client.call('GET', '/api/state')).data;
  check('残っていた信者も攻め手教へ移り拘束が付いた',
    remainingState.me.religionName === '攻め手教' && !!remainingState.me.forcedConversion);
  check('勝った攻め手教は全員分増えて5人',
    r.data.religions.find(x => x.id === atkRelId).memberCount === 5);
  check('全員移った守り手教は消滅', !r.data.religions.some(x => x.name === '守り手教'));
  check('決着と強制改宗が全体チャットに流れた',
    r.data.globalMessages.some(m => m.text.includes('決着') && m.text.includes('強制改宗')));

  // 拘束中は脱退・入信申請・招待（引き抜き）すべて不可
  r = await F.call('POST', '/api/religions/leave', {});
  check('強制改宗の拘束中は脱退不可(403)', r.status === 403);
  r = await F.call('GET', '/api/state');
  const ironId = r.data.religions.find(x => x.name === '鉄の会').id;
  r = await F.call('POST', '/api/applications', { religionId: ironId });
  check('拘束中は入信申請不可(403)', r.status === 403);
  r = await B.call('POST', '/api/invites', { toUserId: frankId });
  check('拘束中の人を招待・引き抜き不可(403)', r.status === 403);

  // 拘束期間（テストでは4秒）経過で解除され、脱退できる
  await sleep(4300);
  r = await F.call('POST', '/api/religions/leave', {});
  check('拘束期間経過で脱退できる', r.status === 200);
  r = await F.call('GET', '/api/state');
  check('脱退後は無所属・拘束なし', r.data.me.religionName === null && !r.data.me.forcedConversion);

  // ===== 引き分けなし: 両本山が同時に同値で崩れても必ず勝敗が付く =====
  // 1人対1人（本山耐久100対100、攻撃は宗教として20+10×1=30ダメージ）で
  // 両者攻撃に投票し続けると4ラウンド目に両方同時に-20になる。
  // 残り信者数も総ダメージも同値なので、最終判定で守り手の勝ちになる
  const I = client(), J = client();
  r = await I.call('POST', '/api/register', { username: 'イチロー', password: 'password9' });
  check('I登録', r.status === 201);
  r = await J.call('POST', '/api/register', { username: 'ジロー', password: 'password10' });
  check('J登録', r.status === 201);
  r = await I.call('POST', '/api/religions', { name: '相打ち攻め教', doctrine: '相打ちでも勝つ。' });
  const drawAtkId = r.data.religion.id;
  r = await J.call('POST', '/api/religions', { name: '相打ち守り教', doctrine: '守り切る。' });
  const drawDefId = r.data.religion.id;
  r = await I.call('POST', '/api/wars', { targetReligionId: drawDefId });
  check('相打ち戦争の宣戦布告', r.status === 201);
  const drawWarId = r.data.war.id;
  await sleep(700);
  r = await I.call('GET', '/api/state');
  war = r.data.wars.find(w => w.id === drawWarId);
  check('相打ち戦争が開戦（耐久100対100）',
    war.status === 'active' && war.attackerHp === 100 && war.defenderHp === 100);
  for (let round = 1; round <= 4; round++) {
    await I.call('POST', `/api/wars/${drawWarId}/vote`, { action: 'attack' });
    r = await J.call('POST', `/api/wars/${drawWarId}/vote`, { action: 'attack' });
    war = r.data.war;
  }
  check('両本山同時崩壊でも引き分けにならず決着', war.status === 'finished' && !!war.winnerId);
  check('同値の場合は守り手の勝ち', war.winnerId === drawDefId);
  check('敗北した攻め手の教主が強制改宗した',
    war.convertedNames.length === 1 && war.convertedNames[0] === 'イチロー');
  r = await I.call('GET', '/api/state');
  check('攻め手は守り手教の信者になり拘束が付いた',
    r.data.me.religionName === '相打ち守り教' && !!r.data.me.forcedConversion);
  check('敗北した相打ち攻め教は消滅し、勝者は2人',
    !r.data.religions.some(x => x.name === '相打ち攻め教') &&
    r.data.religions.find(x => x.id === drawDefId).memberCount === 2);
  check('決着理由（守り手の勝ち）が全体チャットに流れた',
    r.data.globalMessages.some(m => m.text.includes('守り手の勝ち')));
  check('全体チャットに引き分けの決着がない',
    !r.data.globalMessages.some(m => m.text.includes('は引き分け')));

  // ===== プレイヤーアイコン設定 =====
  const png1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  r = await A.call('GET', '/api/state');
  check('未設定時のアイコンはnull（頭文字表示）', r.data.me.icon === null);
  r = await A.call('POST', '/api/icon', { icon: png1x1 });
  check('アイコン設定', r.status === 200 && r.data.user.icon === png1x1);
  r = await B.call('GET', '/api/state');
  check('他のプレイヤーからもアイコンが見える',
    r.data.users.find(u => u.username === 'アリス').icon === png1x1);
  r = await A.call('POST', '/api/messages', { channel: 'global', text: 'アイコン付けました' });
  check('全体チャットのメッセージにアイコンが付く', r.status === 201 && r.data.message.fromIcon === png1x1);
  r = await B.call('GET', '/api/state');
  check('履歴のメッセージにもアイコンが付く',
    r.data.globalMessages.some(m => m.text.includes('アイコン付けました') && m.fromIcon === png1x1));
  // 信者名簿への表示（エミは攻め手教の信者）
  r = await E.call('POST', '/api/icon', { icon: png1x1 });
  check('信者もアイコン設定できる', r.status === 200);
  r = await D.call('GET', '/api/state');
  check('宗教一覧の信者名簿にアイコンが付く',
    r.data.religions.find(x => x.id === atkRelId).members.find(m => m.username === 'エミ').icon === png1x1);
  // 形式・サイズ検証
  r = await A.call('POST', '/api/icon', { icon: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' });
  check('SVGは不可(400)', r.status === 400);
  r = await A.call('POST', '/api/icon', { icon: 'data:image/png;base64,' + Buffer.from('not a png').toString('base64') });
  check('中身が画像でないものは不可(400)', r.status === 400);
  const bigPng = 'data:image/png;base64,' +
    Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300 * 1024)]).toString('base64');
  r = await A.call('POST', '/api/icon', { icon: bigPng });
  check('サイズ上限(256KB)超過は不可(400/413)', r.status === 400 || r.status === 413);
  r = await client().call('POST', '/api/icon', { icon: png1x1 });
  check('未ログインはアイコン設定不可(401)', r.status === 401);
  r = await A.call('GET', '/api/state');
  check('不正な設定でアイコンが変わっていない', r.data.me.icon === png1x1);
  // 解除
  r = await A.call('POST', '/api/icon', { icon: null });
  check('アイコンを外せる', r.status === 200 && r.data.user.icon === null);
  r = await B.call('GET', '/api/state');
  check('外したアイコンは他者からも見えない',
    r.data.users.find(u => u.username === 'アリス').icon === null);

  // ===== 宗教バナー設定（教主のみ） =====
  // この時点で攻め手教: 教主ダイスケ＋信者エミ他、鉄の会: 教主ボブ＋信者キャロル、アリスは無所属
  r = await D.call('GET', '/api/state');
  check('未設定時のバナーはnull',
    r.data.religions.find(x => x.id === atkRelId).banner === null);
  r = await E.call('POST', '/api/religions/banner', { banner: png1x1 });
  check('信者はバナー設定不可(403)', r.status === 403);
  r = await A.call('POST', '/api/religions/banner', { banner: png1x1 });
  check('無所属はバナー設定不可(403)', r.status === 403);
  r = await E.call('POST', '/api/religions/banner', { banner: null });
  check('信者はバナー解除も不可(403)', r.status === 403);
  r = await D.call('POST', '/api/religions/banner', { banner: png1x1 });
  check('教主がバナー設定', r.status === 200 && r.data.religion.banner === png1x1);
  r = await B.call('GET', '/api/state');
  check('他のプレイヤーからも宗教一覧でバナーが見える',
    r.data.religions.find(x => x.id === atkRelId).banner === png1x1);
  check('信者の所属情報にもバナーが付く',
    r.data.users.find(u => u.username === 'エミ').religionBanner === png1x1);
  check('戦争画面用データにもバナーが付く',
    r.data.wars.find(w => w.id === warId).attackerBanner === png1x1);
  r = await D.call('POST', '/api/messages', { channel: 'global', text: 'バナー付けました' });
  check('全体チャットの宗教名表示にバナーが付く',
    r.status === 201 && r.data.message.fromReligionName === '攻め手教' &&
    r.data.message.fromReligionBanner === png1x1);
  r = await B.call('GET', '/api/state');
  check('履歴のメッセージにもバナーが付く',
    r.data.globalMessages.some(m => m.text.includes('バナー付けました') && m.fromReligionBanner === png1x1));
  // 形式・サイズ検証
  r = await D.call('POST', '/api/religions/banner', { banner: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' });
  check('バナーにSVGは不可(400)', r.status === 400);
  r = await D.call('POST', '/api/religions/banner', { banner: 'data:image/png;base64,' + Buffer.from('not a png').toString('base64') });
  check('バナーの中身が画像でないものは不可(400)', r.status === 400);
  const bigBanner = 'data:image/png;base64,' +
    Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(600 * 1024)]).toString('base64');
  r = await D.call('POST', '/api/religions/banner', { banner: bigBanner });
  check('バナーサイズ上限(512KB)超過は不可(400/413)', r.status === 400 || r.status === 413);
  r = await client().call('POST', '/api/religions/banner', { banner: png1x1 });
  check('未ログインはバナー設定不可(401)', r.status === 401);
  r = await D.call('GET', '/api/state');
  check('不正な設定でバナーが変わっていない',
    r.data.religions.find(x => x.id === atkRelId).banner === png1x1);
  // 解除
  r = await D.call('POST', '/api/religions/banner', { banner: null });
  check('教主がバナーを外せる', r.status === 200 && r.data.religion.banner === null);
  r = await B.call('GET', '/api/state');
  check('外したバナーは他者からも見えない',
    r.data.religions.find(x => x.id === atkRelId).banner === null);
  // 別宗教の教主も設定できる（永続化確認用に残す）
  r = await B.call('POST', '/api/religions/banner', { banner: png1x1 });
  check('別宗教の教主もバナー設定できる', r.status === 200 && r.data.religion.name === '鉄の会');

  // ===== 役職と権限 =====
  const K = client(), L = client(), M = client(), N = client(),
        O = client(), P = client(), Q = client(), R = client(), S = client();
  const reg = async (c, name, pass) => (await c.call('POST', '/api/register', { username: name, password: pass })).data.user.id;
  await reg(K, 'カズオ', 'password11');
  const rinId = await reg(L, 'リン', 'password12');
  const maoId = await reg(M, 'マオ', 'password13');
  const naoId = await reg(N, 'ナオ', 'password14');
  const osamuId = await reg(O, 'オサム', 'password15');
  await reg(P, 'ピエール', 'password16');
  const kumiId = await reg(Q, 'クミ', 'password17');
  const rokuId = await reg(R, 'ロク', 'password18');
  const sakiId = await reg(S, 'サキ', 'password19');
  r = await K.call('POST', '/api/religions', { name: '役職教', doctrine: '役職で回す。' });
  const roleRelId = r.data.religion.id;
  const joinByInvite = async (from, to, toId) => {
    await from.call('POST', '/api/invites', { toUserId: toId });
    const st = (await to.call('GET', '/api/state')).data;
    await to.call('POST', `/api/invites/${st.invites[0].id}/accept`, {});
  };
  for (const [c, uid] of [[L, rinId], [M, maoId], [N, naoId], [O, osamuId]])
    await joinByInvite(K, c, uid);
  r = await K.call('GET', '/api/state');
  check('役職教は5人・権限表が状態に含まれる',
    r.data.religions.find(x => x.id === roleRelId).memberCount === 5 &&
    r.data.roleDefinitions.length === 5 &&
    r.data.roleDefinitions.find(x => x.key === 'executive').permissions.some(t => t.includes('宣戦布告')) &&
    r.data.roleDefinitions.find(x => x.key === 'general').voteWeight === 2);
  check('入信した人は一般信者から始まる',
    r.data.religions.find(x => x.id === roleRelId).members
      .filter(m => m.role !== 'leader').every(m => m.role === 'member' && m.voteWeight === 1));

  // 一般信者には権限がない
  r = await P.call('POST', '/api/applications', { religionId: roleRelId });
  check('ピエール入信申請', r.status === 201);
  r = await L.call('GET', '/api/state');
  check('一般信者には入信申請が見えない', r.data.applications.length === 0);
  const pAppId = (await K.call('GET', '/api/state')).data.applications[0].id;
  r = await L.call('POST', `/api/applications/${pAppId}/approve`, {});
  check('一般信者は入信承認不可(403)', r.status === 403);
  r = await L.call('POST', '/api/invites', { toUserId: kumiId });
  check('一般信者は招待不可(403)', r.status === 403);
  r = await L.call('POST', '/api/wars', { targetReligionId: ironId });
  check('一般信者は宣戦布告不可(403)', r.status === 403);
  r = await L.call('POST', '/api/religions/role', { userId: maoId, role: 'executive' });
  check('一般信者は役職設定不可(403)', r.status === 403);

  // 教主がリンを幹部に任命 → 幹部は入信承認できる
  r = await K.call('POST', '/api/religions/role', { userId: rinId, role: 'executive' });
  check('教主が幹部に任命', r.status === 200 && r.data.user.roleLabel === '幹部' &&
    r.data.user.permissions.canApprove && r.data.user.permissions.canInvite &&
    r.data.user.permissions.canDeclareWar);
  r = await L.call('GET', '/api/state');
  check('幹部には入信申請が見える', r.data.applications.length === 1);
  r = await L.call('POST', `/api/applications/${pAppId}/approve`, {});
  check('幹部が入信承認できる', r.status === 200);
  r = await P.call('GET', '/api/state');
  check('承認されて入信した', r.data.me.religionName === '役職教' && r.data.me.role === 'member');
  r = await K.call('GET', '/api/state');
  check('任命が宗教チャットに通知された',
    r.data.religionMessages.some(m => m.text.includes('リンを幹部に任命')));

  // 布教師は招待できるが承認はできない
  r = await Q.call('POST', '/api/applications', { religionId: roleRelId });
  const qAppId = (await K.call('GET', '/api/state')).data.applications[0].id;
  r = await M.call('POST', '/api/invites', { toUserId: kumiId });
  check('一般信者のマオは招待不可(403)', r.status === 403);
  r = await K.call('POST', '/api/religions/role', { userId: maoId, role: 'missionary' });
  check('教主が布教師に任命', r.status === 200 && r.data.user.roleLabel === '布教師' &&
    r.data.user.permissions.canInvite && !r.data.user.permissions.canApprove &&
    !r.data.user.permissions.canDeclareWar);
  r = await M.call('POST', `/api/applications/${qAppId}/approve`, {});
  check('布教師は入信承認不可(403)', r.status === 403);
  r = await L.call('POST', `/api/applications/${qAppId}/reject`, {});
  check('幹部が入信申請を却下できる', r.status === 200);
  r = await M.call('POST', '/api/invites', { toUserId: kumiId });
  check('布教師が招待できる', r.status === 201);
  r = await Q.call('GET', '/api/state');
  await Q.call('POST', `/api/invites/${r.data.invites[0].id}/accept`, {});
  r = await Q.call('GET', '/api/state');
  check('布教師の招待で入信した', r.data.me.religionName === '役職教');

  // 武将任命と、役職の剥奪・不正な任命
  r = await K.call('POST', '/api/religions/role', { userId: naoId, role: 'general' });
  check('教主が武将に任命（投票2票）', r.status === 200 && r.data.user.voteWeight === 2);
  r = await K.call('POST', '/api/religions/role', { userId: maoId, role: 'member' });
  check('役職を剥奪して一般信者に戻せる', r.status === 200 && r.data.user.role === 'member' &&
    !r.data.user.permissions.canInvite);
  r = await M.call('POST', '/api/invites', { toUserId: rokuId });
  check('剥奪後は招待不可(403)', r.status === 403);
  r = await K.call('GET', '/api/state');
  check('剥奪が宗教チャットに通知された',
    r.data.religionMessages.some(m => m.text.includes('マオの役職（布教師）を剥奪')));
  r = await K.call('POST', '/api/religions/role', { userId: rinId, role: 'leader' });
  check('教主は任命できない(400)', r.status === 400);
  r = await K.call('POST', '/api/religions/role', { userId: rokuId, role: 'executive' });
  check('他宗教・無所属には役職設定不可(400)', r.status === 400);
  const kazuoId = (await K.call('GET', '/api/state')).data.me.id;
  r = await K.call('POST', '/api/religions/role', { userId: kazuoId, role: 'member' });
  check('教主自身の役職は変更不可(400)', r.status === 400);

  // ===== 戦争投票: 幹部の宣戦布告・時間制限・同票判定 =====
  r = await R.call('POST', '/api/religions', { name: '対抗教', doctrine: '対抗する。' });
  const rivalRelId = r.data.religion.id;
  await joinByInvite(R, S, sakiId);
  r = await L.call('POST', '/api/wars', { targetReligionId: rivalRelId });
  check('幹部が宣戦布告できる', r.status === 201 && r.data.war.status === 'prep');
  const voteWarId = r.data.war.id;
  r = await K.call('GET', '/api/state');
  check('幹部の宣戦布告が全体チャットに流れた',
    r.data.globalMessages.some(m => m.text.includes('役職教」の幹部 リン が「対抗教」に宣戦布告')));
  await sleep(700);
  r = await K.call('GET', '/api/state');
  war = r.data.wars.find(w => w.id === voteWarId);
  check('投票戦争が開戦（7人対2人、耐久340対140）',
    war.status === 'active' && war.attackerHp === 340 && war.defenderHp === 140 &&
    war.voteMs === 2500 && war.voteEndsAt > Date.now());

  // 第1ラウンド: 全員は投票せず、時間制限の締切で集計される。
  // 役職教: リン攻撃→防御に変更(1票)、マオ攻撃(1票)、武将ナオ祈り(2票) → 祈りが最多。
  // 対抗教: ロク防御(1票)、サキは無投票 → 防御。
  await L.call('POST', `/api/wars/${voteWarId}/vote`, { action: 'attack' });
  await L.call('POST', `/api/wars/${voteWarId}/vote`, { action: 'defend' });
  await M.call('POST', `/api/wars/${voteWarId}/vote`, { action: 'attack' });
  await N.call('POST', `/api/wars/${voteWarId}/vote`, { action: 'pray' });
  await R.call('POST', `/api/wars/${voteWarId}/vote`, { action: 'defend' });
  r = await K.call('GET', '/api/state');
  war = r.data.wars.find(w => w.id === voteWarId);
  check('投票の変更が反映され、武将の2票が集計に見える',
    war.myVoteTally.attack === 1 && war.myVoteTally.defend === 1 && war.myVoteTally.pray === 2 &&
    war.myVoters.find(v => v.username === 'ナオ').weight === 2);
  r = await R.call('GET', '/api/state');
  war = r.data.wars.find(w => w.id === voteWarId);
  check('相手側には自分の宗教の内訳だけ見える',
    war.myVoteTally.defend === 1 && war.myVoteTally.pray === 0 && war.attackerVoted === 3);
  await sleep(2900); // 投票の時間制限（テストでは2.5秒）で締切・集計
  r = await K.call('GET', '/api/state');
  war = r.data.wars.find(w => w.id === voteWarId);
  check('時間制限の締切で集計され第2ラウンドへ', war.status === 'active' && war.round === 2);
  check('最多票の祈り（武将の2票）が実行された',
    war.lastActions.attacker.action === 'pray' && war.lastActions.attacker.votes === 2 &&
    war.lastActions.defender.action === 'defend');
  check('攻撃がなかったので耐久はそのまま', war.attackerHp === 340 && war.defenderHp === 140);
  check('締切集計の投票結果が全体チャットに流れた',
    r.data.globalMessages.some(m => m.text.includes('祈り（2票）')));

  // 第2ラウンド: 同票は教主の票を優先。
  // 役職教: 教主カズオ寝返り工作(1票) vs リン攻撃(1票) → 教主優先で寝返り工作。
  // 対抗教: 2人とも攻撃 → 40ダメージ。寝返り工作(成功率1)でサキが改宗する。
  await K.call('POST', `/api/wars/${voteWarId}/vote`, { action: 'defect' });
  await L.call('POST', `/api/wars/${voteWarId}/vote`, { action: 'attack' });
  await R.call('POST', `/api/wars/${voteWarId}/vote`, { action: 'attack' });
  await S.call('POST', `/api/wars/${voteWarId}/vote`, { action: 'attack' });
  await sleep(2900);
  r = await K.call('GET', '/api/state');
  war = r.data.wars.find(w => w.id === voteWarId);
  check('同票では教主の投票した行動が選ばれる',
    war.lastActions.attacker.action === 'defect' && war.round === 3);
  check('相手の攻撃で40ダメージを受けた', war.attackerHp === 300 && war.defenderHp === 140);
  r = await S.call('GET', '/api/state');
  check('寝返り工作でサキが役職教へ強制改宗した',
    r.data.me.religionName === '役職教' && !!r.data.me.forcedConversion &&
    r.data.me.role === 'member');
  check('対抗教は教主1人になった',
    r.data.religions.find(x => x.id === rivalRelId).memberCount === 1);


  // ===== 合併（教主同士の交渉。提案した側が存続する） =====
  const T = client(), U = client(), V = client(), W = client(), X = client(), Y = client();
  await reg(T, 'タカシ', 'password20');
  const ukiId = await reg(U, 'ウキ', 'password21');
  await reg(V, 'バン', 'password22');
  const wakaId = await reg(W, 'ワカ', 'password23');
  await reg(X, 'クス', 'password24');
  await reg(Y, 'ヨウ', 'password25');
  r = await T.call('POST', '/api/religions', { name: '存続教', doctrine: '合併して大きくなる。' });
  const survivorRelId = r.data.religion.id;
  await joinByInvite(T, U, ukiId);
  await T.call('POST', '/api/religions/role', { userId: ukiId, role: 'general' });
  r = await V.call('POST', '/api/religions', { name: '合流教', doctrine: '一緒に進む。' });
  const absorbedRelId = r.data.religion.id;
  await joinByInvite(V, W, wakaId);
  await V.call('POST', '/api/religions/role', { userId: wakaId, role: 'missionary' });
  await X.call('POST', '/api/applications', { religionId: absorbedRelId });
  r = await U.call('POST', '/api/mergers', { targetReligionId: absorbedRelId });
  check('教主以外は合併提案不可(403)', r.status === 403);
  r = await T.call('POST', '/api/mergers', { targetReligionId: survivorRelId });
  check('自分の宗教への合併提案は不可(400)', r.status === 400);
  r = await T.call('POST', '/api/mergers', { targetReligionId: roleRelId });
  check('戦争中の宗教とは合併交渉不可(409)', r.status === 409);
  r = await T.call('POST', '/api/mergers', { targetReligionId: absorbedRelId, message: '一緒に世界を統一しましょう' });
  check('教主が合併を提案', r.status === 201 && r.data.merger.status === 'pending');
  const mergerId = r.data.merger.id;
  r = await T.call('POST', '/api/mergers', { targetReligionId: absorbedRelId });
  check('同じ2宗教で重ねて提案不可(409)', r.status === 409);
  r = await V.call('GET', '/api/state');
  check('相手教主に合併提案の通知が届く',
    r.data.mergerProposals.length === 1 && r.data.mergerProposals[0].fromReligionName === '存続教' &&
    r.data.mergerProposals[0].message.includes('統一'));
  check('合併提案がDMでも届く',
    r.data.dmMessages.some(m => m.text.includes('【合併提案】') && m.text.includes('存続教')));
  r = await T.call('GET', '/api/state');
  check('提案した側にも提案中として見える', r.data.myMergerProposals.length === 1);
  r = await W.call('POST', `/api/mergers/${mergerId}/accept`, {});
  check('相手側の教主以外は承認不可(403)', r.status === 403);
  r = await V.call('POST', `/api/mergers/${mergerId}/reject`, {});
  check('相手教主が合併を拒否できる', r.status === 200 && r.data.merger.status === 'rejected');
  r = await V.call('GET', '/api/state');
  check('拒否後は両宗教ともそのまま',
    r.data.me.religionName === '合流教' && r.data.mergerProposals.length === 0 &&
    r.data.religions.find(x => x.id === absorbedRelId).memberCount === 2);
  // 取消もできる
  r = await T.call('POST', '/api/mergers', { targetReligionId: absorbedRelId });
  const mergerId2 = r.data.merger.id;
  r = await V.call('POST', `/api/mergers/${mergerId2}/cancel`, {});
  check('提案した側の教主以外は取消不可(403)', r.status === 403);
  r = await T.call('POST', `/api/mergers/${mergerId2}/cancel`, {});
  check('提案した側の教主が取り消せる', r.status === 200 && r.data.merger.status === 'cancelled');
  // 再提案して承認 → 全員が存続側へ移る
  r = await T.call('POST', '/api/mergers', { targetReligionId: absorbedRelId });
  const mergerId3 = r.data.merger.id;
  r = await V.call('POST', `/api/mergers/${mergerId3}/accept`, {});
  check('相手教主が合併を承認', r.status === 200 && r.data.merger.status === 'accepted' &&
    r.data.religion.memberCount === 4);
  r = await V.call('GET', '/api/state');
  check('消える側の教主は存続側の幹部になる',
    r.data.me.religionName === '存続教' && r.data.me.role === 'executive');
  check('合併では強制改宗の拘束が付かない', !r.data.me.forcedConversion);
  r = await W.call('GET', '/api/state');
  check('消える側の信者は一般信者から始まる',
    r.data.me.religionName === '存続教' && r.data.me.role === 'member' && !r.data.me.forcedConversion);
  r = await T.call('GET', '/api/state');
  check('存続側の役職はそのまま（武将のまま）',
    r.data.religions.find(x => x.id === survivorRelId).members
      .find(m => m.username === 'ウキ').role === 'general');
  check('合併で消えた宗教は一覧にない', !r.data.religions.some(x => x.name === '合流教'));
  check('合併が勧誘チャンネルにアナウンスされた',
    r.data.recruitMessages.some(m => m.system && m.text.includes('【合併】')));
  r = await X.call('GET', '/api/state');
  check('消えた宗教への入信申請は破棄された', r.data.myApplications.length === 0);

  // ===== 全体チャット分割（勧誘 / 雑談） =====
  r = await T.call('POST', '/api/messages', { channel: 'recruit', text: '存続教、信者募集中です' });
  check('勧誘チャンネルに送信できる', r.status === 201 && r.data.message.channel === 'recruit');
  r = await T.call('POST', '/api/messages', { channel: 'chat', text: '今日はいい天気ですね' });
  check('雑談チャンネルに送信できる', r.status === 201 && r.data.message.channel === 'chat');
  r = await T.call('POST', '/api/messages', { channel: 'global', text: '旧名でも送れます' });
  check('旧名globalは勧誘チャンネル扱い', r.status === 201 && r.data.message.channel === 'recruit');
  r = await Y.call('GET', '/api/state');
  check('勧誘の発言は勧誘チャンネルにだけある',
    r.data.recruitMessages.some(m => m.text.includes('信者募集中')) &&
    !r.data.chatMessages.some(m => m.text.includes('信者募集中')));
  check('雑談の発言は雑談チャンネルにだけある',
    r.data.chatMessages.some(m => m.text.includes('いい天気')) &&
    !r.data.recruitMessages.some(m => m.text.includes('いい天気')));
  check('戦況などのシステム通知は勧誘チャンネルに出る',
    r.data.recruitMessages.some(m => m.system && m.text.includes('宣戦布告')) &&
    !r.data.chatMessages.some(m => m.system));
  check('globalMessagesは勧誘チャンネルの互換表示',
    r.data.globalMessages.length === r.data.recruitMessages.length);
  // シーズン情報が状態に含まれる（本サーバーは期間30日）
  check('シーズン情報（残り時間・順位）が状態に含まれ、即統一の項目はない',
    r.data.season.number === 1 && r.data.season.remainingMs > 0 &&
    r.data.season.rankings.length === r.data.religions.length &&
    r.data.season.majorityThreshold === undefined &&
    r.data.season.unificationEnabled === undefined &&
    r.data.season.leader.neededForUnification === undefined &&
    Array.isArray(r.data.hallOfFame));

  // SSE接続確認
  const ac = new AbortController();
  const sse = await fetch(BASE + '/api/events', { headers: { Cookie: A.cookie }, signal: ac.signal });
  check('SSE接続', sse.status === 200 && (sse.headers.get('content-type') || '').includes('text/event-stream'));
  const reader = sse.body.getReader();
  const first = await reader.read();
  check('SSE初期データ受信', new TextDecoder().decode(first.value).includes('connected'));
  ac.abort();

  // 永続化: データファイルにハッシュ保存・平文なし
  await sleep(200);
  const raw = fs.readFileSync(dataFile, 'utf8');
  check('パスワード平文が保存されていない', !raw.includes('password1'));
  check('scryptハッシュが保存されている', raw.includes('"hash"'));
  check('アイコンがdata URLで保存されている', raw.includes('data:image/png;base64,'));
  check('宗教バナーがdata URLで保存されている', raw.includes('"banner": "data:image/png;base64,'));
  check('役職が保存されている', raw.includes('"role": "executive"') && raw.includes('"role": "general"'));
  check('合併提案が保存されている', raw.includes('"mergers"') && raw.includes('"status": "accepted"'));
  check('シーズンと殿堂入りが保存されている', raw.includes('"season"') && raw.includes('"hallOfFame"'));

  // ===== シーズン制（別サーバー: 期間5秒） =====
  const seasonDataFile = path.join(os.tmpdir(), `religion-season-test-${Date.now()}.json`);
  const seasonServer = spawn('node', ['server.js'], {
    cwd: new URL('.', import.meta.url).pathname,
    env: { ...process.env, PORT: '3200', DATA_FILE: seasonDataFile,
           SEASON_MS: '5000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await sleep(600);
    const SB = 'http://localhost:3200';
    const SA = client(SB), SBb = client(SB), SC = client(SB);
    await SA.call('POST', '/api/register', { username: 'シーズンA', password: 'password1' });
    const sbId = (await SBb.call('POST', '/api/register', { username: 'シーズンB', password: 'password2' })).data.user.id;
    await SC.call('POST', '/api/register', { username: 'シーズンC', password: 'password3' });
    r = await SA.call('GET', '/api/state');
    check('シーズン1が始まっている（残り時間）',
      r.data.season.number === 1 && r.data.season.remainingMs > 0 &&
      r.data.season.majorityThreshold === undefined);
    r = await SA.call('POST', '/api/religions', { name: '統一教', doctrine: '統一する。' });
    check('シーズン用宗教作成', r.status === 201);
    r = await SA.call('GET', '/api/state');
    check('1位が表示される',
      r.data.season.leader.name === '統一教' &&
      Math.abs(r.data.season.leader.share - 1 / 3) < 0.01);
    // Bを招待して入信 → 2/3で過半数だが、即統一はなくシーズンは続く
    await SA.call('POST', '/api/invites', { toUserId: sbId });
    r = await SBb.call('GET', '/api/state');
    await SBb.call('POST', `/api/invites/${r.data.invites[0].id}/accept`, {});
    r = await SA.call('GET', '/api/state');
    check('過半数を集めても即終了せずシーズン1のまま',
      r.data.season.number === 1 && r.data.hallOfFame.length === 0 &&
      r.data.me.religionName === '統一教' && r.data.season.leader.memberCount === 2);
    // 期間終了: 信者最多の統一教（2/3）が優勝して殿堂入り
    await sleep(r.data.season.remainingMs + 600);
    r = await SA.call('GET', '/api/state');
    check('期間終了で次シーズン開始', r.data.season.number === 2);
    check('期間終了時に信者最多の宗教が優勝して殿堂入り',
      r.data.hallOfFame.length === 1 && r.data.hallOfFame[0].winnerName === '統一教' &&
      r.data.hallOfFame[0].reason === 'time' && r.data.hallOfFame[0].memberCount === 2);
    check('シーズン終了で全員無所属・宗教消滅',
      r.data.me.religionName === null && r.data.religions.length === 0);
    check('期間終了が勧誘チャンネルにアナウンスされた',
      r.data.recruitMessages.some(m => m.system && m.text.includes('期間終了')));
    // 次の期間終了: 2宗教が1人ずつで期間切れ → 同数なら先に興した方が優勝
    await SA.call('POST', '/api/religions', { name: '先行教', doctrine: '先に興す。' });
    await SBb.call('POST', '/api/religions', { name: '後発教', doctrine: '後から興す。' });
    r = await SA.call('GET', '/api/state');
    check('期間終了前はシーズン2のまま・順位が信者数順',
      r.data.season.number === 2 && r.data.season.rankings.length === 2);
    await sleep(r.data.season.remainingMs + 600);
    r = await SA.call('GET', '/api/state');
    check('期間終了で次シーズン開始', r.data.season.number === 3);
    check('期間終了時は信者最多（同数は先行）が優勝して殿堂入り',
      r.data.hallOfFame.length === 2 && r.data.hallOfFame[0].winnerName === '先行教' &&
      r.data.hallOfFame[0].reason === 'time' && r.data.hallOfFame[0].season === 2);
    check('期間終了でも全員無所属に戻る',
      r.data.me.religionName === null && r.data.religions.length === 0);
    check('期間終了が勧誘チャンネルにアナウンスされた',
      r.data.recruitMessages.some(m => m.system && m.text.includes('期間終了')));
  } finally {
    seasonServer.kill();
    fs.rmSync(seasonDataFile, { force: true });
  }

  // ===== 聖地育成・教理の深化（別サーバー） =====
  const holyDataFile = path.join(os.tmpdir(), `religion-holy-test-${Date.now()}.json`);
  const holyServer = spawn('node', ['server.js'], {
    cwd: new URL('.', import.meta.url).pathname,
    env: { ...process.env, PORT: '3201', DATA_FILE: holyDataFile,
           DOCTRINE_CHAPTER_MEMBER_STEP: '2', DOCTRINE_CHAPTER_AGE_MS: '3600000',
           WAR_PREP_MS: '300', WAR_VOTE_MS: '10000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await sleep(600);
    const HB = 'http://localhost:3201';
    const H1 = client(HB), H2 = client(HB), H3 = client(HB), H4 = client(HB), H5 = client(HB);
    await H1.call('POST', '/api/register', { username: '聖地教主', password: 'password1' });
    const h2Id = (await H2.call('POST', '/api/register', { username: '聖地信者一', password: 'password2' })).data.user.id;
    const h3Id = (await H3.call('POST', '/api/register', { username: '聖地信者二', password: 'password3' })).data.user.id;
    await H4.call('POST', '/api/register', { username: '対抗教主', password: 'password4' });
    await H5.call('POST', '/api/register', { username: '合流教主', password: 'password5' });
    const holyJoin = async (from, to, toId) => {
      await from.call('POST', '/api/invites', { toUserId: toId });
      const st = (await to.call('GET', '/api/state')).data;
      await to.call('POST', `/api/invites/${st.invites[0].id}/accept`, {});
    };
    r = await H1.call('POST', '/api/religions', { name: '聖地教', doctrine: '聖地を育てる。' });
    const holyRelId = r.data.religion.id;
    check('宗教作成時は聖地Lv1・ポイント0・施設3種',
      r.status === 201 && r.data.religion.holySite.level === 1 &&
      r.data.religion.holySite.points === 0 && r.data.religion.holySite.facilities.length === 3);
    check('信者1人では教理の章はまだ追加できない',
      r.data.religion.doctrineChapters.length === 0 &&
      r.data.religion.doctrineChapterInfo.canAdd === false &&
      r.data.religion.doctrineChapterInfo.maxAdditional === 0);
    r = await H1.call('POST', '/api/religions/holy-site/upgrade', { facility: 'shrine' });
    check('ポイント不足では施設強化不可(400)', r.status === 400);
    await holyJoin(H1, H2, h2Id);
    r = await H1.call('GET', '/api/state');
    check('入信で聖地ポイント+5',
      r.data.religions.find(x => x.id === holyRelId).holySite.points === 5);
    check('信者2人で教理の章が1つ追加可能になる',
      r.data.religions.find(x => x.id === holyRelId).doctrineChapterInfo.canAdd === true);
    await holyJoin(H1, H3, h3Id);
    r = await H1.call('GET', '/api/state');
    check('入信2人で聖地ポイント10',
      r.data.religions.find(x => x.id === holyRelId).holySite.points === 10);
    r = await H2.call('POST', '/api/religions/holy-site/upgrade', { facility: 'shrine' });
    check('教主以外は施設強化不可(403)', r.status === 403);
    r = await H2.call('POST', '/api/religions/doctrine/chapters', { title: '勝手な章', text: '書けない。' });
    check('教主以外は教理の章追加不可(403)', r.status === 403);
    r = await H1.call('POST', '/api/religions/holy-site/upgrade', { facility: 'castle' });
    check('存在しない施設は400', r.status === 400);
    r = await H1.call('POST', '/api/religions/holy-site/upgrade', { facility: 'shrine' });
    check('教主が本殿をLv2に強化（10ポイント消費・本山耐久+10）',
      r.status === 200 && r.data.religion.holySite.points === 0 &&
      r.data.religion.holySite.level === 2 && r.data.religion.holySite.bonuses.hp === 10 &&
      r.data.religion.holySite.facilities.find(f => f.key === 'shrine').level === 1);
    r = await H1.call('POST', '/api/religions/doctrine/chapters',
      { title: '聖地の始まり', text: '我々は聖地を育て始めた。' });
    check('教主が教理に第二章を書き足せる',
      r.status === 201 && r.data.chapter.number === 2 &&
      r.data.religion.doctrineChapters.length === 1 &&
      r.data.religion.doctrineChapters[0].title === '聖地の始まり');
    r = await H1.call('POST', '/api/religions/doctrine/chapters', { title: '早すぎる章', text: 'まだ書けない。' });
    check('上限を超えた章追加は403（条件つき）', r.status === 403 && r.data.error.includes('信者'));
    r = await H2.call('GET', '/api/state');
    check('聖地と教理の章が他の信者からも見える',
      r.data.religions.find(x => x.id === holyRelId).holySite.level === 2 &&
      r.data.religions.find(x => x.id === holyRelId).doctrineChapters[0].text.includes('育て始めた'));
    // 合併でポイント+20
    r = await H5.call('POST', '/api/religions', { name: '合流聖地教', doctrine: '合流する。' });
    const holyAbsorbedId = r.data.religion.id;
    r = await H1.call('POST', '/api/mergers', { targetReligionId: holyAbsorbedId });
    const holyMergerId = r.data.merger.id;
    r = await H5.call('POST', `/api/mergers/${holyMergerId}/accept`, {});
    check('合併成立で信者4人', r.status === 200 && r.data.religion.memberCount === 4);
    r = await H1.call('GET', '/api/state');
    check('合併で聖地ポイント+20',
      r.data.religions.find(x => x.id === holyRelId).holySite.points === 20);
    // 戦争: 本殿ボーナスが本山耐久に乗り、勝利でポイント+30
    r = await H4.call('POST', '/api/religions', { name: '対抗聖地教', doctrine: '対抗する。' });
    const holyRivalId = r.data.religion.id;
    r = await H1.call('POST', '/api/wars', { targetReligionId: holyRivalId });
    const holyWarId = r.data.war.id;
    await sleep(600);
    r = await H1.call('GET', '/api/state');
    war = r.data.wars.find(w => w.id === holyWarId);
    check('本殿ボーナスで本山耐久が+10される（230対100）',
      war.status === 'active' && war.attackerHp === 230 && war.defenderHp === 100);
    for (let round = 0; round < 2; round++) {
      for (const c of [H1, H2, H3, H5])
        await c.call('POST', `/api/wars/${holyWarId}/vote`, { action: 'attack' });
      await H4.call('POST', `/api/wars/${holyWarId}/vote`, { action: 'attack' });
    }
    r = await H1.call('GET', '/api/state');
    war = r.data.wars.find(w => w.id === holyWarId);
    check('聖地戦争に勝利し敗北側全員が強制改宗',
      war.status === 'finished' && war.winnerId === holyRelId &&
      r.data.religions.find(x => x.id === holyRelId).memberCount === 5);
    check('戦争勝利で聖地ポイント+30（合併分と合わせて50）',
      r.data.religions.find(x => x.id === holyRelId).holySite.points === 50);
    r = await H1.call('POST', '/api/religions/holy-site/upgrade', { facility: 'wall' });
    check('城壁を強化（防御の軽減+5）',
      r.status === 200 && r.data.religion.holySite.bonuses.defend === 5 &&
      r.data.religion.holySite.points === 40);
    r = await H1.call('POST', '/api/religions/holy-site/upgrade', { facility: 'prayer' });
    check('祈祷堂を強化（祈りの回復+5）・聖地Lv4',
      r.status === 200 && r.data.religion.holySite.bonuses.pray === 5 &&
      r.data.religion.holySite.level === 4 && r.data.religion.holySite.points === 30);
    // 信者5人（2人ごとに1章）で第三章まで書ける
    r = await H1.call('POST', '/api/religions/doctrine/chapters',
      { title: '勝利の記録', text: '戦争に勝ち、聖地はさらに育った。' });
    check('信者が増えると次の章（第三章）が書ける',
      r.status === 201 && r.data.chapter.number === 3 &&
      r.data.religion.doctrineChapters.length === 2);
    await sleep(200);
    const holyRaw = fs.readFileSync(holyDataFile, 'utf8');
    check('聖地と教理の章が保存されている',
      holyRaw.includes('"holySite"') && holyRaw.includes('"doctrineChapters"') &&
      holyRaw.includes('勝利の記録'));
  } finally {
    holyServer.kill();
    fs.rmSync(holyDataFile, { force: true });
  }
} finally {
  server.kill();
  fs.rmSync(dataFile, { force: true });
}

// ---------- 加入をかけた勝負（別サーバー） ----------
{
  // エンジン単体チェック
  const G = await import('./games.js');
  const rank = d => { const h = G.chinchiroEvaluate(d); return h.rank * 10 + h.value; };
  check('チンチロ役の強さ: ピンゾロ>ゾロ目>シゴロ>目>目なし>ヒフミ',
    rank([1,1,1]) > rank([6,6,6]) && rank([6,6,6]) > rank([2,2,2]) &&
    rank([2,2,2]) > rank([4,5,6]) && rank([4,5,6]) > rank([3,3,6]) &&
    rank([3,3,6]) > rank([3,3,1]) && rank([3,3,1]) > rank([1,3,5]) &&
    rank([1,3,5]) > rank([1,2,3]));
  check('オークション価値計算（イベント適用）',
    G.auctionItemValue('ruby', 'boom') === 15 && G.auctionItemValue('crown', 'boom') === 20 &&
    G.auctionItemValue('coins', 'slump') === 2 && G.auctionItemValue('crown', 'royal') === 20 &&
    G.auctionItemValue('chest', 'royal') === null);
  { // 同額入札・連続落札ボーナス・最終ターン2倍
    let a = G.auctionNew(G.makeRng(3));
    a.deck = ['coins','coins','coins','ruby','ruby','crown','crown','chest'];
    a.event = 'normal';
    let r1 = G.auctionBid(a, 0, 3); a = r1.state;
    check('入札は両者確定まで解決しない', a.phase === 'bidding' && a.coins[0] === 30);
    a = G.auctionBid(a, 1, 3).state;
    check('同額入札は両者落札なし・コイン消費なし',
      a.lastResult.winner === null && a.coins[0] === 30 && a.coins[1] === 30);
    a = G.auctionNext(a, G.makeRng(3)).state; a.event = 'normal';
    a = G.auctionBid(a, 0, 2).state; a = G.auctionBid(a, 1, 1).state;
    check('落札者は支払って価値を受け取る（金貨5を2で落札）', a.coins[0] === 33 && a.coins[1] === 30);
    a = G.auctionNext(a, G.makeRng(3)).state; a.event = 'normal';
    a = G.auctionBid(a, 0, 2).state; a = G.auctionBid(a, 1, 1).state;
    check('連続落札ボーナス+3', a.lastResult.bonus === 3 && a.coins[0] === 39);
    a.turn = 8; a.phase = 'bidding'; a.bids = [null, null]; a.event = 'normal'; a.lastWinner = 1;
    a = G.auctionBid(a, 0, 1).state; a = G.auctionBid(a, 1, 0).state;
    check('最終ターンは宝箱も2倍（0/10/20/40のいずれか）',
      [0, 10, 20, 40].includes(a.lastResult.gained));
  }
  { // 将棋: 初期合法手30、二歩、打ち歩詰め禁止、持ち駒で詰み
    const s0 = G.shogiNew();
    check('将棋の初期合法手は30手', G.shogiLegalMoves(s0).length === 30);
    const empty = () => ({ board: Array(81).fill(null),
      hands: { 1: { HI:0,KA:0,KI:0,GI:0,KE:0,KY:0,FU:0 },
               2: { HI:0,KA:0,KI:0,GI:0,KE:0,KY:0,FU:0 } },
      turn: 1, moveCount: 0, lastMove: null, log: [], history: [] });
    const nifu = empty();
    nifu.board[8 * 9 + 4] = { t: 'OU', o: 1, p: false };
    nifu.board[0 * 9 + 4] = { t: 'OU', o: 2, p: false };
    nifu.board[6 * 9 + 4] = { t: 'FU', o: 1, p: false };
    nifu.hands[1].FU = 1;
    check('二歩になる歩打ちは合法手に含まれない',
      !G.shogiLegalMoves(nifu).some(m => !m.from && m.piece === 'FU' && m.to[1] === 4) &&
      G.shogiLegalMoves(nifu).some(m => !m.from && m.piece === 'FU' && m.to[1] === 3));
    const mate = empty();
    mate.board[0] = { t: 'OU', o: 2, p: false };          // 後手玉 9一
    mate.board[2 * 9 + 1] = { t: 'KI', o: 1, p: false };  // 先手金 8三
    mate.board[8 * 9 + 1] = { t: 'KY', o: 1, p: false };  // 先手香 8九
    mate.board[2 * 9 + 0] = { t: 'KE', o: 1, p: false };  // 先手桂 9三（8一を利かせる）
    mate.board[8 * 9 + 4] = { t: 'OU', o: 1, p: false };
    mate.hands[1].FU = 1; mate.hands[1].KI = 1;
    const mateMoves = G.shogiLegalMoves(mate);
    check('打ち歩詰めになる歩打ちは禁止',
      !mateMoves.some(m => !m.from && m.piece === 'FU' && m.to[0] === 1 && m.to[1] === 0));
    check('同じ場所への金打ちは合法', mateMoves.some(m => !m.from && m.piece === 'KI' && m.to[0] === 1 && m.to[1] === 0));
    const mated = G.shogiMove(mate, 0, { from: null, to: [1, 0], piece: 'KI', promote: false });
    check('金打ちで詰み・先手の勝ち', mated.finished && mated.winner === 0);
  }

  const duelPort = 3201;
  const duelBase = `http://localhost:${duelPort}`;
  const duelDataFile = path.join(os.tmpdir(), `religion-duel-test-${Date.now()}.json`);
  const duelServer = spawn('node', ['server.js'], {
    cwd: new URL('.', import.meta.url).pathname,
    env: { ...process.env, PORT: String(duelPort), DATA_FILE: duelDataFile,
           DUEL_SEED: '12345', WAR_PREP_MS: '200', WAR_VOTE_MS: '2000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const mkUser = async name => {
    const c = client(duelBase);
    const r = await c.call('POST', '/api/register', { username: name, password: 'password1' });
    return { c, id: r.data.user.id };
  };
  const getDuel = async (u, duelId) => {
    const r = await u.c.call('GET', '/api/state');
    return r.data.duels.find(d => d.id === duelId);
  };
  try {
    await sleep(600);
    // --- 提案の権限・拒否・取消 ---
    const P = await mkUser('提案教主'), Q = await mkUser('相手太郎'), S = await mkUser('一般信者');
    let r = await P.c.call('POST', '/api/religions', { name: '勝負教', doctrine: '勝負で決める。' });
    const duelRelId = r.data.religion.id;
    await S.c.call('POST', '/api/applications', { religionId: duelRelId });
    r = await P.c.call('GET', '/api/state');
    await P.c.call('POST', `/api/applications/${r.data.applications[0].id}/approve`, {});
    r = await Q.c.call('POST', '/api/duels', { toUserId: P.id, game: 'othello' });
    check('無所属は勝負を提案できない(400)', r.status === 400);
    r = await S.c.call('GET', '/api/state');
    check('一般信者も勝負提案権限がある', r.data.me.permissions.canProposeDuel === true);
    r = await S.c.call('POST', '/api/duels', { toUserId: Q.id, game: 'othello' });
    check('一般信者も勝負を提案できる', r.status === 201 && r.data.duel.status === 'pending');
    const memberDuelId = r.data.duel.id;
    r = await S.c.call('POST', `/api/duels/${memberDuelId}/cancel`, {});
    check('一般信者の提案も取り消せる', r.status === 200 && r.data.duel.status === 'cancelled');
    r = await P.c.call('POST', '/api/duels', { toUserId: Q.id, game: 'janken' });
    check('存在しない勝負は400', r.status === 400);
    r = await P.c.call('POST', '/api/duels', { toUserId: Q.id, game: 'othello' });
    check('教主がオセロ勝負を提案', r.status === 201 && r.data.duel.status === 'pending');
    const othelloId = r.data.duel.id;
    r = await P.c.call('POST', '/api/duels', { toUserId: Q.id, game: 'shogi' });
    check('同じ相手への重複提案は409', r.status === 409);
    r = await Q.c.call('GET', '/api/state');
    check('相手に提案とDMが届く', r.data.duels.some(d => d.id === othelloId && d.status === 'pending') &&
      r.data.dmMessages.some(m => m.text.includes('加入をかけた勝負の提案')));
    r = await P.c.call('POST', `/api/duels/${othelloId}/accept`, {});
    check('提案側は自分で受けられない(403)', r.status === 403);
    r = await Q.c.call('POST', `/api/duels/${othelloId}/decline`, {});
    check('相手が断れる', r.status === 200 && r.data.duel.status === 'declined');
    r = await P.c.call('POST', '/api/duels', { toUserId: Q.id, game: 'othello' });
    const othello2Id = r.data.duel.id;
    r = await P.c.call('POST', `/api/duels/${othello2Id}/cancel`, {});
    check('提案側が取り消せる', r.status === 200 && r.data.duel.status === 'cancelled');

    // --- オセロを通しで対戦 ---
    r = await P.c.call('POST', '/api/duels', { toUserId: Q.id, game: 'othello' });
    const othello3Id = r.data.duel.id;
    r = await Q.c.call('POST', `/api/duels/${othello3Id}/accept`, {});
    check('オセロ開始（黒=提案側が先手）', r.status === 200 && r.data.duel.status === 'active' &&
      r.data.duel.state.counts.black === 2 && r.data.duel.state.counts.white === 2);
    r = await Q.c.call('POST', `/api/duels/${othello3Id}/move`, { cell: 19 });
    check('相手の番でないと置けない(400)', r.status === 400);
    r = await P.c.call('POST', `/api/duels/${othello3Id}/move`, { cell: 0 });
    check('挟めない場所には置けない(400)', r.status === 400);
    let duel = await getDuel(P, othello3Id);
    for (let i = 0; i < 80 && duel.status === 'active'; i++) {
      const turnUser = duel.state.turn === 1 ? P : Q;
      const view = await getDuel(turnUser, othello3Id);
      const cell = view.state.legalMoves[0];
      await turnUser.c.call('POST', `/api/duels/${othello3Id}/move`, { cell });
      duel = await getDuel(P, othello3Id);
    }
    check('オセロが終局する', duel.status === 'finished' && !!duel.resultNote);
    r = await Q.c.call('GET', '/api/state');
    check('オセロ決着と加入の整合（提案側勝利なら加入・拘束なし、それ以外は加入なし）',
      duel.winnerId === P.id
        ? (duel.joined && r.data.me.religionName === '勝負教' && !r.data.me.forcedConversion)
        : (!duel.joined && r.data.me.religionName !== '勝負教'));

    // --- チンチロを通しで対戦 ---
    const P2 = await mkUser('チンチロ教主'), Q2 = await mkUser('チンチロ相手');
    await P2.c.call('POST', '/api/religions', { name: '賽子教', doctrine: '出目に任せる。' });
    r = await P2.c.call('POST', '/api/duels', { toUserId: Q2.id, game: 'chinchiro' });
    const chinchiroId = r.data.duel.id;
    await Q2.c.call('POST', `/api/duels/${chinchiroId}/accept`, {});
    duel = await getDuel(P2, chinchiroId);
    for (let i = 0; i < 10 && duel.status === 'active'; i++) {
      const turnUser = duel.state.turn === 0 ? P2 : Q2;
      await turnUser.c.call('POST', `/api/duels/${chinchiroId}/move`, {});
      duel = await getDuel(P2, chinchiroId);
    }
    check('チンチロが決着する', duel.status === 'finished' && duel.state.hands.every(Boolean));
    r = await Q2.c.call('GET', '/api/state');
    check('チンチロ決着と加入の整合',
      duel.winnerId === P2.id
        ? (duel.joined && r.data.me.religionName === '賽子教' && !r.data.me.forcedConversion)
        : (!duel.joined && r.data.me.religionName !== '賽子教'));

    // --- 将棋（数手進めて相手が投了→加入、拘束なしで脱退もできる） ---
    const P3 = await mkUser('将棋教主'), Q3 = await mkUser('将棋相手');
    await P3.c.call('POST', '/api/religions', { name: '盤上教', doctrine: '一手に魂を込める。' });
    r = await P3.c.call('POST', '/api/duels', { toUserId: Q3.id, game: 'shogi' });
    const shogiId = r.data.duel.id;
    await Q3.c.call('POST', `/api/duels/${shogiId}/accept`, {});
    duel = await getDuel(P3, shogiId);
    check('将棋開始（合法手30手が提案側に見える）',
      duel.status === 'active' && duel.state.legalMoves.length === 30);
    r = await P3.c.call('POST', `/api/duels/${shogiId}/move`, { from: [6, 2], to: [4, 2] });
    check('歩の2マス移動は指せない(400)', r.status === 400);
    r = await P3.c.call('POST', `/api/duels/${shogiId}/move`, { from: [6, 2], to: [5, 2] });
    check('▲7六歩が指せる', r.status === 200 && r.data.duel.state.moveCount === 1);
    r = await Q3.c.call('POST', `/api/duels/${shogiId}/move`, { from: [2, 6], to: [3, 6] });
    check('△3四歩が指せる', r.status === 200 && r.data.duel.state.moveCount === 2);
    r = await Q3.c.call('POST', `/api/duels/${shogiId}/move`, { resign: true });
    check('投了で提案側の勝ち・相手が加入（拘束なし）',
      r.status === 200 && r.data.duel.status === 'finished' && r.data.duel.winnerId === P3.id && r.data.duel.joined);
    r = await Q3.c.call('GET', '/api/state');
    check('加入した人は拘束されていない', r.data.me.religionName === '盤上教' && !r.data.me.forcedConversion);
    r = await Q3.c.call('POST', '/api/religions/leave', {});
    check('勝負で加入した人は脱退できる', r.status === 200);

    // --- GOLD RUSH AUCTION を8ターン通しで（提案側が毎ターン1対0で落札） ---
    const P4 = await mkUser('競売教主'), Q4 = await mkUser('競売相手');
    await P4.c.call('POST', '/api/religions', { name: '黄金教', doctrine: '価値を見極める。' });
    r = await P4.c.call('POST', '/api/duels', { toUserId: Q4.id, game: 'auction' });
    const auctionId = r.data.duel.id;
    await Q4.c.call('POST', `/api/duels/${auctionId}/accept`, {});
    duel = await getDuel(P4, auctionId);
    check('オークション開始（30コイン・第1ターン・商品とイベント公開）',
      duel.status === 'active' && duel.state.coins[0] === 30 && duel.state.coins[1] === 30 &&
      duel.state.turn === 1 && !!duel.state.item.label && !!duel.state.eventInfo.label &&
      duel.state.deck === undefined);
    r = await Q4.c.call('POST', `/api/duels/${auctionId}/move`, { bid: 999 });
    check('所持コインを超える入札は400', r.status === 400);
    r = await P4.c.call('POST', `/api/duels/${auctionId}/move`, { bid: 1 });
    check('入札確定（相手待ち）', r.status === 200 && r.data.duel.state.bidSubmitted[0] === true);
    duel = await getDuel(Q4, auctionId);
    check('秘密入札: 相手の入札額は見えない',
      duel.state.bids[0] === null && duel.state.bidSubmitted[0] === true && duel.state.myBid === null);
    r = await P4.c.call('POST', `/api/duels/${auctionId}/move`, { bid: 2 });
    check('確定した入札は変更できない(400)', r.status === 400);
    for (let turn = 1; turn <= 8; turn++) {
      duel = await getDuel(P4, auctionId);
      if (duel.state.phase === 'bidding' && duel.state.myBid === null)
        await P4.c.call('POST', `/api/duels/${auctionId}/move`, { bid: 1 });
      await Q4.c.call('POST', `/api/duels/${auctionId}/move`, { bid: 0 });
      duel = await getDuel(P4, auctionId);
      check(`第${turn}ターン結果（提案側落札）`,
        duel.state.phase === 'result' && duel.state.lastResult.winner === 0 &&
        (turn === 1 || duel.state.lastResult.bonus === 3));
      await P4.c.call('POST', `/api/duels/${auctionId}/move`, { next: true });
    }
    duel = await getDuel(P4, auctionId);
    check('オークション決着（最終コインが多い提案側の勝ち）',
      duel.status === 'finished' && duel.winnerId === P4.id &&
      duel.state.coins[0] > duel.state.coins[1] && duel.state.history.length === 8);
    r = await Q4.c.call('GET', '/api/state');
    check('オークションに負けた相手が加入（拘束なし）',
      duel.joined && r.data.me.religionName === '黄金教' && !r.data.me.forcedConversion);

    // --- 相手が勝ったら加入なし（提案側が投了） ---
    const P5 = await mkUser('敗北教主'), Q5 = await mkUser('勝利相手');
    await P5.c.call('POST', '/api/religions', { name: '敗北教', doctrine: '負けても学ぶ。' });
    r = await P5.c.call('POST', '/api/duels', { toUserId: Q5.id, game: 'chinchiro' });
    const loseId = r.data.duel.id;
    await Q5.c.call('POST', `/api/duels/${loseId}/accept`, {});
    r = await P5.c.call('POST', `/api/duels/${loseId}/move`, { resign: true });
    check('提案側が投了したら相手の勝ち・加入なし',
      r.status === 200 && r.data.duel.winnerId === Q5.id && !r.data.duel.joined);
    r = await Q5.c.call('GET', '/api/state');
    check('勝った相手は無所属のまま', r.data.me.religionName === null);

    // --- 強制改宗の拘束中の人には提案できない ---
    const W1 = await mkUser('戦争教主'), W2 = await mkUser('戦争信者'), W3 = await mkUser('敗戦教主');
    r = await W1.c.call('POST', '/api/religions', { name: '勝者教', doctrine: '勝つ。' });
    const winnerRelId = r.data.religion.id;
    await W2.c.call('POST', '/api/applications', { religionId: winnerRelId });
    r = await W1.c.call('GET', '/api/state');
    await W1.c.call('POST', `/api/applications/${r.data.applications[0].id}/approve`, {});
    r = await W3.c.call('POST', '/api/religions', { name: '敗者教', doctrine: '守る。' });
    const loserRelId = r.data.religion.id;
    r = await W1.c.call('POST', '/api/wars', { targetReligionId: loserRelId });
    const duelWarId = r.data.war.id;
    await sleep(400);
    for (let round = 0; round < 4; round++) {
      await W1.c.call('POST', `/api/wars/${duelWarId}/vote`, { action: 'attack' });
      await W2.c.call('POST', `/api/wars/${duelWarId}/vote`, { action: 'attack' });
      await W3.c.call('POST', `/api/wars/${duelWarId}/vote`, { action: 'attack' });
    }
    r = await W3.c.call('GET', '/api/state');
    check('戦争に負けて強制改宗・拘束中', !!r.data.me.forcedConversion);
    const P6 = await mkUser('勧誘教主');
    await P6.c.call('POST', '/api/religions', { name: '勧誘教', doctrine: '誘う。' });
    r = await P6.c.call('POST', '/api/duels', { toUserId: W3.id, game: 'othello' });
    check('拘束中の人には勝負を提案できない(403)', r.status === 403);

    await sleep(200);
    const duelRaw = fs.readFileSync(duelDataFile, 'utf8');
    check('勝負が保存されている', duelRaw.includes('"duels"') && duelRaw.includes('"auction"'));
  } finally {
    duelServer.kill();
    fs.rmSync(duelDataFile, { force: true });
  }
}

console.log(failures === 0 ? '\n全テストPASS' : `\n${failures}件FAIL`);
process.exit(failures ? 1 : 0);
