// The REAL server with stand-ins at the network edge (globalThis.fetch): WorkOS, Stripe, OpenRouter.
// A control port (55804) lets the walk pay, cancel, send late webhooks and queue DM replies.
import { createHmac, randomUUID } from 'crypto';
import { appendFileSync, writeFileSync, existsSync, readFileSync } from 'fs';

const A = process.env.A!,
  RUN = process.env.RUN!;
const { SignJWT, generateKeyPair, exportJWK } = await import(
  A + '/node_modules/jose/dist/webapi/index.js'
);
const json = (o: any, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
const log = (f: string, o: any) =>
  appendFileSync(RUN + '/' + f, JSON.stringify({ t: new Date().toISOString(), ...o }) + '\n');
const now = () => Math.floor(Date.now() / 1000);

// ---- state that survives a restart of this process
const SF = RUN + '/state.json';
const S: any = existsSync(SF)
  ? JSON.parse(readFileSync(SF, 'utf8'))
  : { users: {}, refresh: {}, customers: {}, subs: {}, pages: {}, jwk: null };
const save = () => writeFileSync(SF, JSON.stringify(S));

// ---- WorkOS
let priv: any, pubJwk: any;
{
  const { importJWK } = await import(A + '/node_modules/jose/dist/webapi/index.js');
  if (!S.jwk) {
    const kp = await generateKeyPair('RS256', { extractable: true });
    S.jwk = {
      priv: await exportJWK(kp.privateKey),
      pub: { ...(await exportJWK(kp.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' },
    };
    save();
  }
  priv = await importJWK(S.jwk.priv, 'RS256');
  pubJwk = S.jwk.pub;
}
const TTL = Number(process.env.WORKOS_TTL ?? 300);
async function tokens(u: any, sid = 'session_' + randomUUID().slice(0, 8)) {
  const access_token = await new SignJWT({ sid })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject(u.id)
    .setIssuer('https://api.workos.com/user_management/client_standin')
    .setIssuedAt()
    .setExpirationTime(now() + TTL)
    .sign(priv);
  const refresh_token = 'rt_' + randomUUID();
  S.refresh[refresh_token] = { uid: u.id, sid };
  save();
  return { access_token, refresh_token };
}
const userOf = (key: string) => {
  const [via, email] = [key.split(':')[0], key.split(':').slice(1).join(':')];
  S.users[email] ??= {
    object: 'user',
    id: 'user_' + randomUUID().replace(/-/g, '').slice(0, 24),
    email,
    first_name: via === 'google' ? 'Gina' : null,
    last_name: via === 'google' ? 'Example' : null,
    email_verified: true,
    profile_picture_url: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  save();
  return S.users[email];
};
async function workos(url: URL, init: any) {
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  log('workos.jsonl', { path: url.pathname, grant: body.grant_type });
  if (url.pathname.startsWith('/sso/jwks')) return json({ keys: [pubJwk] });
  if (url.pathname === '/user_management/authenticate') {
    if (body.grant_type === 'authorization_code') {
      const u = userOf(Buffer.from(body.code, 'base64url').toString());
      return json({
        user: u,
        organization_id: null,
        authentication_method: 'Password',
        ...(await tokens(u)),
      });
    }
    const r = S.refresh[body.refresh_token];
    if (!r) return json({ error: 'invalid_grant', error_description: 'used' }, 400);
    delete S.refresh[body.refresh_token];
    const u = Object.values(S.users).find((x: any) => x.id === r.uid) as any;
    return json({ user: u, organization_id: null, ...(await tokens(u, r.sid)) });
  }
  return json({ message: 'not found', code: 'entity_not_found' }, 404);
}

// ---- Stripe
const sub = (o: any) => ({
  object: 'subscription',
  status: 'active',
  cancel_at: null,
  cancel_at_period_end: false,
  current_period_end: now() + 30 * 86400,
  latest_invoice: null,
  items: { object: 'list', data: [{ price: { id: process.env.STRIPE_PRICE_ID } }] },
  ...o,
});
const list = (data: any[]) => json({ object: 'list', data, has_more: false, url: '/x' });
const gone = (id: string) =>
  json(
    {
      error: {
        type: 'invalid_request_error',
        code: 'resource_missing',
        message: 'No such object: ' + id,
      },
    },
    404,
  );
function stripeApi(url: URL, init: any) {
  const m = (init?.method ?? 'GET').toUpperCase(),
    p = url.pathname.replace('/v1/', '').split('/'),
    f = new URLSearchParams(String(init?.body ?? ''));
  log('stripe.jsonl', { m, path: url.pathname + url.search, body: Object.fromEntries(f) });
  if (p[0] === 'customers') {
    if (m === 'POST') {
      const c = {
        object: 'customer',
        id: 'cus_' + randomUUID().slice(0, 10),
        email: f.get('email'),
      };
      S.customers[c.id] = c;
      save();
      return json(c);
    }
    return S.customers[p[1]] ? json(S.customers[p[1]]) : gone(p[1]);
  }
  if (p[0] === 'subscriptions') {
    if (!p[1])
      return list(
        Object.values(S.subs).filter(
          (s: any) => s.customer === url.searchParams.get('customer') && s.status !== 'canceled',
        ),
      );
    const s = S.subs[p[1]];
    if (!s) return gone(p[1]);
    if (m === 'DELETE') {
      s.status = 'canceled';
      save();
    }
    return json(s);
  }
  if (p[0] === 'checkout') {
    if (p[2] && p[3] === 'expire') {
      const c = S.pages[p[2]];
      if (c.status !== 'open') return json({ error: { message: 'not open' } }, 400);
      c.status = 'expired';
      save();
      return json(c);
    }
    if (p[2]) return S.pages[p[2]] ? json(S.pages[p[2]]) : gone(p[2]);
    if (m === 'GET')
      return list(
        Object.values(S.pages).filter(
          (c: any) => c.customer === url.searchParams.get('customer') && c.status === 'open',
        ),
      );
    const id = 'cs_test_' + randomUUID().slice(0, 12);
    S.pages[id] = {
      object: 'checkout.session',
      id,
      status: 'open',
      created: now(),
      url: 'https://checkout.stripe.com/c/pay/' + id,
      customer: f.get('customer'),
      mode: 'subscription',
      success_url: f.get('success_url'),
      cancel_url: f.get('cancel_url'),
      metadata: { userId: f.get('metadata[userId]') },
      client_reference_id: null,
      subscription: null,
    };
    save();
    return json(S.pages[id]);
  }
  if (p[0] === 'billing_portal')
    return json({
      object: 'billing_portal.session',
      id: 'bps_1',
      url:
        'https://billing.stripe.com/p/session/x?customer=' +
        f.get('customer') +
        '&return_url=' +
        encodeURIComponent(f.get('return_url') ?? ''),
    });
  return gone(url.pathname);
}
async function webhook(type: string, object: any) {
  const body = JSON.stringify({
    id: 'evt_' + randomUUID().slice(0, 12),
    object: 'event',
    type,
    created: now(),
    api_version: '2024-06-20',
    data: { object },
    livemode: false,
  });
  const t = now(),
    sig = createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET!)
      .update(t + '.' + body)
      .digest('hex');
  const r = await realFetch('http://localhost:' + process.env.PORT + '/v1/billing/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': `t=${t},v1=${sig}` },
    body,
  });
  log('stripe.jsonl', { sent: type, status: r.status, answer: (await r.text()).slice(0, 200) });
}

// ---- the model: fills the request's own JSON schema, then puts the queued reply over it
let dmOnly = true;
let queue: any[] = [];
let delay = 600;
let fails = 0;
let mode = 'ok',
  modeLeft = 0; // 503|429|cut|cutsock|garbage|empty|refusal|filter|hang
function fill(s: any): any {
  if (!s) return null;
  if (s.anyOf) return s.anyOf.some((x: any) => x.type === 'null') ? null : fill(s.anyOf[0]);
  if (s.enum) return s.enum.includes('none') ? 'none' : s.enum[0];
  const ty = Array.isArray(s.type) ? (s.type.includes('null') ? 'null' : s.type[0]) : s.type;
  if (ty === 'object')
    return Object.fromEntries((s.required ?? []).map((k: string) => [k, fill(s.properties?.[k])]));
  if (ty === 'array') return [];
  if (ty === 'string') return '';
  if (ty === 'boolean') return false;
  if (ty === 'number' || ty === 'integer') return s.minimum ?? 0;
  return null;
}
async function model(url: URL, init: any) {
  if (/embeddings/.test(url.pathname))
    return json({ error: { message: 'no embeddings here' } }, 500);
  if (/\/models/.test(url.pathname)) return json({ data: [] });
  const b = JSON.parse(String(init?.body ?? '{}'));
  const rf = b.response_format?.json_schema;
  const isDm = Boolean(
    rf?.schema?.properties?.combat_transition || rf?.schema?.properties?.narration_segments,
  );
  const m0 = modeLeft > 0 || modeLeft < 0 ? mode : 'ok';
  const hit = m0 !== 'ok' && (isDm || !dmOnly);
  if (hit && modeLeft > 0) modeLeft--;
  if (hit) {
    log('model.jsonl', {
      isDm,
      schema: rf?.name,
      fault: m0,
      model: b.model,
      last: JSON.stringify(b.messages?.at(-1)?.content ?? '').slice(-300),
    });
    await new Promise((r) => setTimeout(r, m0 === 'hang' ? 600000 : Math.min(delay, 3000)));
    if (m0 === '503') return json({ error: { message: 'Service unavailable', code: 503 } }, 503);
    if (m0 === '402') return json({ error: { message: 'Insufficient credits', code: 402 } }, 402);
    if (m0 === 'garbage')
      return json({
        id: 'gen',
        model: b.model,
        choices: [
          {
            finish_reason: 'stop',
            message: { role: 'assistant', content: 'Sorry, as an AI model { "text": ' },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      });
    if (m0 === 'cut')
      return json({
        id: 'gen',
        model: b.model,
        choices: [
          {
            finish_reason: 'length',
            message: {
              role: 'assistant',
              content: '{"text":"You step into the square and the bell above you begins to',
            },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 8000 },
      });
    if (m0 === 'empty')
      return json({
        id: 'gen',
        model: b.model,
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '' } }],
        usage: { prompt_tokens: 10, completion_tokens: 0 },
      });
    if (m0 === 'refusal')
      return json({
        id: 'gen',
        model: b.model,
        choices: [
          {
            finish_reason: 'content_filter',
            message: { role: 'assistant', content: null, refusal: 'I cannot help with that.' },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      });
    if (m0 === 'softrefusal')
      return json({
        id: 'gen',
        model: b.model,
        choices: [
          {
            finish_reason: 'stop',
            message: { role: 'assistant', content: "I'm not able to continue with this content." },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      });
    if (m0 === 'cutsock')
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(
              new TextEncoder().encode(
                '{"id":"gen","choices":[{"message":{"content":"{\\"text\\":\\"You st',
              ),
            );
            setTimeout(() => c.error(new Error('socket closed')), 300);
          },
        }),
        { headers: { 'content-type': 'application/json' } },
      );
  }
  await new Promise((r, j) => {
    const t = setTimeout(r, delay);
    init?.signal?.addEventListener?.('abort', () => {
      clearTimeout(t);
      log('model.jsonl', { aborted: true, isDm });
      j(new DOMException('aborted', 'AbortError'));
    });
  });
  let o = rf?.schema ? fill(rf.schema) : null;
  let used: any = null;
  if (isDm) {
    if (fails > 0) {
      fails--;
      return json({ error: { message: 'stand-in fault' } }, 503);
    }
    used = queue.length
      ? queue.shift()
      : {
          text: 'The square is quiet for a moment. Somewhere above you a clock ticks, and stops.',
          options: ['Look around the square', 'Speak with Zdena', 'Walk to the river'],
        };
    o = { ...o, ...used };
    if ('narration_segments' in (rf.schema.properties ?? {}) && !o.narration_segments?.length)
      o.narration_segments = [{ type: 'dm', text: o.text }];
  }
  log('model.jsonl', {
    isDm,
    schema: rf?.name,
    keys: Object.keys(rf?.schema?.properties ?? {}),
    last: JSON.stringify(b.messages?.at(-1)?.content ?? '').slice(-1500),
    reply: used,
  });
  writeFileSync(RUN + '/lastprompt.json', JSON.stringify(b, null, 1));
  const content = o ? JSON.stringify(o) : 'The day in Hodinov began with a dream.';
  if (b.stream)
    return new Response(
      `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream' } },
    );
  return json({
    id: 'gen',
    model: b.model,
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  });
}

const realFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = (async (input: any, init: any = {}) => {
  const url = new URL(String(input?.url ?? input));
  if (input instanceof Request)
    init = { method: input.method, body: await input.clone().text(), ...init };
  if (url.host === 'api.workos.com') return workos(url, init);
  if (url.host === 'api.stripe.com') return stripeApi(url, init);
  if (/openrouter\.ai|googleapis\.com/.test(url.host)) return model(url, init);
  if (/^(localhost|127\.0\.0\.1)$/.test(url.hostname) && url.port !== '9')
    return realFetch(input, init);
  log('blocked.jsonl', { url: url.host + url.pathname });
  throw new Error('blocked ' + url.host);
}) as any;

// ---- control port
Bun.serve({
  port: 55804,
  hostname: '127.0.0.1',
  async fetch(req) {
    const u = new URL(req.url),
      g = (k: string) => u.searchParams.get(k);
    const H = { 'access-control-allow-origin': '*' };
    const ok = (o: any = {}) => new Response(JSON.stringify(o), { headers: H });
    if (u.pathname === '/replies') {
      queue = await req.json();
      return ok({ n: queue.length });
    }
    if (u.pathname === '/queue') return ok(queue);
    if (u.pathname === '/model') {
      if (g('delay')) delay = Number(g('delay'));
      if (g('fails')) fails = Number(g('fails'));
      if (g('mode')) {
        mode = g('mode')!;
        modeLeft = Number(g('n') ?? -1);
        if (mode === 'ok') modeLeft = 0;
      }
      if (g('dm')) dmOnly = g('dm') === '1';
      return ok({ delay, fails, mode, modeLeft });
    }
    if (u.pathname === '/page') return ok(S.pages[g('cs')!] ?? null);
    if (u.pathname === '/pay') {
      const c = S.pages[g('cs')!];
      if (!c || c.status !== 'open') return ok({ error: 'not open' });
      const s = sub({ id: 'sub_' + randomUUID().slice(0, 10), customer: c.customer });
      S.subs[s.id] = s;
      c.status = 'complete';
      c.payment_status = 'paid';
      c.subscription = s.id;
      save();
      setTimeout(
        async () => {
          await webhook('customer.subscription.created', s);
          await webhook('checkout.session.completed', c);
          await webhook('customer.subscription.updated', s);
        },
        Number(g('late') ?? 0),
      );
      return ok({ success_url: c.success_url });
    }
    if (u.pathname === '/cancel') {
      const s = Object.values(S.subs).find(
        (x: any) => x.customer === g('customer') && x.status === 'active',
      ) as any;
      if (g('now')) {
        s.status = 'canceled';
        save();
        await webhook('customer.subscription.deleted', s);
      } else {
        s.cancel_at_period_end = true;
        s.cancel_at = s.current_period_end;
        save();
        await webhook('customer.subscription.updated', s);
      }
      return ok(s);
    }
    if (u.pathname === '/hook') {
      const o = await req.json();
      await webhook(o.type, o.object);
      return ok({});
    }
    if (u.pathname === '/subs') return ok(S.subs);
    if (u.pathname === '/setsub') {
      const s = Object.values(S.subs)[0] as any;
      s.status = g('status');
      save();
      await webhook('customer.subscription.updated', s);
      return ok(s);
    }
    if (u.pathname === '/dropRefresh') {
      S.refresh = {};
      save();
      return ok({});
    }
    return new Response('?', { status: 404 });
  },
});

await import(A + '/server-bun/src/index.ts');
