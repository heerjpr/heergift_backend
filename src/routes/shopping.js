import {Router} from 'express';
import {rateLimit} from 'express-rate-limit';
import mongoose from 'mongoose';
import {z} from 'zod';
import {requireAuth} from './auth.js';
import {env} from '../config/env.js';
import {Cart,Wishlist,Product,Variant,Inventory,Category,Subcategory,Coupon,Order,Payment,StoreSettings,User,Review,CustomGiftBox} from '../models/index.js';
import {
  cancelPendingCashfreeOrder,
  confirmPaidOrder,
  createCashfreeOrder,
  fetchCashfreeOrderStatus
} from '../services/cashfree.service.js';
const router=Router(), fail=(status,message)=>Object.assign(new Error(message),{status});
const id=z.string().regex(/^[a-f0-9]{24}$/i);
const OCCASIONS=['Birthday','Anniversary','Thank You','Just Because','Festive'];
const selection=z.object({product:id,variant:id.nullable().optional(),quantity:z.number().int().min(1).max(20)}).strict();
const customization=z.object({occasion:z.string().trim().max(60).optional(),recipientName:z.string().trim().max(100).optional(),message:z.string().trim().max(500).optional(),selections:z.array(selection).max(20).optional()}).strict();
const line=z.object({product:id,variant:id.nullable().optional(),quantity:z.number().int().min(1).max(99),customization:customization.optional()}).strict();
const lines=z.array(line).max(50);
const address=z.object({name:z.string().trim().min(2).max(100),phone:z.string().regex(/^\d{10}$/),line1:z.string().trim().min(5).max(300),line2:z.string().max(200).optional(),city:z.string().min(2).max(100),state:z.string().min(2).max(100),postalCode:z.string().regex(/^\d{6}$/),country:z.literal('IN').default('IN')}).strict();
const code=z.string().trim().max(50).optional();
const giftBoxSchema=z.object({
  title:z.string().trim().min(1).max(100).optional(),
  occasion:z.string().trim().min(1).max(60).default('Birthday'),
  baseProduct:id.nullable().optional(),
  baseVariant:id.nullable().optional(),
  selections:z.array(selection).max(20).default([]),
  recipientName:z.string().trim().max(100).optional(),
  message:z.string().trim().max(500).optional()
}).strict();
function parse(s,v){const r=s.safeParse(v);if(!r.success)throw fail(400,'Invalid shopping input');return r.data;}
const send=(res,data,status=200)=>res.status(status).json({success:true,data});
async function loadActiveProduct(productId,variantId,session){
  const p=await Product.findOne({_id:productId,active:true}).session(session);
  if(!p||!await Category.exists({_id:p.category,active:true}).session(session)||(p.subcategory&&!await Subcategory.exists({_id:p.subcategory,category:p.category,active:true}).session(session)))throw fail(409,'Product unavailable');
  const v=variantId?await Variant.findOne({_id:variantId,product:p.id,active:true}).session(session):null;
  if(variantId&&!v||!v&&await Variant.exists({product:p.id,active:true}).session(session))throw fail(409,'Select an available variant');
  return {p,v,unitPrice:v?.price??p.salePrice??p.price};
}
function addCount(counts,productId,variantId,qty){
  const key=productId+':'+(variantId||'');
  const entry=counts.get(key)||{product:productId,variant:variantId??null,quantity:0};
  entry.quantity+=qty;
  counts.set(key,entry);
}
async function resolveGiftBoxData(data,session=null){
  const hasBase=Boolean(data.baseProduct);
  const sels=data.selections||[];
  if(!hasBase&&!sels.length)throw fail(400,'Select at least one gift item for your box');
  let baseProduct=null,baseVariant=null,baseTitle='Custom Gift Box';
  if(hasBase){
    const loaded=await loadActiveProduct(data.baseProduct,data.baseVariant||null,session);
    if(loaded.p.type==='standard')throw fail(400,'Selected base product is not a gift box');
    baseProduct=loaded.p.id;baseVariant=loaded.v?.id??null;baseTitle=loaded.p.name;
  }
  const merged=new Map();
  for(const s of sels){
    const key=s.product+':'+(s.variant||'');
    const prev=merged.get(key)||{product:s.product,variant:s.variant||null,quantity:0};
    prev.quantity+=s.quantity;
    if(prev.quantity>20)throw fail(400,'Maximum 20 of each item per gift box');
    merged.set(key,prev);
  }
  const normalized=[];
  for(const s of merged.values()){
    const loaded=await loadActiveProduct(s.product,s.variant,session);
    normalized.push({product:loaded.p.id,variant:loaded.v?.id??null,name:loaded.v?`${loaded.p.name} (${loaded.v.name})`:loaded.p.name,quantity:s.quantity});
  }
  const title=data.title?.trim()||`${data.occasion||'Custom'} ${baseTitle}`.slice(0,100);
  return {title,occasion:data.occasion||'Birthday',baseProduct,baseVariant,selections:normalized,recipientName:data.recipientName||'',message:data.message||''};
}
async function loadBuilderCatalog(){
  const cats=await Category.find({active:true}).lean();
  const catIds=cats.map(c=>c._id);
  const catMap=new Map(cats.map(c=>[String(c._id),c.name]));
  const subs=await Subcategory.find({active:true,category:{$in:catIds}}).distinct('_id');
  const products=await Product.find({active:true,category:{$in:catIds},$or:[{subcategory:null},{subcategory:{$in:subs}}]}).sort({featured:-1,createdAt:-1}).lean();
  const prodIds=products.map(p=>p._id);
  const [variants,inventory]=await Promise.all([
    Variant.find({product:{$in:prodIds},active:true}).lean(),
    Inventory.find({product:{$in:prodIds}}).lean()
  ]);
  const stockMap=new Map(inventory.map(inv=>[`${inv.product}:${inv.variant||''}`,inv.available]));
  const variantMap=new Map();
  for(const v of variants){
    const k=String(v.product);
    if(!variantMap.has(k))variantMap.set(k,[]);
    variantMap.get(k).push({_id:String(v._id),name:v.name,sku:v.sku,price:v.price,attributes:v.attributes||{},available:stockMap.get(`${v.product}:${v._id}`)??0});
  }
  const enriched=products.map(p=>{
    const pid=String(p._id);
    const pVars=variantMap.get(pid)||[];
    const baseAvailable=pVars.length?pVars.reduce((sum,v)=>sum+v.available,0):(stockMap.get(`${pid}:`)??0);
    return {
      _id:pid,
      name:p.name,
      slug:p.slug,
      sku:p.sku,
      type:p.type,
      category:String(p.category),
      categoryName:catMap.get(String(p.category))||'Gift',
      description:p.description,
      images:p.images?.length?p.images:[{url:'photo-1549465220-1a8b9238cd48',alt:p.name}],
      price:p.price,
      salePrice:p.salePrice??null,
      effectivePrice:p.salePrice??p.price,
      featured:Boolean(p.featured),
      available:baseAvailable,
      hasVariants:pVars.length>0,
      variants:pVars
    };
  });
  return {enriched,byId:new Map(enriched.map(p=>[p._id,p]))};
}
function enrichGiftBoxDoc(doc,byId){
  const obj=typeof doc.toObject==='function'?doc.toObject():doc;
  const baseProd=obj.baseProduct?byId.get(String(obj.baseProduct)):null;
  const baseVar=baseProd&&obj.baseVariant?baseProd.variants.find(v=>v._id===String(obj.baseVariant)):null;
  const baseAvailable=!obj.baseProduct?true:Boolean(baseProd&&(baseProd.hasVariants?baseVar&&baseVar.available>0:baseProd.available>0));
  const basePrice=baseVar?baseVar.price:(baseProd?baseProd.effectivePrice:0);
  const reqCounts=new Map();
  if(baseProd){
    const key=`${baseProd._id}:${baseVar?._id||''}`;
    reqCounts.set(key,(reqCounts.get(key)||0)+1);
  }
  let selectionsTotal=0;
  let allSelectionsValid=true;
  const selections=(obj.selections||[]).map(s=>{
    const sp=byId.get(String(s.product));
    const sv=sp&&s.variant?sp.variants.find(v=>v._id===String(s.variant)):null;
    const valid=Boolean(sp&&(sp.hasVariants?sv:true));
    if(!valid)allSelectionsValid=false;
    const unitPrice=sv?sv.price:(sp?sp.effectivePrice:0);
    selectionsTotal+=unitPrice*s.quantity;
    if(valid){
      const key=`${sp._id}:${sv?._id||''}`;
      reqCounts.set(key,(reqCounts.get(key)||0)+s.quantity);
    }
    return {
      product:String(s.product),
      variant:s.variant?String(s.variant):null,
      quantity:s.quantity,
      name:sv?`${sp.name} (${sv.name})`:(sp?.name||s.name||'Unavailable item'),
      slug:sp?.slug||null,
      image:sp?.images?.[0]?.url||null,
      unitPrice,
      available:valid?(sv?sv.available:sp.available):0
    };
  });
  let inStock=baseAvailable&&allSelectionsValid;
  if(inStock){
    for(const [key,needed] of reqCounts.entries()){
      const [pid,vid]=key.split(':');
      const prod=byId.get(pid);
      const avail=vid?prod?.variants.find(v=>v._id===vid)?.available??0:prod?.available??0;
      if(avail<needed){inStock=false;break;}
    }
  }
  return {
    _id:String(obj._id),
    title:obj.title||'My Custom Gift Box',
    occasion:obj.occasion||'Birthday',
    baseProduct:baseProd?{_id:baseProd._id,name:baseProd.name,slug:baseProd.slug,type:baseProd.type,image:baseProd.images?.[0]?.url||null,price:basePrice}:null,
    baseVariant:baseVar?{_id:baseVar._id,name:baseVar.name,price:baseVar.price}:null,
    selections,
    recipientName:obj.recipientName||'',
    message:obj.message||'',
    estimatedTotal:basePrice+selectionsTotal,
    inStock,
    createdAt:obj.createdAt,
    updatedAt:obj.updatedAt
  };
}
router.get('/builder',async(req,res)=>{
  const {enriched}=await loadBuilderCatalog();
  const customizable=enriched.filter(p=>p.type==='customizable');
  const hampers=enriched.filter(p=>p.type==='hamper');
  const boxes=[...customizable,...hampers];
  send(res,{occasions:OCCASIONS,boxes,items:enriched});
});
const guestLimit=rateLimit({windowMs:15*60*1000,limit:30,standardHeaders:'draft-7',legacyHeaders:false,message:{success:false,message:'Too many checkout attempts. Please try again later.'}});
function checkOriginAndJson(req,res,next){if(!['GET','HEAD','OPTIONS'].includes(req.method)){if(req.get('origin')&&!env.CLIENT_ORIGINS.split(',').map(x=>x.trim()).includes(req.get('origin')))throw fail(403,'Origin not allowed');if(!req.is('application/json'))throw fail(415,'JSON required');}next();}
router.post('/guest/checkout/quote',guestLimit,checkOriginAndJson,async(req,res)=>{const d=parse(z.object({items:lines,coupon:code}).strict(),req.body);send(res,await price(d.items,d.coupon,null));});
router.post('/guest/checkout',guestLimit,checkOriginAndJson,async(req,res)=>{
  const d=parse(z.object({
    items:lines,
    coupon:code,
    shippingAddress:address,
    guestEmail:z.string().trim().email().toLowerCase().max(200).optional(),
    requestId:z.string().uuid(),
    paymentMethod:z.enum(['cod','cashfree']).default('cod')
  }).strict(),req.body);
  const orderNumber='GFT-'+d.requestId;
  const session=await mongoose.startSession();
  let order,cashfree;
  try{
    await session.withTransaction(async()=>{
      order=await Order.findOne({orderNumber}).session(session);
      if(order){
        if(!order.isGuest||order.guestPhone!==d.shippingAddress.phone)throw fail(409,'Order ID conflict');
        if(order.paymentMethod==='cashfree'&&order.status==='pending'){
          const existing=await fetchCashfreeOrderStatus(order.orderNumber);
          cashfree={paymentSessionId:existing.paymentSessionId,cfOrderId:existing.cfOrderId,orderId:order.orderNumber,mode:existing.mode};
        }
        return;
      }
      const totals=await price(d.items,d.coupon,session,true);
      const initialStatus=d.paymentMethod==='cod'?'confirmed':'pending';
      [order]=await Order.create([{
        ...totals,
        user:null,
        isGuest:true,
        guestPhone:d.shippingAddress.phone,
        ...(d.guestEmail?{guestEmail:d.guestEmail}:{}),
        orderNumber,
        shippingAddress:d.shippingAddress,
        paymentMethod:d.paymentMethod,
        status:initialStatus,
        statusHistory:[{status:initialStatus,at:new Date()}]
      }],{session});
      await Payment.create([{order:order.id,provider:d.paymentMethod,...(d.paymentMethod==='cashfree'?{providerOrderId:orderNumber}:{}),amount:order.total,status:'pending'}],{session});
      if(d.paymentMethod==='cashfree'){
        const origins=env.CLIENT_ORIGINS.split(',').map(x=>x.trim()).filter(Boolean);
        const origin=origins.includes(req.get('origin'))?req.get('origin'):origins[0];
        const returnUrl=origin?`${origin}/checkout?cf_order_id=${encodeURIComponent(orderNumber)}`:undefined;
        cashfree=await createCashfreeOrder({
          orderId:orderNumber,
          amountPaise:order.total,
          customer:{id:`guest_${d.shippingAddress.phone}`,name:d.shippingAddress.name,email:d.guestEmail||'guest@giftora.in',phone:d.shippingAddress.phone},
          returnUrl
        });
      }
    });
  }finally{await session.endSession();}
  send(res,cashfree?{...order.toObject(),cashfree}:order);
});
router.post('/guest/checkout/cashfree/verify',guestLimit,checkOriginAndJson,async(req,res)=>{
  const {orderId,phone}=parse(z.object({orderId:z.string().trim().min(5).max(100),phone:z.string().regex(/^\d{10}$/)}).strict(),req.body);
  const existing=await Order.findOne({orderNumber:orderId,isGuest:true,guestPhone:phone,paymentMethod:'cashfree'});
  if(!existing)throw fail(404,'Order not found');
  if(['confirmed','processing','shipped','delivered'].includes(existing.status))return send(res,{order:existing,verified:true,paymentStatus:'paid'});
  const status=await fetchCashfreeOrderStatus(orderId);
  if(!status.paid)throw fail(409,`Payment is ${status.paymentStatus||'pending'}`);
  const order=await confirmPaidOrder(orderId,status.cfPaymentId,status.paidAmountPaise);
  send(res,{order,verified:true,paymentStatus:'paid'});
});
router.post('/guest/checkout/cashfree/cancel',guestLimit,checkOriginAndJson,async(req,res)=>{
  const {orderId,phone}=parse(z.object({orderId:z.string().trim().min(5).max(100),phone:z.string().regex(/^\d{10}$/)}).strict(),req.body);
  const existing=await Order.findOne({orderNumber:orderId,isGuest:true,guestPhone:phone,paymentMethod:'cashfree'});
  if(!existing)throw fail(404,'Order not found');
  if(existing.status!=='pending')return send(res,{order:existing,verified:existing.status!=='cancelled'});
  try{const status=await fetchCashfreeOrderStatus(orderId);if(status.paid){const order=await confirmPaidOrder(orderId,status.cfPaymentId,status.paidAmountPaise);return send(res,{order,verified:true,paymentStatus:'paid'});}}catch{}
  const order=await cancelPendingCashfreeOrder(orderId,null);
  send(res,{order,verified:false,paymentStatus:'failed'});
});
router.use('/customer',requireAuth('customer'),checkOriginAndJson);
async function price(items, couponCode, session, reserve=false){
 if(!items.length)throw fail(400,'Cart is empty');
 const result=[], counts=new Map();let subtotal=0;
 for(const item of items){
  const {p,v,unitPrice:baseUnitPrice}=await loadActiveProduct(item.product,item.variant||null,session);
  const cust=item.customization||{};
  const hasCustomization=Boolean(cust.occasion||cust.message||cust.recipientName||cust.selections?.length);
  if(p.type==='standard'&&hasCustomization)throw fail(400,'Personalization unavailable');
  addCount(counts,p.id,v?.id??null,item.quantity);
  let selectionsTotal=0;
  const normalizedSelections=[];
  for(const sel of cust.selections||[]){
    const loaded=await loadActiveProduct(sel.product,sel.variant||null,session);
    const selSubtotal=loaded.unitPrice*sel.quantity;
    if(!Number.isSafeInteger(selSubtotal))throw fail(400,'Total too large');
    selectionsTotal+=selSubtotal;
    addCount(counts,loaded.p.id,loaded.v?.id??null,sel.quantity*item.quantity);
    normalizedSelections.push({product:loaded.p.id,variant:loaded.v?.id??null,name:loaded.v?`${loaded.p.name} (${loaded.v.name})`:loaded.p.name,quantity:sel.quantity});
  }
  const unitPrice=baseUnitPrice+selectionsTotal;
  subtotal+=unitPrice*item.quantity;
  if(!Number.isSafeInteger(unitPrice)||!Number.isSafeInteger(subtotal))throw fail(400,'Total too large');
  const normalizedItem={
    product:p.id,
    variant:v?.id??null,
    quantity:item.quantity,
    customization:{
      ...(cust.occasion?{occasion:cust.occasion}:{}),
      ...(cust.recipientName?{recipientName:cust.recipientName}:{}),
      ...(cust.message?{message:cust.message}:{}),
      ...(normalizedSelections.length?{selections:normalizedSelections}:{})
    }
  };
  result.push({item:normalizedItem,name:p.name,sku:v?.sku??p.sku,unitPrice});
 }
 for(const {product,variant,quantity} of counts.values()){const filter={product,variant,available:{$gte:quantity}};const stock=reserve?await Inventory.findOneAndUpdate(filter,{$inc:{available:-quantity}},{session}):await Inventory.findOne(filter).session(session);if(!stock)throw fail(409,'Insufficient stock');}
 let coupon,discount=0;if(couponCode){const now=new Date();const filter={code:couponCode.toUpperCase(),active:true,minOrder:{$lte:subtotal},$and:[{$or:[{startsAt:null},{startsAt:{$lte:now}}]},{$or:[{expiresAt:null},{expiresAt:{$gt:now}}]},{$or:[{usageLimit:null},{$expr:{$lt:['$used','$usageLimit']}}]}]};coupon=reserve?await Coupon.findOneAndUpdate(filter,{$inc:{used:1}},{session}):await Coupon.findOne(filter).session(session);if(!coupon)throw fail(400,'Coupon unavailable');discount=Math.min(subtotal,coupon.maxDiscount??subtotal,coupon.type==='percentage'?Math.floor(subtotal*coupon.value/100):coupon.value);}
 const settings=await StoreSettings.findOne({key:'store'}).session(session);const shippingFee=settings?.freeShippingThreshold!=null&&subtotal-discount>=settings.freeShippingThreshold?0:settings?.shippingFee??0;const tax=0,total=subtotal-discount+shippingFee+tax;if(!Number.isSafeInteger(total))throw fail(400,'Total too large');return {items:result,subtotal,discount,shippingFee,tax,total,coupon:coupon?._id};}
router.get('/customer/cart',async(req,res)=>send(res,(await Cart.findOne({user:req.account.id}))?.items??[]));
router.put('/customer/cart',async(req,res)=>{const rawItems=parse(lines,req.body.items);let items=rawItems;if(rawItems.length){const priced=await price(rawItems,undefined,null);items=priced.items.map(x=>x.item);}send(res,(await Cart.findOneAndUpdate({user:req.account.id},{$set:{items}},{upsert:true,new:true,runValidators:true})).items);});
router.get('/customer/gift-boxes',async(req,res)=>{
  const [docs,{byId}]=await Promise.all([CustomGiftBox.find({user:req.account.id}).sort({updatedAt:-1,createdAt:-1}).limit(30).lean(),loadBuilderCatalog()]);
  send(res,docs.map(d=>enrichGiftBoxDoc(d,byId)));
});
router.post('/customer/gift-boxes',async(req,res)=>{
  const d=parse(giftBoxSchema,req.body);
  const resolved=await resolveGiftBoxData(d);
  const doc=await CustomGiftBox.create({user:req.account.id,...resolved});
  const {byId}=await loadBuilderCatalog();
  send(res,enrichGiftBoxDoc(doc,byId),201);
});
router.put('/customer/gift-boxes/:id',async(req,res)=>{
  const boxId=parse(id,req.params.id);
  const d=parse(giftBoxSchema,req.body);
  const existing=await CustomGiftBox.findOne({_id:boxId,user:req.account.id});
  if(!existing)throw fail(404,'Saved gift box not found');
  const resolved=await resolveGiftBoxData(d);
  existing.set(resolved);
  await existing.save();
  const {byId}=await loadBuilderCatalog();
  send(res,enrichGiftBoxDoc(existing,byId));
});
router.delete('/customer/gift-boxes/:id',async(req,res)=>{
  const boxId=parse(id,req.params.id);
  const deleted=await CustomGiftBox.findOneAndDelete({_id:boxId,user:req.account.id});
  if(!deleted)throw fail(404,'Saved gift box not found');
  send(res,{_id:boxId,deleted:true});
});
router.get('/customer/wishlist',async(req,res)=>send(res,(await Wishlist.findOne({user:req.account.id}).populate('products'))?.products.filter(p=>p.active)??[]));
router.put('/customer/wishlist',async(req,res)=>{const products=[...new Set(parse(z.array(id).max(100),req.body.products))];if(await Product.countDocuments({_id:{$in:products},active:true})!==products.length)throw fail(400,'Invalid wishlist product');await Wishlist.findOneAndUpdate({user:req.account.id},{$set:{products}},{upsert:true,runValidators:true});send(res,products);});
router.get('/customer/addresses',(req,res)=>send(res,req.account.addresses));
router.put('/customer/addresses',async(req,res)=>{const addresses=parse(z.array(address).max(10),req.body.addresses);await User.updateOne({_id:req.account.id},{$set:{addresses}},{runValidators:true});send(res,addresses);});
router.post('/customer/checkout/quote',async(req,res)=>{const d=parse(z.object({items:lines,coupon:code}).strict(),req.body);send(res,await price(d.items,d.coupon,null));});
router.post('/customer/checkout',async(req,res)=>{const d=parse(z.object({items:lines,coupon:code,shippingAddress:address,requestId:z.string().uuid(),paymentMethod:z.enum(['cod','cashfree']).default('cod')}).strict(),req.body);const orderNumber='GFT-'+d.requestId;const session=await mongoose.startSession();let order,cashfree;try{await session.withTransaction(async()=>{order=await Order.findOne({user:req.account.id,orderNumber}).session(session);if(order){if(order.paymentMethod==='cashfree'&&order.status==='pending'){const existing=await fetchCashfreeOrderStatus(order.orderNumber);cashfree={paymentSessionId:existing.paymentSessionId,cfOrderId:existing.cfOrderId,orderId:order.orderNumber,mode:existing.mode};}return;}const totals=await price(d.items,d.coupon,session,true);const initialStatus=d.paymentMethod==='cod'?'confirmed':'pending';[order]=await Order.create([{...totals,user:req.account.id,orderNumber,shippingAddress:d.shippingAddress,paymentMethod:d.paymentMethod,status:initialStatus,statusHistory:[{status:initialStatus,at:new Date()}]}],{session});await Payment.create([{order:order.id,provider:d.paymentMethod,...(d.paymentMethod==='cashfree'?{providerOrderId:orderNumber}:{}),amount:order.total,status:'pending'}],{session});if(d.paymentMethod==='cod'){await Cart.updateOne({user:req.account.id},{$set:{items:[]}},{session});}else{const origins=env.CLIENT_ORIGINS.split(',').map(x=>x.trim()).filter(Boolean);const origin=origins.includes(req.get('origin'))?req.get('origin'):origins[0];const returnUrl=origin?`${origin}/checkout?cf_order_id=${encodeURIComponent(orderNumber)}`:undefined;cashfree=await createCashfreeOrder({orderId:orderNumber,amountPaise:order.total,customer:{id:req.account.id,name:d.shippingAddress.name,email:req.account.email||'customer@giftora.in',phone:d.shippingAddress.phone},returnUrl});}});}finally{await session.endSession();}send(res,cashfree?{...order.toObject(),cashfree}:order);});
router.post('/customer/checkout/cashfree/verify',async(req,res)=>{const {orderId}=parse(z.object({orderId:z.string().trim().min(5).max(100)}).strict(),req.body);const existing=await Order.findOne({user:req.account.id,orderNumber:orderId,paymentMethod:'cashfree'});if(!existing)throw fail(404,'Order not found');if(existing.status==='confirmed'||existing.status==='processing'||existing.status==='shipped'||existing.status==='delivered')return send(res,{order:existing,verified:true,paymentStatus:'paid'});const status=await fetchCashfreeOrderStatus(orderId);if(!status.paid)throw fail(409,`Payment is ${status.paymentStatus||'pending'}`);const order=await confirmPaidOrder(orderId,status.cfPaymentId,status.paidAmountPaise);send(res,{order,verified:true,paymentStatus:'paid'});});
router.post('/customer/checkout/cashfree/cancel',async(req,res)=>{const {orderId}=parse(z.object({orderId:z.string().trim().min(5).max(100)}).strict(),req.body);const existing=await Order.findOne({user:req.account.id,orderNumber:orderId,paymentMethod:'cashfree'});if(!existing)throw fail(404,'Order not found');if(existing.status!=='pending')return send(res,{order:existing,verified:existing.status!=='cancelled'});try{const status=await fetchCashfreeOrderStatus(orderId);if(status.paid){const order=await confirmPaidOrder(orderId,status.cfPaymentId,status.paidAmountPaise);return send(res,{order,verified:true,paymentStatus:'paid'});}}catch{}const order=await cancelPendingCashfreeOrder(orderId,req.account.id);send(res,{order,verified:false,paymentStatus:'failed'});});
router.get('/customer/orders',async(req,res)=>send(res,await Order.find({user:req.account.id}).sort({createdAt:-1}).limit(100)));
router.post('/customer/products/:slug/reviews',async(req,res)=>{
  const productSlug=parse(z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),req.params.slug);
  const d=parse(z.object({rating:z.number().int().min(1).max(5),comment:z.string().trim().max(2000).optional()}).strict(),req.body);
  const p=await Product.findOne({slug:productSlug,active:true}).select('_id').lean();
  if(!p)throw fail(404,'Product not found');
  const review=await Review.findOneAndUpdate(
    {user:req.account.id,product:p._id},
    {$set:{rating:d.rating,comment:d.comment||'',status:'approved'}},
    {upsert:true,new:true,runValidators:true}
  ).populate('user','name');
  const reviews=await Review.find({product:p._id,status:'approved'}).populate('user','name').sort({createdAt:-1}).lean();
  const ratingCount=reviews.length;
  const ratingAverage=ratingCount?Number((reviews.reduce((sum,r)=>sum+r.rating,0)/ratingCount).toFixed(1)):0;
  send(res,{review,reviews,ratingCount,ratingAverage});
});
export default router;
