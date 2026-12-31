/* RetKit UCC Export — создание писем в UCC пакетом (команды агента options / create_templates).
 *
 * Как создаётся письмо: копией письма-образца (POST <api>/<образец>/copy — тот же
 * вызов, что кнопка «Copy» в UCC и служебная копия для тестов) с новым именем и
 * параметрами; не вышло — прямым созданием (POST /api/email/templates). Дальше —
 * обычная заливка: недостающие локали + в каждую код и Subject (pushInner).
 * Письмо с таким же именем на стенде уже есть — не создаём второе, а обновляем его.
 * «Set as Ready» не нажимаем никогда. Перед записью — одно окно на весь пакет.
 */
(function uccCreateModule(root) {
  const API = '/api/email/templates';
  const PARAM_KEYS = ['brand_id', 'company_id', 'microservice_name', 'email_category_id', 'email_sender_id'];
  const presetKeyOf = (tpl) => Object.keys(tpl || {}).find((k) => /preset/i.test(k) && /_id$/.test(k)) || '';
  const hostOf = (env) => (String(env || 'int').toLowerCase() === 'prod' ? 'ucc.iqoption.com' : 'ucc.int.iqoption.com');
  const nameOf = (x) => (x && typeof x === 'object' ? x.name || x.title || x.Title || x.Name || x.short_name || '' : '');
  const STATUS = { 1: 'Draft', 3: 'Ready' };
  const DICT_KINDS = [['companies', /compan/i], ['microservices', /micro-?_?service/i], ['categories', /categor/i], ['brands', /brand/i]];
  const kindOf = (key) => DICT_KINDS.find(([, re]) => re.test(String(key || '')))?.[0] || '';

  /** Справочники из ответа UCC (/api/init и списки фильтров): вид списка — по имени поля или адреса. */
  function collectDicts(value, key, out, brandId = null, depth = 0) {
    if (!value || typeof value !== 'object' || depth > 5) return;
    if (Array.isArray(value)) {
      const kind = kindOf(key);
      for (const x of value) {
        if (kind === 'microservices') {
          const name = typeof x === 'string' ? x : x?.Name || x?.name || '';
          if (name) out.microservices.set(name, (typeof x === 'object' && (x.Title || x.title)) || out.microservices.get(name) || '');
          continue;
        }
        if (!x || typeof x !== 'object') continue;
        const id = x.id ?? x.Id;
        if (kind && id != null && nameOf(x)) {
          const prev = out[kind].get(String(id)) || {};
          const own = x.brand_id ?? (kind === 'companies' ? brandId : null) ?? prev.brand_id ?? null;
          out[kind].set(String(id), { id, name: nameOf(x), ...(kind === 'companies' ? { brand_id: own } : {}) });
        }
        const inner = kind === 'brands' && id != null ? id : brandId;
        for (const [k, v] of Object.entries(x)) if (v && typeof v === 'object') collectDicts(v, k, out, inner, depth + 1);
      }
      return;
    }
    for (const [k, v] of Object.entries(value)) if (v && typeof v === 'object') collectDicts(v, /^(data|items|results|list)$/.test(k) ? key : k, out, brandId, depth + 1);
  }

  function make({ uccApi, getLocaleCatalog, pushInner, asList, uccUrl, envName, confirmPlan, pageApiUrls = () => [] }) {
    async function recent(api, pages = 3) {
      const out = [];
      for (let p = 1; p <= pages; p += 1) {
        const list = asList(await api.get(`${API}?page=${p}&perpage=100&sort_order=descend&sort_by=updated_at`));
        out.push(...list);
        if (list.length < 100) break;
      }
      return out;
    }

    async function sendersOf(api, brand_id) {
      for (const url of [`/api/email/senders/?brand_id=${brand_id}`, '/api/email/senders']) {
        try {
          const list = asList(await api.get(url)).map((s) => ({ id: s.id, name: [s.email || s.address || '', s.name || ''].filter(Boolean).join(' · '), brand_id: s.brand_id ?? null }))
            .filter((s) => s.brand_id == null || String(s.brand_id) === String(brand_id));
          if (list.length) return list;
        } catch {}
      }
      return [];
    }

    /** Полные справочники стенда: /api/init + те же адреса, из которых страница UCC наполняет свои фильтры. */
    async function dictionaries(api, host) {
      const out = { brands: new Map(), companies: new Map(), microservices: new Map(), categories: new Map() };
      const urls = ['/api/init', '/api/email/categories', ...pageApiUrls(host).filter((u) => kindOf(u.split('?')[0]))];
      await Promise.all([...new Set(urls)].slice(0, 12).map(async (url) => {
        try { collectDicts(await api.get(url), url.split('?')[0].split('/').pop(), out); } catch {}
      }));
      return out;
    }

    const dictCache = {};
    async function dictionariesOnce(api, host) {
      dictCache[host] = dictCache[host] || await dictionaries(api, host);
      return dictCache[host];
    }
    /** Параметры словами — для окна подтверждения (человек не обязан знать id). */
    function labelsOf(dict, base) {
      const name = (kind, id) => (id == null ? '' : dict[kind].get(String(id))?.name || `#${id}`);
      return { brand: name('brands', base.brand_id), company: name('companies', base.company_id), category: name('categories', base.email_category_id) };
    }

    /**
     * Что можно выбрать на стенде: бренды, компании, микросервисы, категории, отправители (brand_id), пресеты,
     * локали + готовые наборы из писем. only: 'senders' — быстро, только отправители бренда.
     */
    async function options({ env = 'int', brand_id, only } = {}) {
      const host = hostOf(env);
      const api = uccApi(host);
      if (only === 'senders') return { env: envName(host), brand_id, senders: brand_id == null ? [] : await sendersOf(api, brand_id) };
      const [list, dict, catalog, presetList, senders] = await Promise.all([
        recent(api, 3), dictionariesOnce(api, host), getLocaleCatalog(host),
        api.get('/api/email/presets?page=1&perpage=100&sort_order=descend&sort_by=updated_at').then(asList).catch(() => []),
        brand_id != null ? sendersOf(api, brand_id) : [],
      ]);
      const micro = new Map(); const combos = new Map();
      // Письма дополняют справочники: чего нет в списках стенда, но уже используется.
      for (const t of list) {
        if (t.brand_id != null && !dict.brands.get(String(t.brand_id))?.name) dict.brands.set(String(t.brand_id), { id: t.brand_id, name: nameOf(t.brand) || t.brand_name || '' });
        if (t.company_id != null) {
          const known = dict.companies.get(String(t.company_id));
          dict.companies.set(String(t.company_id), { id: t.company_id, name: known?.name || nameOf(t.company) || t.company_name || '', brand_id: known?.brand_id ?? t.brand_id ?? null });
        }
        const service = t.microservice_name || t.microservice?.Name || '';
        if (service) {
          micro.set(service, (micro.get(service) || 0) + 1);
          if (!dict.microservices.get(service)) dict.microservices.set(service, t.microservice?.Title || '');
        }
        const key = [t.brand_id, t.company_id, service, t.email_category_id, t.email_sender_id].join('|');
        if (!combos.has(key)) combos.set(key, { like: t.id, example: t.name, brand_id: t.brand_id, company_id: t.company_id ?? null, microservice_name: service, email_category_id: t.email_category_id, email_sender_id: t.email_sender_id, count: 0 });
        combos.get(key).count += 1;
      }
      const byName = (a, b) => String(a.name).localeCompare(String(b.name));
      const services = [...dict.microservices.keys()].sort((a, b) => (micro.get(b) || 0) - (micro.get(a) || 0) || a.localeCompare(b));
      return {
        env: envName(host), host,
        brands: [...dict.brands.values()].sort(byName),
        companies: [...dict.companies.values()].sort(byName),
        microservices: services,
        microserviceTitles: Object.fromEntries(services.filter((n) => dict.microservices.get(n)).map((n) => [n, dict.microservices.get(n)])),
        categories: [...dict.categories.values()].sort(byName),
        senders, presets: presetList.map((p) => ({ id: p.id, name: p.name, brand_id: p.brand_id ?? null })),
        locales: Object.keys(catalog).sort(),
        sets: [...combos.values()].sort((a, b) => b.count - a.count).slice(0, 25),
        note: 'Проще всего: like = id письма с нужными параметрами (из sets) — новое письмо возьмёт его бренд, компанию, микросервис, категорию, отправителя и пресет. Поля params переопределяют отдельные значения, null — «без значения». Новое письмо — всегда Draft.',
      };
    }

    const serviceOf = (t) => t?.microservice_name || t?.microservice?.Name || '';
    /**
     * Все письма стенда с этим именем. Имя в UCC не уникально: «fraud» есть у десятков брендов
     * и компаний, поэтому какое из них «то самое», решает sameMail. cache — на один вызов create.
     */
    async function findByName(api, name, cache = {}) {
      const exact = (list) => list.filter((t) => t.name === name);
      const q = String(name).toLowerCase();
      for (const key of ['name', 'search']) {
        try {
          const list = asList(await api.get(`${API}?page=1&perpage=100&${key}=${encodeURIComponent(name)}`));
          // Стенд понял фильтр — значит, лишних имён в ответе нет и страница одна.
          if (list.length && list.length < 100 && list.every((t) => String(t.name || '').toLowerCase().includes(q)) && exact(list).length) return exact(list);
        } catch {}
      }
      if (!cache.all) {
        cache.all = [];
        for (let page = 1; page <= 60; page += 5) {
          const lists = await Promise.all([0, 1, 2, 3, 4].map((i) => api.get(`${API}?page=${page + i}&perpage=100&sort_order=descend&sort_by=updated_at`).then(asList)));
          for (const list of lists) cache.all.push(...list);
          if (lists.some((list) => list.length < 100)) break;
        }
      }
      const seen = new Set();
      return exact(cache.all).filter((t) => !seen.has(t.id) && seen.add(t.id));
    }
    /** То же письмо: совпали и бренд, и компания, и микросервис. */
    const sameMail = (t, base) => ['brand_id', 'company_id'].every((k) => String(t[k] ?? '') === String(base[k] ?? '')) && serviceOf(t) === String(base.microservice_name || '');

    async function pickDonor(api, like, params) {
      if (like != null && like !== '') {
        if (/^\d+$/.test(String(like))) return api.get(`${API}/${like}`);
        const hits = await findByName(api, String(like));
        const hit = hits.find((t) => params.brand_id != null && String(t.brand_id) === String(params.brand_id)) || hits[0];
        if (!hit) throw new Error(`письмо-образец «${like}» не найдено`);
        return api.get(`${API}/${hit.id}`);
      }
      const list = await recent(api, 3);
      // Самое похожее письмо: бренд обязателен, дальше — сколько параметров совпало.
      const score = (t) => PARAM_KEYS.filter((k) => params[k] != null && String(t[k]) === String(params[k])).length;
      const hit = list.filter((t) => params.brand_id == null || String(t.brand_id) === String(params.brand_id)).sort((a, b) => score(b) - score(a))[0]
        || (params.brand_id != null && params.email_sender_id != null && params.microservice_name ? list[0] : null);
      if (!hit) throw new Error('не нашёл письмо-образец: укажите like (id письма с нужными параметрами) — ucc_options покажет наборы');
      return api.get(`${API}/${hit.id}`);
    }

    function cleanName(s) { return String(s || '').trim().replace(/\s+/g, '_').slice(0, 120); }

    /**
     * args: { env: 'int'|'prod', like?, params?: {brand_id, company_id, microservice_name, email_category_id, email_sender_id, preset_id},
     *         items: [{ name, locales: [{ code, subject, html }], params?: { microservice_name } }], dryRun? }
     * microservice_name письма важнее общего. Письмо обновляется, только если совпали имя, бренд, компания и микросервис.
     */
    async function create(args = {}, confirm = confirmPlan) {
      const host = hostOf(args.env);
      const env = envName(host);
      const api = uccApi(host);
      const items = (Array.isArray(args.items) ? args.items : []).map((it) => ({ name: cleanName(it.name), locales: (it.locales || []).map((l) => ({ code: String(l.code || '').toLowerCase(), subject: String(l.subject || ''), html: String(l.html || '') })).filter((l) => l.code && l.html), service: String(it.params?.microservice_name || '') }));
      if (!items.length) throw new Error('нет писем (items)');
      for (const it of items) if (!it.name) throw new Error('у письма нет имени');
      // Из окна студии id приходят строкой («5»), а UCC ждёт число.
      const params = Object.fromEntries(Object.entries(args.params || {}).map(([k, v]) => [k, /_id$/.test(k) && typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v]));
      // Свой микросервис у каждого письма: общий тогда необязателен.
      if (!params.microservice_name && items.every((it) => it.service)) params.microservice_name = items[0].service;
      const donor = await pickDonor(api, args.like, params);
      const presetKey = presetKeyOf(donor);
      const base = {};
      for (const k of PARAM_KEYS) if (donor[k] != null) base[k] = donor[k];
      if (presetKey && donor[presetKey] != null) base[presetKey] = donor[presetKey];
      const has = (k) => params[k] !== undefined && params[k] !== '';
      // Другой бренд — компания, отправитель и пресет образца к нему не относятся.
      if (has('brand_id') && String(params.brand_id) !== String(donor.brand_id)) for (const k of ['company_id', 'email_sender_id', presetKey]) delete base[k];
      for (const k of PARAM_KEYS) if (has(k)) base[k] = params[k]; // null — «без компании»
      if (has('preset_id')) base[presetKey || 'preset_id'] = params.preset_id;
      for (const k of Object.keys(base)) if (base[k] === null && donor[k] == null) delete base[k]; // у образца этого и так нет
      const lost = [['brand_id', 'бренд'], ['microservice_name', 'микросервис'], ['email_sender_id', 'отправитель']].filter(([k]) => base[k] == null || base[k] === '').map(([, t]) => t);
      if (lost.length) throw new Error(`не выбрано: ${lost.join(', ')}`);
      const catalog = await getLocaleCatalog(host);

      // План: что создаём, что обновляем (имя уже есть), каких локалей нет в UCC.
      const plan = [];
      const cache = {};
      for (const it of items) {
        const own = { ...base, microservice_name: it.service || base.microservice_name };
        const named = await findByName(api, it.name, cache);
        const hits = named.filter((t) => sameMail(t, own));
        if (hits.length > 1) throw new Error(`писем «${it.name}» с такими же брендом, компанией и микросервисом несколько: ${hits.map((t) => `#${t.id}`).join(', ')} — дайте своему другое имя`);
        const exist = hits[0];
        const unknown = it.locales.filter((l) => catalog[l.code] == null).map((l) => l.code);
        plan.push({ ...it, base: own, namesakes: named.length - hits.length, exist: exist ? { id: exist.id, status: exist.status_id } : null, unknown });
      }
      const seen = new Set();
      for (const p of plan) { if (seen.has(p.name)) throw new Error(`два письма с одним именем «${p.name}»`); seen.add(p.name); }
      const summary = {
        env, host, donor: { id: donor.id, name: donor.name },
        params: base,
        labels: labelsOf(await dictionariesOnce(api, host), base),
        items: plan.map((p) => ({ name: p.name, microservice: p.base.microservice_name, namesakes: p.namesakes, action: p.exist ? `обновить #${p.exist.id}` : 'создать', ...(p.exist ? { id: p.exist.id, status: STATUS[p.exist.status] || String(p.exist.status ?? ''), url: uccUrl(host, 'email', p.exist.id) } : {}), locales: p.locales.map((l) => l.code), unknown: p.unknown })),
      };
      if (args.dryRun) return { dryRun: true, ...summary };

      const ok = await confirm(summary);
      if (!ok) return { cancelled: true, ...summary };

      const results = [];
      for (const p of plan) {
        const r = { name: p.name, env };
        try {
          let id = p.exist?.id;
          if (!id) {
            const wanted = p.locales.map((l) => catalog[l.code]).filter((x) => x != null).map((locale_id) => ({ locale_id }));
            const body = { name: p.name, ...p.base, locales: wanted };
            const attempts = [
              () => api.send('POST', `${API}/${donor.id}/copy`, body),
              () => api.send('POST', `${API}/${donor.id}/copy`, { ...body, locales: (donor.locales || []).map((l) => ({ locale_id: l.locale_id })) }),
              () => api.send('POST', API, body),
            ];
            const errors = [];
            let created = null;
            for (const go of attempts) {
              try { created = await go(); break; } catch (error) { errors.push(error.message); }
            }
            if (!created && errors.length === attempts.length) throw new Error(`UCC не создал письмо: ${errors.join(' | ')}`);
            id = created?.id ?? created?.data?.id ?? created?.template?.id ?? (await findByName(api, p.name)).find((t) => sameMail(t, p.base))?.id;
            if (!id) throw new Error('UCC создал письмо, но не вернул id — найдите его по имени в UCC');
            r.created = true;
          }
          r.id = id;
          r.url = uccUrl(host, 'email', id);
          const pushed = await pushInner({ host, kind: 'email', id }, p.locales, { report: () => {}, ask: () => true, fromName: p.name });
          r.ok = pushed?.ok || []; r.failed = pushed?.failed || []; r.skipped = pushed?.skipped || []; r.warn = pushed?.warn || [];
          // Что получилось на самом деле: статус, параметры, лишние локали образца.
          try {
            const now = await api.get(`${API}/${id}`);
            r.status = STATUS[now.status_id] || String(now.status_id ?? '');
            if (r.created) {
              const mine = new Set(p.locales.map((l) => String(catalog[l.code])));
              const extra = (now.locales || []).filter((l) => !mine.has(String(l.locale_id))).map((l) => String(l.locale?.short_name || l.locale_id).toLowerCase());
              if (extra.length) r.extraLocales = extra;
              const differ = PARAM_KEYS.filter((k) => k in p.base && now[k] !== undefined && String(now[k] ?? '') !== String(p.base[k] ?? ''));
              if (differ.length) r.paramsDiffer = differ.map((k) => `${k}: в UCC ${now[k]}, просили ${p.base[k]}`);
            }
          } catch {}
        } catch (error) {
          r.error = error?.message || String(error);
        }
        results.push(r);
      }
      return { env, donor: summary.donor, params: base, results, note: '«Set as Ready» не нажимался — статус меняет человек.' };
    }

    return { options, create, hostOf, presetKeyOf };
  }

  root.RetKitUccCreate = { make, hostOf, presetKeyOf };
})(typeof window !== 'undefined' ? window : globalThis);
