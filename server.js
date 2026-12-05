const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'community.json');
const PORT = Number(process.env.PORT || 3000);
fs.mkdirSync(DATA_DIR, { recursive: true });

const initial = {
  channels: ['general', 'introductions', 'show-and-tell', 'help-desk'],
  threads: [
    { id: 't1', title: 'What are you building this week?', body: 'A little space to share what’s on your workbench — tiny experiments and big launches both welcome. What are you working on?', author: 'Maya Chen', avatar: 'MC', color: 'lilac', tag: 'Weekly prompt', channel: 'general', votes: 28, comments: 12, time: Date.now() - 1000 * 60 * 24, pinned: true, status: 'open' },
    { id: 't2', title: 'I finally shipped my first open-source contribution 🎉', body: 'It was a small docs fix, but pressing that merge button felt huge. Thanks to everyone who helped me get unstuck!', author: 'Alex Rivera', avatar: 'AR', color: 'peach', tag: 'Milestone', channel: 'show-and-tell', votes: 19, comments: 8, time: Date.now() - 1000 * 60 * 60 * 2, pinned: false, status: 'open' },
    { id: 't3', title: 'Any good resources for learning CSS grid?', body: 'I understand the basics but I’m still getting tripped up by nested layouts. What helped it click for you?', author: 'Sam Okafor', avatar: 'SO', color: 'mint', tag: 'Question', channel: 'help-desk', votes: 12, comments: 15, time: Date.now() - 1000 * 60 * 60 * 5, pinned: false, status: 'open' },
    { id: 't4', title: 'New here — excited to be part of the room!', body: 'I’m a student exploring product design and front-end development. Looking forward to learning with everyone.', author: 'Jamie Park', avatar: 'JP', color: 'blue', tag: 'Introduction', channel: 'introductions', votes: 9, comments: 6, time: Date.now() - 1000 * 60 * 60 * 8, pinned: false, status: 'open' }
  ],
  messages: {
    general: [
      { id: 'm1', user: 'Priya Shah', avatar: 'PS', color: 'peach', text: 'morning everyone ☀️ what’s on your playlist today?', time: Date.now() - 1000 * 60 * 32 },
      { id: 'm2', user: 'Maya Chen', avatar: 'MC', color: 'lilac', text: 'lo-fi beats and a very large cup of coffee ☕', time: Date.now() - 1000 * 60 * 28 },
      { id: 'm3', user: 'Jordan Lee', avatar: 'JL', color: 'mint', text: 'just shared my little weekend project in show & tell!', time: Date.now() - 1000 * 60 * 16 },
      { id: 'm4', user: 'Priya Shah', avatar: 'PS', color: 'peach', text: 'heading over now 👀', time: Date.now() - 1000 * 60 * 15 },
      { id: 'm5', user: 'Alex Rivera', avatar: 'AR', color: 'blue', text: 'anyone want to pair on the landing page later?', time: Date.now() - 1000 * 60 * 4 }
    ]
  },
  comments: {}, notifications: [{ id: 'n1', text: 'Maya Chen replied to your thread', time: Date.now() - 1000 * 60 * 4, read: false }],
  reports: [], votesByUser: {},
  members: [{name:'Maya Chen',avatar:'MC',color:'lilac'}, {name:'Jordan Lee',avatar:'JL',color:'mint'}, {name:'Priya Shah',avatar:'PS',color:'peach'}, {name:'Alex Rivera',avatar:'AR',color:'blue'}, {name:'Sam Okafor',avatar:'SO',color:'yellow'}]
};
let db;
try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { db = initial; save(); }
function save() { fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2)); }
const clients = new Set();
const presence = new Map();
const typing = new Map();
for (const m of db.members.slice(0, 4)) presence.set(m.name, Date.now());
function broadcast(event, data) { const packet = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`; for (const res of clients) res.write(packet); }
function json(res, code, value) { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' }); res.end(JSON.stringify(value)); }
function body(req) { return new Promise((resolve, reject) => { let s=''; req.on('data', c => { s += c; if (s.length > 1e6) req.destroy(); }); req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch { reject(new Error('Invalid JSON')); } }); }); }
function clean(s, max=500) { return String(s || '').trim().replace(/[<>]/g, '').slice(0,max); }
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin':'*', 'access-control-allow-methods':'GET,POST,PATCH,DELETE,OPTIONS', 'access-control-allow-headers':'content-type' }); return res.end(); }
  try {
    if (url.pathname === '/api/events') { res.writeHead(200, {'content-type':'text/event-stream','cache-control':'no-cache','connection':'keep-alive','access-control-allow-origin':'*'}); res.write('event: connected\ndata: {}\n\n'); clients.add(res); req.on('close',()=>clients.delete(res)); return; }
    if (url.pathname.startsWith('/api/')) {
      if (url.pathname === '/api/threads' && req.method === 'GET') return json(res,200,db.threads);
      if (url.pathname === '/api/channels' && req.method === 'GET') return json(res,200,db.channels);
      if (url.pathname === '/api/channels' && req.method === 'POST') { const b=await body(req); const channel=clean(b.name,32).toLowerCase().replace(/[^a-z0-9-]/g,'-').replace(/-+/g,'-'); if(!channel)return json(res,400,{error:'Add a channel name'}); if(!db.channels.includes(channel))db.channels.push(channel); save(); broadcast('channels',{channels:db.channels}); return json(res,201,db.channels); }
      if (url.pathname === '/api/messages' && req.method === 'GET') { const c=url.searchParams.get('channel')||'general'; return json(res,200,db.messages[c]||[]); }
      if (url.pathname === '/api/members' && req.method === 'GET') { const now=Date.now(); return json(res,200,db.members.map(m=>({...m,online:now-(presence.get(m.name)||0)<45000}))); }
      if (url.pathname === '/api/notifications' && req.method === 'GET') return json(res,200,db.notifications);
      if (url.pathname === '/api/presence' && req.method === 'POST') { const b=await body(req); const name=clean(b.name,50)||'You'; presence.set(name,Date.now()); return json(res,200,{ok:true}); }
      if (url.pathname === '/api/typing' && req.method === 'POST') { const b=await body(req); const channel=clean(b.channel,40)||'general'; const name=clean(b.name,40)||'You'; typing.set(`${channel}:${name}`,Date.now()); broadcast('typing',{channel,name}); return json(res,200,{ok:true}); }
      if (url.pathname === '/api/messages' && req.method === 'POST') { const b=await body(req); const channel=clean(b.channel,40)||'general'; const user=clean(b.user,50)||'You'; const text=clean(b.text,1000); if(!text) return json(res,400,{error:'Message cannot be empty'}); if(!db.channels.includes(channel)&&!channel.startsWith('dm-')) return json(res,404,{error:'Channel not found'}); const m={id:crypto.randomUUID(),user,avatar:user.split(/\s+/).map(x=>x[0]).join('').slice(0,2).toUpperCase(),color:'blue',text,time:Date.now()}; db.messages[channel] ||= []; db.messages[channel].push(m); db.messages[channel]=db.messages[channel].slice(-120); save(); broadcast('message',{channel,message:m}); return json(res,201,m); }
      if (url.pathname === '/api/threads' && req.method === 'POST') { const b=await body(req); const title=clean(b.title,120), text=clean(b.body,1200); if(!title||!text) return json(res,400,{error:'Add a title and some details'}); const author=clean(b.author,50)||'You'; const t={id:crypto.randomUUID(),title,body:text,author,avatar:author.split(/\s+/).map(x=>x[0]).join('').slice(0,2).toUpperCase(),color:'blue',tag:clean(b.tag,30)||'Discussion',channel:db.channels.includes(b.channel)?b.channel:'general',votes:0,comments:0,time:Date.now(),pinned:false,status:'open'}; db.threads.unshift(t); save(); broadcast('thread',{thread:t}); return json(res,201,t); }
      const threadPath=url.pathname.match(/^\/api\/threads\/([^/]+)(?:\/(vote|comments|report|moderate))?$/);
      if(threadPath){ const id=threadPath[1], action=threadPath[2], thread=db.threads.find(t=>t.id===id); if(!thread) return json(res,404,{error:'Thread not found'});
        if(!action&&req.method==='GET') return json(res,200,{...thread,comments:db.comments[id]||[]});
        if(action==='vote'&&req.method==='POST'){ const b=await body(req), user=clean(b.user,50)||'You', key=`${id}:${user}`, prev=db.votesByUser[key]||0, next=prev===1?0:1; db.votesByUser[key]=next; thread.votes+=next-prev; save(); broadcast('vote',{id,votes:thread.votes}); return json(res,200,{votes:thread.votes,voted:!!next}); }
        if(action==='comments'&&req.method==='POST'){ const b=await body(req), text=clean(b.text,800); if(!text)return json(res,400,{error:'Comment cannot be empty'}); const author=clean(b.author,50)||'You', c={id:crypto.randomUUID(),author,avatar:author.split(/\s+/).map(x=>x[0]).join('').slice(0,2).toUpperCase(),text,time:Date.now()}; db.comments[id] ||= []; db.comments[id].push(c); thread.comments=db.comments[id].length; save(); broadcast('comment',{id,comment:c,count:thread.comments}); return json(res,201,c); }
        if(action==='report'&&req.method==='POST'){ const b=await body(req); db.reports.push({id:crypto.randomUUID(),threadId:id,reason:clean(b.reason,120)||'Community guidelines',time:Date.now()}); save(); broadcast('report',{id}); return json(res,201,{ok:true}); }
        if(action==='moderate'&&req.method==='PATCH'){ const b=await body(req); if(b.status&&['open','hidden','locked'].includes(b.status)) thread.status=b.status; if(typeof b.pinned==='boolean')thread.pinned=b.pinned; save(); broadcast('thread-update',{thread}); return json(res,200,thread); }
      }
      if(url.pathname==='/api/notifications/read'&&req.method==='POST'){ db.notifications.forEach(n=>n.read=true); save(); return json(res,200,{ok:true}); }
      return json(res,404,{error:'Not found'});
    }
    const pathname=url.pathname==='/'?'/index.html':url.pathname;
    const file=path.normalize(path.join(ROOT,'public',pathname));
    if(!file.startsWith(path.join(ROOT,'public'))) return json(res,403,{error:'Forbidden'});
    fs.readFile(file,(err,data)=>{if(err)return json(res,404,{error:'Not found'}); const ext=path.extname(file); const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml'}; res.writeHead(200,{'content-type':types[ext]||'application/octet-stream'});res.end(data);});
  } catch(e){ json(res,400,{error:e.message||'Request failed'}); }
});
setInterval(()=>broadcast('presence',{members:[...presence.entries()].filter(([,t])=>Date.now()-t<45000).map(([name])=>name)}),15000).unref();
server.listen(PORT, '127.0.0.1', ()=>console.log(`Commonroom is running at http://localhost:${PORT}`));
