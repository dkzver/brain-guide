import http from "node:http";

const PORT = Number(process.env.PORT || 10000);
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";
const WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET || "";
const MINI_APP_URL = process.env.MINI_APP_URL || "";
const APP_ORIGIN = process.env.APP_ORIGIN || "*";

const rules = {
  needs: /поесть|еда|вода|сон|отдох|устал|прогул|врач|здоров/i,
  small: /почт|позвон|написать|купить|оплат|ответить|убрать|заказать/i,
  distraction: /отвлека|соцсет|ютуб|телефон|лента|не могу сосредоточ/i
};

function organize(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  const parts = text.split(/\n+|(?<=[.!?])\s+/).map(x => x.trim()).filter(Boolean);
  const buckets = { main: [], small: [], needs: [], distraction: [] };
  for (const part of parts) {
    const category = Object.keys(rules).find(key => rules[key].test(part));
    buckets[category || "main"].push(part);
  }
  if (!buckets.main.length && buckets.small.length) buckets.main.push(buckets.small.shift());
  const nextStep = buckets.main[0] || buckets.small[0] || "Выбери одно действие, которое можно начать прямо сейчас";
  return { buckets, nextStep, createdAt: new Date().toISOString() };
}

function sendJson(res, status, data) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": APP_ORIGIN, "access-control-allow-methods": "GET,POST,OPTIONS", "access-control-allow-headers": "Content-Type,X-Telegram-Bot-Api-Secret-Token" });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 100_000) throw new Error("Request body too large");
  }
  return raw ? JSON.parse(raw) : {};
}

async function telegram(method, payload) {
  if (!BOT_TOKEN) throw new Error("Telegram bot is not configured");
  const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload)
  });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.description || "Telegram API error");
  return data;
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") return sendJson(res, 204, {});
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/health") {
    return sendJson(res, 200, { ok: true, service: "brain-guide-api", telegramConfigured: Boolean(BOT_TOKEN) });
  }

  if (req.method === "POST" && url.pathname === "/api/organize") {
    try {
      const body = await readBody(req);
      if (typeof body.text !== "string" || !body.text.trim()) return sendJson(res, 400, { error: "Поле text обязательно." });
      if (body.text.length > 12000) return sendJson(res, 413, { error: "Текст слишком длинный (максимум 12000 символов)." });
      return sendJson(res, 200, { ok: true, result: organize(body.text) });
    } catch {
      return sendJson(res, 400, { error: "Некорректный JSON." });
    }
  }

  if (req.method === "POST" && url.pathname === "/telegram/webhook") {
    if (!WEBHOOK_SECRET || req.headers["x-telegram-bot-api-secret-token"] !== WEBHOOK_SECRET) {
      return sendJson(res, 401, { error: "Unauthorized" });
    }
    try {
      const update = await readBody(req);
      const message = update.message;
      const chatId = message?.chat?.id;
      const text = message?.text?.trim();
      if (chatId && text && !text.startsWith("/")) {
        const result = organize(text);
        const summary = result
          ? `Я разобрал твоё сообщение.\n\nСледующий шаг: ${result.nextStep}\n\nОткрой приложение, чтобы продолжить работу со списком дел.`
          : "Напиши, что сейчас у тебя в голове — помогу выделить следующий шаг.";
        const replyMarkup = MINI_APP_URL ? { inline_keyboard: [[{ text: "Открыть приложение", web_app: { url: MINI_APP_URL } }]] } : undefined;
        await telegram("sendMessage", { chat_id: chatId, text: summary, ...(replyMarkup ? { reply_markup: replyMarkup } : {}) });
      } else if (chatId && text?.startsWith("/start")) {
        const replyMarkup = MINI_APP_URL ? { inline_keyboard: [[{ text: "Открыть приложение", web_app: { url: MINI_APP_URL } }]] } : undefined;
        await telegram("sendMessage", { chat_id: chatId, text: "Привет! Я помогу выгрузить мысли и выбрать следующий небольшой шаг. Просто отправь мне сообщение.", ...(replyMarkup ? { reply_markup: replyMarkup } : {}) });
      }
      return sendJson(res, 200, { ok: true });
    } catch (error) {
      console.error("Telegram webhook error:", error.message);
      return sendJson(res, 200, { ok: false });
    }
  }

  return sendJson(res, 404, { error: "Not found" });
});

server.listen(PORT, "0.0.0.0", () => console.log(`Brain Guide API listening on ${PORT}`));
