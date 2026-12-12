const express=require('express'),session=require('express-session'),bcrypt=require('bcryptjs'),PDF=require('pdfkit');
const {DatabaseSync}=require('node:sqlite');

// ========== 2. DATABASE CONNECTION AND HELPERS ==========

const db=new DatabaseSync((process.env.DATA_DIR||__dirname)+'/medicare.db');
const q=(s,...a)=>db.prepare(s).all(...a), one=(s,...a)=>db.prepare(s).get(...a), run=(s,...a)=>db.prepare(s).run(...a);
const now="DEFAULT (datetime('now','localtime'))";

// ========== 3. DATABASE TABLES ==========

db.exec(`CREATE TABLE IF NOT EXISTS admins(id INTEGER PRIMARY KEY,username TEXT UNIQUE,password TEXT);
CREATE TABLE IF NOT EXISTS medicines(id INTEGER PRIMARY KEY,name TEXT,brand TEXT,category TEXT,manufacturer TEXT,description TEXT,uses TEXT,mrp REAL,price REAL,cost REAL,stock INTEGER,expiry TEXT,rx TEXT,image TEXT);
CREATE TABLE IF NOT EXISTS doctors(id INTEGER PRIMARY KEY,name TEXT,specialization TEXT,qualification TEXT,fee REAL,days TEXT,timings TEXT,status TEXT);
CREATE TABLE IF NOT EXISTS requests(id INTEGER PRIMARY KEY,name TEXT,phone TEXT,medicine TEXT,qty INTEGER,message TEXT,status TEXT DEFAULT 'Pending');
CREATE TABLE IF NOT EXISTS feedback(id INTEGER PRIMARY KEY,name TEXT,rating INTEGER,type TEXT,message TEXT,reply TEXT,show TEXT DEFAULT 'No');
CREATE TABLE IF NOT EXISTS expenses(id INTEGER PRIMARY KEY,date TEXT,type TEXT,amount REAL);
CREATE TABLE IF NOT EXISTS purchases(id INTEGER PRIMARY KEY,supplier TEXT,medicine_id INTEGER,batch TEXT,qty INTEGER,cost REAL,total REAL,expiry TEXT,payment TEXT,date TEXT ${now});
CREATE TABLE IF NOT EXISTS sales(id INTEGER PRIMARY KEY,customer TEXT,method TEXT,discount REAL,total REAL,date TEXT ${now});
CREATE TABLE IF NOT EXISTS sale_items(id INTEGER PRIMARY KEY,sale_id INTEGER,medicine_id INTEGER,name TEXT,qty INTEGER,price REAL,cost REAL);
CREATE TABLE IF NOT EXISTS store_settings(key TEXT PRIMARY KEY,value TEXT);`);

// ========== 4. FIRST-RUN ADMIN AND SAMPLE DATA ==========

if(!one('SELECT 1 x FROM admins')){
  const {ADMIN_USERNAME,ADMIN_PASSWORD}=process.env;
if(!ADMIN_USERNAME||!ADMIN_PASSWORD) throw new Error('Set ADMIN_USERNAME and ADMIN_PASSWORD');
run('INSERT INTO admins(username,password) VALUES(?,?)',ADMIN_USERNAME,bcrypt.hashSync(ADMIN_PASSWORD,10));
  for(const [k,v] of [['shop','Abhishek Medicals'],['address','Main Road, Ghatshila, Jharkhand'],['whatsapp','919905349150']]) run('INSERT INTO store_settings VALUES(?,?)',k,v);
  const m='INSERT INTO medicines(name,brand,category,price,mrp,cost,stock,expiry,rx) VALUES(?,?,?,?,?,?,?,?,?)';
  run(m,'Paracetamol 500','Sample','Tablets',18,20,12,100,'2028-01-31','No');
  run('INSERT INTO doctors(name,specialization,qualification,fee,days,timings,status) VALUES(?,?,?,?,?,?,?)','Dr. Sample','General Physician','MBBS',300,'Mon-Sat','5 PM - 8 PM','Available');
}

// ========== 5. VALIDATION AND COMMON FUNCTIONS ==========

const T={ // table: editable columns
  medicines:'name,brand,category,manufacturer,description,uses,mrp,price,cost,stock,expiry,rx,image',
  doctors:'name,specialization,qualification,fee,days,timings,status',
  requests:'name,phone,medicine,qty,message,status',
  feedback:'name,rating,type,message,reply,show',
  expenses:'date,type,amount'};
const NUM=['mrp','price','cost','stock','fee','qty','rating','amount'];
function fail(msg){const e=new Error(msg);e.status=400;throw e;}
function clean(table,body){
  const cols=T[table].split(',');
  const vals=cols.map(c=>{
    const v=String(body[c]??'').trim().slice(0,500);
    if(!NUM.includes(c))return v;
    if(v===''||!(Number(v)>=0))fail(c+' must be a number, 0 or more');
    return Number(v);
  });
  if(!vals[0])fail(cols[0]+' is required');
  return {cols,vals};
}
function insert(table,body){const {cols,vals}=clean(table,body);run(`INSERT INTO ${table}(${cols}) VALUES(${cols.map(()=>'?')})`,...vals);}
const settings=()=>Object.fromEntries(q('SELECT * FROM store_settings').map(r=>[r.key,r.value]));

// ========== 6. APP SETUP AND SESSIONS ==========

const app=express();
app.set('trust proxy',1);
app.use(express.json({limit:'50kb'}));
app.use(session({secret:require('crypto').randomBytes(32).toString('hex'),resave:false,saveUninitialized:false,cookie:{httpOnly:true,sameSite:'strict',maxAge:8*3600e3,secure:process.env.NODE_ENV==='production'}}));
app.use(express.static(__dirname+'/public'));

// ========== 7. CUSTOMER ROUTES ==========

app.get('/api/public',(req,res)=>res.json({settings:settings(),
  medicines:q("SELECT id,name,brand,category,description,uses,mrp,price,stock,expiry,rx,image FROM medicines WHERE expiry='' OR expiry>=date('now','localtime')"),
  doctors:q('SELECT * FROM doctors'),
  reviews:q("SELECT name,rating,message,reply FROM feedback WHERE show='Yes'")}));
app.post('/api/request',(req,res)=>{
  if(!/^\d{10}$/.test(req.body.phone))fail('Enter a 10-digit phone number');
  if(!req.body.medicine)fail('Enter a medicine name');
  insert('requests',{...req.body,status:'Pending'});res.json({ok:true});
});
app.post('/api/feedback',(req,res)=>{
  if(!(req.body.rating>=1&&req.body.rating<=5))fail('Rating must be 1 to 5');
  insert('feedback',{...req.body,reply:'',show:'No'});res.json({ok:true});
});

// ========== 8. ADMIN LOGIN ==========

let tries=0;setInterval(()=>tries=0,15*60e3).unref();
app.post('/api/login',(req,res)=>{
  if(++tries>20)fail('Too many attempts. Try again later.');
  const a=one('SELECT * FROM admins WHERE username=?',String(req.body.username));
  if(!a||!bcrypt.compareSync(String(req.body.password),a.password))fail('Wrong username or password');
  req.session.regenerate(()=>{req.session.admin=a.id;res.json({ok:true});});
});

// ========== 9. ADMIN PROTECTION AND LOGOUT ==========

const admin=express.Router();
admin.use((req,res,next)=>req.session.admin?next():res.status(401).json({error:'Please log in'}));
admin.post('/logout',(req,res)=>req.session.destroy(()=>res.json({ok:true})));

// ========== 10. DASHBOARD AND SETTINGS ==========

admin.get('/data',(req,res)=>{
  const s=one("SELECT COALESCE(SUM(total),0) v FROM sales WHERE date(date)=date('now','localtime')").v;
  const cost=w=>one(`SELECT COALESCE(SUM(i.qty*i.cost),0) v FROM sale_items i JOIN sales s ON s.id=i.sale_id ${w}`).v;
  const rev=one('SELECT COALESCE(SUM(total),0) v FROM sales').v, exp=one('SELECT COALESCE(SUM(amount),0) v FROM expenses').v;
  const count=w=>one('SELECT COUNT(*) v FROM '+w).v;
  res.json({schema:T,settings:settings(),
    cards:{'Medicines':count('medicines'),'Out of stock':count('medicines WHERE stock=0'),'Low stock':count('medicines WHERE stock BETWEEN 1 AND 10'),
      'Expired':count("medicines WHERE expiry<>'' AND expiry<date('now','localtime')"),'Pending requests':count("requests WHERE status='Pending'"),
      "Today's sales":s,"Today's gross profit":s-cost("WHERE date(s.date)=date('now','localtime')"),
      'Total revenue':rev,'Total expenses':exp,'Net profit':rev-cost('')-exp},
    ...Object.fromEntries([...Object.keys(T),'sales','purchases'].map(t=>[t,q(`SELECT * FROM ${t} ORDER BY id DESC`)]))});
});
admin.put('/settings',(req,res)=>{
  for(const k of ['shop','address','whatsapp']) if(req.body[k]) run('UPDATE store_settings SET value=? WHERE key=?',String(req.body[k]).slice(0,200),k);
  res.json({ok:true});
});

// ========== 11. PURCHASES (STOCK INCREASES) ==========

function transaction(fn){db.exec('BEGIN');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}
admin.post('/purchase',(req,res)=>{
  const b=req.body,qty=Number(b.qty),cost=Number(b.cost);
  if(!b.supplier||!Number.isInteger(qty)||qty<1||!(cost>=0))fail('Check supplier, quantity and price');
  transaction(()=>{
    if(!run("UPDATE medicines SET stock=stock+?,cost=?,expiry=COALESCE(NULLIF(?,''),expiry) WHERE id=?",qty,cost,b.expiry||'',Number(b.medicine_id)).changes)fail('Medicine not found');
    run('INSERT INTO purchases(supplier,medicine_id,batch,qty,cost,total,expiry,payment) VALUES(?,?,?,?,?,?,?,?)',b.supplier,Number(b.medicine_id),b.batch||'',qty,cost,qty*cost,b.expiry||'',b.payment||'Paid');
  });res.json({ok:true});
});

// ========== 12. BILLING (STOCK DECREASES) ==========

admin.post('/sale',(req,res)=>{
  const {items,customer,method,rxChecked}=req.body,discount=Number(req.body.discount||0);
  if(!Array.isArray(items)||!items.length)fail('Add at least one medicine');
  if(!['Cash','UPI','Card'].includes(method))fail('Choose a payment method');
  const id=transaction(()=>{
    const sale=run('INSERT INTO sales(customer,method,discount,total) VALUES(?,?,?,0)',String(customer||'Walk-in'),method,discount).lastInsertRowid;
    let sum=0;
    for(const it of items){
      const m=one('SELECT * FROM medicines WHERE id=?',Number(it.id)),n=Number(it.qty);
      if(!m||!Number.isInteger(n)||n<1)fail('Invalid item');
      if(m.expiry&&m.expiry<new Date().toLocaleDateString('en-CA'))fail(m.name+' is expired');
      if(m.rx==='Yes'&&!rxChecked)fail('Verify the prescription for '+m.name);
      if(!run('UPDATE medicines SET stock=stock-? WHERE id=? AND stock>=?',n,m.id,n).changes)fail('Not enough stock of '+m.name);
      run('INSERT INTO sale_items(sale_id,medicine_id,name,qty,price,cost) VALUES(?,?,?,?,?,?)',sale,m.id,m.name,n,m.price,m.cost);
      sum+=n*m.price;
    }
    if(!(discount>=0&&discount<=sum))fail('Invalid discount');
    run('UPDATE sales SET total=? WHERE id=?',sum-discount,sale);
    return Number(sale);
  });res.json({id});
});

// ========== 13. PDF INVOICE ==========

admin.get('/invoice/:id',(req,res)=>{
  const s=one('SELECT * FROM sales WHERE id=?',Number(req.params.id));if(!s)fail('Bill not found');
  const set=settings(),doc=new PDF({margin:50});res.type('pdf');doc.pipe(res);
  doc.fontSize(20).text(set.shop).fontSize(10).text(set.address).moveDown()
    .text(`Invoice INV-${s.id}\nDate: ${s.date}\nCustomer: ${s.customer}\nPayment: ${s.method}`).moveDown();
  for(const i of q('SELECT * FROM sale_items WHERE sale_id=?',s.id)) doc.text(`${i.name}   ${i.qty} x Rs.${i.price} = Rs.${(i.qty*i.price).toFixed(2)}`);
  doc.moveDown().text('Discount: Rs.'+s.discount).fontSize(14).text('Total: Rs.'+s.total.toFixed(2));doc.end();
});

// ========== 14. ADD, EDIT, DELETE ==========

const table=req=>Object.hasOwn(T,req.params.t)?req.params.t:fail('Unknown section');
admin.post('/:t',(req,res)=>{insert(table(req),req.body);res.json({ok:true});});
admin.put('/:t/:id',(req,res)=>{const t=table(req),{cols,vals}=clean(t,req.body);run(`UPDATE ${t} SET ${cols.map(c=>c+'=?')} WHERE id=?`,...vals,Number(req.params.id));res.json({ok:true});});
admin.delete('/:t/:id',(req,res)=>{run(`DELETE FROM ${table(req)} WHERE id=?`,Number(req.params.id));res.json({ok:true});});

// ========== 15. ERROR HANDLING AND SERVER START ==========

app.use('/api/admin',admin);
app.use((e,req,res,next)=>{if(!e.status)console.error(e);res.status(e.status||500).json({error:e.status?e.message:'Server error'});});
app.listen(process.env.PORT||3000,()=>console.log('Server running'));



