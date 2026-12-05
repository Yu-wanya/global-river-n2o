"use strict";
const el = id => document.getElementById(id);
const map = el("map"), ctx = map.getContext("2d"), slider = el("year"), kind = el("kind");
const W = map.width, H = map.height, N = 720 * 354, rad = Math.PI / 180;
const annual = {
  colors:[[59,116,169],[248,235,189],[238,193,124],[223,142,68],[177,81,39],[121,47,24]],
  labels:["< 0","(0, 10)","[10, 100)","[100, 1,000)","[1,000, 10,000)","≥ 10,000"]
};
const difference = {
  colors:[[38,78,133],[86,137,184],[182,211,231],[247,196,152],[216,130,78],[161,66,37]],
  labels:["≤ −1,000","(−1,000, −100]","(−100, 0)","(0, 100)","[100, 1,000)","≥ 1,000"]
};
const zeroColor=[243,248,248], missingColor=[197,210,214];
function legend(palette){
el("legend").replaceChildren(...palette.labels.concat(["零值","缺失"]).map((label,i)=>{
  const span=document.createElement("span"), swatch=document.createElement("i");
  swatch.style.background=i===6?"transparent":`rgb(${i<6?palette.colors[i]:missingColor})`;
  span.append(swatch, label); return span;
}));
}
legend(annual);
let zoom=1, dx=0, dy=0, grids, shownYear, pending=0, playing=false, series, drag;
let baselineGrid, queryBaselineGrid, queryBaselineYear, shownBaseline, selected=-1;
const cache = new Map();
const A1=1.340264,A2=-.081106,A3=.000893,A4=.003796,M=Math.sqrt(3)/2;
const theta=lat=>Math.asin(M*Math.sin(lat*rad));
const py=t=>t*(A1+A2*t*t+t**6*(A3+A4*t*t));
const derivative=t=>A1+3*A2*t*t+t**6*(7*A3+9*A4*t*t);
const slope=t=>Math.cos(t)*rad/(M*derivative(t));
const maxY=py(theta(90)), mapScale=Math.min((W-24)/(360*slope(0)),(H-20)/(2*maxY));
let coastPath,landPath,lakePath,riverPath;
const overlay=document.createElement("canvas");
overlay.width=W;overlay.height=H;
const overlayContext=overlay.getContext("2d");
function makeCoastPath(features){
  const path=new Path2D();
  for(const {geometry} of features){
    const polygon=geometry.type==="Polygon"||geometry.type==="MultiPolygon";
    const lines=geometry.type==="LineString"?[geometry.coordinates]:
      geometry.type==="MultiPolygon"?geometry.coordinates.flat():
      ["MultiLineString","Polygon"].includes(geometry.type)?geometry.coordinates:[];
    for(const line of lines){
      let previous;
      for(const [lon,lat] of line){
        const t=theta(lat),x=mapScale*slope(t)*lon,y=-mapScale*py(t);
        if(previous===undefined||Math.abs(lon-previous)>180)path.moveTo(x,y);
        else path.lineTo(x,y);
        previous=lon;
      }
      if(polygon)path.closePath();
    }
  }
  return path;
}
function row(y){
  const target=(H/2+dy-y)/(zoom*mapScale);
  if(Math.abs(target)>maxY)return null;
  let t=target/A1;
  for(let j=0;j<6;j++)t-=(py(t)-target)/derivative(t);
  return [Math.asin(Math.max(-1,Math.min(1,Math.sin(t)/M)))/rad,zoom*mapScale*slope(t)];
}
function project(lon,lat){
  const t=theta(lat);
  return [W/2+dx+zoom*mapScale*slope(t)*lon,H/2+dy-zoom*mapScale*py(t)];
}
function inverse(x,y) {
  const r=row(y);
  if(!r)return null;
  const [lat,scale]=r,lon=(x-W/2-dx)/scale;
  return Math.abs(lon)<=180 ? [lon,lat] : null;
}
function index(lon,lat){
  if(lat>88.5 || lat<=-88.5) return -1;
  return Math.floor((88.5-lat)*2)*720+Math.min(719,Math.floor((lon+180)*2));
}
function value(i,grid=grids){
  if(i<0 || !grid) return NaN;
  const a=grid[i], b=grid[N+i];
  return (kind.value==="head"?a:kind.value==="high"?b:a+b)/1000;
}
function updateQuery(){
  if(selected<0){el("query").textContent="点击格网锁定位置，切换年份可查看同一位置的变化。";return;}
  const display=v=>Number.isFinite(v)?v.toLocaleString("zh-CN",{maximumSignificantDigits:7}):"缺失";
  const current=value(selected), previous=value(selected,queryBaselineGrid);
  const lon=(-179.75+(selected%720)*.5).toFixed(2), lat=(88.25-Math.floor(selected/720)*.5).toFixed(2);
  const comparison=queryBaselineGrid?` · ${queryBaselineYear} 年 ${display(previous)} · 差值 ${display(current-previous)}`:"";
  el("query").textContent=`格心 ${lon}°, ${lat}° · ${shownYear} 年 ${display(current)}${comparison} kg N₂O-N/年/格`;
}
function displayColor(i){
  const current=value(i), v=baselineGrid?current-value(i,baselineGrid):current;
  return !Number.isFinite(v)?missingColor:v===0?zeroColor:baselineGrid
    ? difference.colors[v<=-1000?0:v<=-100?1:v<0?2:v<100?3:v<1000?4:5]
    : annual.colors[v<0?0:v<10?1:v<100?2:v<1000?3:v<10000?4:5];
}
function blendNeighbors(lon,lat,center){
  const gx=(lon+180)*2-.5,gy=(88.5-lat)*2-.5;
  const x=Math.floor(gx),y=Math.floor(gy),u=gx-x,v=gy-y;
  if(x<0||x>=719||y<0||y>=353)return center;
  const top=y*720+x;
  const a=displayColor(top),b=displayColor(top+1),c=displayColor(top+720),d=displayColor(top+721);
  if([a,b,c,d].some(color=>color===zeroColor||color===missingColor))return center;
  return center.map((_,k)=>(1-v)*((1-u)*a[k]+u*b[k])+v*((1-u)*c[k]+u*d[k]));
}
function draw(){
  const frame=ctx.createImageData(W,H);
  const soften=el("renderStyle").value==="soft"&&zoom>1;
  const alpha=Math.round(255*(1-Number(el("opacity").value)/100));
  for(let y=0;y<H;y++){
    const r=row(y+.5);
    if(!r)continue;
    const [lat,scale]=r;
    for(let x=0;x<W;x++){
      const lon=(x+.5-W/2-dx)/scale;
      if(Math.abs(lon)>180) continue;
      const original=displayColor(index(lon,lat));
      const c=soften&&original!==missingColor&&original!==zeroColor?blendNeighbors(lon,lat,original):original;
      const p=(y*W+x)*4;
      frame.data[p]=c[0]; frame.data[p+1]=c[1]; frame.data[p+2]=c[2]; frame.data[p+3]=original===zeroColor?0:alpha;
    }
  }
  ctx.clearRect(0,0,W,H);
  if(el("coast").checked){
    ctx.save();ctx.translate(W/2+dx,H/2+dy);ctx.scale(zoom,zoom);
    if(landPath){ctx.fillStyle="#f7f3e6";ctx.fill(landPath,"evenodd");}
    if(lakePath){ctx.fillStyle="#b8dce8";ctx.fill(lakePath,"evenodd");}
    ctx.restore();
  }
  overlayContext.putImageData(frame,0,0);
  ctx.drawImage(overlay,0,0);
  if(el("graticule").checked){
  ctx.strokeStyle="#365a6926"; ctx.lineWidth=1;
  for(let lon=-180;lon<=180;lon+=30){
    ctx.beginPath();
    for(let lat=-90;lat<=90;lat++){
      const [x,y]=project(lon,lat);
      if(lat===-90)ctx.moveTo(x,y);else ctx.lineTo(x,y);
    }
    ctx.stroke();
  }
  for(let lat=-60;lat<=60;lat+=30){
    const [left,y]=project(-180,lat),[right]=project(180,lat);
    ctx.beginPath();ctx.moveTo(left,y);ctx.lineTo(right,y);ctx.stroke();
  }
  }
  if(coastPath&&el("coast").checked){
    ctx.save();
    ctx.translate(W/2+dx,H/2+dy);ctx.scale(zoom,zoom);
    ctx.strokeStyle="#314c57";ctx.lineWidth=.8/zoom;ctx.lineJoin="round";
    ctx.stroke(coastPath);ctx.restore();
  }
  if(riverPath&&el("coast").checked&&zoom>=2){
    ctx.save();ctx.translate(W/2+dx,H/2+dy);ctx.scale(zoom,zoom);
    ctx.strokeStyle="#26718d";ctx.lineWidth=1.15/zoom;ctx.stroke(riverPath);ctx.restore();
  }
  if(selected>=0){
    const lat=88.25-Math.floor(selected/720)*.5,lon=-179.75+(selected%720)*.5;
    const [x,y]=project(lon,lat);
    ctx.beginPath();ctx.arc(x,y,7,0,2*Math.PI);ctx.strokeStyle="#fff";ctx.lineWidth=4;ctx.stroke();
    ctx.strokeStyle="#173633";ctx.lineWidth=2;ctx.stroke();
  }
}
async function load(year){
  if(cache.has(year))return cache.get(year);
  const res=await fetch(`data/${year}.bin.gz`);
  if(!res.ok)throw Error("年度数据无法读取");
  const buffer=await new Response(res.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  if(buffer.byteLength!==N*8)throw Error("年度格网尺寸错误");
  const grid=new Float32Array(buffer);
  if(cache.size>=6)cache.delete(cache.keys().next().value);
  cache.set(year,grid);return grid;
}
function chart(){
  if(!series)return;
  const key=kind.value, max=Math.max(...series.map(d=>d[key]))*1.07;
  const x=i=>40+250*i/116, y=v=>99-85*v/max, i=shownYear-1900;
  el("trend").innerHTML=`<path d="M40 12V99H290" fill="none" stroke="#abc1b8"/>${[0,.5,1].map(t=>`<text x="0" y="${y(t*max)+4}" font-size="11">${(t*max).toFixed(2)}</text>`).join("")}<polyline points="${series.map((d,j)=>x(j)+","+y(d[key])).join(" ")}" fill="none" stroke="#217765" stroke-width="2"/><circle cx="${x(i)}" cy="${y(series[i][key])}" r="4" fill="#ab5426"/><text x="40" y="117" font-size="12">1900</text><text x="259" y="117" font-size="12">2016</text>`;
  el("total").textContent=`${shownYear} 年 · ${series[i][key].toFixed(5)} Tg N₂O-N/年`;
  const base=shownBaseline===null?null:series[shownBaseline-1900][key];
  el("delta").textContent=base===null?"切换到变化地图，查看相对基准年的增减。":
    `全球净变化 ${(series[i][key]-base).toFixed(5)} Tg N₂O-N/年`;
}
async function update(){
  const id=++pending, year=Number(slider.value);
  try{
    const referenceYear=Number(el("baseline").value);
    const base=el("mode").value==="difference"?referenceYear:null;
    const grid=await load(year);
    const reference=referenceYear===year?grid:await load(referenceYear);
    if(id!==pending)return;
    grids=grid;queryBaselineGrid=reference;queryBaselineYear=referenceYear;
    baselineGrid=base===null?null:reference;shownBaseline=base;shownYear=year;
    el("mapTitle").textContent=base===null?"年度净通量":"净通量变化";
    el("legendNote").textContent=base===null?"kg N₂O-N/年/格 · 正值排放，负值吸收":
      "kg N₂O-N/年/格 · 当年减基准年；正值为净通量上升，负值为下降";
    el("yearLabel").textContent=base===null?year:`${year} 年相对 ${base} 年`;
    legend(base===null?annual:difference);updateQuery();
    document.querySelectorAll("[data-year]").forEach(b=>b.setAttribute("aria-pressed",Number(b.dataset.year)===year));
    updateScenes();
    draw();chart();
  }catch(e){if(id===pending){playing=false;el("play").textContent="播放";el("query").textContent=e.message;}}
}
slider.oninput=update;
el("mode").onchange=el("baseline").onchange=update;
kind.onchange=()=>{if(grids){draw();chart();updateQuery();updateScenes();}};
function choose(y){slider.value=y;return update();}
document.querySelectorAll("[data-year]").forEach(b=>b.onclick=()=>choose(b.dataset.year));
const scenes={recent:["total","annual"],century:["total","difference"],streams:["head","annual"],large:["high","annual"]};
function updateScenes(){
  document.querySelectorAll("[data-scene]").forEach(b=>{
    const [category,mode]=scenes[b.dataset.scene];
    b.setAttribute("aria-pressed",shownYear===2016&&kind.value===category&&
      (mode==="annual"?shownBaseline===null:shownBaseline===1900));
  });
}
document.querySelectorAll("[data-scene]").forEach(b=>b.onclick=()=>{
  const [category,mode]=scenes[b.dataset.scene];
  kind.value=category;el("mode").value=mode;el("baseline").value="1900";choose(2016);
});
el("trend").onclick=e=>{
  const p=el("trend").createSVGPoint();p.x=e.clientX;p.y=e.clientY;
  const x=p.matrixTransform(el("trend").getScreenCTM().inverse()).x;
  choose(1900+Math.min(116,Math.max(0,Math.round((x-40)*116/250))));
};
let playRun=0;
el("play").onclick=async()=>{
  playing=!playing;const run=++playRun;el("play").textContent=playing?"暂停":"播放";
  while(playing && run===playRun){
    await choose(+slider.value===2016?1900:+slider.value+1);
    await new Promise(resolve=>setTimeout(resolve,420));
  }
};
function scale(f){const next=Math.max(1,Math.min(12,zoom*f));dx*=next/zoom;dy*=next/zoom;zoom=next;draw();}
document.querySelectorAll("[data-zoom]").forEach(b=>b.onclick=()=>scale(+b.dataset.zoom));
el("reset").onclick=()=>{zoom=1;dx=dy=0;el("region").value="world";draw();};
el("graticule").onchange=draw;
el("renderStyle").onchange=()=>{
  el("renderNote").textContent=el("renderStyle").value==="soft"
    ?"柔化只混合邻格颜色。精确分级请切换原始格网。":"显示 0.5° 格网的原始分级；查询始终读取原值。";
  draw();
};
el("coast").onchange=draw;
el("opacity").oninput=()=>{
  el("opacityValue").textContent=el("opacity").value+"%";draw();
};
el("region").onchange=()=>{
  if(el("region").value==="world"){el("reset").click();return;}
  const centers={amazon:[-62,-7],congo:[23,-2],eastasia:[110,34],ganges:[89,25]};
  zoom=4;dx=dy=0;
  const [x,y]=project(...centers[el("region").value]);
  dx=W/2-x;dy=H/2-y;draw();
};
map.addEventListener("wheel",e=>{e.preventDefault();scale(e.deltaY<0?1.15:1/1.15);},{passive:false});
function point(e){const b=map.getBoundingClientRect();return [(e.clientX-b.left)*W/b.width,(e.clientY-b.top)*H/b.height];}
map.onpointerdown=e=>{if(!e.isPrimary||e.button!==0)return;drag={start:point(e),dx,dy,moved:false};map.setPointerCapture(e.pointerId);};
map.onpointermove=e=>{
  if(!drag||!e.isPrimary)return;
  const [x,y]=point(e), mx=x-drag.start[0],my=y-drag.start[1];
  if(Math.hypot(mx,my)>5)drag.moved=true;
  if(drag.moved){dx=drag.dx+mx;dy=drag.dy+my;draw();}
};
map.onpointercancel=()=>{drag=null;};
map.onpointerup=e=>{
  if(!drag||!e.isPrimary)return;
  if(!drag.moved){
    const pos=inverse(...point(e));
    selected=pos?index(...pos):-1;
    draw();updateQuery();
  }
  drag=null;
};
fetch("data/series.json").then(r=>{if(!r.ok)throw Error("趋势数据无法读取");return r.json();})
  .then(s=>{series=s;return update();}).catch(e=>{el("query").textContent=e.message;});
Promise.allSettled(["coastline","land","lakes","rivers_lake_centerlines"].map(async name=>{
  const r=await fetch(`data/${name}.geojson`);
  if(!r.ok)throw Error(name);
  return makeCoastPath((await r.json()).features);
})).then(results=>{
  [coastPath,landPath,lakePath,riverPath]=results.map(r=>r.status==="fulfilled"?r.value:null);
  el("coastStatus").textContent=results.every(r=>r.status==="fulfilled")
    ?"地理参照：Natural Earth 1:50m":"部分地理参照未加载";
  if(grids)draw();
});
