/* RetKit UCC Export — окно «Создать письма?» во всех открытых вкладках UCC.
 *
 * Команду из студии забирает одна вкладка UCC, а человек может смотреть на другую — и
 * раньше окна не видел. Вопрос идёт через хранилище Tampermonkey во все вкладки, ответ
 * можно дать в любой; пишет в UCC по-прежнему только вкладка, которая взяла команду.
 */
const RetKitConfirmBus = (() => {
  const KEY = 'retkit.ucc.confirm';
  const ALIVE = 'retkit.ucc.confirm.alive';
  const LIVE_MS = 90000; // фоновой вкладке браузер даёт таймер раз в минуту

  /**
   * @param {{ gm:any, tab:string, show:(sum:object, answer:(yes:boolean)=>void)=>(()=>void),
   *   wait:(text:string)=>(()=>void), now?:()=>number, every?:Function, stopEvery?:Function, later?:Function }} o
   *   show рисует окно, wait — строку «готовлю»; оба возвращают функцию «убрать».
   */
  function make({ gm, tab, show, wait, now = Date.now, every = setInterval, stopEvery = clearInterval, later = setTimeout }) {
    let shown = null; // { id, hide }
    let mine = null; // { id, done }
    const hide = () => { try { shown?.hide(); } catch {} shown = null; };
    const answer = (id, yes) => {
      if (mine?.id === id) mine.done(yes);
      else gm.set(KEY, { id, state: yes ? 'yes' : 'no', by: tab, ts: now() });
      hide();
    };
    function draw(v) {
      if (shown?.id === v.id && shown.state === v.state) return;
      hide();
      if (v.state === 'prep') shown = { id: v.id, state: v.state, hide: wait(v.text || 'RetKit готовит список писем…') };
      if (v.state === 'ask') shown = { id: v.id, state: v.state, hide: show(v.sum, (yes) => answer(v.id, yes)) };
    }
    gm.on(KEY, (v, remote) => {
      if (!remote || !v?.id) return;
      if (v.state === 'yes' || v.state === 'no') { if (mine?.id === v.id) mine.done(v.state === 'yes'); if (shown?.id === v.id) hide(); return; }
      if (v.state === 'end') { if (shown?.id === v.id) hide(); return; }
      draw(v);
    });
    // Вкладку открыли или обновили, пока вопрос ждёт ответа в другой.
    const waiting = gm.get(KEY, null);
    if (waiting?.state === 'ask' && waiting.by !== tab && now() - (gm.get(ALIVE, 0) || 0) < LIVE_MS) draw(waiting);

    /** Начали готовить план: сразу видно, что UCC получил команду. Возвращает «закончили». */
    function preparing(text) {
      const v = { id: `${tab}-${now()}`, state: 'prep', text, by: tab, ts: now() };
      gm.set(KEY, v); draw(v);
      return () => { const cur = gm.get(KEY, null); if (cur?.id === v.id) gm.set(KEY, { id: v.id, state: 'end', by: tab, ts: now() }); if (shown?.id === v.id) hide(); };
    }
    /** Спросить человека во всех вкладках. 8 минут без ответа — «нет». */
    function ask(sum) {
      return new Promise((resolve) => {
        const v = { id: `${tab}-${now()}-ask`, state: 'ask', sum, by: tab, ts: now() };
        const beat = () => gm.set(ALIVE, now());
        beat();
        const timer = every(beat, 5000);
        mine = { id: v.id, done: (yes) => {
          if (mine?.id !== v.id) return;
          mine = null; stopEvery(timer); hide();
          gm.set(KEY, { id: v.id, state: 'end', by: tab, ts: now() });
          resolve(Boolean(yes));
        } };
        gm.set(KEY, v); draw(v);
        later(() => { if (mine?.id === v.id) mine.done(false); }, 8 * 60000);
      });
    }
    /** Вкладка закрывается — её вопрос больше некому выполнить. */
    function leave() { if (mine) mine.done(false); }
    return { ask, preparing, leave };
  }
  return { make, KEY, ALIVE };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = RetKitConfirmBus;
