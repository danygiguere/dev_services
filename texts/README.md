# Texts — local text message (SMS) catcher

Catches the texts that local apps send, like Mailpit does for emails. It speaks like Twilio's API, so an app uses the same code here and online: only the address changes. **Nothing is ever sent to a real phone.**

For local development only: no login, and a restart deletes everything.

```bash
cp .env.example .env   # first time only
docker compose up -d
```

- **See the texts:** `http://localhost:${TEXTS_PORT}` (default `8026`), with how many texts each one is billed as
- **In an app:** use `http://localhost:8026` instead of `https://api.twilio.com`, with any account and token, such as `AC1` and `secret`, and `+15005550006` as the number that sends

## Replies

Answer as the person, from the page. The reply goes to the app, signed with `X-Twilio-Signature`, when its number is in `.env`:

```bash
TEXTS_WEBHOOKS=+15005550006=http://localhost:3000/texts/incoming
```

After STOP, the next texts to this person are refused with the error 21610, until they answer START.

## Numbers that are always refused

| Send to | Error |
| --- | --- |
| `+15005550001` | 21211, not a valid number |
| `+15005550004` | 21610, answered STOP |
| `+15005550009` | 21614, not a mobile |

## For automated tests

| Call | What it does |
| --- | --- |
| `GET /api/messages?phone=+15145550123` | The texts of one person, the newest first. In an address, `+` is written `%2B` |
| `POST /api/replies` | JSON: `from` (the person), `to` (the app's number), `body` |
| `DELETE /api/messages` | Deletes everything |

Its own tests: `node --test`
