/**
 * One translator for both extensions.
 *
 * What is compared here is what an extension does with a page: which paragraphs
 * it finds, where it puts the translation, what it breaks. Two different
 * engines would turn that into a comparison of engines, so both extensions are
 * answered by this server, after the same delay, with Chinese filler of about
 * the length a real translation has.
 *
 * Every answer to more than a label starts with `※` and four characters that
 * are its id, and `sources` says what that id was asked for. They come out of
 * the answer's own length, so the page is not measured wider than it would be.
 * A paragraph counts as translated when the text it holds was sent AND the
 * id that came back is on the screen, whichever extension put it there.
 *
 * OpenRead reaches it as an OpenAI-compatible API. The other one keeps its
 * default engine: Chrome is started with edge.microsoft.com mapped here.
 */
import { createServer } from 'node:http';
import { createServer as createTls } from 'node:https';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const DELAY_MS = 80;

const FILLER =
  '這是一段用來測量版面的中文內容它的長度接近真正的譯文讀者會在原文下方看到它並且可以對照兩種語言的說法';

/** Sixty-four characters: four of them are 24 bits of a hash. */
const DIGITS =
  '一二三四五六七八九十上下左右中大小多少天地人山水火木金土日月年春夏秋冬東西南北風雨雲雪花草樹鳥魚馬牛羊手足口目耳心力刀弓車門戶石田米衣';

const idOf = (raw) => {
  const hash = createHash('sha1').update(raw).digest();
  return [0, 1, 2, 3].map((i) => [...DIGITS][hash[i] % 64]).join('');
};

/** What an engine hands back as it came: `HTML`, `JavaScript`, `v2.1`. */
const isName = (text) =>
  !/\s/.test(text.trim()) &&
  /^[^\p{Ll}]*$|\p{Ll}\p{Lu}/u.test(text.trim()) &&
  !/[\u3040-\uffff]/.test(text);

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g;

/** About as many characters as a Chinese translation of `text` would have. */
function filler(text) {
  const cjk = (text.match(CJK) ?? []).length;
  const length = Math.max(
    2,
    Math.round(cjk * 0.85 + (text.length - cjk) * 0.32),
  );
  return FILLER.repeat(Math.ceil(length / FILLER.length)).slice(0, length);
}

export async function startStandIn() {
  /** id -> what was asked, as a reader would see it. */
  const sources = new Map();

  const answer = (raw) => {
    const plain = raw
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
    if (isName(plain)) return raw;
    const id = idOf(raw);
    const marked = plain.trim().length >= 12;
    sources.set(id, plain);
    // Tags and placeholders come back untouched, as a real engine returns them.
    let first = true;
    const out = raw
      .split(/(<[^>]*>|\[\[\s*\d+\s*\]\])/)
      .map((part, i) => {
        if (i % 2 === 1 || !/\p{L}/u.test(part)) return part;
        const mark = first && marked ? `※${id}` : '';
        first = false;
        return mark + filler(part).slice(mark.length);
      })
      .join('');
    return out;
  };

  const readBody = (req) =>
    new Promise((done) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => done(Buffer.concat(chunks).toString('utf8')));
    });
  const wait = () => new Promise((r) => setTimeout(r, DELAY_MS));

  const handler = async (req, res) => {
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      return res.end();
    }
    const path = new URL(req.url, 'http://x').pathname;
    const body = await readBody(req);
    if (path === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json', ...cors });
      return res.end(JSON.stringify({ data: [{ id: 'stand-in' }] }));
    }
    if (path === '/v1/chat/completions') {
      const content = answer(JSON.parse(body).messages.at(-1)?.content ?? '');
      await wait();
      res.writeHead(200, { 'content-type': 'text/event-stream', ...cors });
      res.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`,
      );
      return res.end('data: [DONE]\n\n');
    }
    if (path === '/translate/translatetext') {
      const texts = JSON.parse(body);
      await wait();
      res.writeHead(200, { 'content-type': 'application/json', ...cors });
      return res.end(
        JSON.stringify(
          texts.map((t) => ({
            translations: [
              {
                text: answer(typeof t === 'string' ? t : t.Text),
                to: 'zh-Hant',
              },
            ],
          })),
        ),
      );
    }
    res.writeHead(404, cors);
    res.end();
  };

  const listen = (server) =>
    new Promise((ready) =>
      server.listen(0, '127.0.0.1', () => ready(server.address().port)),
    );

  const dir = mkdtempSync(join(tmpdir(), 'realsites-tls-'));
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '2',
      '-subj',
      '/CN=edge.microsoft.com',
      '-keyout',
      join(dir, 'k.pem'),
      '-out',
      join(dir, 'c.pem'),
    ],
    { stdio: 'ignore' },
  );
  const http = createServer(handler);
  const tls = createTls(
    {
      key: readFileSync(join(dir, 'k.pem')),
      cert: readFileSync(join(dir, 'c.pem')),
    },
    handler,
  );
  return {
    sources,
    httpPort: await listen(http),
    tlsPort: await listen(tls),
    close: () => {
      http.close();
      tls.close();
    },
  };
}
