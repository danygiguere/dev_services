// Catches the text messages that local apps send, the way Mailpit catches emails. It speaks like Twilio's API, and never sends anything.
// For local development only: no login, and nothing is kept after a restart.
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { pathToFileURL } from "node:url";

const MAX_MESSAGES = 1000;
const MAX_BODY = 100_000;

/** The same as Twilio's test numbers: they are always refused. */
const REFUSED = {
  "+15005550001": [21211, "is not a valid phone number"],
  "+15005550004": [21610, "is unsubscribed: it answered STOP"],
  "+15005550009": [21614, "is not a mobile number"],
};
const STOP = ["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT"];
const START = ["START", "YES", "UNSTOP"];

const BASIC = new Set("@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà");
const DOUBLE = new Set("^{}\\[~]|€\f");

/** How many texts it is billed as. One letter outside the basic alphabet, such as ê, makes the whole text shorter. */
export function segments(text) {
  const letters = [...text];
  const isBasic = letters.every((letter) => BASIC.has(letter) || DOUBLE.has(letter));
  const length = isBasic ? letters.reduce((sum, letter) => sum + (DOUBLE.has(letter) ? 2 : 1), 0) : text.length;
  const [one, each] = isBasic ? [160, 153] : [70, 67];
  return { count: length <= one ? 1 : Math.ceil(length / each), length, one, isBasic };
}

/** What Twilio puts in the header X-Twilio-Signature. */
export function signature(token, url, params) {
  const text = Object.keys(params)
    .sort()
    .reduce((all, name) => all + name + params[name], url);
  return createHmac("sha1", token).update(text, "utf8").digest("base64");
}

/** "+1500…=http://localhost:3000/a,+1501…=http://…" */
export function readWebhooks(text = "") {
  const pairs = text.split(",").map((pair) => pair.trim()).filter(Boolean);
  return new Map(pairs.map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]));
}

const isPhone = (text) => /^\+[1-9]\d{7,14}$/.test(text);

export function createApp({ webhooks = new Map(), localhost } = {}) {
  /** The newest first. */
  let messages = [];
  /** "from to": the people who answered STOP. */
  const stopped = new Set();
  /** The account and token of each app's number, to sign the replies. */
  const senders = new Map();

  const keep = (message) => {
    messages = [{ sid: `SM${randomBytes(16).toString("hex")}`, date: new Date().toISOString(), ...message, ...segments(message.body) }, ...messages].slice(0, MAX_MESSAGES);
    return messages[0];
  };

  function send(account, authorization, form) {
    const [user, token] = Buffer.from((authorization ?? "").replace(/^Basic /, ""), "base64").toString().split(/:(.*)/s);
    if (user !== account || !token) return [401, { code: 20003, message: "Authenticate", status: 401 }];
    const [to, from, body] = [form.get("To") ?? "", form.get("From") ?? form.get("MessagingServiceSid") ?? "", form.get("Body") ?? ""];
    const refuse = (code, message) => {
      if (body) keep({ from, to, body, direction: "out", error: code });
      return [400, { code, message, more_info: `https://www.twilio.com/docs/errors/${code}`, status: 400 }];
    };
    if (!body) return refuse(21602, "Message body is required.");
    if (!from) return refuse(21603, "A 'From' phone number is required.");
    if (!isPhone(to)) return refuse(21211, `The 'To' number ${to} is not a valid phone number.`);
    if (REFUSED[to]) return refuse(REFUSED[to][0], `The 'To' number ${to} ${REFUSED[to][1]}.`);
    if (stopped.has(`${from} ${to}`)) return refuse(21610, "Attempt to send to unsubscribed recipient");
    if (body.length > 1600) return refuse(21617, "The concatenated message body exceeds the 1600 character limit.");
    senders.set(from, { account, token });
    const { sid, date, count } = keep({ from, to, body, direction: "out" });
    return [201, { sid, account_sid: account, from, to, body, status: "queued", num_segments: String(count), direction: "outbound-api", date_created: date, error_code: null, error_message: null }];
  }

  /** As if the person who received a text answered it. `from` is that person, `to` the app's number. */
  async function reply({ from, to, body }) {
    if (!isPhone(String(from)) || typeof to !== "string" || typeof body !== "string" || !body.trim()) return [422, { message: "from, to and body are required" }];
    const { sid } = keep({ from, to, body, direction: "in" });
    const word = body.trim().toUpperCase();
    if (STOP.includes(word)) stopped.add(`${to} ${from}`);
    if (START.includes(word)) stopped.delete(`${to} ${from}`);
    const url = webhooks.get(to);
    const sender = senders.get(to);
    if (!url || !sender) return [200, { sid, app: null, message: url ? "This number sent nothing since the restart: its token isn't known." : "No address for this number in TEXTS_WEBHOOKS." }];
    const params = { MessageSid: sid, AccountSid: sender.account, From: from, To: to, Body: body, NumMedia: "0", NumSegments: "1" };
    if (STOP.includes(word)) params.OptOutType = "STOP";
    if (START.includes(word)) params.OptOutType = "START";
    try {
      return [200, { sid, app: await post(url, params, signature(sender.token, url, params), localhost) }];
    } catch (error) {
      return [200, { sid, app: null, message: `${url} didn't answer: ${error.message}` }];
    }
  }

  return createServer(async (request, response) => {
    const answer = (status, body, type = "application/json") => {
      response.writeHead(status, { "Content-Type": `${type}; charset=utf-8`, "X-Content-Type-Options": "nosniff" });
      response.end(type === "application/json" ? JSON.stringify(body) : body);
    };
    try {
      const { pathname, searchParams } = new URL(request.url, "http://texts");
      const route = `${request.method} ${pathname}`;
      const account = /^POST \/2010-04-01\/Accounts\/(\w+)\/Messages\.json$/.exec(route)?.[1];
      if (account) return answer(...send(account, request.headers.authorization, new URLSearchParams(await read(request))));
      if (route === "GET /") return answer(200, readFileSync(new URL("page.html", import.meta.url)), "text/html");
      if (route === "GET /up") return answer(200, { ok: true });
      if (route === "GET /api/messages") {
        const phone = searchParams.get("phone");
        return answer(200, { messages: phone ? messages.filter(({ from, to }) => from === phone || to === phone) : messages });
      }
      // A page of another site can't send JSON here without asking first.
      const isJson = request.headers["content-type"]?.startsWith("application/json");
      if (route === "POST /api/replies" && isJson) return answer(...(await reply(JSON.parse(await read(request)))));
      if (route === "DELETE /api/messages") {
        messages = [];
        stopped.clear();
        return answer(200, { messages });
      }
      answer(404, { message: "Not found" });
    } catch (error) {
      answer(400, { message: error.message });
    }
  });
}

async function read(request) {
  let text = "";
  request.setEncoding("utf8");
  for await (const part of request) {
    text += part;
    if (text.length > MAX_BODY) throw new Error("Too large");
  }
  return text;
}

/** The status that the app answers. It sees the address as it is written, even when it is reached by another name. */
function post(address, params, signed, localhost) {
  const url = new URL(address);
  const isHere = ["localhost", "127.0.0.1"].includes(url.hostname);
  const body = new URLSearchParams(params).toString();
  const headers = { Host: url.host, "Content-Type": "application/x-www-form-urlencoded", "Content-Length": Buffer.byteLength(body), "X-Twilio-Signature": signed };
  const options = { hostname: isHere && localhost ? localhost : url.hostname, port: url.port, path: url.pathname + url.search, method: "POST", headers, timeout: 10_000 };
  return new Promise((resolve, reject) => {
    const call = (url.protocol === "https:" ? httpsRequest : httpRequest)(options, (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    call.on("timeout", () => call.destroy(new Error("too slow")));
    call.on("error", reject);
    call.end(body);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 8026);
  createApp({ webhooks: readWebhooks(process.env.WEBHOOKS), localhost: process.env.LOCALHOST }).listen(port, () => console.log(`Texts are caught on port ${port}`));
}
