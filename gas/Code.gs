// ============================================================
//  謎解き予定 → カレンダー追加（GitHub Pages 用の中継 GAS）
//  ・Notion のキーは「スクリプト プロパティ」の NOTION_API_KEY に保存
//  ・ページから呼ばれる URL:
//      ?action=members                     … メンバー一覧（JSON）
//      ?action=events&member=はやと&past=0 … 予定一覧（JSON・画面の確認用）
//      ?action=ics&member=はやと&past=0    … カレンダー追加用 .ics ファイル
// ============================================================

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
const TIMEZONE = 'Asia/Tokyo';


function doGet(e) {
  const p = (e && e.parameter) || {};
  try {
    if (p.action === 'members') {
      return json({ members: getMembers() });
    }
    if (p.action === 'events') {
      return json({ events: getEvents(p.member, p.past === '1') });
    }
    if (p.action === 'ics') {
      const events = getEvents(p.member, p.past === '1');
      return ContentService.createTextOutput(buildIcs(events))
        .setMimeType(ContentService.MimeType.ICAL)
        .downloadAsFile('nazotoki.ics');
    }
    return json({ error: 'action が不正です' });
  } catch (err) {
    return json({ error: String((err && err.message) || err) });
  }
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}


// ---------------- Notion ----------------

function notion(path, method, body) {
  const key = PropertiesService.getScriptProperties().getProperty('NOTION_API_KEY');
  if (!key) throw new Error('スクリプト プロパティ NOTION_API_KEY が未設定です');
  const options = {
    method: method,
    headers: {
      'Authorization': 'Bearer ' + key,
      'Notion-Version': '2022-06-28',
      'Content-Type': 'application/json',
    },
    muteHttpExceptions: true,
  };
  if (body) options.payload = JSON.stringify(body);
  const res = UrlFetchApp.fetch('https://api.notion.com/v1/' + path, options);
  if (res.getResponseCode() !== 200) {
    throw new Error('Notion エラー ' + res.getResponseCode() + ': ' + res.getContentText());
  }
  return JSON.parse(res.getContentText());
}

function getMembers() {
  const db = notion('databases/' + NOTION_DATABASE_ID, 'get');
  const prop = db.properties[P.member];
  if (!prop || prop.type !== 'multi_select') throw new Error('「' + P.member + '」列が見つかりません');
  return prop.multi_select.options.map(o => o.name);
}

function getEvents(member, includePast) {
  if (!member) throw new Error('メンバーを選んでください');

  const conditions = [
    { property: P.member, multi_select: { contains: member } },
    { property: P.date, date: { is_not_empty: true } },
  ];
  if (!includePast) {
    const today = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd');
    conditions.push({ property: P.date, date: { on_or_after: today } });
  }

  const events = [];
  let cursor;
  do {
    const body = {
      page_size: 100,
      filter: { and: conditions },
      sorts: [{ property: P.date, direction: 'ascending' }],
    };
    if (cursor) body.start_cursor = cursor;
    const data = notion('databases/' + NOTION_DATABASE_ID + '/query', 'post', body);
    data.results.forEach(page => {
      const ev = toEvent(page);
      if (ev) events.push(ev);
    });
    cursor = data.has_more ? data.next_cursor : null;
  } while (cursor);
  return events;
}

// プロパティの値を文字列（または数値）で取り出す
function propValue(prop) {
  if (!prop) return '';
  switch (prop.type) {
    case 'title':        return prop.title.map(t => t.plain_text).join('');
    case 'rich_text':    return prop.rich_text.map(t => t.plain_text).join('');
    case 'select':       return prop.select ? prop.select.name : '';
    case 'multi_select': return prop.multi_select.map(o => o.name).join(', ');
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
    location: propValue(props[P.location]),
    members: propValue(props[P.member]),
    group: propValue(props[P.group]),
    type: propValue(props[P.type]),
    link: propValue(props[P.link]),
    minutes: propValue(props[P.minutes]) || null,
  };
}


// ---------------- iCalendar (.ics) ----------------

function buildIcs(events) {
  const stamp = toUtc(new Date());
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//nazotoki-calendar//JP',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
  ];

  events.forEach(ev => {
    lines.push('BEGIN:VEVENT');
    lines.push('UID:' + ev.id + '@nazotoki-calendar');
    lines.push('DTSTAMP:' + stamp);

    if (ev.allDay) {
      // 終日予定の DTEND は「翌日」を指定する決まり
      lines.push('DTSTART;VALUE=DATE:' + ev.start.replace(/-/g, ''));
      lines.push('DTEND;VALUE=DATE:' + nextDay(ev.end || ev.start));
    } else {
      const start = new Date(ev.start);
      let end;
      if (ev.end) {
        end = new Date(ev.end);
      } else {
        end = new Date(start.getTime() + (ev.minutes || DEFAULT_MINUTES) * 60 * 1000);
      }
      lines.push('DTSTART:' + toUtc(start));
      lines.push('DTEND:' + toUtc(end));
    }

    lines.push('SUMMARY:' + esc(ev.title));
    if (ev.location) lines.push('LOCATION:' + esc(ev.location));

    const desc = [];
    if (ev.group)   desc.push('団体: ' + ev.group);
    if (ev.type)    desc.push('形式: ' + ev.type);
    if (ev.members) desc.push('メンバー: ' + ev.members);
    if (ev.link)    desc.push(ev.link);
    if (desc.length) lines.push('DESCRIPTION:' + esc(desc.join('\n')));
    if (ev.link) lines.push('URL:' + ev.link);

    lines.push('END:VEVENT');
  });

  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

function toUtc(d) {
  return Utilities.formatDate(d, 'UTC', "yyyyMMdd'T'HHmmss'Z'");
}

function nextDay(ymd) {
  const d = new Date(ymd.slice(0, 10) + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1);
  return Utilities.formatDate(d, 'UTC', 'yyyyMMdd');
}

function esc(text) {
  return String(text)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

// 1行 75 バイトを超えたら折り返す（日本語対応）
function fold(line) {
  const out = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const c = ch.codePointAt(0);
    const b = c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
    const limit = out.length === 0 ? 75 : 74; // 続きの行は先頭の空白1バイト分を引く
    if (bytes + b > limit) {
      out.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += b;
  }
  out.push(cur);
  return out.join('\r\n ');
}
