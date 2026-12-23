/**
 * home 站访问控制中间件（gahaga.eu.cc 主站）
 * ---------------------------------------------------------------
 * 1) 原有保护：/_watch、/functions、任意隐藏路径 → 404（不公开仓库内部档案与函数源码）。
 * 2) 主站访问白名单：后台「主站访问」配置存 KV cfg:access = {enabled, emails[], updatedAt}（默认 enabled=true、emails=[]）：
 *    - enabled === false：主站公开，任何人可访问；
 *    - enabled !== false：仅「管理员账号（ADMIN_EMAILS，默认 rogxigao@gmail.com）」或 emails 名单里的邮箱可访问。
 *    未登录 / 未授权统一返回访问验证页（403），可在页内登录（或注册）后自动刷新。
 *    /api/* 与 /assets/* 直接放行（接口自带登录/管理员校验，静态资源为公开文件）。
 *    课程站 gahagahaga.eu.cc 不受影响；两站 cookie 独立，授权用户需在主站用授权邮箱登录一次。
 */

const EMAIL_RE = /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/;

function getCookie(req, name) {
  const raw = req.headers.get('cookie') || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}

async function sha256hex(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

async function getSessionEmail(env, req) {
  if (!env || !env.PROGRESS) return '';
  const token = getCookie(req, 'gh_sess');
  if (!token || token.length < 20) return '';
  const th = await sha256hex(token);
  const s = await env.PROGRESS.get(`s:${th}`, 'json');
  if (!s || !s.email || s.exp < Date.now()) return '';
  return String(s.email).toLowerCase();
}

function adminEmails(env) {
  const raw = (env && env.ADMIN_EMAILS) || 'rogxigao@gmail.com';
  return raw.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
}

async function readAccess(env) {
  let raw = null;
  try { raw = await env.PROGRESS.get('cfg:access', 'json'); } catch {}
  const enabled = !(raw && raw.enabled === false);
  const emails = Array.isArray(raw && raw.emails) ? raw.emails.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean) : [];
  return { enabled, emails };
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function gateHtml(email) {
  const e = esc(email || '');
  const stateLine = email
    ? `<div class="state bad">当前登录账号 <b>${e}</b> 不在授权名单中，无法访问主站。请换用已授权邮箱重新登录，或联系管理员把该邮箱加入白名单。</div>`
    : `<div class="state">请使用管理员账号或管理员已授权的邮箱登录后访问。</div>`;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>访问验证 · gahaga</title>
<style>
:root{--bg:#f4f2ed;--panel:#fff;--ink:#1b2420;--muted:#5b665f;--line:#e4e1d8;--accent:#1f5e4f;--danger:#b23a2e;--soft:#e7f0ec}
@media (prefers-color-scheme:dark){:root{--bg:#121614;--panel:#1a201d;--ink:#ecefe9;--muted:#a6b1aa;--line:#2b332e;--accent:#8fbfb0;--danger:#e08a7c;--soft:#1e302a}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:18px;background:radial-gradient(900px 500px at 15% 10%,var(--soft),transparent),var(--bg);color:var(--ink);font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.card{width:min(400px,100%);background:var(--panel);border:1px solid var(--line);border-radius:18px;box-shadow:0 20px 55px -26px rgba(0,0,0,.5);padding:26px 24px 20px}
.brand{font:700 11px/1 inherit;letter-spacing:.2em;color:var(--accent);margin-bottom:12px}
h1{margin:0 0 6px;font-size:20px}
.sub{margin:0 0 12px;color:var(--muted);font-size:12.5px;line-height:1.75}
.state{font-size:12.5px;line-height:1.7;padding:9px 11px;border-radius:10px;background:var(--bg);border:1px solid var(--line);color:var(--muted);margin-bottom:12px}
.state.bad{color:var(--danger);border-color:color-mix(in srgb,var(--danger) 35%,var(--line))}
.state b{color:var(--ink)}
label{display:block;font-size:12px;color:var(--muted);margin:0 0 5px}
input{width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--ink);font:14px/1.4 inherit;outline:none;margin-bottom:10px}
input:focus{border-color:var(--accent);box-shadow:0 0 0 3px var(--soft)}
button{width:100%;padding:10px 14px;border-radius:10px;border:1px solid var(--accent);background:var(--accent);color:#fff;font:600 13.5px/1.4 inherit;cursor:pointer}
button:disabled{opacity:.55;cursor:default}
.row{display:flex;gap:8px}
.row input{flex:1;min-width:0;margin-bottom:0}
.row button{width:auto;flex:0 0 auto;padding:10px 12px}
.links{display:flex;justify-content:space-between;gap:10px;margin-top:10px;font-size:12px}
.links a{color:var(--accent);cursor:pointer;text-decoration:none}
.msg{min-height:1.4em;font-size:12.5px;color:var(--danger);margin:8px 0 0}
.foot{margin-top:12px;color:var(--muted);font-size:11px;line-height:1.6}
</style>
</head>
<body data-email="${e}">
<div class="card">
  <div class="brand">GAHAGA · 访问验证</div>
  <h1>仅对授权邮箱开放</h1>
  <p class="sub"><b>gahaga.eu.cc</b> 主站已开启访问白名单：仅管理员账号与管理员授权的邮箱可访问，未授权账号与未登录访客需先验证。</p>
  <div id="state">${stateLine}</div>
  <form id="loginForm" autocomplete="on">
    <label for="email">邮箱</label>
    <input id="email" type="email" placeholder="name@example.com" autocomplete="username" inputmode="email" spellcheck="false" required>
    <label for="pass">密码</label>
    <input id="pass" type="password" placeholder="账号密码" autocomplete="current-password" required>
    <button id="submitBtn" type="submit"><span id="submitTxt">登录并验证</span></button>
  </form>
  <form id="regForm" hidden autocomplete="off">
    <label for="remail">注册邮箱</label>
    <input id="remail" type="email" placeholder="name@example.com" autocomplete="username" required>
    <label for="rpass">设置密码（至少 8 位）</label>
    <input id="rpass" type="password" placeholder="至少 8 位" autocomplete="new-password" required>
    <label for="rcode">邮箱验证码</label>
    <div class="row">
      <input id="rcode" type="text" inputmode="numeric" maxlength="6" placeholder="6 位验证码" autocomplete="one-time-code">
      <button id="rsend" type="button">获取验证码</button>
    </div>
    <button id="regBtn" type="submit">注册并验证</button>
  </form>
  <form id="resetForm" hidden autocomplete="off">
    <label for="zemail">已注册邮箱</label>
    <input id="zemail" type="email" placeholder="name@example.com" autocomplete="username" required>
    <label for="zpass">新密码（至少 8 位）</label>
    <input id="zpass" type="password" placeholder="至少 8 位" autocomplete="new-password" required>
    <label for="zcode">邮箱验证码</label>
    <div class="row">
      <input id="zcode" type="text" inputmode="numeric" maxlength="6" placeholder="6 位验证码" autocomplete="one-time-code">
      <button id="zsend" type="button">获取验证码</button>
    </div>
    <button id="resetBtn" type="submit">重设密码并验证</button>
  </form>
  <p class="msg" id="msg"></p>
  <div class="links">
    <a id="toggleReg">没有账号？注册</a>
    <a id="toggleReset">忘记密码？</a>
    <a id="logoutLink" ${email ? '' : 'hidden'}>退出当前账号</a>
  </div>
  <div class="foot">提示：课程内容站 gahagahaga.eu.cc 不受此限制，可正常访问与分享。若你的邮箱尚未开通，请联系管理员加入「主站访问」名单。</div>
</div>
<script>
(function(){
  var msg=document.getElementById('msg');
  var lf=document.getElementById('loginForm'), rf=document.getElementById('regForm'), zf=document.getElementById('resetForm');
  var toggle=document.getElementById('toggleReg'), toggleReset=document.getElementById('toggleReset');
  var email=document.body.getAttribute('data-email')||'';
  var codeLeft=0, codeTimer=0;
  function setMsg(t, ok){ msg.textContent=t||''; msg.style.color=ok?'var(--accent)':'var(--danger)'; }
  function post(url, body){
    return fetch(url,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
      .then(function(r){ return r.json().catch(function(){return {};}).then(function(j){ return {ok:r.ok,j:j||{}}; }); })
      .catch(function(){ return {ok:false,j:{error:'网络不通，请稍后再试'}}; });
  }
  function resetCountdown(){
    clearInterval(codeTimer); codeLeft=0;
    ['rsend','zsend'].forEach(function(id){ var b=document.getElementById(id); if(b){b.disabled=false;b.textContent='获取验证码';} });
  }
  function startCountdown(sendBtn){
    clearInterval(codeTimer); codeLeft=60;
    sendBtn.disabled=true; sendBtn.textContent=codeLeft+'s 后重发';
    codeTimer=setInterval(function(){
      codeLeft--;
      if(codeLeft<=0){ resetCountdown(); return; }
      sendBtn.textContent=codeLeft+'s 后重发';
    },1000);
  }
  function showMode(mode){
    lf.hidden=mode!=='login'; rf.hidden=mode!=='register'; zf.hidden=mode!=='reset';
    toggle.textContent=mode==='login'?'没有账号？注册':'已有账号？去登录';
    toggleReset.hidden=mode!=='login';
    setMsg(''); resetCountdown();
  }
  toggle.addEventListener('click',function(){ showMode(lf.hidden?'register':'login'); });
  toggleReset.addEventListener('click',function(){ showMode('reset'); });
  function sendCode(purpose, sendBtn, mailId, codeId){
    if(codeLeft>0) return;
    var em=document.getElementById(mailId).value.trim().toLowerCase();
    if(!em){ setMsg('请先填写邮箱'); return; }
    if(!/^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/i.test(em)){ setMsg('邮箱格式不对'); return; }
    sendBtn.disabled=true; sendBtn.textContent='发送中…'; setMsg('',true);
    post('/api/auth?action=send',{email:em,purpose:purpose}).then(function(r){
      if(!r.ok){ sendBtn.disabled=false; sendBtn.textContent='获取验证码'; setMsg(r.j.error||'发送失败'); return; }
      startCountdown(sendBtn);
      setMsg(r.j.message||'验证码已发送，10 分钟内有效（含垃圾邮件）',true);
      try{ document.getElementById(codeId).focus(); }catch(e){}
    });
  }
  document.getElementById('rsend').addEventListener('click',function(){ sendCode('register',this,'remail','rcode'); });
  document.getElementById('zsend').addEventListener('click',function(){ sendCode('reset',this,'zemail','zcode'); });
  lf.addEventListener('submit',function(ev){
    ev.preventDefault();
    var em=document.getElementById('email').value.trim().toLowerCase(), pw=document.getElementById('pass').value;
    if(!em||!pw){setMsg('请填写邮箱和密码');return;}
    var btn=document.getElementById('submitBtn'); btn.disabled=true; setMsg('');
    post('/api/auth?action=login',{email:em,password:pw}).then(function(r){
      if(!r.ok){ btn.disabled=false; setMsg(r.j.error||'登录失败'); return; }
      document.getElementById('submitTxt').textContent='登录成功，正在验证…';
      location.reload();
    });
  });
  function submitWithCode(action, mailId, passId, codeId, btn, okTxt){
    var em=document.getElementById(mailId).value.trim().toLowerCase();
    var pw=document.getElementById(passId).value;
    var cd=document.getElementById(codeId).value.trim();
    if(!em||!pw){setMsg('请填写邮箱和密码');return;}
    if(pw.length<8){setMsg('密码至少 8 位');return;}
    if(!/^\d{6}$/.test(cd)){setMsg('请填写 6 位邮箱验证码');return;}
    btn.disabled=true; setMsg('',true);
    post('/api/auth?action='+action,{email:em,code:cd,password:pw}).then(function(r){
      if(!r.ok){ btn.disabled=false; setMsg(r.j.error||'操作失败'); return; }
      btn.textContent=okTxt;
      location.reload();
    });
  }
  rf.addEventListener('submit',function(ev){ ev.preventDefault(); submitWithCode('register','remail','rpass','rcode',document.getElementById('regBtn'),'注册成功，正在验证…'); });
  zf.addEventListener('submit',function(ev){ ev.preventDefault(); submitWithCode('reset','zemail','zpass','zcode',document.getElementById('resetBtn'),'重设成功，正在验证…'); });
  var lo=document.getElementById('logoutLink');
  if(lo) lo.addEventListener('click',function(){
    post('/api/auth?action=logout',{}).then(function(){ location.reload(); });
  });
})();
</script>
</body>
</html>`;
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);
  const path = url.pathname;

  // 原有保护：内部档案 / 函数源码 / 隐藏路径不对外
  if (path.startsWith('/_watch') || path.startsWith('/functions') || /\/\.[^/]/.test(path)) {
    return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }

  // 接口与公开静态资源放行（/api 自带登录/管理员校验）
  if (path.startsWith('/api/') || path.startsWith('/assets/')) return next();

  const acc = await readAccess(env);
  if (!acc.enabled) return next();

  const email = await getSessionEmail(env, request);
  if (email && (adminEmails(env).includes(email) || acc.emails.includes(email))) return next();

  return new Response(gateHtml(email), {
    status: 403,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Gahaga-Gate': 'main-access',
    },
  });
}
