// node --test
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import { createApp, readWebhooks, segments, signature } from "./server.mjs";

const [APP, PERSON] = ["+15005550006", "+15145550123"];
let texts, app, base, received;

before(async () => {
  app = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    received.push({ url: `http://${request.headers.host}${request.url}`, signed: request.headers["x-twilio-signature"], params: Object.fromEntries(new URLSearchParams(body)) });
    response.end();
  }).listen(0, "127.0.0.1");
  await once(app, "listening");
  texts = createApp({ webhooks: readWebhooks(`${APP}=http://localhost:${app.address().port}/incoming`), localhost: "127.0.0.1" }).listen(0, "127.0.0.1");
  await once(texts, "listening");
  base = `http://127.0.0.1:${texts.address().port}`;
});
after(() => {
  texts.close();
  app.close();
});
beforeEach(async () => {
  received = [];
  await fetch(`${base}/api/messages`, { method: "DELETE" });
});

const send = (fields, token = "secret") =>
  fetch(`${base}/2010-04-01/Accounts/AC1/Messages.json`, {
    method: "POST",
    headers: { Authorization: `Basic ${Buffer.from(`AC1:${token}`).toString("base64")}` },
    body: new URLSearchParams({ From: APP, To: PERSON, Body: "Hello", ...fields }),
  });
const reply = async (body) => (await fetch(`${base}/api/replies`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from: PERSON, to: APP, body }) })).json();
const kept = async () => (await (await fetch(`${base}/api/messages`)).json()).messages;

test("a text is kept, and counted", async () => {
  const answer = await send({ Body: "Prêt" });
  assert.equal(answer.status, 201);
  assert.match((await answer.json()).sid, /^SM\w{32}$/);
  const [message] = await kept();
  assert.deepEqual([message.to, message.body, message.count, message.isBasic], [PERSON, "Prêt", 1, false]);
  assert.equal(segments("é".repeat(160)).count, 1);
  assert.equal(segments("é".repeat(161)).count, 2);
  assert.equal(segments("ê".repeat(71)).count, 2);
  assert.equal(segments("€".repeat(81)).count, 2);
});

test("wrong numbers and accounts are refused", async () => {
  assert.equal((await send({}, "")).status, 401);
  for (const [to, code] of [["514 555-0123", 21211], ["+15005550001", 21211], ["+15005550009", 21614], ["+15005550004", 21610]]) {
    const answer = await send({ To: to });
    assert.deepEqual([answer.status, (await answer.json()).code], [400, code]);
  }
});

test("a reply reaches the app, signed, and STOP blocks the next texts", async () => {
  await send({});
  assert.equal((await reply("STOP")).app, 200);
  const [{ url, signed, params }] = received;
  assert.deepEqual([params.From, params.To, params.Body, params.OptOutType], [PERSON, APP, "STOP", "STOP"]);
  assert.equal(signed, signature("secret", url, params));
  assert.equal((await (await send({})).json()).code, 21610);
  await reply("start");
  assert.equal((await send({})).status, 201);
});

test("the signature is Twilio's", () => {
  // The example of Twilio's documentation.
  const params = { CallSid: "CA1234567890ABCDE", Caller: "+14158675310", Digits: "1234", From: "+14158675310", To: "+18005551212" };
  assert.equal(signature("12345", "https://example.com/myapp.php?foo=1&bar=2", params), "L/OH5YylLD5NRKLltdqwSvS0BnU=");
});
