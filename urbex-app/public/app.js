{
"use strict";
const TOKEN = window.LPA_MAPBOX_TOKEN || "";
if(!TOKEN)document.body.insertAdjacentHTML("afterbegin",'<p style="position:fixed;z-index:99;top:40%;left:16px;right:16px;padding:16px;border-radius:12px;background:#111;color:#fff;font:16px system-ui">Map key missing: set MAPBOX_TOKEN in Netlify, Project configuration, Environment variables, then redeploy.</p>');

// ---------- curated starter spots ----------
const CURATED = [
["Pripyat","Ukraine",51.405,30.057,"Ghost town","closed",1986,"Soviet model city emptied after the Chernobyl disaster. Exclusion-zone tours ran until 2022 and are suspended during the war."],
["Hashima Island (Gunkanjima)","Japan",32.627,129.738,"Industrial","open",1974,"Undersea coal-mining island packed with concrete apartment blocks. Licensed boat tours land on a fenced walkway."],
["Kolmanskop","Namibia",-26.704,15.231,"Ghost town","open",1956,"Diamond-rush town being swallowed by dunes. Permits sold on site."],
["Bodie","California, USA",38.212,-119.012,"Ghost town","open",1942,"Gold-mining town kept in 'arrested decay' as a state historic park."],
["Rhyolite","Nevada, USA",36.900,-116.829,"Ghost town","open",1916,"Gold-rush shell near Death Valley: bank ruins, a bottle house and open-air sculptures. Free on public land."],
["Centralia","Pennsylvania, USA",40.804,-76.341,"Ghost town","restricted",1984,"Town abandoned over an underground coal fire still burning beneath it. Ground can collapse and vent gas."],
["Craco","Italy",40.379,16.440,"Ghost town","open",1963,"Hilltop medieval village evacuated after landslides. Entry by guided tour with a helmet."],
["Kayaköy","Türkiye",36.575,29.090,"Ghost town","open",1923,"Hundreds of roofless stone houses left after the 1923 population exchange. Open-air museum."],
["Oradour-sur-Glane","France",45.929,1.034,"Ghost town","open",1944,"Village destroyed in a 1944 massacre and kept as a memorial. A place of mourning: quiet, no climbing."],
["Doel","Belgium",51.311,4.262,"Ghost town","restricted",2000,"Near-empty village beside the Antwerp port, covered in street art. A few residents remain."],
["Pyramiden","Svalbard, Norway",78.655,16.326,"Ghost town","open",1998,"Soviet mining settlement frozen in time. Boat or snowmobile tours; polar bear risk."],
["Varosha","Cyprus",35.106,33.958,"Resort","restricted",1974,"Famagusta's fenced-off hotel strip. Some streets reopened to walkers in 2020; buildings stay off-limits."],
["Plymouth","Montserrat",16.706,-62.215,"Ghost town","closed",1997,"Former capital buried in volcanic ash. Inside the exclusion zone."],
["Spreepark","Berlin, Germany",52.487,13.493,"Theme park","open",2002,"Former GDR amusement park, being rebuilt as a park; guided tours run."],
["Beelitz-Heilstätten","Germany",52.257,12.926,"Hospital","open",1995,"Vast sanatorium complex; a treetop walkway looks into the ruined wards."],
["Teufelsberg","Berlin, Germany",52.497,13.241,"Military","open",1991,"Cold War listening station on a rubble mountain, now a graffiti gallery with paid entry."],
["Buzludzha Monument","Bulgaria",42.736,25.394,"Monument","restricted",1989,"Flying-saucer party hall on a mountaintop. Interior sealed while restoration is planned."],
["Bannerman Castle","New York, USA",41.455,-73.989,"Castle","open",1969,"Crumbling arsenal castle on an island in the Hudson. Boat and kayak tours land there."],
["Waverly Hills Sanatorium","Kentucky, USA",38.130,-85.842,"Hospital","open",1961,"Gothic tuberculosis hospital run as a paid history and ghost tour venue."],
["City Methodist Church","Indiana, USA",41.603,-87.338,"Church","closed",1975,"Gary's roofless Gothic cathedral. Structurally unsafe and fenced."],
["Kennecott Mines","Alaska, USA",61.486,-142.886,"Industrial","open",1938,"Red copper mill buildings in a national park. Ranger-led mill tours in summer."],
["Bombay Beach","California, USA",33.351,-115.729,"Resort","open",1980,"Half-drowned Salton Sea resort town with art among the ruins."],
["Ross Island Ruins","Andaman Islands, India",11.675,92.763,"Colonial","open",1941,"British colonial headquarters being swallowed by banyan roots. Ferry visits."]
].map((r,i)=>({id:"c"+i,kind:"curated",name:r[0],area:r[1],lat:r[2],lon:r[3],type:r[4],status:r[5],since:String(r[6]),note:r[7]}));

const ST={open:"Open to visit",restricted:"Restricted",closed:"Off-limits",unknown:"Unverified"};
const SC={open:"#3fbf6a",restricted:"#f0b429",closed:"#ff4d3a",unknown:"#e6e3d3"};
const KN={curated:"Famous",osm:"OpenStreetMap",lead:"AI research",scan:"AI scan",mine:"My pins"};
const $=id=>document.getElementById(id);
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const mobile=()=>innerWidth<900;
const load=(k,d)=>{try{return JSON.parse(localStorage.getItem(k))??d}catch(e){return d}};
const save=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}};

let mine=load("lpa-mine",[]),leads=load("lpa-leads",[]);
const osm=new Map();
let me=load("lpa-me",null),sel=null,adding=false;
let kinds=new Set(load("lpa-kinds",["curated","osm","lead","scan","mine"]));
const all=()=>[...CURATED,...osm.values(),...leads,...mine];
const byId=id=>all().find(s=>s.id===id);

let tt;function toast(m,ms=3500){const t=$("toast");t.textContent=m;t.style.display="block";clearTimeout(tt);tt=setTimeout(()=>t.style.display="none",ms)}
let busyN=0;function busy(on){busyN=Math.max(0,busyN+(on?1:-1));$("busy").style.display=busyN?"block":"none"}

// ---------- geometry ----------
const km=(a,b)=>{const r=Math.PI/180,x=Math.sin((b.lat-a.lat)*r/2)**2+Math.cos(a.lat*r)*Math.cos(b.lat*r)*Math.sin((b.lon-a.lon)*r/2)**2;return 12742*Math.asin(Math.sqrt(x))};
const fmtKm=d=>d<1?Math.round(d*1000)+" m":d<100?d.toFixed(1)+" km":Math.round(d).toLocaleString()+" km";
function ref(){if(me)return me;const c=map.getCenter();return{lat:c.lat,lon:c.lng}}
function fracToLngLat(v,fx,fy){ // static-image pixel fraction -> lon/lat (web mercator, 512px tiles)
  const ws=512*2**v.zoom,r=Math.PI/180;
  const cx=(v.lon+180)/360*ws,cy=(1-Math.log(Math.tan(v.lat*r)+1/Math.cos(v.lat*r))/Math.PI)/2*ws;
  const px=cx+(fx-.5)*v.w,py=cy+(fy-.5)*v.h;
  return{lon:px/ws*360-180,lat:Math.atan(Math.sinh(Math.PI*(1-2*py/ws)))/r};
}

// ---------- map ----------
mapboxgl.accessToken=TOKEN;
const STYLES={hybrid:["Hybrid","mapbox://styles/mapbox/satellite-streets-v12"],sat:["Satellite","mapbox://styles/mapbox/satellite-v9"],map:["Map","mapbox://styles/mapbox/outdoors-v12"],night:["Night","mapbox://styles/mapbox/dark-v11"]};
let style=load("lpa-style","hybrid");if(!STYLES[style])style="hybrid";
const start=load("lpa-view",null);
const map=new mapboxgl.Map({container:"map",style:STYLES[style][1],center:start?[start.lon,start.lat]:[10,35],zoom:start?start.zoom:1.6,attributionControl:true,cooperativeGestures:false});
window.lpaMap=map;map.touchZoomRotate.disableRotation();map.dragRotate.disable();
$("layer").textContent=STYLES[style][0];

const geo=new mapboxgl.GeolocateControl({positionOptions:{enableHighAccuracy:true},trackUserLocation:true,showUserHeading:"DeviceOrientationEvent" in window,showAccuracyCircle:true,fitBoundsOptions:{maxZoom:15}});
map.addControl(geo,"top-right");
geo.on("geolocate",p=>{const first=!me;me={lat:p.coords.latitude,lon:p.coords.longitude};save("lpa-me",me);$("gps").classList.add("on");renderList();
  if(first){const n=nearest();if(n)toast(`Nearest: ${n.name}, ${fmtKm(km(me,n))}`)}});
geo.on("error",e=>{$("gps").classList.remove("on");toast(e&&e.code===1?"Location is blocked. Allow it in Settings → Safari (or your browser) → Location.":"Couldn't get your location.",5000)});
geo.on("trackuserlocationend",()=>$("gps").classList.remove("on"));
$("gps").onclick=()=>{if(!geo.trigger())toast("Location isn't available here.")};

function fc(){
  const show=all().filter(s=>kinds.has(s.kind));
  return{type:"FeatureCollection",features:show.map(s=>({type:"Feature",id:undefined,geometry:{type:"Point",coordinates:[s.lon,s.lat]},
    properties:{id:s.id,kind:s.kind,status:s.status||"unknown",name:s.name,n:s.n||"",sel:s.id===sel?1:0}}))};
}
function addLayers(){
  if(map.getSource("spots"))return;
  map.addSource("spots",{type:"geojson",data:fc()});
  map.addLayer({id:"spots-halo",type:"circle",source:"spots",filter:["==",["get","sel"],1],paint:{"circle-radius":18,"circle-color":"#ffffff","circle-opacity":.35}});
  map.addLayer({id:"spots",type:"circle",source:"spots",paint:{
    "circle-radius":["interpolate",["linear"],["zoom"],3,["match",["get","kind"],"osm",3,6],12,["match",["get","kind"],"osm",7,9],17,["match",["get","kind"],"osm",9,11]],
    "circle-color":["match",["get","kind"],"lead","rgba(176,140,255,.35)","scan","rgba(176,140,255,.35)",["match",["get","status"],"open",SC.open,"restricted",SC.restricted,"closed",SC.closed,SC.unknown]],
    "circle-stroke-color":["match",["get","kind"],"mine","#ff5b2e","lead","#b08cff","scan","#b08cff","osm","#1a1a1a","#ffffff"],
    "circle-stroke-width":["match",["get","kind"],"mine",3.5,"lead",3,"scan",3,"osm",1.5,2.5]}});
  map.addLayer({id:"spots-n",type:"symbol",source:"spots",filter:["!=",["get","n"],""],layout:{"text-field":["get","n"],"text-size":12,"text-font":["DIN Pro Bold","Arial Unicode MS Bold"],"text-allow-overlap":true},paint:{"text-color":"#fff","text-halo-color":"#000","text-halo-width":1.5}});
  map.addLayer({id:"spots-label",type:"symbol",source:"spots",minzoom:11,layout:{"text-field":["get","name"],"text-size":13,"text-offset":[0,1.3],"text-anchor":"top","text-max-width":12,"text-optional":true,"text-font":["DIN Pro Medium","Arial Unicode MS Regular"]},paint:{"text-color":"#fff","text-halo-color":"#000","text-halo-width":1.6}});
}
function refresh(){const s=map.getSource("spots");if(s)s.setData(fc());renderList()}
map.on("style.load",()=>{addLayers();refresh()});
map.on("click","spots",e=>{const f=e.features&&e.features[0];if(f){e.preventDefault();pick(f.properties.id,false)}});
map.on("mouseenter","spots",()=>map.getCanvas().style.cursor="pointer");
map.on("mouseleave","spots",()=>map.getCanvas().style.cursor="");
map.on("moveend",()=>{const c=map.getCenter();save("lpa-view",{lat:c.lat,lon:c.lng,zoom:map.getZoom()});queueOsm();if(!me)renderList()});

const SKEYS=Object.keys(STYLES);
$("layer").onclick=()=>{style=SKEYS[(SKEYS.indexOf(style)+1)%SKEYS.length];save("lpa-style",style);$("layer").textContent=STYLES[style][0];map.setStyle(STYLES[style][1])};

// ---------- OpenStreetMap: places tagged abandoned / disused / ruins ----------
const OVERPASS=["https://overpass-api.de/api/interpreter","https://overpass.kumi.systems/api/interpreter"];
let osmTimer=null,osmCtl=null,osmDone=new Set();
function queueOsm(){clearTimeout(osmTimer);osmTimer=setTimeout(loadOsm,700)}
function statusLine(){
  const z=map.getZoom(),b=map.getBounds();
  const n=[...osm.values()].filter(s=>b.contains([s.lon,s.lat])).length;
  $("status").textContent=z<12?"Zoom in to town level to load abandoned places from OpenStreetMap":`${n} abandoned / disused place${n===1?"":"s"} tagged in OpenStreetMap in view`;
}
async function loadOsm(){
  statusLine();
  if(map.getZoom()<12||!kinds.has("osm"))return;
  const b=map.getBounds(),pad=.15;
  const s=b.getSouth(),w=b.getWest(),n=b.getNorth(),e=b.getEast();
  const dy=(n-s)*pad,dx=(e-w)*pad;
  const box=[s-dy,w-dx,n+dy,e+dx].map(v=>v.toFixed(3));
  const key=box.join(",");if(osmDone.has(key))return;
  const bb=`(${key})`;
  const q=`[out:json][timeout:25];(
nwr["abandoned"="yes"]${bb};nwr["disused"="yes"]${bb};
nwr["building"~"^(ruins|abandoned)$"]${bb};nwr["ruins"="yes"]${bb};nwr["historic"="ruins"]${bb};
nwr["abandoned:building"]${bb};nwr["disused:building"]${bb};
nwr["abandoned:amenity"]${bb};nwr["disused:amenity"]${bb};
nwr["abandoned:man_made"]${bb};nwr["disused:man_made"]${bb};
nwr["abandoned:shop"]${bb};nwr["disused:shop"]${bb};
nwr["abandoned:railway"="station"]${bb};nwr["disused:railway"="station"]${bb};
nwr["abandoned:landuse"]${bb};nwr["abandoned:military"]${bb};nwr["abandoned:tourism"]${bb};
);out center tags 500;`;
  if(osmCtl)osmCtl.abort();osmCtl=new AbortController();busy(true);
  try{
    let data=null;
    for(const url of OVERPASS){
      try{const r=await fetch(url,{method:"POST",body:"data="+encodeURIComponent(q),headers:{"Content-Type":"application/x-www-form-urlencoded"},signal:osmCtl.signal});
        if(r.ok){data=await r.json();break}}catch(e){if(e.name==="AbortError")throw e}
    }
    if(!data){$("status").textContent="OpenStreetMap is busy — pan again in a moment";return}
    let added=0;
    for(const el of data.elements||[]){const s=fromOsm(el);if(s&&!osm.has(s.id)){osm.set(s.id,s);added++}}
    osmDone.add(key);if(added)refresh();statusLine();
  }catch(e){}finally{busy(false)}
}
function fromOsm(el){
  const t=el.tags||{};const lat=el.lat??el.center?.lat,lon=el.lon??el.center?.lon;
  if(lat==null||lon==null)return null;
  const ks=Object.keys(t);
  if(t.highway||t.power||t.barrier||t.waterway||t.boundary||(t.railway&&!/station|halt/.test(t.railway+(t["abandoned:railway"]||"")+(t["disused:railway"]||""))&&!t.building))return null;
  const ab=t.abandoned==="yes"||ks.some(k=>k.startsWith("abandoned:"))||t.building==="abandoned";
  const du=t.disused==="yes"||ks.some(k=>k.startsWith("disused:"));
  const ru=t.ruins==="yes"||t.building==="ruins"||t.historic==="ruins";
  const what=(t["abandoned:amenity"]||t["disused:amenity"]||t.amenity||t["abandoned:building"]||t["disused:building"]||
    (t.building&&!["yes","ruins","abandoned"].includes(t.building)&&t.building)||t["abandoned:man_made"]||t["disused:man_made"]||t.man_made||
    t["abandoned:shop"]||t["disused:shop"]||(t.shop&&"shop")||t["abandoned:military"]||t["abandoned:tourism"]||t.tourism||
    (t["abandoned:railway"]||t["disused:railway"]?"railway station":"")||t["abandoned:landuse"]||(t.historic&&t.historic!=="ruins"&&t.historic)||(t.ruins?"ruin":"")||"building").replace(/_/g," ");
  if(!t.name&&what==="building"&&!t.building&&!ru)return null;
  const pre=ab?"Abandoned":du?"Disused":ru?"Ruined":"Derelict";
  const house=/house|residential|detached|farm|bungalow|cabin|apartments|terrace/.test(what);
  const type=`${pre} ${what}`;
  return{id:"o"+el.type[0]+el.id,kind:"osm",osmType:el.type,osmId:el.id,name:t.name||t.old_name||t["abandoned:name"]||type,type,lat,lon,
    status:house?"restricted":t.access==="no"||t.access==="private"?"restricted":"unknown",since:t["end_date"]||t["abandoned:date"]||"",area:t["addr:city"]||"",
    note:(t.description||t.note||"")+(house?" Likely a private house — may be occupied. Observe from public ground only.":""),tags:t};
}

// ---------- sheet ----------
const sheet=$("sheet");const SNAP=()=>[170,Math.round(innerHeight*.5),Math.round(innerHeight*.88)];
let snapI=0;
function setSheet(i){snapI=Math.max(0,Math.min(2,i));const h=SNAP()[snapI];sheet.style.setProperty("--sh",h+"px");document.documentElement.style.setProperty("--sheet",(mobile()?h:0)+"px")}
setSheet(0);
let dragY=null,startH=0,moved=false;
$("grab").addEventListener("pointerdown",e=>{dragY=e.clientY;startH=sheet.getBoundingClientRect().height;moved=false;sheet.classList.add("drag");$("grab").setPointerCapture(e.pointerId)});
$("grab").addEventListener("pointermove",e=>{if(dragY==null)return;const d=dragY-e.clientY;if(Math.abs(d)>4)moved=true;sheet.style.setProperty("--sh",Math.max(100,Math.min(innerHeight-60,startH+d))+"px")});
$("grab").addEventListener("pointerup",()=>{if(dragY==null)return;sheet.classList.remove("drag");const h=sheet.getBoundingClientRect().height;dragY=null;
  if(!moved){setSheet(snapI===0?1:snapI===1?2:0);return}
  const s=SNAP();let best=0;s.forEach((v,i)=>{if(Math.abs(v-h)<Math.abs(s[best]-h))best=i});setSheet(best)});
function tab(id,open){document.querySelectorAll(".tabs button").forEach(b=>{const on=b.dataset.p===id;b.setAttribute("aria-selected",on);$(b.dataset.p).classList.toggle("on",on)});if(open&&mobile()&&snapI===0)setSheet(1)}
document.querySelectorAll(".tabs button").forEach(b=>b.addEventListener("click",()=>tab(b.dataset.p,true)));
function padding(){return mobile()?{top:80,bottom:Math.min(sheet.getBoundingClientRect().height,innerHeight*.6)+20,left:20,right:70}:{top:80,bottom:40,left:440,right:80}}
function flyTo(s,zoom){map.flyTo({center:[s.lon,s.lat],zoom:Math.max(map.getZoom(),zoom||16),padding:padding(),essential:true})}

// ---------- list ----------
$("chips").innerHTML=Object.keys(KN).map(k=>`<button data-k="${k}" aria-pressed="${kinds.has(k)}">${KN[k]}</button>`).join("");
$("chips").addEventListener("click",e=>{const b=e.target.closest("button");if(!b)return;const k=b.dataset.k;kinds.has(k)?kinds.delete(k):kinds.add(k);b.setAttribute("aria-pressed",kinds.has(k));save("lpa-kinds",[...kinds]);refresh();if(k==="osm")queueOsm()});
function nearest(){const r=ref();return all().filter(s=>s.kind!=="curated"||true).sort((a,b)=>km(r,a)-km(r,b))[0]}
function renderList(){
  const r=ref();
  const v=all().filter(s=>kinds.has(s.kind)).map(s=>({s,d:km(r,s)})).sort((a,b)=>a.d-b.d).slice(0,150);
  $("list").innerHTML=v.map(({s,d})=>`<li class="item" data-id="${esc(s.id)}" tabindex="0"><i class="k-${s.kind}" style="background:${s.kind==="lead"||s.kind==="scan"?"transparent":SC[s.status]||SC.unknown}"></i><div><b>${s.n?esc(s.n)+". ":""}${esc(s.name)}</b><small>${esc(KN[s.kind])} · ${esc(s.type||"")}</small></div><em>${fmtKm(d)}</em></li>`).join("")
    ||`<li class="note">Nothing here yet. Zoom in on a town to load OpenStreetMap places, or use the AI tab.</li>`;
}
$("list").addEventListener("click",e=>{const li=e.target.closest("[data-id]");if(li)pick(li.dataset.id,true)});
$("list").addEventListener("keydown",e=>{const li=e.target.closest("[data-id]");if(li&&e.key==="Enter")pick(li.dataset.id,true)});

// ---------- search (Mapbox geocoding + your pins) ----------
let sTimer=null;
$("q").addEventListener("input",()=>{clearTimeout(sTimer);sTimer=setTimeout(search,300)});
$("q").addEventListener("focus",()=>{if($("q").value)search()});
document.addEventListener("click",e=>{if(!e.target.closest("#sform"))$("sres").hidden=true});
$("sform").addEventListener("submit",e=>{e.preventDefault();const f=$("sres").querySelector("li");if(f)f.click()});
async function search(){
  const q=$("q").value.trim();const ul=$("sres");if(!q){ul.hidden=true;return}
  const ql=q.toLowerCase();
  const pins=all().filter(s=>(s.name||"").toLowerCase().includes(ql)).slice(0,5).map(s=>({label:s.name,sub:KN[s.kind],id:s.id}));
  let places=[];
  try{const c=map.getCenter();const r=await fetch(`https://api.mapbox.com/search/geocode/v6/forward?q=${encodeURIComponent(q)}&limit=5&proximity=${c.lng},${c.lat}&access_token=${TOKEN}`);
    const j=await r.json();places=(j.features||[]).map(f=>({label:f.properties.name,sub:f.properties.place_formatted||"",lon:f.geometry.coordinates[0],lat:f.geometry.coordinates[1],bbox:f.properties.bbox}))}catch(e){}
  const items=[...pins,...places];
  ul.innerHTML=items.map((it,i)=>`<li tabindex="0" data-i="${i}">${esc(it.label)}<small>${esc(it.sub)}</small></li>`).join("")||`<li>No results</li>`;
  ul.hidden=false;
  ul.onclick=e=>{const li=e.target.closest("[data-i]");if(!li)return;const it=items[+li.dataset.i];ul.hidden=true;$("q").value="";$("q").blur();
    if(it.id)pick(it.id,true);else if(it.bbox)map.fitBounds([[it.bbox[0],it.bbox[1]],[it.bbox[2],it.bbox[3]]],{padding:padding(),maxZoom:16});else map.flyTo({center:[it.lon,it.lat],zoom:15,padding:padding()})};
}

// ---------- details ----------
function pick(id,fly){
  const s=byId(id);if(!s)return;sel=id;refresh();if(fly)flyTo(s);renderCard(s);tab("p-spot",true);
}
function renderCard(s){
  const d=km(ref(),s);
  const sat=`https://api.mapbox.com/styles/v1/mapbox/satellite-v9/static/${s.lon},${s.lat},17,0/640x320@2x?attribution=false&logo=false&access_token=${TOKEN}`;
  const tags=s.tags?Object.entries(s.tags).slice(0,30):[];
  $("card").innerHTML=`
   <p class="note" style="margin-top:0">${esc(KN[s.kind])}${s.conf?` · ${esc(s.conf)} confidence`:""}</p>
   <h2 id="ct"></h2>
   <div class="meta"><span class="tag s" style="background:${SC[s.status]||SC.unknown}">${esc(ST[s.status]||"Unverified")}</span>${s.type?`<span class="tag">${esc(s.type)}</span>`:""}${s.area?`<span class="tag">${esc(s.area)}</span>`:""}${s.since?`<span class="tag">Since ${esc(s.since)}</span>`:""}<span class="tag">${fmtKm(d)} ${me?"from you":"from map centre"}</span></div>
   <img class="shot" src="${sat}" alt="Satellite view of this spot" loading="lazy">
   <p id="cn"></p>
   ${s.source?`<p class="note">Source: <a href="${/^https:\/\//.test(s.source)?esc(s.source):"#"}" target="_blank" rel="noopener">${esc(s.source)}</a></p>`:""}
   ${tags.length?`<details><summary>OpenStreetMap tags</summary><dl>${tags.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl></details>`:""}
   <div class="row">
     <a class="btn pri" href="https://maps.apple.com/?daddr=${s.lat},${s.lon}" target="_blank" rel="noopener">Directions</a>
     <a class="btn" href="https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${s.lat},${s.lon}" target="_blank" rel="noopener">Street View</a>
     <a class="btn" href="https://www.google.com/maps/search/?api=1&query=${s.lat},${s.lon}" target="_blank" rel="noopener">Google Maps</a>
     ${s.kind==="osm"?`<a class="btn" href="https://www.openstreetmap.org/${s.osmType}/${s.osmId}" target="_blank" rel="noopener">OSM</a>`:""}
   </div>
   <div class="row">
     ${s.kind!=="mine"?`<button id="keep">Save to my pins</button>`:`<button id="del">Delete pin</button>`}
     <button class="pri" id="ask" style="background:var(--lead);border-color:var(--lead);color:#1b1030">AI investigate</button>
   </div>
   <div class="brief" id="brief" aria-live="polite"></div><ul class="srcs" id="srcs"></ul>
   <p class="note">${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}</p>`;
  $("ct").textContent=s.name;$("cn").textContent=s.note||"";
  if($("keep"))$("keep").onclick=()=>{addMine({...s,kind:"mine"});toast("Saved to your pins")};
  if($("del"))$("del").onclick=()=>{mine=mine.filter(x=>x.id!==s.id);save("lpa-mine",mine);sel=null;refresh();$("card").innerHTML=`<p class="note">Pin deleted.</p>`};
  $("ask").onclick=()=>investigate(s);
}

// ---------- my pins ----------
function addMine(p){
  const s={id:"m"+Date.now().toString(36)+Math.random().toString(36).slice(2,5),kind:"mine",name:String(p.name||"My spot").slice(0,90),area:p.area||"",type:p.type||"",status:p.status||"unknown",since:p.since||"",note:p.note||"",lat:+p.lat,lon:+p.lon,source:p.source||"",tags:p.tags};
  mine.push(s);save("lpa-mine",mine);pick(s.id,false);
}
function setAdding(on){adding=on;$("add").setAttribute("aria-pressed",on);map.getCanvas().style.cursor=on?"crosshair":"";if(on){toast(me?"Tap the map to drop a pin — or tap the pin button again to pin where you are":"Tap the map to drop a pin",4500)}}
$("add").onclick=()=>{if(adding&&me){setAdding(false);pinForm(me.lat,me.lon);return}setAdding(!adding)};
map.on("click",e=>{if(!adding)return;setAdding(false);pinForm(e.lngLat.lat,e.lngLat.lng)});
function pinForm(lat,lon){
  sel=null;refresh();tab("p-spot",true);if(mobile())setSheet(2);
  $("card").innerHTML=`<form id="pf"><h2>New pin</h2><p class="note">${lat.toFixed(5)}, ${lon.toFixed(5)}</p>
   <label for="pn">Name</label><input id="pn" required maxlength="80" placeholder="Old paper mill">
   <label for="pt">Type</label><input id="pt" maxlength="40" placeholder="Factory, house, hospital…">
   <label for="ps">Access</label><select id="ps">${Object.keys(ST).map(c=>`<option value="${c}">${ST[c]}</option>`).join("")}</select>
   <label for="pnote">Notes</label><textarea id="pnote" rows="4" maxlength="1000" placeholder="Owner, permission, hazards, best light…"></textarea>
   <div class="row"><button class="pri" type="submit">Save pin</button><button type="button" id="pcancel">Cancel</button></div></form>`;
  $("pcancel").onclick=()=>{$("card").innerHTML=`<p class="note">Tap a pin on the map or pick one from the list.</p>`;setSheet(0)};
  $("pf").addEventListener("submit",e=>{e.preventDefault();addMine({name:$("pn").value.trim(),type:$("pt").value.trim(),status:$("ps").value,note:$("pnote").value.trim(),lat,lon});setSheet(1)});
}
$("export").onclick=async()=>{
  const blob=new Blob([JSON.stringify({version:1,pins:mine},null,2)],{type:"application/json"});
  const file=new File([blob],"lost-places-pins.json",{type:"application/json"});
  try{if(navigator.canShare&&navigator.canShare({files:[file]})){await navigator.share({files:[file],title:"Lost Places pins"});return}}catch(e){if(e.name==="AbortError")return}
  const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=file.name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
};
$("import").onchange=async e=>{
  const f=e.target.files[0];if(!f)return;
  try{const j=JSON.parse(await f.text());const pins=(j.pins||j).filter(p=>isFinite(p.lat)&&isFinite(p.lon));
    const ids=new Set(mine.map(m=>m.id));let n=0;for(const p of pins){if(!ids.has(p.id)){mine.push({...p,kind:"mine",id:p.id||"m"+Math.random().toString(36).slice(2)});n++}}
    save("lpa-mine",mine);refresh();toast(`Imported ${n} pins`)}catch(err){toast("That file isn't a pins export.")}
  e.target.value="";
};

// ---------- AI jobs (Netlify background function + polling) ----------
async function runJob(kind,payload,onTick){
  const id=(crypto.randomUUID?crypto.randomUUID():Date.now().toString(36)+Math.random().toString(36).slice(2,12));
  const r=await fetch("/api/ai-run",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id,kind,payload})});
  if(r.status===429)throw new Error("Slow down a little — too many AI requests in a minute.");
  if(!r.ok&&r.status!==202)throw new Error(`Couldn't start the AI (${r.status}).`);
  const t0=Date.now();
  while(Date.now()-t0<9*60e3){
    await new Promise(res=>setTimeout(res,2500));
    onTick&&onTick(Math.round((Date.now()-t0)/1000));
    let j;try{j=await (await fetch(`/api/ai-result?id=${id}`,{cache:"no-store"})).json()}catch(e){continue}
    if(j.status==="done")return j.result;
    if(j.status==="error")throw new Error(j.message||"The AI hit an error.");
  }
  throw new Error("The AI took too long. Try again.");
}
function sources(list){return(list||[]).filter(s=>/^https:\/\//.test(s.url)).map(s=>`<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title||s.url)}</a></li>`).join("")}

// 1) scan the satellite view
let scanning=false;
async function scan(){
  if(scanning)return;
  if(map.getZoom()<15){toast("Zoom in closer first — a few streets across — so buildings are visible.",4500);return}
  if(style!=="sat"&&style!=="hybrid"){style="hybrid";save("lpa-style",style);$("layer").textContent=STYLES[style][0];map.setStyle(STYLES[style][1])}
  scanning=true;$("scan").disabled=$("scan2").disabled=true;busy(true);if(mobile())setSheet(0);
  const c=map.getCenter(),el=map.getContainer(),w=el.clientWidth,h=el.clientHeight,zoom=map.getZoom();
  const b=map.getBounds();
  const osmIn=[...osm.values()].filter(s=>b.contains([s.lon,s.lat])).slice(0,30).map(s=>{const p=map.project([s.lon,s.lat]);return{name:s.name,type:s.type,x:p.x/w,y:p.y/h}});
  toast("AI is scanning the satellite view… (about a minute)",60000);
  try{
    const r=await runJob("scan",{lat:c.lat,lon:c.lng,zoom,w,h,osm:osmIn},sec=>$("aimsg").textContent=`Scanning… ${sec}s`);
    const base=leads.filter(l=>l.kind==="scan").length;
    const got=(r.findings||[]).filter(f=>f.x>=0&&f.x<=1&&f.y>=0&&f.y<=1).map((f,i)=>{
      const ll=fracToLngLat(r.view,f.x,f.y);const house=/house|farm/.test(f.kind);
      return{id:"s"+Date.now().toString(36)+i,kind:"scan",n:String(base+i+1),name:String(f.label||"Possible derelict building").slice(0,80),type:f.kind[0].toUpperCase()+f.kind.slice(1),
        status:house?"restricted":"unknown",conf:f.confidence,lat:ll.lat,lon:ll.lon,
        note:(f.signs||[]).join("; ")+(house?". Likely private property — may be occupied. Observe from public ground only.":". Unverified — check ownership and access before going.")}});
    leads=[...leads,...got];save("lpa-leads",leads);refresh();renderLeads();
    $("aimsg").textContent=(r.summary?r.summary+" ":"")+(got.length?`${got.length} possible spots marked with numbered pins.`:"");
    toast(got.length?`${got.length} possible abandoned buildings — tap a numbered pin`:"Nothing in this view looks abandoned",5000);
  }catch(e){toast(e.message,6000);$("aimsg").textContent=e.message}
  finally{scanning=false;$("scan").disabled=$("scan2").disabled=false;busy(false)}
}
$("scan").onclick=scan;$("scan2").onclick=scan;

// 2) research an area with web search
$("where").onchange=()=>{$("area").hidden=$("where").value!=="text"};
let scouting=false;
$("scout").onclick=async()=>{
  if(scouting)return;
  let lat,lon,area="";
  const w=$("where").value;
  if(w==="gps"){if(!me){toast("Getting your location first…");geo.trigger();return}lat=me.lat;lon=me.lon}
  else if(w==="view"){const c=map.getCenter();lat=c.lat;lon=c.lng}
  else{area=$("area").value.trim();if(!area){$("area").focus();return}
    try{const j=await (await fetch(`https://api.mapbox.com/search/geocode/v6/forward?q=${encodeURIComponent(area)}&limit=1&access_token=${TOKEN}`)).json();
      const f=j.features&&j.features[0];if(!f){toast("Couldn't find that place.");return}[lon,lat]=f.geometry.coordinates;area=f.properties.full_address||f.properties.name||area}catch(e){toast("Couldn't look that place up.");return}}
  const radiusKm=+$("radius").value;
  const near=[...osm.values()].map(s=>({s,d:km({lat,lon},s)})).filter(x=>x.d<=radiusKm).sort((a,b)=>a.d-b.d).slice(0,40).map(({s})=>({name:s.name,type:s.type,lat:s.lat,lon:s.lon}));
  scouting=true;$("scout").disabled=true;busy(true);$("aimsg").textContent="Researching… this takes one to three minutes.";
  try{
    const r=await runJob("scout",{area,lat,lon,radiusKm,interest:$("vibe").value,known:all().filter(s=>s.kind!=="osm").map(s=>s.name).slice(0,80),osm:near},
      sec=>$("aimsg").textContent=`Researching news, records and history sites… ${sec}s`);
    const got=(r.spots||[]).filter(s=>isFinite(+s.lat)&&isFinite(+s.lon)&&Math.abs(s.lat)<=85&&Math.abs(s.lon)<=180).map((s,i)=>({
      id:"l"+Date.now().toString(36)+i,kind:"lead",name:String(s.name||"Unnamed").slice(0,90),area:String(s.area||"").slice(0,80),lat:+s.lat,lon:+s.lon,
      type:String(s.type||"").slice(0,50),status:ST[s.status]?s.status:"unknown",since:String(s.since||"").slice(0,20),note:String(s.why||"").slice(0,700),source:String(s.source||"").slice(0,400)}));
    leads=[...leads,...got];save("lpa-leads",leads);refresh();renderLeads(r.sources);
    $("aimsg").textContent=got.length?`${got.length} places found. Each has a source — check it before going.`:"Nothing solid turned up. Try a bigger radius.";
    if(got.length){const b=new mapboxgl.LngLatBounds();got.forEach(s=>b.extend([s.lon,s.lat]));b.extend([lon,lat]);map.fitBounds(b,{padding:padding(),maxZoom:13})}
  }catch(e){$("aimsg").textContent=e.message}
  finally{scouting=false;$("scout").disabled=false;busy(false)}
};
function renderLeads(srcs){
  const ls=[...leads].reverse();
  $("leads").innerHTML=ls.map(l=>`<div class="lead"><b>${l.n?esc(l.n)+". ":""}${esc(l.name)}</b><div class="meta"><span class="tag s" style="background:${SC[l.status]||SC.unknown}">${esc(ST[l.status]||"Unverified")}</span>${l.type?`<span class="tag">${esc(l.type)}</span>`:""}${l.conf?`<span class="tag">${esc(l.conf)} confidence</span>`:""}<span class="tag">${fmtKm(km(ref(),l))}</span></div><p>${esc(l.note)}</p><div class="row" style="margin:6px 0 0"><button data-go="${esc(l.id)}">Show</button><button class="pri" data-keep="${esc(l.id)}">Save</button></div></div>`).join("")
    +(srcs&&srcs.length?`<details><summary>Sources the AI read (${srcs.length})</summary><ul class="srcs">${sources(srcs)}</ul></details>`:"");
}
$("leads").addEventListener("click",e=>{
  const go=e.target.closest("[data-go]"),kp=e.target.closest("[data-keep]");
  if(go)pick(go.dataset.go,true);
  if(kp){const l=leads.find(x=>x.id===kp.dataset.keep);if(l){leads=leads.filter(x=>x.id!==l.id);save("lpa-leads",leads);addMine({...l});renderLeads();toast("Saved to your pins")}}
});
$("clearleads").onclick=()=>{leads=[];save("lpa-leads",leads);refresh();renderLeads();$("aimsg").textContent=""};

// 3) investigate one spot
async function investigate(s){
  const out=$("brief"),src=$("srcs");out.textContent="Investigating… searching the web and checking the satellite photo.";src.innerHTML="";busy(true);$("ask").disabled=true;
  try{
    const r=await runJob("investigate",{spot:{name:s.name,lat:s.lat,lon:s.lon,area:s.area,type:s.type,note:s.note,tags:s.tags}},sec=>{if(sel===s.id)out.textContent=`Investigating… ${sec}s`});
    if(sel!==s.id)return;out.textContent=r.text||"No briefing came back.";src.innerHTML=sources(r.sources);
    s.brief=r.text;if(s.kind==="mine")save("lpa-mine",mine);
  }catch(e){if(sel===s.id)out.textContent=e.message}
  finally{busy(false);if($("ask"))$("ask").disabled=false}
}

// ---------- boot ----------
addEventListener("resize",()=>setSheet(snapI));
renderList();renderLeads();statusLine();
if(me)$("gps").classList.remove("on");
if("serviceWorker" in navigator){}// no offline cache on purpose: map tiles need a connection
}
