# Signal Wicks → Telegram bot

Scans forex, gold/silver, indices and crypto, runs every setup through the **Brain** (12 checks, hard vetoes, minimum score 80),
and posts only approved signals to Telegram with entry, stop, TP1 / TP2 / TP3 (2R, 3R, 4.5R) and the reasons.
It then follows each signal and replies with **TP1 hit / TP2 hit / break-even / stop loss**, plus an honest running record.

It runs the same engine as your app (`index.html`), so the Telegram signals match what the app shows.

## What to expect (please read)

- No system gives perfect TPs. Stops will be hit. The targets are fixed at 2R, 3R and 4.5R, the Brain only decides *whether* a setup is good enough to post. Test it for a few weeks on a private chat before trusting it with money.
- The record line counts break-evens separately and never calls them wins.
- Deriv's synthetic indices (Volatility 50/100, Boom, Crash...) are computer-generated random numbers. Chart patterns have no edge there, so the bot **excludes them by default**.
- GitHub Actions is not real time. Its fastest schedule is every 5 minutes and it can start late, so it suits 15m and higher. For faster alerts, host it non-stop (see "Faster").

## Setup (about 10 minutes, all doable on a phone)

**1. Make the Telegram bot**
Open Telegram, message **@BotFather**, send `/newbot`, follow the steps, and copy the **token** it gives you.

**2. Choose where signals go**
Create a channel or group, add your bot to it (as admin for a channel). Then get the chat id:
- Public channel: use `@yourchannelname`.
- Private channel or group: post a message, then open `https://api.telegram.org/bot<YOUR_TOKEN>/getUpdates` in a browser and copy the number after `"chat":{"id":` (it starts with `-100` for channels).

**3. Put it on GitHub**
1. Create a new repository. **Public** is recommended: Actions are free and unlimited there. A private repo only gets 2,000 free minutes a month, and this uses far more.
2. Upload every file in this folder, including the `.github` folder.
3. Go to **Settings → Secrets and variables → Actions → New repository secret** and add:
   - `TELEGRAM_BOT_TOKEN` = your token
   - `TELEGRAM_CHAT_ID` = your chat id
4. Open the **Actions** tab, enable workflows, choose **signals**, press **Run workflow**.
5. Open the run and look for `Telegram bot ready: @yourbot`. After that it runs every 5 minutes by itself.

Tip: for the very first test, add a repository **variable** `MIN_SCORE` = `60` so something gets posted, then delete it so the strict 80 applies.

## Settings (optional)

Add these under **Settings → Secrets and variables → Actions → Variables**:

| Variable | Default | Meaning |
|---|---|---|
| `STRATEGY` | `msnrc` | `msnrc` MSNR Combined, `pdh` PD array hierarchy, `mit` mitigation block, `ict`, `of`, `ob`, `crt`, `macro` … |
| `MIN_SCORE` | `80` | Brain minimum, 0 to 100. Higher means fewer, stronger signals |
| `TIMEFRAMES` | `900,1800,3600,14400` | Seconds: 900 = 15m, 1800 = 30m, 3600 = 1h, 14400 = 4h |
| `EXCLUDE_MARKETS` | `R_,1HZ,BOOM,CRASH,JD,RDB,stpRNG` | Symbols starting with these are skipped |
| `MAX_AGE_MIN` | automatic | Skip a signal if its candle closed longer ago than this |

## Faster: run it non-stop

`node bot.js` (no `--once`) keeps one browser open and checks every 20 seconds. Use the included `Dockerfile` on Railway, Render, Fly.io or any VPS, and set the same settings as environment variables (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, …). Add `SEND_STARTUP=1` for an "online" message. If you do this, disable the GitHub workflow so signals are not sent twice. Note that a host needs a persistent disk for `state.json`, otherwise it may repeat old signals after a restart.

## Test on your own computer

```
npm install
npx playwright install chromium
DRY_RUN=1 npm run once        # prints messages instead of sending
```

## Files

- `bot.js`: the runner and Telegram sender
- `index.html`: the analysis engine (your app)
- `.github/workflows/signals.yml`: the 5-minute schedule
- `state.json`: remembers what was sent, so nothing is posted twice
- `Dockerfile`: for non-stop hosting

If the schedule ever stops (GitHub pauses schedules on repos with no activity for 60 days), press **Run workflow** once to wake it.
