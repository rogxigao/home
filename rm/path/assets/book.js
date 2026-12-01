/* Taurus 三线教材阅读器 */
(function(){
  const B = window.BOOK;
  if(!B) return;
  const $ = (s,r=document)=>r.querySelector(s);
  const $$ = (s,r=document)=>[...r.querySelectorAll(s)];
  const esc = s => String(s==null?"":s).replace(/[&<>"]/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[m]));
  const KEY = "book:"+B.id;
  let done = {};
  try{done = JSON.parse(localStorage.getItem(KEY)||"{}")}catch(e){done={}}
  let cur = null, step = 0;
  let quizState = {}; // lessonId -> {correct,total}

  const lessons = [];
  B.chapters.forEach((ch,ci)=>ch.lessons.forEach((ls,li)=>{ls._ch=ci;ls._li=li;lessons.push(ls)}));
  const byId = Object.fromEntries(lessons.map(x=>[x.id,x]));

  function save(){try{localStorage.setItem(KEY,JSON.stringify(done))}catch(e){}}
  function isDone(id){return !!done[id]}
  function mark(id,v=true){done[id]=v;save();renderTOC();renderProgress();}
  function progress(){
    const total=lessons.length, got=lessons.filter(x=>isDone(x.id)).length;
    return {total,got,p:total?Math.round(got/total*100):0};
  }

  /* ---------- 目录 ---------- */
  function renderTOC(){
    const q = ($("#tocSearch")?.value||"").trim().toLowerCase();
    $("#toc").innerHTML = B.chapters.map((ch,ci)=>{
      const ls = ch.lessons.filter(x=>!q || (x.title+" "+(x.objectives||[]).join(" ")).toLowerCase().includes(q));
      if(q && !ls.length) return "";
      const open = q || (cur && cur._ch===ci);
      return `<li class="ch ${open?"open":""}" data-ci="${ci}">
        <button type="button"><span class="n">${String(ci+1).padStart(2,"0")}</span><span>${esc(ch.title.replace(/^第.+?章\s*/,""))}</span><span class="arrow">▶</span></button>
        <ul class="ls">${ls.map(x=>`<li><a href="#${x.id}" class="${cur&&cur.id===x.id?"on":""}" data-id="${x.id}"><span class="dot"></span><span>${esc(x.title)}</span>${isDone(x.id)?'<span class="done">✓</span>':""}</a></li>`).join("")}</ul>
      </li>`;
    }).join("");
  }
  $("#toc").addEventListener("click",e=>{
    const ch=e.target.closest(".ch>button");
    if(ch){ch.parentElement.classList.toggle("open");return}
    const a=e.target.closest("a[data-id]");
    if(a){e.preventDefault();go(a.dataset.id);closeSide()}
  });
  $("#tocSearch")?.addEventListener("input",renderTOC);

  function renderProgress(){
    const p=progress();
    const el=$("#sideProg");
    if(el) el.innerHTML=`已完成 ${p.got}/${p.total} 课 · ${p.p}%<div class="bar"><i style="width:${p.p}%"></i></div>`;
    const tp=$("#topProg"); if(tp) tp.textContent=`${p.got}/${p.total} 课`;
  }

  /* ---------- 课程 ---------- */
  function go(id, push=true){
    const ls=byId[id]||lessons[0]; if(!ls) return;
    cur=ls; step=0;
    if(push) history.replaceState(null,"","#"+ls.id);
    renderTOC(); renderLesson();
    $(".content")?.scrollIntoView({block:"start"});
    window.scrollTo({top:0,behavior:"smooth"});
  }

  function renderLesson(){
    if(!cur) return;
    const ch=B.chapters[cur._ch];
    const t=cur.steps[step]||cur.steps[0];
    $("#crumb").textContent = `${ch.title} / 第 ${cur._li+1} 节`;
    $("#ltitle").textContent = cur.title;
    $("#lmeta").innerHTML = `<span>${esc(cur.dur||"")}</span><span>${esc(B.title)}</span><span>${isDone(cur.id)?"已完成":"未完成"}</span>`;
    if($("#cgoal")) $("#cgoal").textContent = "本章目标：" + (ch.goal||"");
    $("#obj").innerHTML = `<b>本节目标</b><ul>${(cur.objectives||[]).map(x=>`<li>${esc(x)}</li>`).join("")}</ul>`;
    $("#steps").innerHTML = cur.steps.map((s,i)=>`<button data-s="${i}" class="${i===step?"on":""} ${i<step?"done":""}"><span class="n">${i+1}</span>${esc(s.t)}</button>`).join("");
    renderStep();
  }

  function renderStep(){
    const t=cur.steps[step];
    $("#step").innerHTML = `<h2>${esc(t.t)}</h2>` + (t.blocks||[]).map(block).join("") + (t.widget?`<div class="widget" data-widget="${esc(t.widget)}"></div>`:"") + (t.quiz?`<div class="quizbox" data-quiz="1"></div>`:"");
    if(t.widget) initWidget($("#step .widget"),t.widget);
    if(t.quiz) renderQuiz(t.quiz);
    $("#key").innerHTML = cur.keys&&cur.keys.length ? `<b>本课关键点</b><ul>${cur.keys.map(x=>`<li>${esc(x)}</li>`).join("")}</ul>` : "";
    $("#refs").innerHTML = (cur.refs||[]).map(r=>`<a href="${r.u}" target="_blank" rel="noopener">${esc(r.t)} →</a>`).join("");
    $("#nav").innerHTML = `<button class="ghost" id="prevStep" ${step===0?"disabled":""}>← 上一步</button>
      <div style="display:flex;gap:8px">
        ${step<cur.steps.length-1?`<button class="primary" id="nextStep">下一步：${esc(cur.steps[step+1].t)} →</button>`:`<button class="primary" id="finish">${isDone(cur.id)?"已完成 ✓":"完成本课"}</button>`}
      </div>`;
    $("#prevStep")?.addEventListener("click",()=>{step=Math.max(0,step-1);renderLesson()});
    $("#nextStep")?.addEventListener("click",()=>{step=Math.min(cur.steps.length-1,step+1);renderLesson()});
    $("#finish")?.addEventListener("click",()=>{mark(cur.id);renderLesson()});
    $$("#steps button").forEach(b=>b.onclick=()=>{step=+b.dataset.s;renderLesson()});
  }

  function block(b){
    if(b.h) return `<h3>${esc(b.h)}</h3>`;
    if(b.p) return `<p>${esc(b.p)}</p>`;
    if(b.ul) return `<ul>${b.ul.map(x=>`<li>${esc(x)}</li>`).join("")}</ul>`;
    if(b.ol) return `<ol>${b.ol.map(x=>`<li>${esc(x)}</li>`).join("")}</ol>`;
    if(b.note) return `<div class="note">${esc(b.note)}</div>`;
    if(b.formula) return `<div class="formula">${esc(b.formula)}${b.small?`<small>${esc(b.small)}</small>`:""}</div>`;
    if(b.table) return `<table><thead><tr>${b.table.head.map(x=>`<th>${esc(x)}</th>`).join("")}</tr></thead><tbody>${b.table.rows.map(r=>`<tr>${r.map(x=>`<td>${esc(x)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
    if(b.details) return `<details class="deep"><summary>${esc(b.details.s)}</summary><div class="dbody">${esc(b.details.b)}</div></details>`;
    return "";
  }

  /* ---------- 测验 ---------- */
  function renderQuiz(qs){
    const box=$("#step .quizbox");
    quizState[cur.id]=quizState[cur.id]||{};
    box.innerHTML = `<div class="score" id="qscore"></div>` + qs.map((q,qi)=>`<div class="quiz" data-q="${qi}">
      <p class="q">${qi+1}. ${esc(q.q)}</p>
      <div class="opts">${q.options.map((o,oi)=>`<label class="opt"><input type="radio" name="q${qi}" value="${oi}"><span>${esc(o)}</span></label>`).join("")}</div>
      <div class="fb" id="fb${qi}"></div>
      <button class="again" data-a="${qi}">重做这题</button>
    </div>`).join("");
    box.addEventListener("change",e=>{
      const inp=e.target.closest('input[type="radio"]'); if(!inp) return;
      const card=inp.closest(".quiz"), qi=+card.dataset.q, ans=qs[qi].answer;
      const val=+inp.value;
      card.querySelectorAll(".opt").forEach((o,i)=>o.classList.toggle("correct",i===ans));
      card.querySelectorAll(".opt").forEach((o,i)=>o.classList.toggle("wrong",i===val&&val!==ans));
      const fb=$("#fb"+qi);
      fb.className="fb show "+(val===ans?"ok":"bad");
      fb.textContent=(val===ans?"答对了。":"再想想。")+" "+(qs[qi].why||"");
      quizState[cur.id][qi]=(val===ans);
      updateScore(qs);
    });
    box.addEventListener("click",e=>{
      const b=e.target.closest(".again"); if(!b) return;
      const qi=+b.dataset.a, card=b.closest(".quiz");
      card.querySelectorAll('input[type="radio"]').forEach(x=>x.checked=false);
      card.querySelectorAll(".opt").forEach(x=>x.classList.remove("correct","wrong"));
      const fb=$("#fb"+qi);fb.className="fb";fb.textContent="";
      delete quizState[cur.id][qi];updateScore(qs);
    });
    updateScore(qs);
  }
  function updateScore(qs){
    const st=quizState[cur.id]||{}, n=Object.values(st).filter(Boolean).length;
    const el=$("#qscore"); if(el) el.textContent=`已答对 ${n} / ${qs.length}`;
  }

  /* ---------- 互动组件 ---------- */
  function initWidget(box,type){
    const uid="w"+Math.random().toString(36).slice(2,7);
    if(type==="gear"){
      box.innerHTML=`<div class="wh"><b>传动比 / 扭矩计算</b><span>理想损耗，忽略效率</span></div>
      <div class="wgrid">
        <label>主动轮齿数 z1<input type="number" id="${uid}a" value="20" min="6" max="200"></label>
        <label>从动轮齿数 z2<input type="number" id="${uid}b" value="60" min="6" max="200"></label>
        <label>输入扭矩 T1 (N·m)<input type="number" id="${uid}c" value="2" step="0.1"></label>
        <label>输入转速 n1 (rpm)<input type="number" id="${uid}d" value="500" step="10"></label>
      </div><div class="wout" id="${uid}o"></div>`;
      const calc=()=>{const z1=+$("#"+uid+"a").value||1,z2=+$("#"+uid+"b").value||1,T1=+$("#"+uid+"c").value||0,n1=+$("#"+uid+"d").value||0;
        const i=z2/z1,T2=T1*i,n2=n1/i;
        $("#"+uid+"o").innerHTML=`<span class="cell">i = <b>${i.toFixed(2)}</b></span><span class="cell">T2 = <b>${T2.toFixed(2)} N·m</b></span><span class="cell">n2 = <b>${n2.toFixed(0)} rpm</b></span>`;};
      box.querySelectorAll("input").forEach(x=>x.oninput=calc);calc();
    } else if(type==="beam"){
      box.innerHTML=`<div class="wh"><b>悬臂梁挠度估算</b><span>δ = F L³ / (3 E I)，I = b h³ / 12</span></div>
      <div class="wgrid">
        <label>长度 L (mm)<input type="number" id="${uid}a" value="120"></label>
        <label>载荷 F (N)<input type="number" id="${uid}b" value="50"></label>
        <label>宽度 b (mm)<input type="number" id="${uid}c" value="20"></label>
        <label>高度 h (mm)<input type="number" id="${uid}d" value="8"></label>
        <label>弹性模量 E (GPa)<input type="number" id="${uid}e" value="200"></label>
      </div><div class="wout" id="${uid}o"></div>`;
      const calc=()=>{const L=+$("#"+uid+"a").value/1000,F=+$("#"+uid+"b").value,b=+$("#"+uid+"c").value/1000,h=+$("#"+uid+"d").value/1000,E=+$("#"+uid+"e").value*1e9;
        const I=b*Math.pow(h,3)/12, d=F*Math.pow(L,3)/(3*E*I)*1000;
        $("#"+uid+"o").innerHTML=`<span class="cell">I = <b>${(I*1e12).toFixed(0)} mm⁴</b></span><span class="cell">δ = <b>${d.toFixed(3)} mm</b></span>`;};
      box.querySelectorAll("input").forEach(x=>x.oninput=calc);calc();
    } else if(type==="rc"){
      box.innerHTML=`<div class="wh"><b>RC 充电曲线</b><span>τ = R × C，5τ 约到 99.3%</span></div>
      <div class="wgrid">
        <label>R (kΩ)<input type="number" id="${uid}a" value="10"></label>
        <label>C (µF)<input type="number" id="${uid}b" value="100"></label>
        <label>Vcc (V)<input type="number" id="${uid}c" value="3.3" step="0.1"></label>
      </div><div class="wout" id="${uid}o"></div><canvas id="${uid}cv" width="640" height="220"></canvas>`;
      const calc=()=>{const R=+$("#"+uid+"a").value*1000,C=+$("#"+uid+"b").value*1e-6,V=+$("#"+uid+"c").value;
        const tau=R*C; $("#"+uid+"o").innerHTML=`<span class="cell">τ = <b>${(tau*1000).toFixed(1)} ms</b></span><span class="cell">5τ = <b>${(tau*5000).toFixed(1)} ms</b></span>`;
        const cv=$("#"+uid+"cv"),ctx=cv.getContext("2d"),W=cv.width,H=cv.height;ctx.clearRect(0,0,W,H);
        ctx.strokeStyle="#d9d3c6";ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(40,H-25);ctx.lineTo(W-10,H-25);ctx.moveTo(40,10);ctx.lineTo(40,H-25);ctx.stroke();
        const tmax=Math.max(5*tau,0.001);ctx.strokeStyle="#0F6E66";ctx.lineWidth=2;ctx.beginPath();
        for(let k=0;k<=200;k++){const t=tmax*k/200,v=V*(1-Math.exp(-t/tau));const x=40+(W-50)*k/200,y=(H-25)-(H-45)*v/Math.max(V,0.001);k?ctx.lineTo(x,y):ctx.moveTo(x,y)}
        ctx.stroke();ctx.fillStyle="#8B8C90";ctx.font="11px monospace";ctx.fillText("0",30,H-10);ctx.fillText((tmax*1000).toFixed(0)+" ms",W-70,H-10);ctx.fillText(V.toFixed(1)+" V",5,18);};
      box.querySelectorAll("input").forEach(x=>x.oninput=calc);calc();
    } else if(type==="pid"){
      box.innerHTML=`<div class="wh"><b>PID 阶跃响应</b><span>一阶对象 0.5s，观察超调/稳态</span></div>
      <div class="wgrid">
        <label>Kp<input type="range" id="${uid}a" min="0" max="8" step="0.1" value="2.5"></label>
        <label>Ki<input type="range" id="${uid}b" min="0" max="5" step="0.1" value="1.2"></label>
        <label>Kd<input type="range" id="${uid}c" min="0" max="2" step="0.05" value="0.2"></label>
      </div><div class="wout" id="${uid}o"></div><canvas id="${uid}cv" width="640" height="220"></canvas>`;
      const calc=()=>{const kp=+$("#"+uid+"a").value,ki=+$("#"+uid+"b").value,kd=+$("#"+uid+"c").value;
        const dt=0.01,T=6,N=Math.round(T/dt);let y=0,v=0,e=0,ie=0,de=0,pe=0;const ys=[];
        const tgt=1;
        for(let k=0;k<N;k++){e=tgt-y;ie+=e*dt;de=(e-pe)/dt;pe=e;const u=kp*e+ki*ie+kd*de;v+=(u-y-0.8*v)/0.5*dt;y+=v*dt;ys.push(y)}
        const peak=Math.max(...ys),ss=ys[ys.length-1],overshoot=Math.max(0,(peak-1)*100);
        $("#"+uid+"o").innerHTML=`<span class="cell">峰值 <b>${peak.toFixed(2)}</b></span><span class="cell">超调 <b>${overshoot.toFixed(0)}%</b></span><span class="cell">稳态 <b>${ss.toFixed(2)}</b></span>`;
        const cv=$("#"+uid+"cv"),ctx=cv.getContext("2d"),W=cv.width,H=cv.height;ctx.clearRect(0,0,W,H);
        ctx.strokeStyle="#d9d3c6";ctx.beginPath();ctx.moveTo(40,H-25);ctx.lineTo(W-10,H-25);ctx.moveTo(40,10);ctx.lineTo(40,H-25);ctx.stroke();
        ctx.strokeStyle="#b9a86f";ctx.setLineDash([4,4]);ctx.beginPath();ctx.moveTo(40,(H-25)-(H-45)*1/2);ctx.lineTo(W-10,(H-25)-(H-45)*1/2);ctx.stroke();ctx.setLineDash([]);
        ctx.strokeStyle="#0F6E66";ctx.lineWidth=2;ctx.beginPath();
        ys.forEach((v,k)=>{const x=40+(W-50)*k/(N-1),y=(H-25)-(H-45)*Math.min(v,2)/2;k?ctx.lineTo(x,y):ctx.moveTo(x,y)});ctx.stroke();};
      box.querySelectorAll("input").forEach(x=>x.oninput=calc);calc();
    } else if(type==="ldo"){
      box.innerHTML=`<div class="wh"><b>LDO 功耗与结温</b><span>P = (Vin − Vout) × I</span></div>
      <div class="wgrid">
        <label>Vin (V)<input type="number" id="${uid}a" value="12" step="0.1"></label>
        <label>Vout (V)<input type="number" id="${uid}b" value="5" step="0.1"></label>
        <label>I (A)<input type="number" id="${uid}c" value="0.5" step="0.05"></label>
        <label>Rθja (°C/W)<input type="number" id="${uid}d" value="50"></label>
      </div><div class="wout" id="${uid}o"></div>`;
      const calc=()=>{const vin=+$("#"+uid+"a").value,vout=+$("#"+uid+"b").value,i=+$("#"+uid+"c").value,r=+$("#"+uid+"d").value;
        const p=(vin-vout)*i,tr=p*r,tj=25+tr;
        $("#"+uid+"o").innerHTML=`<span class="cell">P = <b>${p.toFixed(2)} W</b></span><span class="cell">温升 = <b>${tr.toFixed(0)} ℃</b></span><span class="cell">Tj ≈ <b>${tj.toFixed(0)} ℃</b></span>`;};
      box.querySelectorAll("input").forEach(x=>x.oninput=calc);calc();
    } else if(type==="divider"){
      box.innerHTML=`<div class="wh"><b>电阻分压</b><span>Vout = Vin × R2 / (R1 + R2)</span></div>
      <div class="wgrid">
        <label>Vin (V)<input type="number" id="${uid}a" value="12" step="0.1"></label>
        <label>R1 (kΩ)<input type="number" id="${uid}b" value="10" step="0.1"></label>
        <label>R2 (kΩ)<input type="number" id="${uid}c" value="3.3" step="0.1"></label>
      </div><div class="wout" id="${uid}o"></div>`;
      const calc=()=>{const vin=+$("#"+uid+"a").value,r1=+$("#"+uid+"b").value*1000,r2=+$("#"+uid+"c").value*1000;
        const vout=vin*r2/(r1+r2),i=vin/(r1+r2),p=i*i*(r1+r2);
        $("#"+uid+"o").innerHTML=`<span class="cell">Vout = <b>${vout.toFixed(2)} V</b></span><span class="cell">I = <b>${(i*1000).toFixed(3)} mA</b></span><span class="cell">P = <b>${(p*1000).toFixed(2)} mW</b></span>`;};
      box.querySelectorAll("input").forEach(x=>x.oninput=calc);calc();
    } else if(type==="can"){
      box.innerHTML=`<div class="wh"><b>CAN 位定时</b><span>位时间 = Prescaler × (1 + TSEG1 + TSEG2) / fclk</span></div>
      <div class="wgrid">
        <label>时钟 fclk (MHz)<input type="number" id="${uid}a" value="54"></label>
        <label>Prescaler<input type="number" id="${uid}b" value="6"></label>
        <label>TSEG1 (tq)<input type="number" id="${uid}c" value="13"></label>
        <label>TSEG2 (tq)<input type="number" id="${uid}d" value="4"></label>
      </div><div class="wout" id="${uid}o"></div>`;
      const calc=()=>{const f=+$("#"+uid+"a").value*1e6,p=+$("#"+uid+"b").value,t1=+$("#"+uid+"c").value,t2=+$("#"+uid+"d").value;
        const n=1+t1+t2,bit=f/(p*n),sp=(1+t1)/n*100,tq=p/f*1e9;
        $("#"+uid+"o").innerHTML=`<span class="cell">位速率 = <b>${(bit/1000).toFixed(0)} kbit/s</b></span><span class="cell">采样点 = <b>${sp.toFixed(1)}%</b></span><span class="cell">tq = <b>${tq.toFixed(1)} ns</b></span>`;};
      box.querySelectorAll("input").forEach(x=>x.oninput=calc);calc();
    }
  }

  /* ---------- 顶栏 / 移动端 ---------- */
  function closeSide(){$(".side")?.classList.remove("on");$("#scrim")?.classList.remove("on")}
  $("#menu")?.addEventListener("click",()=>{$(".side")?.classList.toggle("on");$("#scrim")?.classList.toggle("on")});
  $("#scrim")?.addEventListener("click",closeSide);
  $("#prevLesson")?.addEventListener("click",()=>{const i=lessons.findIndex(x=>x.id===cur.id);if(i>0)go(lessons[i-1].id)});
  $("#nextLesson")?.addEventListener("click",()=>{const i=lessons.findIndex(x=>x.id===cur.id);if(i<lessons.length-1)go(lessons[i+1].id)});

  /* ---------- 启动 ---------- */
  const start = (location.hash||"").slice(1);
  go(byId[start]?start:lessons[0].id,false);
  renderProgress();
})();
