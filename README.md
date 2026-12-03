# Rezona OA Stats

Followers and engagement of Rezona's official accounts (today TikTok, YouTube and Instagram
`rezona.ai`), read from **Buffer**. Every day the bot saves one snapshot per channel to Postgres and
posts a daily card to Lark: followers compared with the day before, and yesterday's posts. Every
Monday it posts a weekly card. The card has the same format as Hush-OA-Stats, the project this one
was forked from.

## Where the numbers come from

Buffer's public API (`api.buffer.com`) only has posts and their numbers. It has no followers and no
account numbers per day. The bot therefore reads `graph.buffer.com`, the GraphQL API that Buffer's
own web app uses on its Insights page:

| Query | Gives |
|---|---|
| `account`, `channels` | the organization and its connected channels |
| `allChannelsPostInsights` | followers now; followers, reach and views per day (UTC days) |
| `topPosts` | the posts of the last 30 days, each with views, reach, reactions, comments, shares, saves, follows and average watch time |

This API is not documented and may change. A query that fails is logged, and its channel shows ⚠️
on the card with its last known numbers.

Each Buffer service becomes one platform on the card: tiktok, youtube, instagram, facebook, threads,
twitter → X, and linkedin. A channel connected later in Buffer shows up on the next collection. If a
service has more than one channel, only the first one is read.

### Sign-in

The bot signs in the same way Buffer's own web app does. The web app's access token (cookie
`buffer_access_token`) lives only minutes. Before it runs out, the app calls
`POST callbacks.buffer.com/auth/oidc/refresh` with its session cookie `_oidc_session`, and Buffer sends a
new token back.

The bot holds a session of its own in `BUFFER_SESSION`. It asks for a fresh token before it reads
anything, and refreshes every 3 hours (`OA_BUFFER_REFRESH_CRON`) so the session never sits idle. If Buffer
sends a new `_oidc_session` back, the bot keeps it in the `buffer_session` table. Setting a new
`BUFFER_SESSION` in `.env` replaces it.

To get a session:
1. Open a private window and sign in to publish.buffer.com.
2. DevTools → Application → Cookies → `https://publish.buffer.com` → copy the value of `_oidc_session`.
3. Close the window **without signing out**. Signing out ends the session.

Use this session for the bot only. A browser that keeps using the same session can replace the token
the bot holds. When the session ends, the log says `Buffer refresh refused: the session has ended`, and
every channel shows ⚠️ until a new `BUFFER_SESSION` is set.

A personal API key from publish.buffer.com/settings/api does **not** work. On `api.buffer.com`, Buffer
answers the insights queries with `FORBIDDEN`. The key can only read posts. A `buffer_access_token` value
copied into `BUFFER_TOKEN` works only for minutes: use it for tests only.

## Pipeline

```
 08:30  collect ── graph.buffer.com ── src/collectors/buffer.ts (one collector per platform)
          └─ src/store.ts ─► oa_account_snapshots  followers per day
                             oa_post_stats         each post's counts per day
                             oa_account_days       views / reach / new followers per day
 09:30  daily card ◄── src/report.ts loadRows() + buildCard() ── Rezona daily hub (DIGEST_URL), else Lark
 Mon 10:00  weekly card ── the same way (the hub's weekly merged card, Monday 14:00)
```

All times are GMT+7, set with `OA_COLLECT_CRON`, `OA_DAILY_CRON` and `OA_REPORT_CRON`. Setting one to
`off` turns it off. The daemon also collects once when it starts.

The card content is described in Hush-OA-Stats' README: the overview table, one panel per channel
with its top posts, tiles and charts, and English followed by Chinese. Account numbers here are
Buffer's, dated by UTC day. The latest day fills in a day later.

## Rezona daily hub

When `DIGEST_URL` is set, the bot sends its daily card (and its weekly one) to Rezona-Daily-Centralized
as a card-only source `oa` (the hub's `docs/DIGEST.md`, "Card-only sources"). The hub replies with the
card in the thread of its merged "Rezona Community" card. If the hub answers `cardAccepted: false`, is
down, or refuses the digest, the bot posts the card to `LARK_CHAT_ID` itself, so no card is lost. The hub
runs on the VM under pm2 on 127.0.0.1:8795. `docker-compose.hub.yml` puts the daemon on the host network
so it can reach the hub.

## Run

```bash
cp .env.example .env            # Buffer sign-in, Lark, POSTGRES_PASSWORD
docker compose up -d --build    # Postgres + migration + daemon
docker compose logs -f oa
docker compose run --rm oa npm run dry-run                      # read Buffer and print, write nothing
docker compose run --rm oa npm run daily -- --to oc_xxx         # send the daily card to one chat (a test)
docker compose run --rm oa npm run daily -- --print             # print the card JSON
```

Tests: `npm test`. They need no network and no database.
