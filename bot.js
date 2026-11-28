#!/usr/bin/env node
/*
 Signal Wicks -> Telegram bot
 ----------------------------
 Runs the exact same analysis engine as the app (index.html, including the Brain) in a headless browser,
 scans the live markets, and posts every APPROVED signal to Telegram. It then follows each signal and
 posts TP1 / TP2 / TP3 / break-even / stop-loss updates as replies.

   node bot.js --once     one full scan, then exit      (used by GitHub Actions)
   node bot.js            keeps running and scans non-stop (Docker / VPS / Railway / Render)

 Settings are environment variables, all optional except the two Telegram ones. See README.md.
*/
'use strict';
const fs = require('fs'), path = require('path'), http = require('http');

const ENV = process.env;
const ONCE = process.argv.includes('--once') || ENV.MODE === 'once';
const DRY = ENV.DRY_RUN === '1';
const CFG = {
  token: (ENV.TELEGRAM_BOT_TOKEN || '').trim(),
  chat: (ENV.TELEGRAM_CHAT_ID || '').trim(),
  api: (ENV.TELEGRAM_API || 'https://api.telegram.org').replace(/\/$/, ''),
  strategy: ENV.STRATEGY || 'msnrc',                                   // msnrc = MSNR Combined, pdh = PD array hierarchy, mit = mitigation block ...
  minScore: +(ENV.MIN_SCORE || 80),                                    // the Brain's minimum score (0-100)
  tfs: (ENV.TIMEFRAMES || '900,1800,3600,14400').split(',').map(Number).filter(Boolean), // 15m, 30m, 1h, 4h
  exclude: (ENV.EXCLUDE_MARKETS || 'R_,1HZ,BOOM,CRASH,JD,RDB,stpRNG').split(',').map(s => s.trim()).filter(Boolean),
  scanTimeoutMin: +(ENV.SCAN_TIMEOUT_MIN || 6),
  pollSec: +(ENV.POLL_SEC || 20),
  restartHours: +(ENV.RESTART_HOURS || 6),
  port: +(ENV.PORT || 8787),
  stateFile: ENV.STATE_FILE || path.join(__dirname, 'state.json'),
  appFile: ENV.APP_FILE || path.join(__dirname, 'index.html'),
  initScript: ENV.BOT_INIT_SCRIPT || '',                               // testing only
  startup: ENV.SEND_STARTUP === '1',
  maxAgeSec: ENV.MAX_AGE_MIN ? +ENV.MAX_AGE_MIN * 60 : 0,              // 0 = automatic: 10 min on 15m, up to 45 min on 4h
};

const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const TFN = { 60: '1m', 300: '5m', 900: '15m', 1800: '30m', 3600: '1h', 14400: '4h', 86400: '1D', 604800: '1W' };

/* ---------------- state (survives between runs) ---------------- */
function loadState() {
  try { const s = JSON.parse(fs.readFileSync(CFG.stateFile, 'utf8')); return { sigs: s.sigs || [], sent: s.sent || {} }; }
  catch (e) { return { sigs: [], sent: {} }; }
}
function saveState(st) {
  const cut = Date.now() - 14 * 864e5;
  Object.keys(st.sent).forEach(k => { if ((st.sent[k].ts || 0) < cut) delete st.sent[k]; });
  fs.writeFileSync(CFG.stateFile, JSON.stringify({ sigs: st.sigs.slice(0, 150), sent: st.sent }, null, 1));
}

/* ---------------- Telegram ---------------- */
async function tg(text, replyTo) {
  if (DRY) { console.log('\n--- telegram (dry run) ---\n' + text.replace(/<[^>]+>/g, '') + '\n'); return { message_id: Math.floor(Math.random() * 1e6) }; }
  for (let i = 0; i < 4; i++) {
    const r = await fetch(`${CFG.api}/bot${CFG.token}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: CFG.chat, text, parse_mode: 'HTML', disable_web_page_preview: true,
        ...(replyTo ? { reply_to_message_id: replyTo, allow_sending_without_reply: true } : {}) }),
    });
    const j = await r.json().catch(() => ({}));
    if (j.ok) return j.result;
    if (j.error_code === 429) { await sleep(((j.parameters && j.parameters.retry_after) || 3) * 1000 + 500); continue; }
    throw new Error('Telegram: ' + (j.description || r.status));
  }
  throw new Error('Telegram: too many retries');
}
async function checkTelegram() {
  if (DRY) return;
  if (!CFG.token || !CFG.chat) throw new Error('Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID (see README.md).');
  const r = await fetch(`${CFG.api}/bot${CFG.token}/getMe`).then(x => x.json()).catch(() => ({}));
  if (!r.ok) throw new Error('Telegram rejected the bot token. Check TELEGRAM_BOT_TOKEN.');
  log('Telegram bot ready: @' + r.result.username);
}

/* ---------------- messages ---------------- */
const rnum = r => String(+(+r).toFixed(2));
function record(sent, sigs) {                       // only signals that were really posted; break-evens are NOT counted as wins
  const done = sigs.filter(g => (g.st === 'won' || g.st === 'sl') && sent[g.key] && sent[g.key].msg).slice(0, 50);
  const full = done.filter(g => g.st === 'won' && g.hit >= g.tps.length).length,
        be = done.filter(g => g.st === 'won' && g.hit < g.tps.length).length,
        sl = done.filter(g => g.st === 'sl').length;
  return done.length ? `Record, last ${done.length} closed: ${full} hit all targets · ${be} break-even after TP1 · ${sl} stopped` : '';
}
function entryMsg(g, d, rec) {
  const buy = g.side === 'BUY', f = d.fmt[g.key], risk = Math.abs(g.entry - g.sl) / g.entry * 100;
  const why = (g.br || []).filter(k => /PD array|Room|Location|Fresh MSNR|Strategy agreement|Higher/.test(k[0]) && k[1] > 0).map(k => `${k[0]}: ${k[3]}`);
  const L = [
    `${buy ? '🟢 BUY' : '🔴 SELL'}  <b>${esc(d.names[g.sy] || g.sy)}</b> · ${TFN[g.tf] || g.tf}`,
    `${esc(d.strat[g.stg] || g.stg)} · Brain score <b>${g.score}/100</b>`,
    '',
    `Entry: <code>${f.entry}</code>`,
    `Stop loss: <code>${f.sl}</code>  (${risk.toFixed(2)}% risk)`,
    ...g.tps.map((t, i) => `TP${i + 1} · ${rnum(t.r)}R: <code>${f.tps[i]}</code>`),
    '',
  ];
  if (why.length) L.push('Why: ' + esc(why.join(' · ')));
  L.push('After TP1 is hit, move the stop to break-even.');
  if (rec) L.push(rec);
  L.push('', '<i>Not financial advice. Risk only what you can afford to lose.</i>');
  return L.join('\n');
}
function updateMsg(g, prev, d, rec) {
  const nm = esc(d.names[g.sy] || g.sy) + ' ' + (TFN[g.tf] || g.tf) + ' ' + g.side;
  const tail = rec ? '\n' + rec : '';
  if (g.st === 'sl' && prev.st !== 'sl') return `❌ <b>Stop loss hit</b> · ${nm}\nLoss: -1R${tail}`;
  if (g.st === 'won' && g.hit >= g.tps.length && prev.hit < g.tps.length) return `🎯 <b>All targets hit</b> · ${nm}\nTP${g.tps.length} reached: +${rnum(g.tps[g.tps.length - 1].r)}R${tail}`;
  if (g.st === 'won' && prev.st !== 'won') return `🟡 <b>Closed at break-even after TP${g.hit}</b> · ${nm}\nPrice came back to entry after TP${g.hit}. Profit locked on what you took at TP${g.hit}.${tail}`;
  if (g.hit > prev.hit) {
    const n = g.hit;
    return `✅ <b>TP${n} hit</b> (+${rnum(g.tps[n - 1].r)}R) · ${nm}\n` + (n === 1 ? 'Take part profit and move the stop to break-even.' : 'Stop stays at break-even. Next target is still open.') + tail;
  }
  return '';
}

/* ---------------- app in a headless browser ---------------- */
function serveApp() {
  const html = fs.readFileSync(CFG.appFile);
  const srv = http.createServer((q, r) => {
    if (q.url === '/' || q.url.startsWith('/index.html') || q.url.startsWith('/?')) { r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); r.end(html); }
    else { r.writeHead(404); r.end(); }
  });
  return new Promise((res, rej) => { srv.once('error', rej); srv.listen(CFG.port, '127.0.0.1', () => res(srv)); });
}

async function openSession(st) {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const ctx = await browser.newContext({ viewport: { width: 420, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', e => log('[app error]', e.message));
  if (CFG.initScript) await page.addInitScript({ path: CFG.initScript });
  await page.addInitScript(({ sigs, set }) => {
    localStorage.setItem('nb_set', JSON.stringify(set));
    ['nb_msnrc1', 'nb_brain1', 'nb_cf1'].forEach(k => localStorage.setItem(k, '1'));   // skip the app's one-time upgrade prompts
    localStorage.setItem('nb_sigs', JSON.stringify(sigs));                              // tracked signals carry over between runs
  }, { sigs: st.sigs, set: { strat: CFG.strategy, minScore: String(CFG.minScore), smart: true, msnr: true, room: true, rr: '2' } });
  await page.goto(`http://127.0.0.1:${CFG.port}/`);
  await sleep(1500);
  const info = await page.evaluate(({ strat, min }) => {
    if (typeof ST === 'undefined' || !ST[strat]) return { err: 'Unknown STRATEGY "' + strat + '". Options: ' + (typeof ST === 'undefined' ? '?' : Object.keys(ST).join(', ')) };
    const sel = document.getElementById('strat');
    if (sel.value !== strat) { sel.value = strat; sel.dispatchEvent(new Event('change', { bubbles: true })); }
    const r = readCfg; readCfg = () => { r(); cfg.minScore = min; };       // the Brain minimum always wins over the app's auto plan
    readCfg();
    document.getElementById('go').click();                                  // START
    return { ok: 1 };
  }, { strat: CFG.strategy, min: CFG.minScore });
  if (info.err) { await browser.close(); throw new Error(info.err); }
  return { browser, page };
}

async function fullScan(page) {
  const t0 = Date.now(); let started = false;
  while (Date.now() - t0 < CFG.scanTimeoutMin * 6e4) {
    const s = await page.evaluate(() => { const e = document.getElementById('sgstat'); return e ? e.textContent : ''; });
    if (!started) {
      if (/^Scanning/.test(s)) started = true;
      else await page.evaluate(() => { const b = document.getElementById('sgscan'); b && b.onclick && b.onclick(1); });
    } else if (/^Last scan/.test(s)) return true;
    await sleep(1000);
  }
  return false;
}

async function collect(page) {
  return page.evaluate(() => {
    const S = JSON.parse(localStorage.getItem('nb_sigs') || '[]'), F = x => typeof fmt === 'function' ? String(fmt(x)) : String(x);
    const nm = sy => (typeof symList !== 'undefined' && symList[sy] && (symList[sy].name || symList[sy].display_name)) || sy;
    const names = {}, strat = {}, fm = {};
    S.forEach(g => {
      g.key = [g.sy, g.tf, g.side, g.t].join('|'); names[g.sy] = nm(g.sy); strat[g.stg] = window.nbStName ? window.nbStName(g.stg) : g.stg;
      fm[g.key] = { entry: F(g.entry), sl: F(g.sl), tps: g.tps.map(t => F(t.px)) };
    });
    return { sigs: S, names, strat, fmt: fm };
  });
}

/* ---------------- decide what to send ---------------- */
function eligible(g) {
  if (!CFG.tfs.includes(g.tf)) return 'timeframe not selected';
  if (CFG.exclude.some(p => g.sy.startsWith(p))) return 'market excluded';
  if (g.score < CFG.minScore) return 'below minimum score';
  const age = Date.now() / 1000 - (g.t + g.tf);                           // seconds since the signal candle closed
  if (age > (CFG.maxAgeSec || Math.max(600, Math.min(g.tf * 0.5, 2700)))) return 'too old, price has probably moved';
  return '';
}
async function process_(data, st) {
  let sent = 0;
  const rec = record(st.sent, data.sigs);
  for (const g of data.sigs) {
    const prev = st.sent[g.key];
    if (!prev) {
      const why = g.st !== 'live' ? 'already closed' : eligible(g);
      if (why) { st.sent[g.key] = { skip: why, ts: Date.now() }; continue; }
      const m = await tg(entryMsg(g, data, rec));
      st.sent[g.key] = { msg: m.message_id, hit: g.hit || 0, st: g.st, ts: Date.now() }; sent++;
      log('sent', g.side, data.names[g.sy] || g.sy, TFN[g.tf] || g.tf, 'score', g.score);
    } else if (prev.msg && (g.hit !== prev.hit || g.st !== prev.st)) {
      const text = updateMsg(g, prev, data, rec);
      if (text) { await tg(text, prev.msg); sent++; log('update', g.side, data.names[g.sy] || g.sy, 'hit', g.hit, g.st); }
      prev.hit = g.hit || 0; prev.st = g.st;
    }
  }
  st.sigs = data.sigs;
  return sent;
}

/* ---------------- main ---------------- */
async function main() {
  await checkTelegram();
  const srv = await serveApp();
  const st = loadState();
  let stop = false;
  const bye = () => { stop = true; };
  process.on('SIGINT', bye); process.on('SIGTERM', bye);

  const strategyName = CFG.strategy;
  log(`mode: ${ONCE ? 'single scan' : 'non-stop'} · strategy: ${strategyName} · min score ${CFG.minScore} · timeframes ${CFG.tfs.map(x => TFN[x] || x).join(', ')}`);
  if (CFG.startup && !ONCE) await tg(`🤖 Signal Wicks bot is online.\nStrategy: ${esc(strategyName)} · min Brain score ${CFG.minScore} · timeframes ${CFG.tfs.map(x => TFN[x] || x).join(', ')}`);

  while (!stop) {
    let sess;
    try {
      sess = await openSession(st);
      if (ONCE) {
        const ok = await fullScan(sess.page);
        if (!ok) log('scan did not finish within ' + CFG.scanTimeoutMin + ' min, using what was found');
        const n = await process_(await collect(sess.page), st);
        saveState(st); log(`done, ${n} message${n === 1 ? '' : 's'} sent`);
        await sess.browser.close(); break;
      }
      const born = Date.now();
      while (!stop && Date.now() - born < CFG.restartHours * 36e5) {
        await sleep(CFG.pollSec * 1000);
        if (sess.page.isClosed()) throw new Error('browser page closed');
        try { await process_(await collect(sess.page), st); saveState(st); } catch (e) { log('cycle error:', e.message); }
      }
      await sess.browser.close();
    } catch (e) {
      log('error:', e.message);
      try { sess && await sess.browser.close(); } catch (x) {}
      if (ONCE) { srv.close(); process.exitCode = 1; return; }
      await sleep(15000);
    }
  }
  srv.close();
}

if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
module.exports = { entryMsg, updateMsg, eligible, process_, record };
