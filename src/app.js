(function(){
  "use strict";
  // 版本号由构建脚本从 version.json 注入（见 build.mjs）。请勿手改此行。
  var APP_VERSION = "__APP_VERSION__";
  var LS = "talk_translator_settings_v2";
  var state = {
    langA: "zh-CN", langB: "en-US",
    engine: "mymemory",
    azureKey: "", azureRegion: "",
    azureEndpoint: "https://api.cognitive.microsofttranslator.com",
    speak: true, face: false
  };
  try { Object.assign(state, JSON.parse(localStorage.getItem(LS) || "{}")); } catch(e){}

  var $ = function(id){ return document.getElementById(id); };
  var statusDot = $("statusDot"), statusText = $("statusText");
  function setStatus(msg, kind){ statusText.textContent = msg; statusDot.className = "dot" + (kind?(" "+kind):""); }

  // 语言注册表：code=内部/BCP47, mm=MyMemory langpair 码
  var LANGS = [
    {code:"zh-CN", label:"中文",       mm:"zh-CN"},
    {code:"en-US", label:"English",    mm:"en"},
    {code:"ru-RU", label:"Русский",    mm:"ru"},
    {code:"fr-FR", label:"Français",   mm:"fr"},
    {code:"de-DE", label:"Deutsch",    mm:"de"},
    {code:"ja-JP", label:"日本語",      mm:"ja"},
    {code:"ko-KR", label:"한국어",      mm:"ko"},
    {code:"es-ES", label:"Español",    mm:"es"},
    {code:"it-IT", label:"Italiano",   mm:"it"},
    {code:"pt-BR", label:"Português",  mm:"pt-BR"},
    {code:"th-TH", label:"ไทย",         mm:"th"},
    {code:"vi-VN", label:"Tiếng Việt", mm:"vi"},
    {code:"ar-SA", label:"العربية",    mm:"ar"}
  ];
  var LANGMAP = {}; LANGS.forEach(function(l){ LANGMAP[l.code]=l; });
  // 旧设置里可能残留不在列表的语言，回退到英文
  if(!LANGMAP[state.langA]) state.langA = "en-US";
  if(!LANGMAP[state.langB]) state.langB = "zh-CN";
  function lang(code){ return LANGMAP[code] || {code:code,label:code,mm:(code||"").split("-")[0]}; }
  function labelOf(code){ return lang(code).label; }
  function speechLang(code){ return code; }   // BCP47，用于语音识别
  function ttsLang(code){ return code; }      // 用于语音合成
  function mmLang(code){ return lang(code).mm; } // 用于 MyMemory

  // 把语言列表填充到 <select>
  function fillLangSelect(sel, selected){
    sel.innerHTML = "";
    LANGS.forEach(function(l){
      var o = document.createElement("option");
      o.value = l.code; o.textContent = l.label;
      sel.appendChild(o);
    });
    sel.value = selected;
  }

  // 持久化输入
  function refreshLangs(){
    var sa=$("langSelA"), sb=$("langSelB");
    if(sa.value!==state.langA) sa.value=state.langA;
    if(sb.value!==state.langB) sb.value=state.langB;
    $("srcA").textContent = labelOf(state.langA)+" → "+labelOf(state.langB);
    $("srcB").textContent = labelOf(state.langB)+" → "+labelOf(state.langA);
    $("srcA").classList.add("empty");
    $("srcB").classList.add("empty");
  }

  /* ---------- 翻译（引擎路由 + 降级链路 + 限流退避） ---------- */
  var AZURE_DEFAULT_EP = "https://api.cognitive.microsofttranslator.com";
  function sleep(ms){ return new Promise(function(r){ setTimeout(r, ms); }); }
  function baseOf(code){ return (code||"").toLowerCase().slice(0,2); }
  // 免费接口 MyMemory 仅中英（zh/en）之间可靠；其它语向需 Azure 才有质量保证
  function reliablePair(from, to){
    var a=baseOf(from), b=baseOf(to);
    return (a==="zh"||a==="en") && (b==="zh"||b==="en");
  }
  function azureUsable(){ return !!(state.azureKey && state.engine==="azure"); }

  // 返回 { text, engine, warn }；warn 非空表示发生了降级或需要提醒用户
  async function translate(text, from, to){
    if(!text.trim()) return { text:"", engine:"none", warn:"" };
    if(azureUsable()){
      try{
        var out = await translateAzure(text, from, to);
        return { text: out, engine: "Azure", warn: "" };
      }catch(e){
        var reason = (e && e.message) ? e.message : "错误";
        // Azure 抖动/失败 → 降级到 MyMemory 兜底
        try{
          var mm = await translateMyMemory(text, from, to);
          var w = "Azure 暂不可用（"+reason+"），已降级到免费接口";
          if(!reliablePair(from, to)) w += "；该语向免费接口质量有限，建议检查 Azure 密钥/区域";
          return { text: mm, engine: "Azure→MyMemory", warn: w };
        }catch(e2){
          throw new Error("Azure 失败（"+reason+"）且免费接口也失败（"+((e2&&e2.message)||"错误")+"）");
        }
      }
    }
    // 无可用 Azure：用免费接口；非中英语向时给出质量提醒
    var out2 = await translateMyMemory(text, from, to);
    var warn = "";
    if(!reliablePair(from, to)){
      warn = "该语向建议启用 Azure（免费接口仅中英可靠），当前结果仅供参考";
    }
    return { text: out2, engine: "MyMemory", warn: warn };
  }

  async function translateMyMemory(text, from, to){
    var url = "https://api.mymemory.translated.net/get?q="+encodeURIComponent(text)+
              "&langpair="+mmLang(from)+"|"+mmLang(to);
    var r = await fetch(url);
    if(!r.ok) throw new Error("HTTP "+r.status);
    var j = await r.json();
    var out = j && j.responseData && j.responseData.translatedText;
    if(!out) throw new Error("无译文");
    // MyMemory 有时返回大写标签，清理
    out = String(out).replace(/<br\/?>/g," ").trim();
    return out;
  }

  // 内部码 → Azure Translator 语种码
  function azCode(code){
    if(code==="zh-CN") return "zh-Hans";
    if(code==="pt-BR") return "pt";
    return (code||"").split("-")[0];
  }
  // 单次 Azure 请求（可指定端点覆盖，用于容错回退）
  async function translateAzureOnce(text, from, to, epOverride){
    var ep = (epOverride || state.azureEndpoint || AZURE_DEFAULT_EP).replace(/\/+$/,"");
    var url = ep + "/translate?api-version=3.0&to=" + encodeURIComponent(azCode(to));
    if(azCode(from)) url += "&from=" + encodeURIComponent(azCode(from));
    var headers = {
      "Ocp-Apim-Subscription-Key": state.azureKey,
      "Content-Type": "application/json"
    };
    if(state.azureRegion) headers["Ocp-Apim-Subscription-Region"] = state.azureRegion;
    var r;
    try{
      r = await fetch(url, { method:"POST", headers:headers, body: JSON.stringify([{ Text:text }]) });
    }catch(netErr){
      var er = new Error("网络错误("+netErr.message+")"); er.network = true; throw er;
    }
    if(!r.ok){
      var t = "";
      try{ t = await r.text(); }catch(_){}
      var err = new Error("HTTP "+r.status+" "+(t||"").slice(0,120));
      err.status = r.status;
      err.retryAfter = 0;
      try{ err.retryAfter = parseFloat(r.headers.get("Retry-After")||"") || 0; }catch(_){}
      throw err;
    }
    var j = await r.json();
    var out = j && j[0] && j[0].translations && j[0].translations[0] && j[0].translations[0].text;
    if(!out) throw new Error("无译文");
    return out;
  }
  // Azure 调用：限流(429)/5xx/网络错误自动退避重试；自定义端点网络失败时回退默认端点
  async function translateAzure(text, from, to){
    var max = 3;
    var usingCustom = !!(state.azureEndpoint && state.azureEndpoint !== AZURE_DEFAULT_EP);
    for(var attempt=1; attempt<=max; attempt++){
      try{
        return await translateAzureOnce(text, from, to);
      }catch(e){
        if(e.status===429 && attempt<max){
          var ra = (e.retryAfter>0 ? e.retryAfter*1000 : 1000);
          if(ra>3000) ra=3000;
          setStatus("Azure 限流，稍候 "+Math.round(ra/1000)+"s 后重试 "+attempt+"/"+max+" …","warn");
          await sleep(ra); continue;
        }
        if((e.status>=500 && e.status<=599) && attempt<max){
          await sleep(600*attempt); continue;
        }
        if(e.network){
          if(usingCustom && attempt===1){
            try{ return await translateAzureOnce(text, from, to, AZURE_DEFAULT_EP); }
            catch(e2){ if(e2.status===429 && attempt<max){ await sleep(1000); continue; } throw e2; }
          }
          if(attempt<max){ await sleep(600*attempt); continue; }
        }
        if(e.status===401 || e.status===403 || e.status===404){
          throw new Error("Azure 鉴权/区域有误(HTTP "+e.status+")，请检查密钥与区域");
        }
        throw e;
      }
    }
    throw new Error("Azure 多次重试仍失败");
  }

  /* ---------- 语音合成 ---------- */
  var cachedVoices = [];
  var keepaliveTimer = null;
  function loadVoices(){
    if(!("speechSynthesis" in window)) return;
    var vv = window.speechSynthesis.getVoices() || [];
    if(vv.length){ cachedVoices = vv; return; }
    // 列表为空：用一个空语音触发 Chrome 异步加载（随后会派发 onvoiceschanged）
    try{ window.speechSynthesis.speak(new SpeechSynthesisUtterance("")); }catch(e){}
  }
  function pickVoice(prefLang){
    loadVoices();
    var list = cachedVoices;
    var p = (prefLang||"").toLowerCase().replace("_","-");
    var base = p.slice(0,2);
    var norm = function(x){ return (x.lang||"").toLowerCase().replace("_","-"); };
    var isLocal = function(v){ return v.localService; };
    var localFull = list.filter(function(v){return isLocal(v) && norm(v)===p;});
    var localBase = list.filter(function(v){return isLocal(v) && norm(v).indexOf(base)===0;});
    var localAny  = list.filter(isLocal);
    var anyBase   = list.filter(function(v){return norm(v).indexOf(base)===0;});
    // 关键：本地语音优先级 > 匹配语言的云端语音，避免华为网络下云端 Google 语音发不出声
    return localFull[0] || localBase[0] || localAny[0] || anyBase[0] || list[0] || null;
  }
  function clearKeepalive(){ if(keepaliveTimer){ clearInterval(keepaliveTimer); keepaliveTimer=null; } }

  /* 朗读接龙：开启后新的朗读排队连读，而不是打断上一句 */
  var readQueue = [];
  var speakingNow = false;
  var chain = false;
  function drainQueue(){
    if(readQueue.length){
      var n = readQueue.shift();
      setTimeout(function(){ realSpeak(n.text, n.lang); }, 120);
      return true;
    }
    return false;
  }
  function setChain(on){
    chain = !!on; state.chain = chain; saveState();
    var b = $("chainBtn");
    if(b){ b.style.background = chain ? "var(--b)" : "var(--chip)"; b.textContent = chain ? "接龙中" : "接龙"; }
    var s = $("setChain"); if(s) s.value = chain ? "on" : "off";
    if(!chain){ readQueue = []; }
  }
  function speak(text, langCode){
    if(!("speechSynthesis" in window)){ setStatus("此浏览器不支持语音合成","warn"); return false; }
    if(!text) return false;
    if(!chain){ readQueue = []; return realSpeak(text, langCode); }   // 普通模式：打断旧的
    if(speakingNow){ readQueue.push({text:text, lang:langCode}); setStatus("接龙朗读：已排队 "+readQueue.length+" 条","live"); return true; }
    return realSpeak(text, langCode);
  }
  function realSpeak(text, langCode){
    var synth = window.speechSynthesis;
    // 先解除"卡住/静音"状态：cancel + resume
    clearKeepalive();
    try{ synth.cancel(); }catch(e){}
    try{ synth.resume(); }catch(e){}
    function go(){
      loadVoices();
      if(!cachedVoices.length){ setStatus("正在加载语音列表…请过一秒再点一次 🔊","warn"); return; }
      speakingNow = true;
      var v = pickVoice(ttsLang(langCode));
      var u = new SpeechSynthesisUtterance(text);
      if(v){ u.voice = v; u.lang = v.lang || ttsLang(langCode); }
      else { u.lang = ttsLang(langCode); }
      u.rate = 1.0; u.pitch = 1.0; u.volume = 1.0;
      u.onstart = function(){ setStatus("正在朗读…（"+(u.voice?u.voice.name:"默认")+"）"+(readQueue.length?("（队列还有 "+readQueue.length+"）"):""),"live"); };
      u.onend   = function(){ clearKeepalive(); speakingNow=false; if(chain && drainQueue()) return; setStatus("朗读结束，可点 🔊 重听","ok"); };
      u.onerror = function(e){
        clearKeepalive(); speakingNow=false;
        var err = e && e.error;
        if(err==="interrupted"){ if(chain) drainQueue(); return; }
        if(err==="not-allowed"){ setStatus("浏览器拦截自动发声，请点 🔊 手动朗读","warn"); if(chain) drainQueue(); return; }
        setStatus("朗读出错("+err+")，语音："+(u.voice?u.voice.name:"默认"),"warn");
        if(chain) drainQueue();
      };
      try{ synth.speak(u); }catch(err){ speakingNow=false; setStatus("朗读启动失败："+err.message,"warn"); if(chain) drainQueue(); return; }
      // 续播保护：防 15s 截断，也用于解除 pause 卡死
      clearKeepalive();
      keepaliveTimer = setInterval(function(){
        if(synth.speaking || synth.paused){ try{ synth.resume(); }catch(e){} }
        else { clearKeepalive(); }
      }, 6000);
    }
    // cancel 后隔一帧再开播，规避"取消后首句被吞"
    setTimeout(go, 50);
    return true;
  }

  /* ---------- 语音识别（Web Speech API） ---------- */
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var srOk = !!SR;
  var recognizing = null; // {side, rec}

  function startRecognize(side, onFinal, onErr, onStart, onEnd){
    if(!srOk){ onErr("此浏览器不支持语音识别（华为无谷歌服务常见）。请改用输入框打字。"); return; }
    var code = side==="A"?state.langA:state.langB;
    var rec = new SR();
    rec.lang = speechLang(code);
    rec.interimResults = true;
    rec.continuous = false;
    var got = false;
    rec.onstart = function(){ onStart && onStart(); };
    rec.onresult = function(ev){
      var interim="", final="";
      for(var i=ev.resultIndex;i<ev.results.length;i++){
        var t=ev.results[i][0].transcript;
        if(ev.results[i].isFinal) final+=t; else interim+=t;
      }
      if(interim && !final){ onFinal(interim, true); }
      if(final){ got=true; onFinal(final, false); }
    };
    rec.onerror = function(ev){ onErr(ev.error==="not-allowed"?"请在浏览器允许麦克风权限":"识别出错("+ev.error+")，可改用文字输入"); };
    rec.onend = function(){ onEnd && onEnd(); if(!got){} };
    try{ rec.start(); recognizing={side:side, rec:rec}; }
    catch(e){ onErr("无法启动录音："+e.message); }
  }
  function stopRecognize(){ if(recognizing){ try{recognizing.rec.stop();}catch(e){} recognizing=null; } }

  /* ---------- 处理一侧的一次发言 ---------- */
  async function handleUtterance(side, sourceText){
    sourceText = (sourceText||"").trim();
    if(!sourceText) return;
    var from = side==="A"?state.langA:state.langB;
    var to   = side==="A"?state.langB:state.langA;
    var srcEl = $(side==="A"?"srcA":"srcB");
    var dstEl = $(side==="A"?"dstA":"dstB");
    var oppDst = $(side==="A"?"dstB":"dstA");
    var oppSrc = $(side==="A"?"srcB":"srcA");

    srcEl.classList.remove("empty"); srcEl.textContent = sourceText;
    dstEl.classList.add("empty"); dstEl.textContent = "翻译中…";
    setStatus("翻译中："+labelOf(from)+" → "+labelOf(to), "live");
    try{
      var res = await translate(sourceText, from, to);
      var out = res.text;
      // 同侧显示译文（自己看得到自己说了什么+译文）
      dstEl.classList.remove("empty"); dstEl.textContent = out;
      // 对方侧大字显示译文
      oppDst.classList.remove("empty"); oppDst.textContent = out;
      // 记录译文语言，供朗读按钮使用
      dstEl.dataset.lang = to; oppDst.dataset.lang = to;
      saveMessage(from, to, sourceText, out);
      if(state.speak) speak(out, to);
      if(res.warn){ setStatus(res.warn, "warn"); }
      else{ setStatus("已完成（"+res.engine+"），可点 🔊 重听译文", "ok"); }
    }catch(e){
      dstEl.textContent = "翻译失败："+e.message;
      setStatus("翻译失败："+e.message, "err");
    }
  }

  function clearOpposite(){ /* 保持上一次显示，简单起见不清 */ }

  /* ---------- 对话记录（SQLite via sql.js + IndexedDB 持久化） ---------- */
  var MAXHIST = 1000;
  var SQL = null, db = null;

  function idbOpen(){
    return new Promise(function(res,rej){
      if(!("indexedDB" in window)) return rej(new Error("此浏览器不支持 IndexedDB"));
      var req = indexedDB.open("talktrans_db", 1);
      req.onupgradeneeded = function(){ req.result.createObjectStore("kv"); };
      req.onsuccess = function(){ res(req.result); };
      req.onerror = function(){ rej(req.error); };
    });
  }
  function idbGet(){
    return idbOpen().then(function(d){ return new Promise(function(res,rej){
      var tx=d.transaction("kv").objectStore("kv").get("db");
      tx.onsuccess=function(){ res(tx.result||null); }; tx.onerror=function(){ rej(tx.error); };
    });});
  }
  function idbPut(data){
    return idbOpen().then(function(d){ return new Promise(function(res,rej){
      var tx=d.transaction("kv","readwrite"); tx.objectStore("kv").put(data,"db");
      tx.oncomplete=function(){ res(); }; tx.onerror=function(){ rej(tx.error); };
    });});
  }

  async function initDB(){
    try{
      if(typeof window.initSqlJs!=="function"){ setStatus("SQLite 引擎未加载（CDN 不可达），历史记录将不会被保存","warn"); return false; }
      SQL = await window.initSqlJs({ locateFile: function(f){ return "https://cdn.jsdelivr.net/npm/sql.js@1.8.0/dist/"+f; } });
      var saved = await idbGet();
      db = saved ? new SQL.Database(new Uint8Array(saved)) : new SQL.Database();
      db.run("CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, from_code TEXT, to_code TEXT, source TEXT, translation TEXT);");
      return true;
    }catch(e){ db=null; setStatus("SQLite 初始化失败："+e.message,"warn"); return false; }
  }

  function saveMessage(fromCode, toCode, src, tr){
    if(!db) return;
    try{
      db.run("INSERT INTO messages(ts,from_code,to_code,source,translation) VALUES(?,?,?,?,?);", [Date.now(), fromCode, toCode, src, tr]);
      db.run("DELETE FROM messages WHERE id NOT IN (SELECT id FROM messages ORDER BY ts DESC, id DESC LIMIT "+MAXHIST+");");
      var data = db.export();
      idbPut(data).catch(function(){});
      resetPage(); renderHistory();
    }catch(e){ setStatus("保存记录失败："+e.message,"warn"); }
  }

  function clearMessages(){
    if(!db){ $("log").innerHTML=""; return; }
    try{ db.run("DELETE FROM messages;"); }catch(e){}
    try{ db.run("DELETE FROM sqlite_sequence WHERE name='messages';"); }catch(e){}
    idbPut(db.export()).catch(function(){});
    renderHistory();
  }

  var lastCount = 0, shownCount = 0;
  var filterText = "", filterPair = "", filterFrom = 0, filterTo = 0;
  // 历史分页：一次只渲染 renderLimit 条 DOM，点“加载更多”再增加，避免移动端一次渲染上千条卡顿
  var PAGE = 50;
  var renderLimit = PAGE;
  function resetPage(){ renderLimit = PAGE; }

  // 把文本写入 el，并将其中与 q（小写）匹配的片段高亮为 <mark>
  function highlightInto(el, text, q){
    el.textContent = "";
    if(!q){ el.appendChild(document.createTextNode(text+" ")); return; }
    var lower = (text||"").toLowerCase(), idx = 0, pos;
    while((pos = lower.indexOf(q, idx)) >= 0){
      if(pos > idx) el.appendChild(document.createTextNode(text.slice(idx, pos)));
      var m = document.createElement("mark"); m.textContent = text.slice(pos, pos+q.length);
      el.appendChild(m);
      idx = pos + q.length;
    }
    if(idx < text.length) el.appendChild(document.createTextNode(text.slice(idx)));
    el.appendChild(document.createTextNode(" "));
  }
  function isFiltering(){ return !!(filterText || filterPair || filterFrom || filterTo); }

  function getTotalCount(){
    if(!db) return 0;
    try{ var r=db.exec("SELECT COUNT(*) FROM messages;"); return (r&&r[0]&&r[0].values&&r[0].values[0])?r[0].values[0][0]:0; }catch(e){ return 0; }
  }
  // 依据库中实际出现过的语言对，重建筛选下拉，并尽量保留当前选择
  function refreshPairOptions(){
    var sel = $("pairFilter"); if(!sel) return;
    var pairs = [];
    if(db){ try{ var o=db.exec("SELECT DISTINCT from_code,to_code FROM messages ORDER BY from_code,to_code;"); pairs=(o&&o[0]&&o[0].values)?o[0].values:[]; }catch(e){} }
    sel.innerHTML="";
    var o0=document.createElement("option"); o0.value=""; o0.textContent="全部语言对"; sel.appendChild(o0);
    pairs.forEach(function(p){ var o=document.createElement("option"); o.value=p[0]+"|"+p[1]; o.textContent=labelOf(p[0])+" → "+labelOf(p[1]); sel.appendChild(o); });
    var exists=false; for(var i=0;i<sel.options.length;i++){ if(sel.options[i].value===filterPair){ exists=true; break; } }
    if(!exists) filterPair="";
    sel.value=filterPair;
  }
  function updateHistoryLabel(){
    var open = $("log").classList.contains("open");
    var base = isFiltering()
      ? "对话记录（显示 "+shownCount+" / 共 "+lastCount+" · 最多"+MAXHIST+"）"
      : "对话记录（"+lastCount+" 条 · 最多"+MAXHIST+"）";
    $("logToggle").textContent = (open?"▾":"▸")+" "+base;
  }

  function downloadBlob(content, mime, filename){
    try{
      var blob=new Blob([content],{type:mime});
      var url=URL.createObjectURL(blob);
      var a=document.createElement("a"); a.href=url; a.download=filename;
      document.body.appendChild(a); a.click();
      setTimeout(function(){ document.body.removeChild(a); URL.revokeObjectURL(url); },1000);
      return true;
    }catch(e){ setStatus("下载失败："+e.message,"warn"); return false; }
  }
  function stamp(){ return new Date().toISOString().slice(0,19).replace(/[:T]/g,"-"); }

  function makeReadBtn(text, langCode, title){
    var rb=document.createElement("button"); rb.type="button"; rb.className="rowread"; rb.textContent="🔊";
    rb.title=title; rb.dataset.lang=langCode; rb.dataset.text=text;
    return rb;
  }

  function renderHistory(){
    var log = $("log");
    if(!db){ lastCount=0; shownCount=0; refreshPairOptions(); updateHistoryLabel(); log.innerHTML = '<div class="row"><div class="who">历史记录不可用（未加载 SQLite）</div></div>'; return; }
    var total = getTotalCount();
    var out=[];
    try{ out = db.exec("SELECT id,ts,from_code,to_code,source,translation FROM messages ORDER BY ts DESC, id DESC LIMIT "+MAXHIST+";"); }catch(e){}
    var all = (out.length && out[0] && out[0].values) ? out[0].values : [];
    refreshPairOptions();
    var ftxt = filterText.toLowerCase();
    var rows = all.filter(function(v){
      if(filterPair && (v[2]+"|"+v[3])!==filterPair) return false;
      if(filterFrom && v[1]<filterFrom) return false;
      if(filterTo && v[1]>filterTo) return false;
      if(ftxt){ var s=(v[4]||"").toLowerCase(), t=(v[5]||"").toLowerCase(); if(s.indexOf(ftxt)<0 && t.indexOf(ftxt)<0) return false; }
      return true;
    });
    lastCount = total; shownCount = rows.length;
    log.innerHTML="";
    if(!rows.length){
      updateHistoryLabel();
      var empty=document.createElement("div"); empty.className="row";
      var ew=document.createElement("div"); ew.className="who";
      ew.textContent = (total>0) ? "无匹配记录" : "暂无对话记录";
      empty.appendChild(ew); log.appendChild(empty); return;
    }
    var shown = rows.slice(0, renderLimit);
    shown.forEach(function(v){
      var id=v[0], ts=v[1], fc=v[2], tc=v[3], src=v[4], tr=v[5];
      var row=document.createElement("div"); row.className="drow"; row.dataset.id=id;
      var meta=document.createElement("div"); meta.className="dmeta";
      var who=document.createElement("span"); who.textContent=labelOf(fc)+" → "+labelOf(tc);
      var sp=document.createElement("span"); sp.className="spacer";
      var tm=document.createElement("span"); tm.textContent=new Date(ts).toLocaleString();
      var del=document.createElement("button"); del.type="button"; del.className="rowdel"; del.textContent="✕"; del.title="删除这条记录"; del.dataset.id=id;
      meta.appendChild(who); meta.appendChild(sp); meta.appendChild(tm); meta.appendChild(del);
      var bubs=document.createElement("div"); bubs.className="bubbles";
      var bl=document.createElement("div"); bl.className="dbubble left";
      var blt=document.createElement("span"); blt.className="tag"; blt.textContent="说 · "+labelOf(fc);
      var blx=document.createElement("div"); blx.className="txt"; highlightInto(blx, src, ftxt); blx.appendChild(makeReadBtn(src, fc, "朗读原文"));
      bl.appendChild(blt); bl.appendChild(blx);
      var br=document.createElement("div"); br.className="dbubble right";
      var brt=document.createElement("span"); brt.className="tag"; brt.textContent="听 · "+labelOf(tc);
      var brx=document.createElement("div"); brx.className="txt"; highlightInto(brx, tr, ftxt); brx.appendChild(makeReadBtn(tr, tc, "朗读译文"));
      br.appendChild(brt); br.appendChild(brx);
      bubs.appendChild(bl); bubs.appendChild(br);
      row.appendChild(meta); row.appendChild(bubs);
      log.appendChild(row);
    });
    if(rows.length > renderLimit){
      var more=document.createElement("div"); more.className="row"; more.style.textAlign="center"; more.style.paddingTop="10px";
      var mb=document.createElement("button"); mb.type="button"; mb.className="mini"; mb.id="loadMoreBtn";
      mb.textContent="加载更多（已显示 "+shown.length+" / "+rows.length+"，剩余 "+(rows.length-shown.length)+"）";
      mb.addEventListener("click", function(){ renderLimit += PAGE; renderHistory(); });
      more.appendChild(mb); log.appendChild(more);
    }
    updateHistoryLabel();
  }

  function deleteMessage(id){
    if(!db) return;
    try{ db.run("DELETE FROM messages WHERE id=?;", [id]); idbPut(db.export()).catch(function(){}); renderHistory(); }
    catch(e){ setStatus("删除失败："+e.message,"warn"); }
  }

  function exportHistory(){
    if(!db){ setStatus("历史不可用，无法导出","warn"); return; }
    var out=[];
    try{ out = db.exec("SELECT ts,from_code,to_code,source,translation FROM messages ORDER BY ts ASC, id ASC;"); }catch(e){}
    var rows = (out.length && out[0].values) ? out[0].values : [];
    if(!rows.length){ setStatus("没有记录可导出","warn"); return; }
    var lines = ["对话翻译记录导出  "+new Date().toLocaleString(), "共 "+rows.length+" 条", ""];
    rows.forEach(function(v){
      var ts=v[0],fc=v[1],tc=v[2],src=v[3],tr=v[4];
      lines.push("["+new Date(ts).toLocaleString()+"] "+labelOf(fc)+" → "+labelOf(tc));
      lines.push("  原文: "+src);
      lines.push("  译文: "+tr);
      lines.push("");
    });
    var text = lines.join("\n");
    if(downloadBlob(text,"text/plain;charset=utf-8","translate-history-"+stamp()+".txt")) setStatus("已导出 "+rows.length+" 条记录","ok");
  }

  function csvCell(x){ x=(x==null?"":String(x)); return /[",\r\n]/.test(x) ? '"'+x.replace(/"/g,'""')+'"' : x; }
  function exportCsv(){
    if(!db){ setStatus("历史不可用，无法导出","warn"); return; }
    var out=[];
    try{ out = db.exec("SELECT ts,from_code,to_code,source,translation FROM messages ORDER BY ts ASC, id ASC;"); }catch(e){}
    var rows = (out.length && out[0] && out[0].values) ? out[0].values : [];
    if(!rows.length){ setStatus("没有记录可导出","warn"); return; }
    var lines = ["timestamp,datetime,from,to,source,translation"];
    rows.forEach(function(v){
      lines.push([v[0], csvCell(new Date(v[0]).toLocaleString()), csvCell(v[1]), csvCell(v[2]), csvCell(v[3]), csvCell(v[4])].join(","));
    });
    if(downloadBlob(lines.join("\r\n"),"text/csv;charset=utf-8","translate-history-"+stamp()+".csv")) setStatus("已导出 CSV："+rows.length+" 条","ok");
  }

  // 解析 CSV（支持引号、转义双引号、CRLF）
  function parseCsv(text){
    text = String(text||"").replace(/^\uFEFF/,"");
    var rows=[], row=[], field="", i=0, n=text.length, inQ=false;
    while(i<n){
      var c=text[i];
      if(inQ){
        if(c==='"'){ if(text[i+1]==='"'){ field+='"'; i+=2; continue; } inQ=false; i++; continue; }
        field+=c; i++; continue;
      } else {
        if(c==='"'){ inQ=true; i++; continue; }
        if(c===','){ row.push(field); field=""; i++; continue; }
        if(c==='\r'){ i++; continue; }
        if(c==='\n'){ row.push(field); rows.push(row); row=[]; field=""; i++; continue; }
        field+=c; i++; continue;
      }
    }
    if(field.length>0 || row.length>0){ row.push(field); rows.push(row); }
    return rows;
  }

  // 导入 CSV/TXT（按列 timestamp,from,to,source,translation；自动跳过表头）
  function importCsv(text, name){
    if(!db){ setStatus("历史不可用，无法导入","warn"); return; }
    var rows = parseCsv(text);
    if(!rows.length){ setStatus("文件为空","warn"); return; }
    var start = (isNaN(parseInt(rows[0][0],10)) ? 1 : 0);
    var added = 0, skipped = 0;
    // 去重键：库中已有的 from|to|source|translation；同时记录本次文件内已出现的键
    var seen = {};
    try{
      var ex = db.exec("SELECT from_code,to_code,source,translation FROM messages;");
      ((ex && ex[0] && ex[0].values) || []).forEach(function(v){ seen[v[0]+"|"+v[1]+"|"+v[2]+"|"+v[3]] = 1; });
    }catch(e){}
    for(var r=start; r<rows.length; r++){
      var v = rows[r]; if(!v || v.length<5) continue;
      var ts = parseInt(v[0],10); if(isNaN(ts)) ts = Date.now();
      var fc = (v[2]||"").trim(), tc = (v[3]||"").trim(), src = v[4]||"", tr = v[5]||"";
      if(!fc && !tc && !src && !tr) continue;
      var key = fc+"|"+tc+"|"+src+"|"+tr;
      if(seen[key]){ skipped++; continue; }
      seen[key] = 1;
      db.run("INSERT INTO messages(ts,from_code,to_code,source,translation) VALUES(?,?,?,?,?);", [ts,fc,tc,src,tr]);
      added++;
    }
    db.run("DELETE FROM messages WHERE id NOT IN (SELECT id FROM messages ORDER BY ts DESC, id DESC LIMIT "+MAXHIST+");");
    idbPut(db.export()).catch(function(){});
    renderHistory();
    setStatus(added?("已导入 "+added+" 条"+(skipped?("（跳过重复 "+skipped+" 条）"):"")+"（来自 "+name+"）"):(skipped?("全部为重复记录，未导入（跳过 "+skipped+" 条）"):"没有可导入的记录"),"ok");
  }

  // 历史区点击委托：朗读(原文/译文) 与 删除单条
  $("log").addEventListener("click", function(e){
    var t=e.target; if(!t || !t.closest) return;
    var rb=t.closest(".rowread");
    if(rb){ var txt=(rb.dataset.text||"").trim(); if(!txt){setStatus("这段没有可朗读内容","warn");return;} rb.classList.add("playing"); setTimeout(function(){rb.classList.remove("playing");},450); speak(txt, rb.dataset.lang || state.langB); return; }
    var del=t.closest(".rowdel");
    if(del){ var id=parseInt(del.dataset.id,10); if(!isNaN(id)){ deleteMessage(id); setStatus("已删除 1 条记录","ok"); } }
  });

  /* ---------- 绑定 UI ---------- */
  function bindMic(btnId, side){
    var btn = $(btnId);
    var input = $(side==="A"?"inA":"inB");
    // 点击开始/停止（比按住更稳）
    var active = false;
    btn.addEventListener("click", function(){
      if(active){ stopRecognize(); return; }
      if(!srOk){ input.focus(); setStatus("不支持语音识别：请点输入框打字后按“译”", "warn"); return; }
      active = true; btn.classList.add("recording");
      var dstEl = $(side==="A"?"dstA":"dstB");
      var srcEl = $(side==="A"?"srcA":"srcB");
      startRecognize(side,
        function(text, interim){ srcEl.classList.remove("empty"); srcEl.textContent = text; },
        function(err){ setStatus(err,"err"); },
        function(){ setStatus("正在聆听 "+labelOf(side==="A"?state.langA:state.langB)+" …","live"); },
        function(){ active=false; btn.classList.remove("recording"); }
      );
      // 识别结束触发翻译：onend 后由 onFinal 已填好 srcEl，这里加一个停止时翻译
      var stopAndTranslate = function(){
        if(srcEl.textContent && !srcEl.classList.contains("empty")){
          var s = srcEl.textContent;
          handleUtterance(side, s);
        }
      };
      // 监听 rec.end
      var check = setInterval(function(){
        if(!active){ clearInterval(check); stopAndTranslate(); }
      }, 250);
    });
  }
  bindMic("micA","A");
  bindMic("micB","B");

  function bindRead(btnId, dstId){
    var btn=$(btnId), dst=$(dstId);
    btn.addEventListener("click", function(){
      var txt=(dst.textContent||"").trim();
      if(dst.classList.contains("empty") || !txt || txt==="翻译中…" || txt.indexOf("译文将显示")>=0){
        setStatus("先翻译，再点 🔊 朗读","warn"); return;
      }
      btn.classList.add("playing"); setTimeout(function(){btn.classList.remove("playing");},450);
      speak(txt, dst.dataset.lang || state.langB);
    });
  }
  bindRead("readA","dstA");
  bindRead("readB","dstB");

  document.querySelectorAll(".btn.send").forEach(function(b){
    var side = b.getAttribute("data-send");
    var input = $(side==="A"?"inA":"inB");
    b.addEventListener("click", function(){ handleUtterance(side, input.value); input.value=""; });
    input.addEventListener("keydown", function(e){ if(e.key==="Enter"){ handleUtterance(side, input.value); input.value=""; } });
  });

  function swapLangs(){ var t=state.langA; state.langA=state.langB; state.langB=t; refreshLangs(); saveState(); }
  $("swapAB").addEventListener("click", swapLangs);

  function saveState(){ try{ localStorage.setItem(LS, JSON.stringify(state)); }catch(e){} }

  // 语言选择框
  fillLangSelect($("langSelA"), state.langA);
  fillLangSelect($("langSelB"), state.langB);
  $("langSelA").addEventListener("change", function(){ state.langA=this.value; if(state.langA===state.langB){ /* 允许相同，提示无意义 */ } refreshLangs(); saveState(); });
  $("langSelB").addEventListener("change", function(){ state.langB=this.value; refreshLangs(); saveState(); });

  // 面对面模式
  $("faceBtn").addEventListener("click", function(){
    document.body.classList.toggle("face");
    state.face = document.body.classList.contains("face");
    $("faceBtn").style.background = state.face ? "var(--a)" : "var(--chip)";
  });

  // 记录展开/收起（条数显示，同时显示/隐藏筛选栏）
  $("logToggle").addEventListener("click", function(){
    var open = $("log").classList.toggle("open");
    $("logFilter").classList.toggle("open", open);
    updateHistoryLabel();
  });
  // 导出 TXT
  $("exportBtn").addEventListener("click", exportHistory);
  // 导出 CSV
  $("exportCsvBtn").addEventListener("click", exportCsv);
  // 导入 CSV（触发隐藏文件选择框）
  $("importBtn").addEventListener("click", function(){ $("importFile").value=""; $("importFile").click(); });
  $("importFile").addEventListener("change", function(){
    var f=this.files && this.files[0]; if(!f) return;
    var rd=new FileReader();
    rd.onload=function(){ importCsv(String(rd.result||""), f.name); };
    rd.onerror=function(){ setStatus("读取文件失败","warn"); };
    rd.readAsText(f,"utf-8");
  });
  // 搜索 / 语言对 / 日期范围筛选（变更时重置分页）
  $("searchBox").addEventListener("input", function(){ filterText=this.value; resetPage(); renderHistory(); });
  $("pairFilter").addEventListener("change", function(){ filterPair=this.value; resetPage(); renderHistory(); });
  $("dateFrom").addEventListener("change", function(){ filterFrom = this.value ? new Date(this.value+"T00:00:00").getTime() : 0; resetPage(); renderHistory(); });
  $("dateTo").addEventListener("change", function(){ filterTo = this.value ? new Date(this.value+"T23:59:59.999").getTime() : 0; resetPage(); renderHistory(); });
  $("clearFilterBtn").addEventListener("click", function(){
    filterText=""; filterPair=""; filterFrom=0; filterTo=0;
    $("searchBox").value=""; $("pairFilter").value=""; $("dateFrom").value=""; $("dateTo").value="";
    resetPage(); renderHistory();
  });

  /* ---------- 设置面板 ---------- */
  var modal = $("settings");
  function openSettings(){
    $("setEngine").value=state.engine; $("setAzureKey").value=state.azureKey;
    $("setAzureRegion").value=state.azureRegion; $("setAzureEndpoint").value=state.azureEndpoint;
    $("setSpeak").value=state.speak?"on":"off";
    var sc=$("setChain"); if(sc) sc.value = chain ? "on" : "off";
    $("azureFields").style.display = state.engine==="azure"?"block":"none";
    modal.classList.add("open");
  }
  $("settingsBtn").addEventListener("click", openSettings);
  $("settingsClose").addEventListener("click", function(){ modal.classList.remove("open"); });
  modal.addEventListener("click", function(e){ if(e.target===modal) modal.classList.remove("open"); });
  $("setEngine").addEventListener("change", function(){ $("azureFields").style.display = this.value==="azure"?"block":"none"; });
  $("saveSettings").addEventListener("click", function(){
    state.engine=$("setEngine").value; state.azureKey=$("setAzureKey").value.trim();
    state.azureRegion=$("setAzureRegion").value.trim();
    state.azureEndpoint=$("setAzureEndpoint").value.trim() || "https://api.cognitive.microsofttranslator.com";
    state.speak=$("setSpeak").value==="on";
    var scv=$("setChain"); if(scv) setChain(scv.value==="on");
    try{ localStorage.setItem(LS, JSON.stringify(state)); }catch(e){}
    refreshLangs(); modal.classList.remove("open"); setStatus("设置已保存","ok");
  });
  $("clearLog").addEventListener("click", function(){ clearMessages(); resetPage(); setStatus("已清空对话记录","ok"); });

  /* ---------- 接龙按钮 + 键盘快捷键 ---------- */
  var chainBtn = $("chainBtn");
  if(chainBtn) chainBtn.addEventListener("click", function(){ setChain(!chain); setStatus(chain?"接龙朗读：已开启（连读不打断）":"接龙朗读：已关闭", "ok"); });
  var SHORTCUTS = "快捷键：Alt+A 上侧录音，Alt+B 下侧录音，Alt+S 交换语言，Alt+F 面对面，Alt+R 接龙朗读，Alt+C 朗读当前A译文，Alt+V 朗读当前B译文，Alt+L 聚焦输入，F1 帮助，输入框 Enter 翻译";
  document.addEventListener("keydown", function(e){
    var tgt = e.target;
    var typing = tgt && (tgt.tagName==="INPUT" || tgt.tagName==="TEXTAREA" || tgt.tagName==="SELECT");
    if(e.key==="F1"){ e.preventDefault(); setStatus(SHORTCUTS, "live"); return; }
    if(!e.altKey) return;
    var k = (e.key||"").toLowerCase();
    // Alt 组合不会往输入框打字，允许在聚焦输入框时使用
    if(k==="a"){ e.preventDefault(); $("micA").click(); }
    else if(k==="b"){ e.preventDefault(); $("micB").click(); }
    else if(k==="s"){ e.preventDefault(); swapLangs(); setStatus("已交换语言","ok"); }
    else if(k==="f"){ e.preventDefault(); $("faceBtn").click(); }
    else if(k==="r"){ e.preventDefault(); setChain(!chain); setStatus(chain?"接龙朗读：已开启":"接龙朗读：已关闭","ok"); }
    else if(k==="c"){ e.preventDefault(); $("readA").click(); }
    else if(k==="v"){ e.preventDefault(); $("readB").click(); }
    else if(k==="l"){ e.preventDefault(); $("inA").focus(); }
  });

  // 预加载语音：列表常异步到达，监听 onvoiceschanged 并在首次触摸时再取一次
  if("speechSynthesis" in window){
    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;
    var once=function(){ loadVoices(); window.removeEventListener("pointerdown",once); };
    window.addEventListener("pointerdown", once);
  }

  // 初始化：异步加载 SQLite 后渲染历史
  $("verTag").textContent = APP_VERSION;
  refreshLangs();
  setChain(!!state.chain);   // 恢复接龙朗读开关
  (async function boot(){
    var ok = await initDB();
    renderHistory();
    if(!srOk){
      setStatus(ok?"就绪：说话或输入翻译（历史已启用本地SQLite）":"历史不可用（CDN），仍可翻译/朗读","warn");
    }else{
      setStatus(ok?"准备就绪：点麦克风说话，或直接输入文字":"准备就绪（历史持久化不可用）","ok");
    }
  })();

  /* ---------- PWA：Service Worker 注册 + 安装 ---------- */
  try{
    if("serviceWorker" in navigator){
      var swUrl = new URL("sw.js", document.baseURI).href;
      var swScope = new URL("./", document.baseURI).pathname;
      window.addEventListener("load", function(){
        navigator.serviceWorker.register(swUrl, {scope: swScope}).catch(function(err){
          setStatus("离线缓存不可用："+err.message, "warn");
        });
      });
    }
  }catch(e){}
  var deferredPrompt = null;
  var installBtn = $("installBtn");
  window.addEventListener("beforeinstallprompt", function(e){
    e.preventDefault(); deferredPrompt = e;
    if(installBtn) installBtn.style.display = "";
  });
  if(installBtn) installBtn.addEventListener("click", function(){
    if(!deferredPrompt){ setStatus("当前浏览器不支持一键安装，或已安装", "warn"); return; }
    deferredPrompt.prompt();
    if(deferredPrompt.userChoice){ deferredPrompt.userChoice.catch(function(){}); }
    deferredPrompt = null; this.style.display = "none";
  });
  window.addEventListener("appinstalled", function(){
    if(installBtn) installBtn.style.display = "none";
    setStatus("已安装到主屏幕","ok");
  });
})();
