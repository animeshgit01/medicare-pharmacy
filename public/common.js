const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
async function api(url,method='GET',body){
  const r=await fetch('/api/'+url,{method,headers:{'Content-Type':'application/json'},body:body&&JSON.stringify(body)});
  const d=await r.json();if(!r.ok)throw Object.assign(new Error(d.error),{status:r.status});return d;
}
addEventListener('unhandledrejection',e=>alert(e.reason.message));
