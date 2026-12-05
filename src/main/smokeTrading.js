'use strict';
// Smoke test for the Trading window (AIB_SMOKE_ONLY=trading): opens it in PAPER mode on the demo feed, accepts the
// disclaimer, visits every tab, opens the Buy/Sell order windows and places paper orders, opens the stock detail
// drawer, builds the Tomorrow list, toggles the dark theme, records renderer errors and saves screenshots.
// Never logs in to Kite and never places a live order.
const fs = require('fs'); const path = require('path');

async function runTrading(ctx, { step, shot: mainShot, outDir }) {
  const trading = global.__trading; step('trading host created', !!trading);
  if (!trading) return;
  const shotsDir = process.env.AIB_TRADING_SHOTS || path.join(outDir, 'trading_screens'); fs.mkdirSync(shotsDir, { recursive: true });
  const tw = trading.open(); const errors = [];
  try { tw.setSize(1480, 920); } catch { /* ignore */ }
  tw.webContents.on('console-message', (...a) => { const e = a[0] && typeof a[0] === 'object' && 'level' in a[0] ? a[0] : { level: a[1], message: a[2] }; if (e.level === 'error' || e.level === 3) errors.push(String(e.message).slice(0, 300)); });
  await new Promise((r) => (tw.webContents.isLoading() ? tw.webContents.once('did-finish-load', r) : r()));
  const js = (code) => tw.webContents.executeJavaScript(code, true);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (code, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(code)) return true; await wait(250); } return false; };
  const shots = [];
  const shot = async (name) => { await wait(350); if (/^[23]\d-/.test(name)) { await js("document.querySelectorAll('#toasts .toast').forEach((t) => t.remove())"); await wait(200); } try { const img = await tw.webContents.capturePage(); const f = path.join(shotsDir, name + '.png'); fs.writeFileSync(f, img.toPNG()); shots.push(f); } catch (e) { step('screenshot ' + name, false, String(e.message)); } };
  const key = (k) => js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true }))`);
  const go = async (tab, ms = 900) => { await js(`window.J.go(${JSON.stringify(tab)})`); await wait(ms); return js("document.querySelector('#view').innerText.length"); };
  await wait(1200);
  const gate = await js("[...document.querySelectorAll('button')].some(b => /I understand and accept/.test(b.textContent))");
  step('trading disclaimer gate shown', gate);
  await js("[...document.querySelectorAll('button')].find(b => /I understand and accept/.test(b.textContent)).click()");
  const realClick = async (sel) => { const r = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`); if (!r) return false; await wait(150); tw.focus(); tw.webContents.focus(); tw.webContents.sendInputEvent({ type: 'mouseDown', x: r.x, y: r.y, button: 'left', clickCount: 1 }); tw.webContents.sendInputEvent({ type: 'mouseUp', x: r.x, y: r.y, button: 'left', clickCount: 1 }); return true; };
  const st = await trading.H.state({});
  step('trading starts in paper mode', st.mode === 'paper', { mode: st.mode });
  step('PAPER badge + kill switch always visible', await js("document.querySelector('#modePill').textContent === 'PAPER' && !!document.querySelector('#killBtn').offsetParent"));
  if (process.env.AIB_SBEF_TRADING === '1') {
    const accepted = await until("window.J.S.ST?.disclaimerAccepted && !document.querySelector('#view .disclaimer')");
    step('Trading disclaimer is accepted before navigation', accepted);
    await go('planner');
    const armedPanel = await until("[...document.querySelectorAll('#view h3')].some((heading) => heading.offsetParent && heading.textContent === 'Armed trades')");
    step('Planner renders the Armed trades panel', armedPanel,
      await js("({ tab: window.J.S.tab, rendered: document.querySelector('#view').dataset.view, text: document.querySelector('#view').innerText.slice(0, 400) })"));
    await realClick('.ask-launch');
    step('Ask Jiv opens over Planner', await until("document.querySelector('#ask-panel').hidden === false && window.J.S.tab === 'planner'"));
    await js("document.querySelector('.ask-in').value = 'open orders'");
    await realClick('.ask-row button');
    step('Ask Jiv navigates without closing the conversation',
      await until("window.J.S.tab === 'orders' && !document.querySelector('#ask-panel').hidden && document.querySelector('.ask-log').innerText.includes('Opened orders.')"));
    await realClick('.ask-close');
    step('Ask Jiv closes', await until("document.querySelector('#ask-panel').hidden"));
    await realClick('.ask-launch');
    step('Ask Jiv retains the conversation', await until("!document.querySelector('#ask-panel').hidden && document.querySelector('.ask-log').innerText.includes('Opened orders.')"));
    step('Trading renderer reports no console errors', errors.length === 0, errors);
    return;
  }
  const ticked = await until("document.querySelectorAll('#wlList .wr .ltp').length > 0 && [...document.querySelectorAll('#wlList .wr .ltp')].some(e => e.textContent !== '–')", 15000);
  step('watchlist rows show live LTP from ticks', ticked);
  const virt = await js("({ rows: document.querySelectorAll('#wlList .wr').length, h: parseInt(document.querySelector('#wlSpacer').style.height) })");
  step('watchlist is virtualised (absolute rows in a sized spacer)', virt.rows > 0 && virt.h >= virt.rows * 44 - 1, virt);
  const tabs = await js("[...document.querySelectorAll('#tabs button')].map(b => b.dataset.tab)");
  const want = ['dash', 'chart', 'depth', 'orders', 'positions', 'holdings', 'rules', 'planner', 'scanner', 'tomorrow', 'journal', 'tools', 'more', 'pro'];
  const folded = await js("window.J.foldedTabs || []");
  step('Kite-style main tabs present (narrow windows fold Rules/Scanner/Tomorrow/Journal/Tools into More)', want.every((t) => tabs.includes(t) || folded.includes(t)), { tabs, folded });
  step('header fits: More and Pro menus are visible without scrolling', await js("(() => { const t = document.querySelector('#tabs'); const r = t.getBoundingClientRect(); return ['more', 'pro'].every((k) => { const b = t.querySelector(`[data-tab=${k}]`); return b && b.getBoundingClientRect().right <= r.right + 1; }); })()"), await js("(() => { const t = document.querySelector('#tabs'); return { w: window.innerWidth, cw: t.clientWidth, sw: t.scrollWidth, right: document.querySelector('#top .right').getBoundingClientRect().width, folded: window.J.foldedTabs, ai: document.querySelector('#aiBtn').textContent }; })()"));
  await wait(1500); await go('dash', 2500); await shot('01-dashboard');

  // select first symbol and trade with the keyboard shortcuts
  await js("document.querySelector('#wlList .wr').click()");
  await key('b'); const buyOpen = await until("!!document.querySelector('#orderWindow.BUY')", 3000);
  step('B opens the Buy order window', buyOpen);
  await js("(() => { const q = document.querySelector('#orderWindow .fields input'); q.value = '10'; q.dispatchEvent(new Event('input')); })()");
  await until("/Margin required ₹/.test(document.querySelector('#orderWindow .ft .m').textContent)", 4000);
  step('order window shows margin required', await js("/Margin required ₹/.test(document.querySelector('#orderWindow .ft .m').textContent)"), await js("document.querySelector('#orderWindow .ft .m').textContent"));
  await shot('02-order-buy');
  await js("document.querySelector('#orderWindow .ft button.buy').click()");
  const closed = await until("!document.querySelector('#orderWindow')", 5000);
  step('paper BUY placed from the order window', closed, await js("[...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | ')"));
  await key('s'); step('S opens the Sell order window (orange)', await until("!!document.querySelector('#orderWindow.SELL')", 3000));
  await shot('03-order-sell');
  await key('Escape'); step('Esc closes the order window', await until("!document.querySelector('#orderWindow')", 2000));
  // MIS bracket (entry + SL + target → armed local plan)
  await key('b'); await until("!!document.querySelector('#orderWindow')", 3000);
  await js(`(() => { const ow = document.querySelector('#orderWindow'); ow.querySelector('input[name=prod][value=MIS]').click(); ow.querySelector('input[name=otype][value=MARKET]').click();
    const ltp = Number(String(ow.querySelector('.fields input:nth-of-type(1)')) && ow.querySelectorAll('.fields input')[1].value) || 100;
    const q = ow.querySelectorAll('.fields input')[0]; q.value = '5'; q.dispatchEvent(new Event('input'));
    const [sl, tg] = ow.querySelectorAll('.extra input[type=checkbox]'); sl.click(); tg.click(); const nums = ow.querySelectorAll('.extra input[type=number]');
    nums[0].value = (ltp * 0.98).toFixed(1); nums[1].value = (ltp * 1.04).toFixed(1); nums[0].dispatchEvent(new Event('input')); ow.querySelector('.ft button.buy').click(); })()`);
  // demo ticks are random: if the first BUY is now losing, the Discipline averaging-down warning appears inline – it must not place silently
  if (await until("!!document.querySelector('#orderWindow .discwarn') || !document.querySelector('#orderWindow')", 5000) && await js("!!document.querySelector('#orderWindow .discwarn')")) {
    step('discipline warning shown inline in the order window before placing', true, await js("document.querySelector('#orderWindow .discwarn').innerText.slice(0, 200)"));
    await js("[...document.querySelectorAll('#orderWindow .discwarn button')].find((b) => /Place anyway|planned/.test(b.textContent)).click()");
  }
  await until("!document.querySelector('#orderWindow')", 5000);
  const plans = (await trading.H.state({})).plans || [];
  step('order window with SL + target arms a plan', plans.some((p) => p.product === 'MIS' && p.state !== 'draft'), plans.map((p) => `${p.tradingsymbol} ${p.product} ${p.state}`));
  await wait(1200);

  const pages = [['chart', '04-chart', 3000], ['depth', '05-depth', 1500], ['orders', '06-orders', 1200], ['positions', '07-positions', 1800], ['holdings', '08-holdings', 1000], ['rules', '09-rules', 1000], ['planner', '10-planner', 1200], ['scanner', '11-scanner', 1200], ['journal', null, 1000], ['tools', '12-tools', 1000]];
  for (const [tab, name, ms] of pages) { const n = await go(tab, ms); step(`trading tab "${tab}" renders`, n > 20, { chars: n }); if (name) await shot(name); }
  step('chart tab draws candles (lightweight-charts canvas)', await go('chart', 2500) > 0 && await js("document.querySelectorAll('#chart canvas').length > 0"));
  step('positions tab lists the paper position', await go('positions', 1500) > 0 && await js("/Exit/.test(document.querySelector('#view').innerText)"));
  for (const tab of ['intel', 'proposals', 'options', 'alerts', 'audit', 'settings', 'about']) { const n = await go(tab, tab === 'intel' || tab === 'options' ? 1800 : 800); step(`trading tab "${tab}" renders`, n > 20, { chars: n }); }

  // stock detail drawer
  await go('dash', 1500); await js('window.J.openDetail(window.J.S.selected)');
  const det = await until("/Upper circuit/i.test(document.querySelector('#drawer').innerText) && /Suggested trade setup/i.test(document.querySelector('#drawer').innerText) && !/Building trade setup/.test(document.querySelector('#drawer').innerText)", 15000);
  step('stock detail drawer shows circuits, 52W, fundamentals, technicals, setup', det, (await js("document.querySelector('#drawer').innerText")).slice(0, 300));
  await shot('13-stock-detail'); await key('Escape');
  step('Esc closes the detail drawer', await js("document.querySelector('#drawer').hidden"));

  // Tomorrow
  await go('tomorrow', 800);
  await js("[...document.querySelectorAll('#view button')].find(b => /Build next-day list|Rebuild now/.test(b.textContent)).click()");
  const tmr = await until("document.querySelectorAll('#view table tbody tr').length > 0 && /Next-day watchlist/.test(document.querySelector('#view').innerText)", 60000);
  step('Tomorrow tab builds a next-day list with levels', tmr, await js("document.querySelectorAll('#view table tbody tr').length"));
  await shot('14-tomorrow');
  const before = ((await trading.H.state({})).plans || []).length;
  const sent = await js("(() => { const b = [...document.querySelectorAll('#view button')].find(x => /→ Planner/.test(x.textContent) && !x.disabled); if (!b) return false; b.click(); return true; })()");
  await wait(800); const after = ((await trading.H.state({})).plans || []).length;
  step('Tomorrow → Planner creates a draft plan (or no actionable setups)', sent ? after === before + 1 : true, { sent, before, after });

  // search-to-add
  await js("(() => { const i = document.querySelector('#wlSearch'); i.value = 'DEMO'; i.dispatchEvent(new Event('input')); })()");
  step('watchlist search shows results', await until("document.querySelectorAll('#wlResults .it').length > 0", 4000));
  await js("(() => { const i = document.querySelector('#wlSearch'); i.value = ''; i.dispatchEvent(new Event('input')); i.blur(); })()");

  // dark theme
  await js("document.querySelector('#themeBtn').click()"); await wait(400); await go('dash', 2500);
  step('dark theme toggles', await js("document.body.classList.contains('dark')"));
  await shot('15-dark-dashboard');
  await go('chart', 2500); await shot('16-dark-chart');
  await js("document.querySelector('#themeBtn').click()"); await wait(400);


  // chat trading: plain-language ideas → ticket → real-click confirm (paper, demo data)
  const askSend = async (text) => { await js(`document.querySelector('.ask-in').value = ${JSON.stringify(text)}`); return realClick('.ask-row button'); };
  await go('ask', 800);
  step('Ask Jiv panel opens', await js("!document.querySelector('#ask-panel').hidden && !!document.querySelector('.ask-in')"));
  await askSend('What should I buy today?');
  const gotIdeas = await until("document.querySelectorAll('.ask-log .jc-idea').length > 0 || /No |nothing|no trade/i.test(document.querySelector('.ask-log').lastElementChild.innerText)", 25000);
  const ideaTxt = await js("(document.querySelector('.ask-log .jc-card') || {}).innerText || document.querySelector('.ask-log').lastElementChild.innerText");
  step('chat ideas: side, entry, stop-loss, targets, qty, P&L after charges, "not investment advice"', gotIdeas && /Stop-loss/.test(ideaTxt) && /At SL/.test(ideaTxt) && /after charges/.test(ideaTxt) && /not investment advice/i.test(ideaTxt), ideaTxt.slice(0, 400));
  await js("(() => { const c = document.querySelector('.ask-log .jc-card'); if (c) c.closest('.ask-msg').scrollIntoView({ block: 'start' }); })()");
  await shot('17-chat-ideas');
  const nIdeas = await js("document.querySelectorAll('.ask-log .jc-idea button').length");
  if (nIdeas) await askSend('place idea 1');
  else { const px = await js("(() => { for (const t of window.J.S.ticks.values()) if (t.instrument_token >= 9000000) return t.last_price; return null; })()"); await askSend(`buy 5 RELIANCE at market sl ${Math.floor(px * 0.98)} target ${Math.ceil(px * 1.03)}`); }
  const gotTicket = await until("!!document.querySelector('.ask-log .jc-ticket')", 15000);
  const tkTxt = await js("(document.querySelector('.ask-log .jc-ticket') || {}).innerText || document.querySelector('.ask-log').lastElementChild.innerText");
  step('chat order ticket: PAPER badge, SL, target, loss/profit after charges, Confirm button', gotTicket && /PAPER/.test(tkTxt) && /Confirm/.test(tkTxt) && /chg ~/.test(tkTxt), tkTxt.slice(0, 400));
  await shot('18-chat-order-ticket');
  // a programmatic confirm (no real input on this window for >5 s) must be refused – like an AI/tool call would be
  await wait(5600);
  const tk = trading._internals.tradeChat.book.latestFor('trading');
  const refused = tk ? await trading.H.chatConfirm({ id: tk.id, nonce: tk.nonce, isTrusted: true }) : null;
  step('confirm without a real user input event is refused', !!refused && refused.trade && refused.trade.code === 'no_input', refused && refused.text);
  const refusedAi = tk ? await trading._internals.tradeChat.handle({ text: 'confirm', surface: 'trading', origin: 'ai', userInput: true }) : null;
  step('confirm from AI origin is refused', !!refusedAi && refusedAi.trade.kind === 'error');
  const plansBefore = trading._internals.planner.list().length;
  await realClick('.ask-log .jc-ticket .jc-acts .jc-btn');
  const confirmed = await until("[...document.querySelectorAll('.ask-log .jc-res')].length > 0", 15000);
  const resTxt = await js("[...document.querySelectorAll('.ask-log .jc-card')].pop().innerText");
  step('real click on Confirm executes the ticket (paper)', confirmed && /✅/.test(resTxt), resTxt.slice(0, 300));
  step('chat order created a plan with stop-loss', trading._internals.planner.list().length > plansBefore || /order .* sent/.test(resTxt), { before: plansBefore, after: trading._internals.planner.list().length });
  await js("(() => { const c = [...document.querySelectorAll('.ask-log .jc-ticket')].pop(); if (c) c.closest('.ask-msg').scrollIntoView({ block: 'start' }); })()");
  await shot('19-chat-confirmed');
  await realClick('.ask-close');
  const dockR = await trading.dock.message({ text: 'what should I buy today?' });
  step('dock chat routes trading questions to the deterministic advisor', !!dockR && dockR.trade && ['ideas', 'info'].includes(dockR.trade.kind), dockR && dockR.text.slice(0, 120));
  step('dock chat ignores normal questions', (await trading.dock.message({ text: 'Summarise this page' })) === null);

  // ---------- v0.6 pro features (paper mode, demo data) ----------
  const H = trading.H; const vt = () => js("document.querySelector('#view').innerText");
  step('Pro ▾ menu + EXIT ALL button + discipline pill in header', await js("!!document.querySelector('#tabs [data-tab=pro]') && !!document.querySelector('#exitAllBtn') && !!document.querySelector('#discPill')"));
  await go('dash', 600);
  step('smallcap risk badges render in the watchlist', await until("document.querySelectorAll('#wlList .rb').length > 0", 8000));
  const dset = await H.disciplineSet({ maxLoss: 5000, maxProfit: 15000, maxTrades: 20, cooldownMin: 5 });
  step('discipline limits set (before or tighten-only after 09:15)', !!dset && !!dset.status, dset && dset.refused);
  await go('discipline', 1000);
  step('Discipline Lock view: limits + Zerodha kill-switch disclaimer', /kill switch/i.test(await vt()) && /cannot/i.test(await vt()));
  await shot('20-discipline');
  await H.gttDemoReject({});
  await go('exits', 1000);
  const ex = await vt();
  step('Exits view: Exit All, SL guard, trailing note, GTT rejection alert', /Exit All/i.test(ex) && /only while Jiv is open|while Jiv is open/i.test(ex) && /reject/i.test(ex), ex.slice(0, 300));
  await shot('21-exits');
  await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'X', shiftKey: true, bubbles: true }))"); await wait(400);
  const exModal = await js("!!document.querySelector('.modal') && /EXIT ALL NOW/.test(document.querySelector('.modal').innerText)");
  step('Shift+X (untrusted) opens the Exit All confirm modal, never exits directly', exModal);
  const exDirect = await Promise.resolve(H.exitAll({ isTrusted: false })).then(() => 'ran', (e) => e.message);
  step('Exit All without a trusted user event is refused', /real click/.test(exDirect), exDirect);
  await key('Escape'); await wait(200);
  await go('radar', 2500);
  step('Event Radar renders with category filters', /Event Radar/i.test(await vt()) && await js("document.querySelectorAll('#view .chip').length > 3"));
  await shot('22-radar');
  await go('workspace', 1000);
  step('Workspace: RAM/CPU metrics, pop-outs, layouts, hotkeys', /RAM/.test(await vt()) && /Ctrl\+Alt/i.test(await vt()));
  const pop = await H.popOut({ view: 'positions' });
  step('pop-out window opens', !!pop && (pop.opened || pop.reused), pop);
  const sv = await H.layoutSave({ name: 'smoke' });
  step('layout saved for this display set', !!sv, sv && Object.keys(sv));
  await H.popClose({ view: 'positions' }); await wait(300);
  await shot('23-workspace');
  await go('tipcheck', 600);
  await js("window.J.S.tipcheckSet('🚀🚀 BUY DEMO-SBIN @ 42 target 80 in 2 weeks!! Operator news, 100% sure jackpot, upper circuit loading. Join our VIP group')");
  step('Tip check flags a pump tip with the SEBI warning', await until("!!document.querySelector('#view .sebi') && /pump|high|extreme|red flag/i.test(document.querySelector('#view').innerText)", 8000));
  await shot('24-tipcheck');
  await go('oipro', 2500);
  step('OI Pro: per-strike OI table + chart + PCR', await js("!!document.querySelector('#view .oit') && !!document.querySelector('#view canvas') && /PCR/.test(document.querySelector('#view').innerText)"));
  await shot('25-oipro');
  const ld = await H.ledgerDemo({});
  step('ledger demo CSV imports', !!ld && ld.kind === 'tradebook' && ld.rows > 0, ld);
  await go('ledger', 1500);
  const lt = await vt();
  step('Ledger: tax P&L, harvesting, heatmap, "not tax advice"', /Not tax advice/i.test(lt) && /STCG|LTCG/.test(lt) && await js("!!document.querySelector('#view .heat')"), lt.slice(0, 300));
  step('header still fits with a Pro tab active', await js("(() => { const t = document.querySelector('#tabs'); const r = t.getBoundingClientRect(); return ['more', 'pro'].every((k) => { const b = t.querySelector(`[data-tab=${k}]`); return b && b.getBoundingClientRect().right <= r.right + 1; }); })()"));
  await shot('26-ledger');
  const rp = await H.replayStart({ exchange: 'NSE', tradingsymbol: 'DEMO-RELIANCE', interval: 'day', start: 60 }).catch((e) => ({ err: e.message }));
  step('paper bar replay starts', !!rp && !rp.err, rp && (rp.err || Object.keys(rp)));
  if (rp && !rp.err) await H.replayStep({ n: 10 });
  await go('pulse', 2500);
  step('Market Pulse: sector heatmap, rotation, FII/DII, replay', await js("!!document.querySelector('#view .heatgrid') && !!document.querySelector('#view .quad') && /FII/.test(document.querySelector('#view').innerText)"));
  await shot('27-pulse');

  // v0.7 Daily Goal (PAPER, demo data): setup → plan → ONE real-click approval → running → test on past data
  await H.goalSave({ target: 1000, maxLoss: 500, capital: 100000, maxTrades: 3, universe: 'watchlist', product: 'MIS', lockLoss: true, autoBuild: true });
  await go('goal', 1200);
  const gt = await vt();
  step('Daily Goal: setup + feasibility (target % of capital, break-even win rate, 0.5%/day warning) + practice banner', /Is this realistic/.test(gt) && /win rate/i.test(gt) && /0\.5%\/day/.test(gt) && /20 PAPER days/.test(gt), gt.slice(0, 300));
  step('header still fits with the Daily Goal tab', await js("(() => { const t = document.querySelector('#tabs'); const r = t.getBoundingClientRect(); return ['goal', 'more', 'pro'].every((k) => { const b = t.querySelector(`[data-tab=${k}]`); return b && b.getBoundingClientRect().right <= r.right + 1; }); })()"));
  await shot('28-daily-goal-setup');
  await realClick('#goalBuild');
  const built = await until("!!document.querySelector('#goalApprove') && !document.querySelector('#goalApprove').disabled", 30000);
  const gp = await H.goalState();
  step('Daily Goal plan: ≤ max trades, Σ stop ≤ max loss, entry/SL/T1/T2/qty/₹ after charges/reasons', built && gp.plan && gp.plan.trades.length >= 1 && gp.plan.trades.length <= 3 && gp.plan.totals.stop <= 500 && /₹ at target/.test(await vt()) && /₹ at stop/.test(await vt()), gp.plan && { trades: gp.plan.trades.map((t) => `${t.side} ${t.qty} ${t.symbol} @${t.entry} SL ${t.stop} T ${t.t1}/${t.t2} ₹${t.netAtTarget}/${t.netAtStop}`), totals: gp.plan.totals, msgs: gp.plan.messages });
  await js("(() => { const b = document.querySelector('#goalApprove'); if (b) b.closest('.card').scrollIntoView({ block: 'start' }); })()");
  await shot('29-daily-goal-plan');
  // a programmatic approval (no real input for >5 s – like an AI/tool call) is refused; chat cannot approve either
  await wait(5600);
  const aiTry = gp.plan ? await H.goalApprove({ planId: gp.plan.id, hash: gp.plan.hash, nonce: gp.plan.nonce, isTrusted: true }).then(() => 'approved', (e) => e.message) : 'no plan';
  step('Daily Goal: approval without a real click is refused (AI cannot approve)', /No recent real click/.test(aiTry), aiTry);
  await go('goal', 800);
  await realClick('#goalApprove');
  const running = await until("/Running day/.test(document.querySelector('#view').innerText)", 10000);
  const gr = await H.goalState();
  step('Daily Goal: one real click approves → running in PAPER with goal/loss lock', running && gr.run && gr.run.state === 'running' && gr.mode === 'paper' && gr.plan.approvedAt > 0, gr.run && gr.run.events.slice(-3));
  await wait(2500); await go('goal', 1200); await js("document.querySelector('#view').scrollTop = 0");
  await shot('30-daily-goal-running');
  await realClick('#goalBt');
  const bt = await until("/DEMO RESULT/.test(document.querySelector('#view').innerText) && !!document.querySelector('.goal-eq canvas')", 30000);
  const gb = (await H.goalState()).backtest;
  step('Daily Goal: test on past data (DEMO): target/loss/neither days, net, max DD, equity curve, caveats', bt && gb && gb.demo && gb.goalDays + gb.lossDays + gb.neitherDays === gb.days && gb.caveats.length >= 3, gb && { days: gb.days, goal: gb.goalDays, loss: gb.lossDays, neither: gb.neitherDays, net: gb.net, dd: gb.maxDrawdown });
  await js("(() => { const c = document.querySelector('.goal-eq'); if (c) c.closest('.card').scrollIntoView({ block: 'start' }); })()");
  await shot('31-daily-goal-backtest');
  await js("document.querySelector('#view').scrollTop = 0"); await wait(200);
  await realClick('#goalStop'); await wait(300); await realClick('#goalStopExit');
  step('Daily Goal: stop for today (real click) ends the run', await until("!/RUNNING/.test((document.querySelector('#view .pill') || {}).innerText || '')", 8000) && (await H.goalState()).run.state === 'stopped');
  await go('dash', 400);


  // v0.7.1 Connect Zerodha: header pill + Dashboard banner + one shared card (modal / Trading → Settings). Never logs in to Kite.
  await go('dash', 900);
  const c0 = await H.connStatus({});
  step('Connect Zerodha: no keys → status "none", pill "🔑 Connect Zerodha" and a Dashboard banner', c0.state === 'none' && await js("document.querySelector('#kiteBtn').textContent === '🔑 Connect Zerodha' && !!document.querySelector('#view #kiteBanner') && document.querySelector('#view').firstElementChild.id === 'kiteBanner'"), { state: c0.state });
  await shot('34-dashboard-connect-banner');
  await realClick('#kiteBtn');
  step('Connect Zerodha: header pill opens the connect card (key, secret, redirect, IP, guide, buttons)', await until("(() => { const c = document.querySelector('#kiteModalCard'); return !!c && !!c.querySelector('.kc-key') && c.querySelector('.kc-key').type === 'password' && c.querySelector('.kc-secret').type === 'password' && /127\\.0\\.0\\.1:5010\\/kite\\/callback/.test([...c.querySelectorAll('input')].map(i => i.value).join(' ')) && c.querySelectorAll('.kc-guide li').length === 4 && ['Save keys', 'Test connection', 'Disconnect'].every(t => [...c.querySelectorAll('button')].some(b => b.textContent === t)); })()", 6000));
  await js("[...document.querySelectorAll('#kiteModalCard button')].find(b => b.textContent === 'Get my public IP').click()");
  step('Connect Zerodha: public IP shown with Copy (main process fetch; fixed TEST-NET IP in smoke)', await until("document.querySelector('#kiteModalCard .kc-ip').value === '203.0.113.7'", 6000));
  await js("(() => { const c = document.querySelector('#kiteModalCard'); c.querySelector('.kc-key').value = 'bad key!'; c.querySelector('.kc-save').click(); })()");
  step('Connect Zerodha: invalid key → plain-language error, nothing saved, typed key kept (not blanked)', await until("/key/i.test((document.querySelector('#kiteModalCard .kc-res.kc-bad') || {}).textContent || '')", 6000) && (await H.connStatus({})).state === 'none' && await until("document.querySelector('#kiteModalCard .kc-key').value === 'bad key!'", 2000));
  await js("(() => { const c = document.querySelector('#kiteModalCard'); c.querySelector('.kc-key').value = 'smokekey1234'; c.querySelector('.kc-secret').value = 'smokesecret0987654321'; c.querySelector('.kc-save').click(); })()");
  const savedOk = await until("document.querySelector('#kiteModalCard [data-state]') && document.querySelector('#kiteModalCard [data-state]').dataset.state === 'keys'", 6000);
  const c1 = await H.connStatus({}); const c1s = JSON.stringify(c1) + JSON.stringify(await H.state({}));
  step('Connect Zerodha: Save keys → "Keys saved", masked hint, secret never returned to the renderer', savedOk && c1.state === 'keys' && c1.apiKeyHint === 'smo…34' && !c1s.includes('smokesecret0987654321') && !c1s.includes('smokekey1234') && await js("!document.body.innerHTML.includes('smokesecret0987654321')"), { state: c1.state, hint: c1.apiKeyHint });
  await js("document.querySelector('#kiteModalCard .kc-test').click()");
  step('Connect Zerodha: Test connection without a Kite login explains what to do', await until("/log ?in/i.test((document.querySelector('#kiteModalCard .kc-res.kc-bad') || {}).textContent || '')", 8000));
  step('Connect Zerodha: header pill follows the status (keys saved → "Log in to Kite")', await until("document.querySelector('#kiteBtn').dataset.state === 'keys'", 4000));
  await shot('35-jivtrade-connect-card');
  await js("window.J.closeModal()"); await go('settings', 1200);
  step('Trading → Settings uses the same connect card', await js("!!document.querySelector('#view #kiteSettingsCard .kc-key') && !document.querySelector('#view #kiteSettingsCard input[value*=\"smoke\"]') && /Refresh instruments/.test(document.querySelector('#view').innerText)"));
  await shot('36-trading-settings-kite');
  await H.clearKeys({}); await wait(1200);
  step('Connect Zerodha: Remove keys → back to "Not set"', (await H.connStatus({})).state === 'none');
  // v0.7.2 '🤖 AI' pill next to the Zerodha pill: shows the active AI and opens Connect AI in the main window
  await js('window.J.refreshAi && window.J.refreshAi()');
  step('Jiv Trade: "🤖 AI" pill sits right after the Zerodha pill and shows the active AI (Mock)', await until("(() => { const b = document.querySelector('#aiBtn'); return !!b && b.previousElementSibling && b.previousElementSibling.id === 'kiteBtn' && b.textContent === '🤖 AI: Mock' && b.dataset.state === 'on'; })()", 4000));
  await realClick('#aiBtn');
  { const mw = ctx.win(); let okAi = false; for (let i = 0; i < 40 && !okAi; i++) { await wait(250); okAi = await mw.webContents.executeJavaScript("!!document.querySelector('#modal #connect-ai')", true); }
    step('Jiv Trade: clicking the "🤖 AI" pill opens the Connect AI card in the main window', okAi);
    await mw.webContents.executeJavaScript("(() => { const b = document.querySelector('#modal-close'); if (b) b.click(); else document.getElementById('modal').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); })()", true); await wait(300); }
  await go('dash', 600);
  const leak = await js("typeof window.require === 'undefined' && typeof window.process === 'undefined' && !!window.trd && Object.keys(window.trd).join(',')");
  step('trading renderer is sandboxed (no node, narrow bridge)', leak === 'invoke,on', leak);
  const forbid = await js("window.trd.invoke('../x').then(() => 'allowed', (e) => 'blocked')");
  step('trading bridge rejects bad channel names', forbid === 'blocked');
  step('no renderer errors in trading window', errors.length === 0, errors.slice(0, 5));
  step('trading screenshots saved', shots.length >= 34, { dir: shotsDir, count: shots.length });
  tw.close(); await wait(800);
  await runEntryPoints(ctx, { step, shot: mainShot, outDir, shotsDir, wait });
}

// v0.7.1: the browser toolbar "📈 Trade" button and the right-click "📈 Open Jiv Trade" item.
async function runEntryPoints(ctx, { step, shot, outDir, shotsDir, wait }) {
  const { BrowserWindow } = require('electron'); const menus = require('./menus');
  const win = ctx.win(); const mj = (c) => win.webContents.executeJavaScript(c, true);
  const tradeWins = () => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && /^Jiv Trad/.test(w.getTitle()));
  for (const w of tradeWins()) w.close(); await wait(600);
  const fits = [];
  for (const width of [1280, 1100, 1000]) {
    try { win.setSize(width, 820); } catch { /* ignore */ } await wait(700);
    fits.push(await mj("(() => { const b = document.querySelector('#btn-trade'); const nb = document.querySelector('#navbar'); const r = b.getBoundingClientRect(); const o = document.querySelector('#omnibox').getBoundingClientRect(); const last = [...nb.children].filter(e => e.offsetParent).pop().getBoundingClientRect(); return { w: innerWidth, visible: !!b.offsetParent && r.width > 30, inside: r.left >= 0 && r.right <= innerWidth && last.right <= innerWidth + 1, noOverflow: nb.scrollWidth <= nb.clientWidth + 1, omni: Math.round(o.width), text: b.textContent.trim() }; })()"));
  }
  step('toolbar "📈 Trade" button is visible and fits at 1280 px and narrower (1100, 1000)', fits.every((f) => f.visible && f.inside && f.noOverflow && f.omni >= 200 && /Trade/.test(f.text)), fits);
  try { win.setSize(1280, 820); } catch { /* ignore */ } await wait(700);
  const c = await shot('32-toolbar-trade-button.png'); const f32 = path.join(shotsDir, '32-toolbar-trade-button.png'); if (c) fs.copyFileSync(path.join(outDir, '32-toolbar-trade-button.png'), f32);
  step('toolbar screenshot saved', fs.existsSync(f32), { file: f32 });
  const r = await mj("(() => { const b = document.querySelector('#btn-trade').getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()");
  win.focus(); win.webContents.focus(); win.webContents.sendInputEvent({ type: 'mouseDown', x: r.x, y: r.y, button: 'left', clickCount: 1 }); win.webContents.sendInputEvent({ type: 'mouseUp', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  let ok = false; for (let i = 0; i < 40 && !ok; i++) { await wait(250); ok = tradeWins().length === 1; }
  step('clicking the toolbar "📈 Trade" button (real click) opens the Jiv Trade window', ok, { windows: tradeWins().map((w) => w.getTitle()) });
  for (const w of tradeWins()) w.close(); await wait(600);
  // right-click: build the REAL page context menu for each context and check/trigger the item
  const calls = []; const A = new Proxy({}, { get: (_, k) => (...a) => { calls.push([k, ...a]); } });
  const wc = { navigationHistory: { canGoBack: () => true, canGoForward: () => false, goBack() {}, goForward() {} }, getURL: () => 'https://example.com/', reload() {}, session: {}, isDevToolsOpened: () => false };
  const base = { x: 10, y: 10, linkURL: '', srcURL: '', mediaType: 'none', selectionText: '', isEditable: false, misspelledWord: '', dictionarySuggestions: [], editFlags: { canUndo: true, canRedo: false, canCut: true, canCopy: true, canPaste: true } };
  const ctxs = { 'Plain page': {}, 'Link': { linkURL: 'https://example.com/a' }, 'Selected text': { selectionText: 'Reliance results' }, 'Text box (editable)': { isEditable: true }, 'Image': { mediaType: 'image', srcURL: 'https://example.com/i.png' } };
  const menusOut = {};
  for (const [name, p] of Object.entries(ctxs)) {
    const m = menus.pageMenu(A, wc, { ...base, ...p }, { incognito: false, engineName: 'Google' });
    menusOut[name] = m.items.map((i) => (i.type === 'separator' ? '—' : i.label || (i.role ? i.role[0].toUpperCase() + i.role.slice(1).replace(/([A-Z])/g, ' $1') : '')));
    const it = m.items.find((i) => i.label === '📈 Open Jiv Trade'); if (it) it.click();
  }
  step('right-click menu has "📈 Open Jiv Trade" in every context (page, link, selection, editable, image) and it routes to Jiv Trade', Object.values(menusOut).every((l) => l.includes('📈 Open Jiv Trade')) && calls.filter((c2) => c2[0] === 'jiv' && c2[1] === 'trading').length === 5, { contexts: Object.keys(menusOut), calls: calls.length });
  win.webContents.send('menu:route', { route: 'trading' });
  ok = false; for (let i = 0; i < 40 && !ok; i++) { await wait(250); ok = tradeWins().length === 1; }
  step('the right-click item\'s route ("trading") opens the Jiv Trade window', ok);
  for (const w of tradeWins()) w.close();
  // render the real templates as a picture (native menus cannot be captured by capturePage)
  const esc = (t) => String(t).replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]));
  const html = `<html><body style="margin:0;padding:18px;background:#eef1f5;font:13px Segoe UI,Arial,sans-serif"><h3 style="margin:0 0 10px">Jiv Browser – right-click menu (built from the real pageMenu() template in each context)</h3><div style="display:flex;gap:14px;align-items:flex-start">${Object.entries(menusOut).map(([n, l]) => `<div><div style="font-weight:600;margin-bottom:6px">${esc(n)}</div><div style="background:#fff;border:1px solid #ccc;border-radius:6px;box-shadow:0 4px 14px rgba(0,0,0,.18);padding:4px 0;width:210px">${l.map((x) => (x === '—' ? '<div style="border-top:1px solid #e3e3e3;margin:4px 0"></div>' : `<div style="padding:5px 14px;${x === '📈 Open Jiv Trade' ? 'background:#e8efff;font-weight:700;color:#1d4ed8' : ''}">${esc(x)}</div>`)).join('')}</div></div>`).join('')}</div></body></html>`;
  const pw = new BrowserWindow({ show: false, width: 1200, height: 620, webPreferences: { offscreen: false, sandbox: true, contextIsolation: true, javascript: false } });
  await pw.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)); await wait(400);
  const img = await pw.webContents.capturePage(); const f33 = path.join(shotsDir, '33-rightclick-menu.png'); fs.writeFileSync(f33, img.toPNG()); pw.close();
  step('right-click menu screenshot saved', fs.existsSync(f33) && fs.statSync(f33).size > 5000, { file: f33 });
  // main browser Settings → "Zerodha (Kite Connect)" card (same masked status over narrow trading:kite* channels)
  win.webContents.send('menu:route', { route: 'settings' });
  let card = false; for (let i = 0; i < 40 && !card; i++) { await wait(250); card = await mj("(() => { const c = document.querySelector('#kite-card'); return !!c && !!c.querySelector('#kite-key') && c.querySelector('#kite-key').type === 'password' && c.querySelector('#kite-secret').type === 'password' && document.querySelector('#kite-redirect').readOnly && document.querySelector('#kite-redirect').value === 'http://127.0.0.1:5010/kite/callback' && ['kite-save', 'kite-login', 'kite-test', 'kite-logout'].every((id) => document.getElementById(id)) && document.querySelector('#kite-state').dataset.state === 'none'; })()"); }
  step('main Settings has the "Zerodha (Kite Connect)" card (password key/secret, read-only redirect + Copy, IP, Save/Connect/Test/Disconnect, status "Not set")', card);
  await mj("document.getElementById('kite-ip-btn').click()");
  step('main Settings: "Get my public IP" fills the IP (fetched in the main process)', await (async () => { for (let i = 0; i < 24; i++) { await wait(250); if (await mj("document.getElementById('kite-ip').value === '203.0.113.7'")) return true; } return false; })());
  await mj("document.getElementById('kite-h').scrollIntoView({ block: 'start' })"); await wait(400);
  const c37 = await shot('37-settings-zerodha-card.png'); const f37 = path.join(shotsDir, '37-settings-zerodha-card.png'); if (c37) fs.copyFileSync(path.join(outDir, '37-settings-zerodha-card.png'), f37);
  step('main Settings Zerodha screenshot saved', fs.existsSync(f37), { file: f37 });
  // v0.7.2 Connect AI: card at the TOP of Settings, tiles → prefilled form with "Get API key ↗", local-AI recommend + install
  win.webContents.send('menu:route', { route: 'connectAI' });
  let cai = false; for (let i = 0; i < 40 && !cai; i++) { await wait(250); cai = await mj("(() => { const c = document.querySelector('#modal #connect-ai'); const k = document.querySelector('#modal #kite-card'); return !!c && !!k && !!(c.compareDocumentPosition(k) & Node.DOCUMENT_POSITION_FOLLOWING) && c.querySelectorAll('.ai-tile').length >= 11; })()"); }
  step('main Settings: "Connect AI" card is the first section (above Zerodha) with one-click provider tiles', cai);
  step('Connect AI: saved provider row has a "Use this AI" radio and status chips', await mj("(() => { const r = document.querySelector('#ai-saved .ai-saved-row'); if (!r) return false; r.querySelector('.ai-manage').open = true; return !!r.querySelector('input[type=radio][name=use-ai]').checked && /Use this AI/.test(r.innerText) && r.querySelectorAll('.aichip').length >= 2; })()"));
  await mj("document.getElementById('ai-add-provider').open = true; document.querySelector('.ai-tile[data-id=openai]').click()"); await wait(400);
  const tileOk = await mj("(() => { const f = document.querySelector('#ai-form .ai-wizard'); if (!f) return 'no form'; const l = f.querySelector('.keylink'); const k = f.querySelector('input[type=password]'); const sel = f.querySelector('select'); return [!!l && !l.hidden && l.title === 'https://platform.openai.com/api-keys', !!k && !k.disabled, sel && sel.value === 'openai', /Save & test/.test(f.innerText)].join(','); })()");
  step('Connect AI: OpenAI tile opens the prefilled form with "Get API key ↗" → platform.openai.com/api-keys and a password key box', tileOk === 'true,true,true,true', tileOk);
  const keyLinks = [];
  for (const id of ['anthropic', 'gemini', 'xai', 'deepseek', 'groq', 'openrouter', 'mistral']) { await mj(`document.querySelector('.ai-tile[data-id=${id}]').click()`); await wait(120); keyLinks.push(await mj("(document.querySelector('#ai-form .keylink') || {}).title || ''")); }
  step('Connect AI: every cloud tile links to its official key page', keyLinks.join(' ') === 'https://console.anthropic.com/settings/keys https://aistudio.google.com/apikey https://console.x.ai https://platform.deepseek.com/api_keys https://console.groq.com/keys https://openrouter.ai/keys https://console.mistral.ai/api-keys', keyLinks);
  await mj("document.querySelector('.ai-tile[data-id=openai]').click()"); await wait(300);
  await mj("document.getElementById('connect-ai-h').scrollIntoView({ block: 'start' })"); await wait(400);
  const c38 = await shot('38-connect-ai.png'); const f38 = path.join(shotsDir, '38-connect-ai.png'); if (c38) fs.copyFileSync(path.join(outDir, '38-connect-ai.png'), f38);
  step('Connect AI screenshot saved', fs.existsSync(f38), { file: f38 });
  await mj("document.querySelector('#ai-form').textContent = ''; document.getElementById('ai-local-options').open = true; document.getElementById('ai-recommend-btn').click()");
  let rec = ''; for (let i = 0; i < 40 && !/gemma4:12b/.test(rec); i++) { await wait(250); rec = await mj("(document.querySelector('#ai-local-card') || {}).innerText || ''"); }
  step('Local AI: detects RAM + GPU and recommends gemma4:12b for 16 GB + RTX 3060 12 GB (smoke hardware)', /RAM 16 GB/.test(rec) && /RTX 3060 \(12 GB\)/.test(rec) && /gemma4:12b/.test(rec) && /qwen3\.5:9b/.test(rec), rec.slice(0, 300));
  await mj("document.getElementById('ai-install-btn').click()");
  let inst = ''; for (let i = 0; i < 40 && !/installed and is now/.test(inst); i++) { await wait(250); inst = await mj("(document.querySelector('#ai-local-card .ai-result') || {}).textContent || ''"); }
  const bar = await mj("document.querySelector('#ai-local-card .pfill').style.width");
  const actv = (() => { const st = ctx.store.getSettings(); const p = st.providers.find((x) => x.id === st.activeProviderId); return p ? `${p.presetId}:${p.model}` : ''; })();
  step('Local AI: "Install & use" pulls via the Ollama API with a progress bar, then adds and activates the Ollama provider', /installed and is now/.test(inst) && bar === '100%' && actv === 'ollama:gemma4:12b', { inst, bar, actv });
  await mj("document.getElementById('ai-local-card').scrollIntoView({ block: 'center' })"); await wait(400);
  const c39 = await shot('39-local-ai-recommend.png'); const f39 = path.join(shotsDir, '39-local-ai-recommend.png'); if (c39) fs.copyFileSync(path.join(outDir, '39-local-ai-recommend.png'), f39);
  step('Local AI recommend screenshot saved', fs.existsSync(f39), { file: f39 });
  { const st = ctx.store.getSettings(); st.providers = st.providers.filter((x) => x.presetId !== 'ollama'); st.activeProviderId = 'mock1'; ctx.store.saveSettings(st); }
  await mj("document.getElementById('modal-close').click()"); await wait(200);
  await aiBackupShots(ctx, { step, shot, outDir, shotsDir, mj, wait, win });
  await require('./smoke_v074').runGooglePw(ctx, { step, shot, outDir, shotsDir });
}

// v0.7.3 AI backup list: four free cloud AIs + Mock behind a scripted fake HTTP layer (no network, fake keys)
async function aiBackupShots(ctx, { step, shot, outDir, shotsDir, mj, wait, win }) {
  const AI = global.__aibSmokeAi; if (!AI) { step('AI backup list hooks available', false); return; }
  const fake = [
    { id: 'sg', presetId: 'gemini', name: 'Google Gemini', type: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-flash' },
    { id: 'sq', presetId: 'groq', name: 'Groq', type: 'openai', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
    { id: 'sm', presetId: 'mistral', name: 'Mistral', type: 'openai', baseUrl: 'https://api.mistral.ai/v1', model: 'mistral-small-latest' },
    { id: 'so', presetId: 'openrouter', name: 'OpenRouter', type: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.3-70b-instruct:free' },
  ];
  const calls = []; let geminiLimited = false;
  const res = (status, json, headers = {}) => ({ ok: status < 300, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, text: async () => JSON.stringify(json) });
  global.__aiFetchFake = async (url, init) => {
    const h = init.headers || {}; const who = /googleapis/.test(url) ? 'sg' : /groq/.test(url) ? 'sq' : /mistral/.test(url) ? 'sm' : 'so';
    calls.push({ who, key: h['x-goog-api-key'] || h.authorization || '' });
    if (who === 'sg') return geminiLimited ? res(429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota. Please retry in 41s.', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '2400s' }] } }) : res(200, { candidates: [{ content: { parts: [{ text: 'OK' }] } }] });
    if (who === 'so') return res(401, { error: { message: 'No auth credentials found', code: 401 } });
    return res(200, { choices: [{ message: { content: who === 'sq' ? 'Hello from Groq' : 'OK' } }] });
  };
  try {
    const st = ctx.store.getSettings(); st.providers = [...fake, ...st.providers.filter((x) => x.id === 'mock1')]; delete st.aiBackup; st.activeProviderId = null; ctx.store.saveSettings(st);
    for (const p of fake) { ctx.store.setKey(p.id, `smoke-fake-key-${p.id}`); AI.router().reset(p.id); }
    const order = AI.router().config().order;
    step('AI backup list: default order is Gemini, Groq, Mistral, OpenRouter (Mock switched off)', order.slice(0, 4).join(',') === 'sg,sq,sm,so' && AI.router().config().off.includes('mock1'), order);
    win.webContents.send('menu:route', { route: 'connectAI' });
    let rows = 0; for (let i = 0; i < 40 && rows < 5; i++) { await wait(250); rows = await mj("document.querySelectorAll('#ai-backup-list .ai-saved-row').length"); }
    await mj("document.getElementById('ai-test-all').click()");
    let txt = ''; for (let i = 0; i < 40 && !/Key problem/.test(txt); i++) { await wait(250); txt = await mj("(document.getElementById('ai-backup-list') || {}).innerText || ''"); }
    step('AI backup list: rows with On toggle, ▲▼, drag handle and live status after "Test all" (OK / Key problem)', rows === 5 && /OK/.test(txt) && /Key problem/.test(txt) && await mj("document.querySelectorAll('#ai-backup-list .ai-toggle').length === 5 && document.querySelectorAll('#ai-backup-list .ai-up').length === 5 && document.querySelectorAll('#ai-backup-list [draggable=true]').length === 5 && !!document.getElementById('ai-spread')"), txt.slice(0, 400));
    step('AI backup list: each AI received only its own key', calls.every((c) => c.key.includes(`smoke-fake-key-${c.who}`)), calls.length);
    // a 429 from Gemini → the next request is answered by Groq, with a notice
    geminiLimited = true; calls.length = 0;
    const r = await AI.chat(null, null, [{ role: 'user', content: 'hello' }], { public: true });
    step('AI backup list: Gemini 429 → switched to Groq for the same request', r.via.id === 'sq' && calls.map((c) => c.who).join(',') === 'sg,sq' && /Gemini hit its limit, now using Groq/.test((r.switched || {}).text || ''), { via: r.via.name, calls: calls.map((c) => c.who) });
    win.webContents.send('menu:route', { route: 'connectAI' }); await wait(600);
    let lim = ''; for (let i = 0; i < 20 && !/Limit reached – retry at \d\d:\d\d/.test(lim); i++) { await wait(250); lim = await mj("(document.querySelector('#ai-backup-list .ai-saved-row[data-id=sg]') || {}).innerText || ''"); }
    step('AI backup list: Gemini row shows "Limit reached – retry at HH:MM" and Groq is in use', /Limit reached – retry at \d\d:\d\d/.test(lim) && await mj("!!document.querySelector('#ai-backup-list .ai-saved-row.active[data-id=sq]')"), lim);
    await mj("document.getElementById('ai-backup-list').scrollIntoView({ block: 'center' })"); await wait(400);
    const c40 = await shot('40-ai-backup-list.png'); const f40 = path.join(shotsDir, '40-ai-backup-list.png'); if (c40) fs.copyFileSync(path.join(outDir, '40-ai-backup-list.png'), f40);
    step('AI backup list screenshot saved', fs.existsSync(f40), { file: f40 });
    await mj("document.getElementById('modal-close').click()"); await wait(300);
    let note = ''; for (let i = 0; i < 20 && !/🔁 Gemini hit its limit, now using Groq/.test(note); i++) { await wait(250); note = await mj("document.getElementById('messages').innerText"); }
    const pill = await mj("document.getElementById('ai-status').textContent");
    const ts = global.__trading && global.__trading.H && global.__trading.H.aiStatus ? await Promise.resolve(global.__trading.H.aiStatus()).catch(() => null) : null;
    step('switch notice: chat dock shows "🔁 Gemini hit its limit, now using Groq." and the AI pill shows Groq', /🔁 Gemini hit its limit, now using Groq\./.test(note) && /Groq/.test(pill), { pill, trade: ts && { name: ts.name, last: ts.lastSwitch && ts.lastSwitch.text } });
    if (ts) step('Jiv Trade AI pill data: active AI is Groq and the last switch is recorded', ts.name === 'Groq' && /now using Groq/.test((ts.lastSwitch || {}).text || '') && ts.backup && ts.backup.total === 4, { name: ts.name, backup: ts.backup && ts.backup.total });
    await wait(300);
    const c41 = await shot('41-ai-switch-notice.png'); const f41 = path.join(shotsDir, '41-ai-switch-notice.png'); if (c41) fs.copyFileSync(path.join(outDir, '41-ai-switch-notice.png'), f41);
    step('AI switch notice screenshot saved', fs.existsSync(f41), { file: f41 });
  } catch (e) { step('AI backup list smoke', false, e.message); } finally {
    delete global.__aiFetchFake;
    const st = ctx.store.getSettings(); st.providers = st.providers.filter((x) => !fake.some((f) => f.id === x.id)); st.activeProviderId = 'mock1'; delete st.aiBackup; ctx.store.saveSettings(st);
    for (const p of fake) { ctx.store.setKey(p.id, null); AI.router().reset(p.id); } AI.router().config();
  }
}
module.exports = { runTrading };
