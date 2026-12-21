import { test,before,after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import app from '../src/app.js';
import Product from '../src/models/Product.js';
import Coupon from '../src/models/Coupon.js';
import Banner from '../src/models/Banner.js';
import Cart from '../src/models/Cart.js';
import Order from '../src/models/Order.js';
import CustomGiftBox from '../src/models/CustomGiftBox.js';
import User from '../src/models/User.js';
import { normalizePhone, resolveContact } from '../src/routes/auth.js';
import { verifyCashfreeWebhookSignature } from '../src/services/cashfree.service.js';
let server,base;
before(async()=>{server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));base=`http://127.0.0.1:${server.address().port}`;});
after(()=>new Promise(resolve=>server.close(resolve)));
test('health endpoint',async()=>{const r=await fetch(base+'/api/v1/health');assert.equal(r.status,200);assert.equal((await r.json()).data.status,'ok');});
test('unknown route',async()=>{assert.equal((await fetch(base+'/missing')).status,404);});
test('reject unapproved origin',async()=>{assert.equal((await fetch(base+'/api/v1/health',{headers:{Origin:'https://invalid.example'}})).status,403);});
test('malformed JSON',async()=>{assert.equal((await fetch(base+'/api/v1',{method:'POST',headers:{'Content-Type':'application/json'},body:'{'})).status,400);});
test('guest session check returns 200 without cookies',async()=>{const r=await fetch(base+'/api/v1/auth/customer/session');assert.equal(r.status,200);const b=await r.json();assert.deepEqual(b,{success:true,data:null,refreshable:false});});
test('admin upload signature requires authentication',async()=>{const r=await fetch(base+'/api/v1/admin/uploads/signature',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});assert.equal(r.status,401);});
test('product accepts null salePrice',()=>{const doc=new Product({name:'Gift',slug:'gift',category:'6b0ec89d5c70264626d6c8d4',description:'Nice gift',sku:'GFT-1',price:99900,salePrice:null});assert.equal(doc.validateSync(),undefined);});
test('coupon accepts null maxDiscount and usageLimit',()=>{const doc=new Coupon({code:'SAVE10',type:'percentage',value:10,maxDiscount:null,usageLimit:null});assert.equal(doc.validateSync(),undefined);});
test('admin coupons endpoint requires authentication',async()=>{const r=await fetch(base+'/api/v1/admin/coupons');assert.equal(r.status,401);});
test('banner validates desktop and optional mobile image',()=>{const doc=new Banner({image:{url:'https://res.cloudinary.com/qlqmytts/image/upload/v1/d.jpg'},mobileImage:{url:'https://res.cloudinary.com/qlqmytts/image/upload/v1/m.jpg'},position:1});assert.equal(doc.validateSync(),undefined);});
test('admin banners endpoint requires authentication',async()=>{const r=await fetch(base+'/api/v1/admin/banners');assert.equal(r.status,401);});
test('cashfree config endpoint returns status',async()=>{const r=await fetch(base+'/api/v1/payments/cashfree/config');assert.equal(r.status,200);const b=await r.json();assert.equal(b.success,true);assert.equal(typeof b.data.enabled,'boolean');});
test('cashfree webhook rejects invalid signature and verifies valid HMAC',async()=>{
  const r=await fetch(base+'/api/v1/payments/cashfree/webhook',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  assert.equal(r.status,400);
  const raw='{"type":"PAYMENT_SUCCESS_WEBHOOK"}',ts='1700000000',secret='cf_test_secret';
  const sig=createHmac('sha256',secret).update(ts+raw).digest('base64');
  assert.equal(verifyCashfreeWebhookSignature(raw,sig,ts,secret),true);
  assert.equal(verifyCashfreeWebhookSignature(raw,'bad',ts,secret),false);
});
test('cashfree verify requires customer authentication',async()=>{const r=await fetch(base+'/api/v1/customer/checkout/cashfree/verify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({orderId:'GFT-12345'})});assert.equal(r.status,401);});
test('product review submission requires customer authentication',async()=>{const r=await fetch(base+'/api/v1/customer/products/demo-box/reviews',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({rating:5,comment:'Great!'})});assert.equal(r.status,401);});
test('custom gift box endpoints require customer authentication',async()=>{
  assert.equal((await fetch(base+'/api/v1/customer/gift-boxes')).status,401);
  assert.equal((await fetch(base+'/api/v1/customer/gift-boxes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({occasion:'Birthday',selections:[]})})).status,401);
  assert.equal((await fetch(base+'/api/v1/customer/gift-boxes/6b0ec89d5c70264626d6c8d4',{method:'DELETE'})).status,401);
});
test('CustomGiftBox, Cart, and Order validate gift box customization selections',()=>{
  const id1='6b0ec89d5c70264626d6c8d4',id2='6b0ec89d5c70264626d6c8d5';
  const box=new CustomGiftBox({user:id1,title:'Birthday Surprise',occasion:'Birthday',baseProduct:id1,selections:[{product:id2,name:'Candle',quantity:2}],recipientName:'Maya',message:'Happy Birthday!'});
  assert.equal(box.validateSync(),undefined);
  const cart=new Cart({user:id1,items:[{product:id1,quantity:1,customization:{occasion:'Birthday',recipientName:'Maya',message:'Enjoy!',selections:[{product:id2,name:'Candle',quantity:2}]}}]});
  assert.equal(cart.validateSync(),undefined);
  const order=new Order({user:id1,orderNumber:'GFT-TEST-1',items:[{item:{product:id1,quantity:1,customization:{occasion:'Birthday',recipientName:'Maya',message:'Enjoy!',selections:[{product:id2,name:'Candle',quantity:2}]}},name:'Gift Box',sku:'BOX-1',unitPrice:199900}],shippingAddress:{name:'Maya',phone:'9876543210',line1:'12 Rose Street',city:'Mumbai',state:'MH',postalCode:'400001'},subtotal:199900,discount:0,shippingFee:0,tax:0,total:199900});
  assert.equal(order.validateSync(),undefined);
});
test('User allows signup with email or mobile number and rejects neither',()=>{
  const emailUser=new User({name:'Asha',email:'asha@example.com',passwordHash:'hashed'});
  assert.equal(emailUser.validateSync(),undefined);
  const phoneUser=new User({name:'Ravi',phone:'9876543210',passwordHash:'hashed'});
  assert.equal(phoneUser.validateSync(),undefined);
  const emptyUser=new User({name:'Nobody',passwordHash:'hashed'});
  assert.ok(emptyUser.validateSync());
  assert.equal(normalizePhone('+91 98765-43210'),'9876543210');
  assert.equal(normalizePhone('09876543210'),'9876543210');
  assert.deepEqual(resolveContact({identifier:'Test@Example.com'}),{email:'test@example.com',phone:undefined});
  assert.deepEqual(resolveContact({identifier:'+91 98765 43210'}),{email:undefined,phone:'9876543210'});
});
test('Order allows guest checkout without a user account',()=>{
  const id1='6b0ec89d5c70264626d6c8d4';
  const guestOrder=new Order({user:null,isGuest:true,guestPhone:'9876543210',guestEmail:'guest@example.com',orderNumber:'GFT-GUEST-1',items:[{item:{product:id1,quantity:1},name:'Gift',sku:'G-1',unitPrice:99900}],shippingAddress:{name:'Guest',phone:'9876543210',line1:'12 Rose Street',city:'Mumbai',state:'MH',postalCode:'400001'},subtotal:99900,discount:0,shippingFee:0,tax:0,total:99900});
  assert.equal(guestOrder.validateSync(),undefined);
});
test('guest checkout quote is publicly reachable and validates input',async()=>{
  const r=await fetch(base+'/api/v1/guest/checkout/quote',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({items:[]})});
  assert.equal(r.status,400);
});
test('customer login/register validate email or mobile identifier',async()=>{
  const r1=await fetch(base+'/api/v1/auth/customer/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identifier:'12345',password:'secret'})});
  assert.equal(r1.status,400);
  const r2=await fetch(base+'/api/v1/auth/customer/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Asha',identifier:'not-an-email',password:'strongpassword123'})});
  assert.equal(r2.status,400);
});
