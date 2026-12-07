// Notion「謎解き予定」から、ページ用のデータとメンバー別の .ics を作って _site/ に出力する
// 実行: NOTION_API_KEY=ntn_xxx node scripts/build.mjs

import { mkdir, writeFile, copyFile, cp } from 'node:fs/promises';

const NOTION_DATABASE_ID = '371b37adbf34809ba194d9dfd55d8f2b';

// Notion 側のプロパティ名
const P = {
  title: '公演名',
  date: '日付',
  location: '場所',
  member: 'メンバー',
  group: '団体名',
  type: '形式',
  link: 'リンク',
  minutes: '所要時間（分）',
};

// 終了時刻も所要時間も無い予定の長さ（分）
const DEFAULT_MINUTES = 120;
const OUT = '_site';

const KEY = process.env.NOTION_API_KEY;
if (!KEY) {
  console.error('NOTION_API_KEY が設定されていません（リポジトリの Secrets に登録してください）');
  process.exit(1);
}

async function notion(path, method = 'GET', body) {
  const res = await fetch('https://api.notion.com/v1/' + path, {
    method,
    headers: {
      'Authorization': 'Bearer ' + KEY,
      'Notion-Version': '2022-06-28',
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`Notion エラー ${res.status}: ${await res.text()}`);
  return res.json();
}

function propValue(prop) {
  if (!prop) return '';
  switch (prop.type) {
    case 'title':        return prop.title.map(t => t.plain_text).join('');
    case 'rich_text':    return prop.rich_text.map(t => t.plain_text).join('');
    case 'select':       return prop.select ? prop.select.name : '';
    case 'multi_select': return prop.multi_select.map(o => o.name);
    case 'url':          return prop.url || '';
    case 'number':       return prop.number;
    default:             return '';
  }
}

function toEvent(page) {
  const props = page.properties;
  const date = props[P.date] && props[P.date].date;
  if (!date || !date.start) return null;
  return {
    id: page.id.replace(/-/g, ''),
    title: propValue(props[P.title]) || '無題の予定',
    start: date.start,
    end: date.end || '',
    allDay: !date.start.includes('T'),
    location: propValue(props[P.location]) || '',
    members: propValue(props[P.member]) || [],
    group: propValue(props[P.group]) || '',
    type: propValue(props[P.type]) || '',
    link: propValue(props[P.link]) || '',
    minutes: propValue(props[P.minutes]) || null,
  };
}

async function getMembers() {
  const db = await notion('databases/' + NOTION_DATABASE_ID);
  const prop = db.properties[P.member];
  if (!prop || prop.type !== 'multi_select') throw new Error(`「${P.member}」列が見つかりません`);
  return prop.multi_select.options.map(o => o.name);
}

async function getEvents() {
  const events = [];
  let cursor;
  do {
    const body = {
      page_size: 100,
      filter: { property: P.date, date: { is_not_empty: true } },
      sorts: [{ property: P.date, direction: 'ascending' }],
    };
    if (cursor) body.start_cursor = cursor;
    const data = await notion(`databases/${NOTION_DATABASE_ID}/query`, 'POST', body);
    for (const page of data.results) {
      const ev = toEvent(page);
      if (ev) events.push(ev);
    }
    cursor = data.has_more ? data.next_cursor : null;
  } while (cursor);
  return events;
}

// ---------------- iCalendar ----------------

const toUtc = d => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

function nextDay(ymd) {
  const d = new Date(ymd.slice(0, 10) + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

const esc = text => String(text)
  .replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

// 1行 75 バイトを超えたら折り返す（日本語対応）
function fold(line) {
  const out = [];
  let cur = '', bytes = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch);
    const limit = out.length === 0 ? 75 : 74;
    if (bytes + b > limit) { out.push(cur); cur = ''; bytes = 0; }
    cur += ch; bytes += b;
  }
  out.push(cur);
  return out.join('\r\n ');
}

function buildIcs(events, calName) {
  const stamp = toUtc(new Date());
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//nazotoki-calendar//JP',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:' + esc(calName),
  ];
  for (const ev of events) {
    lines.push('BEGIN:VEVENT', `UID:${ev.id}@nazotoki-calendar`, 'DTSTAMP:' + stamp);
    if (ev.allDay) {
      // 終日予定の DTEND は「翌日」を指定する決まり
      lines.push('DTSTART;VALUE=DATE:' + ev.start.slice(0, 10).replace(/-/g, ''));
      lines.push('DTEND;VALUE=DATE:' + nextDay(ev.end || ev.start));
    } else {
      const start = new Date(ev.start);
      const end = ev.end
        ? new Date(ev.end)
        : new Date(start.getTime() + (ev.minutes || DEFAULT_MINUTES) * 60000);
      lines.push('DTSTART:' + toUtc(start), 'DTEND:' + toUtc(end));
    }
    lines.push('SUMMARY:' + esc(ev.title));
    if (ev.location) lines.push('LOCATION:' + esc(ev.location));
    const desc = [];
    if (ev.group) desc.push('団体: ' + ev.group);
    if (ev.type) desc.push('形式: ' + ev.type);
    if (ev.members.length) desc.push('メンバー: ' + ev.members.join(', '));
    if (ev.link) desc.push(ev.link);
    if (desc.length) lines.push('DESCRIPTION:' + esc(desc.join('\n')));
    if (ev.link) lines.push('URL:' + ev.link);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

// ---------------- 出力 ----------------

// メンバー名 → ファイル名（日本語名をそのまま使わず、名前から決まる固定の文字列にする）
const fileKey = name => Buffer.from(name, 'utf8').toString('hex');

// 予定の最終日（日本時間）が今日以降か
function isUpcoming(ev, todayJst) {
  const last = ev.end || ev.start;
  const ymd = last.includes('T')
    ? new Date(new Date(last).getTime() + 9 * 3600e3).toISOString().slice(0, 10)
    : last.slice(0, 10);
  return ymd >= todayJst;
}

const [members, events] = await Promise.all([getMembers(), getEvents()]);
const todayJst = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

await mkdir(`${OUT}/ics`, { recursive: true });
await mkdir(`${OUT}/data`, { recursive: true });
await copyFile('index.html', `${OUT}/index.html`);
await copyFile('manifest.webmanifest', `${OUT}/manifest.webmanifest`);
await cp('icons', `${OUT}/icons`, { recursive: true });

const memberList = [];
for (const name of members) {
  const mine = events.filter(ev => ev.members.includes(name));
  const upcoming = mine.filter(ev => isUpcoming(ev, todayJst));
  const key = fileKey(name);
  await writeFile(`${OUT}/ics/${key}.ics`, buildIcs(upcoming, `謎解き予定（${name}）`));
  await writeFile(`${OUT}/ics/${key}-all.ics`, buildIcs(mine, `謎解き予定（${name}）`));
  memberList.push({ name, key, upcoming: upcoming.length, all: mine.length });
}

await writeFile(`${OUT}/data/data.json`, JSON.stringify({
  updatedAt: new Date().toISOString(),
  today: todayJst,
  members: memberList,
  events: events.map(({ minutes, ...rest }) => rest),
}));

console.log(`メンバー ${members.length} 人 / 予定 ${events.length} 件を出力しました`);
