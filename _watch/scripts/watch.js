#!/usr/bin/env node
'use strict';

/**
 * gahaga.eu.cc 站点变更同步
 * ---------------------------------
 * 每天抓取站点群页面 → 归一化为文本块 → 与上一份快照比较 → 生成按日期归档的变更记录
 * → 重建索引与状态 → 提交并推送到 home 仓库的 _watch/ 目录。
 *
 * 用法：
 *   node _watch/scripts/watch.js              正常执行（含 git 提交与推送）
 *   node _watch/scripts/watch.js --dry-run    只抓取与比对，不写 git
 *   node _watch/scripts/watch.js --no-push    写文件与提交，但不推送
 *   node _watch/scripts/watch.js --singe=read 只跑指定站点（可重复）
 *   node _watch/scripts/watch.js --date=2026-11-30  覆盖日期（补跑用）
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const dns = require('dns');
const zlib = require('zlib');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const WATCH_DIR = path.resolve(__dirname, '..');
const REPO_DIR = path.resolve(WATCH_DIR, '..');
const CFG = JSON.parse(fs.readFileSync(path.join(WATCH_DIR, 'config', 'sites.json'), 'utf8'));

const ARGS = parseArgs(process.argv.slice(2));
const NOW = new Date();
const DATE = ARGS.date || localDate(NOW);
const RUN_ID = new Date().toISOString();

const P = {
  status: path.join(WATCH_DIR, 'STATUS.md'),
  indexMd: path.join(WATCH_DIR, 'INDEX.md'),
  indexJson: path.join(WATCH_DIR, 'index.json'),
  state: path.join(WATCH_DIR, 'state', 'state.json'),
  changes: path.join(WATCH_DIR, 'changes'),
  snapshots: path.join(WATCH_DIR, 'snapshots'),
  runs: path.join(WATCH_DIR, 'runs'),
  logs: path.join(WATCH_DIR, 'logs'),
};

const logLines = [];
function log(level, msg) {
  const line = `${new Date().toISOString()} [${level.toUpperCase()}] ${msg}`;
  logLines.push(line);
  if (!ARGS.quiet) console.log(line);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- 参数与工具 ---------------- */

function parseArgs(argv) {
  const out = { sites: [] };
  for (const a of argv) {
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--no-push') out.noPush = true;
    else if (a === '--quiet') out.quiet = true;
    else if (a.startsWith('--site=')) out.sites.push(a.slice(7));
    else if (a.startsWith('--date=')) out.date = a.slice(7);
    else if (a === '--help') {
      console.log('用法: node watch.js [--dry-run] [--no-push] [--site=id] [--date=YYYY-MM-DD]');
      process.exit(0);
    }
  }
  return out;
}

function localDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function hhmmNow() {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(NOW.getHours())}${p(NOW.getMinutes())}`;
}

// 同一天多次变更时，避免覆盖当天已有快照
function snapshotPathFor(siteId, hash) {
  let rel = `snapshots/${siteId}/${DATE}.json`;
  const full = path.join(WATCH_DIR, rel);
  if (fs.existsSync(full)) {
    const old = readJson(full, null);
    if (old && old.hash !== hash) rel = `snapshots/${siteId}/${DATE}-${hhmmNow()}.json`;
  }
  return rel;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeFileSafe(file, content) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, content, 'utf8');
}

function sha256(s) {
  return crypto.createHash('sha256').update(s, 'utf8').digest('hex');
}

/* ---------------- 抓取（含多 IP 与重试） ---------------- */

function resolveAuth(site) {
  if (!site.auth) return null;
  const secretsFile = path.join(WATCH_DIR, 'config', 'secrets.json');
  const secrets = readJson(secretsFile, {});
  const s = secrets[site.auth];
  if (s && s.user && s.pass) return s;
  const envPass = process.env[`WATCH_AUTH_${site.auth.toUpperCase()}_PASS`];
  const envUser = process.env[`WATCH_AUTH_${site.auth.toUpperCase()}_USER`];
  if (envPass) return { user: envUser || 'gahaga', pass: envPass };
  return null;
}

function requestOnce(url, ip, site, depth = 0) {
  return new Promise((resolve, reject) => {
    const headers = {
      Host: url.hostname,
      'User-Agent': CFG.userAgent,
      Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
      'Accept-Encoding': 'gzip, deflate, br',
      'Cache-Control': 'no-cache',
      Pragma: 'no-cache',
    };
    const auth = resolveAuth(site);
    if (auth) headers.Authorization = 'Basic ' + Buffer.from(`${auth.user}:${auth.pass}`).toString('base64');

    const req = https.request(
      {
        host: ip || url.hostname,
        servername: url.hostname,
        port: url.port || 443,
        path: url.pathname + url.search,
        method: 'GET',
        headers,
        timeout: CFG.retry.timeoutMs,
        agent: false,
      },
      (res) => {
        const code = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(code) && res.headers.location && depth < 3) {
          res.resume();
          const next = new URL(res.headers.location, url);
          const nextIp = next.hostname === url.hostname ? ip : null;
          resolve(requestOnce(next, nextIp, site, depth + 1));
          return;
        }
        const chunks = [];
        let len = 0;
        res.on('data', (c) => {
          len += c.length;
          if (len > 12 * 1024 * 1024) {
            req.destroy(Object.assign(new Error('body too large'), { code: 'ETOOLARGE' }));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          let buf = Buffer.concat(chunks);
          const enc = String(res.headers['content-encoding'] || '').toLowerCase();
          try {
            if (enc.includes('br')) buf = zlib.brotliDecompressSync(buf);
            else if (enc.includes('gzip')) buf = zlib.gunzipSync(buf);
            else if (enc.includes('deflate')) buf = zlib.inflateSync(buf);
          } catch (e) {
            /* 保持原始字节 */
          }
          resolve({ statusCode: code, headers: res.headers, body: buf.toString('utf8'), bytes: buf.length });
        });
      }
    );
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    req.end();
  });
}

async function fetchSite(site, state) {
  const url = new URL(site.url);
  let ips = [];
  try {
    ips = await dns.promises.resolve4(url.hostname);
  } catch (e) {
    log('warn', `${site.id}: DNS 解析失败（${e.code || e.message}），直接用主机名连接`);
  }
  const goodIp = state.goodIp && state.goodIp[url.hostname];
  if (goodIp && ips.includes(goodIp)) ips = [goodIp, ...ips.filter((i) => i !== goodIp)];
  if (!ips.length) ips = [null];

  const attempts = [];
  const rounds = (site.retry && site.retry.rounds) || CFG.retry.rounds;
  let lastError = 'unknown';
  for (let round = 1; round <= rounds; round++) {
    for (const ip of ips) {
      const t0 = Date.now();
      try {
        const r = await requestOnce(url, ip, site, 0);
        attempts.push({ round, ip: ip || url.hostname, ms: Date.now() - t0, status: r.statusCode, bytes: r.bytes });
        log(r.statusCode >= 200 && r.statusCode < 300 ? 'ok' : 'warn',
          `${site.id}: 第 ${round} 轮 ${ip || url.hostname} → HTTP ${r.statusCode} ${r.bytes}B ${Date.now() - t0}ms`);
        if (r.statusCode >= 200 && r.statusCode < 300) {
          return { ok: true, ...r, ip, attempts };
        }
        lastError = `HTTP ${r.statusCode}`;
      } catch (e) {
        attempts.push({ round, ip: ip || url.hostname, ms: Date.now() - t0, error: e.code || e.message });
        lastError = e.code || e.message;
        log('warn', `${site.id}: 第 ${round} 轮 ${ip || url.hostname} 失败 → ${lastError}`);
      }
    }
    if (round < rounds) await sleep(CFG.retry.backoffMs[Math.min(round - 1, CFG.retry.backoffMs.length - 1)]);
  }
  return { ok: false, attempts, error: lastError };
}

/* ---------------- 归一化 ---------------- */

function decodeEntities(s) {
  const map = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', middot: '·' };
  return s
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => {
      try { return String.fromCodePoint(parseInt(h, 16)); } catch { return m; }
    })
    .replace(/&#(\d+);/g, (m, d) => {
      try { return String.fromCodePoint(parseInt(d, 10)); } catch { return m; }
    })
    .replace(/&([a-z]+);/gi, (m, n) => (map[n.toLowerCase()] !== undefined ? map[n.toLowerCase()] : m));
}

function cleanText(s) {
  return decodeEntities(String(s))
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u200b-\u200f\u2028\u2029]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function looksLikeProse(s) {
  if (s.length < 18) return false;
  if (!/\s/.test(s)) return false;
  const letters = (s.match(/[A-Za-z\u4e00-\u9fa5]/g) || []).length;
  if (letters / s.length < 0.5) return false;
  if (/^https?:\/\//i.test(s)) return false;
  if (/[{};]\s*$/.test(s) && !/[。！？.!?]\s*$/.test(s)) return false;
  return true;
}

function extractMeta(html) {
  const t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const d = /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i.exec(html);
  const c = /<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']*)["']/i.exec(html);
  return {
    title: t ? cleanText(t[1]) : '',
    desc: d ? cleanText(d[1]) : '',
    canonical: c ? c[1] : '',
  };
}

function extractBlocks(html, site) {
  const meta = extractMeta(html);
  let s = html;
  const scripts = [];
  s = s.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (m, attrs, body) => {
    if (!/type=["'](application\/(ld\+)?json|text\/template)["']/i.test(attrs)) scripts.push(body);
    return ' ';
  });
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ');
  s = s.replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ');
  s = s.replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ');
  s = s.replace(/<template\b[^>]*>[\s\S]*?<\/template>/gi, ' ');

  const blocks = [];
  if (meta.title) blocks.push({ k: 'title', t: meta.title });
  if (meta.desc) blocks.push({ k: 'desc', t: meta.desc });

  const re = /<(h1|h2|h3|h4|p|li|td|th|dt|dd|button|label|a)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m;
  let guard = 0;
  while ((m = re.exec(s)) && guard++ < CFG.limits.maxBlocks) {
    const tag = m[1].toLowerCase();
    let text = cleanText(m[2]);
    if (!text) continue;
    if (tag === 'a' && text.length < 3) continue;
    if (text.length > CFG.limits.maxCharsPerBlock) text = text.slice(0, CFG.limits.maxCharsPerBlock) + '…';
    blocks.push({ k: tag, t: text });
  }

  if (site.mode !== 'structure') {
    const seen = new Set();
    for (const body of scripts) {
      const sre = /`([^`\\]{18,400})`|'([^'\\\n]{18,400})'|"([^"\\\n]{18,400})"/g;
      let sm;
      let g2 = 0;
      while ((sm = sre.exec(body)) && g2++ < 4000) {
        const raw = sm[1] || sm[2] || sm[3] || '';
        const text = cleanText(raw);
        if (!looksLikeProse(text)) continue;
        if (seen.has(text)) continue;
        seen.add(text);
        blocks.push({ k: 'js', t: text });
      }
    }
  }

  const ignore = (site.ignore || []).map((p) => new RegExp(p, 'g'));
  const filtered = [];
  for (const b of blocks) {
    let t = b.t;
    for (const r of ignore) t = t.replace(r, '⟨var⟩');
    t = t.replace(/\s+/g, ' ').trim();
    if (!t) continue;
    if (filtered.length && filtered[filtered.length - 1].k === b.k && filtered[filtered.length - 1].t === t) continue;
    filtered.push({ k: b.k, t });
  }

  const chars = filtered.reduce((n, b) => n + b.t.length, 0);
  return { meta, blocks: filtered, chars };
}

function buildSections(blocks) {
  const sections = [{ heading: '（页首与框架）', lines: [] }];
  let cur = sections[0];
  for (const b of blocks) {
    if (/^h[1-3]$/.test(b.k)) {
      cur = { heading: b.t, lines: [] };
      sections.push(cur);
      // 标题本身也留一行，便于判断标题被改
      cur.lines.push({ k: b.k, t: b.t });
    } else {
      cur.lines.push(b);
    }
  }
  return sections;
}

function sectionKeyMap(sections) {
  const map = new Map();
  const counts = new Map();
  for (const s of sections) {
    const base = s.heading;
    const n = (counts.get(base) || 0) + 1;
    counts.set(base, n);
    map.set(`${base}#${n}`, s);
  }
  return map;
}

/* ---------------- 差异比较 ---------------- */

function grams(s) {
  const t = s.toLowerCase().replace(/\s+/g, '');
  const out = new Set();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}

function similarity(a, b) {
  if (a === b) return 1;
  const A = grams(a);
  const B = grams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const g of A) if (B.has(g)) inter++;
  return (2 * inter) / (A.size + B.size);
}

function diffLines(prevLines, curLines) {
  const keyOf = (l) => `${l.k}\u0000${l.t}`;
  const prevCount = new Map();
  for (const l of prevLines) prevCount.set(keyOf(l), (prevCount.get(keyOf(l)) || 0) + 1);

  const added = [];
  const removed = [];
  const curSeen = new Map();
  for (const l of curLines) {
    const k = keyOf(l);
    const seen = (curSeen.get(k) || 0) + 1;
    curSeen.set(k, seen);
    if (seen > (prevCount.get(k) || 0)) added.push(l);
  }
  const prevSeen = new Map();
  for (const l of prevLines) {
    const k = keyOf(l);
    const seen = (prevSeen.get(k) || 0) + 1;
    prevSeen.set(k, seen);
    if (seen > (curSeen.get(k) || 0)) removed.push(l);
  }

  // 把「一条删 + 一条增」配对为「修改」——只在数量不大时做，避免 O(n²) 失控
  const modified = [];
  if (removed.length && added.length && removed.length <= 200 && added.length <= 200) {
    const usedAdd = new Set();
    for (let i = removed.length - 1; i >= 0; i--) {
      const r = removed[i];
      let best = -1;
      let bestScore = 0;
      for (let j = 0; j < added.length; j++) {
        if (usedAdd.has(j) || added[j].k !== r.k) continue;
        const sc = similarity(r.t, added[j].t);
        if (sc > bestScore) { bestScore = sc; best = j; }
      }
      if (best >= 0 && bestScore >= 0.62) {
        modified.push({ k: r.k, from: r.t, to: added[best].t, score: bestScore });
        usedAdd.add(best);
        removed.splice(i, 1);
        added.splice(best, 1);
      }
    }
  }
  return { added, removed, modified };
}

function diffSite(prevSnap, curBlocks) {
  const prevSections = buildSections(prevSnap.blocks);
  const curSections = buildSections(curBlocks);
  const prevMap = sectionKeyMap(prevSections);
  const curMap = sectionKeyMap(curSections);

  const result = { added: 0, removed: 0, modified: 0, sections: [], sectionsAdded: [], sectionsRemoved: [] };

  for (const [key, cur] of curMap) {
    const prev = prevMap.get(key);
    if (!prev) {
      if (cur.lines.length === 0 && key.endsWith('#1') && cur.heading === '（页首与框架）') continue;
      result.sectionsAdded.push(cur.heading);
      result.added += cur.lines.length;
      result.sections.push({ heading: cur.heading, status: '新增', added: cur.lines.slice(0, 40).map((l) => ({ k: l.k, t: l.t })), removed: [], modified: [], moreAdded: Math.max(0, cur.lines.length - 40) });
      continue;
    }
    const d = diffLines(prev.lines, cur.lines);
    if (!d.added.length && !d.removed.length && !d.modified.length) continue;
    result.added += d.added.length;
    result.removed += d.removed.length;
    result.modified += d.modified.length;
    result.sections.push({ heading: cur.heading, status: '修改', ...d });
  }
  for (const [key, prev] of prevMap) {
    if (curMap.has(key)) continue;
    if (prev.lines.length === 0 && prev.heading === '（页首与框架）') continue;
    result.sectionsRemoved.push(prev.heading);
    result.removed += prev.lines.length;
    result.sections.push({ heading: prev.heading, status: '删除', added: [], removed: prev.lines.slice(0, 40), modified: [], moreRemoved: Math.max(0, prev.lines.length - 40) });
  }
  result.changed = result.added + result.removed + result.modified > 0;
  return result;
}

/* ---------------- 记录与索引 ---------------- */

function changeFileFor(date) {
  const [y, m] = date.split('-');
  return path.join(P.changes, y, m, `${date}.md`);
}

function countBySite(results) {
  const t = { added: 0, removed: 0, modified: 0 };
  for (const r of results) {
    if (!r.diff) continue;
    t.added += r.diff.added;
    t.removed += r.diff.removed;
    t.modified += r.diff.modified;
  }
  return t;
}

function renderRunBody(date, results) {
  const changed = results.filter((r) => r.diff && r.diff.changed);
  const hhmm = String(NOW.getHours()).padStart(2, '0') + ':' + String(NOW.getMinutes()).padStart(2, '0');

  const out = [`## 运行 ${hhmm}`, '', '| 站点 | 地址 | 新增 | 删除 | 修改 | 主要变化 |', '|---|---|---|---|---|---|'];
  for (const r of results) {
    const d = r.diff;
    const note = d && d.changed ? headline(r) : (r.ok ? '无变更' : `抓取失败：${r.error || '未知'}`);
    out.push(`| ${r.site.name} | ${r.site.url} | ${d ? d.added : '—'} | ${d ? d.removed : '—'} | ${d ? d.modified : '—'} | ${note} |`);
  }
  out.push('');

  for (const r of changed) {
    out.push(`### ${r.site.name}（${r.site.url}）`, '');
    const d = r.diff;
    out.push(`新增 **${d.added}** / 删除 **${d.removed}** / 修改 **${d.modified}**`, '');
    if (d.sectionsAdded.length) out.push(`- 新增章节：${d.sectionsAdded.slice(0, 8).join('、')}`, '');
    if (d.sectionsRemoved.length) out.push(`- 删除章节：${d.sectionsRemoved.slice(0, 8).join('、')}`, '');

    for (const sec of d.sections) {
      out.push(`#### ${sec.status === '修改' ? '变更' : sec.status} · ${sec.heading}`, '');
      if (sec.added && sec.added.length) {
        out.push('新增：', '');
        for (const l of sec.added.slice(0, 20)) out.push(`- \`${l.k}\` ${truncate(l.t, 160)}`);
        if (sec.added.length > 20) out.push(`- ……另有 ${sec.added.length - 20} 条`);
        out.push('');
      }
      if (sec.removed && sec.removed.length) {
        out.push('删除：', '');
        for (const l of sec.removed.slice(0, 20)) out.push(`- \`${l.k}\` ${truncate(l.t, 160)}`);
        if (sec.removed.length > 20) out.push(`- ……另有 ${sec.removed.length - 20} 条`);
        out.push('');
      }
      if (sec.modified && sec.modified.length) {
        out.push('修改：', '', '| 旧 | 新 |', '|---|---|');
        for (const l of sec.modified.slice(0, 20)) out.push(`| ${truncate(l.from, 80)} | ${truncate(l.to, 80)} |`);
        if (sec.modified.length > 20) out.push('', `另有 ${sec.modified.length - 20} 条修改未列出。`);
        out.push('');
      }
    }
    out.push(`> 完整快照：\`snapshots/${r.site.id}/${date}.json\``, '');
  }

  const failed = results.filter((r) => !r.ok);
  if (failed.length) {
    out.push('### 抓取异常', '');
    for (const r of failed) {
      out.push(`- **${r.site.name}**（${r.site.url}）：${r.error || '未知'}，重试 ${r.attempts.length} 次`);
      out.push(`  - 尝试记录：${r.attempts.map((a) => `${a.ip}#${a.round}:${a.status || a.error}`).join('；')}`, '');
    }
  }
  return out.join('\n') + '\n';
}

function frontMatter(date, counts, sites) {
  return [
    '---',
    `date: ${date}`,
    `updated_at: ${RUN_ID}`,
    'status: changed',
    `sites_changed: ${sites.length}`,
    `added: ${counts.added}`,
    `removed: ${counts.removed}`,
    `modified: ${counts.modified}`,
    `sites: [${sites.join(', ')}]`,
    '---',
    '',
    `# ${date} 站点变更`,
    '',
    '',
  ].join('\n');
}

function writeChangeRecord(date, results) {
  const file = changeFileFor(date);
  const counts = countBySite(results);
  const changedIds = results.filter((r) => r.diff && r.diff.changed).map((r) => r.site.id);
  const body = renderRunBody(date, results);

  if (!fs.existsSync(file)) {
    writeFileSafe(file, frontMatter(date, counts, changedIds) + body);
    return file;
  }

  // 同一天多次运行：保留已有正文，追加本次运行，重新累计 front matter
  const old = fs.readFileSync(file, 'utf8');
  const fm = parseFrontMatter(old);
  const merged = {
    added: (Number(fm.added) || 0) + counts.added,
    removed: (Number(fm.removed) || 0) + counts.removed,
    modified: (Number(fm.modified) || 0) + counts.modified,
  };
  const prevSites = Array.isArray(fm.sites) ? fm.sites : [];
  const sites = [...new Set([...prevSites, ...changedIds])];
  const oldBody = old.replace(/^---\n[\s\S]*?\n---\n/, '');
  writeFileSafe(file, frontMatter(date, merged, sites) + oldBody.replace(/^\n+/, '') + '\n' + body);
  return file;
}

function headline(r) {
  const d = r.diff;
  const bits = [];
  if (d.sectionsAdded.length) bits.push(`新增章节 ${d.sectionsAdded.length}`);
  if (d.sectionsRemoved.length) bits.push(`移除章节 ${d.sectionsRemoved.length}`);
  if (d.added) bits.push(`新增 ${d.added} 行`);
  if (d.removed) bits.push(`删除 ${d.removed} 行`);
  if (d.modified) bits.push(`修改 ${d.modified} 处`);
  return bits.join('，') || '有变更';
}

function truncate(s, n) {
  const t = String(s).replace(/\|/g, '\\|');
  return t.length > n ? t.slice(0, n) + '…' : t;
}

function parseFrontMatter(md) {
  const m = /^---\n([\s\S]*?)\n---/.exec(md);
  if (!m) return {};
  const out = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    const k = line.slice(0, i).trim();
    let v = line.slice(i + 1).trim();
    if (/^\[.*\]$/.test(v)) v = v.slice(1, -1).split(',').map((x) => x.trim()).filter(Boolean);
    else if (/^\d+$/.test(v)) v = Number(v);
    out[k] = v;
  }
  return out;
}

function collectRecords() {
  const records = [];
  if (!fs.existsSync(P.changes)) return records;
  for (const y of fs.readdirSync(P.changes)) {
    const yDir = path.join(P.changes, y);
    if (!fs.statSync(yDir).isDirectory()) continue;
    for (const m of fs.readdirSync(yDir)) {
      const mDir = path.join(yDir, m);
      if (!fs.statSync(mDir).isDirectory()) continue;
      for (const f of fs.readdirSync(mDir)) {
        if (!f.endsWith('.md')) continue;
        const full = path.join(mDir, f);
        const fm = parseFrontMatter(fs.readFileSync(full, 'utf8'));
        records.push({
          date: fm.date || f.replace('.md', ''),
          path: path.relative(WATCH_DIR, full).replace(/\\/g, '/'),
          sites: fm.sites || [],
          added: fm.added || 0,
          removed: fm.removed || 0,
          modified: fm.modified || 0,
          sites_changed: fm.sites_changed || 0,
        });
      }
    }
  }
  records.sort((a, b) => (a.date < b.date ? 1 : -1));
  return records;
}

function writeIndex(records, state) {
  const json = {
    updatedAt: RUN_ID,
    generatedFor: DATE,
    totals: {
      records: records.length,
      added: records.reduce((n, r) => n + (r.added || 0), 0),
      removed: records.reduce((n, r) => n + (r.removed || 0), 0),
      modified: records.reduce((n, r) => n + (r.modified || 0), 0),
      runs: state.runs.length ? state.runs[state.runs.length - 1].runIndex : 0,
    },
    sites: CFG.sites.map((s) => {
      const st = (state.sites && state.sites[s.id]) || {};
      return {
        id: s.id,
        name: s.name,
        url: s.url,
        mode: s.mode,
        status: st.status || 'unknown',
        lastChecked: st.lastChecked || null,
        lastChange: st.lastChange || null,
        blocks: st.blocks || null,
        chars: st.chars || null,
      };
    }),
    records,
  };
  writeFileSafe(P.indexJson, JSON.stringify(json, null, 2) + '\n');

  const md = ['# 变更索引', '', `> 由 \`scripts/watch.js\` 自动生成，最近更新 ${RUN_ID}。按日期倒序；点开对应记录看明细。`, ''];
  md.push(`共 ${records.length} 条变更记录，累计新增 ${json.totals.added} / 删除 ${json.totals.removed} / 修改 ${json.totals.modified}。`, '');
  if (!records.length) {
    md.push('暂无变更记录。', '');
  } else {
    md.push('| 日期 | 站点 | 新增 | 删除 | 修改 | 记录 |', '|---|---|---|---|---|---|');
    for (const r of records) {
      md.push(`| ${r.date} | ${r.sites.join(', ')} | ${r.added} | ${r.removed} | ${r.modified} | [${r.path}](${r.path}) |`);
    }
    md.push('');
  }
  writeFileSafe(P.indexMd, md.join('\n'));
}

function writeStatus(state, results) {
  const lines = ['# 站点同步状态', '', `> 自动生成于 ${RUN_ID}；对应运行日期 ${DATE}。`, ''];
  const changed = results.filter((r) => r.diff && r.diff.changed);
  const failed = results.filter((r) => !r.ok);

  if (failed.length && !changed.length) {
    lines.push(`**本次运行：${failed.length} 个站点未抓到（${failed.map((r) => r.site.name).join('、')}），未产生变更记录。**`, '');
    if (failed.every((r) => r.site.softFail)) lines.push('> 均为软失败站点（依赖本机隧道/内网），不计为整体故障。', '');
  } else if (changed.length) lines.push(`**本次运行：${changed.length} 个站点有变更（${changed.map((r) => r.site.name).join('、')}）。**`, '');
  else lines.push('**本次运行：全部站点无变更。**', '');
  if (state.pendingPush) lines.push('⚠️ 存在未推送的提交，下次运行会先重试推送。', '');

  lines.push('## 站点现状', '', '| 站点 | 状态 | 最近检查 | 最近变更 | 文本块 | 正文字数 |', '|---|---|---|---|---|---|');
  for (const s of CFG.sites) {
    const st = (state.sites && state.sites[s.id]) || {};
    const okMark = st.status === 'ok' ? '正常' : st.status === 'failed' ? (s.softFail ? '软失败' : '失败') : '未知';
    lines.push(`| ${s.name} | ${okMark} | ${st.lastChecked || '—'} | ${st.lastChange || '从未变更'} | ${st.blocks ?? '—'} | ${st.chars ?? '—'} |`);
  }
  lines.push('');

  lines.push('## 最近运行', '', '| 日期 | 结果 | 有变更站点 | 失败站点 |', '|---|---|---|---|');
  const recent = state.runs.slice(-10).reverse();
  for (const r of recent) {
    lines.push(`| ${r.date} | ${r.status === 'changed' ? '有变更' : r.status === 'unchanged' ? '无变更' : '部分失败'} | ${(r.changedSites || []).join(', ') || '—'} | ${(r.failedSites || []).join(', ') || '—'} |`);
  }
  lines.push('');

  const lastRecord = collectRecords()[0];
  lines.push('## 当前进度', '');
  lines.push(`- 累计变更记录：${collectRecords().length} 条${lastRecord ? `，最近一条 ${lastRecord.date}` : ''}`);
  const totals = collectRecords().reduce((a, r) => ({ added: a.added + (r.added || 0), removed: a.removed + (r.removed || 0), modified: a.modified + (r.modified || 0) }), { added: 0, removed: 0, modified: 0 });
  lines.push(`- 累计差异：新增 ${totals.added} / 删除 ${totals.removed} / 修改 ${totals.modified}`);
  lines.push(`- 运行次数：${state.runCount || 0}（失败 ${state.failCount || 0} 次）`);
  lines.push('');
  lines.push('> 读取顺序建议：`STATUS.md` → `INDEX.md` → `changes/` 下对应日期的记录；`snapshots/` 只在需要全文回溯时打开。');
  writeFileSafe(P.status, lines.join('\n') + '\n');
}

/* ---------------- git ---------------- */

function git(args, opts = {}) {
  return execFileSync('git', args, { cwd: REPO_DIR, encoding: 'utf8', stdio: 'pipe', ...opts });
}

async function gitSync(state, commitMsg) {
  if (ARGS.dryRun) {
    log('info', 'dry-run：跳过 git 操作');
    return { committed: false, pushed: false, skipped: true };
  }
  let committed = false;
  try {
    git(['add', '-A', '--', '_watch']);
    try {
      git(['diff', '--cached', '--quiet', '--', '_watch']);
      log('info', '工作区无新增改动，跳过提交');
    } catch {
      const out = git(['commit', '-m', commitMsg]);
      committed = true;
      log('ok', '已提交：' + (out.split('\n')[0] || commitMsg));
    }
  } catch (e) {
    log('error', '提交失败：' + String(e.stderr || e.message).trim());
    state.pendingPush = true;
    return { committed: false, pushed: false, error: true };
  }

  if (ARGS.noPush) {
    log('warn', '--no-push：跳过推送');
    state.pendingPush = true;
    return { committed, pushed: false };
  }

  for (let i = 1; i <= 3; i++) {
    try {
      git(['push', 'origin', 'HEAD']);
      state.pendingPush = false;
      log('ok', `推送成功（第 ${i} 次尝试）`);
      return { committed, pushed: true };
    } catch (e) {
      const err = String(e.stderr || e.message).trim().split('\n').slice(-2).join(' ');
      log('warn', `推送失败（第 ${i} 次）：${err}`);
      if (i < 3) await sleep(i * 4000);
    }
  }
  state.pendingPush = true;
  log('error', '推送连续失败，已在 state 里标记 pendingPush，下次运行会先补推');
  return { committed, pushed: false, error: true };
}

/* ---------------- 主流程 ---------------- */

async function main() {
  ensureDir(P.logs);
  ensureDir(P.runs);
  ensureDir(path.dirname(P.state));
  ensureDir(P.snapshots);

  const state = readJson(P.state, { version: 2, sites: {}, runs: [], runCount: 0, failCount: 0, goodIp: {}, pendingPush: false });

  if (state.pendingPush && !ARGS.dryRun) {
    try {
      git(['push', 'origin', 'HEAD']);
      state.pendingPush = false;
      log('ok', '补推上一次未推送的提交成功');
    } catch (e) {
      log('warn', '补推失败，继续本次任务：' + String(e.stderr || e.message).trim().split('\n')[0]);
    }
  }

  const sites = CFG.sites.filter((s) => !ARGS.sites.length || ARGS.sites.includes(s.id));
  log('info', `开始：${DATE}，站点 ${sites.length} 个（${sites.map((s) => s.id).join(', ')}）`);

  const results = [];
  for (const site of sites) {
    const r = await fetchSite(site, state);
    const item = { site, ok: r.ok, attempts: r.attempts, error: r.error, httpStatus: r.statusCode, bytes: r.bytes };
    if (r.ok) {
      const norm = extractBlocks(r.body, site);
      const hash = sha256(norm.blocks.map((b) => `${b.k}\t${b.t}`).join('\n'));
      const prevState = state.sites[site.id] || {};
      const prevSnapPath = prevState.snapshot ? path.join(WATCH_DIR, prevState.snapshot) : null;
      const prevSnap = prevSnapPath && fs.existsSync(prevSnapPath) ? readJson(prevSnapPath, null) : null;

      item.hash = hash;
      item.blocks = norm.blocks.length;
      item.chars = norm.chars;
      item.meta = norm.meta;

      if (!prevSnap) {
        // 首次抓取：建立基线，不计为变更
        const snapRel = snapshotPathFor(site.id, hash);
        writeFileSafe(path.join(WATCH_DIR, snapRel), JSON.stringify({ date: DATE, url: site.url, hash, httpStatus: r.statusCode, bytes: r.bytes, fetchedAt: RUN_ID, meta: norm.meta, blocks: norm.blocks }, null, 1) + '\n');
        item.snapshot = snapRel;
        item.baseline = true;
        log('info', `${site.id}: 建立基线快照（${norm.blocks.length} 块 / ${norm.chars} 字）`);
      } else if (prevSnap.hash === hash) {
        item.snapshot = prevState.snapshot;
        item.unchanged = true;
        log('info', `${site.id}: 无变更`);
      } else {
        const diff = diffSite(prevSnap, norm.blocks);
        item.diff = diff;
        if (diff.changed) {
          const snapRel = snapshotPathFor(site.id, hash);
          writeFileSafe(path.join(WATCH_DIR, snapRel), JSON.stringify({ date: DATE, url: site.url, hash, httpStatus: r.statusCode, bytes: r.bytes, fetchedAt: RUN_ID, meta: norm.meta, blocks: norm.blocks }, null, 1) + '\n');
          item.snapshot = snapRel;
          log('ok', `${site.id}: 有变更 新增 ${diff.added} / 删除 ${diff.removed} / 修改 ${diff.modified}`);
        } else {
          item.snapshot = prevState.snapshot;
          item.unchanged = true;
          log('info', `${site.id}: 哈希不同但无实质差异（忽略项或排序变化）`);
        }
      }
      if (r.ip) state.goodIp[new URL(site.url).hostname] = r.ip;
    } else {
      log('error', `${site.id}: 抓取失败（${r.error}），保留上次快照不变`);
    }
    results.push(item);
  }

  const changed = results.filter((r) => r.diff && r.diff.changed);
  const hardFailed = results.filter((r) => !r.ok && !r.site.softFail);
  const softFailed = results.filter((r) => !r.ok && r.site.softFail);

  // 变更记录：只在有变更时创建；同一天多次运行则追加，不覆盖
  let recordPath = null;
  if (changed.length) {
    recordPath = writeChangeRecord(DATE, results);
    log('ok', `变更记录：${path.relative(WATCH_DIR, recordPath).replace(/\\/g, '/')}`);
  }

  // 更新 state
  for (const r of results) {
    const s = state.sites[r.site.id] || {};
    s.lastChecked = DATE;
    s.status = r.ok ? 'ok' : 'failed';
    s.httpStatus = r.httpStatus || null;
    s.error = r.ok ? null : r.error;
    if (r.ok) {
      s.hash = r.hash;
      s.blocks = r.blocks;
      s.chars = r.chars;
      if (r.snapshot) s.snapshot = r.snapshot;
      if (r.diff && r.diff.changed) s.lastChange = DATE;
      if (!s.lastChange) s.lastChange = null;
    }
    state.sites[r.site.id] = s;
  }

  state.runCount = (state.runCount || 0) + 1;
  if (hardFailed.length || softFailed.length) state.failCount = (state.failCount || 0) + 1;
  state.lastRun = DATE;
  state.updatedAt = RUN_ID;
  const runEntry = {
    runIndex: state.runCount,
    date: DATE,
    at: RUN_ID,
    status: changed.length ? 'changed' : hardFailed.length ? 'failed' : 'unchanged',
    changedSites: changed.map((r) => r.site.id),
    failedSites: [...hardFailed, ...softFailed].map((r) => `${r.site.id}${r.site.softFail ? '(软)' : ''}`),
    added: countBySite(results).added,
    removed: countBySite(results).removed,
    modified: countBySite(results).modified,
    pushed: false,
  };

  const runLines = results.map((r) => JSON.stringify({
    at: RUN_ID,
    date: DATE,
    site: r.site.id,
    ok: r.ok,
    http: r.httpStatus || null,
    bytes: r.bytes || null,
    blocks: r.blocks || null,
    chars: r.chars || null,
    changed: !!(r.diff && r.diff.changed),
    added: r.diff ? r.diff.added : 0,
    removed: r.diff ? r.diff.removed : 0,
    modified: r.diff ? r.diff.modified : 0,
    attempts: r.attempts.length,
    error: r.error || null,
    baseline: !!r.baseline,
  })).join('\n') + '\n';
  fs.appendFileSync(path.join(P.runs, `${DATE.slice(0, 7)}.jsonl`), runLines);

  // 先落 state（此时 pendingPush 仍是本次运行前的值），再写索引与状态，最后统一提交
  const pendingBefore = !!state.pendingPush;
  state.runs.push(runEntry);
  if (state.runs.length > 60) state.runs = state.runs.slice(-60);
  writeFileSafe(P.state, JSON.stringify(state, null, 2) + '\n');
  writeIndex(collectRecords(), state);
  writeStatus(state, results);

  // 日志落盘
  const logFile = path.join(P.logs, `${DATE}.log`);
  fs.appendFileSync(logFile, logLines.join('\n') + '\n');

  // git 同步
  const msg = changed.length
    ? `watch: ${DATE} 有变更（${changed.map((r) => r.site.id).join(', ')}）`
    : `watch: ${DATE} 无变更`;
  const g = await gitSync(state, msg);
  runEntry.pushed = !!g.pushed;

  // 推送结果与预期不一致（新发生失败，或从失败中恢复）：回填状态并补一次提交
  if (!!state.pendingPush !== pendingBefore) {
    writeFileSafe(P.state, JSON.stringify(state, null, 2) + '\n');
    writeIndex(collectRecords(), state);
    writeStatus(state, results);
    try {
      git(['add', '-A', '--', '_watch']);
      git(['commit', '-m', `watch: ${DATE} 推送状态回填`]);
      git(['push', 'origin', 'HEAD']);
    } catch {
      /* 补提交失败不影响主流程，下次运行会再试 */
    }
  } else {
    writeFileSafe(P.state, JSON.stringify(state, null, 2) + '\n');
  }

  log('info', `完成：${changed.length ? `有变更 ${changed.length} 个站点` : '无变更'}；失败 ${hardFailed.length + softFailed.length} 个`);
  const summary = {
    date: DATE,
    changed: changed.map((r) => ({ id: r.site.id, added: r.diff.added, removed: r.diff.removed, modified: r.diff.modified })),
    unchanged: results.filter((r) => r.unchanged).map((r) => r.site.id),
    baselines: results.filter((r) => r.baseline).map((r) => r.site.id),
    failed: [...hardFailed, ...softFailed].map((r) => ({ id: r.site.id, soft: !!r.site.softFail, error: r.error })),
    record: recordPath ? path.relative(WATCH_DIR, recordPath).replace(/\\/g, '/') : null,
    pushed: !!g.pushed,
  };
  console.log('\n' + JSON.stringify(summary, null, 2));

  if (hardFailed.length) process.exitCode = 1;
}

main().catch((e) => {
  log('fatal', e && e.stack ? e.stack : String(e));
  try {
    ensureDir(P.logs);
    fs.appendFileSync(path.join(P.logs, `${DATE}.log`), logLines.join('\n') + '\n');
  } catch { /* ignore */ }
  process.exitCode = 2;
});
