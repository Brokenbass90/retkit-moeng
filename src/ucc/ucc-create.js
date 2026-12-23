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
  const nameOf = (x) => (x && typeof x === 'object' ? x.name || x.title || x.short_name || '' : '');

  function make({ uccApi, getLocaleCatalog, pushInner, asList, uccUrl, envName, confirmPlan }) {
    async function recent(api, pages = 3) {
      const out = [];
      for (let p = 1; p <= pages; p += 1) {
        const list = asList(await api.get(`${API}?page=${p}&perpage=100&sort_order=descend&sort_by=updated_at`));
        out.push(...list);
        if (list.length < 100) break;
      }
      return out;
    }

    /** Что можно выбрать на стенде: бренды, компании, микросервисы, категории, отправители, пресеты, локали + готовые наборы из писем. */
    async function options({ env = 'int', brand_id } = {}) {
      const host = hostOf(env);
      const api = uccApi(host);
      const list = await recent(api, 3);
      const brands = new Map(); const companies = new Map(); const micro = new Map(); const combos = new Map();
      for (const t of list) {
        if (t.brand_id != null) brands.set(String(t.brand_id), nameOf(t.brand) || t.brand_name || brands.get(String(t.brand_id)) || '');
        if (t.company_id != null) companies.set(String(t.company_id), { name: nameOf(t.company) || t.company_name || companies.get(String(t.company_id))?.name || '', brand_id: t.brand_id });
        if (t.microservice_name) micro.set(t.microservice_name, (micro.get(t.microservice_name) || 0) + 1);
        const key = [t.brand_id, t.company_id, t.microservice_name, t.email_category_id, t.email_sender_id].join('|');
        if (!combos.has(key)) combos.set(key, { like: t.id, example: t.name, brand_id: t.brand_id, company_id: t.company_id ?? null, microservice_name: t.microservice_name, email_category_id: t.email_category_id, email_sender_id: t.email_sender_id, count: 0 });
        combos.get(key).count += 1;
      }
      const categories = asList(await api.get('/api/email/categories').catch(() => [])).map((c) => ({ id: c.id, name: nameOf(c) }));
      let senders = [];
      if (brand_id != null) {
        for (const url of [`/api/email/senders/?brand_id=${brand_id}`, '/api/email/senders']) {
          try { senders = asList(await api.get(url)).map((s) => ({ id: s.id, name: s.email || s.address || s.name || '', brand_id: s.brand_id })); if (senders.length) break; } catch {}
        }
      }
      let presets = [];
      try { presets = asList(await api.get('/api/email/presets?page=1&perpage=100&sort_order=descend&sort_by=updated_at')).map((p) => ({ id: p.id, name: p.name, brand_id: p.brand_id })); } catch {}
      const catalog = await getLocaleCatalog(host);
      return {
        env: envName(host), host,
        brands: [...brands].map(([id, name]) => ({ id, name })),
        companies: [...companies].map(([id, v]) => ({ id, ...v })),
        microservices: [...micro].sort((a, b) => b[1] - a[1]).map(([name]) => name),
        categories, senders, presets,
        locales: Object.keys(catalog).sort(),
        sets: [...combos.values()].sort((a, b) => b.count - a.count).slice(0, 25),
        note: 'Проще всего: like = id письма с нужными параметрами (из sets) — новое письмо возьмёт его бренд, компанию, микросервис, категорию, отправителя и пресет. Поля params переопределяют отдельные значения.',
      };
    }

    async function findByName(api, name) {
      const q = encodeURIComponent(name);
      for (const url of [`${API}?page=1&perpage=100&name=${q}`, `${API}?page=1&perpage=100&search=${q}`]) {
        try { const hit = asList(await api.get(url)).find((t) => t.name === name); if (hit) return hit; } catch {}
      }
      for (let p = 1; p <= 10; p += 1) {
        const list = asList(await api.get(`${API}?page=${p}&perpage=100&sort_order=descend&sort_by=updated_at`));
        const hit = list.find((t) => t.name === name);
        if (hit) return hit;
        if (list.length < 100) break;
      }
      return null;
    }

    async function pickDonor(api, like, params) {
      if (like != null && like !== '') {
        if (/^\d+$/.test(String(like))) return api.get(`${API}/${like}`);
        const hit = await findByName(api, String(like));
        if (!hit) throw new Error(`письмо-образец «${like}» не найдено`);
        return api.get(`${API}/${hit.id}`);
      }
      const list = await recent(api, 3);
      const same = (t) => (params.brand_id == null || String(t.brand_id) === String(params.brand_id))
        && (!params.microservice_name || t.microservice_name === params.microservice_name);
      const hit = list.find(same) || list.find((t) => params.brand_id == null || String(t.brand_id) === String(params.brand_id));
      if (!hit) throw new Error('не нашёл письмо-образец: укажите like (id письма с нужными параметрами) — ucc_options покажет наборы');
      return api.get(`${API}/${hit.id}`);
    }

    function cleanName(s) { return String(s || '').trim().replace(/\s+/g, '_').slice(0, 120); }

    /**
     * args: { env: 'int'|'prod', like?, params?: {brand_id, company_id, microservice_name, email_category_id, email_sender_id, preset_id},
     *         items: [{ name, locales: [{ code, subject, html }] }], dryRun? }
     */
    async function create(args = {}) {
      const host = hostOf(args.env);
      const env = envName(host);
      const api = uccApi(host);
      const items = (Array.isArray(args.items) ? args.items : []).map((it) => ({ name: cleanName(it.name), locales: (it.locales || []).map((l) => ({ code: String(l.code || '').toLowerCase(), subject: String(l.subject || ''), html: String(l.html || '') })).filter((l) => l.code && l.html) }));
      if (!items.length) throw new Error('нет писем (items)');
      for (const it of items) if (!it.name) throw new Error('у письма нет имени');
      const params = { ...(args.params || {}) };
      const donor = await pickDonor(api, args.like, params);
      const presetKey = presetKeyOf(donor);
      const base = {};
      for (const k of PARAM_KEYS) if (donor[k] != null) base[k] = donor[k];
      if (presetKey && donor[presetKey] != null) base[presetKey] = donor[presetKey];
      for (const k of PARAM_KEYS) if (params[k] != null && params[k] !== '') base[k] = params[k];
      if (params.preset_id != null && params.preset_id !== '') base[presetKey || 'preset_id'] = params.preset_id;
      const catalog = await getLocaleCatalog(host);

      // План: что создаём, что обновляем (имя уже есть), каких локалей нет в UCC.
      const plan = [];
      for (const it of items) {
        const exist = await findByName(api, it.name);
        const unknown = it.locales.filter((l) => catalog[l.code] == null).map((l) => l.code);
        plan.push({ ...it, exist: exist ? { id: exist.id, status: exist.status_id } : null, unknown });
      }
      const summary = {
        env, host, donor: { id: donor.id, name: donor.name },
        params: base,
        items: plan.map((p) => ({ name: p.name, action: p.exist ? `обновить #${p.exist.id}` : 'создать', locales: p.locales.map((l) => l.code), unknown: p.unknown })),
      };
      if (args.dryRun) return { dryRun: true, ...summary };

      const ok = await confirmPlan(summary);
      if (!ok) return { cancelled: true, ...summary };

      const results = [];
      for (const p of plan) {
        const r = { name: p.name, env };
        try {
          let id = p.exist?.id;
          if (!id) {
            const wanted = p.locales.map((l) => catalog[l.code]).filter((x) => x != null).map((locale_id) => ({ locale_id }));
            const body = { name: p.name, ...base, locales: wanted };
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
            id = created?.id ?? created?.data?.id ?? created?.template?.id ?? (await findByName(api, p.name))?.id;
            if (!id) throw new Error('UCC создал письмо, но не вернул id — найдите его по имени в UCC');
            r.created = true;
          }
          r.id = id;
          r.url = uccUrl(host, 'email', id);
          const pushed = await pushInner({ host, kind: 'email', id }, p.locales, { report: () => {}, ask: () => true, fromName: p.name });
          r.ok = pushed?.ok || []; r.failed = pushed?.failed || []; r.skipped = pushed?.skipped || []; r.warn = pushed?.warn || [];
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
