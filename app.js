const REGISTRY_URL='suppliers/suppliers.json';

let registry=null;
let storageWorker='';
let supplierConfigs=new Map();
let supplierBrands=new Map();
let selectedSuppliers=new Set();
let selectedBrands=new Set();

let activeSupplier=null;
let activeBrand=null;
let brandData=new Map();

let multiMode=false;
let multiRunning=false;

let tsoftData=null;
let aideData=null;
let unmatchedState=null;

const $=id=>document.getElementById(id);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const rand=(base,jitter)=>base+Math.floor(Math.random()*(jitter||0));

const brandList=$('brand-list');
const supplierList=$('supplier-list');
const toolbar=$('toolbar');
const tableWrap=$('table-wrap');
const tbody=$('tbody');
const statusEl=$('status');
const notice=$('notice');

const DAYS=['Pazar','Pazartesi','Salı','Çarşamba','Perşembe','Cuma','Cumartesi'];

function setStatus(s=''){
  statusEl.textContent=s;
}

function bar(id,n){
  const e=$(id);
  if(e)e.style.width=Math.max(0,Math.min(100,n))+'%';
}

function fmtFull(iso){
  if(!iso)return'';

  const d=new Date(iso);
  const today=new Date();
  const yest=new Date(today-86400000);

  const ds=d.toLocaleDateString('tr-TR');
  const ts=today.toLocaleDateString('tr-TR');
  const ys=yest.toLocaleDateString('tr-TR');

  const label=
    ds===ts?'Bugün':
    ds===ys?'Dün':
    `${ds} ${DAYS[d.getDay()]}`;

  return `${label} ${d.toLocaleTimeString('tr-TR',{
    hour:'2-digit',
    minute:'2-digit'
  })}`;
}

function normText(s){
  return String(s||'')
    .replace(/[ıİ]/g,'i')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g,'')
    .replace(/[Øø]/g,'o')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g,'');
}

function normCode(s){
  s=String(s||'').trim();

  const star=/^\*/.test(s)?'*':'';

  return star+
    normText(
      s.replace(/^\*/,'')
    ).toUpperCase();
}

function normDigits(s){
  return String(s||'')
    .replace(/\D/g,'')
    .replace(/^0+(?=\d)/,'');
}

function normalize(mode,v){
  return mode==='code'
    ?normCode(v)
    :mode==='digits'
      ?normDigits(v)
      :String(v||'').trim();
}

function activeRow(r){
  const v=String(r?.Aktif??'').trim().toLowerCase();
  return v!=='false'&&v!=='0';
}

const BRAND_ALIASES=[
  ['Rupert Neve Designs','Rupert Neve'],
  ['Telefunken Elektroakustik','Telefunken'],
  ['Marantz Professional','Marantz']
];

const brandAliasMap=new Map();

for(const g of BRAND_ALIASES){
  const k=normText(g[0]);

  for(const n of g)
    brandAliasMap.set(normText(n),k);
}

function brandKey(s){
  const n=normText(s);
  return brandAliasMap.get(n)||n;
}

function brandEq(a,b){
  a=brandKey(a);
  b=brandKey(b);

  return !!a&&!!b&&a===b;
}

function productKey(u){
  return normCode(u?.sku)||
    `${String(u?.urun_linki||'').split('#')[0]}|${normText(u?.varyant_adi)}`;
}

function dedupe(arr=[]){
  const seen=new Set();

  return arr.filter(x=>{
    const k=productKey(x);

    if(!k||seen.has(k))return false;

    seen.add(k);
    return true;
  });
}

function esc(s){
  return String(s??'').replace(
    /[&<>'"]/g,
    c=>({
      '&':'&amp;',
      '<':'&lt;',
      '>':'&gt;',
      "'":'&#39;',
      '"':'&quot;'
    }[c])
  );
}

function money(v){
  if(v==null||v===''||v==='-')return null;

  let s=String(v).replace(/[^0-9,.-]/g,'');

  if(s.includes(',')&&s.includes('.'))
    s=s.replace(/\./g,'').replace(',','.');
  else if(s.includes(','))
    s=s.replace(',','.');

  const n=Number(s);

  return Number.isFinite(n)?n:null;
}

function fmtPrice(v){
  const n=money(v);

  return n==null
    ?'-'
    :n.toLocaleString('tr-TR',{
      minimumFractionDigits:2,
      maximumFractionDigits:2
    });
}

function apiURL(base,params){
  const u=new URL(base);

  Object.entries(params||{}).forEach(([k,v])=>{
    if(v!==undefined&&v!==null)
      u.searchParams.set(k,v);
  });

  return u;
}

async function getJSON(url,opt){
  const r=await fetch(url,opt);

  if(!r.ok){
    const e=new Error(`HTTP ${r.status}`);
    e.status=r.status;
    throw e;
  }

  return r.json();
}

async function postData(url,data){
  const r=await fetch(url,{
    method:'POST',
    body:JSON.stringify(data)
  });

  if(!r.ok)
    throw new Error(`HTTP ${r.status}`);

  try{
    return await r.json();
  }catch{
    return {ok:true};
  }
}

async function sourceGet(sid,params){
  return getJSON(
    apiURL(
      supplierConfigs.get(sid).worker,
      params
    )
  );
}

async function sourceKvGet(sid,slug){
  try{
    return await getJSON(
      apiURL(
        supplierConfigs.get(sid).worker,
        {get:slug}
      )
    );
  }catch(e){
    if(e.status===404)return null;
    throw e;
  }
}

async function sourceKvSet(sid,slug,data){
  return postData(
    apiURL(
      supplierConfigs.get(sid).worker,
      {set:slug}
    ),
    data
  );
}

async function storageGet(key){
  if(!storageWorker)return null;

  try{
    return await getJSON(
      apiURL(
        storageWorker,
        {get:key}
      )
    );
  }catch(e){
    if(e.status===404)return null;
    throw e;
  }
}

async function storageSet(key,data){
  if(!storageWorker)return;

  return postData(
    apiURL(
      storageWorker,
      {set:key}
    ),
    data
  );
}

async function loadRegistry(){
  registry=await getJSON(
    REGISTRY_URL,
    {cache:'no-store'}
  );

  storageWorker=registry.storageWorker||'';

  for(const s of registry.suppliers||[]){
    try{
      const c=await getJSON(
        s.config,
        {cache:'no-store'}
      );

      supplierConfigs.set(
        s.id,
        {
          ...c,
          ready:s.ready!==false&&c.ready!==false,
          _configPath:s.config
        }
      );
    }catch(e){
      supplierConfigs.set(
        s.id,
        {
          id:s.id,
          name:s.id,
          ready:false,
          error:e.message
        }
      );
    }
  }

  selectedSuppliers=new Set(
    (registry.defaultSelected||[])
      .filter(id=>supplierConfigs.get(id)?.ready)
  );
}

async function loadBrands(sid){
  if(supplierBrands.has(sid))
    return supplierBrands.get(sid);

  const c=supplierConfigs.get(sid);

  if(!c?.ready)return[];

  const res=await sourceGet(
    sid,
    {brands:1}
  );

  const arr=(res.brands||[]).map(b=>
    typeof b==='string'
      ?{
        name:b,
        slug:normText(b)
      }
      :b
  );

  supplierBrands.set(sid,arr);

  return arr;
}

function renderSuppliers(){
  supplierList.innerHTML='';

  for(const s of registry.suppliers||[]){
    const c=supplierConfigs.get(s.id)||{};
    const b=document.createElement('button');

    b.className=
      'supplier-btn'+
      (
        selectedSuppliers.has(s.id)
          ?' active'
          :''
      );

    b.textContent=c.name||s.id;

    b.disabled=!c.ready;

    b.title=c.ready
      ?(c.name||s.id)
      :`${c.name||s.id} henüz hazır değil`;

    b.onclick=async()=>{
      if(!c.ready)return;

      if(selectedSuppliers.has(s.id))
        selectedSuppliers.delete(s.id);
      else
        selectedSuppliers.add(s.id);

      if(!selectedSuppliers.has(s.id)){
        for(const k of [...selectedBrands]){
          if(k.startsWith(s.id+':'))
            selectedBrands.delete(k);
        }

        if(activeSupplier===s.id)
          clearActive();
      }else{
        setStatus(`${c.name||s.id} markaları yükleniyor...`);

        try{
          await loadBrands(s.id);
        }catch(e){
          setStatus(`marka listesi hatası: ${e.message}`);
        }
      }

      renderSuppliers();
      renderBrands();
      setStatus('');
    };

    supplierList.appendChild(b);
  }
}

async function ensureSelectedBrandsLoaded(){
  await Promise.all(
    [...selectedSuppliers].map(
      id=>
        loadBrands(id).catch(e=>{
          setStatus(
            `${supplierConfigs.get(id)?.name||id}: ${e.message}`
          );

          return[];
        })
    )
  );
}

// Marka butonları tedarikçi stoğuna göre (çoktan aza) sıralanır
const brandStock=new Map();

// Son bilinen sıra hemen uygulansın diye tarayıcıda saklanır
try{
  for(const [k,v] of Object.entries(JSON.parse(localStorage.getItem('brandStock')||'{}')))
    brandStock.set(k,v);
}catch{}

function stockSum(sid,slug,data){
  return brandProducts(sid,slug,data).reduce((t,u)=>t+Math.max(0,Number(u.stok)||0),0);
}

async function loadBrandStocks(){
  for(const sid of selectedSuppliers){
    for(const b of supplierBrands.get(sid)||[]){
      try{
        const d=await getBrandDataForExport(sid,b);
        void d;
      }catch{}
    }
    for(const b of supplierBrands.get(sid)||[]){
      await loadSisters(sid,b.slug);
      const d=brandData.get(keyOf(sid,b.slug));
      if(d?.urunler)brandStock.set(`${sid}:${b.slug}`,stockSum(sid,b.slug,d));
    }
  }

  try{localStorage.setItem('brandStock',JSON.stringify(Object.fromEntries(brandStock)));}catch{}

  renderBrands();
}

function renderBrands(){
  brandList.innerHTML='';

  for(const s of registry.suppliers||[]){
    if(!selectedSuppliers.has(s.id))
      continue;

    const c=supplierConfigs.get(s.id);

    const list=[...(supplierBrands.get(s.id)||[])];

    if(brandStock.size)
      list.sort((x,y)=>(brandStock.get(`${s.id}:${y.slug}`)??-1)-(brandStock.get(`${s.id}:${x.slug}`)??-1));

    for(const b of list){
      if(isMergedChild(s.id,b.slug))continue;
      const key=`${s.id}:${b.slug}`;
      const btn=document.createElement('button');

      btn.className='brand-btn';

      if(
        activeSupplier===s.id&&
        activeBrand?.slug===b.slug
      ){
        btn.classList.add('active');
      }

      if(selectedBrands.has(key))
        btn.classList.add('multi-selected');

      btn.dataset.key=key;

      btn.title=`${c.name} · ${b.name}`;

      btn.innerHTML=
        `<span class="brand-name">${esc(b.name)}</span>`+
        (
          c.favicon
            ?`<img class="brand-favicon" src="${esc(c.favicon)}" alt="" loading="lazy" onerror="this.style.display='none'">`
            :''
        );

      btn.onclick=()=>{
        if(multiMode){
          if(selectedBrands.has(key))
            selectedBrands.delete(key);
          else
            selectedBrands.add(key);

          btn.classList.toggle(
            'multi-selected',
            selectedBrands.has(key)
          );

          setStatus(
            `${selectedBrands.size} marka seçildi`
          );

          updateSaveBtn();
        }else{
          openBrand(
            s.id,
            b,
            btn
          );
        }
      };

      brandList.appendChild(btn);
    }
  }

  updateAllButton();
  filterBrands();
}

function searchNorm(v){
  return String(v||'')
    .toLocaleLowerCase('tr')
    .replace(/ı/g,'i')
    .replace(/[Øø]/g,'o')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g,'')
    .replace(/\s+/g,' ')
    .trim();
}

function brandSearchBox(){
  let inp=$('brand-search');

  if(!inp){
    inp=document.createElement('input');
    inp.id='brand-search';
    inp.type='search';
    inp.placeholder='Marka ara...';
    inp.autocomplete='off';
    inp.spellcheck=false;

    const wrap=document.createElement('div');
    wrap.id='brand-search-wrap';
    wrap.appendChild(inp);

    const di=$('data-inputs');
    const line=document.createElement('div');
    line.id='search-line';
    di.before(line);
    line.append(wrap,di);

    if(window.ResizeObserver){
      new ResizeObserver(positionSearch).observe($('brand-row'));
    }

    inp.addEventListener('input',filterBrands);

    inp.addEventListener('keydown',e=>{
      if(e.key==='Escape'){
        inp.value='';
        filterBrands();
      }else if(e.key==='Enter'){
        const first=[...brandList.querySelectorAll('.brand-btn')]
          .find(b=>!b.classList.contains('search-hidden'));

        first?.click();
      }
    });
  }

  return inp;
}

function filterBrands(){
  const q=searchNorm(brandSearchBox().value);

  brandList.querySelectorAll('.brand-btn').forEach(b=>{
    const name=searchNorm(b.querySelector('.brand-name')?.textContent);

    b.classList.toggle(
      'search-hidden',
      !!q&&!name.includes(q)
    );
  });

  positionSearch();
}

function positionSearch(){
  const wrap=$('brand-search-wrap');
  const inp=$('brand-search');
  const row=$('brand-row');

  if(!wrap||!inp||!row)return;

  const line=$('search-line');

  const place=()=>{
    inp.style.marginLeft='0px';

    const w=wrap.getBoundingClientRect();
    const r=row.getBoundingClientRect();
    const iw=inp.getBoundingClientRect().width;

    const want=r.left+r.width/2-iw/2;
    const left=Math.min(Math.max(want,w.left),w.right-iw);

    inp.style.marginLeft=Math.max(0,left-w.left)+'px';

    return Math.abs(left-want)<1;
  };

  if(line)line.style.flexBasis='';

  if(!place()&&line){
    line.style.flexBasis='100%';
    place();
  }
}

window.addEventListener('resize',positionSearch);

document.addEventListener('keydown',e=>{
  if(
    e.ctrlKey||e.metaKey||e.altKey||
    e.key.length!==1
  ){
    return;
  }

  const t=document.activeElement;

  if(
    t&&(
      t.isContentEditable||
      /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)
    )
  ){
    return;
  }

  if(document.querySelector('.modal:not(.hidden)'))return;

  const inp=brandSearchBox();

  inp.value='';
  filterBrands();
  inp.focus();
});

function clearActive(){
  activeSupplier=null;
  activeBrand=null;

  updateSaveBtn();

  toolbar.classList.add('hidden');
  tableWrap.classList.add('hidden');

  $('col-toggles').classList.add('hidden');
  $('table-head').innerHTML='';

  tbody.innerHTML='';

  $('unmatched').classList.add('hidden');
  notice.classList.add('hidden');
  urgentBox().classList.add('hidden');
}

function keyOf(sid,slug){
  return `${sid}:${slug}`;
}

async function openBrand(sid,b,btn){
  document
    .querySelectorAll('.brand-btn')
    .forEach(x=>x.classList.remove('active'));

  btn?.classList.add('active');

  activeSupplier=sid;
  activeBrand=b;

  updateSaveBtn();

  toolbar.classList.remove('hidden');
  tableWrap.classList.remove('hidden');
  notice.classList.add('hidden');

  setStatus('yükleniyor...');

  const c=supplierConfigs.get(sid);

  $('brand-title').textContent=
    `${c.name} · ${b.name}`;

  let data=await sourceKvGet(
    sid,
    b.slug
  );

  if(data?.urunler){
    data={
      ...data,
      urunler:dedupe(data.urunler)
    };

    brandData.set(
      keyOf(sid,b.slug),
      data
    );

    await loadSisters(sid,b.slug);

    renderCurrent();

    setStatus(
      data.guncelleme
        ?`Son Güncelleme: ${fmtFull(data.guncelleme)}`
        :''
    );
  }else{
    brandData.set(
      keyOf(sid,b.slug),
      null
    );

    renderColumns(c);

    tbody.innerHTML='';
    $('unmatched').classList.add('hidden');

    setStatus(
      `KV'de yok — Güncelle ile ilk çekimi yapın`
    );
  }
}

async function collectBrandRows(sid,b,c){
  const out=[];
  const seen=new Set();

  for(let page=1;page<=100;page++){
    setStatus(`sayfa ${page} taranıyor...`);

    let res;

    try{
      res=await sourceGet(
        sid,
        {
          u:b.slug,
          page,
          stop:9999,
          delay:c.delayMs||0,
          fields:(c.fields||[]).join(',')
        }
      );
    }catch(e){
      if(page===1)throw e;
      break;
    }

    const rows=(res.urunler||[])
      .filter(x=>x&&!x.hata);

    if(!rows.length)
      break;

    let added=0;

    for(const u of rows){
      const k=productKey(u);

      if(!seen.has(k)){
        seen.add(k);
        out.push(u);
        added++;
      }
    }

    if(!added)
      break;

    if(
      rows.length===1&&
      page>1&&
      out.length===1
    ){
      break;
    }

    await sleep(
      rand(
        150,
        c.jitterMs||0
      )
    );
  }

  return dedupe(out);
}

async function initBrand(sid,b){
  const c=supplierConfigs.get(sid);

  $('multi-progress').classList.remove('hidden');

  bar('brand-bar',5);

  const urunler=await collectBrandRows(
    sid,
    b,
    c
  );

  bar('brand-bar',90);

  const data={
    brand:b.slug,
    guncelleme:new Date().toISOString(),
    urunler
  };

  await sourceKvSet(
    sid,
    b.slug,
    data
  );

  brandData.set(
    keyOf(sid,b.slug),
    data
  );

  bar('brand-bar',100);

  renderCurrent();

  setStatus(
    `tamamlandı · ${urunler.length} ürün`
  );

  if(!multiRunning){
    setTimeout(
      ()=>$('multi-progress').classList.add('hidden'),
      500
    );
  }

  return data;
}

function findReturnedMatch(old,rows){
  const os=normCode(old.sku);

  return (
    rows.find(
      r=>
        os&&
        normCode(r.sku)===os
    )||
    rows.find(
      r=>
        old.varyant_adi&&
        normText(r.varyant_adi)===
        normText(old.varyant_adi)
    )||
    rows[0]||
    null
  );
}

async function refreshBrand(sid,b,data,silent=false){
  const c=supplierConfigs.get(sid);

  data={
    ...data,
    urunler:dedupe(data.urunler||[])
  };

  const arr=data.urunler;
  const total=arr.length;

  $('multi-progress').classList.remove('hidden');

  bar('brand-bar',0);

  const failed=[];

  for(let i=0;i<total;i++){
    setStatus(
      `güncelleniyor ${i+1}/${total}${failed.length?` · ${failed.length} hata`:''}`
    );

    try{
      // Worker'ın işlemci sınırına takılmamak için sadece bu varyantı iste; hata olursa 2 kez daha dene
      let res=null,lastErr=null;

      for(let a=0;a<3&&!res;a++){
        try{
          res=await sourceGet(
            sid,
            {
              u:arr[i].urun_linki,
              varyant:arr[i].varyant_adi||undefined,
              fields:(c.fields||[]).join(',')
            }
          );
        }catch(e){
          lastErr=e;
          await sleep(1500*(a+1));
        }
      }

      if(!res){
        failed.push(arr[i]);
        throw lastErr||new Error('yanıt yok');
      }

      const rs=Array.isArray(res)
        ?res
        :[res];

      const m=findReturnedMatch(
        arr[i],
        rs.filter(x=>x&&!x.hata)
      );

      if(m)
        arr[i]={
          ...arr[i],
          ...m
        };
    }catch(e){
      console.warn(
        arr[i].urun_linki,
        e.message
      );
    }

    bar(
      'brand-bar',
      total
        ?((i+1)/total*85)
        :85
    );

    if(i<total-1){
      await sleep(
        rand(
          c.delayMs||0,
          c.jitterMs||0
        )
      );
    }
  }

  setStatus('yeni ürün kontrolü...');

  let live=[];

  try{
    live=await collectBrandRows(
      sid,
      b,
      {
        ...c,
        delayMs:Math.min(
          c.delayMs||0,
          500
        )
      }
    );
  }catch{}

  const oldKeys=new Set(
    arr.map(productKey)
  );

  const newRows=live.filter(
    u=>!oldKeys.has(productKey(u))
  );

  const json={
    ...data,
    urunler:dedupe(arr),
    guncelleme:new Date().toISOString()
  };

  if(newRows.length&&multiRunning){
    json.urunler=dedupe([
      ...(json.urunler||[]),
      ...newRows
    ]);

    await sourceKvSet(
      sid,
      b.slug,
      json
    );

    brandData.set(
      keyOf(sid,b.slug),
      json
    );

    setStatus(
      `güncellendi · ${newRows.length} yeni ürün eklendi`
    );
  }else if(newRows.length){
    showNotice(
      sid,
      b,
      newRows,
      json
    );
  }else{
    await sourceKvSet(
      sid,
      b.slug,
      json
    );

    brandData.set(
      keyOf(sid,b.slug),
      json
    );

    setStatus(
      `güncellendi — KV kaydedildi${failed.length?` · ${failed.length} ürün güncellenemedi (eski bilgisi duruyor)`:''}`
    );

    if(failed.length)
      console.warn('Güncellenemeyen ürünler:',failed.map(u=>`${u.urun_adi}${u.varyant_adi?' · '+u.varyant_adi:''}`));
  }

  bar('brand-bar',100);

  if(
    activeSupplier===sid&&
    activeBrand?.slug===b.slug
  ){
    brandData.set(
      keyOf(sid,b.slug),
      json
    );

    renderCurrent();
  }

  if(!multiRunning){
    setTimeout(
      ()=>$('multi-progress').classList.add('hidden'),
      500
    );
  }

  return json;
}

function showNotice(sid,b,newRows,json){
  notice.classList.remove('hidden');

  notice.innerHTML=
    `⚠ ${newRows.length} yeni ürün `+
    `<span class="new-badge">yükle</span>`;

  notice.onclick=async()=>{
    notice.classList.add('hidden');

    json.urunler=dedupe([
      ...(json.urunler||[]),
      ...newRows
    ]);

    json.guncelleme=
      new Date().toISOString();

    await sourceKvSet(
      sid,
      b.slug,
      json
    );

    brandData.set(
      keyOf(sid,b.slug),
      json
    );

    renderCurrent();

    setStatus(
      'yeni ürünler KV\'ye kaydedildi'
    );
  };
}

async function refreshSelectedBrands(){
  let keys=[...selectedBrands];

  if(!keys.length){
    setStatus('marka seçilmedi');
    return;
  }

  // Tarama sırası: tedarikçi stoğu en çok olan markadan en aza
  setStatus('markalar stoğa göre sıralanıyor...');

  const stockOf=new Map();

  for(const k of keys){
    const [sid,...rest]=k.split(':');
    const b=(supplierBrands.get(sid)||[]).find(x=>x.slug===rest.join(':'));
    let sum=-1;

    if(b){
      try{
        const d=await getBrandDataForExport(sid,b);
        if(d?.urunler)
          sum=d.urunler.reduce((t,u)=>t+Math.max(0,Number(u.stok)||0),0);
      }catch{}
    }

    stockOf.set(k,sum);
  }

  keys=keys.sort((a,b)=>stockOf.get(b)-stockOf.get(a));

  multiRunning=true;

  $('multi-progress').classList.remove('hidden');
  $('multi-log').innerHTML='';

  bar('general-bar',0);

  for(let i=0;i<keys.length;i++){
    const [
      sid,
      ...rest
    ]=keys[i].split(':');

    const slug=rest.join(':');

    const b=(supplierBrands.get(sid)||[])
      .find(x=>x.slug===slug);

    if(!b)continue;

    try{
      await openBrand(
        sid,
        b,
        document.querySelector(
          `.brand-btn[data-key="${CSS.escape(keys[i])}"]`
        )
      );

      let d=brandData.get(keys[i]);

      d=d
        ?await refreshBrand(
          sid,
          b,
          JSON.parse(
            JSON.stringify(d)
          )
        )
        :await initBrand(
          sid,
          b
        );

      brandData.set(
        keys[i],
        d
      );

      await refreshChildren(sid,b.slug);
      if(activeSupplier===sid&&activeBrand?.slug===b.slug)renderCurrent();

      $('multi-log').insertAdjacentHTML(
        'beforeend',
        `<div>✓ ${esc(supplierConfigs.get(sid).name)} · ${esc(b.name)}</div>`
      );
    }catch(e){
      $('multi-log').insertAdjacentHTML(
        'beforeend',
        `<div>✕ ${esc(supplierConfigs.get(sid)?.name||sid)} · ${esc(b?.name||slug)} · ${esc(e.message)}</div>`
      );
    }

    bar(
      'general-bar',
      ((i+1)/keys.length)*100
    );
  }

  multiRunning=false;

  setStatus(
    'çoklu güncelleme tamamlandı'
  );
}

$('btn-refresh').onclick=async()=>{
  if(
    multiMode&&
    selectedBrands.size
  ){
    return refreshSelectedBrands();
  }

  if(
    !activeSupplier||
    !activeBrand
  ){
    setStatus('önce marka seçin');
    return;
  }

  const k=keyOf(
    activeSupplier,
    activeBrand.slug
  );

  const d=brandData.get(k);

  try{
    if(d){
      await refreshBrand(
        activeSupplier,
        activeBrand,
        JSON.parse(
          JSON.stringify(d)
        )
      );

      await refreshChildren(activeSupplier,activeBrand.slug);
      renderCurrent();
    }else{
      await initBrand(
        activeSupplier,
        activeBrand
      );
    }
  }catch(e){
    setStatus(
      `hata: ${e.message}`
    );
  }
};

function updateSaveBtn(){
  const b=$('save-table-btn');
  if(!b)return;
  b.style.display=
    activeBrand||(multiMode&&selectedBrands.size)
      ?''
      :'none';
}

function updateAllButton(){
  $('mode-btn').textContent=
    multiMode
      ?'Tümü'
      :'Mod';

  $('btn-select').classList.toggle(
    'active',
    multiMode
  );

  updateSaveBtn();
}

$('btn-select').onclick=()=>{
  multiMode=!multiMode;

  selectedBrands.clear();

  document
    .querySelectorAll('.brand-btn')
    .forEach(
      b=>b.classList.remove('multi-selected')
    );

  updateAllButton();

  setStatus(
    multiMode
      ?'çoklu marka seçimi açık'
      :''
  );
};

$('mode-btn').onclick=()=>{
  if(multiMode){
    document
      .querySelectorAll('.brand-btn')
      .forEach(b=>{
        const k=b.dataset.key;

        if(k){
          selectedBrands.add(k);
          b.classList.add('multi-selected');
        }
      });

    setStatus(
      `${selectedBrands.size} marka seçildi`
    );

    updateSaveBtn();

    return;
  }

  document.body.classList.toggle(
    'dark-mode'
  );

  localStorage.setItem(
    'darkMode',
    document.body.classList.contains('dark-mode')
      ?'1'
      :'0'
  );
};

function parseCSV(text){
  const first=
    text.split(/\r?\n/,1)[0]||'';

  const semi=
    (first.match(/;/g)||[]).length;

  const comma=
    (first.match(/,/g)||[]).length;

  const delim=
    semi>=comma
      ?';'
      :',';

  const rows=[];
  const row=[];

  let cell='';
  let q=false;

  for(let i=0;i<text.length;i++){
    const ch=text[i];

    if(q){
      if(
        ch==='"'&&
        text[i+1]==='"'
      ){
        cell+='"';
        i++;
      }else if(ch==='"'){
        q=false;
      }else{
        cell+=ch;
      }
    }else if(ch==='"'){
      q=true;
    }else if(ch===delim){
      row.push(cell);
      cell='';
    }else if(ch==='\n'){
      row.push(
        cell.replace(/\r$/,'')
      );

      rows.push(
        row.splice(0)
      );

      cell='';
    }else{
      cell+=ch;
    }
  }

  if(cell.length||row.length){
    row.push(
      cell.replace(/\r$/,'')
    );

    rows.push(row);
  }

  const headers=
    (rows.shift()||[])
      .map(
        (h,i)=>
          (
            i===0
              ?h.replace(/^\uFEFF/,'')
              :h
          ).trim()
      );

  return{
    headers,
    delimiter:delim,
    rows:rows
      .filter(
        r=>r.some(
          x=>String(x).trim()!==''
        )
      )
      .map(
        a=>
          Object.fromEntries(
            headers.map(
              (h,i)=>[
                h,
                String(a[i]??'').trim()
              ]
            )
          )
      )
  };
}

function csvCell(v,d){
  v=String(v??'');

  return (
    v.includes(d)||
    /["\r\n]/.test(v)
  )
    ?`"${v.replace(/"/g,'""')}"`
    :v;
}

function serializeCSV(){
  if(!tsoftData)return'';

  const d=
    tsoftData.delimiter||';';

  const h=
    tsoftData.headers;

  return[
    h.map(
      x=>csvCell(x,d)
    ).join(d),

    ...tsoftData.rows.map(
      r=>
        h.map(
          x=>csvCell(
            r[x]??'',
            d
          )
        ).join(d)
    )
  ].join('\r\n');
}

function rebuildTsoft(){
  if(tsoftData)
    tsoftData.indexes=
      new Map();
}

// ---- Yeni T-Soft dışa aktarma formatı (döviz fiyatlı, çok sütunlu) ----
const TSOFT_KEEP=[
  'Web Servis Kodu','Ürün Adı','Tedarikçi Ürün Kodu','Barkod','Stok','Aktif',
  'KDV Dahil Fiyat','Marka','SEO Link','Para Birimi','İndirimli Fiyat','Satış Fiyatı','KDV(%)'
];

const TSOFT_ALIAS={
  'Webservis Kodu':'Web Servis Kodu',
  'Ad':'Ürün Adı'
};

let kurlar={USD:52,EUR:57,GBP:68,TL:1,TRY:1};
let kurTarih='';

function numTR(v){
  v=String(v??'').trim();
  if(!v)return null;
  if(v.includes(',')&&v.includes('.'))v=v.replace(/\./g,'').replace(',','.');
  else if(v.includes(','))v=v.replace(',','.');
  const n=Number(v);
  return Number.isFinite(n)?n:null;
}

function fmtTR(n){
  return n==null?'':n.toFixed(2).replace('.',',');
}

// Sitedeki TL fiyat = İndirimli Fiyat (yoksa Satış Fiyatı) × (1+KDV) × kur
function tlFiyat(r){
  const pb=String(r['Para Birimi']||'').trim().toUpperCase();
  if(!pb)return null;
  const kur=kurlar[pb];
  const base=numTR(r['İndirimli Fiyat'])||numTR(r['Satış Fiyatı']);
  const kdv=numTR(r['KDV(%)'])??20;
  if(!kur||!base)return null;
  return Math.round(base*(1+kdv/100)*kur*100)/100;
}

function applyKur(rows){
  for(const r of rows){
    if(!('Para Birimi' in r))continue;
    r['KDV Dahil Fiyat']=fmtTR(tlFiyat(r));
  }
}

// Büyük CSV'den sadece istenen sütunları okur (tırnak ve satır içi yeni satırları doğru işler)
function parseCSVPick(text,delim){
  let i=0;
  const n=text.length;
  if(text.charCodeAt(0)===0xFEFF)i=1;

  const readRow=keep=>{
    const out=keep?{}:[];
    let col=0,cell='',q=false,want=keep?keep.has(0):true;

    for(;i<n;i++){
      const ch=text[i];

      if(q){
        if(ch==='"'){
          if(text[i+1]==='"'){if(want)cell+='"';i++;}
          else q=false;
        }else if(want)cell+=ch;
        continue;
      }

      if(ch==='"'){q=true;continue;}

      if(ch===delim||ch==='\n'){
        if(want){
          const v=cell.replace(/\r$/,'');
          if(keep)out[keep.get(col)]=v.trim();
          else out.push(v.trim());
        }
        cell='';
        col++;
        want=keep?keep.has(col):true;
        if(ch==='\n'){i++;return out;}
        continue;
      }

      if(want)cell+=ch;
    }

    if(want&&(cell||col)){
      const v=cell.replace(/\r$/,'');
      if(keep)out[keep.get(col)]=v.trim();
      else out.push(v.trim());
    }

    return out;
  };

  const header=readRow(null);
  const keep=new Map();

  header.forEach((h,idx)=>{
    const name=TSOFT_ALIAS[h]||h;
    if(TSOFT_KEEP.includes(name)&&![...keep.values()].includes(name))
      keep.set(idx,name);
  });

  // Yeni formatta "KDV Dahil Fiyat" döviz cinsinden; TL değeri biz hesaplıyoruz
  const rows=[];

  while(i<n){
    const r=readRow(keep);
    if(Object.values(r).some(v=>v!==''&&v!=null))rows.push(r);
  }

  const headers=TSOFT_KEEP.filter(h=>[...keep.values()].includes(h)||h==='KDV Dahil Fiyat');

  for(const r of rows)
    for(const h of headers)
      if(r[h]==null)r[h]='';

  return{headers,delimiter:delim,rows};
}

function parseTsoft(text){
  const first=text.slice(0,20000).split(/\r?\n/,1)[0]||'';
  const isNew=/(^|[;,])"?Webservis Kodu"?([;,]|$)/.test(first)||/Para Birimi/.test(first);

  if(!isNew)return parseCSV(text);

  const delim=
    (first.match(/;/g)||[]).length>=(first.match(/,/g)||[]).length
      ?';'
      :',';

  return parseCSVPick(text,delim);
}

async function loadKur(){
  if(!storageWorker)return;

  let d=null;

  try{d=await storageGet('kur');}catch{}

  const old=!d?.at||Date.now()-Date.parse(d.at)>12*36e5;

  if(old){
    try{
      d=await getJSON(apiURL(storageWorker,{kur:1}));
    }catch{}
  }

  if(d){
    for(const k of ['USD','EUR','GBP'])
      if(Number(d[k])>0)kurlar[k]=Number(d[k]);

    kurTarih=d.at?fmtFull(d.at):'';
  }

  $('tsoft-btn').title=
    `Kur: USD ${kurlar.USD} · EUR ${kurlar.EUR} · GBP ${kurlar.GBP}${kurTarih?' · '+kurTarih:''}`;
}

async function loadTsoft(
  text,
  skipStore=false,
  date=''
){
  const p=parseTsoft(text);

  if(p.headers.includes('Para Birimi')){
    applyKur(p.rows);

    // Kaydedilecek metin: sadece gereken sütunlar (büyük dosyayı küçültür)
    text=[
      p.headers.map(h=>csvCell(h,';')).join(';'),
      ...p.rows.map(r=>p.headers.map(h=>csvCell(r[h]??'',';')).join(';'))
    ].join('\r\n');

    p.delimiter=';';
  }

  {
    const seen=new Set();
    const key=
      p.headers.includes('Web Servis Kodu')
        ?r=>String(r['Web Servis Kodu']||'').trim()||JSON.stringify(r)
        :r=>JSON.stringify(r);

    const before=p.rows.length;

    p.rows=p.rows.filter(r=>{
      const k=key(r);
      if(seen.has(k))return false;
      seen.add(k);
      return true;
    });

    if(p.rows.length<before)
      console.log(`T-Soft: ${before-p.rows.length} tekrar eden satır atlandı`);
  }

  tsoftData={
    ...p,
    text,
    date,
    indexes:new Map(),
    dirty:false
  };

  if(!skipStore){
    date=fmtFull(
      new Date().toISOString()
    );

    tsoftData.date=date;

    await storageSet(
      'tsoft:data',
      {
        text,
        date
      }
    );

    // Yeni veriyle kuru sitedeki fiyatlardan yeniden hesaplat
    if(p.headers.includes('Para Birimi')&&storageWorker){
      getJSON(apiURL(storageWorker,{kur:1}))
        .then(d=>{
          let ch=false;
          for(const k of ['USD','EUR','GBP'])
            if(Number(d?.[k])>0&&Number(d[k])!==kurlar[k]){kurlar[k]=Number(d[k]);ch=true;}
          if(d?.at)kurTarih=fmtFull(d.at);
          $('tsoft-btn').title=`Kur: USD ${kurlar.USD} · EUR ${kurlar.EUR} · GBP ${kurlar.GBP}${kurTarih?' · '+kurTarih:''}`;
          if(ch&&tsoftData){applyKur(tsoftData.rows);rebuildTsoft();if(activeSupplier)renderCurrent();}
        })
        .catch(()=>{});
    }
  }

  $('tsoft-btn').textContent=
    'T-Soft ✓';

  if(activeSupplier)
    renderCurrent();
}

function tsoftIndex(field,mode){
  const key=
    `${field}|${mode}`;

  if(
    tsoftData.indexes.has(key)
  ){
    return tsoftData.indexes.get(key);
  }

  const m=new Map();

  for(const r of tsoftData.rows){
    const v=normalize(
      mode,
      r[field]
    );

    if(!v)continue;

    if(!m.has(v))
      m.set(v,[]);

    m.get(v).push(r);
  }

  tsoftData.indexes.set(
    key,
    m
  );

  return m;
}

function sourceUsage(products,cfg){
  const maps=[];

  for(
    const rule of
    cfg.match?.rules||[]
  ){
    const m=new Map();

    if(rule.unique){
      for(const u of products){
        const v=normalize(
          rule.normalize,
          u[rule.source]
        );

        if(v){
          m.set(
            v,
            (m.get(v)||0)+1
          );
        }
      }
    }

    maps.push(m);
  }

  return maps;
}

function pickCandidate(
  arr,
  brandName
){
  if(!arr?.length)
    return null;

  return(
    arr.find(
      r=>
        activeRow(r)&&
        brandEq(
          r.Marka,
          brandName
        )
    )||
    arr.find(
      r=>
        brandEq(
          r.Marka,
          brandName
        )
    )||
    arr.find(activeRow)||
    arr[0]
  );
}

function findTsoft(
  u,
  cfg,
  brandName,
  usage
){
  if(!tsoftData)
    return null;

  const rules=
    cfg.match?.rules||[];

  for(let i=0;i<rules.length;i++){
    const rule=rules[i];

    const v=normalize(
      rule.normalize,
      u[rule.source]
    );

    if(!v)continue;

    if(
      rule.unique&&
      (usage[i]?.get(v)||0)>1
    ){
      continue;
    }

    let candidates=[];

    for(
      const target of
      rule.targets||[]
    ){
      candidates.push(
        ...(
          tsoftIndex(
            target,
            rule.normalize
          ).get(v)||[]
        )
      );
    }

    const hit=pickCandidate(
      [...new Set(candidates)],
      brandName
    );

    if(hit)
      return hit;
  }

  return null;
}

function aideStok(ts,cfg){
  if(
    !aideData||
    !ts||
    cfg.aide?.enabled===false
  ){
    return null;
  }

  for(
    const f of
    cfg.aide?.tsoftFields||[]
  ){
    const k=
      String(ts[f]||'')
        .trim()
        .toUpperCase();

    if(!k)continue;

    const v=
      aideData.get(k)??
      aideData.get(
        k.replace(
          /^0+(?=\d)/,
          ''
        )
      );

    if(v!=null)
      return v;
  }

  return null;
}

function parseAide(
  text,
  skipStore=false,
  date=''
){
  aideData=new Map();

  for(
    const line of
    text.split(/\r?\n/)
  ){
    const p=
      line.split('\t')
        .map(s=>s.trim());

    if(p.length<6)
      continue;

    const ambar=
      (p[5]||'')
        .toLowerCase()
        .trim();

    if(
      ![
        'sesci magaza',
        'sescibaba'
      ].includes(ambar)
    ){
      continue;
    }

    const k=
      (p[2]||'')
        .trim()
        .toUpperCase();

    const n=
      parseFloat(
        (p[4]||'0')
          .replace(',','.')
      )||0;

    if(!k)continue;

    aideData.set(
      k,
      (aideData.get(k)||0)+n
    );

    const a=
      k.replace(
        /^0+(?=\d)/,
        ''
      );

    if(a!==k){
      aideData.set(
        a,
        (aideData.get(a)||0)+n
      );
    }
  }

  if(!skipStore){
    date=fmtFull(
      new Date().toISOString()
    );

    storageSet(
      'aide:data',
      {
        text,
        date
      }
    );
  }

  $('aide-btn').textContent=
    'Aide ✓';

  if(activeSupplier)
    renderCurrent();
}

function currentVisibility(cfg){
  let saved={};

  try{
    saved=JSON.parse(
      localStorage.getItem(
        `cols:${cfg.id}`
      )||'{}'
    );
  }catch{}

  return Object.fromEntries(
    (cfg.columns||[])
      .map(
        c=>[
          c.id,
          saved[c.id]??
          c.visible!==false
        ]
      )
  );
}

function saveVisibility(cfg,vis){
  localStorage.setItem(
    `cols:${cfg.id}`,
    JSON.stringify(vis)
  );
}

function renderColumns(cfg){
  const vis=currentVisibility(cfg);
  const head=$('table-head');
  const tog=$('col-toggles');

  head.innerHTML=
    '<tr>'+
    cfg.columns.map(
      c=>
        `<th data-col="${esc(c.id)}" class="${vis[c.id]?'':'col-hidden'}">${esc(c.label)}</th>`
    ).join('')+
    '</tr>';

  tog.innerHTML='';

  const garage=
    document.createElement('label');

  garage.innerHTML=
    '<input type="checkbox" id="chk-garage"> Garaj';

  tog.appendChild(garage);

  for(const c of cfg.columns){
    const l=
      document.createElement('label');

    const ch=
      document.createElement('input');

    ch.type='checkbox';
    ch.checked=!!vis[c.id];
    ch.dataset.toggle=c.id;

    ch.onchange=()=>{
      vis[c.id]=ch.checked;

      saveVisibility(
        cfg,
        vis
      );

      if(
        (c.id==='product'||c.id==='tsoftProduct')&&
        activeSupplier
      ){
        renderCurrent();
        return;
      }

      document
        .querySelectorAll(
          `[data-col="${CSS.escape(c.id)}"]`
        )
        .forEach(
          x=>
            x.classList.toggle(
              'col-hidden',
              !ch.checked
            )
        );
    };

    l.append(
      ch,
      document.createTextNode(
        ' '+c.label
      )
    );

    tog.appendChild(l);
  }

  garage
    .querySelector('input')
    .onchange=applyRowFilters;

  tog.classList.remove('hidden');
}

function sourcePriceLink(u,v){
  return u.urun_linki
    ?`<a href="${esc(u.urun_linki)}" target="_blank">${esc(v||'-')}</a>`
    :esc(v||'-');
}

function tsoftUrl(ts){
  const s=
    String(
      ts?.['SEO Link']||''
    ).trim();

  return s
    ?`https://www.sescibaba.com/${s}`
    :'';
}

function stockReq(u,aide,cfg){
  const sc=(cfg?.columns||[]).find(c=>c.type==='stock');
  const sup=Math.max(0,Number(sc&&u?u[sc.field]:0)||0);
  const ai=Math.max(0,Number(aide)||0);

  // Aide'de stok varsa ürün depodan satılır: tedarikçi stoğu hesaba katılmaz
  const base=
    ai>0
      ?ai
      :(sup>0?Math.ceil(sup/2):0);

  // Ön sipariş: base veya base+1 normal sayılır
  const pre=!!u?.on_siparis;
  const min=pre?(ai>0?ai:0):base;
  const max=pre?min+1:base;

  return{
    sup,
    ai,
    pre,
    min,
    max,
    req:max
  };
}

function stockInfo(u,ts,aide,cfg){
  if(!aideData||!ts)return null;

  const r=stockReq(u,aide,cfg);
  const cur=Math.max(0,parseInt(String(ts.Stok??'').trim(),10)||0);

  const d=
    cur<r.min
      ?r.min-cur
      :cur>r.max
        ?r.max-cur
        :0;

  return{
    ...r,
    cur,
    d,
    alert:
      (d>0&&cur===0)||
      (d<0&&(r.pre||r.max===0))
  };
}

function stockNeed(u,ts,aide,cfg){
  const x=stockInfo(u,ts,aide,cfg);

  if(!x||!x.d)return '';

  const{sup,ai,pre,min,max,d,alert}=x;

  const why=
    pre
      ?`Ön sipariş: ${min}–${max} normal${ai>0?' (Aide '+ai+')':''}`
      :ai>0
        ?`Gereken: ${max} (Aide ${ai}, depodan satış)`
        :`Gereken: ${max} (⌈${sup}/2⌉)`;

  return(
    `<span class="stock-need" title="${why}">${d>0?'+':'-'}${Math.abs(d)}</span>`+
    (alert?`<span class="stock-alert" title="${d>0?'Stok var, sitede bitik':'Stok yok / fazla, sitede satışta'}">!</span>`:'')
  );
}

function stockCell(num,marks,ts){
  const p=
    activeRow(ts)
      ?''
      :`<span class="inactive-mark" title="T-Soft'ta pasif">P</span>`;

  return(
    marks||p
      ?`<span class="stock-num">${num}</span><span class="stock-marks">${marks}${p}</span>`
      :`<span class="stock-num">${num}</span><span class="stock-marks"></span>`
  );
}

function discBadge(u,ts,cfg){
  const reg=money(u?.guncel_fiyat);
  const cur=money(u?.indirimli_fiyat);

  if(!reg||!cur||cur>=reg)return '';

  if((Number(u?.stok)||0)<=0&&!u?.on_siparis)return '';

  const pct=Math.round((reg-cur)/reg*100);
  const tc=(cfg?.columns||[]).find(c=>c.type==='tsoftPrice');
  const own=money(tc&&ts?ts[tc.field]:null);
  const cheaper=own!=null&&cur<own;

  return(
    `<span class="disc-badge${cheaper?' disc-cheaper':''}" data-reg="${esc(u.guncel_fiyat)}" data-cur="${esc(u.indirimli_fiyat)}" title="Compel'de %${pct} indirimde: ${esc(u.indirimli_fiyat)}${cheaper?' · bizim fiyattan ucuz':''} · tıkla: indirimli/indirimsiz">%${pct}</span>`
  );
}

function cellHTML(
  col,
  u,
  ts,
  aide,
  i,
  cfg
){
  let cls='';
  let html='-';

  switch(col.type){
    case'index':
      html=String(i+1);
      break;

    case'image':
      html=
        u[col.field]
          ?`<img class="thumb" src="${esc(u[col.field])}" loading="lazy">`
          :'<div class="no-img"></div>';
      break;

    case'sku':
      html=
        `<span class="copyable" data-copy="${esc(u[col.field]||'')}">${esc(u[col.field]||'-')}</span>`;
      break;

    case'product':
      html=
        `<span class="copyable product-name" data-copy="${esc(
          (u[col.field]||'')+
          (
            u.varyant_adi
              ?' · '+u.varyant_adi
              :''
          )
        )}">${esc(u[col.field]||'-')}${
          u.varyant_adi
            ?` <small>· ${esc(u.varyant_adi)}</small>`
            :''
        }</span>`;

      cls='product-cell';
      break;

    case'text':
      html=esc(
        u[col.field]??'-'
      );
      break;

    case'stock':
      html=
        u.on_siparis
          ?'<span class="preorder">Ön Sipariş</span>'
          :esc(u[col.field]??'-');

      cls='source-stock';
      break;

    case'aideStock':
      html=
        aide==null
          ?'-'
          :esc(aide);
      break;

    case'tsoft':
      html=
        ts
          ?esc(ts[col.field]??'-')
          :'-';

      if(
        ts&&
        col.field==='Stok'
      ){
        html=stockCell(html,stockNeed(u,ts,aide,cfg),ts);
      }

      if(col.field==='Ürün Adı')
        cls='product-cell';

      break;

    case'price':
      html=
        col.id==='sourcePrice'
          ?discBadge(u,ts,cfg)+`<span class="price-val">${sourcePriceLink(u,u[col.field])}</span>`
          :esc(u[col.field]||'-');

      cls='num';
      break;

    case'tsoftPrice':{
      const v=
        ts
          ?fmtPrice(ts[col.field])
          :'-';

      const url=
        tsoftUrl(ts);

      html=
        url
          ?`<a href="${esc(url)}" target="_blank">${esc(v)}</a>`
          :esc(v);

      cls='num';

      break;
    }

    case'difference':{
      const pc=
        (cfg.columns||[])
          .find(
            x=>x.type==='price'
          );

      const tc=
        (cfg.columns||[])
          .find(
            x=>x.type==='tsoftPrice'
          );

      const a=
        money(
          pc
            ?u[pc.field]
            :null
        );

      const b=
        money(
          tc&&ts
            ?ts[tc.field]
            :null
        );

      if(a&&b){
        const p=
          (b-a)/a*100;

        const abs=
          Math.abs(p)
            .toFixed(1)
            .replace('.',',');

        html=
          `%${abs} ${p>0?'↑':'↓'}`;

        cls=
          p>0
            ?'diff-up'
            :'diff-down';
      }

      break;
    }
  }

  const copy=cellCopy(col,u,ts,aide,i,cfg);

  if(copy!=null&&copy!==''&&(html!=='-'||col.type==='difference')){
    html=
      `<span class="copyable" data-copy="${esc(copy)}">${html}</span>`;
  }

  return(
    `<td data-col="${esc(col.id)}" class="${cls}">${html}</td>`
  );
}

function cellCopy(col,u,ts,aide,i,cfg){
  switch(col.type){
    case'index':
      return ts?.['Tedarikçi Ürün Kodu']||'';

    case'image':
      return u[col.field]||'';

    case'sku':
    case'product':
      return null;

    case'text':
      return u[col.field]??'';

    case'stock':
      return ts?.['Tedarikçi Ürün Kodu']||(u[col.field]??'');

    case'aideStock':
      return aide??'';

    case'tsoft':
      if(!ts)return '';

      if(col.field==='Stok')
        return String(stockReq(u,aide,cfg).req);

      return ts[col.field]??'';

    case'price':
      return col.id==='sourcePrice'
        ?null
        :u[col.field]??'';

    case'difference':
      return ts?.['Tedarikçi Ürün Kodu']||'';

    default:
      return null;
  }
}

const SISTER_BRANDS={
  compel:{
    rode:['rode-x']
  }
};

function sisterProducts(sid,slug){
  const out=[];

  for(const sl of SISTER_BRANDS[sid]?.[slug]||[]){
    const d=brandData.get(keyOf(sid,sl));

    if(d?.urunler)
      out.push(...ownProducts(sid,sl,d));
  }

  return out;
}

// Birleştirilen alt markalar (ör. RØDE X → RØDE): butonu gizlenir, ürünleri ana markada en üstte görünür
function isMergedChild(sid,slug){
  return Object.values(SISTER_BRANDS[sid]||{}).some(arr=>arr.includes(slug));
}

function brandNameOf(sid,slug){
  return (supplierBrands.get(sid)||[]).find(x=>x.slug===slug)?.name||slug;
}

// Markanın ürünleri: sadece o markaya ait olanlar (Compel'in marka sayfasına yanlış düşen başka marka ürünleri çıkarılır)
function ownProducts(sid,slug,data){
  const name=brandNameOf(sid,slug);
  return (data?.urunler||[])
    .filter(realProduct)
    .filter(u=>!u.marka_adi||brandEq(u.marka_adi,name));
}

function brandProducts(sid,slug,data){
  const top=[];

  for(const sl of SISTER_BRANDS[sid]?.[slug]||[]){
    const d=brandData.get(keyOf(sid,sl));
    if(d?.urunler)top.push(...ownProducts(sid,sl,d));
  }

  return [...top,...ownProducts(sid,slug,data)];
}

async function refreshChildren(sid,slug){
  for(const sl of SISTER_BRANDS[sid]?.[slug]||[]){
    const cb=(supplierBrands.get(sid)||[]).find(x=>x.slug===sl);
    const d=brandData.get(keyOf(sid,sl));
    if(!cb||!d)continue;
    try{
      const nd=await refreshBrand(sid,cb,JSON.parse(JSON.stringify(d)),true);
      if(nd)brandData.set(keyOf(sid,sl),nd);
    }catch(e){console.warn('alt marka',sl,e.message);}
  }
}

async function loadSisters(sid,slug){
  for(const sl of SISTER_BRANDS[sid]?.[slug]||[]){
    if(brandData.get(keyOf(sid,sl)))continue;

    try{
      const d=await sourceKvGet(sid,sl);

      if(d?.urunler)
        brandData.set(keyOf(sid,sl),{...d,urunler:dedupe(d.urunler)});
    }catch{}
  }
}

function computeView(
  products,
  cfg,
  brandName,
  sid,
  slug
){
  const usage=
    sourceUsage(
      products,
      cfg
    );

  const matches=[];
  const matchedRows=new Set();
  const sourceOnly=[];

  products.forEach(u=>{
    const ts=
      findTsoft(
        u,
        cfg,
        brandName,
        usage
      );

    matches.push(ts);

    if(ts)
      matchedRows.add(ts);
    else
      sourceOnly.push(u);
  });

  // Kardeş markaların ürünleriyle eşleşen T-Soft kayıtları "T-Soft'ta var" listesine düşmesin
  const sis=sisterProducts(sid,slug);

  if(sis.length){
    const su=sourceUsage(sis,cfg);

    for(const u of sis){
      const ts=findTsoft(u,cfg,brandName,su);
      if(ts)matchedRows.add(ts);
    }
  }

  const tsoftOnly=
    tsoftData
      ?tsoftData.rows.filter(
        r=>
          activeRow(r)&&
          brandEq(
            r.Marka,
            brandName
          )&&
          !matchedRows.has(r)
      )
      :[];

  return{
    matches,
    sourceOnly,
    tsoftOnly
  };
}

let urgentCollapsed=false;

try{
  urgentCollapsed=localStorage.getItem('urgentCollapsed')==='1';
}catch{}

function urgentBox(){
  let box=$('urgent');

  if(!box){
    box=document.createElement('div');
    box.id='urgent';
    box.className='hidden';
    toolbar.parentNode.insertBefore(box,toolbar);
  }

  return box;
}

function renderUrgent(products,view,cfg){
  const box=urgentBox();
  const list=[];

  products.forEach((u,i)=>{
    const ts=view.matches[i];
    const aide=aideStok(ts,cfg);
    const x=stockInfo(u,ts,aide,cfg);

    if(x?.alert)list.push({u,ts,x});
  });

  view.tsoftOnly.forEach(ts=>{
    const x=stockInfo(null,ts,aideStok(ts,cfg),cfg);

    if(x?.alert)list.push({u:null,ts,x});
  });

  if(!list.length){
    box.classList.add('hidden');
    box.innerHTML='';
    return;
  }

  const imgCol=(cfg.columns||[]).find(c=>c.type==='image');
  const nameCol=(cfg.columns||[]).find(c=>c.type==='product');

  const cp=v=>
    v==null||v===''
      ?'-'
      :`<span class="copyable" data-copy="${esc(v)}">${esc(v)}</span>`;

  box.innerHTML=
    `<div class="urgent-head">
      <strong>Acil düzeltilecekler <span class="stock-alert">!</span> · ${list.length} ürün</strong>
      <button class="urgent-toggle" title="Daralt / Aç"></button>
    </div>
    <div class="urgent-scroll">
    <table>
      <thead>
        <tr>
          <th>Sıra</th>
          <th>Görsel</th>
          <th>${esc(cfg.name)} Ürün Adı</th>
          <th>T-Soft Ürün Adı</th>
          <th>Tedarikçi Ürün Kodu</th>
          <th>Şu anki Stok</th>
          <th>Olması Gereken</th>
        </tr>
      </thead>
      <tbody>
        ${list.map(({u,ts,x},n)=>{
          const img=u&&imgCol?u[imgCol.field]:'';

          return `<tr class="${x.d>0?'urgent-up':'urgent-down'}">
            <td>${ts['Tedarikçi Ürün Kodu']?`<span class="copyable" data-copy="${esc(ts['Tedarikçi Ürün Kodu'])}">${n+1}</span>`:n+1}</td>
            <td>${img?`<img class="thumb" src="${esc(img)}" loading="lazy">`:'<div class="no-img"></div>'}</td>
            <td class="urgent-name">${u&&nameCol?cp(u[nameCol.field]):'-'}</td>
            <td class="urgent-name">${cp(ts['Ürün Adı'])}</td>
            <td>${cp(ts['Tedarikçi Ürün Kodu'])}</td>
            <td>${cp(ts.Stok)}</td>
            <td><strong>${cp(String(x.req))}</strong></td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>
    </div>`;

  box.querySelector('.urgent-head').onclick=()=>{
    urgentCollapsed=!urgentCollapsed;

    try{
      localStorage.setItem('urgentCollapsed',urgentCollapsed?'1':'0');
    }catch{}

    box.classList.toggle('collapsed',urgentCollapsed);
  };

  box.classList.toggle('collapsed',urgentCollapsed);
  box.classList.remove('hidden');
}

function namesMerged(cfg){
  const cols=cfg.columns||[];
  const a=cols.findIndex(c=>c.id==='product');
  const b=cols.findIndex(c=>c.id==='tsoftProduct');

  if(a<0||b!==a+1)return false;

  const vis=currentVisibility(cfg);

  return !!(vis.product&&vis.tsoftProduct);
}

function rowCells(cfg,u,ts,aide,i){
  const merge=namesMerged(cfg);
  let out='';

  for(const c of cfg.columns){
    if(merge&&c.id==='tsoftProduct')continue;

    if(merge&&c.id==='product'){
      const tc=cfg.columns.find(x=>x.id==='tsoftProduct');
      const asSpan=(h,t)=>
        h.replace(/^<td /,`<span title="${esc(t||'')}" `).replace(/<\/td>$/,'</span>');

      const pt=
        (u[c.field]||'')+
        (u.varyant_adi?' · '+u.varyant_adi:'');

      const tt=
        ts?.[tc.field]||'';

      out+=
        `<td class="names-cell" colspan="2"><div class="names">${
          asSpan(cellHTML(c,u,ts,aide,i,cfg),pt)
        }${
          asSpan(cellHTML(tc,u,ts,aide,i,cfg),tt)
        }</div></td>`;

      continue;
    }

    out+=cellHTML(c,u,ts,aide,i,cfg);
  }

  return out;
}

function realProduct(u){
  if(!u)return false;

  if(/controller=category/i.test(String(u.kategori_adi||'')))
    return false;

  const empty=v=>v==null||String(v).trim()==='';

  return !(empty(u.sku)&&empty(u.stok)&&empty(u.guncel_fiyat));
}

function renderCurrent(){
  if(
    !activeSupplier||
    !activeBrand
  ){
    return;
  }

  const cfg=
    supplierConfigs.get(
      activeSupplier
    );

  const data=
    brandData.get(
      keyOf(
        activeSupplier,
        activeBrand.slug
      )
    );

  renderColumns(cfg);

  const products=
    brandProducts(activeSupplier,activeBrand.slug,data);

  const brandName=
    activeBrand.name;

  const view=
    computeView(
      products,
      cfg,
      brandName,
      activeSupplier,
      activeBrand.slug
    );

  tbody.innerHTML=
    products.map(
      (u,i)=>{
        const ts=
          view.matches[i];

        const aide=
          aideStok(
            ts,
            cfg
          );

        const out=
          (Number(u.stok)||0)<=0&&
          !u.on_siparis&&
          !((Number(aide)||0)>0)
            ?' out'
            :'';

        const matched=
          ts
            ?' match-ok'
            :' match-none';

        return(
          `<tr data-key="${esc(productKey(u))}" class="${matched}${out}" data-garage="${
            /hasar|garaj/i.test(
              (u.urun_adi||'')+
              ' '+
              (u.varyant_adi||'')
            )
              ?'1'
              :'0'
          }">${rowCells(cfg,u,ts,aide,i)}</tr>`
        );
      }
    ).join('');

  applySavedVisibility(cfg);
  applyRowFilters();

  renderUrgent(products,view,cfg);

  renderUnmatched(
    view.sourceOnly,
    view.tsoftOnly,
    cfg,
    brandName
  );

  $('brand-title').textContent=
    `${cfg.name} · ${activeBrand.name} · ${products.length} ürün${
      data?.guncelleme
        ?' · '+fmtFull(data.guncelleme)
        :''
    }`;
}

function applySavedVisibility(cfg){
  const vis=
    currentVisibility(cfg);

  for(const c of cfg.columns){
    document
      .querySelectorAll(
        `[data-col="${CSS.escape(c.id)}"]`
      )
      .forEach(
        x=>
          x.classList.toggle(
            'col-hidden',
            !vis[c.id]
          )
      );
  }
}

function applyRowFilters(){
  const show=
    $('chk-garage')?.checked||
    false;

  tbody
    .querySelectorAll('tr')
    .forEach(
      tr=>
        tr.classList.toggle(
          'row-hidden',
          tr.dataset.garage==='1'&&
          !show
        )
    );
}

function manualRule(cfg){
  return(
    cfg.match?.rules?.[0]||
    null
  );
}

function manualTarget(cfg){
  return(
    manualRule(cfg)?.targets?.[0]||
    'Web Servis Kodu'
  );
}

function manualValue(u,cfg){
  const r=manualRule(cfg);

  return r
    ?normalize(
      r.normalize,
      u[r.source]
    )
    :String(u.sku||'').trim();
}

async function commitTsoft(){
  if(!tsoftData)return;

  const text=
    serializeCSV();

  const date=
    fmtFull(
      new Date().toISOString()
    );

  tsoftData.text=text;
  tsoftData.date=date;
  tsoftData.dirty=true;

  rebuildTsoft();

  await storageSet(
    'tsoft:data',
    {
      text,
      date
    }
  );
}

function renderUnmatched(
  sourceOnly,
  tsoftOnly,
  cfg,
  brandName
){
  const box=$('unmatched');

  if(
    !tsoftData||
    (
      !sourceOnly.length&&
      !tsoftOnly.length
    )
  ){
    box.classList.add('hidden');
    box.innerHTML='';
    return;
  }

  const target=
    manualTarget(cfg);

  const imgCol=(cfg.columns||[]).find(c=>c.type==='image');
  const stockCol=(cfg.columns||[]).find(c=>c.type==='stock');

  box.innerHTML=
    `<div class="unmatched-head">
      <strong>Eşleşmeyenler</strong>
      <button id="download-tsoft">T-Soft CSV İndir</button>
    </div>

    <div class="unmatched-grid">

      <div class="unmatched-col">

        <h3>${esc(cfg.name)}'da var · T-Soft'ta yok</h3>

        <table class="src-only">

          <thead>
            <tr>
              <th>Sıra</th>
              <th>Görsel</th>
              <th>SKU</th>
              <th>Ürün Adı</th>
              <th>${esc(stockCol?.label||cfg.name+' Stok')}</th>
            </tr>
          </thead>

          <tbody>

            ${[...sourceOnly]
              .sort((a,b)=>
                (Number(stockCol?b[stockCol.field]:0)||0)-
                (Number(stockCol?a[stockCol.field]:0)||0)
              )
              .map(
              (u,i)=>{
                const img=imgCol?u[imgCol.field]:'';
                const name=
                  (u.urun_adi||'')+
                  (u.varyant_adi?' · '+u.varyant_adi:'');
                const stk=stockCol?u[stockCol.field]:'';
                const c=v=>
                  v==null||v===''
                    ?'-'
                    :`<span class="copyable" data-copy="${esc(v)}">${esc(v)}</span>`;

                return `<tr>
                  <td>${i+1}</td>
                  <td>${img?`<img class="thumb" src="${esc(img)}" loading="lazy">`:'<div class="no-img"></div>'}</td>
                  <td>${c(u.sku)}</td>
                  <td class="product-cell">${c(name)}</td>
                  <td>${u.on_siparis?'<span class="preorder">Ön Sipariş</span>':c(stk)}</td>
                </tr>`;
              }
            ).join('')}

          </tbody>

        </table>

      </div>

      <div class="unmatched-col">

        <h3>T-Soft'ta var · ${esc(cfg.name)}'da yok</h3>

        <table class="ts-only">

          <thead>
            <tr>
              <th>Sıra</th>
              <th>Web Servis Kodu</th>
              <th>Tedarikçi Ürün Kodu</th>
              <th>Ürün Adı</th>
              <th>Stok</th>
            </tr>
          </thead>

          <tbody>

            ${[...tsoftOnly]
              .sort((a,b)=>
                (parseInt(b.Stok,10)||0)-(parseInt(a.Stok,10)||0)
              )
              .map(
              (r,i)=>{
                const c=v=>
                  v==null||v===''
                    ?'-'
                    :`<span class="copyable" data-copy="${esc(v)}">${esc(v)}</span>`;

                return `<tr>
                  <td>${i+1}</td>
                  <td>${c(r['Web Servis Kodu'])}</td>
                  <td>${c(r['Tedarikçi Ürün Kodu'])}</td>
                  <td class="product-cell">${c(r['Ürün Adı'])}</td>
                  <td>${stockCell(esc(r.Stok||'-'),stockNeed(null,r,aideStok(r,cfg),cfg),r)}</td>
                </tr>`;
              }
            ).join('')}

          </tbody>

        </table>

      </div>

    </div>`;

  box.classList.remove('hidden');

  unmatchedState={
    sourceOnly,
    tsoftOnly,
    cfg,
    brandName,
    target
  };

  $('download-tsoft').onclick=
    downloadTsoftCSV;
}

function downloadTsoftCSV(){
  if(!tsoftData)return;

  const blob=
    new Blob(
      [
        '\uFEFF'+
        serializeCSV()
      ],
      {
        type:'text/csv;charset=utf-8;'
      }
    );

  const a=
    document.createElement('a');

  a.href=
    URL.createObjectURL(blob);

  a.download=
    'products-guncel.csv';

  a.click();

  setTimeout(
    ()=>URL.revokeObjectURL(a.href),
    0
  );
}

function openDataModal(
  mode,
  existingDate
){
  const modal=
    $('data-modal');

  modal.dataset.mode=mode;

  $('data-modal-title').textContent=
    mode==='tsoft'
      ?'T-Soft Verisi'
      :'Aide Verisi';

  const ex=
    $('data-modal-existing');

  if(existingDate){
    ex.textContent=
      `${existingDate} Tarihli veriyi yükle`;

    ex.style.display='';
  }else{
    ex.style.display='none';
  }

  $('data-modal-new').textContent=
    mode==='tsoft'
      ?'Yeni CSV yükle'
      :'Yeni yapıştır';

  modal.classList.remove('hidden');
}

$('data-modal-cancel').onclick=
  ()=>
    $('data-modal')
      .classList.add('hidden');

$('data-modal-existing').onclick=
  async()=>{
    const mode=
      $('data-modal').dataset.mode;

    $('data-modal')
      .classList.add('hidden');

    try{
      const d=
        await storageGet(
          mode==='tsoft'
            ?'tsoft:data'
            :'aide:data'
        );

      if(
        mode==='tsoft'&&
        d?.text
      ){
        await loadTsoft(
          d.text,
          true,
          d.date||''
        );
      }

      if(
        mode==='aide'&&
        d?.text
      ){
        parseAide(
          d.text,
          true,
          d.date||''
        );
      }
    }catch(e){
      alert(
        'KV hatası: '+
        e.message
      );
    }
  };

$('data-modal-new').onclick=
  ()=>{
    const mode=
      $('data-modal').dataset.mode;

    $('data-modal')
      .classList.add('hidden');

    if(mode==='tsoft')
      $('tsoft-file').click();
    else
      $('aide-modal')
        .classList.remove('hidden');
  };

$('tsoft-btn').onclick=
  async()=>{
    const d=
      await storageGet(
        'tsoft:data'
      ).catch(()=>null);

    openDataModal(
      'tsoft',
      d?.date||null
    );
  };

$('aide-btn').onclick=
  async()=>{
    const d=
      await storageGet(
        'aide:data'
      ).catch(()=>null);

    openDataModal(
      'aide',
      d?.date||null
    );
  };

$('tsoft-file').onchange=
  async e=>{
    const f=
      e.target.files[0];

    if(f)
      await loadTsoft(
        await f.text()
      );

    e.target.value='';
  };

$('aide-close').onclick=
  ()=>
    $('aide-modal')
      .classList.add('hidden');

$('aide-load').onclick=
  ()=>{
    const t=
      $('aide-paste').value;

    if(t.trim()){
      parseAide(t);

      $('aide-modal')
        .classList.add('hidden');
    }
  };

function downloadTableCSV(){
  if(!activeSupplier)
    return;

  const cfg=
    supplierConfigs.get(
      activeSupplier
    );

  const vis=
    currentVisibility(cfg);

  const cols=
    cfg.columns.filter(
      c=>vis[c.id]
    );

  const lines=[
    cols.map(
      c=>
        `"${String(c.label).replace(/"/g,'""')}"`
    ).join(';')
  ];

  for(
    const tr of
    tbody.querySelectorAll(
      'tr:not(.row-hidden)'
    )
  ){
    const vals=
      cols.map(c=>{
        const td=
          tr.querySelector(
            `[data-col="${CSS.escape(c.id)}"]`
          );

        const clone=
          td?.cloneNode(true);

        clone
          ?.querySelectorAll('.stock-marks,.inactive-mark,.stock-need,.stock-alert,.disc-badge')
          .forEach(
            x=>x.remove()
          );

        return(
          `"${String(clone?.textContent||'')
            .replace(/\s+/g,' ')
            .trim()
            .replace(/"/g,'""')}"`
        );
      });

    lines.push(
      vals.join(';')
    );
  }

  const blob=
    new Blob(
      [
        '\uFEFF'+
        lines.join('\r\n')
      ],
      {
        type:'text/csv;charset=utf-8;'
      }
    );

  const a=
    document.createElement('a');

  a.href=
    URL.createObjectURL(blob);

  a.download=
    `${activeSupplier}-${activeBrand?.slug||'tablo'}.csv`;

  a.click();

  setTimeout(
    ()=>URL.revokeObjectURL(a.href),
    0
  );
}

function exportCellValue(
  col,
  u,
  ts,
  aide,
  i,
  cfg
){
  switch(col.type){

    case'index':
      return i+1;

    case'image':
      return u[col.field]||'';

    case'sku':
      return u[col.field]||'';

    case'product':
      return(
        String(u[col.field]||'')+
        (
          u.varyant_adi
            ?' · '+u.varyant_adi
            :''
        )
      );

    case'text':
      return u[col.field]??'';

    case'stock':
      return u[col.field]??'';

    case'aideStock':
      return aide==null
        ?''
        :aide;

    case'tsoft':
      return ts
        ?ts[col.field]??''
        :'';

    case'price':
      return u[col.field]??'';

    case'tsoftPrice':
      return ts
        ?fmtPrice(ts[col.field])
        :'';

    case'difference':{
      const pc=
        (cfg.columns||[])
          .find(
            x=>x.type==='price'
          );

      const tc=
        (cfg.columns||[])
          .find(
            x=>x.type==='tsoftPrice'
          );

      const a=
        money(
          pc
            ?u[pc.field]
            :null
        );

      const b=
        money(
          tc&&ts
            ?ts[tc.field]
            :null
        );

      if(!a||!b)
        return'';

      const p=
        (b-a)/a*100;

      const abs=
        Math.abs(p)
          .toFixed(1)
          .replace('.',',');

      return `%${abs} ${p>0?'↑':'↓'}`;
    }

    default:
      return'';
  }
}

async function getBrandDataForExport(
  sid,
  b
){
  const k=
    keyOf(
      sid,
      b.slug
    );

  let data=
    brandData.get(k);

  if(data?.urunler){
    return{
      ...data,
      urunler:dedupe(
        data.urunler
      )
    };
  }

  try{
    data=
      await sourceKvGet(
        sid,
        b.slug
      );
  }catch(e){
    console.warn(
      `${sid}:${b.slug}`,
      e.message
    );

    return null;
  }

  if(!data?.urunler)
    return null;

  data={
    ...data,
    urunler:dedupe(
      data.urunler
    )
  };

  brandData.set(
    k,
    data
  );

  return data;
}

function downloadCSVText(
  text,
  filename
){
  const blob=
    new Blob(
      [
        '\uFEFF'+text
      ],
      {
        type:'text/csv;charset=utf-8;'
      }
    );

  const a=
    document.createElement('a');

  a.href=
    URL.createObjectURL(blob);

  a.download=filename;

  a.click();

  setTimeout(
    ()=>URL.revokeObjectURL(a.href),
    0
  );
}

async function downloadSelectedCSV(){
  const keys=
    [...selectedBrands];

  if(!keys.length){
    setStatus(
      'marka seçilmedi'
    );

    return;
  }

  const groups=[];
  const headerLabels=[];
  const seenLabels=
    new Set();

  let totalProducts=0;

  for(let x=0;x<keys.length;x++){
    const [
      sid,
      ...rest
    ]=
      keys[x].split(':');

    const slug=
      rest.join(':');

    const cfg=
      supplierConfigs.get(sid);

    const b=
      (supplierBrands.get(sid)||[])
        .find(
          x=>x.slug===slug
        );

    if(
      !cfg||
      !b
    ){
      continue;
    }

    setStatus(
      `CSV hazırlanıyor ${x+1}/${keys.length} · ${cfg.name} · ${b.name}`
    );

    const data=
      await getBrandDataForExport(
        sid,
        b
      );

    if(!data?.urunler?.length)
      continue;

    await loadSisters(sid,b.slug);

    const products=
      brandProducts(sid,b.slug,data);

    const brandName=
      b.name;

    const vis=
      currentVisibility(cfg);

    const cols=
      cfg.columns.filter(
        c=>vis[c.id]
      );

    const view=
      computeView(
        products,
        cfg,
        brandName,
        sid,
        b.slug
      );

    for(const c of cols){
      if(
        !seenLabels.has(
          c.label
        )
      ){
        seenLabels.add(
          c.label
        );

        headerLabels.push(
          c.label
        );
      }
    }

    groups.push({
      sid,
      b,
      cfg,
      data,
      products,
      brandName,
      cols,
      view
    });

    totalProducts+=
      products.length;
  }

  if(!groups.length){
    setStatus(
      'seçili markalarda kayıtlı veri bulunamadı'
    );

    return;
  }

  const headers=[
    'Tedarikçi',
    'Marka',
    ...headerLabels
  ];

  const lines=[
    headers.map(
      h=>csvCell(
        h,
        ';'
      )
    ).join(';')
  ];

  for(const g of groups){

    for(
      let i=0;
      i<g.products.length;
      i++
    ){
      const u=
        g.products[i];

      const ts=
        g.view.matches[i];

      const aide=
        aideStok(
          ts,
          g.cfg
        );

      const values={
        'Tedarikçi':
          g.cfg.name,

        'Marka':
          g.brandName
      };

      for(const c of g.cols){
        values[c.label]=
          exportCellValue(
            c,
            u,
            ts,
            aide,
            i,
            g.cfg
          );
      }

      lines.push(
        headers.map(
          h=>
            csvCell(
              values[h]??'',
              ';'
            )
        ).join(';')
      );
    }
  }

  downloadCSVText(
    lines.join('\r\n'),
    'tum-markalar.csv'
  );

  setStatus(
    `${groups.length} marka · ${totalProducts} ürün CSV olarak kaydedildi`
  );
}

$('save-table-btn').onclick=
  async()=>{
    if(
      multiMode&&
      selectedBrands.size
    ){
      await downloadSelectedCSV();
      return;
    }

    downloadTableCSV();
  };

function copyText(t,el){
  const done=()=>{
    el?.classList.add('copied');
    setTimeout(()=>el?.classList.remove('copied'),600);
    setStatus(`Kopyalandı: ${t}`);
  };

  const fallback=()=>{
    const ta=document.createElement('textarea');
    ta.value=t;
    ta.style.position='fixed';
    ta.style.opacity='0';
    document.body.appendChild(ta);
    ta.select();
    try{document.execCommand('copy');done();}catch{}
    ta.remove();
  };

  if(navigator.clipboard?.writeText){
    navigator.clipboard.writeText(t).then(done,fallback);
  }else{
    fallback();
  }
}

document.addEventListener(
  'click',
  e=>{
    const db=
      e.target.closest('.disc-badge');

    if(db){
      const on=db.classList.toggle('disc-on');
      const pv=db.parentElement?.querySelector('.price-val');
      const tgt=pv?.querySelector('a')||pv;

      if(tgt)
        tgt.textContent=on?db.dataset.cur:db.dataset.reg;

      return;
    }

    const cp=
      e.target.closest('.copyable');

    if(cp?.dataset.copy){
      copyText(cp.dataset.copy,cp);

      return;
    }

    const tr=
      e.target.closest(
        '#main-table tbody tr'
      );

    if(
      !tr||
      e.target.closest(
        'a,button,input,select,textarea,.copyable,.disc-badge'
      )
    ){
      return;
    }

    tr.classList.toggle('sel');
  }
);

function updateSticky(){
  const h=
    $('sticky-header')?.offsetHeight||
    0;

  document.documentElement.style.setProperty(
    '--sticky-h',
    h+'px'
  );
}

if(window.ResizeObserver){
  new ResizeObserver(
    updateSticky
  ).observe(
    $('sticky-header')
  );
}

window.addEventListener(
  'resize',
  updateSticky
);

async function loadGlobalData(){
  try{
    const ts=
      await storageGet(
        'tsoft:data'
      );

    if(ts?.text){
      await loadTsoft(
        ts.text,
        true,
        ts.date||''
      );
    }
  }catch{}

  try{
    const ai=
      await storageGet(
        'aide:data'
      );

    if(ai?.text){
      parseAide(
        ai.text,
        true,
        ai.date||''
      );
    }
  }catch{}
}

async function init(){
  if(
    localStorage.getItem(
      'darkMode'
    )==='1'
  ){
    document.body.classList.add(
      'dark-mode'
    );
  }

  try{
    await loadRegistry();

    renderSuppliers();

    await ensureSelectedBrandsLoaded();

    renderBrands();

    brandSearchBox().focus();

    loadBrandStocks().catch(()=>{});

    await loadKur();

    await loadGlobalData();

    updateSticky();

    setStatus('');
  }catch(e){
    setStatus(
      `başlatma hatası: ${e.message}`
    );
  }
}


// ---- T-Soft stok güncelleme CSV'si: sadece stoğu değişmesi gereken ürünler ----
async function buildStockUpdateCSV(){
  if(!tsoftData){setStatus('önce T-Soft verisini yükleyin');return;}
  if(!aideData){setStatus('önce Aide verisini yükleyin');return;}

  const out=new Map();
  // Şimdilik sadece Compel ürünleri güncellenir
  const sids=['compel'].filter(id=>supplierConfigs.get(id)?.ready);

  for(const sid of sids){
    const cfg=supplierConfigs.get(sid);
    const brands=await loadBrands(sid);

    for(let x=0;x<brands.length;x++){
      const b=brands[x];
      if(isMergedChild(sid,b.slug))continue;
      setStatus(`stok CSV hazırlanıyor · ${cfg.name} ${x+1}/${brands.length} · ${b.name}`);

      const data=await getBrandDataForExport(sid,b);
      if(!data?.urunler?.length)continue;

      await loadSisters(sid,b.slug);

      const products=brandProducts(sid,b.slug,data);
      const brandName=b.name;
      const view=computeView(products,cfg,brandName,sid,b.slug);

      const add=(u,ts)=>{
        if(!ts)return;
        const k=String(ts['Web Servis Kodu']||'').trim();
        if(!k||out.has(k))return;
        const info=stockInfo(u,ts,aideStok(ts,cfg),cfg);
        if(!info||!info.d)return;
        const yeni=info.d>0?info.min:info.max;
        const eski=parseInt(String(ts.Stok??'').trim(),10)||0;
        if(yeni===eski)return;
        out.set(k,yeni);
      };

      products.forEach((u,i)=>add(u,view.matches[i]));
      view.tsoftOnly.forEach(ts=>add(null,ts));
    }
  }

  if(!out.size){setStatus('güncellenecek stok yok');return;}

  const text=[
    'Webservis Kodu;Stok',
    ...[...out].map(([k,v])=>`${csvCell(k,';')};${v}`)
  ].join('\r\n');

  const d=new Date(),z=n=>String(n).padStart(2,'0');
  downloadCSVText(text,`tsoft-stok-guncelleme-${d.getFullYear()}${z(d.getMonth()+1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}.csv`);

  setStatus(`stok CSV hazır · ${out.size} ürün güncellenecek`);
}

(function(){
  const di=$('data-inputs');
  if(!di||$('stock-update-btn'))return;
  const b=document.createElement('button');
  b.id='stock-update-btn';
  b.textContent='Stok CSV';
  b.title='Sadece stoğu güncellenecek ürünleri (Webservis Kodu;Stok) T-Soft içe aktarma için indirir';
  b.onclick=()=>buildStockUpdateCSV().catch(e=>setStatus('stok CSV hatası: '+e.message));
  const save=$('save-table-btn');
  save?di.insertBefore(b,save):di.appendChild(b);
})();

init();
