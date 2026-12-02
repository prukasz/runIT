"""Firmware call tree browser: graphify-out/callgraph.html from graphify-out/graph.json.

Keeps the firmware's own C (runit-esp/components/, runit-esp/main/): functions, the calls between them and the
types they use. The page lists layer > component > file > symbol; a symbol shows its callers and callees as trees
that open level by level, the types it uses (or, for a type, the functions that use it), and a link that opens the
line in VS Code. A component shows the components it calls and the ones that call it.

Run from _SOFTWARE after the graph is built (tools/graphify_pp.py runs it at its end):
    python tools/gen_callgraph_html.py
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'graphify-out'
PREFIXES = ('runit-esp/components/', 'runit-esp/main/')


def component_of(path, comps):
    """Layer and component of a firmware file: the nearest folder above it with a CMakeLists.txt."""
    parts = path.split('/')
    if parts[1] == 'main':
        return 'main', 'main'
    for end in range(len(parts) - 1, 2, -1):
        if '/'.join(parts[:end]) in comps:
            return parts[2], parts[end - 1]
    return parts[2], parts[2]


def main():
    graph = json.loads((OUT / 'graph.json').read_text(encoding='utf-8'))
    comps = {p.parent.relative_to(ROOT).as_posix() for p in (ROOT / 'runit-esp/components').rglob('CMakeLists.txt')}
    nodes = {}
    for n in graph['nodes']:
        src = str(n.get('source_file') or '')
        if n.get('file_type') != 'code' or not src.startswith(PREFIXES):
            continue
        layer, comp = component_of(src, comps)
        line = str(n.get('source_location') or '').lstrip('L')
        nodes[n['id']] = {'n': n['label'], 'f': src, 'l': int(line) if line.isdigit() else 0,
                          'k': 'f' if n['label'].endswith('()') else 't', 'y': layer, 'c': comp}
    calls, refs = set(), set()
    for e in graph['links']:
        s, t = e['source'], e['target']
        if s == t or s not in nodes or t not in nodes:
            continue
        if e['relation'] in ('calls', 'indirect_call') and nodes[t]['k'] == 'f':
            calls.add((s, t))
        elif e['relation'] == 'references' and nodes[t]['k'] == 't':
            refs.add((s, t))
    used = {x for pair in calls | refs for x in pair}
    keep = sorted((i for i in nodes if nodes[i]['k'] == 'f' or i in used),
                  key=lambda i: (nodes[i]['f'], nodes[i]['l'], nodes[i]['n']))
    index = {i: k for k, i in enumerate(keep)}
    data = {'root': ROOT.as_posix(), 'nodes': [nodes[i] for i in keep],
            'calls': [[index[s], index[t]] for s, t in sorted(calls)],
            'refs': [[index[s], index[t]] for s, t in sorted(refs)]}
    page = TEMPLATE.replace('/*DATA*/null', json.dumps(data, separators=(',', ':')))
    (OUT / 'callgraph.html').write_text(page, encoding='utf-8')
    print(f'callgraph.html: {len(keep)} symbols, {len(calls)} calls, {len(refs)} type uses')


TEMPLATE = r'''<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>runit-esp call tree</title>
<style>
:root{--bg:#fff;--fg:#1d1d1f;--mute:#6e6e73;--line:#e3e3e8;--hi:#eef3ff;--acc:#2456c7;--fn:#1d1d1f;--ty:#8a3ea8;
--core:#3b7d3b;--sys:#2456c7;--devices:#b5651d;--vm:#a52a5a;--providers:#5d6d7e;--app:#444;--main:#444}
@media (prefers-color-scheme:dark){:root{--bg:#1c1c1e;--fg:#ececf0;--mute:#9a9aa2;--line:#333338;--hi:#26304a;
--acc:#8fb0ff;--ty:#d39be8;--core:#7cc47c;--sys:#8fb0ff;--devices:#e7a565;--vm:#e68bb0;--providers:#a9b6c4;
--app:#bbb;--main:#bbb}}
*{box-sizing:border-box}body{margin:0;font:14px/1.45 system-ui,sans-serif;background:var(--bg);color:var(--fg);
display:grid;grid-template-columns:340px 1fr;height:100vh}
aside{border-right:1px solid var(--line);display:flex;flex-direction:column;min-height:0}
#q{margin:10px;padding:7px 9px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg);font:inherit}
#side{overflow:auto;padding:0 6px 20px;flex:1}
main{overflow:auto;padding:18px 26px}
details>summary{cursor:pointer;list-style:none;padding:2px 4px;border-radius:4px;white-space:nowrap}
details>summary::before{content:'▸';display:inline-block;width:14px;color:var(--mute)}
details[open]>summary::before{content:'▾'}
details details{margin-left:12px}
.sym{display:block;padding:1px 4px 1px 30px;border-radius:4px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sym:hover,summary:hover{background:var(--hi)}.sym.sel{background:var(--hi);font-weight:600}
.t{color:var(--ty)}.cnt{color:var(--mute);font-size:12px;margin-left:4px}
.layer{font-weight:600}.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px}
h1{font-size:22px;margin:0 0 2px}h2{font-size:15px;margin:22px 0 6px;color:var(--mute);font-weight:600}
.where{color:var(--mute)}a{color:var(--acc);text-decoration:none}a:hover{text-decoration:underline}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:28px}@media(max-width:1000px){.cols{grid-template-columns:1fr}}
ul.tree{list-style:none;margin:0;padding-left:16px}ul.tree.top{padding-left:0}
ul.tree li{margin:1px 0;white-space:nowrap}
.tog{display:inline-block;width:16px;color:var(--mute);cursor:pointer;user-select:none}
.node{cursor:pointer;padding:0 3px;border-radius:3px}.node:hover{background:var(--hi)}
.comp{font-size:12px;color:var(--mute);margin-left:6px}.cyc{color:var(--mute);margin-left:4px}
.chips{display:flex;flex-wrap:wrap;gap:6px}.chip{border:1px solid var(--line);border-radius:12px;padding:1px 9px;cursor:pointer}
.chip:hover{background:var(--hi)}.empty{color:var(--mute)}
label.opt{color:var(--mute);font-size:13px;margin-left:10px}
table{border-collapse:collapse}td{padding:2px 14px 2px 0}td.num{text-align:right;color:var(--mute)}
</style></head><body>
<aside><input id="q" placeholder="Search a function or type…" autocomplete="off"><div id="side"></div></aside>
<main id="main"></main>
<script>
const D=/*DATA*/null;
const N=D.nodes,callees=N.map(()=>[]),callers=N.map(()=>[]),uses=N.map(()=>[]),usedBy=N.map(()=>[]);
for(const[s,t]of D.calls){callees[s].push(t);callers[t].push(s)}
for(const[s,t]of D.refs){uses[s].push(t);usedBy[t].push(s)}
const byName=(a,b)=>N[a].n.localeCompare(N[b].n);[callees,callers,uses,usedBy].forEach(l=>l.forEach(x=>x.sort(byName)));
const LAYERS=['core','sys','devices','providers','vm','app','main'];
const el=(t,a={},...k)=>{const e=document.createElement(t);for(const[x,v]of Object.entries(a)){if(x==='on')for(const[ev,f]of Object.entries(v))e.addEventListener(ev,f);else if(x in e&&x!=='style')e[x]=v;else e.setAttribute(x,v)}e.append(...k.filter(x=>x!=null));return e};
const color=l=>`var(--${LAYERS.includes(l)?l:'app'})`;
const vs=(f,l)=>`vscode://file/${D.root}/${f}${l?':'+l:''}`;
const short=f=>f.replace(/^runit-esp\/(components\/)?/,'');
let sel=null,sameComp=true;

function side(filter){
  const box=document.getElementById('side');box.replaceChildren();
  const q=filter.trim().toLowerCase(),tree={};
  N.forEach((x,i)=>{if(q&&!x.n.toLowerCase().includes(q))return;
    ((tree[x.y]??={})[x.c]??={})[x.f]??=[];tree[x.y][x.c][x.f].push(i)});
  for(const y of LAYERS.filter(y=>tree[y]).concat(Object.keys(tree).filter(y=>!LAYERS.includes(y)))){
    const ld=el('details',{open:!!q},el('summary',{className:'layer'},el('span',{className:'dot',style:`background:${color(y)}`}),y));
    for(const c of Object.keys(tree[y]).sort()){
      const files=tree[y][c],n=Object.values(files).reduce((a,b)=>a+b.length,0);
      const cs=el('summary',{},c,el('span',{className:'cnt'},n),' ',el('a',{href:'#',title:'component links',on:{click:e=>{e.preventDefault();showComp(c)}}},'⇄'));
      const cd=el('details',{open:!!q},cs);
      for(const f of Object.keys(files).sort()){
        const fd=el('details',{open:!!q||Object.keys(files).length===1},el('summary',{},f.split('/').pop(),el('span',{className:'cnt'},files[f].length)));
        for(const i of files[f])fd.append(el('span',{className:'sym'+(N[i].k==='t'?' t':'')+(i===sel?' sel':''),title:N[i].n,on:{click:()=>show(i)}},N[i].n));
        cd.append(fd)}
      ld.append(cd)}
    box.append(ld)}
}

function nodeLabel(i,cur){
  const x=N[i];return el('span',{},el('span',{className:'node'+(x.k==='t'?' t':''),on:{click:()=>show(i)}},x.n),
    x.c!==cur?el('span',{className:'comp',style:`color:${color(x.y)}`},x.c):null)}

function tree(root,next){
  const mk=(i,path)=>{
    const kids=next(i).filter(k=>sameComp||N[k].c!==N[root].c||k===root);
    const cyc=path.has(i),li=el('li');
    const tog=el('span',{className:'tog'},kids.length&&!cyc?'▸':'');
    li.append(...[tog,nodeLabel(i,N[root].c),kids.length?el('span',{className:'cnt'},kids.length):null,cyc?el('span',{className:'cyc',title:'already on this path'},'↻'):null].filter(Boolean));
    if(kids.length&&!cyc){let ul=null;tog.onclick=()=>{if(ul){ul.remove();ul=null;tog.textContent='▸';return}
      const p=new Set(path).add(i);ul=el('ul',{className:'tree'},...kids.map(k=>mk(k,p)));li.append(ul);tog.textContent='▾'}}
    return li};
  const kids=next(root).filter(k=>sameComp||N[k].c!==N[root].c);
  if(!kids.length)return el('div',{className:'empty'},'none');
  return el('ul',{className:'tree top'},...kids.map(k=>mk(k,new Set([root]))))
}

function show(i){
  sel=i;const x=N[i],m=document.getElementById('main');
  history.replaceState(null,'','#'+encodeURIComponent(x.n));
  document.querySelectorAll('.sym.sel').forEach(e=>e.classList.remove('sel'));
  const opt=el('label',{className:'opt'},el('input',{type:'checkbox',checked:sameComp,on:{change:e=>{sameComp=e.target.checked;show(i)}}}),' calls inside ',x.c);
  m.replaceChildren(el('h1',{className:x.k==='t'?'t':''},x.n),
    el('div',{className:'where'},el('span',{style:`color:${color(x.y)}`},x.y+' / '+x.c),' · ',
      el('a',{href:vs(x.f,x.l)},short(x.f)+(x.l?':'+x.l:'')),opt));
  if(x.k==='f'){
    m.append(el('div',{className:'cols'},
      el('div',{},el('h2',{},`Called by (${callers[i].length})`),tree(i,j=>callers[j])),
      el('div',{},el('h2',{},`Calls (${callees[i].length})`),tree(i,j=>callees[j]))),
      el('h2',{},`Types used (${uses[i].length})`),chips(uses[i]))
  }else m.append(el('h2',{},`Used by (${usedBy[i].length})`),chips(usedBy[i]));
}
const chips=l=>l.length?el('div',{className:'chips'},...l.map(j=>el('span',{className:'chip'+(N[j].k==='t'?' t':''),title:short(N[j].f),on:{click:()=>show(j)}},N[j].n))):el('div',{className:'empty'},'none');

function showComp(c){
  const out={},inn={};let y='';
  for(const[s,t]of D.calls){const a=N[s].c,b=N[t].c;if(a===b)continue;
    if(a===c){out[b]=(out[b]||0)+1;y=N[s].y}if(b===c){inn[a]=(inn[a]||0)+1;y=N[t].y}}
  const lay=Object.fromEntries(N.map(x=>[x.c,x.y]));
  const rows=o=>Object.keys(o).length?el('table',{},...Object.entries(o).sort((a,b)=>b[1]-a[1]).map(([k,v])=>
    el('tr',{},el('td',{className:'num'},v),el('td',{},el('span',{style:`color:${color(lay[k])}`},lay[k]+' / '),k)))):el('div',{className:'empty'},'none');
  history.replaceState(null,'','#comp:'+encodeURIComponent(c));
  document.getElementById('main').replaceChildren(el('h1',{},c),el('div',{className:'where'},(y||lay[c])+' · calls across components'),
    el('div',{className:'cols'},el('div',{},el('h2',{},'Calls into'),rows(out)),el('div',{},el('h2',{},'Called from'),rows(inn))));
}

let t;document.getElementById('q').addEventListener('input',e=>{clearTimeout(t);t=setTimeout(()=>side(e.target.value),120)});
side('');
const h=decodeURIComponent(location.hash.slice(1));
if(h.startsWith('comp:'))showComp(h.slice(5));
else{const i=N.findIndex(x=>x.n===h);if(i>=0)show(i);else document.getElementById('main').append(
  el('h1',{},'runit-esp call tree'),el('p',{className:'where'},`${N.length} symbols · ${D.calls.length} calls · ${D.refs.length} type uses. Pick a function on the left or search; ⇄ beside a component shows its links to other components.`))}
</script></body></html>
'''

if __name__ == '__main__':
    main()
