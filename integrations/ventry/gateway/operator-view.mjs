const names = { ecc:'ECC', repomix:'Repomix', playwright:'Playwright', maestro:'Maestro', sentry:'Sentry Toolkit' };
const states = {
  available:'Каталог доступен', partial:'Каталог неполный',
  unavailable:'Каталог недоступен', 'not-configured':'Не настроен',
};
const esc = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function engineRow(row) {
  const count = row.expected === null ? '—' :
    (row.discovered === null ? '—' : row.discovered) + ' / ' + row.expected;
  return '<li class="engine"><div><h2>'+esc(names[row.id])+'</h2><p class="state '+esc(row.state)+'">'+esc(states[row.state])+'</p></div><div class="count"><strong>'+esc(count)+'</strong><span>Инструменты</span></div></li>';
}

export function renderPanel(report = null, failed = false) {
  const rows = report?.engines ?? [];
  const available = rows.filter(r=>r.state==='available').length;
  const partial = rows.filter(r=>r.state==='partial').length;
  const missing = rows.filter(r=>r.state==='unavailable'||r.state==='not-configured').length;
  const heading = failed ? 'Шлюз недоступен' : report ? 'Каталоги движков' : 'Диагностика шлюза';
  const content = failed ?
    '<p class="notice" role="alert">Не удалось получить подтверждённый отчёт. Проверьте HTTPS, срок токена и доступность операторского маршрута. Результаты предыдущей проверки не отображаются.</p>' :
    report ? '<div class="summary"><div><strong>'+available+'</strong><span>Доступны</span></div><div><strong>'+partial+'</strong><span>Неполные</span></div><div><strong>'+missing+'</strong><span>Недоступны / не настроены</span></div></div><p class="time">Отчёт сформирован: '+esc(report.generatedAt)+'</p><ul class="engines">'+rows.map(engineRow).join('')+'</ul>' :
    '<p class="notice">Запустите проверку, чтобы получить текущий каталог пяти движков. До первого запроса состояние неизвестно.</p>';
  return '<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>Ventry Operator Console</title><style>'+
    ' :root{color-scheme:dark;--bg:#000;--panel:#101113;--line:#30333a;--fg:#f0f2f6;--muted:#a9b0bc;--accent:#a9c5ff;--green:#a4d8bc;--amber:#e5c28b;font:15px/1.5 system-ui,sans-serif}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg)}main{max-width:760px;margin:auto;padding:20px 20px 38px}header{display:flex;justify-content:space-between;align-items:center;gap:12px;padding-bottom:18px;border-bottom:1px solid var(--line);font-size:13px;color:var(--muted)}header strong{color:var(--fg);font-size:16px}h1{font-size:clamp(28px,6vw,42px);line-height:1.1;letter-spacing:-.04em;margin:28px 0 12px}p{margin:0 0 12px;color:var(--muted);overflow-wrap:anywhere}a{color:var(--accent);text-decoration:none;display:inline-flex;align-items:center;min-height:44px;padding:10px 14px;border:1px solid var(--line);border-radius:8px}a:focus-visible{outline:2px solid var(--accent);outline-offset:3px}a:hover{text-decoration:underline}.primary{background:var(--fg);color:var(--bg);border-color:var(--fg);font-weight:650}.actions{display:flex;gap:8px;flex-wrap:wrap;margin:20px 0}.summary{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));border:1px solid var(--line);border-radius:10px;background:var(--panel)}.summary>div{padding:14px;min-width:0;border-right:1px solid var(--line)}.summary>div:last-child{border:0}.summary strong{font-size:30px;font-weight:650;display:block;font-variant-numeric:tabular-nums}.summary span,.count span{display:block;color:var(--muted);font-size:12px;overflow-wrap:anywhere}.time{font-size:12px;margin:12px 0}.engines{list-style:none;padding:0;margin:0;border-top:1px solid var(--line)}.engine{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:17px 0;border-bottom:1px solid var(--line);min-width:0}.engine h2{font-size:18px;margin:0 0 4px;overflow-wrap:anywhere}.state{font-size:13px;margin:0}.available{color:var(--green)}.partial,.unavailable{color:var(--amber)}.count{min-width:86px;text-align:right}.count strong{font-variant-numeric:tabular-nums;font-size:19px}.notice{border-left:3px solid var(--accent);background:var(--panel);padding:16px}.foot{margin-top:24px;padding-top:14px;border-top:1px solid var(--line);font-size:13px}@media(max-width:380px){main{padding:16px}.summary>div{padding:10px}.summary strong{font-size:25px}header{flex-wrap:wrap}}'+
    '</style></head><body><main><header><strong>Ventry Operator</strong><span>Приватный локальный контур</span></header><h1>'+heading+'</h1><p>Только чтение. Доступность каталога не означает успешный запуск инструментов.</p><div class="actions"><a class="primary" href="/status">'+(report||failed?'Обновить отчёт':'Проверить движки')+'</a>'+(report||failed?'<a href="/">На главную</a>':'')+'</div>'+content+'<p class="foot">Снимок обновляется по запросу; успешный результат может повторно использоваться до 10 секунд. Сам шлюз может использовать свой кэш каталога. Никаких внешних скриптов, записи памяти или выполнения задач.</p></main></body></html>';
}
